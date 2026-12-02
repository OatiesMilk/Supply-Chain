# System API Contract

> Last verified: **2026-12-01** against commit `decfe04` (`dev`). Derived from all **19** route modules (**113** Express routes) under `server/src/routes/` and mounted in `server/src/index.ts`. For supplemental test-matrix fixtures, see [`testing-reference/README.md`](testing-reference/README.md).

This document describes the REST API of the Microgenesis Supply Chain Portal. All endpoints are mounted strictly under **`/api/v1`** (unversioned `/api/*` requests return JSON `404`). Unless marked **Public**, every endpoint requires a valid `httpOnly` session cookie (`mg_session`), and the user account and effective permissions are reloaded from PostgreSQL on every request.

**Guard legend.** `Auth` = `requireAuth`. `Res:x` = `requireResource('x')` (the account's effective screens must grant the shared resource; see [Module access](./MODULE_ACCESS.md)). `Screen:x` = `requireScreen('x')`. `Action:cat:act` = `requireAction(...)` in `V1` / `moduleAccessRules`. `Rec` = `requireRecordAccess` (record category/ownership scope). Roles: `SC` = `SALES_COORDINATOR`, `LOG` = `LOGISTICS`, `ADM` = `ADMIN`, `DRV` = `DRIVER`, `TASS` = `TASS`.

**Common errors.** `400` validation, `401` no/invalid session or deactivated account, `403` role/screen/ownership/CSRF/origin denied, `404` not found or outside the caller's scope (or Data Sampler outside local dev/test), `409` conflict (duplicate entry, stale `expected_version`/`expected_edit_version`, protected photo delete, `ATTACHMENT_QUOTA_EXCEEDED`), `413` oversized upload, `415` unsupported preview format, `429` rate limited, `501` Microsoft SSO not configured, `503` unhealthy (`/api/v1/health`).

---

## 1. Health and authentication

| Method | Path | Guards / roles | Purpose |
| :--- | :--- | :--- | :--- |
| GET | `/api/v1/health` | Public | Uncached readiness: DB ping (`SELECT 1`) and production `DATABASE_URL`/`JWT_SECRET` check. `200 { "ok": true }` or `503 { "ok": false }`, `Cache-Control: no-store`. No infrastructure/mailer/error details |
| POST | `/api/v1/auth/login` | Public | Email/password login; sets `mg_session` cookie & `X-CSRF-Token` response header; returns session DTO |
| POST | `/api/v1/auth/logout` | Public | Clears `mg_session` cookie |
| GET | `/api/v1/auth/me` | Auth | Current session DTO (`Cache-Control: no-store`, refreshes `X-CSRF-Token` header) |
| POST | `/api/v1/auth/microsoft` | Public | Starts corporate Microsoft Entra ID SSO (`prompt: 'select_account'`, DB-backed `OAuthLoginState`; `501` if unconfigured) |
| GET | `/api/v1/auth/microsoft/callback` | Public | SSO callback: atomic `mg_sso_state` digest check (5-min expiry), corporate tenant GUID verification; only Admin-preapproved active `microsoftOid` accounts sign in |
| GET | `/api/v1/auth/microsoft/status` | Public | `{ configured: boolean }` |
| GET | `/api/v1/auth/me/signature` | Auth | Caller's signature metadata (`has_signature`, `mime_type`, `size`, `width`, `height`, `updated_at`, `image_url`; `Cache-Control: no-store`) |
| GET | `/api/v1/auth/me/signature/image` | Auth | Stream caller's signature image bytes (`404` if absent) |
| PUT | `/api/v1/auth/me/signature` | Auth; `SC, LOG, TASS, ADM, DRV` | Upload/replace own signature (multipart `file`; PNG/JPG <= 2 MiB, 16–4096 px, re-encoded via `sharp` stripping metadata; rate limit `upload`) |
| DELETE | `/api/v1/auth/me/signature` | Auth; `SC, LOG, TASS, ADM, DRV` | Delete own signature (`204`, audited, durable `PodStorageDeletion` cleanup) |

Readiness verifies database connectivity on every request; detailed Admin diagnostics live at `/api/v1/admin/deployment-status` and `/api/v1/admin/integration-status`.

`POST /api/v1/auth/login` request: `{ "email": "...", "password": "..." }`.
Login and `/api/v1/auth/me` response (session DTO):

```json
{
  "id": "cuid", "name": "Maria Reyes", "email": "sales@microgenesis.com", "role": "SALES_COORDINATOR",
  "permissions": [{ "screen": "dashboard", "granted": false }],
  "effectiveScreens": ["main", "deliveries", "..."],
  "resources": ["records", "companies", "..."],
  "activeMode": "LEGACY",
  "contractVersion": 1,
  "snapshot": { "capabilities": [], "decisions": {} },
  "permissionVersion": "sha256-hex"
}
```

## 2. Records (`/api/v1/records`)

All record routes use `Auth` + `Res:records` (plus `Rec` on record-scoped routes). Display categories: `Deliveries | RMA | Accounting Collection | Procurement Pick-up | Sales Orders`. Statuses: `Draft | Scheduled | In Transit | Transport Complete | Pending | On-Hold | Rescheduled | Delivered`. Records include `record_no`, `submitted_at`, `edit_version`, `allowed_statuses`, `driver_id`, `time_in`, `time_out`, `received_by`, `overdue`, `days_late`, `completed_late`, `completion_signed_off_by/at`, `completion_remarks`, `completion_reviewed_photo_id`, `driver_actions`, attachment metadata, and RMA workflow/signature fields (`rma_reference`, `legacy_sap_reference`, `rma_type`, `is_internal_transfer`, `case_number`, `service_slip_no`, `client_remarks`, `internal_logistics_remarks`, `rma_contacts`, `rma_movement`, `rma_transport_*`, `rma_received_*`, `rma_recipient`, `rma_completed_at`, `rma_version`, `created_by_has_signature`, `created_by_signature_updated_at`).

| Method | Path | Roles / extra guards | Purpose |
| :--- | :--- | :--- | :--- |
| GET | `/api/v1/records` | any with access | List records in scope (`createdAt desc, id desc`). Supports unpaginated array or `{ rows, nextCursor, hasMore, total, page, limit }` when `paged=true`. Filters: `company_id`, `category`, `status`, `dateFrom`, `dateTo`, `region`, `subregion`, `created_by`, `dateSort` (`default\|nearest\|oldest\|furthest`), `view`, `queue` (`active\|completed`), `search` (matches `record_no`, `rma_reference`, `legacy_sap_reference`, `case_number`, `service_slip_no`, line item SNs/`salesOrderNo`, and multi-SAP `CompanySapNumber`), `driver`, `driver_exact`, `area`, `account_manager`, `account_manager_exact`, `supplier_name`, `assignment` (`unassigned\|assigned`), `priority`, `rma_scope` (`all\|rma\|internal_transfer`), `rma_type`, `rma_movement`, `dashboard_filter`, `limit` (1–100), `cursor`, `page` |
| GET | `/api/v1/records/active-counts` | any with access | Sidebar counts `{ deliveries, rma, sales_orders, accounting_collection, procurement_pickup }` (`rma` excludes `isInternalTransfer: true`) |
| GET | `/api/v1/records/filter-options` | any with access | Distinct filter dropdown values (`accountManagers`, `drivers`, `areas`, `creators`) for `?category=` |
| GET | `/api/v1/records/driver-overview` | any with access | Driver active/completed counts, `unassigned`, `dispatch_total`, `areas`, `dashboard` counters |
| GET | `/api/v1/records/supplier-pickup-counts` | Res:records + Res:suppliers | Pickup counts for `?ids=...` (1–100 supplier IDs) |
| GET | `/api/v1/records/calendar-counts` | any with access | Per-day counts for `?dateFrom=&dateTo=` (<= 63 days) |
| GET | `/api/v1/records/calendar-summary` | any with access | Up to 500 summary records for Delivery Calendar date popups |
| GET | `/api/v1/records/am-summary` | any with access | Account Manager summary `{ name, total, delivered, pending, onHold, rescheduled, scheduled, companies, company_count }[]` |
| GET | `/api/v1/records/status-history-counts` | any with access | Current and lifetime-ever-held status counts (incl. `Transport Complete`). Accepts `deliveryDateFrom`/`To`, `createdAtFrom`/`To`, legacy `dateFrom`/`To`, plus `rma_scope`, `rma_type`, `rma_movement`, `account_manager`, `created_by`, `region`, `subregion` |
| GET | `/api/v1/records/rma-logistics-recipients` | `TASS` + `requireDispatchActor` | Active Logistics users with deliverable email and RMA read access |
| GET | `/api/v1/records/rma-logistics-dispatches` | `TASS`, `LOG`, `ADM` | Recent daily printing handoffs (`?date=YYYY-MM-DD&limit=1..50`; `LOG` scoped to own received dispatches) |
| POST | `/api/v1/records/rma-logistics-dispatch` | `TASS` + `requireDispatchActor` | Multipart `client_slips` PDF + `route_slip` XLSX (<= 5 MB/file, 8 MB total; rate limit `mail`). Idempotent handoff (`201` new / `200` deduplicated); sends in-app + email dispatch |
| GET | `/api/v1/records/:id` | any with access | Single record detail |
| GET | `/api/v1/records/:id/rma-capabilities` | any with access | Computed RMA actions `{ assign, transport, receive, complete, pod, status, correctTransport }` |
| GET | `/api/v1/records/:id/issuer-signature` | any with access | Streams RMA creator's `UserSignature` image (`204` if absent, `404` for non-RMA) |
| GET | `/api/v1/records/:id/audit` | any with access | Audit entries |
| GET | `/api/v1/records/:id/remarks` | any with access | Append-only remark history |
| GET | `/api/v1/records/:id/comments` | any with access | Comments |
| POST | `/api/v1/records/:id/comments` | `SC, LOG, ADM, DRV, TASS` | Add comment `{ "body": "..." }` (blocked for `ADM` on the 4 view-only categories) |
| GET | `/api/v1/records/:id/attachments` | any with access | POD attachment metadata (`preview_url` included for previewable types) |
| POST | `/api/v1/records/:id/attachments` | `requireRecordPodAccess`; `SC, LOG, ADM, DRV, TASS` | Upload one file (multipart `file`, 10 MiB max, quota 10 files / 50 MiB, rate limit `upload`). `TASS`: RMA only. `DRV`: assigned runs. `LOG` on RMA: after Logistics transport switch while RMA transport is `IN_TRANSIT` |
| GET | `/api/v1/records/:id/attachments/:attachmentId/preview` | any with access | Inline JPG/PNG/PDF/XLSX stream or sanitized Mammoth HTML for DOCX (`415` unsupported, `413` oversized) |
| GET | `/api/v1/records/:id/attachments/:attachmentId/download` | any with access | Download through API (`Content-Disposition: attachment`) |
| DELETE | `/api/v1/records/:id/attachments/:attachmentId` | `SC, LOG, ADM, TASS` | Remove attachment (audited, durable cleanup). Returns `409` if removing `completionReviewedPhotoId` or last proof photo on `Transport Complete` / `Delivered` / transport-completed RMA |
| POST | `/api/v1/records` | `SC, LOG, ADM, TASS` | Create record (`moduleAccessRules`: only `SC` creates Deliveries/PUP/SO; `TASS` RMA only; `ADM`/`LOG` Collections; RMA requires `rma_type` of 6 categories and auto-generates `rma_reference` rejecting manual input) |
| PUT | `/api/v1/records/:id` | `SC, LOG, ADM, DRV, TASS` | Edit fields with required remarks and optimistic locks (`expected_edit_version` non-RMA, `expected_version` RMA). SC metadata locks after dispatch; TASS edits subject to RMA lifecycle & completed-RMA Correction mode; LOG uses dedicated RMA dispatch/correction routes; ADM view-only on Deliveries/RMA/PUP/SO |
| POST | `/api/v1/records/:id/time-in` | `DRV, LOG, ADM` | Start ordinary/collection run (`{ "remarks": "..." }`). `remarks` optional for `DRV` (blank defaults to `Transport started`); `ADM` allowed on `Accounting Collection` only |
| PATCH | `/api/v1/records/:id/rma-assignment` | `LOG` (`Action: CATEGORY:RMA:ASSIGN`) | `{ driver_id, vehicle?, driver_assistants?, expected_version, remarks }` on `LOGISTICS_TRANSPORT` RMAs |
| PATCH | `/api/v1/records/:id/rma-transport` | `DRV, LOG` (`Action: CATEGORY:RMA:STATUS`) | Start (`IN_TRANSIT`) or complete (`COMPLETED`) Logistics-transport RMA (`{ transport_status, expected_version, remarks, received_by? }`; `received_by` 1–120 chars & JPG/PNG photo required for `COMPLETED`; `409` stale version) |
| PATCH | `/api/v1/records/:id/rma-transport-correction` | `LOG` (`Action: CATEGORY:RMA:ASSIGN`) | Correct completed RMA transport metadata (`{ transport_received_by?, transport_started_at?, transport_completed_at?, expected_version, remarks }`) |
| POST | `/api/v1/records/:id/rma-receipt` | `TASS` (`Action: CATEGORY:RMA:RECEIVE`) | `Step 1 of 2 · Physical receipt` (`{ recipient?, received_at?, expected_version, remarks }`; `recipient` optional <= 120 chars; `received_at` Manila date/ISO, not future, not earlier than transport completion) |
| PATCH | `/api/v1/records/:id/status` | `SC, LOG, ADM, DRV, TASS` | State transitions. For non-RMA runs, `status: "Delivered"` by `DRV`/`LOG` enters **`Transport Complete`** (stamps `timeOut`, notifies SCs). For RMA completion by `TASS`, accepts optional `completed_at` & `expected_version`. **`priority`** edits accepted for **`LOG, ADM, TASS`** (with `expected_version` on RMA) |
| PATCH | `/api/v1/records/:id/complete` | `SC` | **Sales Coordinator** transport verification sign-off (`{ remarks, reviewed_photo_id, expected_edit_version }`), transitions `TRANSPORT_COMPLETE` → `Delivered` (`ACCOMPLISHED`), triggers AM/Billing email + Logistics alert on Collections |
| PATCH | `/api/v1/records/:id/verify-collection` | **`LOG` only** | One-time Accounting Collection verification after Sales sign-off (`ACCOMPLISHED` non-draft collection; `409` on repeat) |
| DELETE | `/api/v1/records/:id` | `requireAuth` | Disabled (`403 { "error": "Record deletion is disabled for all roles." }`) |

Create example:

```json
{
  "company_id": "cuid", "category": "Deliveries", "reference": "SO-12345",
  "is_draft": "No", "priority": "2 - Moderate", "area": "NCR",
  "account_manager": "Jane Doe", "delivery_date": "2026-12-02",
  "item_type": "Hardware", "item_description": "2x Servers", "remarks": "Call on arrival"
}
```

`record_no` (`DEL-26-00042`), `submitted_at`, and `rma_reference` (`<PREFIX><MMDDYY>-<NN>`) are server-assigned; client writes to `record_no` or manual `rma_reference` are rejected (`400`).

## 3. Directories & Master Data Addition Requests

| Method | Path | Guards / roles | Purpose |
| :--- | :--- | :--- | :--- |
| GET | `/api/v1/companies` | Auth, `Res:companies` | List companies with `is_active`, `version`, multi-SAP `sap_numbers[]`, multi-AM `account_managers[]`, legacy `default_account_manager`; `?active=true` narrows |
| POST | `/api/v1/companies` | `Res:companies` + admin Write; `ADM` | Create `{ name, sap_numbers?, sap_number?, account_manager_ids?, default_account_manager_id?, address?, contact_person?, contact_phone? }`. See [ADMIN_MASTER_DATA](./ADMIN_MASTER_DATA.md) |
| PATCH | `/api/v1/companies/:id` | `Res:companies` + admin Write; `ADM` | Edit/deactivate with `expected_version` |
| GET | `/api/v1/account-managers` | Auth, `Res:companies` | Account Managers (`ADM`: full rows; others: `{ id, name, is_active }`) |
| POST | `/api/v1/account-managers` | `Res:companies` + admin Write; `ADM` | Create `{ name, email?, user_id? }` |
| PATCH | `/api/v1/account-managers/:id` | `Res:companies` + admin Write; `ADM` | Edit/link/deactivate with `expected_version` |
| GET | `/api/v1/customers` | Auth, `Res:customers` | List customers |
| POST | `/api/v1/customers` | `Res:customers`; `SC, LOG, ADM, DRV` | Create customer |
| PUT | `/api/v1/customers/:id` | `Res:customers`; `SC, LOG, ADM` | Edit with validation and required reason |
| GET | `/api/v1/customers/:id/audit` | `Res:customers`; `SC, LOG, ADM` | Customer audit trail |
| GET | `/api/v1/suppliers` | Auth, `Res:suppliers` | List suppliers with `version` and `categories[]` |
| POST | `/api/v1/suppliers` | `Res:suppliers`, `Screen:suppliers`; `SC, LOG, ADM, DRV` | Create with normalized-name uniqueness (`409` duplicate), `category_ids` (1–100 active IDs; or legacy `category` string), optional contact fields; atomic `CREATE` audit |
| GET | `/api/v1/suppliers/categories` | Auth, `Res:suppliers` | Category catalog DTOs `{ id, name, is_active, version }` |
| POST | `/api/v1/suppliers/categories` | `Res:suppliers`, `Screen:suppliers`; `ADM` | Create `{ name }` |
| PATCH | `/api/v1/suppliers/categories/:id` | `Res:suppliers`, `Screen:suppliers`; `ADM` | Rename/deactivate/reactivate `{ expected_version, name?, is_active? }` |
| PUT | `/api/v1/suppliers/:id/categories` | `Res:suppliers`, `Screen:suppliers`; `ADM` | Replace supplier categories `{ category_ids, expected_version }` |
| GET | `/api/v1/master-data-requests` | Auth; `TASS, ADM` + `canReadMasterDataRequests` | List Company/Supplier addition requests (`?status=PENDING\|APPROVED\|REJECTED\|ALL`, `entity_type`, `search`, `page`, `limit` 1–100), status counts, and `capabilities`. `TASS`: own only; `ADM`: all |
| GET | `/api/v1/master-data-requests/:id` | Auth; `TASS, ADM` | Addition request detail (`404` if missing or out of scope) |
| POST | `/api/v1/master-data-requests` | Auth; `TASS` + `canSubmitMasterDataRequest` | Submit `COMPANY` or `SUPPLIER` request (`201`; `409` against existing directory/SAP or pending duplicate) |
| POST | `/api/v1/master-data-requests/:id/approve` | Auth; `ADM`, `Res:admin WRITE`, `Screen:admin WRITE` | Approve with optional field overrides, `expected_version`, `review_notes`; atomically creates Company/Supplier + audit + requester notification |
| POST | `/api/v1/master-data-requests/:id/reject` | Auth; `ADM`, `Res:admin WRITE`, `Screen:admin WRITE` | Reject with `expected_version` and `rejection_reason` (3–1000 chars); notifies requester |
| GET | `/api/v1/drivers` | Auth, `Res:drivers` | Driver/assistant directory (`?all=1` includes inactive) |
| POST | `/api/v1/drivers` | `Res:drivers`, `Screen:driver_manager`; `LOG, ADM` | Create (`DRIVER` requires `ADM`; `LOG` adds `ASSISTANT`) |
| PUT | `/api/v1/drivers/:id` | same; `LOG, ADM` | Update (Driver renames & type changes `ADM` only) |
| DELETE | `/api/v1/drivers/:id` | same; `LOG, ADM` | Deactivate (`204`) |

See [Supplier Categories contract](./SUPPLIER_CATEGORIES.md) for category validation and migration rules.

## 4. SKUs and transactions

| Method | Path | Guards / roles | Purpose |
| :--- | :--- | :--- | :--- |
| GET | `/api/v1/skus`, `/api/v1/skus/:id` | Auth, `Res:skus` | Products with inventory balance |
| GET | `/api/v1/skus/:id/audit` | `Res:skus`; `ADM` | SKU audit log |
| POST | `/api/v1/skus` | `Res:skus`; `ADM` | Create `{ sku_code, name, category, unit_cost, unit_price, reorder_point, description?, warehouse_location? }` |
| PUT | `/api/v1/skus/:id` | `Res:skus`; `ADM` | Update product |
| POST | `/api/v1/skus/:id/adjust` | `Res:skus`, `Screen:inventory`; `ADM, LOG` | `{ type, qty_change, reference }`; transactional; prevents negative stock |
| GET | `/api/v1/transactions` | Auth + transaction access | Merged delivery & inventory transactions (`page`, `limit` <= 100, `source` = `all\|delivery\|inventory`, `category`, `from`, `to`, `status`). Category scope: `SC` (Deliveries/PUP/SO/Collections), `LOG` (Deliveries/RMA/PUP/Collections), **`TASS` (`RMA` only)**, **`DRV` (own assigned runs, no inventory)**, `ADM` (all); inventory rows for `ADM`/`SC`/`LOG` with SKU access |
| GET | `/api/v1/transactions/:source/:id` | Auth + transaction access | Transaction detail |

## 5. Users, signatures, and module access (`ADMIN` only)

All `/api/v1/users` routes use `Auth` + `Res:users` + `ADM`.

| Method | Path | Purpose |
| :--- | :--- | :--- |
| GET | `/api/v1/users` | List accounts (includes `metadata_version`, `driver_profile`, `has_signature`, `signature_updated_at`, `signature_mime_type`) |
| POST | `/api/v1/users` | Create `{ name, email, password, role, driver_profile_id?, microsoft_oid? }` (`409` on duplicate email/OID) |
| PUT | `/api/v1/users/:id/driver-profile` | Link/unlink Driver profile `{ driver_profile_id: string \| null }` |
| PUT | `/api/v1/users/:id/microsoft-identity` | Pre-link or unlink Entra object GUID `{ microsoft_oid: uuid \| null }` (audited, rejects duplicates) |
| PATCH | `/api/v1/users/:id` | Update metadata/role (accepts `contractVersion`/`expectedVersion`; admins cannot demote themselves) |
| PATCH | `/api/v1/users/:id/deactivate`, `/activate` | Toggle account active state (cannot deactivate self) |
| DELETE | `/api/v1/users/:id` | Delete unlinked account (`409` if linked to business/audit records or `MasterDataAdditionRequest`; cannot delete self) |
| GET | `/api/v1/users/:id/permissions` | Permission editor snapshot (`catalog`, `roleDefaults`, `editableScreens`, effective/override states) |
| PUT | `/api/v1/users/:id/permissions` | Update overrides `{ permissions: [{ screen, granted }], expectedVersion }` (`400` invalid, `409` stale) |
| POST | `/api/v1/users/:id/permissions/reset` | Reset `V1` per-user permission overrides back to role policy defaults (`expectedVersion`) |
| GET | `/api/v1/users/:id/signature` | Inspect user signature metadata (`Cache-Control: no-store`) |
| GET | `/api/v1/users/:id/signature/image` | Stream user signature image bytes |
| PUT | `/api/v1/users/:id/signature` | Upload/replace user signature (multipart `file`; `upload` rate limit, PNG/JPG <= 2 MiB) |
| DELETE | `/api/v1/users/:id/signature` | Remove user signature (`204`, audited, durable cleanup outbox) |

## 6. Dashboard, reports, notifications, admin

| Method | Path | Guards / roles | Purpose |
| :--- | :--- | :--- | :--- |
| GET | `/api/v1/dashboard/stats` | Auth, `Res:dashboard` | Role-specific KPI tile counts (`SC`, `LOG`, `TASS`, `ADM`, `DRV`) |
| GET | `/api/v1/dashboard/overview` | Auth, `Res:dashboard` | Role-specific panels, previews, `drivers_out`, `transport_requests_by_type`, `unverified_collections_amount` (`Cache-Control: no-store`) |
| GET | `/api/v1/reports/summary` | Auth, `Screen:statistical_reports` | Record-scoped summary (`deliveryDateFrom`/`To`, `dateFrom`/`To` alias, `category`, `area`, `driver`, `status`, `include_internal_transfers=true`). `completed_in_range` matches Manila completion timestamp independently of delivery-date cohort |
| GET | `/api/v1/notifications` | Auth | Caller's bell notifications |
| GET | `/api/v1/notifications/unread-count` | Auth | Unread count |
| PATCH | `/api/v1/notifications/read-all` | Auth | Mark all read |
| PATCH | `/api/v1/notifications/:id/read` | Auth | Mark one read |
| POST | `/api/v1/notifications/send-email` | Auth, `Res:records` (`ADM, SC, LOG, TASS`) | Send workflow email `{ recordId, trigger, recipients[] }` (`mail` rate limit); returns `{ ok, sent, failed, mocked, skipped, resolvedCount }` |
| GET | `/api/v1/admin/audit-log` | `Res:admin`; `ADM` | System-wide audit log (`action`, `from`, `to`, `page`, `limit`) |
| GET | `/api/v1/admin/roles/:role/permissions` | `Res:admin`; `ADM` | Inspect role permissions & catalog (`LEGACY` candidate view or `V1` policy) |
| PUT | `/api/v1/admin/roles/:role/permissions` | `Res:admin WRITE`; `ADM` | Update `V1` `RolePolicy` permissions |
| GET | `/api/v1/admin/integration-status` | `Res:admin`; `ADM` | Returns `{ azure_sso, email: { method, provider_setting, configured, config_error, smtp_host, from }, users, app_url, node_env }` |
| GET | `/api/v1/admin/deployment-status` | `Res:admin`; `ADM` | Read-only identity of connected DB, POD/signature storage provider/bucket, origins, cookie flags, proxy trust, and warnings |
| POST | `/api/v1/admin/test-email` | `Res:admin`; `ADM` | `{ to }` (`mail` rate limit) |

## 7. Data sampler and local dev seeding

| Method | Path | Guards / roles | Purpose |
| :--- | :--- | :--- | :--- |
| GET | `/api/v1/data-sampler/counts` | Local dev/test only (`404` otherwise) + `ADM` | Row counts |
| POST | `/api/v1/data-sampler/generate` | Local dev/test only (`404` otherwise) + `ADM` | `{ module, count, fields }` sample generation |
| POST | `/api/v1/data-sampler/reset` | Local dev/test + disposable sandbox + `ADM` | `{ mode: "full" \| "seed" }`; `403` unless local disposable DB safeguards pass |
| GET | `/api/v1/dev/reset-capability` | `Res:admin`; `ADM` | `{ enabled }`; true only for verified local `*_sandbox` / `*_test` loopback DB |
| POST | `/api/v1/dev/reset-seed` | `Res:admin`; `ADM` | Re-run demo seed; verified local disposable sandbox only |

All `/api/v1/data-sampler/*` endpoints return `404 Not found` outside local `development`/`test` (`dataSamplerEnabled()`); anonymous public seed endpoints do not exist.

## 8. Module access session contract

Both `POST /api/v1/auth/login` and `GET /api/v1/auth/me` return the session DTO (`id`, `name`, `email`, `role`, `permissions`, `effectiveScreens`, `resources`, `activeMode`, `contractVersion`, `snapshot`, `permissionVersion`). Protected UI waits for the complete snapshot.

`GET /api/v1/users/:id/permissions` returns `catalog`, `roleDefaults`, and `editableScreens`. `PUT /api/v1/users/:id/permissions` accepts `{ permissions: [{ screen, granted }], expectedVersion }` (`400` invalid, `409` stale, `403` unauthorized). An empty array or `POST /api/v1/users/:id/permissions/reset` resets overrides. See [Module access](MODULE_ACCESS.md).

## 9. Microsoft SSO pre-approval (AUD-002)

Requires a specific corporate tenant GUID in `AZURE_TENANT_ID`. Unknown or unapproved Microsoft accounts cannot sign in. Admins pre-link or unlink an Entra object GUID using `PUT /api/v1/users/:id/microsoft-identity` (`{ "microsoft_oid": "<uuid>" | null }`, audited, duplicate-checked). No user is auto-created on callback. OAuth `state` is hashed, DB-backed (`OAuthLoginState`), 5-minute expiring, and deleted atomically before token redemption.

## 10. Request security (AUD-003)

Applied to every `/api/v1` request by `applySecurity()` in `server/src/middleware/security.ts`:

| Check | Applies to | Failure |
| :--- | :--- | :--- |
| Origin (`Sec-Fetch-Site: same-origin` or `Origin` in `CLIENT_ORIGIN` / `APP_URL` / `TRUSTED_ORIGINS`) | All `POST`, `PUT`, `PATCH`, `DELETE` | `403 { "error": "Cross-site request blocked" }`, header `X-CSRF-Error: origin` |
| Token (`X-CSRF-Token` request header matching session token) | Same write methods when session cookie sent (except `/auth/login`, `/auth/logout`, `/auth/microsoft`) | `403`, header `X-CSRF-Error: token` |

**Rate limits (`server/src/middleware/rateLimits.ts`, `429` with `Retry-After`):**

| Scope | Counted per | Limit |
| :--- | :--- | :--- |
| `POST /api/v1/auth/login` (failed attempts only) | client address + email | 5 / 15 min |
| `POST /api/v1/auth/login` (failed attempts only) | client address | 20 / 15 min |
| `/api/v1/auth/microsoft*` | client address | 60 / 15 min |
| `POST /notifications/send-email`, `POST /admin/test-email`, **`POST /records/rma-logistics-dispatch`** | user | 10 / min |
| `POST /records/:id/attachments`, **`PUT /auth/me/signature`**, **`PUT /users/:id/signature`** | user | 30 / 10 min |
| All `/api/v1/*` except `/health` and `/auth/login` | user or client address | 600 / min |

When `REQUIRE_PROXY_SECRET=true`, every `/api/v1/*` request except `GET /api/v1/health` requires `x-mg-proxy-secret` matching `PROXY_SHARED_SECRET` (`403` otherwise). Helmet defaults + CSP (`frame-ancestors` for self + Microsoft Teams hosts) mirror `worker.js`.

## 11. Upload & attachment validation rules

### Record POD attachments (`POST /api/v1/records/:id/attachments`, `attachmentRules.ts`)

| Rule | Value | Error code |
| :--- | :--- | :--- |
| Single file size | 10 MiB | `413` |
| Accepted formats | **PDF, JPG/JPEG, PNG, DOCX, XLSX** (legacy `.doc` and macro `.docm`/`.xlsm` rejected) | `400` |
| Byte-content validation | JPG/PNG `sharp` pixel decode; PDF header + trailing `%%EOF`; DOCX/XLSX strict ZIP structure & manifest check without macros or path traversal | `400` |
| Per-record quotas | **10 attachments** / **50 MiB** cumulative (locked under record row transaction) | `409` (`ATTACHMENT_QUOTA_EXCEEDED`) |

Quarantined in `POD_TEMP_DIR` during validation and swept after response completion and at startup.

### Digital signature & daily dispatch uploads

- **Digital signatures (`PUT /auth/me/signature`, `PUT /users/:id/signature`, `signatureRules.ts`):** PNG/JPG only, <= **2 MiB**, `16x16` to `4096x4096` px, re-encoded canonically via `sharp` to strip EXIF/text metadata; quarantined in `SIGNATURE_TEMP_DIR` and cleaned up via `PodStorageDeletion`.
- **Daily RMA dispatch (`POST /records/rma-logistics-dispatch`, `dispatchUpload.ts`):** Requires both `client_slips` (`.pdf`) and `route_slip` (`.xlsx`), max **5 MiB per file** and **8 MiB combined**; quarantined in `DISPATCH_TEMP_DIR`, attached transiently to dispatch emails, and deleted after request end (never stored permanently).
