// Must stay the first import: blanks provider env before src/db.ts runs dotenv.config().
import { blankProviderEnv } from './isolateProviderEnv';
import { test, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import express from 'express';
import cookieParser from 'cookie-parser';
import nodemailer from 'nodemailer';
import { Client as GraphClient } from '@microsoft/microsoft-graph-client';
import { prisma } from '../src/db';
import admin from '../src/routes/admin';
import {
  sendEmail, extractSenderAddress, formatGraphError, readBoundedBodyText, sanitizeMailerError, DEFAULT_GRAPH_SENDER, SANITIZE_MAX_INPUT_CHARS,
  type MailMessage, type SendMethod,
} from '../src/services/mailer';
import { resolveMailProvider, UNSUPPORTED_MAIL_PROVIDER_ERROR } from '../src/services/mailProvider';
import { classifySend } from '../src/services/rmaLogisticsDispatch';

// Issue 2: shared MAIL_PROVIDER resolution, Graph sender parsing, and bounded,
// secret-safe Graph/SMTP diagnostics. 100% offline: Graph and Nodemailer are
// stubbed at their client boundaries, every credential is synthetic, and any
// unexpected transport attempt fails the test.

const AZURE = { AZURE_CLIENT_ID: 'synthetic-client', AZURE_CLIENT_SECRET: 'synthetic-secret', AZURE_TENANT_ID: '00000000-0000-0000-0000-000000000000' };
const SMTP = { SMTP_HOST: 'isolated-smtp.test' };
const MESSAGE: MailMessage = { to: 'qa@example.invalid', subject: 'Offline check', text: 'Offline only' };

/** Blank every provider key to '' (never delete), then apply only this case's synthetic values. */
function useEnv(t: TestContext, values: Record<string, string> = {}) {
  blankProviderEnv();
  Object.assign(process.env, values);
  t.after(blankProviderEnv);
}
function quiet(t: TestContext) {
  const errors: unknown[][] = [];
  const log = mock.method(console, 'log', () => {});
  const error = mock.method(console, 'error', (...args: unknown[]) => { errors.push(args); });
  t.after(() => { log.mock.restore(); error.mock.restore(); });
  return errors;
}
/** Graph and SMTP stubs. Unless a case opts in, any transport use throws. */
function transports(t: TestContext, options: { graph?: 'ok' | ((url: string) => Promise<never>); smtp?: 'ok' | Error } = {}) {
  const graphPaths: string[] = [];
  const graphBodies: any[] = [];
  const smtpSends: any[] = [];
  const graphInit = mock.method(GraphClient, 'initWithMiddleware', () => {
    if (!options.graph) throw new Error('Graph must not be used');
    return { api: (url: string) => ({ post: async (body: any) => {
      graphPaths.push(url); graphBodies.push(body);
      if (typeof options.graph === 'function') return options.graph(url);
      return {};
    } }) } as any;
  });
  const smtpCreate = mock.method(nodemailer, 'createTransport', () => {
    if (!options.smtp) throw new Error('SMTP must not be used');
    return { sendMail: async (mail: any) => { smtpSends.push(mail); if (options.smtp instanceof Error) throw options.smtp; return { messageId: 'x' }; } } as any;
  });
  t.after(() => { graphInit.mock.restore(); smtpCreate.mock.restore(); });
  return { graphPaths, graphBodies, smtpSends, graphInit, smtpCreate };
}

// ── resolveMailProvider matrix ──────────────────────────────────────────────

test('resolveMailProvider: auto/unset/blank keep the Graph -> SMTP -> mock precedence', () => {
  for (const setting of [undefined, '', '   ', 'auto', 'Auto', ' AUTO ']) {
    const env = (extra: Record<string, string>) => ({ ...(setting === undefined ? {} : { MAIL_PROVIDER: setting }), ...extra });
    assert.deepEqual(resolveMailProvider(env({ ...AZURE, ...SMTP })), { setting: 'auto', method: 'graph', configured: true, configError: null, graphConfigured: true, smtpConfigured: true });
    assert.equal(resolveMailProvider(env({ ...AZURE, AZURE_TENANT_ID: '', ...SMTP })).method, 'smtp', 'partial Azure (missing tenant) falls to SMTP');
    assert.equal(resolveMailProvider(env({ ...AZURE, AZURE_CLIENT_SECRET: '  ' })).method, 'mock', 'whitespace counts as missing');
    assert.equal(resolveMailProvider(env({})).method, 'mock');
    assert.equal(resolveMailProvider(env({})).configured, true);
  }
});

test('resolveMailProvider: explicit modes force one provider and report missing prerequisites by name only', () => {
  assert.deepEqual(resolveMailProvider({ MAIL_PROVIDER: 'mock', ...AZURE, ...SMTP }),
    { setting: 'mock', method: 'mock', configured: true, configError: null, graphConfigured: true, smtpConfigured: true });
  assert.equal(resolveMailProvider({ MAIL_PROVIDER: '  MOCK  ' }).method, 'mock');
  assert.equal(resolveMailProvider({ MAIL_PROVIDER: 'SMTP', ...AZURE, ...SMTP }).method, 'smtp');
  assert.equal(resolveMailProvider({ MAIL_PROVIDER: 'Graph', ...AZURE, ...SMTP }).method, 'graph');

  const graph = resolveMailProvider({ MAIL_PROVIDER: 'graph', AZURE_CLIENT_ID: 'synthetic-client', ...SMTP });
  assert.equal(graph.setting, 'graph'); assert.equal(graph.method, 'graph'); assert.equal(graph.configured, false);
  assert.equal(graph.configError, 'MAIL_PROVIDER is set to "graph", but required Azure credentials are missing: AZURE_TENANT_ID, AZURE_CLIENT_SECRET.');
  assert.doesNotMatch(graph.configError!, /synthetic-client/);

  const smtp = resolveMailProvider({ MAIL_PROVIDER: 'smtp', ...AZURE });
  assert.deepEqual([smtp.method, smtp.configured, smtp.configError], ['smtp', false, 'MAIL_PROVIDER is set to "smtp", but SMTP_HOST is not configured.']);

  const invalid = resolveMailProvider({ MAIL_PROVIDER: 'sendgrid<script>', ...AZURE, ...SMTP });
  assert.deepEqual(invalid, { setting: 'invalid', method: 'mock', configured: false, configError: UNSUPPORTED_MAIL_PROVIDER_ERROR, graphConfigured: true, smtpConfigured: true });
  assert.doesNotMatch(invalid.configError!, /sendgrid|script/);
});

// ── sendEmail dispatch: one selected provider, never a fallback ─────────────

test('sendEmail: auto with both configured uses Graph only', async t => {
  useEnv(t, { ...AZURE, ...SMTP }); quiet(t);
  const io = transports(t, { graph: 'ok', smtp: 'ok' });
  assert.deepEqual(await sendEmail(MESSAGE), { ok: true, method: 'graph' });
  assert.equal(io.graphPaths.length, 1); assert.equal(io.smtpCreate.mock.callCount(), 0);
});

test('sendEmail: MAIL_PROVIDER=mock bypasses Graph and SMTP even when both are configured', async t => {
  useEnv(t, { ...AZURE, ...SMTP, MAIL_PROVIDER: 'mock' }); quiet(t);
  const io = transports(t);
  assert.deepEqual(await sendEmail(MESSAGE), { ok: true, method: 'mock' });
  assert.equal(io.graphInit.mock.callCount(), 0); assert.equal(io.smtpCreate.mock.callCount(), 0);
});

test('sendEmail: MAIL_PROVIDER=smtp never calls Graph even with Azure SSO credentials set', async t => {
  useEnv(t, { ...AZURE, ...SMTP, MAIL_PROVIDER: 'smtp', SMTP_FROM: 'Portal QA <qa+test@example.invalid>' }); quiet(t);
  const io = transports(t, { smtp: 'ok' });
  assert.deepEqual(await sendEmail(MESSAGE), { ok: true, method: 'smtp' });
  assert.equal(io.graphInit.mock.callCount(), 0);
  assert.equal(io.smtpSends[0].from, 'Portal QA <qa+test@example.invalid>', 'SMTP keeps the display-name form');
});

test('sendEmail: explicit provider with missing prerequisites fails truthfully without any transport', async t => {
  for (const [env, method, pattern] of [
    [{ MAIL_PROVIDER: 'graph', ...SMTP }, 'graph', /AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET/],
    [{ MAIL_PROVIDER: 'smtp', ...AZURE }, 'smtp', /SMTP_HOST is not configured/],
    [{ MAIL_PROVIDER: 'bogus', ...AZURE, ...SMTP }, 'mock', /^Unsupported MAIL_PROVIDER configuration/],
  ] as const) {
    await t.test(`${env.MAIL_PROVIDER}`, async st => {
      useEnv(st, env); const errors = quiet(st);
      const io = transports(st);
      const result = await sendEmail(MESSAGE);
      assert.equal(result.ok, false); assert.equal(result.method, method); assert.match(result.error!, pattern);
      assert.equal(io.graphInit.mock.callCount(), 0); assert.equal(io.smtpCreate.mock.callCount(), 0);
      assert.deepEqual(errors[0], ['[Mail config]', result.error]);
    });
  }
});

test('sendEmail: runtime Graph and SMTP failures stay failed on the selected provider (no fallback)', async t => {
  await t.test('graph failure with SMTP available', async st => {
    useEnv(st, { ...AZURE, ...SMTP }); quiet(st);
    const io = transports(st, { graph: async () => { throw Object.assign(new Error(''), { statusCode: 401, code: null, requestId: null }); }, smtp: 'ok' });
    const result = await sendEmail(MESSAGE);
    assert.equal(result.ok, false); assert.equal(result.method, 'graph'); assert.match(result.error!, /^Graph 401/);
    assert.equal(io.smtpCreate.mock.callCount(), 0);
  });
  await t.test('smtp failure with incomplete Azure', async st => {
    useEnv(st, { ...AZURE, AZURE_TENANT_ID: '', ...SMTP }); quiet(st);
    const io = transports(st, { smtp: new Error('SMTP 554 relay denied') });
    assert.deepEqual(await sendEmail(MESSAGE), { ok: false, method: 'smtp', error: 'SMTP 554 relay denied' });
    assert.equal(io.graphInit.mock.callCount(), 0);
  });
});

// ── Graph sender parsing and URL encoding ───────────────────────────────────

test('extractSenderAddress: bare, display-name, quoted and default senders', () => {
  assert.deepEqual(extractSenderAddress('no-reply@microgenesis.com'), { ok: true, address: 'no-reply@microgenesis.com' });
  assert.deepEqual(extractSenderAddress('  qa+test@example.invalid  '), { ok: true, address: 'qa+test@example.invalid' });
  assert.deepEqual(extractSenderAddress('Microgenesis Supply Chain Portal <no-reply@microgenesis.example>'), { ok: true, address: 'no-reply@microgenesis.example' });
  assert.deepEqual(extractSenderAddress('"Portal, Ops" <ops+mail@microgenesis.com>'), { ok: true, address: 'ops+mail@microgenesis.com' });
  for (const blank of [undefined, null, '', '   ']) assert.deepEqual(extractSenderAddress(blank), { ok: true, address: DEFAULT_GRAPH_SENDER });
});

test('extractSenderAddress: unsafe or malformed values are rejected without echoing them', () => {
  for (const bad of ['Display Name Only', 'bad/path@example.com', 'a@b.com\r\nBcc:evil@x.com', '<not-an-email>', 'a <b@c.com> trailing',
    'x <y@z.com', 'a@b.com?x=1', 'a@b.com#frag', 'a%40b@c.com', `${'a'.repeat(250)}@b.com`, '<<a@b.com>>', 'a@b']) {
    const result = extractSenderAddress(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    if (!result.ok) assert.doesNotMatch(result.error, /evil|bad\/path|not-an-email/);
  }
});

test('sendViaGraph: the Graph path carries only the encoded bare mailbox and keeps message content', async t => {
  for (const [from, path] of [
    ['Portal QA <qa+test@example.invalid>', '/users/qa%2Btest%40example.invalid/sendMail'],
    ['  qa+test@example.invalid ', '/users/qa%2Btest%40example.invalid/sendMail'],
    ['Microgenesis Supply Chain Portal <no-reply@microgenesis.example>', '/users/no-reply%40microgenesis.example/sendMail'],
    ['', '/users/no-reply%40microgenesis.com/sendMail'],
  ] as const) {
    await t.test(from || '(blank)', async st => {
      useEnv(st, { ...AZURE, SMTP_FROM: from }); quiet(st);
      const io = transports(st, { graph: 'ok' });
      const attachment = { filename: 'handoff.pdf', content: Buffer.from('%PDF-1.4'), contentType: 'application/pdf' };
      assert.deepEqual(await sendEmail({ ...MESSAGE, to: 'a@example.invalid, b@example.invalid', html: '<p>Hi</p>', attachments: [attachment] }), { ok: true, method: 'graph' });
      assert.deepEqual(io.graphPaths, [path]);
      assert.doesNotMatch(io.graphPaths[0], /[<> "]/);
      const message = io.graphBodies[0].message;
      assert.deepEqual(message.toRecipients, [{ emailAddress: { address: 'a@example.invalid' } }, { emailAddress: { address: 'b@example.invalid' } }]);
      assert.deepEqual(message.body, { contentType: 'HTML', content: '<p>Hi</p>' });
      assert.equal(message.attachments[0].contentBytes, Buffer.from('%PDF-1.4').toString('base64'));
    });
  }
});

test('sendViaGraph: an invalid SMTP_FROM fails before any Graph client is created', async t => {
  useEnv(t, { ...AZURE, SMTP_FROM: 'Display Name Only' }); const errors = quiet(t);
  const io = transports(t);
  const result = await sendEmail(MESSAGE);
  assert.equal(result.ok, false); assert.equal(result.method, 'graph'); assert.match(result.error!, /Invalid SMTP_FROM sender address/);
  assert.equal(io.graphInit.mock.callCount(), 0);
  assert.equal(errors[0][0], '[Graph sendEmail]');
});

// ── formatGraphError & bounded body reading ─────────────────────────────────

const GRAPH_JSON = JSON.stringify({ error: { code: 'ErrorAccessDenied', message: 'Access is denied. Check credentials and try again.', innerError: { 'request-id': 'req-123' } } });
const stream = (text: string) => new Response(text).body!;
const graphError = (statusCode: number, body: unknown, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(''), { name: 'GraphError', statusCode, code: null, requestId: null, body, ...extra });
const AUTH_HINT = /Mail\.Send application permission, admin consent, client secret\/tenant, and SMTP_FROM sender mailbox/;

test('formatGraphError: message-less 401 with a raw ReadableStream of Graph JSON keeps status, code, message, request id and hint', async () => {
  const { error, logLine } = await formatGraphError(graphError(401, stream(GRAPH_JSON)));
  assert.match(error, /^Graph 401 \(ErrorAccessDenied\) \[request-id req-123\]: Access is denied/);
  assert.match(error, AUTH_HINT);
  assert.ok(error.length <= 280);
  assert.match(logLine, /^status=401 code=ErrorAccessDenied requestId=req-123 error="/);
  assert.doesNotMatch(logLine, /ReadableStream|\n/);
});

test('formatGraphError: empty or missing bodies still produce an actionable error', async () => {
  for (const body of [stream(''), undefined, null, '   ']) {
    const { error } = await formatGraphError(graphError(401, body));
    assert.match(error, /^Graph 401\. Check Entra ID Mail\.Send/);
  }
  assert.equal((await formatGraphError(graphError(-1, undefined))).error, 'Graph send failed');
  assert.equal((await formatGraphError(null)).error, 'Graph send failed');
  assert.equal((await formatGraphError('plain failure text')).error, 'Graph send failed: plain failure text');
});

test('formatGraphError: 403 via Web Response or plain object body; metadata available only in the body survives', async () => {
  const fromResponse = await formatGraphError(graphError(403, new Response(GRAPH_JSON)));
  assert.match(fromResponse.error, /^Graph 403 \(ErrorAccessDenied\) \[request-id req-123\]/); assert.match(fromResponse.error, AUTH_HINT);
  const fromObject = await formatGraphError(graphError(403, { error: { code: 'ErrorSendAsDenied', message: 'Send as denied', innerError: { 'request-id': 'abc-9' } }, config: { secret: 'never-printed' } }));
  assert.match(fromObject.error, /^Graph 403 \(ErrorSendAsDenied\) \[request-id abc-9\]: Send as denied/);
  assert.doesNotMatch(fromObject.error + fromObject.logLine, /never-printed/);
  const topLevel = await formatGraphError(graphError(403, undefined, { code: 'Authorization_RequestDenied', requestId: 'top-1', message: 'Insufficient privileges' }));
  assert.match(topLevel.error, /^Graph 403 \(Authorization_RequestDenied\) \[request-id top-1\]: Insufficient privileges/);
});

test('formatGraphError: 404 gets the mailbox hint; 500 text, HTML and malformed JSON get no auth hint', async () => {
  const notFound = await formatGraphError(graphError(404, stream(JSON.stringify({ error: { code: 'ErrorInvalidUser', message: 'The requested user is invalid.' } }))));
  assert.match(notFound.error, /^Graph 404 \(ErrorInvalidUser\): The requested user is invalid\. Check that the SMTP_FROM sender mailbox exists/);
  for (const body of ['Upstream exploded', stream('Upstream exploded'), '<html><body><h1>Upstream exploded</h1></body></html>']) {
    const { error } = await formatGraphError(graphError(500, body));
    assert.equal(error, 'Graph 500: Upstream exploded');
  }
  // Malformed or truncated structured bodies are discarded whole, never echoed.
  for (const body of ['{"error": "unterminated', '[{"code": "x"', stream('{"error": {"message": "cut')]) {
    assert.equal((await formatGraphError(graphError(500, body))).error, 'Graph 500');
  }
});

test('formatGraphError: Azure Identity credential failures are labelled without a Graph status', async () => {
  const err = Object.assign(new Error('ClientSecretCredential authentication failed. AADSTS7000215: Invalid client secret provided.'), { name: 'AuthenticationError', statusCode: undefined });
  const { error } = await formatGraphError(err);
  assert.match(error, /^Graph error \(AuthenticationError\): ClientSecretCredential authentication failed/);
  assert.match(error, /Check AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET\.$/);
});

test('formatGraphError: locked, consumed, throwing and stalled bodies resolve promptly with the status', async () => {
  const locked = stream(GRAPH_JSON); locked.getReader();
  const used = new Response(GRAPH_JSON); await used.text();
  const throwing = new ReadableStream({ pull() { throw new Error('reader exploded'); } });
  const stalled = new ReadableStream(); // never enqueues or closes
  const destroyed = Readable.from(['x']); destroyed.destroy();
  for (const body of [locked, used, throwing, stalled, destroyed]) {
    const started = Date.now();
    const { error } = await formatGraphError(graphError(401, body), { bodyTimeoutMs: 100 });
    assert.match(error, /^Graph 401\. Check Entra ID Mail\.Send/);
    assert.ok(Date.now() - started < 1500, 'never hangs on an unreadable body');
  }
});

test('readBoundedBodyText: oversized streams stop at the byte cap and cancel the source', async () => {
  let pulls = 0; let cancelled = false;
  const huge = new ReadableStream<Uint8Array>({ pull(controller) { pulls++; controller.enqueue(new Uint8Array(16 * 1024).fill(65)); }, cancel() { cancelled = true; } });
  const text = await readBoundedBodyText(huge);
  assert.equal(text.length, 4096); assert.ok(pulls <= 3, 'stopped reading early'); assert.equal(cancelled, true);
  let destroyed = false;
  const node = new Readable({ read() { this.push(Buffer.alloc(8192, 66)); } });
  node.on('close', () => { destroyed = true; });
  assert.equal((await readBoundedBodyText(node)).length, 4096);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(destroyed, true);
  assert.equal((await readBoundedBodyText(Buffer.alloc(10_000, 67))).length, 4096);
  assert.equal(await readBoundedBodyText(42), '');
  const big = await formatGraphError(graphError(500, new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(65536).fill(65)); } })));
  assert.ok(big.error.length <= 280); assert.ok(big.error.endsWith('…'));
});

test('sanitizeMailerError and formatGraphError redact secrets before truncating, in results and logs', async () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJxYSJ9.c2lnbmF0dXJlLXZhbHVl';
  const secretText = `Bearer ${jwt} client_secret=SuperSecret123 password=P@ss postgresql://user:pw@db.example.invalid/app access_token: "tok-1"`;
  const clean = sanitizeMailerError(secretText);
  for (const leak of ['SuperSecret123', 'P@ss', 'user:pw', 'tok-1', jwt, 'eyJ']) assert.ok(!clean.includes(leak), leak);
  assert.match(clean, /Bearer \[REDACTED/); assert.match(clean, /client_secret=\[REDACTED\]/); assert.match(clean, /postgresql:\/\/\[REDACTED\]@db/);
  // A secret straddling the cut-off is still fully redacted.
  const straddling = sanitizeMailerError(`${'x'.repeat(270)} client_secret=SuperSecret123`, 280);
  assert.ok(!straddling.includes('Super')); assert.ok(straddling.length <= 280);
  assert.equal(sanitizeMailerError('line one\r\n\tline two'), 'line one line two');

  const errors: unknown[][] = [];
  for (const err of [
    graphError(401, stream(JSON.stringify({ error: { code: 'InvalidAuthenticationToken', message: secretText } }))),
    graphError(500, `${'detail '.repeat(100)} ${secretText}`),
    Object.assign(new Error(secretText), { statusCode: 401 }),
  ]) {
    const { error, logLine } = await formatGraphError(err);
    errors.push([error, logLine]);
    for (const leak of ['SuperSecret123', 'P@ss', 'user:pw', 'tok-1', jwt]) assert.ok(!(error + logLine).includes(leak), leak);
    assert.ok(error.length <= 280);
  }
  assert.match(String(errors[2][0]), AUTH_HINT, 'the hint survives a long, redacted message');
});

test('sendViaGraph logs one concise line and returns the formatted error', async t => {
  useEnv(t, { ...AZURE }); const errors = quiet(t);
  transports(t, { graph: async () => { throw graphError(401, stream(GRAPH_JSON)); } });
  const result = await sendEmail(MESSAGE);
  assert.equal(result.ok, false); assert.match(result.error!, /^Graph 401 \(ErrorAccessDenied\)/);
  assert.equal(errors.length, 1);
  assert.equal(errors[0][0], '[Graph sendEmail]');
  assert.equal(typeof errors[0][1], 'string', 'never logs the raw error object');
  assert.match(String(errors[0][1]), /^status=401 code=ErrorAccessDenied requestId=req-123/);
});

// ── SMTP sanitization ───────────────────────────────────────────────────────

test('sendViaSMTP: rejections are sanitized; plain messages are preserved; setup throws still propagate', async t => {
  await t.test('redacted rejection', async st => {
    useEnv(st, { ...SMTP }); const errors = quiet(st);
    transports(st, { smtp: new Error('535 auth failed for smtps://mailer:hunter2@smtp.example.invalid password=hunter2') });
    const result = await sendEmail(MESSAGE);
    assert.equal(result.ok, false); assert.equal(result.method, 'smtp');
    assert.ok(!result.error!.includes('hunter2')); assert.ok(!String(errors[0][1]).includes('hunter2'));
  });
  await t.test('plain message preserved', async st => {
    useEnv(st, { ...SMTP }); quiet(st);
    transports(st, { smtp: new Error('SMTP 554 relay denied') });
    assert.deepEqual(await sendEmail(MESSAGE), { ok: false, method: 'smtp', error: 'SMTP 554 relay denied' });
  });
  await t.test('message-less rejection gets a fallback', async st => {
    useEnv(st, { ...SMTP }); quiet(st);
    transports(st, { smtp: new Error('') });
    assert.deepEqual(await sendEmail(MESSAGE), { ok: false, method: 'smtp', error: 'SMTP email delivery failed.' });
  });
  await t.test('createTransport throw propagates', async st => {
    useEnv(st, { ...SMTP }); quiet(st);
    const failure = new Error('Isolated transport setup failure');
    const create = mock.method(nodemailer, 'createTransport', () => { throw failure; });
    st.after(() => create.mock.restore());
    await assert.rejects(sendEmail(MESSAGE), error => error === failure);
  });
});

// ── RMA Logistics persistence ───────────────────────────────────────────────

test('classifySend: a Graph 401 is stored as FAILED/graph with the full hint inside the 300-char column', async () => {
  const { error } = await formatGraphError(graphError(401, stream(JSON.stringify({ error: { code: 'ErrorAccessDenied', message: 'Access is denied. '.repeat(40) } }))));
  const outcome = classifySend({ ok: false, method: 'graph', error });
  assert.equal(outcome.emailStatus, 'FAILED'); assert.equal(outcome.emailMethod, 'graph');
  assert.ok(outcome.emailError!.length <= 300);
  assert.match(outcome.emailError!, AUTH_HINT);
});

// ── Admin diagnostics parity ────────────────────────────────────────────────

function routeHandler(path: string) {
  const route = (admin as any).stack.find((layer: any) => layer.route?.path === path).route;
  return route.stack[route.stack.length - 1].handle;
}
async function integrationStatus(t: TestContext) {
  const delegate = prisma.user as any;
  const original = delegate.count;
  delegate.count = async () => 0;
  t.after(() => { delegate.count = original; });
  let body: any;
  await routeHandler('/integration-status')({ user: { activeMode: 'LEGACY' }, query: {} }, { json(value: unknown) { body = value; } }, (error: unknown) => { throw error; });
  return body;
}

test('GET /integration-status reports the same provider as sendEmail across every mode, without sending', async t => {
  const cases: Array<[string, Record<string, string>, SendMethod, boolean]> = [
    ['auto all', { ...AZURE, ...SMTP }, 'graph', true],
    ['auto partial azure', { ...AZURE, AZURE_TENANT_ID: '', ...SMTP }, 'smtp', true],
    ['auto nothing', {}, 'mock', true],
    ['mock override', { ...AZURE, ...SMTP, MAIL_PROVIDER: 'mock' }, 'mock', true],
    ['smtp forced', { ...AZURE, ...SMTP, MAIL_PROVIDER: 'smtp' }, 'smtp', true],
    ['graph missing', { ...SMTP, MAIL_PROVIDER: 'graph' }, 'graph', false],
    ['smtp missing', { ...AZURE, MAIL_PROVIDER: 'smtp' }, 'smtp', false],
    ['invalid', { ...AZURE, ...SMTP, MAIL_PROVIDER: 'nope' }, 'mock', false],
  ];
  for (const [name, env, method, configured] of cases) {
    await t.test(name, async st => {
      useEnv(st, env); quiet(st);
      const io = transports(st, { graph: 'ok', smtp: 'ok' });
      const body = await integrationStatus(st);
      const resolved = resolveMailProvider(process.env);
      assert.equal(io.graphInit.mock.callCount() + io.smtpCreate.mock.callCount(), 0, 'the status GET sends nothing');
      assert.deepEqual(body.email, {
        method, provider_setting: resolved.setting, configured, config_error: resolved.configError,
        smtp_host: env.SMTP_HOST ?? null, from: null,
      });
      // Changing only the mail selection leaves SSO diagnostics independent.
      assert.equal(body.azure_sso.configured, Boolean(env.AZURE_CLIENT_ID && env.AZURE_CLIENT_SECRET));
      const sent = await sendEmail(MESSAGE);
      assert.equal(sent.method, body.email.method, 'runtime send uses the reported method');
      assert.equal(sent.ok, configured);
    });
  }
});

test('POST /test-email surfaces a safe Graph failure; both admin routes still require authentication', async t => {
  useEnv(t, { ...AZURE }); quiet(t);
  transports(t, { graph: async () => { throw graphError(401, stream(GRAPH_JSON)); } });
  let body: any;
  await routeHandler('/test-email')({ body: { to: 'qa@example.invalid' } }, { json(value: unknown) { body = value; } }, (error: unknown) => { throw error; });
  assert.equal(body.ok, false); assert.equal(body.method, 'graph');
  assert.match(body.error, /^Graph 401 \(ErrorAccessDenied\)/); assert.match(body.error, AUTH_HINT);

  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/v1/admin', admin);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  assert.equal((await fetch(`${origin}/api/v1/admin/integration-status`)).status, 401);
  assert.equal((await fetch(`${origin}/api/v1/admin/test-email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"to":"qa@example.invalid"}' })).status, 401);
});

// ── Code review run 1 regressions ───────────────────────────────────────────

const SECRET_MARKER = 'SyntheticSecretMarker123';
const BASIC = 'dXNlcjpTeW50aGV0aWNQYXNzd29yZDk5';

test('CR1-F1: a capped JSON body with a secret near its start is discarded, not echoed (result and log)', async t => {
  useEnv(t, { ...AZURE }); const errors = quiet(t);
  const oversized = JSON.stringify({ error: { code: 'InvalidAuthenticationToken', client_secret: SECRET_MARKER, message: `bad ${'x'.repeat(20_000)}` } });
  transports(t, { graph: async () => { throw graphError(401, stream(oversized)); } });
  const result = await sendEmail(MESSAGE);
  assert.equal(result.ok, false);
  assert.match(result.error!, /^Graph 401\. Check Entra ID Mail\.Send/);
  const logged = errors.map(args => args.map(String).join(' ')).join('\n');
  for (const text of [result.error!, logged]) { assert.ok(!text.includes(SECRET_MARKER)); assert.ok(!text.includes('client_secret')); }
});

test('CR1-F1: quoted credential keys and Authorization values in any scheme are redacted before truncation', async t => {
  for (const [input, leaks] of [
    [`{"client_secret": "${SECRET_MARKER}", "note": "x"}`, [SECRET_MARKER]],
    [`{'access_token': '${SECRET_MARKER}'}`, [SECRET_MARKER]],
    [`"refresh_token":"${SECRET_MARKER}`, [SECRET_MARKER]], // unterminated (truncated) quote
    [`{"password":"${SECRET_MARKER}","api_key":"k-${SECRET_MARKER}"}`, [SECRET_MARKER]],
    [`Authorization: Basic ${BASIC}`, [BASIC]],
    [`authorization="Digest username=qa, response=${SECRET_MARKER}"`, [SECRET_MARKER]],
    [`{"Authorization": "Basic ${BASIC}"}`, [BASIC]],
    [`Proxy-Authorization: Negotiate ${BASIC}`, [BASIC]],
    [`header Basic ${BASIC} seen`, [BASIC]],
    [`Authorization: CustomScheme ${SECRET_MARKER}`, [SECRET_MARKER]],
  ] as const) {
    const clean = sanitizeMailerError(input);
    for (const leak of leaks) assert.ok(!clean.includes(leak), `${input} -> ${clean}`);
    assert.match(clean, /\[REDACTED/);
  }
  // A long prefix pushes the secret past the cut-off: still redacted first.
  const cut = sanitizeMailerError(`${'y'.repeat(260)} {"client_secret": "${SECRET_MARKER}"}`);
  assert.ok(!cut.includes('Synthetic')); assert.ok(cut.length <= 280);

  useEnv(t, { ...AZURE }); const errors = quiet(t);
  transports(t, { graph: async () => { throw Object.assign(new Error(`Request failed. Authorization: Basic ${BASIC}`), { statusCode: 401,
    body: { error: { code: 'InvalidAuthenticationToken', message: `{"client_secret": "${SECRET_MARKER}"}` } } }); } });
  const result = await sendEmail(MESSAGE);
  const logged = errors.map(args => args.map(String).join(' ')).join('\n');
  for (const text of [result.error!, logged]) { assert.ok(!text.includes(BASIC)); assert.ok(!text.includes(SECRET_MARKER)); }
  assert.match(result.error!, AUTH_HINT);
});

function unhandledCounter(t: TestContext) {
  const events: unknown[] = [];
  const listener = (reason: unknown) => { events.push(reason); };
  process.on('unhandledRejection', listener);
  t.after(() => { process.off('unhandledRejection', listener); });
  return events;
}
const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('CR1-F2: a zero deadline starts no read; a short deadline observes a late-rejecting read (no unhandledRejection)', async t => {
  const events = unhandledCounter(t);
  let nextCalls = 0; let returned = 0;
  const lateRejecting = () => ({
    [Symbol.asyncIterator]() {
      return {
        next: () => { nextCalls++; return new Promise<IteratorResult<Uint8Array>>((_, reject) => setTimeout(() => reject(new Error('late read failure')), 30)); },
        return: () => { returned++; return Promise.resolve({ done: true, value: undefined }); },
      };
    },
  });
  assert.equal(await readBoundedBodyText(lateRejecting(), 4096, 0), '');
  assert.equal(nextCalls, 0, 'deadline checked before starting a read');
  assert.equal(await readBoundedBodyText(lateRejecting(), 4096, 5), '');
  assert.equal(nextCalls, 1); assert.equal(returned, 2, 'iterator torn down on both non-EOF exits');
  const web = new ReadableStream<Uint8Array>({ pull: () => new Promise((_, reject) => setTimeout(() => reject(new Error('late web failure')), 30)) });
  assert.equal(await readBoundedBodyText(web, 4096, 5), '');
  await settle(80);
  assert.deepEqual(events, []);
});

test('CR1-F2: an async iterable with only return() is closed on byte-cap, timeout and read-error exits', async () => {
  const make = (mode: 'endless' | 'stall' | 'throw') => {
    const state = { returned: 0 };
    const iterable = { [Symbol.asyncIterator]() { return {
      next: () => mode === 'endless' ? Promise.resolve({ done: false, value: new Uint8Array(3000).fill(65) })
        : mode === 'stall' ? new Promise<never>(() => {}) : Promise.reject(new Error('read failed')),
      return: () => { state.returned++; return new Promise(() => {}); }, // a stalled cleanup is never awaited
    }; } };
    return { iterable, state };
  };
  const endless = make('endless');
  assert.equal((await readBoundedBodyText(endless.iterable, 4096, 1000)).length, 4096);
  assert.equal(endless.state.returned, 1);
  const stall = make('stall');
  const started = Date.now();
  assert.equal(await readBoundedBodyText(stall.iterable, 4096, 30), '');
  assert.ok(Date.now() - started < 1000); assert.equal(stall.state.returned, 1);
  const failing = make('throw');
  assert.equal(await readBoundedBodyText(failing.iterable, 4096, 1000), '');
  assert.equal(failing.state.returned, 1);
});

test('CR1-F3: oversized single chunks, huge object fields and text()-only Response-likes stay within 4096 bytes', async () => {
  const single = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(1_000_000).fill(66)); controller.close(); } });
  const text = await readBoundedBodyText(single);
  assert.equal(Buffer.byteLength(text), 4096);
  // Multi-byte characters never push the decoded result past the byte cap.
  assert.ok(Buffer.byteLength(await readBoundedBodyText('é'.repeat(10_000))) <= 4096);

  const huge = { error: { code: 'ErrorAccessDenied', message: 'm'.repeat(100_000) }, message: 'n'.repeat(100_000), error_description: 'd'.repeat(100_000) };
  const fields = await readBoundedBodyText(huge);
  assert.ok(Buffer.byteLength(fields) <= 4096, `object branch returned ${fields.length} chars`);
  assert.equal(JSON.parse(fields).error.code, 'ErrorAccessDenied');
  const formatted = await formatGraphError(graphError(403, huge));
  // A field above SANITIZE_MAX_INPUT_CHARS is omitted (CR4), keeping the safe code and hint.
  assert.match(formatted.error, /^Graph 403 \(ErrorAccessDenied\)\. Check Entra ID Mail\.Send/); assert.ok(formatted.error.length <= 280);
  const moderate = await formatGraphError(graphError(403, { error: { code: 'ErrorAccessDenied', message: 'm'.repeat(2000) } }));
  assert.match(moderate.error, /^Graph 403 \(ErrorAccessDenied\): m+/); assert.ok(moderate.error.length <= 280);

  const textOnly = { bodyUsed: false, body: null, text: mock.fn(async () => 'x'.repeat(10_000_000)) };
  assert.equal(await readBoundedBodyText(textOnly), '');
  assert.equal(textOnly.text.mock.callCount(), 0, 'text() is never called without a bounded reader');
  assert.match((await formatGraphError(graphError(401, textOnly))).error, /^Graph 401\. Check Entra ID/);
  // Standard Fetch Response still works through its stream.
  assert.match((await formatGraphError(graphError(403, new Response(GRAPH_JSON)))).error, /^Graph 403 \(ErrorAccessDenied\)/);
});

test('CR1-F6: SMTP transport receives the same trimmed host the resolver and diagnostics use', async t => {
  useEnv(t, { SMTP_HOST: '  smtp.example.test  ' }); quiet(t);
  const io = transports(t, { smtp: 'ok' });
  assert.equal(resolveMailProvider(process.env).method, 'smtp');
  assert.deepEqual(await sendEmail(MESSAGE), { ok: true, method: 'smtp' });
  assert.equal((io.smtpCreate.mock.calls[0].arguments[0] as any).host, 'smtp.example.test');
});

// ── Code review run 2 regressions ───────────────────────────────────────────

const DIGEST_SECRET = 'SyntheticDigestResponse77';
const DIGEST = `Digest username="qa", realm="graph@example.invalid", nonce="n0nce123", uri="/v1.0/users", response="${DIGEST_SECRET}", opaque="0paque"`;

test('CR2-F1: multi-part Digest Authorization values are redacted whole (sanitizer, formatted error and log)', async t => {
  for (const input of [
    `Authorization: ${DIGEST}`,
    `Proxy-Authorization: ${DIGEST}`,
    `{"Authorization": "${DIGEST.replace(/"/g, '\\"')}"}`,
    `authorization='${DIGEST.replace(/"/g, '')}'`,
    DIGEST, // bare Digest directives without a header name
  ]) {
    const clean = sanitizeMailerError(input);
    for (const leak of [DIGEST_SECRET, 'n0nce123', '0paque', 'username="qa"']) assert.ok(!clean.includes(leak), `${input} -> ${clean}`);
    assert.match(clean, /\[REDACTED\]/);
  }
  assert.equal(sanitizeMailerError(`Authorization: ${DIGEST}. Retry later`), 'Authorization: [REDACTED]. Retry later', 'text after the value survives');

  useEnv(t, { ...AZURE }); const errors = quiet(t);
  transports(t, { graph: async () => { throw Object.assign(new Error(`Rejected. Authorization: ${DIGEST}`), { statusCode: 401 }); } });
  const result = await sendEmail(MESSAGE);
  const logged = errors.map(args => args.map(String).join(' ')).join('\n');
  for (const text of [result.error!, logged]) { assert.ok(!text.includes(DIGEST_SECRET)); assert.ok(!text.includes('n0nce123')); }
  assert.match(result.error!, AUTH_HINT);
  assert.ok(result.error!.length <= 280);
});

test('CR2-F1: an unterminated quoted credential ending with a dangling backslash is still redacted', () => {
  const backslash = '\\';
  for (const input of [
    `{"password": "${SECRET_MARKER}${backslash}`,
    `{'client_secret': '${SECRET_MARKER}${backslash}`,
    `{"Authorization": "Basic ${BASIC}${backslash}`,
    `{"api_key": "a${backslash}"b${SECRET_MARKER}${backslash}`,
  ]) {
    const clean = sanitizeMailerError(input);
    assert.ok(!clean.includes(SECRET_MARKER) && !clean.includes(BASIC), `${input} -> ${clean}`);
  }
});

test('CR2-F1: a DSN clipped before its @ is redacted on known fields; safe https URLs stay intact', async t => {
  const DSN_SECRET = 'SYNTHETIC_DSN_PW';
  const clippedDsn = `postgresql://u:${DSN_SECRET}${'p'.repeat(700)}@db.example.invalid/app`; // @host falls past the 512-char field cap
  assert.equal(sanitizeMailerError(`failed: postgresql://u:${DSN_SECRET}abc`), 'failed: postgresql://[REDACTED]');
  assert.equal(sanitizeMailerError('see https://graph.microsoft.com:443/v1.0/users and https://learn.microsoft.com/graph'),
    'see https://graph.microsoft.com:443/v1.0/users and https://learn.microsoft.com/graph');
  const fields = await readBoundedBodyText({ error: { code: 'ErrorInternalServerError', message: clippedDsn } });
  assert.ok(!fields.includes(DSN_SECRET));

  useEnv(t, { ...AZURE }); const errors = quiet(t);
  transports(t, { graph: async () => { throw graphError(401, { error: { code: 'ErrorAccessDenied', message: clippedDsn } }); } });
  const result = await sendEmail(MESSAGE);
  const logged = errors.map(args => args.map(String).join(' ')).join('\n');
  for (const text of [result.error!, logged]) { assert.ok(!text.includes(DSN_SECRET)); assert.ok(!text.includes('ppppp')); }
  assert.match(result.error!, /^Graph 401 \(ErrorAccessDenied\)/);
  assert.match(result.error!, AUTH_HINT);
  assert.ok(result.error!.length <= 280);
  // A plain-text body clipped at the byte cap before the @ is handled the same way.
  const textBody = await formatGraphError(graphError(500, `postgresql://u:${DSN_SECRET}${'q'.repeat(5000)}@db.example.invalid/app`));
  assert.ok(!textBody.error.includes(DSN_SECRET) && !textBody.logLine.includes(DSN_SECRET));
});

test('CR2-F2: a 1,000,000-character string chunk is never encoded in full', async () => {
  const chunk = 'z'.repeat(1_000_000);
  const encoded: number[] = [];
  const original = Buffer.from;
  (Buffer as any).from = function (value: unknown, ...rest: unknown[]) {
    if (typeof value === 'string') encoded.push(value.length);
    return (original as any).call(Buffer, value, ...rest);
  };
  let text: string;
  try {
    text = await readBoundedBodyText({ [Symbol.asyncIterator]: async function* () { yield chunk; yield chunk; } });
  } finally {
    (Buffer as any).from = original;
  }
  assert.equal(Buffer.byteLength(text), 4096);
  assert.ok(encoded.length > 0 && Math.max(...encoded) <= 4096, `largest string encoded: ${Math.max(...encoded)}`);
  // A surrogate pair straddling the cut is dropped whole, never half-encoded.
  const emoji = await readBoundedBodyText({ [Symbol.asyncIterator]: async function* () { yield `${'a'.repeat(4095)}😀tail`; } });
  assert.equal(emoji, 'a'.repeat(4095));
});

test('CR2-F2: a multibyte character split at byte 4096 is dropped, not replaced with U+FFFD', async () => {
  const split = `${'a'.repeat(4095)}€`; // '€' is 3 bytes, so only its first byte fits under the cap
  for (const body of [split, Buffer.from(split), new Response(split).body!, { [Symbol.asyncIterator]: async function* () { yield Buffer.from(split); } }]) {
    const text = await readBoundedBodyText(body);
    assert.equal(text, 'a'.repeat(4095));
    assert.ok(Buffer.byteLength(text) <= 4096);
    assert.ok(!text.includes('�'));
  }
  // Invalid bytes (each decoded as a 3-byte U+FFFD) are still held to the byte cap.
  assert.ok(Buffer.byteLength(await readBoundedBodyText(new Uint8Array(4096).fill(0xff))) <= 4096);
});

// ── Code review run 3 regressions ───────────────────────────────────────────

const AWS_SIGNATURE = 'SyntheticSignature0123abcd';
const AWS_KEY_ID = 'AKIDSYNTHETICKEY';
const AWS4 = `AWS4-HMAC-SHA256 Credential=${AWS_KEY_ID}/20261201/us-east-1/graph/aws4_request, SignedHeaders=host;range;x-amz-date, Signature=${AWS_SIGNATURE}`;
const leaksAws = (text: string) => text.includes(AWS_SIGNATURE) || text.includes(AWS_KEY_ID) || text.includes('x-amz-date');

test('CR3: semicolon-containing multi-part Authorization values are redacted whole; clear trailing clauses survive', () => {
  for (const [input, expected] of [
    [`Authorization: ${AWS4}. Retry later`, 'Authorization: [REDACTED]. Retry later'],
    [`Proxy-Authorization: ${AWS4}; request rejected`, 'Proxy-Authorization: [REDACTED]; request rejected'],
    [`{"Authorization": "${AWS4}", "status": 401}`, '{"Authorization": [REDACTED], "status": 401}'],
    [`${AWS4} was rejected`, 'AWS4-HMAC-SHA256 [REDACTED] was rejected'],
    [`Authorization: Digest username="qa"; realm="r"; response="${AWS_SIGNATURE}". Retry later`, 'Authorization: [REDACTED]. Retry later'],
    [`authorization=Custom a=1;b=2; sig=${AWS_SIGNATURE}`, 'authorization=[REDACTED]'],
  ] as const) {
    const clean = sanitizeMailerError(input);
    assert.equal(clean, expected);
    assert.ok(!leaksAws(clean) && !clean.includes('range'), `${input} -> ${clean}`);
  }
  const headerless = sanitizeMailerError(`Credential=${AWS_KEY_ID}/x, SignedHeaders=host;x-amz-date, Signature=${AWS_SIGNATURE}`);
  assert.ok(!headerless.includes(AWS_SIGNATURE) && !headerless.includes(AWS_KEY_ID), headerless);
});

test('CR3: AWS4 Authorization in unstructured and structured Graph errors is clean in SendResult.error and console.error', async t => {
  for (const [name, error] of [
    ['unstructured message', () => Object.assign(new Error(`Request rejected. Authorization: ${AWS4}. Retry later`), { statusCode: 401 })],
    ['structured JSON stream', () => graphError(403, stream(JSON.stringify({ error: { code: 'ErrorAccessDenied', message: `Denied for Authorization: ${AWS4}. Retry later`, innerError: { 'request-id': 'req-aws4' } } })))],
    ['plain-object body', () => graphError(401, { error: { code: 'InvalidAuthenticationToken', message: `Proxy-Authorization: ${AWS4}; header rejected` } })],
    ['plain-text body', () => graphError(401, `upstream said: Authorization: ${AWS4}`)],
  ] as const) {
    await t.test(name, async st => {
      useEnv(st, { ...AZURE }); const errors = quiet(st);
      transports(st, { graph: async () => { throw error(); } });
      const result = await sendEmail(MESSAGE);
      const logged = errors.map(args => args.map(String).join(' ')).join('\n');
      assert.equal(result.ok, false);
      for (const text of [result.error!, logged]) assert.ok(!leaksAws(text), `${name}: ${text}`);
      assert.match(result.error!, /\[REDACTED\]/);
      assert.match(result.error!, AUTH_HINT, 'the operational hint is preserved');
      assert.ok(result.error!.length <= 280);
    });
  }
  // A clear trailing clause after the header remains readable in the formatted error.
  const { error } = await formatGraphError(Object.assign(new Error(`Authorization: ${AWS4}. Retry later`), { statusCode: 401 }));
  assert.match(error, /^Graph 401: Authorization: \[REDACTED\]\. Retry later\. Check Entra ID Mail\.Send/);
});

// ── Code review run 4 regressions ───────────────────────────────────────────

const PROOF = 'SyntheticDottedProof4242';

test('CR4-F1: dotted RFC 9110 auth-param names are consumed in every directive position', () => {
  for (const [input, expected] of [
    [`Authorization: Custom id=qa, x.proof=${PROOF}. Retry later`, 'Authorization: [REDACTED]. Retry later'],
    [`Proxy-Authorization: HOBA result=a, x.proof=${PROOF}; request rejected`, 'Proxy-Authorization: [REDACTED]; request rejected'],
    [`Authorization: Custom x.proof=${PROOF}`, 'Authorization: [REDACTED]'],
    [`{"Authorization": "Custom id=qa, x.proof=${PROOF}", "status": 401}`, '{"Authorization": [REDACTED], "status": 401}'],
    [`HOBA x.proof=${PROOF} then text`, 'HOBA [REDACTED] then text'],
    [`Digest x.nonce=${PROOF}, response="r". Retry later`, 'Digest [REDACTED]. Retry later'],
    [`ACME-HMAC-SHA512 x.sig=${PROOF}, Signature=${PROOF} was rejected`, 'ACME-HMAC-SHA512 [REDACTED] was rejected'],
    [`Authorization: Custom id=qa, x!#$%&*+^_|~-p=${PROOF}`, 'Authorization: [REDACTED]'],
  ] as const) {
    const clean = sanitizeMailerError(input);
    assert.equal(clean, expected);
    assert.ok(!clean.includes(PROOF), `${input} -> ${clean}`);
  }
});

test('CR4-F1: dotted auth-params stay out of SendResult.error and console.error; trailing text and hint survive', async t => {
  for (const [name, make] of [
    ['header after a first directive', () => Object.assign(new Error(`Rejected. Authorization: Custom id=qa, x.proof=${PROOF}. Retry later`), { statusCode: 401 })],
    ['proxy header in a JSON body', () => graphError(403, stream(JSON.stringify({ error: { code: 'ErrorAccessDenied', message: `Proxy-Authorization: HOBA result=a, x.proof=${PROOF}. Retry later` } })))],
    ['headerless HOBA', () => graphError(401, { error: { code: 'InvalidAuthenticationToken', message: `HOBA x.proof=${PROOF}. Retry later` } })],
    ['headerless Digest', () => graphError(401, `Digest x.nonce=${PROOF}, response="r". Retry later`)],
    ['headerless HMAC', () => Object.assign(new Error(`ACME-HMAC-SHA512 x.sig=${PROOF}. Retry later`), { statusCode: 401 })],
  ] as const) {
    await t.test(name, async st => {
      useEnv(st, { ...AZURE }); const errors = quiet(st);
      transports(st, { graph: async () => { throw make(); } });
      const result = await sendEmail(MESSAGE);
      const logged = errors.map(args => args.map(String).join(' ')).join('\n');
      assert.equal(result.ok, false);
      for (const text of [result.error!, logged]) assert.ok(!text.includes(PROOF), `${name}: ${text}`);
      assert.match(result.error!, /\[REDACTED\]\. Retry later\. Check Entra ID Mail\.Send/);
      assert.ok(result.error!.length <= 280);
    });
  }
});

test('CR4-F2: near-miss HMAC and other redaction scans stay linear; valid headerless HMAC still redacts', () => {
  const time = (input: string) => { const started = performance.now(); sanitizeMailerError(input, 280, Number.POSITIVE_INFINITY); return performance.now() - started; };
  for (const make of [
    (n: number) => `a-HMAC-${'b-'.repeat(n / 2)}`, // one long near-miss token
    (n: number) => 'ab-HMAC-cd'.repeat(n / 10), // repeated near-miss without whitespace
    (n: number) => 'x'.repeat(n), // URL scheme near-miss
    (n: number) => `Authorization: Custom a=1${' '.repeat(n)}`,
  ]) {
    time(make(12_000)); // warm-up
    const small = time(make(12_000));
    const large = time(make(98_000));
    assert.ok(large < 250, `98 KB scan took ${large.toFixed(1)} ms`);
    assert.ok(large < Math.max(small, 1) * 40, `non-linear growth: 12 KB ${small.toFixed(1)} ms -> 98 KB ${large.toFixed(1)} ms`);
  }
  assert.equal(sanitizeMailerError(`AWS4-HMAC-SHA256 Credential=K/x, Signature=${PROOF} rejected`), 'AWS4-HMAC-SHA256 [REDACTED] rejected');
  assert.equal(sanitizeMailerError(`${'q'.repeat(50)}-HMAC-SHA256 Signature=${PROOF}`).includes(PROOF), false);
});

test('CR4-F2: an oversized raw diagnostic is omitted, keeping safe status, code, request id and hint', async t => {
  const huge = `Authorization: Custom ${'k=v, '.repeat(4000)}x.proof=${PROOF}`;
  assert.ok(huge.length > SANITIZE_MAX_INPUT_CHARS);
  assert.equal(sanitizeMailerError(huge), '', 'omitted, never truncated unsanitized');
  const started = performance.now();
  const formatted = await formatGraphError(Object.assign(new Error(huge), { statusCode: 401, code: 'InvalidAuthenticationToken', requestId: 'req-big-1' }));
  assert.ok(performance.now() - started < 250);
  assert.equal(formatted.error, 'Graph 401 (InvalidAuthenticationToken) [request-id req-big-1]. Check Entra ID Mail.Send application permission, admin consent, client secret/tenant, and SMTP_FROM sender mailbox.');
  assert.match(formatted.logLine, /^status=401 code=InvalidAuthenticationToken requestId=req-big-1 /);

  useEnv(t, { ...AZURE }); const errors = quiet(t);
  transports(t, { graph: async () => { throw Object.assign(new Error(huge), { statusCode: 401 }); } });
  const result = await sendEmail(MESSAGE);
  const logged = errors.map(args => args.map(String).join(' ')).join('\n');
  assert.equal(result.ok, false); assert.equal(result.method, 'graph');
  assert.match(result.error!, /^Graph 401\. Check Entra ID Mail\.Send/);
  for (const text of [result.error!, logged]) { assert.ok(!text.includes(PROOF)); assert.ok(!text.includes('k=v')); }
  assert.ok(result.error!.length <= 280);
});

// ── Code review run 5 regressions ───────────────────────────────────────────

const TCHAR_PROOF = 'SyntheticTcharProof5150';
const GRAVE = '`';

test('CR5: the complete RFC 9110 tchar set (apostrophe, grave accent) and any token scheme are redacted', () => {
  for (const [input, expected] of [
    [`Authorization: Custom id=qa, x'proof=${TCHAR_PROOF}. Retry later`, 'Authorization: [REDACTED]. Retry later'],
    [`Proxy-Authorization: Custom id=qa, x${GRAVE}proof=${TCHAR_PROOF}; request rejected`, 'Proxy-Authorization: [REDACTED]; request rejected'],
    [`Authorization: Custom x'y${GRAVE}z=${TCHAR_PROOF}`, 'Authorization: [REDACTED]'],
    [`HOBA x${GRAVE}proof=${TCHAR_PROOF} then text`, 'HOBA [REDACTED] then text'],
    [`Digest it's=${TCHAR_PROOF}, response="r". Retry later`, 'Digest [REDACTED]. Retry later'],
    // Digit- and symbol-leading schemes, single credential and multi-part directives.
    [`Authorization: 42Scheme ${TCHAR_PROOF}. Retry later`, 'Authorization: [REDACTED]. Retry later'],
    [`Authorization: 42Scheme a=1, b=${TCHAR_PROOF}. Retry later`, 'Authorization: [REDACTED]. Retry later'],
    [`Proxy-Authorization: !x~Scheme ${TCHAR_PROOF}`, 'Proxy-Authorization: [REDACTED]'],
    // Multi-segment HMAC prefixes, headerless.
    [`ACME-WEST-HMAC-SHA256 Credential=K/x, Signature=${TCHAR_PROOF}. Retry later`, 'ACME-WEST-HMAC-SHA256 [REDACTED]. Retry later'],
    [`A-B-C-HMAC-SHA512-256 x'sig=${TCHAR_PROOF} was rejected`, 'A-B-C-HMAC-SHA512-256 [REDACTED] was rejected'],
    [`SCRAM-SHA-256-PLUS data=${TCHAR_PROOF} done`, 'SCRAM-SHA-256-PLUS [REDACTED] done'],
    // Wrappers: apostrophes and grave accents close the wrapper, never become part of the value.
    [`'Authorization: Bearer ${TCHAR_PROOF}' was sent`, "'Authorization: [REDACTED]' was sent"],
    [`'Digest username="qa", response="${TCHAR_PROOF}"' rejected`, "'Digest [REDACTED]' rejected"],
    [`${GRAVE}Digest username=qa, response=${TCHAR_PROOF}${GRAVE} rejected`, `${GRAVE}Digest [REDACTED]${GRAVE} rejected`],
  ] as const) {
    const clean = sanitizeMailerError(input);
    assert.equal(clean, expected);
    assert.ok(!clean.includes(TCHAR_PROOF), `${input} -> ${clean}`);
  }
});

test('CR5: tchar names, digit-leading schemes and multi-segment HMAC stay out of SendResult.error and console.error', async t => {
  for (const [name, make] of [
    ['grave-accent parameter in a header', () => Object.assign(new Error(`Rejected. Authorization: Custom id=qa, x${GRAVE}proof=${TCHAR_PROOF}. Retry later`), { statusCode: 401 })],
    ['apostrophe parameter in a proxy header (JSON body)', () => graphError(403, stream(JSON.stringify({ error: { code: 'ErrorAccessDenied', message: `Proxy-Authorization: Custom id=qa, x'proof=${TCHAR_PROOF}. Retry later` } })))],
    ['digit-leading single credential', () => Object.assign(new Error(`Authorization: 42Scheme ${TCHAR_PROOF}. Retry later`), { statusCode: 401 })],
    ['headerless ACME-WEST-HMAC-SHA256', () => graphError(401, { error: { code: 'InvalidAuthenticationToken', message: `ACME-WEST-HMAC-SHA256 Signature=${TCHAR_PROOF}. Retry later` } })],
    ['headerless A-B-C-HMAC-SHA512-256', () => graphError(401, `A-B-C-HMAC-SHA512-256 x${GRAVE}sig=${TCHAR_PROOF}. Retry later`)],
    ['single-quoted Digest wrapper', () => Object.assign(new Error(`'Digest username="qa", response="${TCHAR_PROOF}"'. Retry later`), { statusCode: 401 })],
  ] as const) {
    await t.test(name, async st => {
      useEnv(st, { ...AZURE }); const errors = quiet(st);
      transports(st, { graph: async () => { throw make(); } });
      const result = await sendEmail(MESSAGE);
      const logged = errors.map(args => args.map(String).join(' ')).join('\n');
      assert.equal(result.ok, false);
      for (const text of [result.error!, logged]) assert.ok(!text.includes(TCHAR_PROOF), `${name}: ${text}`);
      assert.match(result.error!, /\[REDACTED\]'?\. Retry later\. Check Entra ID Mail\.Send/);
      assert.ok(result.error!.length <= 280);
    });
  }
});

test('CR5: the whole-token headerless scan stays linear on repeated -HMAC- near-misses and still redacts valid input', () => {
  const time = (input: string) => { const started = performance.now(); sanitizeMailerError(input, 280, Number.POSITIVE_INFINITY); return performance.now() - started; };
  for (const make of [
    (n: number) => 'a-HMAC-'.repeat(Math.ceil(n / 7)), // one 98 KB token, repeated -HMAC- segments, zero spaces
    (n: number) => 'a-HMAC-b '.repeat(Math.ceil(n / 9)), // many valid scheme tokens with no directive after them
    (n: number) => "a'".repeat(n / 2), // apostrophes are token characters: no mid-token restarts
    (n: number) => `Digest a=1${' '.repeat(n)}`,
  ]) {
    time(make(12_000)); // warm-up
    const small = time(make(12_000));
    const large = time(make(98_000));
    assert.ok(large < 250, `98 KB scan took ${large.toFixed(1)} ms`);
    assert.ok(large < Math.max(small, 1) * 40, `non-linear growth: 12 KB ${small.toFixed(1)} ms -> 98 KB ${large.toFixed(1)} ms`);
  }
  const valid = `${'a-HMAC-'.repeat(2000)}x Signature=${TCHAR_PROOF}. Retry later`;
  const clean = sanitizeMailerError(valid, 280, Number.POSITIVE_INFINITY);
  assert.ok(!clean.includes(TCHAR_PROOF));
  assert.ok(clean.endsWith('…') || clean.endsWith('[REDACTED]. Retry later'));
  assert.equal(sanitizeMailerError(`AWS4-HMAC-SHA256 Credential=K/x, Signature=${TCHAR_PROOF} rejected`), 'AWS4-HMAC-SHA256 [REDACTED] rejected');
});

// ── Code review run 6 regressions ───────────────────────────────────────────

const WRAP_PROOF = 'SyntheticWrapProof6060';
/** Unwrapped token values with internal, repeated, leading and trailing ' and ` characters. */
const QUOTE_TOKEN_VALUES = [
  `sec'ret${WRAP_PROOF}`, `sec${GRAVE}ret${WRAP_PROOF}`, `sec'ret${WRAP_PROOF}'`, `'sec'ret${WRAP_PROOF}`,
  `${GRAVE}sec${GRAVE}ret${WRAP_PROOF}${GRAVE}`, `s''e${GRAVE}${GRAVE}c${WRAP_PROOF}`,
];
const QUOTE_TOKEN_FORMS = (v: string) => [
  [`Authorization: Custom a=${v}. Retry later`, 'Authorization: [REDACTED]. Retry later'],
  [`Authorization: Custom id=1, a=${v}. Retry later`, 'Authorization: [REDACTED]. Retry later'],
  [`Proxy-Authorization: Custom id=1, a=${v}. Retry later`, 'Proxy-Authorization: [REDACTED]. Retry later'],
  [`Authorization: Bearer ${v}. Retry later`, 'Authorization: [REDACTED]. Retry later'],
  [`Digest username=qa, response=${v}. Retry later`, 'Digest [REDACTED]. Retry later'],
  [`HOBA a=${v} then text`, 'HOBA [REDACTED] then text'],
  [`ACME-WEST-HMAC-SHA256 Signature=${v}. Retry later`, 'ACME-WEST-HMAC-SHA256 [REDACTED]. Retry later'],
  [`token Bearer ${v}. Retry later`, 'token Bearer [REDACTED]. Retry later'],
] as const;

test('CR6: unwrapped token values containing apostrophes and grave accents are redacted in full on every auth path', () => {
  for (const value of QUOTE_TOKEN_VALUES) {
    for (const [input, expected] of QUOTE_TOKEN_FORMS(value)) {
      const clean = sanitizeMailerError(input);
      assert.ok(!clean.includes(WRAP_PROOF) && !clean.includes('ret'), `${input} -> ${clean}`);
      if (value.startsWith("'")) {
        // An opening quote with no clean close is ambiguous: the rest is omitted, never leaked.
        const omittedTail = expected.slice(0, expected.indexOf('[REDACTED]') + '[REDACTED]'.length);
        assert.ok(clean === expected || clean === omittedTail, `${input} -> ${clean}`);
      } else {
        assert.equal(clean, expected, input);
      }
    }
  }
  // Single-quoted values outside a wrapper close only at a real boundary.
  assert.equal(sanitizeMailerError(`Authorization: Custom a='quoted value ${WRAP_PROOF}'. Retry later`), 'Authorization: [REDACTED]. Retry later');
});

test('CR6: wrappers still close values only with their own character; key/value pairs keep unwrapped rules', () => {
  for (const [input, expected] of [
    [`'Authorization: Bearer ${WRAP_PROOF}' was sent`, "'Authorization: [REDACTED]' was sent"],
    [`${GRAVE}Authorization: Bearer ${WRAP_PROOF}${GRAVE} was sent`, `${GRAVE}Authorization: [REDACTED]${GRAVE} was sent`],
    [`'Digest username="qa", response="${WRAP_PROOF}"' rejected`, "'Digest [REDACTED]' rejected"],
    [`${GRAVE}Digest username=qa, response=${WRAP_PROOF}${GRAVE} rejected`, `${GRAVE}Digest [REDACTED]${GRAVE} rejected`],
    // Inside an apostrophe wrapper a grave accent is ordinary, and vice versa.
    [`'Authorization: Custom a=x${GRAVE}${WRAP_PROOF}' sent`, "'Authorization: [REDACTED]' sent"],
    [`${GRAVE}Authorization: Custom a=x'${WRAP_PROOF}${GRAVE} sent`, `${GRAVE}Authorization: [REDACTED]${GRAVE} sent`],
    [`${GRAVE}Digest response=x'${WRAP_PROOF}${GRAVE} rejected`, `${GRAVE}Digest [REDACTED]${GRAVE} rejected`],
    [`x 'Bearer ${WRAP_PROOF}' y`, "x 'Bearer [REDACTED]' y"],
    [`x ${GRAVE}Bearer ${WRAP_PROOF}${GRAVE} y`, `x ${GRAVE}Bearer [REDACTED]${GRAVE} y`],
    // Keys closed by their own quote are key/value pairs, not outer wrappers.
    [`{'Authorization': 'Bearer ${WRAP_PROOF}', 'x': 1}`, "{'Authorization': [REDACTED], 'x': 1}"],
    [`{"Authorization": "Bearer ${WRAP_PROOF}", "status": 401}`, '{"Authorization": [REDACTED], "status": 401}'],
    [`'Authorization': Bearer sec'ret${WRAP_PROOF}, next`, "'Authorization': [REDACTED], next"],
  ] as const) {
    const clean = sanitizeMailerError(input);
    assert.equal(clean, expected, input);
    assert.ok(!clean.includes(WRAP_PROOF));
  }
});

test('CR6: quote-bearing unwrapped token values stay out of SendResult.error and console.error', async t => {
  for (const [name, make] of [
    ['Authorization header', () => Object.assign(new Error(`Rejected. Authorization: Custom id=1, a=sec'ret${WRAP_PROOF}'. Retry later`), { statusCode: 401 })],
    ['Proxy-Authorization in a JSON body', () => graphError(403, stream(JSON.stringify({ error: { code: 'ErrorAccessDenied', message: `Proxy-Authorization: Custom a=sec${GRAVE}ret${WRAP_PROOF}. Retry later` } })))],
    ['headerless Digest', () => graphError(401, `Digest username=qa, response=sec'ret${WRAP_PROOF}'. Retry later`)],
    ['headerless HOBA', () => graphError(401, { error: { code: 'InvalidAuthenticationToken', message: `HOBA a=${GRAVE}sec${GRAVE}ret${WRAP_PROOF}${GRAVE}. Retry later` } })],
    ['headerless ACME-WEST-HMAC-SHA256', () => Object.assign(new Error(`ACME-WEST-HMAC-SHA256 Signature=s''e${WRAP_PROOF}. Retry later`), { statusCode: 401 })],
    ['headerless Bearer', () => Object.assign(new Error(`token Bearer sec'ret${WRAP_PROOF}. Retry later`), { statusCode: 401 })],
  ] as const) {
    await t.test(name, async st => {
      useEnv(st, { ...AZURE }); const errors = quiet(st);
      transports(st, { graph: async () => { throw make(); } });
      const result = await sendEmail(MESSAGE);
      const logged = errors.map(args => args.map(String).join(' ')).join('\n');
      assert.equal(result.ok, false);
      for (const text of [result.error!, logged]) assert.ok(!text.includes(WRAP_PROOF) && !text.includes("ret'"), `${name}: ${text}`);
      assert.match(result.error!, /\[REDACTED\]\. Retry later\. Check Entra ID Mail\.Send/);
      assert.ok(result.error!.length <= 280);
    });
  }
});

test('CR6: wrapper-aware matchers stay linear on quote-heavy near-miss inputs', () => {
  const time = (input: string) => { const started = performance.now(); sanitizeMailerError(input, 280, Number.POSITIVE_INFINITY); return performance.now() - started; };
  for (const make of [
    (n: number) => 'a-HMAC-'.repeat(Math.ceil(n / 7)),
    (n: number) => "a'".repeat(n / 2),
    (n: number) => `Authorization: Custom a='${"x'y".repeat(Math.ceil(n / 3))}`,
    (n: number) => `Authorization: Custom a=${`${GRAVE}x`.repeat(n / 2)}`,
    (n: number) => `Bearer ${"'a".repeat(n / 2)}`,
    (n: number) => `'Digest a=1${' '.repeat(n)}`,
  ]) {
    time(make(12_000)); // warm-up
    const small = time(make(12_000));
    const large = time(make(98_000));
    assert.ok(large < 250, `98 KB scan took ${large.toFixed(1)} ms`);
    assert.ok(large < Math.max(small, 1) * 40, `non-linear growth: 12 KB ${small.toFixed(1)} ms -> 98 KB ${large.toFixed(1)} ms`);
  }
});

// ── Code review run 7 regressions ───────────────────────────────────────────

const CONT_PROOF = 'SyntheticContProof7070';
const CONTINUATIONS = ['.-tail', '._tail', '..tail', '.~tail', '!tail', ':tail', '?tail', '/tail', '=tail'];
const continuationForms = (v: string) => [
  `Authorization: Custom a=${v}. Retry later`,
  `Authorization: Custom id=1, a=${v}. Retry later`,
  `Proxy-Authorization: Custom id=1, a=${v}. Retry later`,
  `Digest username=qa, response=${v}. Retry later`,
  `HOBA a=${v} then text`,
  `ACME-WEST-HMAC-SHA256 Signature=${v}. Retry later`,
  `${GRAVE}Authorization: Custom a=${v}${GRAVE} sent`,
  `${GRAVE}Digest response=${v}${GRAVE} sent`,
];

test('CR7: a leading-apostrophe token with any continuation after an internal quote is redacted whole', () => {
  for (const continuation of CONTINUATIONS) {
    for (const input of continuationForms(`'sec'${continuation}${CONT_PROOF}`)) {
      const clean = sanitizeMailerError(input);
      assert.ok(!clean.includes(CONT_PROOF) && !clean.includes('tail'), `${input} -> ${clean}`);
      assert.match(clean, /\[REDACTED\]/);
    }
  }
  // Grave-wrapped: the closing grave accent is kept, never consumed.
  assert.equal(sanitizeMailerError(`${GRAVE}Authorization: Custom a='sec'.-tail${CONT_PROOF}${GRAVE} sent`), `${GRAVE}Authorization: [REDACTED]${GRAVE} sent`);
  assert.equal(sanitizeMailerError(`${GRAVE}Authorization: Custom a='sec'ret${CONT_PROOF}${GRAVE} sent`), `${GRAVE}Authorization: [REDACTED]${GRAVE} sent`);
});

test('CR7: genuine closing quotes still close; trailing sentence periods and wrappers are kept', () => {
  for (const [input, expected] of [
    [`Authorization: Custom a='secret${CONT_PROOF}'. Retry later`, 'Authorization: [REDACTED]. Retry later'],
    [`Authorization: Custom a='secret${CONT_PROOF}'.`, 'Authorization: [REDACTED].'],
    [`Authorization: Custom a='secret${CONT_PROOF}'`, 'Authorization: [REDACTED]'],
    [`Authorization: Custom a='secret${CONT_PROOF}'; request rejected`, 'Authorization: [REDACTED]; request rejected'],
    [`(Authorization: Custom a='secret${CONT_PROOF}') rejected`, '(Authorization: [REDACTED]) rejected'],
    [`Digest response='secret${CONT_PROOF}'. Retry later`, 'Digest [REDACTED]. Retry later'],
    [`'Authorization: Custom a="x${CONT_PROOF}"' sent`, "'Authorization: [REDACTED]' sent"],
    [`'Authorization: Bearer ${CONT_PROOF}' sent`, "'Authorization: [REDACTED]' sent"],
    [`{'Authorization': 'Bearer ${CONT_PROOF}', 'x': 1}`, "{'Authorization': [REDACTED], 'x': 1}"],
  ] as const) {
    assert.equal(sanitizeMailerError(input), expected, input);
  }
});

test('CR7: period-plus-symbol continuations stay out of SendResult.error and console.error', async t => {
  for (const [name, make] of [
    ['Authorization', () => Object.assign(new Error(`Rejected. Authorization: Custom id=1, a='sec'.-tail${CONT_PROOF}. Retry later`), { statusCode: 401 })],
    ['Proxy-Authorization (JSON body)', () => graphError(403, stream(JSON.stringify({ error: { code: 'ErrorAccessDenied', message: `Proxy-Authorization: Custom a='sec'._tail${CONT_PROOF}. Retry later` } })))],
    ['headerless Digest', () => graphError(401, `Digest username=qa, response='sec'..tail${CONT_PROOF}. Retry later`)],
    ['headerless HOBA', () => graphError(401, { error: { code: 'InvalidAuthenticationToken', message: `HOBA a='sec'.~tail${CONT_PROOF}. Retry later` } })],
    ['headerless ACME-WEST-HMAC-SHA256', () => Object.assign(new Error(`ACME-WEST-HMAC-SHA256 Signature='sec'!tail${CONT_PROOF}. Retry later`), { statusCode: 401 })],
    ['grave-wrapped Authorization', () => Object.assign(new Error(`${GRAVE}Authorization: Custom a='sec'.-tail${CONT_PROOF}${GRAVE}. Retry later`), { statusCode: 401 })],
  ] as const) {
    await t.test(name, async st => {
      useEnv(st, { ...AZURE }); const errors = quiet(st);
      transports(st, { graph: async () => { throw make(); } });
      const result = await sendEmail(MESSAGE);
      const logged = errors.map(args => args.map(String).join(' ')).join('\n');
      assert.equal(result.ok, false);
      for (const text of [result.error!, logged]) assert.ok(!text.includes(CONT_PROOF) && !text.includes('tail'), `${name}: ${text}`);
      assert.match(result.error!, /\[REDACTED\]/);
      assert.match(result.error!, AUTH_HINT);
      assert.ok(result.error!.length <= 280);
    });
  }
});

test('CR7: boundary-aware single quotes stay linear on quote-period-symbol near-misses', () => {
  const time = (input: string) => { const started = performance.now(); sanitizeMailerError(input, 280, Number.POSITIVE_INFINITY); return performance.now() - started; };
  for (const make of [
    (n: number) => `Authorization: Custom a='${"x'.-".repeat(Math.ceil(n / 4))}`,
    (n: number) => `${GRAVE}Authorization: Custom a='${"x'.-".repeat(Math.ceil(n / 4))}`,
    (n: number) => `Authorization: Custom ${"a='x'.- ".repeat(Math.ceil(n / 8))}`,
    (n: number) => `Digest response='${"'!".repeat(n / 2)}`,
  ]) {
    time(make(12_000)); // warm-up
    const small = time(make(12_000));
    const large = time(make(98_000));
    assert.ok(large < 250, `98 KB scan took ${large.toFixed(1)} ms`);
    assert.ok(large < Math.max(small, 1) * 40, `non-linear growth: 12 KB ${small.toFixed(1)} ms -> 98 KB ${large.toFixed(1)} ms`);
  }
});
