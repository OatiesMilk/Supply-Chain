# Comprehensive Features & Capabilities Inventory — Microgenesis Supply Chain Portal

**Document Version:** 3.0
**Last Updated:** December 1, 2026 (synced with `origin/dev` `decfe04`)
**Baseline:** `dev` at `decfe04` (including PRs `#320`–`#379`)
**Basis:** Verified against routes, services, Prisma schema, and client workspaces on `dev` (`decfe04`). Role capabilities remain governed by server authorization, immutable `moduleAccessRules.ts` ceilings, and record lifecycle state.

See the [Intern Handover Guide](./HANDOVER.md) for active branch/release context and deferred scope items.

---

## 1. System Architecture Overview

The system is a modular monolith npm workspaces monorepo (`client/`, `server/`) with strict separation between client UI, API server, Cloudflare Worker edge proxy, and database/object storage:

```mermaid
flowchart TD
    Browser[Web / Mobile Browser] --> Cloudflare[Cloudflare Pages Worker: worker.js\nEnforces CSP, Teams framing\nAttaches PROXY_SHARED_SECRET]
    Cloudflare --> Express[Express API: server/src/index.ts\nValidates requireProxySecret, CSRF, Rate Limits]
    Express --> DB[(PostgreSQL 16 via Prisma ORM)]
    Express --> DiskQuarantine[(Private Disk Upload Quarantine)]
    DiskQuarantine --> SupabaseStorage[(Private Supabase Storage: POD & Signatures)]
    Express --> MailService[Mailer: MAIL_PROVIDER = auto / graph / smtp / mock]
```

---

## 2. Operational Modules (The 5 Record Categories)

All five categories share the unified [`DeliveryRecord`](../server/prisma/schema.prisma#L413) table (`category` field) and receive trigger-generated `{PREFIX}-{YY}-{NNNNN}` human-readable `recordNo` identifiers, scoped via [`recordAccess.ts`](../server/src/services/recordAccess.ts) and [`moduleAccessRules.ts`](../server/src/services/moduleAccessRules.ts).

### 2.1 Deliveries Module
* **Frontend Screen:** [`DeliveriesPage.tsx`](../client/src/pages/DeliveriesPage.tsx) (`/deliveries`)
* **Workspace Components:** [`DeliveryRecordsView.tsx`](../client/src/features/deliveries/DeliveryRecordsView.tsx), [`DeliveryRecordWorkspace.tsx`](../client/src/features/deliveries/DeliveryRecordWorkspace.tsx), [`TransportSignoffPanel.tsx`](../client/src/features/deliveries/TransportSignoffPanel.tsx), [`StartTransportDialog.tsx`](../client/src/features/deliveries/StartTransportDialog.tsx), [`MarkDeliveredDialog.tsx`](../client/src/features/deliveries/MarkDeliveredDialog.tsx), [`NextStepCard.tsx`](../client/src/features/deliveries/NextStepCard.tsx)
* **API Endpoints:**
  * `GET /api/v1/records?category=DELIVERY&paged=true` (+ `/records/filter-options`, `/records/active-counts`, `/records/status-history-counts`)
  * `POST /api/v1/records` (Create Draft or Scheduled — `SALES_COORDINATOR` only)
  * `PUT /api/v1/records/:id` (Version-locked field edits using `expected_edit_version`; SC metadata locks after dispatch)
  * `POST /api/v1/records/:id/time-in` (Clock-in arrival / start transport)
  * `PATCH /api/v1/records/:id/status` (Logistics/Driver completion enters `Transport Complete`)
  * `PATCH /api/v1/records/:id/complete` (**Sales Coordinator** Transport Verification Sign-Off → `Delivered` / `ACCOMPLISHED`)
  * `GET /api/v1/records/:id/attachments/:attachmentId/preview` (In-app preview for JPG/PNG/PDF/DOCX/XLSX)
* **Key Capabilities:**
  * Overdue calculation against Asia/Manila midnight; `Priority` locks on `Transport Complete` and `Delivered`.
  * Multi-SAP quick pick and multi-AM prioritized selector; Return-to-Draft before Time In (`SALES_COORDINATOR`).
  * Multi-item line rows (`{ sku, quantity }`); optional local dev-only Auto Fill (`DATA_SAMPLER_ENABLED`).

---

### 2.2 Sales Orders Module
* **Frontend Screen:** [`DeliveriesPage.tsx`](../client/src/pages/DeliveriesPage.tsx) & [`DeliveryRecordsView.tsx`](../client/src/features/deliveries/DeliveryRecordsView.tsx) (`/sales_orders`), listed in Sidebar **Operations**
* **Role Boundaries:** `SALES_COORDINATOR` creates, prepares, and performs Transport Verification Sign-Off; `LOGISTICS` dispatches and manages active runs (`Start transport`, `Mark as delivered`); `ADMIN` is view-only; assigned `DRIVER` executes runs.
* **API Endpoints:** `GET /api/v1/records?category=SALES_ORDERS` (shared `/records` lifecycle & `/complete` endpoints)
* **Key Capabilities:**
  * Drafts may omit references; non-draft submissions require reference and date rules.
  * Does not perform automatic ERP inventory reservation or invoice/tax pricing calculations.

---

### 2.3 Procurement Pick-Up Module
* **Frontend Screen:** [`DeliveriesPage.tsx`](../client/src/pages/DeliveriesPage.tsx) & [`DeliveryRecordsView.tsx`](../client/src/features/deliveries/DeliveryRecordsView.tsx) (`/procurement_pickup`)
* **Authorized Roles:** `SALES_COORDINATOR` (sole creator + sign-off), `LOGISTICS` (dispatch + transport management), `ADMIN` (view-only), assigned `DRIVER` (execution). TASS access removed and non-grantable.
* **API Endpoints:** `GET /api/v1/records?category=PROCUREMENT_PICKUP`
* **Key Capabilities:**
  * Inbound vendor pick-up tracking, vendor links, standard driver dispatch, ePOD capture, and Sales verification sign-off.

---

### 2.4 Return Merchandise Authorization (RMA / TASS)
* **Frontend Screen:** [`DeliveriesPage.tsx`](../client/src/pages/DeliveriesPage.tsx) (`/rma`) & [`RmaWorkflowPanel.tsx`](../client/src/features/deliveries/RmaWorkflowPanel.tsx)
* **Role Boundaries:** **TASS** exclusively creates, edits, dispatches daily slips, confirms physical receipt, and finalizes completion. **Logistics** assigns drivers on `LOGISTICS_TRANSPORT` RMAs, starts/completes transport + uploads proof photos (after Logistics transport switch), and corrects completed RMA transport (`Edit driver completion details`). **Admin** is view-only; **Sales Coordinator** has zero RMA access.
* **API Routes:** [`server/src/routes/rmaDispatch.ts`](../server/src/routes/rmaDispatch.ts) + [`server/src/routes/records.ts`](../server/src/routes/records.ts)
  * `GET /api/v1/records/:id/rma-capabilities`
  * `PATCH /api/v1/records/:id/rma-assignment` (Logistics assignment)
  * `PATCH /api/v1/records/:id/rma-transport` (`IN_TRANSIT` or `COMPLETED`; assigned Driver or Logistics)
  * `PATCH /api/v1/records/:id/rma-transport-correction` (Logistics post-completion transport detail correction)
  * `POST /api/v1/records/:id/rma-receipt` (`Step 1 of 2 · Physical receipt` — TASS; `recipient` optional & omitted from UI, editable Manila Receipt Date)
  * `PATCH /api/v1/records/:id/status` (`Step 2 of 2 · Complete RMA` — TASS; editable Manila Completion Date + confirm dialog)
  * `GET /api/v1/records/rma-logistics-recipients` & `GET` / `POST /api/v1/records/rma-logistics-dispatch(es)` (Daily Handoff)
  * `GET /api/v1/records/:id/issuer-signature` (Streams RMA creator's `UserSignature` for client slip PDFs)
* **Key Capabilities:**
  * **6 TASS slip categories** (`POS`, `RTC`, `RTS`, `ARD`, `RR`, `TXO`) with server-allocated `<PREFIX><MMDDYY>-<NN>` references (`RmaReferenceSequence`) and `TXO` Non-RMA Internal Transfers (`isInternalTransfer: true`, excluded from RMA KPIs & default reports).
  * Case Number, RTC-only Service Slip `SS#`, multi-contact `RmaContact`, separated Client Slip Remarks vs. Internal Logistics Remarks, structured RMA `LineItem` rows (unit/item type, SN or paired New+Defective SNs, purchase date, SO#, accessories, problem, repair note, status tag), and completed-RMA Correction mode.
  * **10-column RMA table**, quick filters (`Movement Method`, `Account Manager`, `Created By`, `Classification`, `Slip Category`), sticky 3-group bulk action bar (incl. bulk RMA priority with `expected_version` conflict handling).
  * **Daily Handoff (`DailyHandoffControl`):** `Dispatch to Logistics` (live pre-dispatch count, Manila timestamps, truthful delivery status, idempotent deduplication, local PDF/XLSX fallback), bulk **`Extract Slips (PDF)`** (portrait client slips with issuer `UserSignature`), and 11-column **`Daily Route Slip (DRR)`** (`DRRMMDDYY.xlsx`).
  * **TASS Dashboard:** 6 KPI tiles (`Awaiting TASS receipt`, `Awaiting completion`, `Open RMA` [neutral at 0], `On hold`, `In transit`, `Aging over 7 days`) and 3 work queues (`Ready for receipt`, `Open RMA needing attention`, `RMA in transit`).

---

### 2.5 Accounting Collection Module
* **Frontend Screen:** [`AccountingCollectionPage.tsx`](../client/src/pages/AccountingCollectionPage.tsx) (`/accounting_collection`)
* **Authorized Roles:** `LOGISTICS` (Verification owner, dispatch, creation/edit), `SALES_COORDINATOR` (creation/edit + Transport sign-off), `ADMIN` (creation/edit under granted actions), `DRIVER` (assigned execution). **TASS has zero access.**
* **API Endpoints:**
  * `GET /api/v1/records?category=ACCOUNTING_COLLECTION`
  * `PATCH /api/v1/records/:id/complete` (Sales Coordinator Transport Sign-Off → notifies Logistics)
  * `PATCH /api/v1/records/:id/verify-collection` (**Logistics only** — one-time verification after Sales sign-off; `CollectionVerificationPanel.tsx`)
* **Key Capabilities:**
  * Links collections to deliveries via `linkedCollectionId` (`COL-YY-NNNNN`).
  * Requires Driver POD receipt/cheque photo + `Transport Complete` → Sales sign-off (`Delivered`) → Logistics `Verify Collection`.

---

## 3. Driver & Logistics Execution Suite

### 3.1 Field Mobile Driver Dashboard
* **Frontend Component:** [`DriverDashboard.tsx`](../client/src/features/dashboard/DriverDashboard.tsx) (`/driver_dashboard`)
* **Target Device:** Mobile browsers (touch-first, `Microgenesis Field Mobile`, no sidebar rail).
* **Key Capabilities:**
  * Uniform job cards (`DriverJobCard.tsx`) across Deliveries, RMA, Procurement Pick-up, Sales Orders, and Accounting Collection.
  * Retains active today + overdue runs; future unstarted runs stay read-only.
  * Two actions: **`Start transport`** (optional note; defaults to `Transport started`) and **`Complete transport`** (requires verified JPG/PNG POD photo + `Received by` 1–120 chars + required completion remarks).
  * Completing ordinary runs stamps `timeOut` and enters **`Transport Complete`** (`Awaiting Sales verification` badge in `Done today`); completing Logistics-transport RMA marks transport complete awaiting TASS receipt.
  * Drivers contact Logistics for `Pending`/`Rescheduled` exceptions. *(Note: Staff `Drivers → View` also supports `New Delivery Date *` directly when Logistics/Admin reschedule a Deliveries run.)*

---

### 3.2 Driver Board & Dispatch Board
* **Frontend Screens:** [`DriverBoardPage.tsx`](../client/src/pages/DriverBoardPage.tsx) & [`DispatchBoardSelector.tsx`](../client/src/features/deliveries/DispatchBoardSelector.tsx)
* **Role Boundaries:** Logistics dispatches under granted actions; Admin remains view-only on Deliveries, RMA, Procurement Pick-up, and Sales Orders.
* **Key Capabilities:** Daily columns per driver, unassigned-run queues, instant card driver reassignment with save feedback, active vs. accomplished indicators.

---

### 3.3 Delivery Calendar
* **Frontend Screen:** [`CalendarPage.tsx`](../client/src/pages/CalendarPage.tsx) & [`DeliveryCalendar.tsx`](../client/src/features/deliveries/DeliveryCalendar.tsx)
* **Key Capabilities:** Monthly calendar grid (`/records/calendar-counts`, `/records/calendar-summary`), clickable day popups (25 rows/page) opening workspaces.

---

### 3.4 Driver Manager Directory
* **Frontend Screen:** [`DriverManagerPage.tsx`](../client/src/pages/DriverManagerPage.tsx) (`/driver_manager`)
* **API Routes:** [`server/src/routes/drivers.ts`](../server/src/routes/drivers.ts)
* **Key Capabilities:** Driver and Assistant roster, exact Area + Subregion coverage management, Admin-only Driver additions/renames and login-to-profile linking (`driverLogin.ts`).

---

## 4. Master Data, Addition Requests & User Signatures

### 4.1 Account Manager Directory
* **Location:** [`AccountManagerDirectory.tsx`](../client/src/features/admin/AccountManagerDirectory.tsx) (`/am_directory`), [`AccountManagersTab.tsx`](../client/src/features/admin/directory/AccountManagersTab.tsx) (Admin panel CRUD), and [`server/src/routes/accountManagers.ts`](../server/src/routes/accountManagers.ts)
* **Key Capabilities:** Case-insensitive unique `normalizedName`, optional email and linked portal User login, optimistic locking (`expected_version`).

---

### 4.2 Company Directory
* **Location:** [`CompaniesTab.tsx`](../client/src/features/admin/directory/CompaniesTab.tsx), [`CompanyHistoryPanel.tsx`](../client/src/components/CompanyHistoryPanel.tsx), [`server/src/routes/companies.ts`](../server/src/routes/companies.ts)
* **Key Capabilities:** Admin-managed Company master data supporting **0..N optional unique SAP numbers** (`CompanySapNumber`), **0..N assigned Account Managers** (`CompanyAccountManager`), address/contact details, smart single-AM auto-fill + multi-AM prioritized picker + SAP quick chips on forms, and scoped Company History slide-over.

---

### 4.3 Customer & Supplier Registries
* **Location:** [`CustomersPage.tsx`](../client/src/pages/CustomersPage.tsx) & [`SuppliersPage.tsx`](../client/src/pages/SuppliersPage.tsx)
* **Key Capabilities:** Customer CRUD with required change reasons and audit trail; Supplier creation with normalized-name duplicate check (`409`), optional/multi-category catalog assignment (`SupplierCategoryAssignment`), and atomic CREATE audit.

---

### 4.4 SKU Master & Inventory Ledger
* **Location:** [`InventoryPage.tsx`](../client/src/pages/InventoryPage.tsx) & [`SkuWorkspace.tsx`](../client/src/features/inventory/SkuWorkspace.tsx)
* **Key Capabilities:** Product definitions, manual non-negative stock adjustments with audit ledger. Deliveries/RMA do not auto-deduct stock; `WarehousesView.tsx` / `WarehouseWorkspace.tsx` remain unrouted.

---

### 4.5 In-App Master Data Addition Requests (`My Requests`)
* **Location:** [`MyRequestsPage.tsx`](../client/src/pages/MyRequestsPage.tsx), [`MyRequestsView.tsx`](../client/src/features/masterDataRequests/MyRequestsView.tsx), [`MasterDataAdditionRequestDialog.tsx`](../client/src/features/masterDataRequests/MasterDataAdditionRequestDialog.tsx), [`AdditionRequestsTab.tsx`](../client/src/features/admin/directory/AdditionRequestsTab.tsx), [`server/src/routes/masterDataRequests.ts`](../server/src/routes/masterDataRequests.ts)
* **Key Capabilities:** Derived TASS-only **`My Requests`** sidebar screen (`/my_requests`) with live pending badge, status/entity filters, search, wide 2-column `size="xl"` submission dialog (also triggered inline via `Request to add company` inside `RecordCreateForm.tsx`), Details modal, Resubmit on rejected entries, and Admin review (`Approve & Create` atomically creates Company/Supplier + audits + notifies; `Reject` requires 3–1000 char reason).

---

### 4.6 User Digital Signatures (`UserSignature`)
* **Location:** [`DigitalSignatureManager.tsx`](../client/src/components/DigitalSignatureManager.tsx), [`AccountSettingsDialog.tsx`](../client/src/layouts/AccountSettingsDialog.tsx), [`server/src/services/signatureStorage.ts`](../server/src/services/signatureStorage.ts)
* **Key Capabilities:** Self-service upload/preview/delete (`/api/v1/auth/me/signature*`) and Admin management (`/api/v1/users/:id/signature*`). Validates PNG/JPG <= 2 MiB (16–4096 px), canonically re-encodes via `sharp` stripping EXIF/text metadata, deletes durably via shared `PodStorageDeletion`, and embeds issuer signatures on portrait RMA client slip PDFs.

---

## 5. Security, Administration & System Auditing

### 5.1 Admin Panel & Policy Engine
* **Location:** [`AdminPanel.tsx`](../client/src/features/admin/AdminPanel.tsx) (`/admin`) & [`PolicyEditor.tsx`](../client/src/features/admin/PolicyEditor.tsx)
* **7 Tabs:** `Roles & Permissions` (role + individual account matrices, `LEGACY` and `V1`), `User Management` (accounts, Driver linking, SSO pre-approval OID, Digital Signatures), `Account Managers`, `Companies`, `Addition Requests` (pending badge + review queue), `System Audit Log`, and `Integrations` (live `MAIL_PROVIDER` & SSO readiness + test email).
* `Data Sampler` is strictly local development/test only (`DATA_SAMPLER_ENABLED`, omitted on staging/production builds and returns `404` on `/api/v1/data-sampler/*`).

---

### 5.2 System Audit Log & Forensics
* **Location:** [`BusinessAuditDiff.tsx`](../client/src/features/admin/BusinessAuditDiff.tsx) & [`server/src/routes/admin.ts`](../server/src/routes/admin.ts)
* **Key Capabilities:** Immutable `CREATE` / `UPDATE` / `DELETE` audit records, Action + From/To Manila date filters, expandable `Record changes (n)` and `Permission changes (n)` diffs.

---

### 5.3 Health, Diagnostics & Edge Protection
* **Location:** [`server/src/routes/health.ts`](../server/src/routes/health.ts), [`server/src/middleware/security.ts`](../server/src/middleware/security.ts), [`worker.js`](../worker.js)
* **Key Capabilities:**
  * Edge & API Helmet CSP, COOP, HSTS, Teams framing allowlist.
  * Proxy secret boundary (`x-mg-proxy-secret`) when `REQUIRE_PROXY_SECRET=true`.
  * Minimal uncached `GET /api/v1/health` (`200`/`503`); Admin-only `/api/v1/admin/deployment-status` & `/integration-status`.
  * Session-bound `X-CSRF-Token` + Origin checks on all **`POST`, `PUT`, `PATCH`, `DELETE`** requests, plus tiered `express-rate-limit` counters.

---

## 6. Document & Proof of Delivery (ePOD) Engine

* **File Storage:** Local disk (`server/uploads/pod/`, `server/uploads/signatures/`) in dev, private Supabase Storage in staging/prod (`POD_STORAGE_PROVIDER=supabase`).
* **Format Allowlist:** **`.pdf`, `.jpg`, `.jpeg`, `.png`, `.docx`, `.xlsx`** (legacy `.doc` rejected; verified by magic bytes, ZIP/PDF structural validation, and `sharp` pixel decoding).
* **Quotas & Preview:** Max **10 MiB per file**, **10 attachments / 50 MiB total per record**; in-app preview via `GET /api/v1/records/:id/attachments/:attachmentId/preview` (sanitized Mammoth HTML for DOCX with HTML/image size caps).
* **Pre-Storage Quarantine & Durable Cleanup:** Temp quarantine folders (`POD_TEMP_DIR`, `SIGNATURE_TEMP_DIR`, `DISPATCH_TEMP_DIR`) swept on request end and boot; durable [`PodStorageDeletion`](../server/prisma/schema.prisma#L556) outbox (60 s interval, batch 25) handles both POD attachments and User Digital Signatures under disjoint SHA-256 storage namespaces.
