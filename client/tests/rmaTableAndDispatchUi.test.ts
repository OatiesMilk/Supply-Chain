import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { evaluatePermissions } from '../../server/src/services/permissionEvaluator';
import { defaultRolePermissions, type PolicyRole } from '../../server/src/services/permissionCatalog';
import { api, ApiError, type ApiRmaLogisticsDispatchResult, type ApiUser } from '../src/api';
import { assertPermissionRequest, ClientPermissionError, rememberPermissionRecord } from '../src/api/permissionRuntime';
import { useAuthStore } from '../src/store/authStore';
import { useUIStore } from '../src/store/uiStore';
import type { DeliveryCategory, DeliveryRecord, UserRole } from '../src/types';
import { formatRmaMovementBadge, formatRmaTableItemPreview, RMA_MOVEMENT_FILTER_OPTIONS, rmaTableItemTooltip } from '../src/utils/rmaTableDisplay';
import { businessAuditChanges } from '../src/features/admin/BusinessAuditDiff';
import { DISPATCH_PREVIEW_DELAY_MS, dispatchPreviewCopy, EMAIL_STATUS_COPY, splitDispatchRecords } from '../src/features/deliveries/DispatchToLogisticsDialog';
import { MAX_BULK_SLIP_RECORDS } from '../src/utils/rmaClientSlipPdf';
import { installLegacySession } from './helpers/permissionSession';

// Feature 5b: RMA table columns, RMA filters, toolbar actions and V1 client rules (JSDOM + mocked API).

const record = (updates: Partial<DeliveryRecord> = {}) => ({
  id: 'rma-table-1', record_no: 'RMA-26-00042', company_id: 'company', company_name: 'BDO Unibank Inc.', category: 'RMA',
  priority: '2 - Moderate', reference: '', rma_reference: 'RTC111926-01', remarks: '', status: 'Scheduled', vehicle: '(None)', area: 'Caloocan',
  driver: 'Juan Driver', driver_id: 'driver-a', driver_assistants: [], time_in: null, time_out: null, received_by: null, account_manager: 'Leanne Pavoreal',
  delivery_date: '2026-11-19', item_type: 'Unit', is_draft: 'No', item_description: '', attachments: [], email_notification_sent: false, output_actions_log: [],
  created_by: 'Roselyn Arguelles', modified_by: 'Roselyn Arguelles', created_at: '', modified_at: '2026-11-19T01:00:00Z', rma_type: 'Return to Customer Slip',
  rma_movement: 'LOGISTICS_TRANSPORT', rma_transport_status: 'PENDING', rma_version: 0, case_number: 'CAS-31417-Y4Y6Z3', service_slip_no: 'SS#60167',
  line_items: [
    { sku: 'Lenovo ThinkPad E14', quantity: 1, unit_type: 'Unit', new_serial_number: 'NEW-7781', defective_serial_number: 'DEF-5512', status_tag: 'For Return' },
    { sku: 'Power Adaptor', quantity: 1, unit_type: 'Item', serial_number: 'PA-0001' },
  ],
  ...updates,
} as DeliveryRecord);

test('RMA table display helpers: movement badges, item preview and full tooltip', () => {
  assert.deepEqual(['LOGISTICS_TRANSPORT', 'SUPPLIER_COLLECTION', 'INTERNAL_NO_DRIVER', null].map(value => formatRmaMovementBadge(value).label),
    ['Logistics Route', 'Supplier Collection', 'Internal Printing', 'Unspecified']);
  assert.deepEqual(RMA_MOVEMENT_FILTER_OPTIONS.map(option => [option.value, option.label]), [
    ['', 'All Movement Methods'], ['LOGISTICS_TRANSPORT', 'Logistics Route (Logistics transport)'],
    ['SUPPLIER_COLLECTION', 'Supplier Collection'], ['INTERNAL_NO_DRIVER', 'Internal Printing (Internal / no driver)'],
  ]);
  assert.equal(formatRmaTableItemPreview(record()), '1Unit Lenovo ThinkPad E14 · New SN: NEW-7781 / Defective SN: DEF-5512 (+1 more)');
  assert.equal(formatRmaTableItemPreview(record({ line_items: [{ sku: 'Router', quantity: 2, serial_number: 'SN-1' }] })), 'x2 Router · SN: SN-1');
  assert.equal(formatRmaTableItemPreview(record({ line_items: [], item_description: 'Legacy description' })), 'Legacy description');
  const tooltip = rmaTableItemTooltip(record());
  assert.match(tooltip, /1Unit\nLenovo ThinkPad E14\nNew SN: NEW-7781\nDefective SN: DEF-5512\n"For Return"\n\n1Item\nPower Adaptor/);
});

async function fixture() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const original = Object.getOwnPropertyDescriptors(globalThis);
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const indexedDB = { open: () => {
    const request: any = { result: { transaction: () => ({ objectStore: () => ({ index: () => ({ getAll: () => {
      const read: any = { result: [] }; queueMicrotask(() => read.onsuccess?.()); return read;
    } }) }) }) } };
    queueMicrotask(() => request.onsuccess?.()); return request;
  } };
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, getComputedStyle: dom.window.getComputedStyle.bind(dom.window), indexedDB, requestAnimationFrame: (callback: () => void) => { callback(); return 0; }, IDBKeyRange: { only: (value: unknown) => value }, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, name, { value, configurable: true });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const { createRoot } = await import('react-dom/client');
  const { default: RecordsView } = await import('../src/features/deliveries/DeliveryRecordsView');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); };
  const paged = mock.method(api, 'getPagedRecords', async () => ({ rows: rows, total: rows.length, page: 1, limit: 25, hasMore: false, nextCursor: null }));
  const history = mock.method(api, 'getStatusHistoryCounts', async () => ({} as any));
  mock.method(api, 'getRecordFilterOptions', async () => ({ accountManagers: ['Leanne Pavoreal'], drivers: ['Juan Driver'], areas: ['Caloocan'], creators: ['Abigail Celada', 'Roselyn Arguelles'] }));
  let rows: DeliveryRecord[] = [];
  const updates: Array<{ id: string } & Partial<DeliveryRecord>> = [];
  let updateImpl: (id: string, data: Partial<DeliveryRecord>) => Promise<void> = async () => {};
  const onUpdate = (impl: typeof updateImpl) => { updateImpl = impl; };
  const setRows = (data: DeliveryRecord[]) => { rows = data; };
  const render = async (category: DeliveryCategory, role: UserRole, data: DeliveryRecord[]) => {
    rows = data;
    await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(RecordsView, {
      category, records: data, companies: [], currentUserRole: role, currentUserName: role,
      onCreateRecord: async () => { throw new Error('No record creation expected'); },
      onUpdateRecord: async (id: string, data: Partial<DeliveryRecord>) => { updates.push({ id, ...data }); await updateImpl(id, data); },
      onVerifyCollection: async () => {}, outputActionConfigs: new Proxy({}, { get: () => ({ notifyAM: false, notifyLogistics: false, notifyTASS: false, exportPDF: false, internalOnly: true }) }) as any, onUpdateOutputActionConfig: () => {},
      dashboardFilterId: null, clearDashboardFilter: () => {},
    }))));
    await flush();
  };
  const doc = dom.window.document;
  const headers = () => [...doc.querySelectorAll('thead th')].map(th => th.textContent?.trim()).filter(Boolean);
  const setValue = async (el: HTMLInputElement | HTMLSelectElement, value: string) => {
    const proto = el.tagName === 'SELECT' ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
    await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value); el.dispatchEvent(new dom.window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
    await flush();
  };
  const labelled = (text: string, scope: ParentNode = doc) => {
    const label = [...scope.querySelectorAll('label')].find(el => el.textContent?.trim() === text) as HTMLLabelElement | undefined;
    return label ? doc.getElementById(label.htmlFor) as HTMLInputElement : undefined;
  };
  return { dom, doc, render, headers, setValue, labelled, paged, history, flush, updates, onUpdate, setRows, client, close: async () => {
    await act(async () => root.unmount()); client.clear(); mock.restoreAll(); dom.window.close();
    for (const name of ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'Node', 'getComputedStyle', 'indexedDB', 'IDBKeyRange', 'requestAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']) { if (original[name]) Object.defineProperty(globalThis, name, original[name]); else Reflect.deleteProperty(globalThis, name); }
  } };
}

beforeEach(() => { installLegacySession('TASS', 'rma'); });
afterEach(() => useAuthStore.getState().setAuthUser(null));

test('RMA table shows the Daily Route Slip columns; non-RMA tables keep the 6-column layout', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', [record()]);
    assert.deepEqual(ui.headers(), ['Reference', 'Delivery Date', 'Company', 'Category', 'Movement Method', 'Account Manager', 'Item Description', 'Area', 'Created By', 'Status']);
    const cells = [...ui.doc.querySelectorAll('tbody tr')[0].children].map(cell => cell.textContent?.trim());
    assert.equal(cells[1]?.startsWith('RTC111926-01'), true);
    assert.match(cells[1]!, /RMA-26-00042/); assert.match(cells[1]!, /Case# CAS-31417-Y4Y6Z3 · SS#60167/);
    assert.deepEqual(cells.slice(2), ['2026-11-19', 'BDO Unibank Inc.', 'RTCReturn to Customer Slip', 'Logistics RouteJuan Driver', 'Leanne Pavoreal',
      '1Unit Lenovo ThinkPad E14 · New SN: NEW-7781 / Defective SN: DEF-5512 (+1 more)', 'Caloocan', 'Roselyn Arguelles', 'Scheduled']);
    assert.ok(ui.doc.querySelector('#rma-records-table table.min-w-\\[1180px\\]'), 'horizontally scrollable');

    await ui.render('Deliveries', 'Sales Coordinator', [record({ category: 'Deliveries', id: 'del-1' })]);
    assert.deepEqual(ui.headers(), ['Record No.', 'Company', 'Area', 'Delivery Date', 'Driver', 'Status']);
    assert.equal(ui.doc.querySelector('#rma-quick-filters'), null);
    assert.equal(ui.doc.querySelector('#toolbar-tass-daily-route-slip'), null);
  } finally { await ui.close(); }
});

test('RMA quick filters drive server queries and Status Trail counts, and Clear All resets them', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', [record()]);
    const movement = ui.doc.querySelector('#rma-movement-filter') as HTMLSelectElement;
    assert.deepEqual([...movement.options].map(option => option.textContent), RMA_MOVEMENT_FILTER_OPTIONS.map(option => option.label));
    assert.equal(ui.doc.querySelectorAll('#rma-movement-filter').length, 1, 'no duplicate Movement Method control in the popover');
    await ui.setValue(movement, 'INTERNAL_NO_DRIVER');
    await ui.setValue(ui.labelled('Account Manager', ui.doc.querySelector('#rma-quick-filters')!)!, 'Leanne');
    await ui.setValue(ui.labelled('Created By', ui.doc.querySelector('#rma-quick-filters')!)!, 'Roselyn');
    const last = ui.paged.mock.calls.at(-1)!.arguments[0] as Record<string, unknown>;
    assert.deepEqual({ rma_movement: last.rma_movement, account_manager: last.account_manager, created_by: last.created_by },
      { rma_movement: 'INTERNAL_NO_DRIVER', account_manager: 'Leanne', created_by: 'Roselyn' });
    const params = ui.history.mock.calls.at(-1)!.arguments[0] as URLSearchParams;
    assert.deepEqual([params.get('rma_movement'), params.get('account_manager'), params.get('created_by')], ['INTERNAL_NO_DRIVER', 'Leanne', 'Roselyn']);
    const clear = [...ui.doc.querySelectorAll('button')].find(button => button.textContent?.includes('Clear All Filters'))!;
    await act(async () => clear.click()); await ui.flush();
    const reset = ui.paged.mock.calls.at(-1)!.arguments[0] as Record<string, unknown>;
    assert.deepEqual([reset.rma_movement, reset.account_manager, reset.created_by], [undefined, undefined, undefined]);
  } finally { await ui.close(); }
});

const genericRouteSlip = (doc: Document) => [...doc.querySelectorAll('button[aria-haspopup="dialog"]')].find(b => b.textContent?.includes('Route Slip'));
const openHandoff = async (ui: { doc: Document; flush: () => Promise<void> }, variant: 'toolbar' | 'bulk') => {
  await act(async () => (ui.doc.querySelector(`#${variant}-daily-handoff-menu`) as HTMLButtonElement).click()); await ui.flush();
};

test('RMA toolbar and bulk bar: TASS gets one Daily handoff control, exporters keep separate DRR buttons', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', [record()]);
    const dispatchBtn = ui.doc.querySelector('#toolbar-dispatch-logistics')!;
    assert.ok(dispatchBtn, 'Dispatch to Logistics is the primary toolbar action');
    assert.match(dispatchBtn.className, /bg-brand-blue/, 'primary styling, not the same weight as the other buttons');
    assert.equal(ui.doc.querySelector('#toolbar-extract-slips'), null, 'slips live in the handoff menu');
    assert.equal(ui.doc.querySelector('#toolbar-tass-daily-route-slip'), null, 'DRR lives in the handoff menu');
    assert.equal(genericRouteSlip(ui.doc), undefined, 'TASS has no generic Route Slip menu on RMA');
    await openHandoff(ui, 'toolbar');
    assert.ok(ui.doc.querySelector('#toolbar-extract-slips'));
    assert.ok(ui.doc.querySelector('#toolbar-tass-daily-route-slip'));
    const checkbox = ui.doc.querySelector('tbody input[type="checkbox"]') as HTMLInputElement;
    await act(async () => checkbox.click()); await ui.flush();
    for (const id of ['#bulk-dispatch-logistics', '#bulk-daily-handoff-menu', '#bulk-priority-select']) assert.ok(ui.doc.querySelector(id), id);
    assert.equal(ui.doc.querySelector('#bulk-extract-slips'), null);
    await openHandoff(ui, 'bulk');
    for (const id of ['#bulk-extract-slips', '#bulk-tass-daily-route-slip']) assert.ok(ui.doc.querySelector(id), id);

    for (const role of ['Logistics', 'Admin'] as UserRole[]) {
      installLegacySession(role === 'Logistics' ? 'LOGISTICS' : 'ADMIN', 'rma');
      await ui.render('Deliveries', role, []); // a category change starts a fresh selection
      await ui.render('RMA', role, [record({ id: `rma-${role}` })]);
      assert.ok(ui.doc.querySelector('#toolbar-extract-slips'), `${role} keeps the separate Extract Slips button`);
      assert.ok(ui.doc.querySelector('#toolbar-tass-daily-route-slip'), role);
      assert.ok(genericRouteSlip(ui.doc), `${role} keeps the generic Route Slip menu`);
      assert.equal(ui.doc.querySelector('[data-testid="toolbar-daily-handoff"]'), null, role);
      assert.equal(ui.doc.querySelector('#toolbar-dispatch-logistics'), null, role);
      const box = ui.doc.querySelector('tbody input[type="checkbox"]') as HTMLInputElement;
      await act(async () => box.click()); await ui.flush();
      assert.ok(ui.doc.querySelector('#bulk-tass-daily-route-slip'), `${role} bulk DRR`);
      assert.equal(ui.doc.querySelector('#bulk-dispatch-logistics'), null, role);
      assert.equal(ui.doc.querySelector('#bulk-priority-select'), null, `${role} never sees write-only bulk controls`);
    }
  } finally { await ui.close(); }
});

test('dispatch email status copy is truthful for MOCKED and FAILED', () => {
  assert.match(EMAIL_STATUS_COPY.MOCKED.detail, /No live mail provider is configured/);
  assert.match(EMAIL_STATUS_COPY.FAILED.detail, /could not be delivered/);
  assert.match(EMAIL_STATUS_COPY.MOCKED.detail, /Nothing was delivered by email/);
  assert.match(EMAIL_STATUS_COPY.SENT.detail, /accepted by the mail provider/);
  assert.deepEqual(Object.values(EMAIL_STATUS_COPY).map(copy => copy.label), ['SENT', 'MOCKED', 'SKIPPED', 'FAILED']);
});

function v1Account(role: PolicyRole, deny: string[] = []): ApiUser {
  const snapshot = evaluatePermissions({
    userId: `v1-${role}`, role, isActive: true, authorizationRevision: '3',
    driverProfile: role === 'DRIVER' ? { id: 'driver-1', type: 'DRIVER', isActive: true } : null,
    rolePolicy: { role, revision: '9', catalogVersion: 1, permissions: [...defaultRolePermissions(role)].map(([permissionKey, effect]) => ({ permissionKey, effect })) },
    overrides: deny.map(permissionKey => ({ userId: `v1-${role}`, permissionKey, effect: 'DENY' as const })),
  });
  return { id: snapshot.userId, name: 'Dispatch Test', email: 'dispatch@example.test', role, permissions: [], effectiveScreens: snapshot.effectiveScreens,
    resources: snapshot.resources, permissionVersion: 'server-version', contractVersion: 1, activeMode: 'V1', snapshot };
}
const allowed = (path: string, options: RequestInit = {}) => {
  try { assertPermissionRequest(path, options); return true; } catch (error) { assert.ok(error instanceof ClientPermissionError); return false; }
};

test('V1 client rules for the Logistics dispatch endpoints, including FormData POST', () => {
  const form = new FormData(); form.append('recipient_user_id', 'log-a');
  const install = (user: ApiUser) => { useAuthStore.getState().setAuthUser(user); useUIStore.setState({ currentScreen: 'rma' }); rememberPermissionRecord({ id: 'rma-1', category: 'RMA', is_draft: 'No' }); };
  install(v1Account('TASS'));
  assert.equal(allowed('/records/rma-logistics-recipients'), true);
  assert.equal(allowed('/records/rma-logistics-dispatches?date=2026-11-19'), true);
  assert.equal(allowed('/records/rma-logistics-dispatch', { method: 'POST', body: form }), true, 'multipart has no JSON category');
  assert.equal(allowed('/records/rma-logistics-dispatch'), false, 'no GET on the dispatch action');
  assert.equal(allowed('/records/rma-logistics-recipients', { method: 'POST', body: '{}' }), false);
  for (const role of ['LOGISTICS', 'ADMIN', 'SALES_COORDINATOR', 'DRIVER'] as PolicyRole[]) {
    install(v1Account(role));
    assert.equal(allowed('/records/rma-logistics-recipients'), false, role);
    assert.equal(allowed('/records/rma-logistics-dispatch', { method: 'POST', body: form }), false, role);
    assert.equal(allowed('/records/rma-logistics-dispatches'), ['LOGISTICS', 'ADMIN'].includes(role), role);
  }
  install(v1Account('TASS', ['CATEGORY:RMA:READ']));
  assert.equal(allowed('/records/rma-logistics-recipients'), false, 'revoked TASS');
  assert.equal(allowed('/records/rma-logistics-dispatch', { method: 'POST', body: form }), false, 'revoked TASS');
  assert.equal(allowed('/records/rma-logistics-dispatches'), false, 'revoked TASS');
});

test('Admin audit diff renders the safe RmaLogisticsDispatch fields only', () => {
  const changes = businessAuditChanges('RmaLogisticsDispatch', null, {
    dispatch_date: '2026-11-19', recipient_name: 'Alpha Printer', record_count: 3, email_status: 'MOCKED', email_method: 'mock', in_app_notified: true,
    recipient_email: 'alpha@example.test', record_ids: ['rma-1'],
  });
  assert.deepEqual(changes.map(change => [change.field, change.after]), [
    ['dispatch_date', '2026-11-19'], ['recipient_name', 'Alpha Printer'], ['record_count', '3'], ['email_status', 'MOCKED'], ['email_method', 'mock'], ['in_app_notified', 'true'],
  ]);
});

// ── DispatchToLogisticsDialog: backup files on errors, unconfirmed outcomes, key rotation ──
interface DialogOverrides {
  initialScope?: 'selected' | 'filtered'; defaultDateFrom?: string; defaultDateTo?: string;
  loadSelected?: () => Promise<DeliveryRecord[]>; loadFiltered?: (from: string, to: string, cap: number) => Promise<DeliveryRecord[]>;
}
async function dialogFixture(recent: ApiRmaLogisticsDispatchResult['dispatch'][] = [], overrides: DialogOverrides = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const original = Object.getOwnPropertyDescriptors(globalThis);
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  dom.window.HTMLAnchorElement.prototype.click = function () {}; // downloads only; no navigation in JSDOM
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, name, { value, configurable: true });
  const urls = { created: [] as Blob[] };
  const createObjectURL = URL.createObjectURL, revokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = ((blob: Blob) => { urls.created.push(blob); return `blob:test-${urls.created.length}`; }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => {};
  mock.method(api, 'getRmaLogisticsRecipients', async () => ({ recipients: [{ id: 'log-a', name: 'Alpha Printer', email: 'alpha@example.test' }] }));
  mock.method(api, 'getRmaLogisticsDispatches', async () => ({ dispatches: recent }));
  const { createRoot } = await import('react-dom/client');
  const { default: Dialog } = await import('../src/features/deliveries/DispatchToLogisticsDialog');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); };
  const pdf = new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), xlsx = new Blob(['PK'], { type: 'application/zip' });
  const generateFiles = mock.fn(async () => ({ pdf, xlsx }));
  await act(async () => root.render(React.createElement(Dialog, {
    open: true, onClose: () => {}, selectedCount: 1, initialScope: 'selected', companies: [],
    loadSelected: async () => [record()], loadFiltered: async () => [record()], defaultDateFrom: '', defaultDateTo: '', generateFiles, ...overrides,
  })));
  await flush();
  const doc = dom.window.document;
  const buttons = () => [...doc.querySelectorAll('button')];
  const clickDispatch = async () => { await act(async () => buttons().find(b => b.textContent?.trim() === 'Dispatch')!.click()); await flush(); };
  const editNote = async (value: string) => {
    const area = doc.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value); area.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
    await flush();
  };
  return { doc, buttons, clickDispatch, editNote, urls, pdf, xlsx, generateFiles, close: async () => {
    await act(async () => root.unmount()); mock.restoreAll(); dom.window.close();
    URL.createObjectURL = createObjectURL; URL.revokeObjectURL = revokeObjectURL;
    for (const name of ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'Node', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT']) { if (original[name]) Object.defineProperty(globalThis, name, original[name]); else Reflect.deleteProperty(globalThis, name); }
  } };
}
const dispatched = (overrides: Partial<ApiRmaLogisticsDispatchResult['dispatch']> = {}): ApiRmaLogisticsDispatchResult['dispatch'] => ({
  id: 'dispatch-1', dispatch_date: '2026-11-19', dispatched_by: 'Roselyn Arguelles', recipient: { id: 'log-a', name: 'Alpha Printer' },
  record_count: 1, logistics_count: 1, supplier_count: 0, internal_count: 0, route_slip_file_name: 'DRR111926.xlsx', client_slips_file_name: 'Tass_Route_111926.pdf',
  email_status: 'FAILED', email_method: null, in_app_notified: true, note: null, created_at: '2026-11-19T08:55:00Z', ...overrides,
});

test('a failed dispatch request keeps both generated files downloadable as a backup', async () => {
  const ui = await dialogFixture();
  try {
    mock.method(api, 'dispatchRmaToLogistics', async () => { throw new ApiError('In-app notification was sent; saving the final dispatch log failed.', 500); });
    await ui.clickDispatch();
    assert.match(ui.doc.querySelector('[role="alert"]')!.textContent!, /saving the final dispatch log failed/);
    const backup = ui.doc.querySelector('[data-testid="dispatch-error-backup"]')!;
    assert.ok(backup, 'backup panel renders on the error path');
    const downloads = [...backup.querySelectorAll('button')];
    assert.deepEqual(downloads.map(b => b.textContent?.trim()), ['Tass_Route_111926.pdf', 'DRR111926.xlsx']);
    for (const button of downloads) await act(async () => button.click());
    assert.deepEqual(ui.urls.created, [ui.pdf, ui.xlsx], 'each button downloads its generated blob');
  } finally { await ui.close(); }
});

test('an unconfirmed deduplicated outcome shows a warning instead of a plain FAILED result, with both downloads', async () => {
  const ui = await dialogFixture();
  try {
    mock.method(api, 'dispatchRmaToLogistics', async () => ({ deduplicated: true, outcome_unconfirmed: true,
      email_error: 'Mail attempt finished, but the final dispatch status could not be saved to the database.', dispatch: dispatched() }));
    await ui.clickDispatch();
    const outcome = ui.doc.querySelector('[data-testid="dispatch-outcome"]')!;
    assert.ok(outcome.querySelector('[data-testid="dispatch-unconfirmed-warning"]'));
    assert.match(outcome.textContent!, /UNCONFIRMED/);
    assert.doesNotMatch(outcome.textContent!, /could not be delivered/, 'not presented as a confirmed delivery failure');
    const banner = outcome.querySelector('[data-testid="dispatch-unconfirmed-warning"]')!.textContent!;
    assert.match(banner, /still in progress or its final email status has not been confirmed/);
    assert.doesNotMatch(banner, /Mail attempt finished|could not be saved/, 'the banner stays true while the original send is in flight');
    const names = [...outcome.querySelectorAll('button')].map(b => b.textContent?.trim());
    assert.ok(names.includes('Tass_Route_111926.pdf') && names.includes('DRR111926.xlsx'));
  } finally { await ui.close(); }
});

test('retrying the same intent reuses the idempotency key; editing the note rotates it and clears stale backups', async () => {
  const ui = await dialogFixture();
  try {
    const keys: string[] = [];
    mock.method(api, 'dispatchRmaToLogistics', async (form: FormData) => { keys.push(String(form.get('idempotency_key'))); throw new ApiError('Request failed (500)', 500); });
    await ui.clickDispatch();
    await ui.clickDispatch();
    assert.equal(keys.length, 2);
    assert.equal(keys[1], keys[0], 'same intent, same key');
    assert.ok(ui.doc.querySelector('[data-testid="dispatch-error-backup"]'));
    await ui.editNote('Please print the RTC slips first.');
    assert.equal(ui.doc.querySelector('[data-testid="dispatch-error-backup"]'), null, 'stale backups are cleared when the intent changes');
    await ui.clickDispatch();
    assert.equal(keys.length, 3);
    assert.notEqual(keys[2], keys[0], 'an edited note is a new intent with a new key');
  } finally { await ui.close(); }
});

test('an in-flight same-key retry shows the truthful in-progress banner and an UNCONFIRMED badge, never FAILED', async () => {
  const ui = await dialogFixture();
  try {
    mock.method(api, 'dispatchRmaToLogistics', async () => ({ deduplicated: true, outcome_unconfirmed: true,
      email_error: 'This dispatch is still in progress or its final email outcome has not yet been confirmed. Check recent dispatches or verify with the recipient before starting a new dispatch; retrying will not resend.',
      dispatch: dispatched({ outcome_unconfirmed: true }) }));
    await ui.clickDispatch();
    const outcome = ui.doc.querySelector('[data-testid="dispatch-outcome"]')!;
    const banner = outcome.querySelector('[data-testid="dispatch-unconfirmed-warning"]')!.textContent!;
    assert.match(banner, /still in progress or its final email status has not been confirmed/);
    assert.doesNotMatch(outcome.textContent!, /Mail attempt finished|could not be saved|could not be delivered/);
    const badges = [...outcome.querySelectorAll('span')].map(span => span.textContent?.trim());
    assert.ok(badges.includes('UNCONFIRMED')); assert.equal(badges.includes('FAILED'), false);
    // The dialog's own title and aria-describedby description must be just as truthful.
    const copy = dialogCopy(ui.doc);
    assert.equal(copy.title, 'Dispatch Status Unconfirmed');
    assert.match(copy.description, /In-app notification recorded for Alpha Printer .* email delivery status is still in progress or unconfirmed/);
    assert.doesNotMatch(copy.description, /\bsent to\b|Mail attempt finished|could not be saved/i);
    assert.doesNotMatch(ui.doc.querySelector('dialog')!.textContent!, /\bsent to\b/i, 'nothing in the dialog claims the slips were sent');
  } finally { await ui.close(); }
});

/** The rendered dialog's accessible name and description (aria-labelledby / aria-describedby). */
function dialogCopy(doc: Document) {
  const dialog = doc.querySelector('dialog')!;
  return {
    title: doc.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent!.trim(),
    description: doc.getElementById(dialog.getAttribute('aria-describedby')!)!.textContent!.trim(),
  };
}

const FINAL_OUTCOMES: Array<{ status: 'SENT' | 'MOCKED' | 'SKIPPED' | 'FAILED'; method: 'smtp' | 'mock' | null; title: string; description: RegExp }> = [
  { status: 'SENT', method: 'smtp', title: 'Dispatched to Logistics', description: /accepted by the mail provider for Alpha Printer and in-app notification delivered/ },
  { status: 'MOCKED', method: 'mock', title: 'Dispatch Recorded (Email Mocked)', description: /In-app notification recorded for Alpha Printer .* mocked on the server and not delivered by email/ },
  { status: 'SKIPPED', method: null, title: 'Dispatch Recorded (Email Skipped)', description: /In-app notification recorded for Alpha Printer .* email was skipped/ },
  { status: 'FAILED', method: 'smtp', title: 'Dispatch Recorded (Email Failed)', description: /In-app notification recorded for Alpha Printer .* email delivery failed/ },
];
for (const expected of FINAL_OUTCOMES) {
  test(`the ${expected.status} outcome dialog title and aria-describedby description match the email result`, async () => {
    const ui = await dialogFixture();
    try {
      mock.method(api, 'dispatchRmaToLogistics', async () => ({ deduplicated: false,
        email_error: expected.status === 'FAILED' ? 'SMTP 554 relay denied' : null,
        dispatch: dispatched({ email_status: expected.status, email_method: expected.method }) }));
      await ui.clickDispatch();
      const copy = dialogCopy(ui.doc);
      assert.equal(copy.title, expected.title);
      assert.match(copy.description, expected.description);
      assert.match(copy.description, /1 RMA slip for 11\/19\/2026/);
      if (expected.status !== 'SENT') assert.doesNotMatch(copy.description, /\bsent to\b/i);
      assert.equal(ui.doc.querySelector('[data-testid="dispatch-unconfirmed-warning"]'), null, 'a finalized outcome is not flagged unconfirmed');
    } finally { await ui.close(); }
  });
}

test('the pre-send description does not promise an email when mail delivery may be mocked or skipped', async () => {
  const ui = await dialogFixture();
  try {
    const { description } = dialogCopy(ui.doc);
    assert.match(description, /in-app notification/);
    assert.match(description, /when mail delivery is configured/);
    assert.doesNotMatch(description, /notification and an email with both files\.$/);
  } finally { await ui.close(); }
});

for (const notified of [true, false]) {
  test(`the in-app notification badge is ${notified ? 'emerald when delivered' : 'amber, not success-green, when not created'}`, async () => {
    const ui = await dialogFixture();
    try {
      mock.method(api, 'dispatchRmaToLogistics', async () => ({ deduplicated: false, email_error: null,
        dispatch: dispatched({ email_status: 'MOCKED', email_method: 'mock', in_app_notified: notified }) }));
      await ui.clickDispatch();
      const badge = ui.doc.querySelector('[data-testid="dispatch-in-app-status"]')!;
      assert.ok(badge, 'in-app badge renders on the outcome screen');
      assert.equal(badge.textContent, notified ? 'Delivered' : 'Not created');
      if (notified) {
        assert.match(badge.className, /\bbg-emerald-50\b/);
      } else {
        assert.match(badge.className, /\bbg-amber-50\b/);
        assert.doesNotMatch(badge.className, /emerald/);
      }
    } finally { await ui.close(); }
  });
}

test("Today's dispatches labels unconfirmed rows UNCONFIRMED and confirmed failures FAILED", async () => {
  const ui = await dialogFixture([
    dispatched({ id: 'd-unconfirmed', recipient: { id: 'log-a', name: 'Alpha Printer' }, email_status: 'FAILED', outcome_unconfirmed: true }),
    dispatched({ id: 'd-failed', recipient: { id: 'log-b', name: 'Bravo Printer' }, email_status: 'FAILED' }),
  ]);
  try {
    const items = [...ui.doc.querySelectorAll('li')];
    const alpha = items.find(li => li.textContent?.includes('Alpha Printer'))!;
    const bravo = items.find(li => li.textContent?.includes('Bravo Printer'))!;
    assert.ok(alpha && bravo, 'both recent dispatches render');
    assert.match(alpha.textContent!, /UNCONFIRMED/); assert.doesNotMatch(alpha.textContent!, /FAILED/);
    assert.match(bravo.textContent!, /FAILED/); assert.doesNotMatch(bravo.textContent!, /UNCONFIRMED/);
  } finally { await ui.close(); }
});

// ── #353: pre-dispatch record count, Manila times, control styling ──
const settlePreview = () => act(async () => { await new Promise(resolve => setTimeout(resolve, DISPATCH_PREVIEW_DELAY_MS + 50)); });
const previewOf = (doc: Document) => doc.querySelector('[data-testid="dispatch-preview"]')!;
const dispatchButton = (ui: { buttons: () => HTMLButtonElement[] }) => ui.buttons().find(b => b.textContent?.trim() === 'Dispatch')!;
const draft = (id: string) => record({ id, record_no: id, is_draft: 'Yes', status: 'Draft' as DeliveryRecord['status'] });

test('pre-send copy states the record count and skipped drafts, and blocks only certain refusals', () => {
  assert.deepEqual(dispatchPreviewCopy({ state: 'ready', count: 3, skippedDrafts: 0 }), { text: '3 records will be dispatched.', tone: 'info', blocking: false });
  assert.deepEqual(dispatchPreviewCopy({ state: 'ready', count: 1, skippedDrafts: 2 }), { text: '1 record will be dispatched (2 drafts skipped).', tone: 'warning', blocking: false });
  assert.equal(dispatchPreviewCopy({ state: 'ready', count: 0, skippedDrafts: 1 }).blocking, true);
  assert.match(dispatchPreviewCopy({ state: 'ready', count: 0, skippedDrafts: 1 }).text, /No submitted RMA records to dispatch \(1 draft skipped\)/);
  assert.equal(dispatchPreviewCopy({ state: 'ready', count: 0, skippedDrafts: 0 }).text, 'No RMA records match this dispatch.');
  assert.equal(dispatchPreviewCopy({ state: 'ready', count: MAX_BULK_SLIP_RECORDS + 1, skippedDrafts: 0 }).blocking, true);
  assert.equal(dispatchPreviewCopy({ state: 'ready', count: MAX_BULK_SLIP_RECORDS, skippedDrafts: 0 }).blocking, false);
  assert.equal(dispatchPreviewCopy({ state: 'loading' }).blocking, false, 'counting never blocks a dispatch');
  assert.equal(dispatchPreviewCopy({ state: 'error', message: 'offline' }).blocking, false, 'a failed count leaves the dispatch to re-check');
  assert.equal(dispatchPreviewCopy({ state: 'invalid', message: 'bad range' }).blocking, true);
});

test('the count and the dispatch share one definition: RMA only, drafts skipped', () => {
  const nonRma = record({ id: 'del-1', category: 'Deliveries' as DeliveryCategory });
  const { records, skippedDrafts } = splitDispatchRecords([record({ id: 'a' }), draft('b'), nonRma], true);
  assert.deepEqual(records.map(r => r.id), ['a']);
  assert.equal(skippedDrafts, 1);
});

test('the dialog shows how many records will be dispatched before Dispatch is pressed', async () => {
  const ui = await dialogFixture([], { loadSelected: async () => [record({ id: 'a' }), record({ id: 'b' }), draft('c')] });
  try {
    await settlePreview();
    assert.equal(previewOf(ui.doc).textContent?.trim(), '2 records will be dispatched (1 draft skipped).');
    assert.equal(previewOf(ui.doc).getAttribute('role'), 'status');
    assert.equal(dispatchButton(ui).disabled, false);
    assert.equal(ui.generateFiles.mock.callCount(), 0, 'counting does not generate files');
  } finally { await ui.close(); }
});

test('Dispatch is disabled when only drafts match, and when the date range is reversed', async () => {
  const drafts = await dialogFixture([], { loadSelected: async () => [draft('d1')] });
  try {
    await settlePreview();
    assert.match(previewOf(drafts.doc).textContent!, /No submitted RMA records to dispatch \(1 draft skipped\)/);
    assert.equal(dispatchButton(drafts).disabled, true);
  } finally { await drafts.close(); }
  let filteredCalls = 0;
  const reversed = await dialogFixture([], { initialScope: 'filtered', defaultDateFrom: '2026-11-20', defaultDateTo: '2026-11-19',
    loadFiltered: async () => { filteredCalls++; return [record()]; } });
  try {
    await settlePreview();
    assert.equal(previewOf(reversed.doc).textContent?.trim(), 'The From date must be on or before the To date.');
    assert.equal(dispatchButton(reversed).disabled, true);
    assert.equal(filteredCalls, 0, 'an invalid range is not fetched');
  } finally { await reversed.close(); }
});

test('the filtered count uses the chosen dates and a failed count does not block Dispatch', async () => {
  const calls: unknown[][] = [];
  const ui = await dialogFixture([], { initialScope: 'filtered', defaultDateFrom: '2026-11-19', defaultDateTo: '2026-11-19',
    loadFiltered: async (...args) => { calls.push(args); throw new Error('Request failed (503)'); } });
  try {
    await settlePreview();
    assert.deepEqual(calls, [['2026-11-19', '2026-11-19', MAX_BULK_SLIP_RECORDS]]);
    assert.match(previewOf(ui.doc).textContent!, /Could not count records before sending \(Request failed \(503\)\)/);
    assert.equal(dispatchButton(ui).disabled, false);
  } finally { await ui.close(); }
});

test("Today's dispatches show Manila time, not the browser's timezone", async () => {
  const ui = await dialogFixture([dispatched({ id: 'd-manila', created_at: '2026-11-19T08:55:00Z' })]);
  try {
    const row = [...ui.doc.querySelectorAll('li')].find(li => li.textContent?.includes('Alpha Printer'))!;
    assert.match(row.textContent!, /04:55\s*PM · Alpha Printer · 1 record/);
  } finally { await ui.close(); }
});

test('dispatch form controls use the shared 44px workflow inputs with a visible focus ring', async () => {
  const ui = await dialogFixture([], { initialScope: 'filtered' });
  try {
    const controls = [ui.doc.querySelector('select')!, ...ui.doc.querySelectorAll('input[type="date"]'), ui.doc.querySelector('textarea')!];
    assert.equal(controls.length, 4);
    for (const control of controls) {
      assert.match(control.className, /\bmin-h-11\b/, control.tagName);
      assert.match(control.className, /focus-visible:ring-4/, control.tagName);
    }
    for (const input of ui.doc.querySelectorAll('input[type="radio"], input[type="checkbox"]')) {
      assert.match(input.className, /focus-visible:outline-2/);
      assert.match(input.closest('label')!.className, /\bmin-h-11\b/, 'radio/checkbox rows are 44px tap targets');
    }
  } finally { await ui.close(); }
});

// Bulk action bar redesign + RMA bulk priority (expected_version) fix.
const bulkRows = () => [
  record({ id: 'rma-high', rma_reference: 'RTC112526-01', record_no: 'RMA-26-00031', priority: '3 - High', rma_version: 1 }),
  record({ id: 'rma-print', rma_reference: 'RMA-26-00030', record_no: 'RMA-26-00030', priority: '2 - Moderate', rma_movement: 'INTERNAL_NO_DRIVER', rma_version: 4 }),
  record({ id: 'rma-done', rma_reference: 'RMA-26-00029', record_no: 'RMA-26-00029', priority: '1 - Low', status: 'Delivered', rma_version: 9 }),
];
const rowBox = (doc: Document, id: string) => {
  const row = [...doc.querySelectorAll('tbody tr')].find(tr => tr.textContent?.includes(id))!;
  return row.querySelector('input[type="checkbox"]') as HTMLInputElement;
};
const bar = (doc: Document) => doc.querySelector('#bulk-action-bar');
const applyButton = (doc: Document) => [...bar(doc)!.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Apply') as HTMLButtonElement;

test('TASS bulk priority on RMA sends only the eligible row with its rma_version and reports Complete rows accurately', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', bulkRows());
    for (const ref of ['RTC112526-01', 'RMA-26-00030', 'RMA-26-00029']) { await act(async () => rowBox(ui.doc, ref).click()); await ui.flush(); }
    assert.match(bar(ui.doc)!.textContent!, /3 selected/);
    assert.equal(ui.doc.querySelector('#bulk-priority-locked-count')?.textContent?.trim(), '1 locked', 'mixed selection flags the locked row up front');
    const apply = applyButton(ui.doc);
    assert.equal(apply.disabled, true, 'Apply waits for a value');
    assert.ok(apply.compareDocumentPosition(ui.doc.querySelector('#bulk-daily-handoff-menu')!) & ui.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      'Apply sits with the edit controls, before the handoff outputs');
    assert.ok(ui.doc.querySelector('#bulk-priority-select')!.compareDocumentPosition(apply) & ui.dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    assert.equal(ui.updates.length, 1);
    assert.equal(ui.updates[0].id, 'rma-print');
    assert.equal(ui.updates[0].priority, '3 - High');
    assert.equal(ui.updates[0].expected_version, 4, 'RMA precondition is the reviewed rma_version');
    assert.equal(ui.updates[0].expected_edit_version, undefined);
    const banner = ui.doc.querySelector('#bulk-result-banner [role="status"]')!;
    assert.match(banner.textContent!, /Priority updated for 1 record\./);
    assert.match(banner.textContent!, /1 record already matched the selected values\./);
    assert.match(banner.textContent!, /1 Complete RMA record was skipped — priority is locked after RMA completion\./);
    assert.doesNotMatch(banner.textContent!, /Delivered record/);
    assert.equal(bar(ui.doc), null, 'every selection resolved');
    await act(async () => (ui.doc.querySelector('[aria-label="Dismiss bulk update summary"]') as HTMLButtonElement).click());
    assert.equal(ui.doc.querySelector('#bulk-result-banner'), null);
  } finally { await ui.close(); }
});

test('RMA Reference cell shows a compact priority badge without changing the 10 RMA columns', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', bulkRows());
    const badges = [...ui.doc.querySelectorAll('[data-testid="rma-priority-badge"]')];
    assert.equal(badges.length, 3);
    assert.deepEqual(badges.map(b => b.textContent), ['Priority: High', 'Priority: Moderate', 'Priority: Low']);
    assert.match(badges[2].getAttribute('title')!, /Priority is locked after RMA completion\./);
    const firstRow = ui.doc.querySelectorAll('tbody tr')[0];
    assert.ok(firstRow.children[1].contains(badges[0]), 'badge lives in the Reference cell');
    assert.equal(ui.headers().length, 10);
  } finally { await ui.close(); }
});

test('a 409 conflict deselects the row and refreshes the list; a transient failure stays selected for one-click retry', async () => {
  const ui = await fixture();
  try {
    const rows = [
      record({ id: 'rma-conflict', rma_reference: 'RMA-26-00040', record_no: 'RMA-26-00040', rma_version: 4 }),
      record({ id: 'rma-ok', rma_reference: 'RMA-26-00041', record_no: 'RMA-26-00041', rma_version: 6 }),
      record({ id: 'rma-net', rma_reference: 'RMA-26-00043', record_no: 'RMA-26-00043', rma_version: 2 }),
    ];
    await ui.render('RMA', 'TASS', rows);
    ui.onUpdate(async id => {
      if (id === 'rma-conflict') throw new ApiError('This RMA changed in another session. Reload it before retrying your change.', 409);
      if (id === 'rma-net') throw new Error('Network unavailable.');
    });
    await act(async () => (ui.doc.querySelector('[aria-label="Select all records on this page"]') as HTMLInputElement).click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    const pagedBefore = ui.paged.mock.callCount();
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    assert.deepEqual(ui.updates.map(u => [u.id, u.expected_version]), [['rma-conflict', 4], ['rma-ok', 6], ['rma-net', 2]]);
    assert.ok(ui.paged.mock.callCount() > pagedBefore, 'the list is refreshed after a conflict');
    assert.match(bar(ui.doc)!.textContent!, /1 selected/);
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').checked, false, 'conflicted row is deselected');
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, false, 'a successful post-conflict refresh (here returning the same token) never leaves the row blocked');
    assert.equal(rowBox(ui.doc, 'RMA-26-00043').checked, true, 'transient failure stays selected');
    const alert = ui.doc.querySelector('#bulk-result-banner [role="alert"]')!;
    assert.equal(ui.doc.querySelector('#bulk-result-banner')!.getAttribute('data-tone'), 'warning');
    assert.match(alert.textContent!, /1 RMA record changed in another session\. The list has been refreshed — review the latest values before selecting it again\./);
    assert.match(alert.textContent!, /1 record failed to update and remains selected for retry\. Network unavailable\./);
    assert.doesNotMatch(alert.textContent!, /expected_version/);
    // Retry: the pending priority is kept, and only the transient failure is resent.
    ui.onUpdate(async () => {});
    assert.equal((ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement).value, '3 - High');
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    assert.deepEqual(ui.updates.slice(3).map(u => [u.id, u.expected_version]), [['rma-net', 2]]);
    assert.equal(bar(ui.doc), null);
  } finally { await ui.close(); }
});

test('Clear selection resets pending bulk values; the bar hides while a record workspace is open', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', bulkRows());
    await act(async () => rowBox(ui.doc, 'RMA-26-00030').click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    await act(async () => (ui.doc.querySelector('[aria-label="Clear bulk selection"]') as HTMLButtonElement).click()); await ui.flush();
    assert.equal(bar(ui.doc), null);
    await act(async () => rowBox(ui.doc, 'RMA-26-00030').click()); await ui.flush();
    assert.equal((ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement).value, '', 'a new selection starts clean');
    mock.method(api, 'getRecord', async () => { throw new ApiError('Not available in this test', 500); });
    const open = ui.doc.querySelector('tbody tr button[title^="Open RMA record"]') as HTMLButtonElement;
    await act(async () => open.click()); await ui.flush();
    assert.equal(bar(ui.doc), null, 'no bulk bar floating over the record view');
  } finally { await ui.close(); }
});

test('Logistics on RMA keeps export-only bulk actions with no edit group or Apply', async () => {
  installLegacySession('LOGISTICS', 'rma');
  const ui = await fixture();
  try {
    await ui.render('RMA', 'Logistics', bulkRows());
    await act(async () => rowBox(ui.doc, 'RMA-26-00030').click()); await ui.flush();
    assert.ok(ui.doc.querySelector('#bulk-extract-slips'));
    assert.ok(ui.doc.querySelector('#bulk-tass-daily-route-slip'));
    assert.equal(ui.doc.querySelector('#bulk-priority-select'), null);
    assert.equal(applyButton(ui.doc), undefined);
    assert.equal(ui.doc.querySelector('#bulk-priority-locked-count'), null);
  } finally { await ui.close(); }
});

// Code review run 1 regressions: refresh race, scope changes during Apply, truthful mixed summaries, Create branch.
const deferred = <T,>() => {
  let resolve!: (value: T) => void; let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const page = (rows: DeliveryRecord[]) => ({ rows, total: rows.length, page: 1, limit: 25, hasMore: false, nextCursor: null });

test('after a 409 the rejected row cannot be reselected until the refreshed list shows its new version', async () => {
  const ui = await fixture();
  try {
    const conflict = record({ id: 'rma-conflict', rma_reference: 'RMA-26-00040', record_no: 'RMA-26-00040', rma_version: 4 });
    await ui.render('RMA', 'TASS', [conflict]);
    ui.onUpdate(async () => { throw new ApiError('This RMA changed in another session. Reload it before retrying your change.', 409); });
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    const refresh = deferred<ReturnType<typeof page>>();
    ui.paged.mock.mockImplementation(() => refresh.promise);
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    // Refresh still in flight: the cached row is visible but cannot be selected, and nothing claims a refresh yet.
    assert.equal(ui.doc.querySelector('#bulk-result-banner'), null, 'no summary before the refreshed list arrives');
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, true);
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    assert.equal(bar(ui.doc), null, 'the stale row was not reselected');
    refresh.resolve(page([{ ...conflict, rma_version: 5 }])); await ui.flush();
    assert.match(ui.doc.querySelector('#bulk-result-banner [role="alert"]')!.textContent!, /The list has been refreshed — review the latest values before selecting it again\./);
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, false, 'selectable again once the new version is shown');
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    ui.onUpdate(async () => {});
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    assert.equal(ui.updates.at(-1)!.expected_version, 5, 'the retry uses the refreshed version');
  } finally { await ui.close(); }
});

test('a failed post-conflict refresh gets its own retry guidance and never claims the list was refreshed', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', [record({ id: 'rma-conflict', rma_reference: 'RMA-26-00040', record_no: 'RMA-26-00040', rma_version: 4 })]);
    ui.onUpdate(async () => { throw new ApiError('This RMA changed in another session. Reload it before retrying your change.', 409); });
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    ui.paged.mock.mockImplementation(async () => { throw new Error('offline'); });
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    const text = ui.doc.querySelector('#bulk-result-banner [role="alert"]')!.textContent!;
    assert.match(text, /The list could not be refreshed — use Refresh list, then review the latest values before selecting it again\./);
    assert.doesNotMatch(text, /has been refreshed/);
  } finally { await ui.close(); }
});

test('an Apply still running when the page or filters change never restores its old selection or summary', async () => {
  const ui = await fixture();
  try {
    const rows = [
      record({ id: 'rma-a', rma_reference: 'RMA-26-00050', record_no: 'RMA-26-00050', rma_version: 1 }),
      record({ id: 'rma-b', rma_reference: 'RMA-26-00051', record_no: 'RMA-26-00051', rma_version: 3 }),
    ];
    await ui.render('RMA', 'TASS', rows);
    const write = deferred<void>();
    ui.onUpdate(() => write.promise);
    await act(async () => rowBox(ui.doc, 'RMA-26-00050').click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    await act(async () => { applyButton(ui.doc).click(); }); await ui.flush();
    assert.equal(rowBox(ui.doc, 'RMA-26-00051').disabled, true, 'checkbox edits are blocked while the batch runs');
    // Filter change mid-batch starts a new scope.
    await ui.setValue(ui.doc.querySelector('input[placeholder^="Search ref"]') as HTMLInputElement, 'RMA-26');
    assert.equal(bar(ui.doc), null);
    write.reject(new Error('Network unavailable.')); await ui.flush();
    assert.equal(bar(ui.doc), null, 'the failed off-scope row is not restored as a selection');
    assert.equal(ui.doc.querySelector('#bulk-result-banner'), null, 'the old summary is discarded');
    // A new selection in the new scope works normally.
    ui.onUpdate(async () => {});
    await act(async () => rowBox(ui.doc, 'RMA-26-00051').click()); await ui.flush();
    assert.match(bar(ui.doc)!.textContent!, /1 selected/);
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    assert.deepEqual(ui.updates.slice(1).map(u => [u.id, u.expected_version]), [['rma-b', 3]]);
    assert.match(ui.doc.querySelector('#bulk-result-banner [role="status"]')!.textContent!, /Priority updated for 1 record\./);
  } finally { await ui.close(); }
});

test('mixed status + priority summaries report only the fields each row actually saved', async () => {
  installLegacySession('LOGISTICS', 'deliveries');
  const ui = await fixture();
  try {
    const delivery = (id: string, priority: string) => record({ id, record_no: id, category: 'Deliveries', rma_reference: null, reference: id, priority,
      status: 'Scheduled', allowed_statuses: ['On-Hold', 'Pending'], edit_version: `record:${id}` } as Partial<DeliveryRecord>);
    await ui.render('Deliveries', 'Logistics', [delivery('DEL-1', '3 - High'), delivery('DEL-2', '1 - Low')]);
    await act(async () => (ui.doc.querySelector('[aria-label="Select all records on this page"]') as HTMLInputElement).click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-status-select') as HTMLSelectElement, 'On-Hold');
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    assert.deepEqual(ui.updates.map(u => [u.id, u.status, u.priority]), [['DEL-1', 'On-Hold', undefined], ['DEL-2', 'On-Hold', '3 - High']]);
    const banner = ui.doc.querySelector('#bulk-result-banner [role="status"]')!;
    assert.equal(banner.textContent, 'Status updated for 2 records. Priority updated for 1 record. 1 record already had the selected priority.');
    assert.doesNotMatch(banner.textContent!, /Status and priority changes applied/);
    assert.equal(banner.querySelectorAll('[data-bulk-result-item]').length, 3, 'rendered as structured segments');
  } finally { await ui.close(); }
});

test('the bulk bar hides while the Create form is open', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', bulkRows());
    await act(async () => rowBox(ui.doc, 'RMA-26-00030').click()); await ui.flush();
    assert.ok(bar(ui.doc));
    const create = [...ui.doc.querySelectorAll('button')].find(b => b.textContent?.trim() === 'New Record') as HTMLButtonElement;
    await act(async () => create.click()); await ui.flush();
    assert.equal(bar(ui.doc), null);
  } finally { await ui.close(); }
});

// Code review run 2 regressions: refresh across a scope change, monotonic RMA versions, same-token recovery.
const conflictRow = (version: number) => record({ id: 'rma-conflict', rma_reference: 'RMA-26-00040', record_no: 'RMA-26-00040', rma_version: version });
const versionConflict = () => new ApiError('This RMA changed in another session. Reload it before retrying your change.', 409);

test('a 409 that lands after a filter change still refreshes the lists, and the row unblocks on the newer version', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', [conflictRow(4)]);
    const write = deferred<void>();
    ui.onUpdate(() => write.promise);
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    await act(async () => { applyButton(ui.doc).click(); }); await ui.flush();
    // Same record is present in the new result set.
    await ui.setValue(ui.doc.querySelector('input[placeholder^="Search ref"]') as HTMLInputElement, 'RMA-26-00040');
    const refresh = deferred<ReturnType<typeof page>>();
    ui.paged.mock.mockImplementation(() => refresh.promise);
    const before = ui.paged.mock.callCount();
    write.reject(versionConflict()); await ui.flush();
    assert.ok(ui.paged.mock.callCount() > before, 'the refresh starts even though the scope changed');
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, true, 'blocked while the refresh is in flight');
    refresh.resolve(page([conflictRow(5)])); await ui.flush();
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, false, 'the refreshed v5 row is selectable');
    assert.equal(bar(ui.doc), null, 'no old selection restored');
    assert.equal(ui.doc.querySelector('#bulk-result-banner'), null, 'no old summary over the new scope');
  } finally { await ui.close(); }
});

test('an older cached RMA version never clears a conflict block, for the row or select-all', async () => {
  const ui = await fixture();
  try {
    const other = record({ id: 'rma-other', rma_reference: 'RMA-26-00060', record_no: 'RMA-26-00060', rma_version: 1 });
    await ui.render('RMA', 'TASS', [conflictRow(4), other]);
    ui.onUpdate(async () => { throw versionConflict(); });
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    // The post-conflict refresh fails, so the block stays; then another list (different query key)
    // answers with an older cached copy of the row.
    ui.paged.mock.mockImplementation(async () => { throw new Error('offline'); });
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    ui.paged.mock.mockImplementation(async () => page([conflictRow(3), other]));
    await ui.setValue(ui.doc.querySelector('input[placeholder^="Search ref"]') as HTMLInputElement, 'RMA-26');
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, true, 'v3 is older than the rejected v4');
    await act(async () => (ui.doc.querySelector('[aria-label="Select all records on this page"]') as HTMLInputElement).click()); await ui.flush();
    assert.match(bar(ui.doc)!.textContent!, /1 selected/, 'select-all skips the blocked row');
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').checked, false);
    await act(async () => (ui.doc.querySelector('[aria-label="Clear bulk selection"]') as HTMLButtonElement).click()); await ui.flush();
    // A later fetch with a genuinely newer version unblocks the row.
    ui.paged.mock.mockImplementation(async () => page([conflictRow(5), other]));
    await act(async () => { await ui.client.invalidateQueries({ queryKey: ['records'] }); }); await ui.flush();
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, false);
    await act(async () => (ui.doc.querySelector('[aria-label="Select all records on this page"]') as HTMLInputElement).click()); await ui.flush();
    assert.match(bar(ui.doc)!.textContent!, /2 selected/);
  } finally { await ui.close(); }
});

test('a 409 with another cause surfaces the server reason and the row recovers after a successful refresh with the same token', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', [conflictRow(4)]);
    ui.onUpdate(async () => { throw new ApiError("Priority can't be changed after a record is Delivered.", 409); });
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    const text = ui.doc.querySelector('#bulk-result-banner [role="alert"]')!.textContent!;
    assert.match(text, /1 RMA record could not be updated: Priority can't be changed after a record is Delivered\./);
    assert.doesNotMatch(text, /changed in another session/);
    const calls = ui.paged.mock.callCount();
    await act(async () => (ui.doc.querySelector('#bulk-result-refresh') as HTMLButtonElement).click()); await ui.flush();
    assert.ok(ui.paged.mock.callCount() > calls, 'the banner offers a visible Refresh list action');
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, false, 'same token after an authoritative refresh is selectable again');
    await act(async () => (ui.doc.querySelector('[aria-label="Select all records on this page"]') as HTMLInputElement).click()); await ui.flush();
    assert.match(bar(ui.doc)!.textContent!, /1 selected/);
  } finally { await ui.close(); }
});

// Code review run 3 regression: a confirmed post-conflict version carries across list caches.
test('after one list confirms the newer version, another cached list never re-enables the rejected copy during its refetch', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', [conflictRow(4)]);
    ui.paged.mock.mockImplementation(async () => page([conflictRow(4)]));
    const search = () => ui.doc.querySelector('input[placeholder^="Search ref"]') as HTMLInputElement;
    // Prime a second list key (filter B) holding v4, then return to the original list (A).
    await ui.setValue(search(), 'RMA-26');
    await ui.setValue(search(), '');
    ui.onUpdate(async () => { throw versionConflict(); });
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    ui.paged.mock.mockImplementation(async () => page([conflictRow(5)]));
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, false, 'list A refreshed to v5');
    // Switch to list B while its background refetch is held open: its cached v4 must stay blocked.
    const refetchB = deferred<ReturnType<typeof page>>();
    ui.paged.mock.mockImplementation(() => refetchB.promise);
    await ui.setValue(search(), 'RMA-26');
    assert.match(ui.doc.querySelector('tbody')!.textContent!, /RMA-26-00040/);
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, true, 'cached v4 on another list stays unselectable');
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    assert.equal(bar(ui.doc), null, 'the stale copy was not captured');
    refetchB.resolve(page([conflictRow(5)])); await ui.flush();
    assert.equal(rowBox(ui.doc, 'RMA-26-00040').disabled, false, 'selectable once list B shows v5');
  } finally { await ui.close(); }
});

test('Refresh list rewords the banner from the manual refresh outcome', async () => {
  const ui = await fixture();
  try {
    await ui.render('RMA', 'TASS', [conflictRow(4)]);
    ui.onUpdate(async () => { throw versionConflict(); });
    await act(async () => rowBox(ui.doc, 'RMA-26-00040').click()); await ui.flush();
    await ui.setValue(ui.doc.querySelector('#bulk-priority-select') as HTMLSelectElement, '3 - High');
    ui.paged.mock.mockImplementation(async () => { throw new Error('offline'); });
    await act(async () => applyButton(ui.doc).click()); await ui.flush();
    const text = () => ui.doc.querySelector('#bulk-result-banner [role="alert"]')!.textContent!;
    assert.match(text(), /The list could not be refreshed/);
    ui.paged.mock.mockImplementation(async () => page([conflictRow(5)]));
    await act(async () => (ui.doc.querySelector('#bulk-result-refresh') as HTMLButtonElement).click()); await ui.flush();
    assert.match(text(), /The list has been refreshed — review the latest values before selecting it again\./);
    assert.doesNotMatch(text(), /could not be refreshed/);
  } finally { await ui.close(); }
});
