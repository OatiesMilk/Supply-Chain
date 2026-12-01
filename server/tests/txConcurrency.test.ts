// Must stay the first import: blanks provider env before src/db.ts runs dotenv.config().
import './isolateProviderEnv';
import { test, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import { prisma } from '../src/db';
import { signToken } from '../src/middleware/auth';
import usersRoutes from '../src/routes/users';
import { requestLabels } from '../src/services/masterDataRequests';
import { dispatchRolePermissions } from '../src/services/rmaDispatchPermissions';
import type { PolicyRole } from '../src/services/permissionCatalog';

// An interactive Prisma transaction owns ONE pg connection; pg@8 deprecates and
// pg@9 rejects overlapping client.query() calls on it. These doubles admit one
// in-flight transaction query at a time and fail loudly on any overlap, so a
// regression back to Promise.all on `tx` cannot pass. (A double that returns
// immediately can hide overlap, so every call yields to the event loop first.)

interface FlightState { inFlight: number; max: number; overlaps: string[]; calls: string[] }

function singleFlight<T extends object>(target: T, state: FlightState): T {
  const wrap = (label: string, fn: (...args: any[]) => any, self: unknown) => async (...args: any[]) => {
    if (state.inFlight > 0) {
      state.overlaps.push(label);
      throw new Error(`Overlapping transaction query: ${label}`);
    }
    state.inFlight++;
    state.max = Math.max(state.max, state.inFlight);
    state.calls.push(label);
    try {
      await new Promise(resolve => setImmediate(resolve));
      return await fn.apply(self, args);
    } finally {
      state.inFlight--;
    }
  };
  return new Proxy(target, {
    get(object: any, key: string | symbol) {
      const value = object[key];
      if (typeof key !== 'string') return value;
      if (key === '$executeRaw' || key === '$queryRaw') return wrap(key, value, object);
      if (value && typeof value === 'object' && !key.startsWith('$')) {
        return new Proxy(value, { get(model: any, op: string | symbol) {
          const member = model[op];
          return typeof member === 'function' && typeof op === 'string' ? wrap(`${key}.${op}`, member, model) : member;
        } });
      }
      return value;
    },
  });
}

const newState = (): FlightState => ({ inFlight: 0, max: 0, overlaps: [], calls: [] });
const ROLES: PolicyRole[] = ['ADMIN', 'SALES_COORDINATOR', 'LOGISTICS', 'TASS', 'DRIVER'];
const LINKED_COUNTS = [
  ['deliveryRecord', 'createdById'], ['deliveryRecord', 'modifiedById'], ['auditLog', 'changedById'],
  ['product', 'createdById'], ['product', 'modifiedById'], ['customer', 'createdById'], ['customer', 'modifiedById'],
  ['supplier', 'createdById'], ['supplier', 'modifiedById'], ['comment', 'authorId'], ['remarkLog', 'authorId'],
  ['masterDataAdditionRequest', 'requestedById'],
] as const;

async function usersFixture(t: TestContext, linked: Partial<Record<string, number>> = {}) {
  const previousMode = process.env.PERMISSION_MODE;
  process.env.PERMISSION_MODE = 'LEGACY';
  const account = (id: string, role: PolicyRole) => ({
    id, name: `${role} ${id}`, email: `${id}@example.test`, role, isActive: true, authorizationRevision: 1n, password: 'x',
    permissions: [], permissionOverrides: [], permissionConversion: { catalogVersion: 1 }, microsoftOid: null, microsoftApprovedAt: null,
    createdAt: new Date(), updatedAt: new Date(), driverProfile: null, signature: null,
  });
  const users = new Map<string, any>([['admin', account('admin', 'ADMIN')], ['admin2', account('admin2', 'ADMIN')], ['tass2', account('tass2', 'TASS')]]);
  const policies = new Map(ROLES.map(role => [role, { role, revision: 1n, catalogVersion: 1,
    permissions: [...dispatchRolePermissions(role)].map(([permissionKey, effect]) => ({ role, permissionKey, effect })) }]));
  const transactions: FlightState[] = [];
  const writes: string[] = [];
  const restorers: Array<() => void> = [];
  const stub = (target: any, key: string, fn: (...args: any[]) => any) => {
    const original = target[key]; target[key] = mock.fn(fn); restorers.push(() => { target[key] = original; });
  };
  stub(prisma, '$transaction', async (work: any) => {
    const state = newState(); transactions.push(state);
    if (typeof work !== 'function') throw new Error('Array transactions are not expected on this route');
    return work(singleFlight(prisma, state));
  });
  stub(prisma, '$executeRaw', async () => 1);
  stub(prisma, '$queryRaw', async () => []);
  stub(prisma.user, 'findUnique', async ({ where }: any) => structuredClone(users.get(where.id) ?? null));
  stub(prisma.user, 'findMany', async () => [...users.values()].map(user => structuredClone(user)));
  stub(prisma.user, 'count', async ({ where }: any) => [...users.values()].filter(user => user.role === where.role && user.isActive === where.isActive).length);
  stub(prisma.user, 'delete', async ({ where }: any) => { writes.push('user.delete'); const user = users.get(where.id); users.delete(where.id); return user; });
  stub(prisma.rolePolicy, 'findUnique', async ({ where }: any) => structuredClone(policies.get(where.role) ?? null));
  stub(prisma.rolePolicy, 'findMany', async () => []);
  for (const [model] of LINKED_COUNTS) {
    stub((prisma as any)[model], 'count', async ({ where }: any) => {
      const [field] = Object.keys(where);
      return linked[`${model}.${field}`] ?? 0;
    });
  }
  stub(prisma.userSignature, 'findUnique', async () => null);
  stub(prisma.userPermission, 'deleteMany', async () => { writes.push('userPermission.deleteMany'); return { count: 0 }; });
  stub(prisma.notification, 'deleteMany', async () => { writes.push('notification.deleteMany'); return { count: 0 }; });
  stub(prisma.auditLog, 'create', async ({ data }: any) => { writes.push('auditLog.create'); return data; });
  stub(prisma.podStorageDeletion, 'findMany', async () => []);

  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/v1/users', usersRoutes);
  app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(error.status ?? 500).json({ error: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    while (restorers.length) restorers.pop()!();
    if (previousMode === undefined) delete process.env.PERMISSION_MODE; else process.env.PERMISSION_MODE = previousMode;
  });
  const cookie = `mg_session=${signToken({ id: 'admin', name: 'ADMIN admin', email: 'admin@example.test', role: 'ADMIN' })}`;
  const remove = (id: string) => fetch(`${origin}/api/v1/users/${id}`, {
    method: 'DELETE', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}',
  });
  const countCalls = () => transactions.flatMap(state => state.calls).filter(call => call.endsWith('.count') && !call.startsWith('user.'));
  return { remove, users, transactions, writes, countCalls };
}

const assertSingleFlight = (transactions: FlightState[]) => {
  assert.ok(transactions.length > 0, 'the route ran inside an interactive transaction');
  for (const state of transactions) {
    assert.deepEqual(state.overlaps, [], 'no overlapping queries on one transaction client');
    assert.equal(state.max, 1, 'maxConcurrentTxQueries === 1');
  }
};

test('users DELETE: linked-history 409 runs all 12 counts one at a time and reports the exact total', async t => {
  const linked = {
    'deliveryRecord.createdById': 2, 'deliveryRecord.modifiedById': 3, 'auditLog.changedById': 5, 'product.createdById': 7,
    'customer.modifiedById': 11, 'supplier.createdById': 13, 'comment.authorId': 17, 'remarkLog.authorId': 19, 'masterDataAdditionRequest.requestedById': 23,
  };
  const f = await usersFixture(t, linked);
  const response = await f.remove('tass2');
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.deepEqual(body, { error: 'Cannot delete a user with business records; deactivate the account to retain history', details: { linked_records: 100 } });
  assertSingleFlight(f.transactions);
  assert.deepEqual(f.countCalls(), LINKED_COUNTS.map(([model]) => `${model}.count`), 'all 12 counts ran, in the original order');
  assert.deepEqual(f.writes, [], 'no cleanup or delete is attempted after a 409');
  assert.ok(f.users.has('tass2'));
});

test('users DELETE: requester-only provenance still blocks deletion with linked_records 1', async t => {
  const f = await usersFixture(t, { 'masterDataAdditionRequest.requestedById': 1 });
  const response = await f.remove('tass2');
  assert.equal(response.status, 409);
  assert.deepEqual((await response.json()).details, { linked_records: 1 });
  assertSingleFlight(f.transactions);
});

test('users DELETE: clean 200 delete stays single-flight and keeps the cleanup order', async t => {
  const f = await usersFixture(t);
  const response = await f.remove('tass2');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, deleted_id: 'tass2' });
  assertSingleFlight(f.transactions);
  assert.equal(f.countCalls().length, 12);
  assert.deepEqual(f.writes.slice(0, 3), ['userPermission.deleteMany', 'notification.deleteMany', 'user.delete']);
  assert.ok(f.writes.includes('auditLog.create'), 'the account deletion is audited');
  const calls = f.transactions.flatMap(state => state.calls);
  const lastCount = calls.lastIndexOf('masterDataAdditionRequest.count');
  assert.ok(lastCount >= 0 && lastCount < calls.indexOf('userSignature.findUnique'), 'counts finish before signature queueing');
  assert.ok(calls.indexOf('userSignature.findUnique') < calls.indexOf('userPermission.deleteMany'));
  assert.ok(calls.indexOf('$executeRaw') < calls.indexOf('deliveryRecord.count'), 'locks precede the linked-history checks');
  assert.equal(f.users.has('tass2'), false);
});

test('users DELETE: a failing count stops the transaction before any further query or write', async t => {
  const f = await usersFixture(t);
  const original = (prisma.auditLog as any).count;
  (prisma.auditLog as any).count = async () => { throw new Error('injected count failure'); };
  t.after(() => { (prisma.auditLog as any).count = original; });
  const response = await f.remove('tass2');
  assert.equal(response.status, 500);
  assertSingleFlight(f.transactions);
  const calls = f.transactions.flatMap(state => state.calls);
  assert.equal(calls.at(-1), 'auditLog.count', 'nothing runs after the failed count');
  assert.deepEqual(f.writes, []);
});

// ── requestLabels ───────────────────────────────────────────────────────────

function labelsTx(state: FlightState, options: { failAccountManagers?: boolean } = {}) {
  const ams = [{ id: 'am-1', name: 'Alice AM', isActive: true }, { id: 'am-2', name: 'Bob AM', isActive: false }];
  const cats = [{ id: 'cat-1', name: 'Networking', isActive: true }];
  const seen: any[] = [];
  const pick = (rows: any[], where: any) => rows.filter(row => where.id.in.includes(row.id));
  const tx = singleFlight({
    accountManager: { findMany: async ({ where }: any) => {
      seen.push(['accountManager', [...where.id.in]]);
      if (options.failAccountManagers) throw new Error('injected lookup failure');
      return pick(ams, where);
    } },
    supplierCategory: { findMany: async ({ where }: any) => { seen.push(['supplierCategory', [...where.id.in]]); return pick(cats, where); } },
  }, state);
  return { tx: tx as any, seen };
}

test('requestLabels: company and supplier rows together run both lookups one at a time with exact maps', async () => {
  const state = newState();
  const { tx, seen } = labelsTx(state);
  const labels = await requestLabels(tx, [
    { accountManagerIds: ['am-1', 'am-2', 'am-1'], supplierCategoryIds: [] },
    { accountManagerIds: [], supplierCategoryIds: ['cat-1', 'cat-missing'] },
  ]);
  assert.deepEqual(state.overlaps, []);
  assert.equal(state.max, 1, 'maxConcurrentTxQueries === 1');
  assert.deepEqual(seen, [['accountManager', ['am-1', 'am-2']], ['supplierCategory', ['cat-1', 'cat-missing']]], 'deduplicated, ordered lookups');
  assert.deepEqual([...labels.accountManagers.keys()], ['am-1', 'am-2']);
  assert.deepEqual(labels.accountManagers.get('am-2'), { id: 'am-2', name: 'Bob AM', isActive: false });
  assert.deepEqual([...labels.categories.entries()], [['cat-1', { id: 'cat-1', name: 'Networking', isActive: true }]]);
});

test('requestLabels: an empty side issues no query, and neither side issues none', async () => {
  for (const [rows, expected] of [
    [[{ accountManagerIds: ['am-1'], supplierCategoryIds: [] }], ['accountManager']],
    [[{ accountManagerIds: [], supplierCategoryIds: ['cat-1'] }], ['supplierCategory']],
    [[{ accountManagerIds: [], supplierCategoryIds: [] }], []],
    [[], []],
  ] as const) {
    const state = newState();
    const { tx, seen } = labelsTx(state);
    await requestLabels(tx, rows as any);
    assert.deepEqual(seen.map(([model]) => model), expected);
    assert.ok(state.max <= 1);
  }
});

test('requestLabels: a failed Account Manager lookup never starts the category lookup', async () => {
  const state = newState();
  const { tx, seen } = labelsTx(state, { failAccountManagers: true });
  await assert.rejects(requestLabels(tx, [{ accountManagerIds: ['am-1'], supplierCategoryIds: ['cat-1'] }]), /injected lookup failure/);
  assert.deepEqual(seen.map(([model]) => model), ['accountManager']);
  assert.deepEqual(state.overlaps, []);
});

// ── Disposable-target guard for the PostgreSQL child probe (parse-only) ─────

test('txConcurrencyProbe guard rejects non-disposable or overridden targets without connecting', async () => {
  const { assertDisposableProbeTarget } = await import('./txConcurrencyProbe');
  const ok = 'postgresql://synthetic:synthetic@127.0.0.1:55432/txconc_test?schema=public';
  assert.equal(assertDisposableProbeTarget(ok), ok);
  for (const bad of [
    'postgresql://synthetic:synthetic@127.0.0.1:55432/txconc_test?host=remote.example',
    'postgresql://synthetic:synthetic@127.0.0.1:55432/txconc_test?schema=public&host=remote.example',
    'postgresql://synthetic:synthetic@remote.example:5432/txconc_test',
    'postgresql://synthetic:synthetic@localhost:5432/txconc_test',
    'postgresql://synthetic:synthetic@127.0.0.1:5432/mg_portal',
    'mysql://synthetic:synthetic@127.0.0.1:3306/txconc_test',
    '', undefined,
  ]) {
    assert.throws(() => assertDisposableProbeTarget(bad), (error: Error) => !error.message.includes('remote.example') && !error.message.includes('synthetic'), String(bad));
  }
});

test('txConcurrencyProbe child exits before any database work for a ?host= override', async () => {
  const { spawn } = await import('node:child_process');
  const path = await import('node:path');
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '', TX_PROBE_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:9/txconc_test?host=remote.example', TX_PROBE_IDS: '{}' };
  const result = await new Promise<{ code: number | null; stderr: string; stdout: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(__dirname, 'txConcurrencyProbe.ts'), 'daily-snapshot'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = ''; let stdout = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stderr, stdout }));
  });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /TX_PROBE_ERROR Permission backfill is restricted/);
  assert.doesNotMatch(result.stdout, /TX_PROBE_RESULT/);
  assert.doesNotMatch(result.stderr, /ECONNREFUSED|ENOTFOUND|remote\.example/);
});
