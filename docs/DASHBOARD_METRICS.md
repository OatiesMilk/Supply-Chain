# Dashboard metrics & filter parity

> Last verified: **2026-12-01** against commit `decfe04` (`dev`).

Every number on a role dashboard is counted by one shared definition, and that same definition drives the filtered record list when a user clicks a KPI tile or panel link. If a tile and its target list ever disagree, treat it as a regression.

## Where the definitions live

| What | Where |
| :--- | :--- |
| Filter per metric (server) | `server/src/services/dashboardFilters.ts` (`dashboardRecordFilter(id)`) |
| Tile counts | `GET /api/v1/dashboard/stats` (each role queries via `dashboardRecordFilter`) |
| Panels, previews, extra counts | `GET /api/v1/dashboard/overview` (`server/src/services/dashboardOverview.ts`) |
| Sidebar badges | `GET /api/v1/records/active-counts` (`server/src/services/activeRecordCounts.ts`) |
| Parity filter on the client | `client/src/utils/dashboardFilters.ts` (for list views & UI state, never computing tile numbers in memory) |

Every count is intersected with the viewer's record scope (`recordAccess.ts`), excludes deleted records, excludes drafts (`isDraft: 'No'`), and **excludes `TXO` Non-RMA Internal Transfers (`isInternalTransfer: true`) from all TASS RMA KPI tiles, work queues, and the sidebar RMA badge**.

## Open RMA & TASS work queues

**Open RMA** is every non-draft, non-completed RMA excluding Non-RMA Internal Transfers: `Scheduled`, `Pending`, `In Transit`, `On-Hold`, and `Rescheduled` (`OPEN_RMA_STATUSES`). The same definition powers:
- the TASS **Open RMA** KPI tile (`tass-open-rma`, stays neutral at `0`, turns amber/critical when open/aging) and the list it opens,
- the **Open RMA needing attention** panel badge and **"View all"** footer link (`RmaReference` leads every table row with `Record No.` below it),
- the sidebar **RMA** badge (`activeRecordCounts.ts`, excluding `isInternalTransfer: true`).

TASS additionally tracks two operational work-queue tiles and a live arrival queue:
- **`Awaiting TASS receipt` (`tass-rma-awaiting-receipt`):** RMAs whose Logistics transport is complete (or whose movement method does not use an internal driver, i.e., `INTERNAL_NO_DRIVER` / `SUPPLIER_COLLECTION`) and whose TASS physical receipt (`rmaReceivedAt`) is not yet confirmed. Also powers the **Ready for receipt** preview panel on the TASS dashboard.
- **`Awaiting completion` (`tass-rma-awaiting-completion`):** RMAs whose physical receipt is confirmed (`rmaReceivedAt != null`) but final status is not yet `Delivered`.
- **`RMA in transit` (`tass-rma-in-transit`):** Logistics-transport RMAs whose driver transport has started (`IN_TRANSIT`) and has not yet completed; powers both the **In transit** KPI tile and the **RMA in transit** preview panel.

## Age of an open RMA

Age counts Asia/Manila calendar days since the record last left Draft (`submitted_at`):

| Event | `submitted_at` |
| :--- | :--- |
| Created as a draft | `null` |
| Created as submitted | creation timestamp |
| Submitted from Draft | submit timestamp |
| Returned to Draft | cleared (`null`) |
| Submitted again | resubmit timestamp (age restarts) |

Color is never the sole indicator: `0–3` days renders plain, `4–7` days renders amber with an icon and `Getting old`, and `> 7` days renders red with an icon and `Over 7 days`. `tass-rma-aging` counts non-transfer open RMAs older than 7 Manila days (falling back to creation timestamp if `submitted_at` is null).

## Tiles and panels by role

| Role | Tile / panel element | Filter / query ID |
| :--- | :--- | :--- |
| **TASS** | `Awaiting TASS receipt` KPI tile & `Ready for receipt` panel | `tass-rma-awaiting-receipt` |
| **TASS** | `Awaiting completion` KPI tile | `tass-rma-awaiting-completion` |
| **TASS** | `Open RMA` KPI tile & `Open RMA needing attention` panel | `tass-open-rma` |
| **TASS** | `On hold` KPI tile | `tass-rma-on-hold` |
| **TASS** | `In transit` KPI tile & `RMA in transit` panel | `tass-rma-in-transit` |
| **TASS** | `Aging over 7 days` KPI tile | `tass-rma-aging` |
| **Sales Coordinator** | `Scheduled today` KPI tile | `sc-scheduled-today` |
| **Sales Coordinator** | `Pending driver assignment` KPI tile | `sc-pending-assignment` |
| **Sales Coordinator** | `On hold` KPI tile | `sc-on-hold` |
| **Sales Coordinator** | `Rescheduled` KPI tile | `sc-rescheduled` |
| **Sales Coordinator** | `Completed today` KPI tile (Deliveries only) | `sc-completed-today` |
| **Sales Coordinator** | `Needs attention` compact action strip | `sc-attention-no-driver`, `sc-attention-on-hold-rescheduled`, `sc-attention-pending-confirmation`, `sc-attention-all` |
| **Sales Coordinator** | `In transit` panel | `sc-in-transit` (Deliveries, Accounting Collection, Procurement Pick-up, Sales Orders) |
| **Sales Coordinator** | `Awaiting verification` panel (`Transport Complete` runs) | `sc-awaiting-verification` + per-type `sc-awaiting-verification-delivery`, `sc-awaiting-verification-collection`, `sc-awaiting-verification-pickup`, `sc-awaiting-verification-sales-order` |
| **Logistics** | `Assigned to drivers today` KPI tile | `log-assigned-today` |
| **Logistics** | `No driver assigned` KPI tile & `Transport requests` panel | `log-transport-requests` (covers all 4 non-RMA categories incl. `Accounting Collection` + `LOGISTICS_TRANSPORT` RMAs, with `transport_requests_by_type` links; `log-unassigned` matches the same filter) |
| **Logistics** | `Completed today` KPI tile | `log-completed-today` |
| **Logistics** | `On hold or rescheduled` KPI tile | `log-on-hold-rescheduled` |
| **Logistics** | `Drivers out for delivery` panel | `driversOutFilter` / `driversInTransitFilter` / `driversWaitingFilter` (all 4 non-RMA categories + `LOGISTICS_TRANSPORT` RMAs) |
| **Admin** | `Active users`, `Records this week`, `Unverified collections`, `Audit events today` KPI tiles | `admin-active-users`, `admin-records-this-week`, `admin-unverified-collections`, `admin-audit-today` |

*(Note: `log-rma-requests` remains supported in `dashboardFilters.ts` / `dashboardOverview.ts`, while `LogisticsDashboard.tsx` unifies open driver dispatch into the **Transport requests** panel with per-category drill-down links.)*

## Completed today timestamp rules

- **Non-RMA records (`sc-completed-today`, `log-completed-today`):** Uses **`completionSignedOffAt`** (when the Sales Coordinator completed verification sign-off) within today's `Asia/Manila` day boundaries, falling back to `timeOut` only for historical records where `completionSignedOffAt` is null. Runs sitting in **`Transport Complete`** (Driver/Logistics finished transport, awaiting Sales verification) do **not** count toward `Completed today`.
- **RMA records (`log-completed-today`):** Uses TASS final completion timestamp **`rmaCompletedAt`** in `Asia/Manila` (with `timeOut` fallback for older records). Finishing Logistics RMA transport does not set the completion timestamp.
- **Logistics `Completed today` dialog:** Opens a paginated summary across all visible operational categories; **Sales Coordinator `Completed today`** filters Deliveries only.

## Design rules

Dashboards are composed strictly from `client/src/features/dashboard/ui/`: `DashboardPage`, `KpiRow`, `KpiTile`, `KpiStrip`, `DashboardPanel`, `RecordTable`, `AgeIndicator`, `StatusPill`, `ActionPill`, `ActionPillGroup`, `EmptyState`, `PanelError`, `TileSkeleton`, and Manila date/number formatting helpers (`formatCompact`, `formatDate`, `formatDateTime`, `formatFull`).

- Tiles show `TileSkeleton` until server stats resolve (never counting in-memory record arrays).
- A tile is a single keyboard-accessible button; if the viewer cannot open the target screen, it renders without an interactive action.
- If `/dashboard/overview` fails, KPI tiles remain interactive and each panel renders `PanelError` with a working **Try again** button.
- Nothing animates under reduced motion, UI copy avoids em dashes, and dashboard refreshes invalidate stats, overview, and sidebar `active-counts` together.
