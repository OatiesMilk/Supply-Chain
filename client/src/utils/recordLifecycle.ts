import type { DeliveryRecord, DeliveryStatus, RecordLineItem, RmaContact, UserRole } from '../types';
import { canonicalRmaCategory, isReturnToCustomerCategory, TRANSFER_OUT_CATEGORY } from './rma';
import { rmaLineItemErrors } from './rmaItems';

export function submissionErrors(data: {
  company_name: string; company_id: string; reference: string; delivery_date: string; category?: string;
  rma_reference?: string; rma_type?: string; purchase_date?: string; rma_movement?: string | null; is_internal_transfer?: boolean;
  priority?: string; area?: string; account_manager?: string;
  customer_contact_name?: string; customer_contact_email?: string; customer_contact_phone?: string;
  service_slip_no?: string | null; rma_contacts?: readonly RmaContact[]; line_items?: readonly RecordLineItem[];
}, isDraft: boolean): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!data.company_name.trim()) errors.company_name = 'Company Name is required';
  else if (!data.company_id) errors.company_name = 'Select a company from the list';
  const isRma = data.category === 'RMA';
  if (!isRma && !isDraft && !data.reference.trim()) errors.reference = 'Reference (SAP number) is required';
  if (!isRma && !isDraft && !data.delivery_date) errors.delivery_date = 'Delivery Date is required';
  if (isRma) {
    // Category decides the slip prefix, so Save and Save as Draft both need it. The reference itself is server-generated.
    const category = canonicalRmaCategory(data.rma_type);
    if (!category) errors.rma_type = 'Select a category to generate the slip reference';
    if (data.is_internal_transfer && category !== TRANSFER_OUT_CATEGORY) errors.is_internal_transfer = 'Non-RMA internal transfer is only available for Transfer Out Slip (TXO)';
    else if (data.is_internal_transfer && data.rma_movement === 'SUPPLIER_COLLECTION') errors.rma_movement = 'Non-RMA internal transfers must use Logistics transport or Internal / no driver';
    if (!isDraft && !['LOGISTICS_TRANSPORT', 'SUPPLIER_COLLECTION', 'INTERNAL_NO_DRIVER'].includes(data.rma_movement ?? '')) errors.rma_movement = 'Select a movement method before submitting';
    if (!errors.rma_movement && !isDraft && data.rma_movement === 'LOGISTICS_TRANSPORT' && !deliveryScheduleState(data.delivery_date).valid) errors.delivery_date = 'A valid Delivery Date is required for Logistics transport';
    if (!data.priority?.trim()) errors.priority = 'Priority is required';
    else if (!['1 - Low', '2 - Moderate', '3 - High'].includes(data.priority)) errors.priority = 'Select a valid Priority';
    if (!data.area?.trim()) errors.area = 'Area is required';
    if (!data.account_manager?.trim()) errors.account_manager = 'Account Manager is required';
    const email = data.customer_contact_email?.trim() ?? '';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.customer_contact_email = 'Enter a valid email address';
    if ((data.service_slip_no ?? '').trim() && !isReturnToCustomerCategory(data.rma_type)) errors.service_slip_no = 'Service Slip (SS#) is only allowed for Return to Customer Slip (RTC) records';
    const badContact = (data.rma_contacts ?? []).find(c => (c.email ?? '').trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((c.email ?? '').trim()));
    if (badContact) errors.rma_contacts = 'Enter a valid contact email address';
    const itemError = data.line_items?.length ? rmaLineItemErrors(data.line_items, !isDraft) : null;
    if (itemError) errors.line_items = itemError;
  }
  return errors;
}

export function isDraftRecord(record: Pick<DeliveryRecord, 'status' | 'is_draft'>): boolean {
  return record.status === 'Draft' || record.is_draft === 'Yes';
}

export function selectableStatuses(record: DeliveryRecord, role: UserRole): DeliveryStatus[] {
  const isStartedRma = record.category === 'RMA' && Boolean(
    record.rma_transport_started_at ||
    record.rma_received_at ||
    record.rma_transport_status === 'IN_TRANSIT' ||
    record.rma_transport_status === 'COMPLETED'
  );
  return (record.allowed_statuses ?? []).filter(status => status !== 'In Transit' &&
    (record.category !== 'RMA' || status !== 'Delivered' || role === 'TASS') &&
    (role !== 'Sales Coordinator' || status === 'Draft' || (isDraftRecord(record) && status === 'Scheduled')) &&
    (status !== 'Draft' || ((role === 'Sales Coordinator' || role === 'Admin' || (role === 'TASS' && record.category === 'RMA')) && !record.time_in && !isStartedRma)));
}

/** Plain-language effects shown before a submitted record is returned to Draft. */
export function returnToDraftConsequences(record: Pick<DeliveryRecord, 'driver' | 'category'>): string[] {
  const driver = (record.driver ?? '').trim();
  const hasDispatch = record.category !== 'RMA';
  const lines: string[] = [];
  if (driver) lines.push(`${driver} will no longer see this run until you submit it again.`);
  if (hasDispatch) lines.push("Logistics can't change the driver or vehicle while it's a Draft.");
  lines.push(hasDispatch
    ? 'You can edit the order details, then press Submit to send it back to Logistics.'
    : 'You can edit the details, then press Submit to send it again.');
  return lines;
}

export function canRecordTimeIn(record: DeliveryRecord): boolean {
  return record.category !== 'RMA' && !isDraftRecord(record) && !!record.driver && !record.time_in &&
    (record.status === 'Scheduled' || record.status === 'Rescheduled');
}

export function deliveryScheduleState(deliveryDate: string, today = manilaToday()): { valid: boolean; future: boolean; overdue: boolean; daysLate: number } {
  const epochDay = (value: string) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return Math.floor(date.getTime() / 86_400_000);
  };
  const dueDay = epochDay(deliveryDate);
  const todayDay = epochDay(today);
  if (dueDay === null || todayDay === null) return { valid: false, future: false, overdue: false, daysLate: 0 };
  const daysLate = Math.max(0, todayDay - dueDay);
  return { valid: true, future: dueDay > todayDay, overdue: daysLate > 0, daysLate };
}

export function hasValidRunTimeIn(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  return !Number.isNaN(new Date(value).getTime());
}

export function isDashboardRunActionable(record: DeliveryRecord, today = manilaToday()): boolean {
  if (record.category === 'RMA' || isDraftRecord(record) || ['Delivered', 'Transport Complete'].includes(record.status) || !record.driver) return false;
  const schedule = deliveryScheduleState(record.delivery_date, today);
  const started = hasValidRunTimeIn(record.time_in);
  return started || (schedule.valid && !schedule.future);
}

export function dashboardRunDaysLate(record: DeliveryRecord, today = manilaToday()): number {
  if (record.category !== 'Deliveries') return 0;
  if (['Delivered', 'Transport Complete'].includes(record.status)) return record.completed_late ? Math.max(0, record.days_late ?? 0) : 0;
  return deliveryScheduleState(record.delivery_date, today).daysLate;
}

export const PRIORITY_LOCKED_NOTE = 'Priority is locked after transport completion.';
/** RMA rows display "Complete" and may never have had a transport leg (Internal Printing, supplier movement). */
export const RMA_PRIORITY_LOCKED_NOTE = 'Priority is locked after RMA completion.';

/** Category-accurate locked-priority explanation; non-RMA keeps the long-standing transport wording. */
export function priorityLockedNote(category?: string | null): string {
  return category === 'RMA' ? RMA_PRIORITY_LOCKED_NOTE : PRIORITY_LOCKED_NOTE;
}

/** Delivered is the only state with no further transitions, so its Priority is read-only for every role. */
export function isPriorityLocked(record: Pick<DeliveryRecord, 'status'>): boolean {
  return record.status === 'Delivered' || record.status === 'Transport Complete';
}

export function manilaToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Logistics and Admin rescheduling a Delivery must set the new date in the same action (TSK-123). */
export function rescheduleNeedsNewDate(category: string, role?: string | null): boolean {
  return category === 'Deliveries' && ['LOGISTICS', 'ADMIN', 'Logistics', 'Admin'].includes(role ?? '');
}

/** Validation message for the "New delivery date" entered when rescheduling a Delivery, or null when valid. */
export function rescheduleDateError(newDate: string, currentDate: string, today = manilaToday()): string | null {
  if (!newDate) return 'Enter the new delivery date.';
  if (!deliveryScheduleState(newDate, today).valid) return 'Enter a valid date.';
  if (newDate < today) return 'The new delivery date cannot be in the past.';
  if (newDate === currentDate) return 'The new delivery date must be different from the current delivery date.';
  return null;
}

export function manilaDateTimeInput(iso: string | null | undefined): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return '';
  return new Date(Date.parse(iso) + 8 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

export function manilaInputToIso(value: string): string {
  return new Date(`${value}:00+08:00`).toISOString();
}
