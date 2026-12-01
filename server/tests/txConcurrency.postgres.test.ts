// Must stay the first import: blanks provider env before src/db.ts runs dotenv.config().
import { blankProviderEnv } from './isolateProviderEnv';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';

// Issue 1 against a real disposable PostgreSQL database (TX_TEST_DATABASE_URL,
// a local *_test/*_sandbox database; the suite is skipped without it). Run it
// serially: node --import tsx --test --test-concurrency=1 tests/txConcurrency.postgres.test.ts
//
// 1. Child processes run with `node --trace-deprecation` (pg's notice fires once
//    per process) and must emit ZERO "client.query() when the client is already
//    executing a query" warnings for the corrected application paths.
// 2. Prisma 7.10's own multi-relation `include` fan-out inside an interactive
//    transaction is recorded as a diagnostic (upstream behavior, pg@9 guard).
// 3. The real users DELETE route (409 and 200) and requestLabels(tx, rows) with
//    a company row and a supplier row run against PostgreSQL.

const target = process.env.TX_TEST_DATABASE_URL;
const options = { skip: !target, timeout: 180_000 };
const OVERLAP_WARNING = 'Calling client.query() when the client is already executing a query';
const PROBE = path.join(__dirname, 'txConcurrencyProbe.ts');
const prefix = `txc-${randomUUID().slice(0, 8)}`;
const ids = { admin: `${prefix}-admin`, keep: `${prefix}-keep`, linked: `${prefix}-linked`, clean: `${prefix}-clean`, am: `${prefix}-am`, category: `${prefix}-cat` };

async function guardAndLoad() {
  const database = decodeURIComponent(new URL(target!).pathname.slice(1));
  blankProviderEnv();
  process.env.DATABASE_URL = target;
  // Same strict guard as the child probe (127.0.0.1 authority, *_test/*_sandbox, no ?host= overrides).
  const { assertDisposableProbeTarget } = await import('./txConcurrencyProbe');
  assertDisposableProbeTarget(target);
  const backfill = await import('../src/services/permissionBackfill');
  backfill.assertPermissionBackfillTarget({ DATABASE_URL: target!, NODE_ENV: 'test', PERMISSION_BACKFILL_DATABASE: database });
  const [{ prisma }, users, labels, auth] = await Promise.all([
    import('../src/db'), import('../src/routes/users'), import('../src/services/masterDataRequests'), import('../src/middleware/auth'),
  ]);
  return { prisma, usersRoutes: users.default, requestLabels: labels.requestLabels, signToken: auth.signToken };
}

interface ProbeResult { scenario: string; detail: unknown; overlaps: { source: string; frames: string[] }[]; warnings: string[]; stderr: string }

function runProbe(scenario: string, probeIds: Record<string, string>): Promise<ProbeResult> {
  const env: NodeJS.ProcessEnv = { ...process.env, TX_PROBE_DATABASE_URL: target, DATABASE_URL: target, TX_PROBE_IDS: JSON.stringify(probeIds), NODE_OPTIONS: '' };
  for (const key of Object.keys(env)) if (/^(AZURE_|SMTP_|SUPABASE_|NOTION_|BILLING_NOTIFICATION_|MAIL_PROVIDER$)/.test(key)) env[key] = '';
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--trace-deprecation', '--import', 'tsx', PROBE, scenario], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill(), 60_000);
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      const line = stdout.split('\n').find(row => row.startsWith('TX_PROBE_RESULT '));
      if (code !== 0 || !line) return reject(new Error(`probe ${scenario} exited ${code}: ${stderr.split('\n').filter(row => row.includes('TX_PROBE_ERROR')).join(' ') || 'no result'}`));
      const parsed = JSON.parse(line.slice('TX_PROBE_RESULT '.length));
      const warnings = stderr.split('\n').filter(row => row.includes('DeprecationWarning') && row.includes(OVERLAP_WARNING));
      resolve({ ...parsed, warnings, stderr });
    });
  });
}

test('tx concurrency on PostgreSQL: corrected paths emit no pg overlap warning; live users DELETE and requestLabels', options, async t => {
  const m = await guardAndLoad();
  const { prisma } = m;
  const previousMode = process.env.PERMISSION_MODE;
  process.env.PERMISSION_MODE = 'LEGACY';
  const userIds = [ids.admin, ids.keep, ids.linked, ids.clean];
  const cleanup = async () => {
    await prisma.auditLog.deleteMany({ where: { OR: [{ changedById: { in: userIds } }, { recordId: { in: userIds } }] } });
    await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.accountManager.deleteMany({ where: { id: ids.am } });
    await prisma.supplierCategory.deleteMany({ where: { id: ids.category } });
  };
  try {
    await cleanup();
    for (const [id, role] of [[ids.admin, 'ADMIN'], [ids.keep, 'ADMIN'], [ids.linked, 'TASS'], [ids.clean, 'TASS']] as const) {
      await prisma.user.create({ data: { id, name: id, email: `${id}@example.test`, password: 'test-not-used', role } });
    }
    await prisma.userPermission.create({ data: { userId: ids.clean, screen: 'dashboard' } });
    await prisma.notification.create({ data: { userId: ids.clean, title: 'Probe', message: 'Probe notification' } });
    await prisma.accountManager.create({ data: { id: ids.am, name: `${prefix} AM`, normalizedName: `${prefix} am` } });
    await prisma.supplierCategory.create({ data: { id: ids.category, name: `${prefix} Category`, normalizedName: `${prefix} category` } });
    // Linked history: two audit rows authored by the linked user.
    for (let i = 0; i < 2; i++) await prisma.auditLog.create({ data: { recordId: `${prefix}-record-${i}`, recordType: 'Probe', action: 'UPDATE', changedById: ids.linked } });

    const probeIds = { user: ids.clean, am: ids.am, category: ids.category };
    await t.test('child --trace-deprecation: 12 sequential users-delete counts emit no warning', async () => {
      const result = await runProbe('users-delete-counts', probeIds);
      assert.deepEqual(result.detail, { queries: 12 });
      assert.deepEqual(result.warnings, []); assert.deepEqual(result.overlaps, []);
    });
    await t.test('child --trace-deprecation: requestLabels(tx, mixed rows) emits no warning', async () => {
      const result = await runProbe('request-labels', probeIds);
      assert.deepEqual(result.detail, { accountManagers: 1, categories: 1 });
      assert.deepEqual(result.warnings, []); assert.deepEqual(result.overlaps, []);
    });
    await t.test('child --trace-deprecation: saveDailyStatusSnapshot array transaction emits no warning', async () => {
      const result = await runProbe('daily-snapshot', probeIds);
      assert.deepEqual(result.warnings, []); assert.deepEqual(result.overlaps, []);
    });
    await t.test('diagnostic: Prisma 7.10 multi-relation include inside a transaction (upstream, recorded only)', async () => {
      for (const scenario of ['include-2-relations', 'include-3-relations']) {
        const result = await runProbe(scenario, probeIds);
        assert.equal(result.overlaps.filter(overlap => overlap.source === 'other').length, 0, 'any overlap comes from Prisma\'s query interpreter, not app code');
        const trace = result.stderr.split('\n').filter(row => /node_modules[\\/](pg|@prisma)/.test(row)).slice(0, 4).map(row => row.trim().replace(/\(.*node_modules[\\/]/, '(node_modules/'));
        t.diagnostic(`${scenario}: pgOverlapWarnings=${result.warnings.length} interpreterOverlaps=${result.overlaps.length}${trace.length ? ` firstFrames=${trace.join(' | ')}` : ''}`);
      }
    });

    // ── Live route + helper on PostgreSQL ─────────────────────────────────
    const app = express();
    app.use(express.json(), cookieParser());
    app.use('/api/v1/users', m.usersRoutes);
    app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(error.status ?? 500).json({ error: error.message }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const cookie = `mg_session=${m.signToken({ id: ids.admin, name: ids.admin, email: `${ids.admin}@example.test`, role: 'ADMIN' })}`;
    const remove = (id: string) => fetch(`${origin}/api/v1/users/${id}`, { method: 'DELETE', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' });
    try {
      await t.test('live users DELETE: linked history returns 409 with the exact total and changes nothing', async () => {
        const response = await remove(ids.linked);
        assert.equal(response.status, 409);
        assert.deepEqual((await response.json()).details, { linked_records: 2 });
        assert.ok(await prisma.user.findUnique({ where: { id: ids.linked } }));
        assert.equal(await prisma.auditLog.count({ where: { recordId: ids.linked, recordType: 'UserAuthorization' } }), 0, 'rolled back: no authorization audit');
      });
      await t.test('live users DELETE: a clean user is deleted with its permissions and notifications, and audited', async () => {
        const response = await remove(ids.clean);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { ok: true, deleted_id: ids.clean });
        assert.equal(await prisma.user.findUnique({ where: { id: ids.clean } }), null);
        assert.equal(await prisma.userPermission.count({ where: { userId: ids.clean } }), 0);
        assert.equal(await prisma.notification.count({ where: { userId: ids.clean } }), 0);
        assert.equal(await prisma.auditLog.count({ where: { recordId: ids.clean, changedById: ids.admin } }), 1);
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }

    await t.test('live requestLabels(tx, rows): a company row and a supplier row resolve both lookups in one transaction', async () => {
      const labels = await prisma.$transaction(async tx => m.requestLabels(tx, [
        { accountManagerIds: [ids.am, ids.am], supplierCategoryIds: [] },
        { accountManagerIds: [], supplierCategoryIds: [ids.category, `${prefix}-missing`] },
      ]));
      assert.deepEqual(labels.accountManagers.get(ids.am), { id: ids.am, name: `${prefix} AM`, isActive: true });
      assert.deepEqual([...labels.categories.keys()], [ids.category]);
    });
  } finally {
    await cleanup().catch(() => {});
    await prisma.$disconnect();
    if (previousMode === undefined) delete process.env.PERMISSION_MODE; else process.env.PERMISSION_MODE = previousMode;
  }
});
