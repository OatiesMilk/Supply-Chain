import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ClipboardList, FileSearch, Plus, RotateCcw, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import type { ApiMasterDataAdditionRequest, MasterDataEntityType } from '@/api';
import { ActionDialog } from '@/components/ActionDialog';
import { Pagination } from '@/components/Pagination';
import { EmptyState } from '@/components/UiPrimitives';
import { useMasterDataRequestDetailQuery, useMasterDataRequestsQuery } from '@/api/queries/useMasterDataRequestsQuery';
import { btnPrimaryClass, btnSecondaryClass, cardClass } from '@/utils/uiClasses';
import MasterDataAdditionRequestDialog from './MasterDataAdditionRequestDialog';
import { allowedSubmitTypes, useMasterDataRequestAccess } from './useMasterDataRequestAccess';
import {
  DEFAULT_REQUEST_PAGE_SIZE, EntityBadge, MISSING_TARGET_NOTICE, OpenedFromNotificationPill, REQUEST_PAGE_SIZES, RequestDetails, RequestStatusBadge,
  SEARCH_DEBOUNCE_MS, StatusTabs, formatManila, serverStatusCounts, useScrollToHighlight, withPinnedTarget, type StatusTab,
} from './requestDisplay';

const pressClass = 'transition-[transform,background-color,border-color] duration-150 ease-out active:scale-[0.97] motion-reduce:active:scale-100';
const searchInputClass = 'w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-brand-blue focus:outline-none focus:ring-2 focus:ring-brand-blue/20';
const selectClass = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-brand-blue focus:outline-none focus:ring-2 focus:ring-brand-blue/25';

function ctaLabel(types: readonly MasterDataEntityType[]) {
  if (types.length > 1) return 'Request Company / Supplier';
  return types[0] === 'COMPANY' ? 'Request Company' : 'Request Supplier';
}

/** Rejection reason, review notes and reviewer: the part of a request that answers "what happened?". */
function Outcome({ request }: { request: ApiMasterDataAdditionRequest }) {
  return (
    <div className="space-y-1.5 text-xs">
      {request.status === 'APPROVED' && request.created_entity_name && <p className="font-semibold text-emerald-800">Created: {request.created_entity_name}</p>}
      {request.status === 'REJECTED' && request.rejection_reason && (
        <div className="rounded-lg border border-red-200/80 bg-red-50/70 px-3 py-2 text-red-900">
          <p className="font-semibold">Rejection reason</p>
          <p className="mt-0.5 whitespace-pre-line break-words">{request.rejection_reason}</p>
        </div>
      )}
      {request.review_notes && <p className="whitespace-pre-line break-words text-slate-600">Review notes: {request.review_notes}</p>}
      {request.reviewed_by && <p className="text-slate-500">Reviewed by {request.reviewed_by.name} · {formatManila(request.reviewed_at)}</p>}
    </div>
  );
}

function SkeletonRows() {
  return (
    <ul aria-hidden="true" className="divide-y divide-slate-100">
      {[0, 1, 2].map(row => (
        <li key={row} className="space-y-2 p-4">
          <div className="flex items-center gap-2"><span className="h-5 w-16 rounded-full bg-slate-100 motion-safe:animate-pulse" /><span className="h-4 w-48 rounded bg-slate-100 motion-safe:animate-pulse" /></div>
          <span className="block h-3 w-32 rounded bg-slate-100 motion-safe:animate-pulse" />
          <span className="block h-3 w-64 max-w-full rounded bg-slate-100 motion-safe:animate-pulse" />
        </li>
      ))}
    </ul>
  );
}

/** TASS: every Company/Supplier addition request this user sent, with its outcome, on one page.
 * Filtered, searched and paged on the server; a notification target outside the page is fetched and pinned. */
export default function MyRequestsView({ selectedAdditionRequestId = null, clearSelectedAdditionRequestId, additionRequestNonce = 0 }: {
  /** The route's ?request= target (store state): the highlight follows it, including Back to no target. */
  selectedAdditionRequestId?: string | null;
  clearSelectedAdditionRequestId?: () => void;
  /** Bumped on every request navigation, so the same notification again re-scrolls. */
  additionRequestNonce?: number;
}) {
  const { canRequestCompany, canRequestSupplier, canReadOwnRequests, canReadBothTypes } = useMasterDataRequestAccess();
  const allowedTypes = allowedSubmitTypes(canRequestCompany, canRequestSupplier);
  const [status, setStatus] = useState<StatusTab>('ALL');
  const [entity, setEntity] = useState<'ALL' | MasterDataEntityType>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_REQUEST_PAGE_SIZE);
  const [requesting, setRequesting] = useState(false);
  const [resubmitting, setResubmitting] = useState<ApiMasterDataAdditionRequest | null>(null);
  const [inspecting, setInspecting] = useState<ApiMasterDataAdditionRequest | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The highlight is the route target itself (never a detached copy), so Back/Forward clear and restore it.
  const highlightId = canReadOwnRequests ? selectedAdditionRequestId : null;
  // Dismiss clears the target and drops ?request= in place: no history entry, and a reload stays clean.
  const dismissHighlight = () => {
    clearSelectedAdditionRequestId?.();
    const params = new URLSearchParams(window.location.search);
    if (params.has('request')) {
      params.delete('request');
      const search = params.toString();
      window.history.replaceState({ screen: 'my_requests' }, '', `${window.location.pathname}${search ? `?${search}` : ''}`);
    }
  };

  useEffect(() => {
    const next = searchInput.trim();
    // Only a real change of search text resets paging (not the initial mount or whitespace edits).
    if (next === search) return;
    const timer = setTimeout(() => { setSearch(next); setPage(1); }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, search]);

  const entityFilter = canReadBothTypes ? entity : 'ALL';
  const query = useMasterDataRequestsQuery({ status, entity_type: entityFilter, search: search || undefined, page, limit: pageSize }, canReadOwnRequests);
  // When the last page empties (background change), fall back to the last real page.
  const serverPages = query.data?.pages;
  useEffect(() => {
    if (typeof serverPages === 'number' && serverPages >= 1 && page > serverPages) setPage(serverPages);
  }, [serverPages, page]);
  const rows = useMemo(() => query.data?.requests ?? [], [query.data]);
  const inPage = highlightId ? rows.find(row => row.id === highlightId) : undefined;
  const detail = useMasterDataRequestDetailQuery(highlightId, canReadOwnRequests && !!highlightId && query.isSuccess && !inPage);
  // A failed refetch keeps the old cached data; never show that stale target.
  const pinned = inPage || detail.isError ? undefined : detail.data;
  const highlighted = inPage ?? pinned;
  const visible = withPinnedTarget(rows, pinned);
  const highlightRef = useScrollToHighlight(highlighted?.id, !!highlighted, additionRequestNonce);
  const counts = serverStatusCounts(query.data?.counts);
  const total = query.data?.total ?? rows.length;
  const filtered = status !== 'ALL' || entityFilter !== 'ALL' || !!search;
  const canResubmit = (row: ApiMasterDataAdditionRequest) => row.status === 'REJECTED' && allowedTypes.includes(row.entity_type);

  const clearFilters = () => { setStatus('ALL'); setEntity('ALL'); setSearchInput(''); setSearch(''); setPage(1); };
  const sent = (submitted: ApiMasterDataAdditionRequest | undefined, again: boolean) => {
    if (!submitted) return;
    const message = again ? `New request sent for "${submitted.name}".` : `Request sent for "${submitted.name}".`;
    setNotice(`${message} You will be notified when an Admin reviews it.`);
    toast.success(message);
  };
  // Never nest dialogs: Details closes before the resubmit form opens.
  const startResubmit = (row: ApiMasterDataAdditionRequest) => { setInspecting(null); setNotice(null); setResubmitting(row); };

  return (
    <div id="my-requests-view" className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900">My Requests</h2>
          <p className="mt-0.5 text-sm text-slate-600">Company and supplier addition requests you sent to an Admin. You are notified when each is approved or rejected.</p>
        </div>
        {allowedTypes.length > 0 && (
          <button type="button" className={`${btnPrimaryClass} ${pressClass} w-full shrink-0 sm:w-auto`} onClick={() => { setNotice(null); setRequesting(true); }}>
            <Plus aria-hidden="true" className="h-4 w-4" />{ctaLabel(allowedTypes)}
          </button>
        )}
      </div>

      <div className={`${cardClass} flex flex-col gap-3 p-3 lg:flex-row lg:items-center`}>
        <StatusTabs value={status} onChange={next => { setStatus(next); setPage(1); }} counts={counts} />
        {canReadBothTypes && (
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">Type
            <select value={entity} onChange={event => { setEntity(event.target.value as typeof entity); setPage(1); }} className={selectClass}>
              <option value="ALL">All types</option><option value="COMPANY">Company</option><option value="SUPPLIER">Supplier</option>
            </select>
          </label>
        )}
        <label className="relative block w-full lg:ml-auto lg:max-w-xs">
          <span className="sr-only">Search my requests</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input type="search" value={searchInput} maxLength={200} onChange={event => setSearchInput(event.target.value)}
            placeholder="Search name, SAP#, contact, notes" className={searchInputClass} />
        </label>
      </div>

      <div role="status" aria-live="polite">
        {notice && (
          <p className="flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
            <span className="flex items-start gap-2"><CheckCircle2 aria-hidden="true" className="mt-px h-4 w-4 shrink-0" />{notice}</span>
            <button type="button" aria-label="Dismiss notice" className="rounded p-0.5 text-emerald-700 hover:bg-emerald-100" onClick={() => setNotice(null)}>
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </p>
        )}
      </div>
      {detail.isError && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{MISSING_TARGET_NOTICE}</p>}

      <div className={cardClass}>
        {query.isPending ? (
          <><span role="status" className="sr-only">Loading requests…</span><SkeletonRows /></>
        ) : query.error ? (
          <p role="alert" className="m-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            Could not load your requests. <button type="button" className="font-semibold underline" onClick={() => void query.refetch()}>Retry</button>
          </p>
        ) : !visible.length ? (
          filtered ? (
            <EmptyState icon={FileSearch} title="No requests match these filters" description="Try another status, type or search."
              action={<button type="button" className={btnSecondaryClass} onClick={clearFilters}>Clear filters</button>} />
          ) : (
            <EmptyState icon={ClipboardList} title="You have not sent any addition requests yet"
              description={allowedTypes.length ? 'Missing a company or supplier? Send a request and an Admin will add it.' : 'Requests you send will appear here.'} />
          )
        ) : (
          <ul aria-label="My addition requests" className="divide-y divide-slate-100">
            {visible.map(row => {
              const isHighlighted = row.id === highlighted?.id;
              return (
                <li key={row.id} ref={isHighlighted ? element => { highlightRef.current = element; } : undefined} data-request-id={row.id}
                  aria-current={isHighlighted ? 'true' : undefined}
                  className={`flex flex-col gap-3 p-4 md:flex-row md:items-start md:justify-between ${isHighlighted ? 'bg-brand-sky/40 outline outline-2 -outline-offset-2 outline-brand-blue' : ''}`}>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <EntityBadge type={row.entity_type} /><span className="break-words text-sm font-bold text-slate-900">{row.name}</span>
                      {row.id === pinned?.id && <OpenedFromNotificationPill />}
                      {isHighlighted && (
                        <button type="button" aria-label="Dismiss highlight" className="rounded p-0.5 text-slate-500 hover:bg-slate-200 hover:text-slate-800" onClick={dismissHighlight}>
                          <X aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-slate-500">Sent {formatManila(row.created_at)}</p>
                    <RequestDetails request={row} />
                  </div>
                  <div className="flex w-full flex-col gap-2 md:w-72 md:shrink-0">
                    <div><RequestStatusBadge status={row.status} /></div>
                    <Outcome request={row} />
                    <div className="flex flex-wrap justify-end gap-2">
                      <button type="button" aria-label={`Details for ${row.name}`} className={`${btnSecondaryClass} ${pressClass}`} onClick={() => setInspecting(row)}>Details</button>
                      {canResubmit(row) && (
                        <button type="button" aria-label={`Resubmit ${row.name}`} className={`${btnSecondaryClass} ${pressClass}`} onClick={() => startResubmit(row)}>
                          <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />Resubmit
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {!query.isPending && !query.error && total > 0 && (
          <div className="border-t border-slate-100 px-3 py-2">
            <Pagination currentPage={Math.min(page, serverPages ?? 1)} totalPages={serverPages ?? 1} totalItems={total} pageSize={pageSize} onPageChange={setPage}
              onPageSizeChange={size => { setPageSize(size); setPage(1); }} pageSizeOptions={REQUEST_PAGE_SIZES} />
          </div>
        )}
      </div>

      {inspecting && (
        <ActionDialog open size="lg" icon={ClipboardList} dismissOnBackdrop title={inspecting.name}
          description={`${inspecting.entity_type === 'COMPANY' ? 'Company' : 'Supplier'} addition request sent ${formatManila(inspecting.created_at)}.`}
          onDismiss={() => setInspecting(null)} cancelLabel="Close"
          {...(canResubmit(inspecting) ? { confirmLabel: 'Resubmit', onConfirm: () => startResubmit(inspecting) } : {})}>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2"><EntityBadge type={inspecting.entity_type} /><RequestStatusBadge status={inspecting.status} /></div>
            <RequestDetails request={inspecting} />
            <Outcome request={inspecting} />
            {!inspecting.reviewed_by && <p className="text-xs text-slate-500">Waiting for an Admin to review.</p>}
          </div>
        </ActionDialog>
      )}
      {requesting && (
        <MasterDataAdditionRequestDialog allowedTypes={allowedTypes} initialEntityType={allowedTypes[0]}
          onClose={submitted => { setRequesting(false); sent(submitted, false); }} />
      )}
      {resubmitting && (
        <MasterDataAdditionRequestDialog resubmitFrom={resubmitting} allowedTypes={allowedTypes}
          onClose={submitted => { setResubmitting(null); sent(submitted, true); }} />
      )}
    </div>
  );
}
