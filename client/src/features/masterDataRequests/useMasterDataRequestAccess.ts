import type { MasterDataEntityType } from '@/api';
import { usePermissions } from '@/hooks/usePermissions';
import { useAuthStore } from '@/store/authStore';
import { MASTER_DATA_REQUEST_SUMMARY, useMasterDataRequestsQuery } from '@/api/queries/useMasterDataRequestsQuery';

/** Screens that make a LEGACY session an RMA editor (server recordAccess.canWriteCategory). */
export const LEGACY_RMA_EDITOR_SCREENS = ['rma', 'driver_dashboard', 'driver', 'calendar', 'driver_board'] as const;

/** Mirrors the server: only TASS submits, with RMA write plus read access to the target directory.
 * V1 evaluates RMA write on the client (screen-independent, so My Requests works). A LEGACY client cannot
 * see RMA policy overrides, so it also requires an RMA editor screen and the server's own capabilities. */
export function useMasterDataRequestAccess() {
  const role = useAuthStore(state => state.authUser?.role);
  const access = usePermissions();
  const tass = role === 'TASS';
  const companies = access.canResource('companies', 'READ');
  const suppliers = access.canResource('suppliers', 'READ');
  const canReadOwnRequests = tass && (companies || suppliers);
  // One shared, smallest list read: exact pending count plus server capabilities.
  const summary = useMasterDataRequestsQuery(MASTER_DATA_REQUEST_SUMMARY, canReadOwnRequests);
  const serverCaps = summary.data?.capabilities;
  const legacyRmaScreen = access.canResource('records') && LEGACY_RMA_EDITOR_SCREENS.some(screen => access.canAccess(screen));
  const rmaWrite = access.v1 ? access.can('CATEGORY', 'RMA', 'WRITE') : legacyRmaScreen;
  // V1 evaluates RMA write on the client; LEGACY requires a successful summary with an explicit
  // affirmative server capability. A failed refetch keeps stale data, so a pending, failed or
  // failed-refetch summary never exposes a submit the server would refuse.
  const serverAllowsCompany = access.v1 ? (serverCaps?.can_submit_company ?? true) : summary.isSuccess && serverCaps?.can_submit_company === true;
  const serverAllowsSupplier = access.v1 ? (serverCaps?.can_submit_supplier ?? true) : summary.isSuccess && serverCaps?.can_submit_supplier === true;
  return {
    canRequestCompany: tass && rmaWrite && companies && serverAllowsCompany,
    canRequestSupplier: tass && rmaWrite && suppliers && serverAllowsSupplier,
    canReadOwnRequests,
    /** Both directories readable: the entity filter is meaningful. */
    canReadBothTypes: tass && companies && suppliers,
    pendingCount: summary.data?.counts.pending ?? 0,
  };
}

/** Entity types this account may submit (or resubmit), in display order. */
export function allowedSubmitTypes(canRequestCompany: boolean, canRequestSupplier: boolean): MasterDataEntityType[] {
  return [...(canRequestCompany ? ['COMPANY' as const] : []), ...(canRequestSupplier ? ['SUPPLIER' as const] : [])];
}
