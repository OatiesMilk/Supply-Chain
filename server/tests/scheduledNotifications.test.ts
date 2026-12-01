// Must stay the first import: blanks provider env before src/db.ts runs dotenv.config().
import './isolateProviderEnv';
import assert from 'node:assert/strict';
import { mock, test, type TestContext } from 'node:test';
import nodemailer from 'nodemailer';
import { prisma } from '../src/db';
import type * as mailer from '../src/services/mailer';
import { notify4PM, notifyWeeklyReport } from '../src/services/scheduledNotifications';
import { notificationVisibility, scopedSummaryVersion } from '../src/services/notificationVisibility';
import { sessionUser } from '../src/services/permissions';
import type { AuthUser } from '../src/middleware/auth';
import { rmaTestPolicy } from './rmaTestPolicy';

function stubEnv(t: TestContext, mode = 'LEGACY') {
  const saved = {
    PERMISSION_MODE: process.env.PERMISSION_MODE,
    SMTP_HOST: process.env.SMTP_HOST,
    AZURE_CLIENT_ID: process.env.AZURE_CLIENT_ID,
    AZURE_CLIENT_SECRET: process.env.AZURE_CLIENT_SECRET,
    AZURE_TENANT_ID: process.env.AZURE_TENANT_ID,
    MAIL_PROVIDER: process.env.MAIL_PROVIDER,
  };
  // Blank (never delete) so server/.env cannot rehydrate a provider or MAIL_PROVIDER.
  process.env.AZURE_CLIENT_ID = '';
  process.env.AZURE_CLIENT_SECRET = '';
  process.env.AZURE_TENANT_ID = '';
  process.env.MAIL_PROVIDER = '';
  process.env.PERMISSION_MODE = mode;
  process.env.SMTP_HOST = 'isolated-scheduler.test';
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  t.after(() => {
    for (const [key, val] of Object.entries(saved)) {
      // Provider keys stay defined (blank) so server/.env can never rehydrate them.
      if (val === undefined && !/^(AZURE_|SMTP_|SUPABASE_|NOTION_|BILLING_NOTIFICATION_|MAIL_PROVIDER$)/.test(key)) delete process.env[key];
      else process.env[key] = val ?? '';
    }
  });
}

function installStubs(t: TestContext) {
  const restorers: Array<() => void> = [];
  const stub = (obj: any, key: string, fn: (...args: any[]) => any) => {
    const prev = obj[key];
    obj[key] = mock.fn(fn);
    restorers.push(() => { obj[key] = prev; });
  };
  t.after(() => {
    while (restorers.length) restorers.pop()!();
  });
  return stub;
}

test('4 PM summary resolves AM via directory rules, filters by record access, and stores ScopedSummary linkage', async (t) => {
  stubEnv(t, 'LEGACY');
  const stub = installStubs(t);

  const activeAmUser = {
    id: 'user-am-active',
    name: 'Alice Mercado',
    email: 'alice@example.test',
    role: 'SALES_COORDINATOR',
    isActive: true,
    permissions: [],
    authorizationRevision: 1n,
    driverProfile: null,
  };
  const deactivatedAmUser = {
    id: 'user-am-deactivated',
    name: 'Bob Inactive',
    email: 'bob@example.test',
    role: 'SALES_COORDINATOR',
    isActive: true,
    permissions: [],
    authorizationRevision: 1n,
    driverProfile: null,
  };
  const duplicateUsers = [
    { id: 'user-dup-1', name: 'Carlos Duplicate', email: 'carlos1@example.test', role: 'SALES_COORDINATOR', isActive: true, permissions: [], driverProfile: null },
    { id: 'user-dup-2', name: 'Carlos Duplicate', email: 'carlos2@example.test', role: 'SALES_COORDINATOR', isActive: true, permissions: [], driverProfile: null },
  ];
  const allUsers = [activeAmUser, deactivatedAmUser, ...duplicateUsers];

  const directoryEntries = [
    { name: 'Alice Mercado', normalizedName: 'alice mercado', isActive: true, user: activeAmUser },
    { name: 'Bob Inactive', normalizedName: 'bob inactive', isActive: false, user: deactivatedAmUser },
    { name: 'Linked Inactive', normalizedName: 'linked inactive', isActive: true, user: { ...activeAmUser, id: 'user-inactive', name: 'Linked Inactive', isActive: false } },
  ];

  const createdNotifications: any[] = [];
  const createdLogs: any[] = [];
  const sentEmails: mailer.MailMessage[] = [];

  stub(prisma.deliveryRecord, 'findMany', async ({ where }: any) => {
    if (where?.status === 'SCHEDULED') return [];
    return [
      { id: 'rec-del-1', recordNo: 'DEL-26-00001', reference: 'REF-1', category: 'DELIVERY', status: 'SCHEDULED', draft: false, driverId: null, accountManager: 'Alice Mercado', company: { name: 'Acme Corp' } },
      { id: 'rec-rma-1', recordNo: 'RMA-26-00001', reference: 'RMA-1', category: 'RMA', status: 'SCHEDULED', draft: false, driverId: null, accountManager: 'Alice Mercado', company: { name: 'Acme Corp' } },
      { id: 'rec-deact', recordNo: 'DEL-26-00002', reference: 'REF-2', category: 'DELIVERY', status: 'SCHEDULED', draft: false, driverId: null, accountManager: 'Bob Inactive', company: { name: 'Beta Corp' } },
      { id: 'rec-linked-off', recordNo: 'DEL-26-00003', reference: 'REF-3', category: 'DELIVERY', status: 'SCHEDULED', draft: false, driverId: null, accountManager: 'Linked Inactive', company: { name: 'Gamma Corp' } },
      { id: 'rec-dup', recordNo: 'DEL-26-00004', reference: 'REF-4', category: 'DELIVERY', status: 'SCHEDULED', draft: false, driverId: null, accountManager: 'Carlos Duplicate', company: { name: 'Delta Corp' } },
    ];
  });
  stub(prisma.notificationLog, 'findFirst', async () => null);
  stub(prisma.accountManager, 'findUnique', async ({ where }: any) => {
    const found = directoryEntries.find(entry => entry.normalizedName === where.normalizedName);
    return found ? { isActive: found.isActive, user: found.user } : null;
  });
  stub(prisma.user, 'findMany', async ({ where }: any) => {
    if (where?.name?.equals) {
      return allUsers.filter(u => u.isActive && u.name.toLowerCase() === where.name.equals.toLowerCase());
    }
    return [];
  });
  stub(prisma.user, 'findUnique', async ({ where }: any) => allUsers.find(u => u.id === where.id) ?? null);
  stub(prisma.notification, 'create', async ({ data }: any) => { createdNotifications.push(data); return data; });
  stub(prisma.notificationLog, 'create', async ({ data }: any) => { createdLogs.push(data); return data; });
  stub(nodemailer, 'createTransport', () => ({
    sendMail: async (message: mailer.MailMessage) => { sentEmails.push(message); return {}; },
  }));

  await notify4PM(new Date('2026-11-13T08:00:00.000Z'));

  // Only Alice Mercado qualifies; deactivated AM, inactive linked login, and duplicate names are skipped.
  assert.equal(createdNotifications.length, 1);
  assert.equal(sentEmails.length, 1);
  assert.equal(createdLogs.length, 1);

  const notif = createdNotifications[0];
  const expectedSession = { ...sessionUser(activeAmUser), driverProfileId: null } as AuthUser;
  const expectedSummaryVersion = scopedSummaryVersion(expectedSession);
  assert.equal(notif.userId, activeAmUser.id);
  assert.equal(notif.recordType, 'ScopedSummary');
  assert.equal(notif.recordId, expectedSummaryVersion);
  assert.notEqual(notif.recordType, 'DeliveryRecord');
  assert.ok(notif.title.includes('1 open record'), 'Sales Coordinator count excludes unauthorized RMA');
  assert.ok(notif.message.includes('DEL-26-00001'));
  assert.ok(!notif.message.includes('RMA-26-00001'));

  // Confirm ScopedSummary is not blocked by DeliveryRecord visibility in LEGACY mode
  // and binds the summary check to the recipient's current scopedSummaryVersion.
  const visibilitySql = notificationVisibility(expectedSession);
  assert.ok(visibilitySql.sql.includes("IS DISTINCT FROM 'DeliveryRecord'"));
  assert.match(visibilitySql.sql, /ScopedSummary/);
  assert.ok(visibilitySql.values.includes(expectedSummaryVersion));

  assert.equal(sentEmails[0].to, 'alice@example.test');
  assert.equal(createdLogs[0].recipientName, 'Alice Mercado');
  assert.equal(createdLogs[0].status, 'SENT');
});

test('Weekly report logs per-recipient outcomes instead of collapsing mixed failures into SENT', async (t) => {
  stubEnv(t, 'LEGACY');
  const stub = installStubs(t);

  const recipients = [
    { id: 'u-log', email: 'log@example.test', name: 'Logistics User', role: 'LOGISTICS' },
    { id: 'u-adm', email: 'fail@example.test', name: 'Admin User', role: 'ADMIN' },
  ];
  const createdNotifications: any[] = [];
  const createdLogs: any[] = [];

  stub(prisma.deliveryRecord, 'findMany', async () => [
    { status: 'ACCOMPLISHED', category: 'DELIVERY' },
    { status: 'ON_HOLD', category: 'DELIVERY' },
  ]);
  stub(prisma.user, 'findMany', async () => recipients);
  stub(prisma.notification, 'create', async ({ data }: any) => { createdNotifications.push(data); return data; });
  stub(prisma.notificationLog, 'create', async ({ data }: any) => { createdLogs.push(data); return data; });
  stub(nodemailer, 'createTransport', () => ({
    sendMail: async (message: mailer.MailMessage) => {
      if (message.to === 'fail@example.test') throw new Error('Simulated recipient rejection');
      return {};
    },
  }));

  await notifyWeeklyReport(new Date('2026-11-13T08:00:00.000Z'));

  assert.equal(createdNotifications.length, 2);
  assert.equal(createdLogs.length, 2);
  assert.deepEqual(
    createdLogs.map(entry => ({ role: entry.recipientRole, name: entry.recipientName, status: entry.status })),
    [
      { role: 'LOGISTICS', name: 'Logistics User', status: 'SENT' },
      { role: 'ADMIN', name: 'Admin User', status: 'FAILED' },
    ],
  );
});

test('Weekly report logs MOCKED, not SENT, when no mail transport is configured', async (t) => {
  stubEnv(t, 'LEGACY');
  process.env.SMTP_HOST = '';
  const stub = installStubs(t);
  const createdLogs: any[] = [];

  stub(prisma.deliveryRecord, 'findMany', async () => [{ status: 'ACCOMPLISHED', category: 'DELIVERY' }]);
  stub(prisma.user, 'findMany', async () => [
    { id: 'u-log', email: 'log@example.test', name: 'Logistics User', role: 'LOGISTICS' },
  ]);
  stub(prisma.notification, 'create', async ({ data }: any) => data);
  stub(prisma.notificationLog, 'create', async ({ data }: any) => { createdLogs.push(data); return data; });

  await notifyWeeklyReport(new Date('2026-11-13T08:00:00.000Z'));

  assert.equal(createdLogs.length, 1);
  assert.equal(createdLogs[0].status, 'MOCKED');
});

test('Weekly report logs SKIPPED when there are no active Logistics or Admin recipients', async (t) => {
  stubEnv(t, 'LEGACY');
  const stub = installStubs(t);
  const createdLogs: any[] = [];

  stub(prisma.deliveryRecord, 'findMany', async () => []);
  stub(prisma.user, 'findMany', async () => []);
  stub(prisma.notificationLog, 'create', async ({ data }: any) => { createdLogs.push(data); return data; });

  await notifyWeeklyReport(new Date('2026-11-13T08:00:00.000Z'));

  assert.equal(createdLogs.length, 1);
  assert.equal(createdLogs[0].triggerEvent, 'WEEKLY_REPORT');
  assert.equal(createdLogs[0].status, 'SKIPPED');
});

test('Weekly report creates all in-app alerts before a slow email and continues after a log failure', async (t) => {
  stubEnv(t);
  const stub = installStubs(t);
  const recipients = [
    { id: 'u-log', email: 'log@example.test', name: 'Logistics User', role: 'LOGISTICS' },
    { id: 'u-adm', email: 'admin@example.test', name: 'Admin User', role: 'ADMIN' },
  ];
  const notified: string[] = [];
  const emailed: string[] = [];
  const logs: any[] = [];
  let releaseEmail!: () => void;
  const emailGate = new Promise<void>(resolve => { releaseEmail = resolve; });
  let emailStarted!: () => void;
  const started = new Promise<void>(resolve => { emailStarted = resolve; });
  stub(prisma.deliveryRecord, 'findMany', async () => []);
  stub(prisma.user, 'findMany', async () => recipients);
  stub(prisma.notification, 'create', async ({ data }: any) => { notified.push(data.userId); return data; });
  stub(prisma.notificationLog, 'create', async ({ data }: any) => {
    logs.push(data);
    if (data.recipientName === recipients[0].name) throw new Error('Simulated log write failure');
    return data;
  });
  stub(nodemailer, 'createTransport', () => ({
    sendMail: async (message: mailer.MailMessage) => {
      emailed.push(message.to);
      if (message.to === recipients[0].email) { emailStarted(); await emailGate; }
      return {};
    },
  }));
  const job = notifyWeeklyReport(new Date('2026-11-13T08:00:00.000Z'));
  try {
    await started;
    assert.deepEqual(notified, recipients.map(u => u.id), 'later alerts cannot wait on the first email');
    assert.equal(logs.length, 0);
  } finally {
    releaseEmail();
    await job;
  }
  assert.deepEqual(emailed, recipients.map(u => u.email));
  assert.deepEqual(logs.map(log => log.recipientName), recipients.map(u => u.name));
  assert.equal(logs[1].status, 'SENT');
});

test('Weekly report isolates a failed in-app alert and still attempts every recipient email', async (t) => {
  stubEnv(t);
  const stub = installStubs(t);
  const recipients = [
    { id: 'u-log', email: 'log@example.test', name: 'Logistics User', role: 'LOGISTICS' },
    { id: 'u-adm', email: 'admin@example.test', name: 'Admin User', role: 'ADMIN' },
  ];
  const notified: string[] = [];
  const emailed: string[] = [];
  const logs: any[] = [];
  stub(prisma.deliveryRecord, 'findMany', async () => []);
  stub(prisma.user, 'findMany', async () => recipients);
  stub(prisma.notification, 'create', async ({ data }: any) => {
    notified.push(data.userId);
    if (data.userId === recipients[0].id) throw new Error('Simulated in-app write failure');
    return data;
  });
  stub(prisma.notificationLog, 'create', async ({ data }: any) => { logs.push(data); return data; });
  stub(nodemailer, 'createTransport', () => ({
    sendMail: async (message: mailer.MailMessage) => { emailed.push(message.to); return {}; },
  }));
  await notifyWeeklyReport(new Date('2026-11-13T08:00:00.000Z'));
  assert.deepEqual(notified, recipients.map(u => u.id));
  assert.deepEqual(emailed, recipients.map(u => u.email));
  assert.deepEqual(logs.map(log => log.status), ['SENT', 'SENT']);
});

test('4 PM summary in LEGACY mode loads RMA policy/overrides and excludes explicitly denied RMA records', async (t) => {
  stubEnv(t, 'LEGACY');
  const stub = installStubs(t);

  const logisticsDeniedRma = {
    id: 'user-log-rma-denied',
    name: 'Lia Logistics',
    email: 'lia@example.test',
    role: 'LOGISTICS',
    isActive: true,
    permissions: [],
    permissionOverrides: [{ userId: 'user-log-rma-denied', permissionKey: 'CATEGORY:RMA:READ', effect: 'DENY' }],
    authorizationRevision: 2n,
    driverProfile: null,
  };
  const tassDeniedOnlyRma = {
    id: 'user-tass-rma-denied',
    name: 'Tina Denied',
    email: 'tina-denied@example.test',
    role: 'TASS',
    isActive: true,
    permissions: [],
    permissionOverrides: [{ userId: 'user-tass-rma-denied', permissionKey: 'CATEGORY:RMA:READ', effect: 'DENY' }],
    authorizationRevision: 2n,
    driverProfile: null,
  };
  const tassAllowedRma = {
    id: 'user-tass-rma-allowed',
    name: 'Toby Allowed',
    email: 'toby@example.test',
    role: 'TASS',
    isActive: true,
    permissions: [],
    permissionOverrides: [],
    authorizationRevision: 1n,
    driverProfile: null,
  };
  const users = [logisticsDeniedRma, tassDeniedOnlyRma, tassAllowedRma];
  const directory = users.map(user => ({
    name: user.name,
    normalizedName: user.name.toLowerCase(),
    isActive: true,
    user,
  }));

  const createdNotifications: any[] = [];
  const createdLogs: any[] = [];
  const sentEmails: mailer.MailMessage[] = [];

  stub(prisma.deliveryRecord, 'findMany', async ({ where }: any) => {
    if (where?.status === 'SCHEDULED') return [];
    return [
      { id: 'rec-del-ok', recordNo: 'DEL-26-00010', reference: 'REF-10', category: 'DELIVERY', status: 'SCHEDULED', draft: false, driverId: null, accountManager: 'Lia Logistics', company: { name: 'Allowed Delivery Co' } },
      { id: 'rec-rma-denied-1', recordNo: 'RMA-26-00010', reference: 'RMA-10', category: 'RMA', status: 'SCHEDULED', draft: false, driverId: null, accountManager: 'Lia Logistics', company: { name: 'Hidden RMA Co' } },
      { id: 'rec-rma-denied-2', recordNo: 'RMA-26-00011', reference: 'RMA-11', category: 'RMA', status: 'SCHEDULED', draft: false, driverId: null, accountManager: 'Tina Denied', company: { name: 'Denied Only RMA Co' } },
      { id: 'rec-rma-allowed', recordNo: 'RMA-26-00012', reference: 'RMA-12', category: 'RMA', status: 'SCHEDULED', draft: false, driverId: null, accountManager: 'Toby Allowed', company: { name: 'Visible RMA Co' } },
    ];
  });
  stub(prisma.notificationLog, 'findFirst', async () => null);
  stub(prisma.accountManager, 'findUnique', async ({ where }: any) => {
    const found = directory.find(entry => entry.normalizedName === where.normalizedName);
    return found ? { isActive: found.isActive, user: found.user } : null;
  });
  stub(prisma.user, 'findMany', async ({ where }: any) => {
    if (where?.name?.equals) {
      return users.filter(u => u.isActive && u.name.toLowerCase() === where.name.equals.toLowerCase());
    }
    return [];
  });
  stub(prisma.user, 'findUnique', async ({ where }: any) => users.find(u => u.id === where.id) ?? null);
  stub(prisma.rolePolicy, 'findUnique', async ({ where }: any) => rmaTestPolicy(where.role));
  stub(prisma.notification, 'create', async ({ data }: any) => { createdNotifications.push(data); return data; });
  stub(prisma.notificationLog, 'create', async ({ data }: any) => { createdLogs.push(data); return data; });
  stub(nodemailer, 'createTransport', () => ({
    sendMail: async (message: mailer.MailMessage) => { sentEmails.push(message); return {}; },
  }));

  await notify4PM(new Date('2026-11-13T08:00:00.000Z'));

  assert.equal(createdNotifications.length, 2, 'Denied-RMA-only AM receives no summary');
  assert.equal(sentEmails.length, 2);
  assert.equal(createdLogs.length, 2);

  const liaNotif = createdNotifications.find(n => n.userId === logisticsDeniedRma.id);
  const liaEmail = sentEmails.find(m => m.to === logisticsDeniedRma.email);
  assert.ok(liaNotif);
  assert.ok(liaEmail);
  assert.ok(liaNotif.title.includes('1 open record'));
  assert.ok(liaNotif.message.includes('DEL-26-00010'));
  assert.ok(liaNotif.message.includes('Allowed Delivery Co'));
  assert.ok(!liaNotif.message.includes('RMA-26-00010'));
  assert.ok(!liaNotif.message.includes('Hidden RMA Co'));
  assert.ok(!String(liaEmail.text).includes('RMA-26-00010'));
  assert.ok(!String(liaEmail.text).includes('Hidden RMA Co'));

  assert.equal(createdNotifications.some(n => n.userId === tassDeniedOnlyRma.id), false);
  assert.equal(sentEmails.some(m => m.to === tassDeniedOnlyRma.email), false);

  const tobyNotif = createdNotifications.find(n => n.userId === tassAllowedRma.id);
  assert.ok(tobyNotif);
  const expectedTobySession = {
    ...sessionUser(tassAllowedRma),
    driverProfileId: null,
    rmaPermissions: { rolePolicyRevision: String(rmaTestPolicy('TASS').revision) } as any,
  } as AuthUser;
  assert.equal(tobyNotif.recordId, scopedSummaryVersion(expectedTobySession));
  assert.notEqual(tobyNotif.recordId, scopedSummaryVersion(sessionUser(tassAllowedRma) as AuthUser));
  assert.ok(tobyNotif.message.includes('RMA-26-00012'));
  assert.ok(tobyNotif.message.includes('Visible RMA Co'));
});
