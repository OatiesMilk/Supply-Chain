import nodemailer from 'nodemailer';
// Loaded at startup, not with import() on first send: under the dev server
// (tsx watch), dynamically importing @azure/identity froze the whole process,
// so the first Graph email (e.g. a delivery marked Accomplished) hung the API.
import { ClientSecretCredential } from '@azure/identity';
import { Client as GraphClient } from '@microsoft/microsoft-graph-client';
import { TokenCredentialAuthenticationProvider } from '@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials';
import { resolveMailProvider, type SendMethod } from './mailProvider';

export type { SendMethod } from './mailProvider';

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Optional file attachments; omitted by every existing text-only caller. */
  attachments?: MailAttachment[];
}

export interface SendResult {
  ok: boolean;
  method: SendMethod;
  error?: string;
}

// ─── Error sanitizing (shared by Graph and SMTP) ────────────────────────────

export const MAILER_ERROR_MAX_LENGTH = 280;

// Quoted values may be cut off by the body cap: an unterminated quote runs to the end,
// including one whose last character is a dangling escape backslash.
const DQ = String.raw`"(?:[^"\\]|\\.)*(?:"|\\?$)`;
const SQ = String.raw`'(?:[^'\\]|\\.)*(?:'|\\?$)`;
const QUOTED = `(?:${DQ}|${SQ})`;
const BARE = String.raw`[^\s;,&"'}\]]+`;
/**
 * RFC 9110 §5.6.2 `token` (auth schemes and auth-param names): the complete tchar set,
 * letters, digits and ! # $ % & ' * + - . ^ _ ` | ~ (\x60 is the grave accent).
 */
const TOKEN_CHAR = String.raw`[A-Za-z0-9!#$%&'*+.^_\x60|~-]`;
const TOKEN = `${TOKEN_CHAR}+`;
/**
 * A real closing boundary after a single quote: end of text, whitespace, `,` `;` `)` `]` `}`,
 * or sentence punctuation `. : ! ?` that is itself followed by whitespace or the end.
 */
const CLOSE_BOUNDARY = String.raw`(?:$|[\s,;)\]}]|[.:!?](?:\s|$))`;
/**
 * Single-quoted value outside any wrapper. A quote is internal unless a real closing
 * boundary follows it, so ANY continuation (`'sec'ret`, `'sec'.-tail`, `'sec'!t`, `'sec'/t`)
 * stays inside the value, while `'secret'. Retry later` and `'secret'.` still close.
 * The three loop alternatives are mutually disjoint by first character, and the closing
 * quote must itself sit at a boundary, so a later failure can never back off onto an
 * internal quote: strictly linear, and never a partial value.
 */
const SQ_UNWRAPPED = String.raw`'(?:[^'\\]|\\.|'(?!${CLOSE_BOUNDARY}))*(?:'(?=${CLOSE_BOUNDARY})|\\?$)`;
/** Grave-wrapped variant: a grave accent is also a boundary and ends an unterminated quote. */
const CLOSE_BOUNDARY_GRAVE = String.raw`(?:$|[\s,;)\]}\x60]|[.:!?](?:\s|$|\x60))`;
const SQ_IN_GRAVE = String.raw`'(?:[^'\\\x60]|\\.|'(?!${CLOSE_BOUNDARY_GRAVE}))*(?:'(?=${CLOSE_BOUNDARY_GRAVE})|\\?$|(?=\x60))`;

/**
 * Wrapper modes for bare auth values: 0 = unwrapped, 1 = opened by an apostrophe,
 * 2 = opened by a grave accent. Unwrapped values consume ' and ` as ordinary RFC 9110
 * token characters; inside a wrapper ONLY that wrapper's character closes the value.
 */
type WrapperMode = 0 | 1 | 2;
interface AuthPatterns { value: string; headerlessDirectives: RegExp }
function buildAuthPatterns(mode: WrapperMode): AuthPatterns {
  const closer = ['', "'", String.raw`\x60`][mode];
  const token = mode === 0 ? TOKEN : String.raw`[A-Za-z0-9!#$%&*+.^_|~${mode === 1 ? String.raw`\x60` : "'"}-]+`;
  // A bare value: semicolons are valid INSIDE it (AWS4 `SignedHeaders=host;x-amz-date`), but it
  // never ends with sentence punctuation, so a clause such as `. Retry later` stays readable.
  const bare = String.raw`[^\s,"${closer}]*[^\s,"${closer}.;:!?)]`;
  // Unwrapped: boundary-aware single quotes. Apostrophe-wrapped: a single quote closes the
  // OUTER wrapper, so only double-quoted strings. Grave-wrapped: single quotes are ordinary
  // and the grave accent bounds them.
  const quoted = mode === 0 ? `(?:${DQ}|${SQ_UNWRAPPED})` : mode === 1 ? DQ : `(?:${DQ}|${SQ_IN_GRAVE})`;
  const param = String.raw`${token}\s*=\s*(?:${quoted}|${bare})`;
  // Further key=value directives separated by commas, semicolons or whitespace (Digest
  // username=/realm=/nonce=/response=, AWS4 Credential=/SignedHeaders=/Signature=). Anything
  // that still looks like a directive is consumed: an ambiguous boundary is omitted, not leaked.
  const more = String.raw`(?:(?:\s*[,;]\s*|\s+)${param})*`;
  const directive = String.raw`(?:${token}\s*=\s*)?(?:${quoted}|${bare})`;
  return {
    // A whole Authorization value: quoted string, or [any token scheme] directive[, key=value...].
    value: String.raw`(?:${quoted}|(?:${token}\s+)?${directive}${more})`,
    // Sticky: the directive list that must directly follow a headerless multi-part scheme.
    headerlessDirectives: new RegExp(String.raw`\s+(?!\[REDACTED)${param}${more}`, 'y'),
  };
}
const AUTH: Record<WrapperMode, AuthPatterns> = { 0: buildAuthPatterns(0), 1: buildAuthPatterns(1), 2: buildAuthPatterns(2) };
const HEADER = String.raw`\b((?:proxy-)?authorization)`;
/**
 * Authorization / Proxy-Authorization redaction, wrapper-aware. Wrapped forms run first:
 * `'Authorization: …'` / `\`Authorization: …\`` (the key is NOT closed by its quote). A key
 * closed by its own quote (`'Authorization': 'Bearer …'`, JSON keys) is a key/value pair and
 * uses the unwrapped value rules, as does a plain header.
 */
const AUTH_HEADER_REPLACERS: Array<[RegExp, string]> = [
  [new RegExp(String.raw`(?<=')${HEADER}(\s*[:=]\s*)(?!\[REDACTED)${AUTH[1].value}`, 'gi'), '$1$2[REDACTED]'],
  [new RegExp(String.raw`(?<=\x60)${HEADER}(\s*[:=]\s*)(?!\[REDACTED)${AUTH[2].value}`, 'gi'), '$1$2[REDACTED]'],
  [new RegExp(String.raw`(?<=(['"\x60]))${HEADER}(\1\s*[:=]\s*)(?!\[REDACTED)${AUTH[0].value}`, 'gi'), '$2$3[REDACTED]'],
  [new RegExp(String.raw`(?<!['\x60])${HEADER}(["']?\s*[:=]\s*)(?!\[REDACTED)${AUTH[0].value}`, 'gi'), '$1$2[REDACTED]'],
];
/** Headerless Bearer, wrapper-aware in the same way (token68 values; trailing punctuation kept). */
const BEARER_REPLACERS: RegExp[] = [
  /(?<=')(Bearer)\s+(?!\[REDACTED)[^\s"',;]*[^\s"',;.:!?)]/gi,
  /(?<=\x60)(Bearer)\s+(?!\[REDACTED)[^\s"\x60,;]*[^\s"\x60,;.:!?)]/gi,
  /(?<!['\x60])\b(Bearer)\s+(?!\[REDACTED)[^\s",;]*[^\s",;.:!?)]/gi,
];

/**
 * Multi-part auth schemes whose bare (headerless) `key=value` directive lists are redacted
 * whole: Digest, HOBA, Mutual, vapid, SCRAM-SHA-<digits>(-PLUS) and any token with a
 * non-empty prefix and suffix around `-HMAC-` (AWS4-HMAC-SHA256, ACME-WEST-HMAC-SHA256,
 * A-B-C-HMAC-SHA512-256). A linear predicate over one whole token; no backtracking.
 */
function isMultipartScheme(scheme: string): boolean {
  const upper = scheme.toUpperCase();
  if (upper === 'DIGEST' || upper === 'HOBA' || upper === 'MUTUAL' || upper === 'VAPID') return true;
  if (/^SCRAM-SHA-\d+(?:-PLUS)?$/.test(upper)) return true;
  const hmac = upper.indexOf('-HMAC-', 1);
  return hmac > 0 && hmac + '-HMAC-'.length < upper.length;
}
const WHOLE_TOKEN = new RegExp(TOKEN, 'g');

/**
 * Redacts headerless multi-part credentials (`Digest username=…, response=…`). Whole tokens
 * are visited once each, left to right, so a failed candidate never restarts a scan inside
 * itself: O(n) even for a 98 KB `a-HMAC-a-HMAC-…` near-miss with no spaces. A wrapping
 * apostrophe or grave accent (e.g. `'Digest username=…'`) is not part of the scheme.
 */
function redactHeaderlessSchemes(text: string): string {
  let out = '';
  let copied = 0;
  WHOLE_TOKEN.lastIndex = 0;
  for (let match = WHOLE_TOKEN.exec(text); match; match = WHOLE_TOKEN.exec(text)) {
    const token = match[0];
    const wrapper = /^['\x60]*/.exec(token)![0].length;
    const scheme = token.slice(wrapper);
    if (!scheme || !isMultipartScheme(scheme)) continue;
    const end = match.index + token.length;
    // The opening wrapper (if any) decides which character may close the directive values.
    const mode: WrapperMode = wrapper === 0 ? 0 : token[0] === "'" ? 1 : 2;
    const sticky = AUTH[mode].headerlessDirectives;
    sticky.lastIndex = end;
    const directives = sticky.exec(text);
    if (!directives) continue;
    out += `${text.slice(copied, match.index + wrapper)}${scheme} [REDACTED]`;
    copied = end + directives[0].length;
    WHOLE_TOKEN.lastIndex = copied;
  }
  return copied === 0 ? text : out + text.slice(copied);
}
/**
 * Upper bound on raw diagnostic text handed to the redaction regexes. Larger input is
 * omitted (never truncated unsanitized), so formatGraphError still returns the safe
 * status/code/request-id and hint, and redaction can never stall the event loop.
 */
export const SANITIZE_MAX_INPUT_CHARS = 8192;
const CREDENTIAL_KEYS = 'signature|credential|security[_-]?token|client[_-]?secret|client[_-]?assertion|access[_-]?token|refresh[_-]?token|id[_-]?token|password|passwd|pass|secret|api[_-]?key';

/**
 * One-line, bounded, secret-safe text for logs and stored diagnostics.
 * Redaction runs BEFORE truncation so a cut can never expose part of a secret.
 */
export function sanitizeMailerError(value: string, maxLength = MAILER_ERROR_MAX_LENGTH, maxInput = SANITIZE_MAX_INPUT_CHARS): string {
  if (typeof value !== 'string' || !value) return '';
  if (value.length > maxInput) return ''; // oversized raw diagnostics are omitted, not cut unsanitized
  let urlsAndTokens = value
    // URL/DSN credentials: complete (`scheme://user:pass@`) and clipped before `@`
    // (`scheme://user:pass…` to the end of the token). A host:port URL is left intact.
    // The lookbehind keeps the scheme scan from restarting inside a longer word.
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*):\/\/[^\s:@/]+:[^\s@/]*@/gi, '$1://[REDACTED]@')
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*):\/\/[^\s:@/?#]+:(?!\d+(?:[/?#\s]|$))[^\s@]*(?=\s|$)/gi, '$1://[REDACTED]')
    .replace(/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]');
  // The ENTIRE Authorization / Proxy-Authorization value in any scheme, multi-part
  // directives included, with bare, quoted or JSON keys, wrapper-aware.
  for (const [pattern, replacement] of AUTH_HEADER_REPLACERS) urlsAndTokens = urlsAndTokens.replace(pattern, replacement);
  let headerless = redactHeaderlessSchemes(urlsAndTokens);
  for (const pattern of BEARER_REPLACERS) headerless = headerless.replace(pattern, '$1 [REDACTED]');
  const redacted = headerless
    .replace(/\b(Basic|Negotiate|NTLM)\s+(?!\[REDACTED)[A-Za-z0-9+/=._~-]{6,}/gi, '$1 [REDACTED]')
    // Credential key/value pairs: bare (key=value), quoted JSON/JS ("key": "value") and truncated quotes.
    .replace(new RegExp(String.raw`\b(${CREDENTIAL_KEYS})(["']?\s*[:=]\s*)(?:${QUOTED}|${BARE})`, 'gi'), '$1$2[REDACTED]');
  // eslint-disable-next-line no-control-regex
  const oneLine = redacted.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (oneLine.length <= maxLength) return oneLine;
  return `${oneLine.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

// ─── Bounded error-body reading ─────────────────────────────────────────────

export const GRAPH_ERROR_BODY_MAX_BYTES = 4096;
/** Upper bound on time spent reading an error body, so a stalled stream cannot hang a send. */
export const GRAPH_ERROR_BODY_TIMEOUT_MS = 2000;
/** Per-field cap for known error fields taken from a plain-object body (keeps the total under the byte cap). */
const SAFE_FIELD_MAX_CHARS = 512;

const isObject = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null;
const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
/** Known diagnostic field, redacted BEFORE clipping so a cut can never strand a secret (e.g. a DSN before its `@`). */
const capped = (value: unknown, max = SAFE_FIELD_MAX_CHARS) => {
  const text = str(value);
  return text === undefined ? undefined : sanitizeMailerError(text, max) || undefined;
};

/** Drops a trailing, incomplete UTF-8 sequence so decoding never adds U+FFFD for a cut character. */
function completeUtf8(bytes: Uint8Array): Uint8Array {
  let lead = bytes.length - 1;
  while (lead >= 0 && bytes.length - lead <= 3 && (bytes[lead] & 0xC0) === 0x80) lead--;
  if (lead < 0) return bytes;
  const byte = bytes[lead];
  const need = byte >= 0xF0 ? 4 : byte >= 0xE0 ? 3 : byte >= 0xC0 ? 2 : 1;
  return need > 1 && bytes.length - lead < need ? bytes.subarray(0, lead) : bytes;
}
/** Decodes at most `maxBytes`; the decoded text never exceeds `maxBytes` UTF-8 bytes, even for invalid input. */
function utf8(bytes: Uint8Array, maxBytes: number): string {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(completeUtf8(bytes.subarray(0, Math.min(bytes.byteLength, maxBytes))));
  if (Buffer.byteLength(text) <= maxBytes) return text;
  // Invalid bytes decode to 3-byte U+FFFD: re-cut the (now valid) encoding at a character boundary.
  return completeUtf8(Buffer.from(text, 'utf8').subarray(0, maxBytes)).toString();
}
/** At most `maxBytes` of a string's UTF-8 encoding, without ever encoding the whole string. */
function boundedStringBytes(text: string, maxBytes: number): Uint8Array {
  // Every UTF-16 code unit encodes to at least one UTF-8 byte, so this prefix is enough.
  let prefix = text.slice(0, Math.max(0, maxBytes));
  const last = prefix.charCodeAt(prefix.length - 1);
  if (last >= 0xD800 && last <= 0xDBFF) prefix = prefix.slice(0, -1); // keep surrogate pairs whole
  return Buffer.from(prefix, 'utf8').subarray(0, maxBytes);
}
function toBytes(chunk: unknown, maxBytes: number): Uint8Array | null {
  if (typeof chunk === 'string') return boundedStringBytes(chunk, maxBytes);
  if (chunk instanceof Uint8Array) return chunk.subarray(0, maxBytes);
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk, 0, Math.min(chunk.byteLength, maxBytes));
  return null;
}

const TIMED_OUT = Symbol('timed-out');
/** Resolves to TIMED_OUT once the shared deadline passes, so a stalled body can never hang a send. */
function beforeDeadline<T>(promise: Promise<T>, deadline: number): Promise<T | typeof TIMED_OUT> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.resolve(TIMED_OUT);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<typeof TIMED_OUT>(resolve => { timer = setTimeout(() => resolve(TIMED_OUT), remaining); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Reads chunks until EOF, the byte cap, the deadline or a read error. Only the
 * remaining byte budget of each chunk is kept. Every started read is observed,
 * so a late rejection can never become an unhandledRejection, and `stop` tears
 * the source down on every non-EOF exit without awaiting a stalled cleanup.
 */
async function readChunks(next: () => Promise<IteratorResult<unknown>>, stop: () => void,
  maxBytes: number, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const kept = Buffer.alloc(maxBytes);
  let size = 0;
  let eof = false;
  try {
    while (size < maxBytes && Date.now() < deadline) {
      const pending = Promise.resolve().then(next);
      pending.catch(() => {});
      const step = await beforeDeadline(pending, deadline);
      if (step === TIMED_OUT) break;
      if (step.done) { eof = true; break; }
      const bytes = toBytes(step.value, maxBytes - size);
      if (!bytes) continue;
      const slice = bytes.subarray(0, maxBytes - size);
      kept.set(slice, size);
      size += slice.byteLength;
    }
  } catch {
    /* read error: keep what was read */
  } finally {
    if (!eof) { try { stop(); } catch { /* best-effort teardown */ } }
  }
  return utf8(kept.subarray(0, size), maxBytes);
}

const quietly = (result: unknown) => {
  if (isObject(result) && typeof result.then === 'function') (result as Promise<unknown>).then(undefined, () => {});
};

async function readWebStream(stream: any, maxBytes: number, timeoutMs: number): Promise<string> {
  if (stream.locked === true) return '';
  const reader = stream.getReader();
  try {
    return await readChunks(() => reader.read(), () => quietly(reader.cancel()), maxBytes, timeoutMs);
  } finally {
    try { reader.releaseLock(); } catch { /* a pending read keeps the lock; the stream was cancelled */ }
  }
}

async function readAsyncIterable(source: any, maxBytes: number, timeoutMs: number): Promise<string> {
  if (source.destroyed || source.readableEnded) return '';
  const iterator = source[Symbol.asyncIterator]();
  return readChunks(() => iterator.next(), () => {
    try { quietly(iterator.return?.()); } catch { /* iterator without a usable return() */ }
    try { source.destroy?.(); } catch { /* not a Node stream */ }
  }, maxBytes, timeoutMs);
}

/** Only known, safe, length-capped error fields; arbitrary objects may embed SDK config or credentials. */
function safeErrorFields(body: Record<string, any>, maxBytes: number): string {
  const nested = isObject(body.error) ? body.error : undefined;
  const inner = nested && isObject(nested.innerError) ? nested.innerError : undefined;
  const picked = {
    error: nested ? { code: capped(nested.code, 128), message: capped(nested.message), innerError: inner ? { 'request-id': capped(inner['request-id'], 128) } : undefined } : capped(body.error, 128),
    code: capped(body.code, 128), message: capped(body.message), error_description: capped(body.error_description),
  };
  const json = JSON.stringify(picked);
  return Buffer.byteLength(json) <= maxBytes ? json : '';
}

/** Reads at most `maxBytes` of an error body of any shape. Never throws and never reads unboundedly. */
export async function readBoundedBodyText(body: unknown, maxBytes = GRAPH_ERROR_BODY_MAX_BYTES, timeoutMs = GRAPH_ERROR_BODY_TIMEOUT_MS): Promise<string> {
  try {
    if (body === null || body === undefined) return '';
    if (typeof body === 'string') return utf8(boundedStringBytes(body, maxBytes), maxBytes);
    if (body instanceof Uint8Array) return utf8(body, maxBytes);
    if (!isObject(body)) return '';
    if (typeof body.getReader === 'function') return await readWebStream(body, maxBytes, timeoutMs);
    if (typeof body.text === 'function' && 'bodyUsed' in body) {
      // Fetch Response: read only through its stream. A Response-like object with no
      // bounded reader is never asked for text(), which could read without limit.
      if (body.bodyUsed === true) return '';
      if (isObject(body.body) && typeof body.body.getReader === 'function') return await readWebStream(body.body, maxBytes, timeoutMs);
      if (isObject(body.body) && typeof (body.body as any)[Symbol.asyncIterator] === 'function') return await readAsyncIterable(body.body, maxBytes, timeoutMs);
      return '';
    }
    if (typeof (body as any)[Symbol.asyncIterator] === 'function') return await readAsyncIterable(body, maxBytes, timeoutMs);
    return safeErrorFields(body, maxBytes);
  } catch {
    return '';
  }
}

// ─── Graph error formatting ─────────────────────────────────────────────────

const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;
const GRAPH_AUTH_HINT = 'Check Entra ID Mail.Send application permission, admin consent, client secret/tenant, and SMTP_FROM sender mailbox.';
const GRAPH_MAILBOX_HINT = 'Check that the SMTP_FROM sender mailbox exists in the configured Microsoft tenant.';
const AZURE_CREDENTIAL_HINT = 'Check AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET.';

function headerValue(headers: unknown, name: string): string | undefined {
  try {
    if (isObject(headers) && typeof headers.get === 'function') return str(headers.get(name));
  } catch { /* unreadable headers */ }
  return undefined;
}

/**
 * Turns a Graph SDK / Azure Identity failure into a concise, non-empty,
 * secret-safe diagnostic (<= 280 chars) plus a single-line log entry.
 */
export async function formatGraphError(err: unknown, options: { bodyTimeoutMs?: number } = {}): Promise<{ error: string; logLine: string }> {
  let statusCode: number | undefined;
  let code: string | undefined;
  let requestId: string | undefined;
  let message: string | undefined;
  let name: string | undefined;

  if (isObject(err)) {
    if (Number.isInteger(err.statusCode) && err.statusCode > 0) statusCode = err.statusCode;
    code = str(err.code) ?? str(err.errorResponse?.error);
    requestId = str(err.requestId) ?? headerValue(err.headers, 'request-id') ?? headerValue(err.headers, 'client-request-id');
    message = str(err.message) ?? str(err.errorResponse?.errorDescription) ?? str(err.errorResponse?.error_description);
    name = str(err.name);
    const bodyText = (await readBoundedBodyText(err.body ?? err.response, GRAPH_ERROR_BODY_MAX_BYTES, options.bodyTimeoutMs)).trim();
    if (bodyText) {
      // Structured bodies contribute ONLY known fields. One that fails to parse (for example
      // cut off by the byte cap) is discarded whole: raw partial JSON may carry credentials.
      const structured = bodyText.startsWith('{') || bodyText.startsWith('[');
      let parsed: unknown;
      if (structured) { try { parsed = JSON.parse(bodyText); } catch { parsed = undefined; } }
      if (isObject(parsed)) {
        const nested = isObject(parsed.error) ? parsed.error : undefined;
        code ??= str(nested?.code) ?? str(parsed.code) ?? str(parsed.error);
        message ??= str(nested?.message) ?? str(parsed.message) ?? str(parsed.error_description);
        requestId ??= str(isObject(nested?.innerError) ? nested!.innerError['request-id'] : undefined);
      } else if (!structured && !message) {
        message = str(bodyText.replace(/<[^>]*>/g, ' '));
      }
    }
  } else if (typeof err === 'string') {
    message = str(err);
  }

  if (code && !SAFE_CODE.test(code)) code = undefined;
  if (requestId && !SAFE_REQUEST_ID.test(requestId)) requestId = undefined;
  const credentialError = !statusCode && !!name && /^(AuthenticationError|CredentialUnavailableError|AggregateAuthenticationError)$/.test(name);
  if (!code && credentialError) code = name;

  const prefix = statusCode ? `Graph ${statusCode}${code ? ` (${code})` : ''}` : code ? `Graph error (${code})` : 'Graph send failed';
  const ref = requestId ? ` [request-id ${requestId}]` : '';
  const hint = statusCode === 401 || statusCode === 403 ? GRAPH_AUTH_HINT
    : statusCode === 404 ? GRAPH_MAILBOX_HINT
      : credentialError ? AZURE_CREDENTIAL_HINT : '';
  const fixed = `${prefix}${ref}` + (hint ? ` ${hint}` : '');
  // The detail gets whatever budget is left so the operational hint always survives.
  const budget = MAILER_ERROR_MAX_LENGTH - fixed.length - 4;
  const detail = message && budget > 8 ? sanitizeMailerError(message, budget) : '';
  const base = `${prefix}${ref}${detail ? `: ${detail}` : ''}`;
  const error = sanitizeMailerError(hint ? `${base}${/[.!?…]$/.test(base) ? ' ' : '. '}${hint}` : base) || 'Graph send failed';
  const logLine = sanitizeMailerError([
    statusCode ? `status=${statusCode}` : null, code ? `code=${code}` : null, requestId ? `requestId=${requestId}` : null, `error="${error}"`,
  ].filter(Boolean).join(' '), 600);
  return { error, logLine };
}

// ─── Sender parsing ─────────────────────────────────────────────────────────

export const DEFAULT_GRAPH_SENDER = 'no-reply@microgenesis.com';
const INVALID_SENDER = 'Invalid SMTP_FROM sender address for Microsoft Graph. Configure a valid email address or "Display Name <user@domain>".';
const ADDRESS = /^[^\s@<>()",;:\\[\]/?#%]+@[^\s@<>()",;:\\[\]/?#%]+\.[A-Za-z]{2,}$/;

/** Bare mailbox address for the Graph `/users/{id}/sendMail` path, from a bare or "Display Name <user@domain>" value. */
export function extractSenderAddress(rawFrom?: string | null): { ok: true; address: string } | { ok: false; error: string } {
  const raw = typeof rawFrom === 'string' ? rawFrom : '';
  if (/[\r\n]/.test(raw)) return { ok: false, error: INVALID_SENDER };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, address: DEFAULT_GRAPH_SENDER };
  let address = trimmed;
  if (/[<>]/.test(trimmed)) {
    const match = /<([^<>]+)>\s*$/.exec(trimmed);
    if (!match || /[<>]/.test(trimmed.slice(0, match.index))) return { ok: false, error: INVALID_SENDER };
    address = match[1].trim();
  }
  if (address.length > 254 || !ADDRESS.test(address)) return { ok: false, error: INVALID_SENDER };
  return { ok: true, address };
}

// ─── Microsoft Graph email ──────────────────────────────────────────────────

async function sendViaGraph(msg: MailMessage): Promise<SendResult> {
  const sender = extractSenderAddress(process.env.SMTP_FROM);
  // `'error' in` narrows under every tsconfig that compiles this file (the client typecheck includes it too).
  if ('error' in sender) {
    console.error('[Graph sendEmail]', sender.error);
    return { ok: false, method: 'graph', error: sender.error };
  }
  try {
    const credential = new ClientSecretCredential(
      process.env.AZURE_TENANT_ID!.trim(),
      process.env.AZURE_CLIENT_ID!.trim(),
      process.env.AZURE_CLIENT_SECRET!.trim(),
    );

    const authProvider = new TokenCredentialAuthenticationProvider(credential, {
      scopes: ['https://graph.microsoft.com/.default'],
    });

    const client = GraphClient.initWithMiddleware({ authProvider });

    await client.api(`/users/${encodeURIComponent(sender.address)}/sendMail`).post({
      message: {
        subject: msg.subject,
        body: {
          contentType: msg.html ? 'HTML' : 'Text',
          content: msg.html || msg.text,
        },
        toRecipients: msg.to.split(',').map(addr => ({
          emailAddress: { address: addr.trim() },
        })),
        ...(msg.attachments?.length ? {
          attachments: msg.attachments.map(a => ({
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: a.filename,
            contentType: a.contentType,
            contentBytes: a.content.toString('base64'),
          })),
        } : {}),
      },
      saveToSentItems: false,
    });

    return { ok: true, method: 'graph' };
  } catch (err: unknown) {
    const formatted = await formatGraphError(err);
    console.error('[Graph sendEmail]', formatted.logLine);
    return { ok: false, method: 'graph', error: formatted.error };
  }
}

// ─── SMTP email ─────────────────────────────────────────────────────────────

async function sendViaSMTP(msg: MailMessage): Promise<SendResult> {
  // Deliberately outside the try: an unexpected setup throw reaches Express error middleware.
  const transport = nodemailer.createTransport({
    // Trimmed, exactly as resolveMailProvider and /integration-status see it.
    host: process.env.SMTP_HOST?.trim(),
    port: Number(process.env.SMTP_PORT) || 587,
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined,
  });

  try {
    await transport.sendMail({
      from: process.env.SMTP_FROM || 'Microgenesis Supply Chain Portal <no-reply@microgenesis.example>',
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      ...(msg.html ? { html: msg.html } : {}),
      ...(msg.attachments?.length ? {
        attachments: msg.attachments.map(a => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
      } : {}),
    });
    return { ok: true, method: 'smtp' };
  } catch (err: unknown) {
    const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    const error = sanitizeMailerError(raw) || 'SMTP email delivery failed.';
    console.error('[SMTP sendEmail]', error);
    return { ok: false, method: 'smtp', error };
  }
}

// ─── Mock (console) email ───────────────────────────────────────────────────

async function sendViaMock(msg: MailMessage): Promise<SendResult> {
  console.log('--- [MOCK EMAIL] ---------------------------------------');
  console.log(`To: ${msg.to}\nSubject: ${msg.subject}\n\n${msg.text}`);
  // Attachment names and sizes only; binary contents are never logged.
  for (const a of msg.attachments ?? []) console.log(`Attachment: ${a.filename} (${a.contentType}, ${a.content.length} bytes)`);
  console.log('----------------------------------------------------------');
  return { ok: true, method: 'mock' };
}

// ─── Unified entry point ────────────────────────────────────────────────────

/**
 * Sends through the provider chosen by resolveMailProvider (MAIL_PROVIDER,
 * default auto: Graph -> SMTP -> mock). A misconfigured or failing provider
 * returns { ok: false } truthfully; it never falls back to another provider.
 */
export async function sendEmail(msg: MailMessage): Promise<SendResult> {
  const resolved = resolveMailProvider(process.env);
  if (!resolved.configured) {
    const error = resolved.configError ?? 'Mail provider is not configured.';
    console.error('[Mail config]', error);
    return { ok: false, method: resolved.method, error };
  }
  if (resolved.method === 'graph') return sendViaGraph(msg);
  if (resolved.method === 'smtp') return sendViaSMTP(msg);
  return sendViaMock(msg);
}

// Legacy aliases — used by existing code (notify.ts, index.ts)
export const sendMail = sendEmail;
export const sendMailReal = sendEmail;
