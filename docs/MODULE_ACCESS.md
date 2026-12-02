# Module access (TSK-55 & V1 Policy Control)

> Last verified: **2026-12-01** against commit `decfe04` (`dev`).

`server/src/services/permissions.ts`, `moduleAccessRules.ts`, `permissionCatalog.ts`,
`permissionEvaluator.ts`, and `permissionManagement.ts` own the screen catalog, role defaults,
account overrides, resource dependencies, immutable role ceilings, and effective access calculation.
Module Access edits one account (or in `V1` mode, also edits `RolePolicy` permissions for a role via
`/api/v1/admin/roles/:role/permissions`). Resetting overrides (`PUT /api/v1/users/:id/permissions`
with an empty list or `POST /api/v1/users/:id/permissions/reset`) restores role defaults.

## Permission modes (`LEGACY` vs `V1`)

`PERMISSION_MODE` in `server/.env` controls policy resolution (`permissionManagement.ts`):
- **`LEGACY` (default):** Resolves `ROLE_DEFAULTS[role]` merged with per-account `UserPermission` overrides (`GRANTED`/`DENIED`), narrowed by `moduleAccessRules.ts`. Role policy editing is disabled in read-only candidate view until `V1` rollout is activated.
- **`V1`:** Uses `RolePolicy` (`RolePermission` action rows) merged with per-user `UserPermissionOverride` (`ALLOW`/`DENY`) entries via `permissionEvaluator.ts`, also narrowed by `moduleAccessRules.ts`. Requires initialized policies and verified conversion ([GH-249](./GH-249-permission-rollout.md)). Admin edits role policies via `GET`/`PUT /api/v1/admin/roles/:role/permissions`.

Both modes are narrowed unconditionally by immutable `moduleAccessRules.ts` ceilings — stored `Allow` rows cannot override them.

## Default screens by role

Generated from `ROLE_DEFAULTS`, `SCREEN_LABELS` (`services/permissions.ts`), and runtime
`moduleAccessRules.ts` ceilings. `Y` = effective default grant.

| Screen key (sidebar label) | SC | Logistics | TASS | Admin | Driver | Notes / restrictions |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `main` (Main) | Y | Y | Y | Y | | |
| `dashboard` (Dashboard) | Y | Y | Y | Y | | |
| `deliveries` (Deliveries) | Y | Y | | Y | | Admin: view-only |
| `rma` (RMA) | | Y | Y | Y | | Hard-locked to `TASS`, `LOGISTICS`, `ADMIN` only; **never grantable to SC** |
| `accounting_collection` (Accounting Collection) | Y | Y | | Y | | Stripped from TASS at runtime by `moduleAccessRules`; **never grantable to TASS** |
| `procurement_pickup` (Procurement Pick-up) | Y | Y | | Y | | Stripped from TASS at runtime by `moduleAccessRules`; **never grantable to TASS** |
| `sales_orders` (Sales Orders) | Y | Y | | Y | | Admin: view-only |
| `customers` (Customers) | Y | Y | | Y | | |
| `suppliers` (Suppliers) | Y | Y | Y | Y | | |
| `my_requests` *(derived client screen)* | | | Y | | | Derived in `client/src/utils/permissions.ts` for TASS when `companies` or `suppliers` read access is present (not editable in Module Access) |
| `driver` (Driver View) | | Y | | Y | | |
| `driver_manager` (Driver Manager) | | Y | | Y | | |
| `calendar` (Delivery Calendar) | | Y | | Y | | |
| `driver_board` (Driver Board) | | Y | | Y | | |
| `am_directory` (AM Directory) | Y | | | Y | | |
| `transactions` (Transaction Center) | Y | Y | Y | Y | | TASS scoped to RMA rows only |
| `statistical_reports` (Reports) | | Y | | Y | | Catalog label: `Statistical Reports` |
| `inventory` (SKU Master) | | | | Y | | Admin-default since TSK-118; grantable to staff |
| `data_sampler` (Data Sampler) | | | | Y* | | \*Dev/test builds only (`DATA_SAMPLER_ENABLED`); hidden from UI & `404` on API in staging/prod |
| `admin` (Admin Panel) | | | | Y | | Reserved strictly for `ADMIN` |
| `driver_dashboard` (Driver Dashboard) | | | | | Y | Mobile-only standalone view for `DRIVER` |

Notes:
- **TASS scope:** TASS reads **RMA records only** (`readableCategories` in `services/recordAccess.ts`). Both `Accounting Collection` and `Procurement Pick-up` are blocked for TASS at runtime and cannot be granted via overrides (frozen `ROLE_DEFAULTS.TASS` entries remain only for V1 migration compatibility).
- **Logistics & RMA:** Logistics can dispatch `Logistics Transport` RMAs, execute transport after the Logistics transport switch, and correct completed RMA transport details, but cannot create or edit RMA business payloads or confirm receipt/completion.
- **Retired / unrouted screens:** There is no Status History screen (`TSK-103`). `WarehousesView.tsx` and `WarehouseWorkspace.tsx` remain unrouted in `client/src/features/inventory/`.

## Operational module rules (`moduleAccessRules.ts`)

Source: `server/src/services/moduleAccessRules.ts` (mirrored for UI gating in `client/src/utils/moduleAccessRules.ts`).

| Module | Sales Coordinator | Logistics | TASS | Admin | Driver |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Deliveries** | Create (sole creator), edit, submit, **Transport sign-off** (`RECEIVE`) | Assign driver, run, Pending/Reschedule | No access | View only | Assigned runs: Start transport, Complete transport |
| **RMA** | No access (blocked) | View, assign driver (`Logistics Transport` only), Start/Complete transport + upload photo (after Logistics transport switch), **correct completed transport** (`ASSIGN`) | Create, edit, `DailyHandoffControl` dispatch, physical receipt (editable date, optional recipient omitted in UI), final completion | View only | Assigned `Logistics Transport` RMAs: Start transport, Complete transport |
| **Accounting Collection** | Create, edit, submit, **Transport sign-off** (`RECEIVE`) | Create, edit, assign driver, run, Pending/Reschedule, **Verify collection** (`VERIFY_COLLECTION`) | **No access** (blocked) | Create, edit, manage under granted actions (**cannot** verify collections or sign off transport) | Assigned collections: Start transport, Complete transport |
| **Procurement Pick-up** | Create (sole creator), edit, submit, **Transport sign-off** (`RECEIVE`) | Assign driver, run, Pending/Reschedule | **No access** (blocked) | View only | Assigned runs: Start transport, Complete transport |
| **Sales Orders** | Create (sole creator), edit, submit, **Transport sign-off** (`RECEIVE`) | Assign driver, run, Pending/Reschedule | No access | View only | Assigned runs: Start transport, Complete transport |

- **Admin "view only"** blocks writes on `Deliveries`, `RMA`, `Procurement Pick-up`, and `Sales Orders` (create, edit, submit, assign, Time In, status transitions, attachments, comments, transport corrections, and record emails). Admin retains operational creation/editing only on `Accounting Collection`, and cannot perform SC transport sign-off (`PATCH /api/v1/records/:id/complete`), Logistics collection verification (`PATCH /api/v1/records/:id/verify-collection`), or TASS RMA receipt/completion.
- **Sales Coordinator creation boundary:** Only `SALES_COORDINATOR` can create `Deliveries`, `Procurement Pick-up`, and `Sales Orders`, and only `SALES_COORDINATOR` can perform non-RMA transport verification sign-off (`Transport Complete` → `Delivered`).
- **TASS Collection removal & Logistics verification:** Accounting Collection verification (`PATCH /api/v1/records/:id/verify-collection`) belongs exclusively to `LOGISTICS` (`VERIFY_COLLECTION` in V1) after Sales Coordinator sign-off completes.
- **Driver execution boundaries:** `PATCH /api/v1/records/:id/status` from a `DRIVER` accepts only `Delivered` (which moves ordinary runs to **`Transport Complete`** awaiting Sales verification, and RMAs are handled via `PATCH /api/v1/records/:id/rma-transport`). Proof requires a verified JPG/PNG photo plus `Received by` (1–120 chars; stored in `rmaTransportReceivedBy` on RMA, distinct from TASS's optional receipt recipient). Drivers can act on today's and overdue runs (`driver_actions: { start, complete, start_blocked_reason }`); future unstarted runs remain read-only.

## Privileged modules and shared resources

- **Admin Panel (`admin`)** is reserved exclusively for `ADMIN` and cannot be revoked from `ADMIN` or granted to non-admins.
- **Data Sampler (`data_sampler`)** is restricted to `ADMIN` AND further gated by `DATA_SAMPLER_ENABLED` (stripped from staging/production frontend builds and returns `404` on the API outside local dev/test).
- **TASS Master Data Requests (`master-data-requests`)** require `TASS` with RMA write access to submit (`/api/v1/master-data-requests`) and `ADMIN` with `SCREEN:admin WRITE` + target catalog authority to approve/reject.
- **Company, driver, and supplier lookups** remain available for permitted operational creation/dispatch screens without granting directory management screens.

## Session and persistence behavior

`POST /api/v1/auth/login` and `GET /api/v1/auth/me` return the same session DTO (`permissions`, `effectiveScreens`, `resources`, `activeMode`, `contractVersion`, `snapshot` / `capabilities`, `decisions`, `permissionVersion`) with `Cache-Control: no-store`. The client never synthesizes role defaults when the snapshot is absent.

Every protected request reloads current user state and effective permissions from PostgreSQL. The client refreshes `/api/v1/auth/me` every 30 seconds, on window focus/reconnect, and after `401`/`403` errors; changing `permissionVersion` clears and rebuilds the query cache and closes open search/detail panels.

Denied sidebar items are hidden, unauthorized direct routes fall back to an allowed route, and accounts with zero granted screens land on `/no-access`.

Permission updates (`PUT /api/v1/users/:id/permissions` or `PUT /api/v1/admin/roles/:role/permissions`) validate `expectedVersion`, lock the target row inside a transaction, persist overrides/policies and audit entries atomically, and return `409 Conflict` on stale versions.

## Verification

```powershell
npm run lint --workspace=client
npm run lint --workspace=mg-portal-server
npm run build --workspace=client
npm run test:client
npm run test:server
```

Relevant test suites include `client/tests/permissionsV1.test.ts`, `client/tests/sessionNavigation.test.ts`, `server/tests/permissions.test.ts`, `server/tests/permissionsV1.test.ts`, `server/tests/permissionEvaluator.test.ts`, `server/tests/permissionManagement.test.ts`, and `server/tests/moduleAccessRules.test.ts`. For real PostgreSQL transaction/lock testing, execute `server/tests/*.postgres.test.ts` serially against a disposable `127.0.0.1` database.
