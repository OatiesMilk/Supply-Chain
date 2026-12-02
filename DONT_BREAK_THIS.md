# Don't Break This

> Source-reviewed: **2026-12-01** against commit `decfe04` (`dev`). This is a living developer reference, **not a substitute for inspecting live deployed provider dashboards**. Recheck current source, tests, approved requirements and deployment settings before changing any invariant below.

A short list of things in this codebase that look editable — and are, technically — but will quietly break something important if you change them without knowing why they're built this way. If you're using AI tools to make changes, include the relevant sections as context before modifying one of these areas.

If you're not sure whether something you want to change is on this list, ask before you change it, or inspect [SYSTEM_ARCHITECTURE.md](docs/SYSTEM_ARCHITECTURE.md) and [HANDOVER.md](docs/HANDOVER.md) first.

---

## 1. There is one giant `DeliveryRecord` table, not five

Deliveries, RMA, Sales Orders, Procurement Pick-up, and Accounting Collection all live in the **same** database table (`DeliveryRecord`). A field called `category` is what tells them apart. This is intentional — the export system, audit trail, daily status snapshots, and reporting all rely on there being one table.

**Don't:** split this into separate tables per category or introduce a second record model just for a new operational record category without an approved architecture change.
**Do:** follow the existing one-model design. Adding a category requires updating category mappings, server validation, record scope/role permissions, frontend routes, exports, reports, lifecycle handling and regression tests — not merely writing a new string value. See `server/src/services/recordAccess.ts`, `server/src/mappings.ts`, and [Business Requirements](docs/BUSINESS_REQUIREMENTS.md).

---

## 2. Permissions are checked in BOTH client and server, with hard-coded role ceilings

Authorization combines `server/src/services/permissions.ts`, `moduleAccessRules.ts`, `permissionCatalog.ts`, `permissionEvaluator.ts`, `permissionManagement.ts`, `recordAccess.ts`, and `recordOperations.ts`. Login (`/api/v1/auth/login`) and session restoration (`/api/v1/auth/me`) return the account's effective snapshot (`effectiveScreens`, `activeMode`, `capabilities`, `decisions`, `permissionVersion`) to `client/src/api/permissionRuntime.ts` and `client/src/utils/permissions.ts`.

Both `LEGACY` (default) and `V1` (`PERMISSION_MODE=V1`) enforce immutable role/module ceilings via `moduleAccessRules.ts`:
- **Admin** is view-only on `Deliveries`, `RMA`, `Procurement Pick-up`, and `Sales Orders` (among record categories, Admin can only create/edit `Accounting Collection`), and cannot verify collections or sign off transport handoffs.
- **TASS** is strictly **RMA-only** (no `Accounting Collection` or `Procurement Pick-up` access). Client navigation adds the derived `my_requests` screen only for TASS users with company/supplier read access.
- **Sales Coordinator** cannot access `RMA`, is the sole creator of `Deliveries`, `Procurement Pick-up`, and `Sales Orders`, and owns non-RMA **Transport Verification Sign-Off** (`PATCH /api/v1/records/:id/complete`).
- **Logistics** owns driver/vehicle dispatch (including `Logistics Transport` RMAs), post-completion RMA transport correction, and is the sole owner of **Accounting Collection verification** (`PATCH /api/v1/records/:id/verify-collection`).

**Don't:** invent separate role defaults in the frontend, treat hiding a UI control as API authorization, or let a module grant override role ceilings.
**Do:** update canonical backend policy, route guards (`requireAuth`, `requireRole`, `requireResource`, `requireScreen`, `requireAction`), and client types together, and test both allowed and denied paths. See [Module access](docs/MODULE_ACCESS.md).

---

## 3. Output Actions invoke real email and PDF exports — trace the actual caller

`client/src/outputActions.ts` handles optional post-action side effects for **Record Created, Accomplished, Rescheduled, On-Hold, RMA Completed, and Collection Verified**. Active callers in `client/src/features/deliveries/RecordCreateForm.tsx`, `client/src/features/deliveries/DispatchActionsTab.tsx`, and `client/src/features/drivers/DriverView.tsx` supply `recordId`, `category`, `api`, and (where configured) `exportPDF: () => exportRecordOutputPDF(...)`.

When invoked with a saved `recordId` and `api`:
- Email toggles call the authenticated, CSRF- and rate-limit-protected (`10/min`) `POST /api/v1/notifications/send-email` endpoint, resolving recipients, invoking the active `MAIL_PROVIDER`, and writing `NotificationLog` entries (`SENT`, `MOCKED`, `SKIPPED`, or `FAILED`).
- `Export to PDF` toggles invoke real client-side PDF generation (`client/src/utils/recordOutputPdf.ts`), downloading portrait RMA client slips or tabular record PDFs.
- For non-RMA `Delivered` runs, `getOutputTrigger` intentionally returns `null` when Drivers/Logistics finish transport because completion transitions to **`Transport Complete`** (`TRANSPORT_COMPLETE`) and Sales Coordinator verification sign-off (`PATCH /api/v1/records/:id/complete`) owns `notifyAccomplished` emails.

**Don't:** assume Output Actions are stubbed/mock-only, treat a UI toast or banner as proof of inbox delivery, or expose unauthenticated/unthrottled notification endpoints.
**Do:** trace caller → `runOutputActions` → `POST /api/v1/notifications/send-email` → `mailProvider.ts` / `mailer.ts` + `NotificationLog`, and inspect log statuses rather than banner text.

---

## 4. Mail delivery depends explicitly on `MAIL_PROVIDER`

Mail routing is resolved by `server/src/services/mailProvider.ts` via `MAIL_PROVIDER` (`auto`, `graph`, `smtp`, or `mock`; default `auto`):
- **`auto`:** chooses Microsoft Graph if all three `AZURE_*` credentials are set, otherwise SMTP if `SMTP_HOST` is set, otherwise the console `mock` mailer.
- **Explicit `graph` or `smtp`:** fails sends with a configuration error if credentials are missing and **never silently falls back to `mock`**.
- **`mock`:** forces console logging even when Azure SSO credentials are configured (use `MAIL_PROVIDER=mock` or `MAIL_PROVIDER=smtp` if enabling Entra SSO without Graph mail).

Authenticated Admins inspect live mail/SSO readiness at `GET /api/v1/admin/integration-status` (`email.method`, `email.provider_setting`, `email.configured`, `email.config_error`), while public `GET /api/v1/health` returns `{ "ok": true/false }` only.

**Don't:** expect real emails in local development unless `MAIL_PROVIDER` and Graph/SMTP settings are configured — check the backend terminal or `NotificationLog` (`MOCKED`).
**Do:** always blank external provider variables (`AZURE_*`, `SMTP_*`, `SUPABASE_*`, `NOTION_*`) to `''` (via `server/tests/isolateProviderEnv.ts`) before importing `db.ts` or `mailer.ts` in unit tests so `server/.env` never leaks into test runs.

---

## 5. Database changes go through Prisma migrations, never by hand

The database schema lives in `server/prisma/schema.prisma` (37 models, 3 native enums, 26 committed migrations). You should never manually add/rename/delete a column directly in PostgreSQL.

**Don't:** edit the database directly, run `prisma db push` on shared databases, or edit `schema.prisma` and restart the server expecting it to update PostgreSQL.
**Do:** edit `schema.prisma`, then run `npx prisma migrate dev --name <something-descriptive>` and `npx prisma generate` from inside `server/`, commit the generated migration folder, and test migrations against a disposable local target before promotion.

---

## 6. Deploys run migrations, not the seed — keep it that way

`render.yaml` starts the API with `npx prisma migrate deploy && npm run start`. The demo seed is **not** run on deploy. Every deploy applies committed migrations directly against the target database.

**Don't:** write a migration you haven't tested locally first.
**Don't:** add `seed` back to `startCommand`. `runSeed(true)` wipes business, master-data, and user tables (`server/prisma/seed.ts`).
**Don't:** restore anonymous public-seed endpoints. The guarded dev routes live under `/api/v1/dev/*` (`GET /api/v1/dev/reset-capability`, `POST /api/v1/dev/reset-seed`), require an authenticated active Admin + explicit local opt-ins + a verified loopback `*_sandbox` or `*_test` database, and fail closed (`403`/`404`) in staging, production, CI, and cloud runtimes.
**Do:** verify there is no SSH/port-forward tunnel pretending to be a loopback local DB before running destructive local seeds or `*.postgres.test.ts` suites.

---

## 7. TASS is strictly RMA-only — Logistics owns Accounting Collection verification

`TASS` (**Technical Admin System Services**) is scoped exclusively to **RMA workflows** (`RMA` module, `Suppliers`, `Transaction Center`, and derived `My Requests`). TASS does **not** have `Accounting Collection` or `Procurement Pick-up` access, and those screens cannot be granted back through overrides (`moduleAccessRules.ts`).

- **Accounting Collection verification** (`PATCH /api/v1/records/:id/verify-collection`) belongs solely to **Logistics**, after **Sales Coordinator** transport verification sign-off (`PATCH /api/v1/records/:id/complete`).
- **TASS RMA workflow** spans 6 slip categories (`POS/RTC/RTS/ARD/RR/TXO`), `TXO` Non-RMA Internal Transfers (`isInternalTransfer: true`, excluded from RMA KPIs/badges/reports), server-auto-generated `rma_reference` (`<PREFIX><MMDDYY>-<NN>`), staged `Step 1 of 2 · Physical receipt` (editable Manila Receipt date + remarks; `recipient` optional and omitted in UI), `Step 2 of 2 · Complete RMA` (editable Completion date + remarks), `DailyHandoffControl` (`Dispatch to Logistics`, portrait PDF slips with optional `UserSignature`, `DRRMMDDYY.xlsx`), and `My Requests` (Company/Supplier addition requests reviewed by Admin).
- Final long-term role alignment questions remain open in [Business Requirements Section 9](docs/BUSINESS_REQUIREMENTS.md#9-open-questions-and-assumptions). Check those notes before redesigning role boundaries.

---

## 8. The `Warehouses` screen exists in the code but is deliberately turned off

`WarehousesView.tsx` and `WarehouseWorkspace.tsx` remain in `client/src/features/inventory/`, but no screen routes to them (`client/src/routes/AppRouter.tsx` and `client/src/routes/screenRouting.ts` have no cases for them, and there is no sidebar entry). This wasn't left in by accident.

**Don't:** delete these files assuming they're abandoned junk, or re-enable them without an approved multi-warehouse inventory model decision.

---

## 9. Record IDs use UUID PKs, triggered `recordNo` values, and RMA slip sequences — never assume one numeric pattern

Do **not** treat `DeliveryRecord.id` or `recordNo` as simple contiguous integers:
- **Internal PK (`DeliveryRecord.id`):** Standard creation (`server/src/routes/records.ts`) and Data Sampler (`server/src/routes/data-sampler.ts`) both call `generateRecordId()` (`server/src/services/recordIds.ts`), returning **`REC-${randomUUID()}`**.
- **User-facing Record Number (`DeliveryRecord.recordNo`):** Assigned on insert by PostgreSQL (`BEFORE INSERT` trigger using `RecordSequence`) in **`{PREFIX}-{YY}-{NNNNN}`** format (`DEL`, `RMA`, `PUP`, `SO`, `COL`, Asia/Manila year).
- **RMA Document Reference (`DeliveryRecord.rmaReference`):** Server-allocated per slip category via `RmaReferenceSequence` (`<PREFIX><MMDDYY>-<NN>`) on Save and Save as Draft; client-supplied manual `rma_reference` is rejected.
- **Seed & Fixture IDs:** Seeds also use `REC-4001..4405`, `REC-4101..4115`, `REC-UAT-DELIVERED-<date>`, `REC-DEMO-...`, and `REC-STG-<hash>-<sheet>-<row>` (`seed-staging.ts`).

**Don't:** assume `DeliveryRecord.id` matches `REC-[0-9]+`, reuse seed prefixes for live traffic, or let clients pick `recordNo` / `rma_reference`.

---

## 10. Uploaded documents & signatures are real private files with durable cleanup

Proof-of-delivery attachments are stored as **real private files** through `PodAttachment` and authenticated **`/api/v1/records/:id/attachments`** routes (`POST`, download, `/preview`, `DELETE`). Accepted formats are **PDF, JPG/JPEG, PNG, DOCX, and XLSX** (legacy `.doc` is rejected; max **10 MiB per file**, **10 attachments / 50 MiB per record**). Completion requires a server-decoded JPG/PNG proof photo (`409` blocks deleting `completionReviewedPhotoId` or the last proof photo on completed/transport-complete runs).

- **Storage provider validation:** `POD_STORAGE_PROVIDER` accepts `local` (default when blank, with production warning) or `supabase`; any other value **throws on server startup** (`podStorage.ts`). Uploads pass through quarantine temp directories (`POD_TEMP_DIR`, `SIGNATURE_TEMP_DIR`, `DISPATCH_TEMP_DIR`).
- **Separate User Digital Signatures (`UserSignature`):** PNG/JPG up to **2 MiB** (16–4096 px, canonically re-encoded via `sharp` to strip EXIF/text metadata) managed via `/api/v1/auth/me/signature*` and `/api/v1/users/:id/signature*` (`signatureStorage.ts`).
- **Durable cleanup outbox:** Both POD deletions and signature deletions enqueue jobs into `PodStorageDeletion` (polled every 60s in batches of 25) under **disjoint SHA-256 storage namespaces**, so `npm run pod:reconcile` never deletes user signature files.
- **Legacy `DeliveryRecord.documentAttachment`:** Legacy filename string only — never treat it as valid proof of delivery.

**Don't:** expose public storage buckets, pass `SUPABASE_SERVICE_ROLE_KEY` to the browser, or switch storage buckets/directories without draining `PodStorageDeletion` first.
