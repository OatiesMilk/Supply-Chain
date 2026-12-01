// Child-process probe for txConcurrency.postgres.test.ts (NOT a test file; the
// server test glob only matches *.test.ts). pg's overlap notice is a
// util.deprecate(), which fires once per process, so every scenario runs in its
// own short-lived `node --trace-deprecation` process against the disposable
// target named by TX_PROBE_DATABASE_URL.
import './isolateProviderEnv';
import { createRequire } from 'node:module';
import path from 'node:path';
// Pure module (no database client): safe to import before the target is verified.
import { assertPermissionBackfillTarget } from '../src/services/permissionBackfill';

/**
 * Strict disposable-target guard, applied before any Pool or Prisma client exists.
 * Requires an explicit 127.0.0.1 authority, a local *_test/*_sandbox database and
 * no query overrides: pg-connection-string honors ?host= over the URL authority,
 * so only ?schema=public is accepted. Never echoes the URL.
 */
export function assertDisposableProbeTarget(raw: string | undefined): string {
  let url: URL;
  try { url = new URL(raw ?? ''); } catch { throw new Error('TX probe requires an explicit disposable PostgreSQL URL'); }
  if (url.hostname !== '127.0.0.1') throw new Error('TX probe target must use an explicit 127.0.0.1 authority');
  let database: string;
  try { database = decodeURIComponent(url.pathname.slice(1)); } catch { throw new Error('TX probe target database name is invalid'); }
  assertPermissionBackfillTarget({ DATABASE_URL: raw, NODE_ENV: 'test', PERMISSION_BACKFILL_DATABASE: database });
  return raw!;
}

const overlaps: { source: 'prisma-query-interpreter' | 'other'; frames: string[] }[] = [];

// Count every enqueue that pg@8 would warn about (a query already waiting
// behind the active one), and attribute it by its synchronous stack.
function instrumentPg() {
  const pg = createRequire(path.join(__dirname, '..', 'package.json'))('pg');
  const originalQuery = pg.Client.prototype.query;
  pg.Client.prototype.query = function (this: any, ...args: any[]) {
    if ((this._queryQueue?.length ?? 0) > 0 && !this.pipeline) {
      const frames = (new Error().stack ?? '').split('\n').slice(2).map(line => line.trim()).filter(line => !line.startsWith('at node:'));
      overlaps.push({ source: frames.some(line => /query-interpreter|interpretNode/.test(line)) ? 'prisma-query-interpreter' : 'other', frames: frames.slice(0, 8) });
    }
    return originalQuery.apply(this, args);
  };
}

async function main() {
  // Guard first: no Pool, Prisma client or app module that opens one exists yet.
  process.env.DATABASE_URL = assertDisposableProbeTarget(process.env.TX_PROBE_DATABASE_URL);
  instrumentPg();
  const ids = JSON.parse(process.env.TX_PROBE_IDS ?? '{}') as { user: string; am: string; category: string };
  const { prisma } = await import('../src/db');
  const scenario = process.argv[2];
  let detail: unknown = null;
  switch (scenario) {
    case 'users-delete-counts': {
      // The exact sequential linked-history checks from routes/users.ts DELETE /:id.
      const id = ids.user;
      detail = await prisma.$transaction(async tx => {
        const counts = [
          await tx.deliveryRecord.count({ where: { createdById: id } }),
          await tx.deliveryRecord.count({ where: { modifiedById: id } }),
          await tx.auditLog.count({ where: { changedById: id } }),
          await tx.product.count({ where: { createdById: id } }),
          await tx.product.count({ where: { modifiedById: id } }),
          await tx.customer.count({ where: { createdById: id } }),
          await tx.customer.count({ where: { modifiedById: id } }),
          await tx.supplier.count({ where: { createdById: id } }),
          await tx.supplier.count({ where: { modifiedById: id } }),
          await tx.comment.count({ where: { authorId: id } }),
          await tx.remarkLog.count({ where: { authorId: id } }),
          await tx.masterDataAdditionRequest.count({ where: { requestedById: id } }),
        ];
        return { queries: counts.length };
      });
      break;
    }
    case 'request-labels': {
      const { requestLabels } = await import('../src/services/masterDataRequests');
      detail = await prisma.$transaction(async tx => {
        const labels = await requestLabels(tx, [
          { accountManagerIds: [ids.am], supplierCategoryIds: [] },
          { accountManagerIds: [], supplierCategoryIds: [ids.category] },
        ]);
        return { accountManagers: labels.accountManagers.size, categories: labels.categories.size };
      });
      break;
    }
    case 'daily-snapshot': {
      const { saveDailyStatusSnapshot } = await import('../src/services/dailyStatusSnapshot');
      await saveDailyStatusSnapshot();
      await saveDailyStatusSnapshot();
      detail = { runs: 2 };
      break;
    }
    case 'include-2-relations':
      // Diagnostic only: Prisma 7.10 loads sibling relations concurrently on the tx connection.
      detail = await prisma.$transaction(async tx => Boolean(await tx.user.findUnique({ where: { id: ids.user }, include: { permissions: true, permissionOverrides: true } })));
      break;
    case 'include-3-relations':
      detail = await prisma.$transaction(async tx => Boolean(await tx.user.findUnique({ where: { id: ids.user }, include: { permissions: true, permissionOverrides: true, permissionConversion: true } })));
      break;
    default:
      throw new Error(`Unknown probe scenario: ${scenario}`);
  }
  await prisma.$disconnect();
  console.log(`TX_PROBE_RESULT ${JSON.stringify({ scenario, detail, overlaps })}`);
}

// Run only when executed as the child process, so the guard can be unit-tested on import.
if (path.resolve(process.argv[1] ?? '') === path.resolve(__filename)) {
  main().catch(error => {
    console.error(`TX_PROBE_ERROR ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
