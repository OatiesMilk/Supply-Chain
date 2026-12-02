# Business System Requirements: Microgenesis Supply Chain Portal

> Last full-document verification: **2026-12-01** against commit `decfe04` (`dev`).
> Status tags: **Implemented** (verified in code), **Partial** (works with a stated gap), **Planned** (not built), **Open question** (needs a stakeholder decision).
> Companion documents: [Intern Handover](./HANDOVER.md), [User Operating Manuals](./USER_MANUALS.md), [Features Inventory](./FEATURES_INVENTORY.md), [Dashboard Metrics](./DASHBOARD_METRICS.md), [Admin Master Data](./ADMIN_MASTER_DATA.md), [Sales Transport Sign-Off](./SALES_TRANSPORT_SIGNOFF.md).

## 1. Purpose and scope

Microgenesis coordinates deliveries, returns (RMA), collections, pick-ups and sales orders across several teams. The portal replaces SharePoint trackers with one record store, role-based access, an audit trail, transport proof sign-off, and field proof of delivery.

In scope: operational records, driver dispatch and field execution, Sales transport verification sign-off, Logistics collection verification, TASS two-step RMA workflows and daily dispatch handoffs, directories (Companies, Customers, Suppliers, Drivers, Account Managers), in-app TASS-to-Admin Company/Supplier addition requests (`My Requests`), user digital signatures (`UserSignature`) for RMA slips, SKU master and stock ledger, dashboards and reports, notifications, and administration.
Out of scope today: automatic stock movement from deliveries, customer POD signature capture (issuer digital signatures ARE implemented), offline driver mode, and a separate finance/accounting role (see section 9).

## 2. Actors

| Actor | Role code | Purpose |
| :--- | :--- | :--- |
| Sales Coordinator | `SALES_COORDINATOR` | Sole creator of Deliveries, Procurement Pick-ups and Sales Orders; creates Accounting Collections; maintains Customers; views Companies; owns **Transport Verification Sign-Off** (`Transport Complete` → `Delivered`). Cannot access RMA or assign drivers |
| Logistics | `LOGISTICS` | Dispatches drivers, vehicles and assistants across non-RMA runs and `Logistics Transport` RMAs; starts/completes RMA transport and uploads RMA proof (after the Logistics transport switch); corrects completed RMA transport (`PATCH /records/:id/rma-transport-correction`); creates/edits Accounting Collections; runs Delivery Calendar and Driver Board; manages assistants/coverage; owns **Accounting Collection verification** |
| TASS | `TASS` | Works **RMA records only** (`6` slip categories `POS/RTC/RTS/ARD/RR/TXO`, `TXO` Non-RMA Internal Transfers, Daily Handoff to Logistics, physical receipt & completion); manages `Suppliers` and submits **My Requests** Company/Supplier addition requests. **No Accounting Collection or Procurement Pick-up access** (section 9) |
| Admin | `ADMIN` | Users, digital signatures, module/V1 policy management, Companies & Account Managers directories, Supplier category catalog, Addition Requests approval/rejection, SKU Master, System Audit Log, integration diagnostics, and local dev-only Data Sampler. **View-only** on Deliveries, RMA, Procurement Pick-up, and Sales Orders (`ADMIN_READ_ONLY_CATEGORIES`) |
| Driver | `DRIVER` | Executes assigned non-draft runs on a mobile dashboard: `Start transport` (optional note) and `Complete transport` (proof photo + `Received by` + remarks → `Transport Complete` on ordinary runs, transport completion on RMAs). Cannot set `Pending`/`On-Hold`/`Rescheduled` |

## 3. Functional requirements

### 3.1 Operational records (Deliveries, RMA, Accounting Collection, Procurement Pick-up, Sales Orders)

| ID | Requirement | Status | Roles / notes |
| :--- | :--- | :--- | :--- |
| BR-REC-01 | One record model with five categories; each category has its own module and sidebar entry | Implemented | Single `DeliveryRecord` table |
| BR-REC-02 | Create a record against a validated Company with an SAP/reference number (Drafts may omit ordinary references; RMA `rma_reference` `<PREFIX><MMDDYY>-<NN>` is server-auto-generated on Save and Draft and cannot be entered manually) | Implemented | Deliveries/PUP/SO: `SALES_COORDINATOR` only. RMA: `TASS` only. Accounting Collection: `SALES_COORDINATOR`, `LOGISTICS`, `ADMIN`. Admin is view-only on the other 4 categories |
| BR-REC-03 | Drafts are hidden from Drivers and must be submitted; submitting a non-draft record notifies Logistics that a driver is needed | Implemented | Submit/Return to Draft: SC/Admin (Deliveries/PUP/SO restricted to SC; Collections SC/LOG/ADM; RMA `TASS` only), strictly before transport start / Time In / receipt confirmation |
| BR-REC-04 | Editing a record requires remarks; every change is written to the audit trail and append-only remark history with optimistic concurrency tokens | Implemented | Edit: SC (before dispatch; metadata locks once assigned/in transit), Logistics (non-RMA; dedicated RMA transport/correction routes only), Admin (`Accounting Collection` only), Driver (own runs via transport endpoints), TASS (RMA only, subject to lifecycle/correction locks). Uses `expected_edit_version` (non-RMA) and `expected_version` (RMA) |
| BR-REC-05 | Delivery date is required for deliveries and validated; overdue days are computed against Asia/Manila time | Implemented | |
| BR-REC-06 | Multiple line items per record | Partial | Non-RMA `LineItem` stores SKU text and quantity. **RMA `LineItem`** additionally supports `unitType` (`Unit`/`Item`), `serialNumber`, paired `newSerialNumber`/`defectiveSerialNumber`, `purchaseDate`, `salesOrderNo`, `accessories`, `problemDescription`, `repairNote`, `statusTag`. Still no foreign key to `Product` (SKU Master) |
| BR-REC-07 | Refuse record deletion for every role, including soft deletion | Implemented | `DELETE /api/v1/records/:id` returns `403` for all roles |
| BR-REC-08 | Comments on a record visible in its timeline | Implemented | All roles with access to the record (except Admin view-only guard on the 4 restricted categories) |
| BR-REC-09 | Link a collection record to related deliveries | Implemented | `linkedCollectionId` (accepts `COL-YY-NNNNN` or internal id) |
| BR-REC-10 | Priority (1 Low, 2 Moderate, 3 High) editable individually and in bulk | Implemented | Sales Coordinator, Logistics (non-RMA), Admin (`Accounting Collection`), and **TASS** (RMA individual & bulk with `expected_version`). Priority locks on `Transport Complete` and `Delivered` |
| BR-REC-11 | Company history panel listing the company's accessible records | Implemented | Respects role/category limits (TASS sees RMA only) |
| BR-REC-12 | Stage document uploads and save with the record; save feedback and "unchanged status" explanations | Implemented | Sonner toasts, unified save actions |
| BR-REC-13 | Every record has a short, unique record number users can read, search and quote (`DEL-26-00042`) while internal PKs remain `REC-<uuid>` | Implemented | Assigned by PostgreSQL trigger via `RecordSequence` on insert; yearly counter in Asia/Manila |

### 3.2 Status lifecycle, dispatch & sign-off

| ID | Requirement | Status | Notes |
| :--- | :--- | :--- | :--- |
| BR-LIFE-01 | States: Draft, Scheduled, In Transit, **Transport Complete**, Pending, On-Hold, Rescheduled, Delivered, with server-enforced transitions | Implemented | `services/deliveryLifecycle.ts` |
| BR-LIFE-02 | In Transit requires an assigned driver and Time In / Start transport on Scheduled or Rescheduled runs | Implemented | Driver, Logistics, Admin (Collections only for Admin). RMA uses `PATCH /api/v1/records/:id/rma-transport` (assigned Driver or Logistics after Logistics transport switch) |
| BR-LIFE-03 | Transport completion requires Time In, `Received by` (1–120 chars), remarks, and verified JPG/PNG proof photo; server stamps Time Out | Implemented | Non-RMA completion transitions to **`Transport Complete`** and notifies Sales Coordinators; **Sales Coordinator** sign-off (`PATCH /api/v1/records/:id/complete` with `reviewed_photo_id`, `remarks`, `expected_edit_version`) transitions to **`Delivered`** (`ACCOMPLISHED`) |
| BR-LIFE-04 | Status changes require remarks; Rescheduling clears run timestamps; Driver Start transport permits optional note | Implemented | Drivers omitting note on Start transport record `Transport started`. Logistics/Admin recording Time In and all completions require remarks. Rescheduling `Deliveries` prompts for `New Delivery Date *` in both Workspace and `Drivers → View` |
| BR-LIFE-05 | Drivers may act only on own assigned, non-draft runs; future-dated unstarted deliveries are read-only; overdue runs stay actionable and flagged | Implemented | Ownership by Admin-linked `Driver` profile id |
| BR-LIFE-06 | Late completion is recorded (`completedLate`, `daysLate`) | Implemented | |
| BR-LIFE-07 | Assign driver, vehicle, assistants; coverage areas guide driver matching | Implemented | Logistics (plus Admin on `Accounting Collection` only) |
| BR-LIFE-08 | Bulk status and priority updates from record lists, plus TASS bulk slip/DRR exports and dispatch | Implemented | Logistics status updates, SC/Logistics non-RMA priority, TASS bulk RMA priority (`expected_version`), TASS `Extract Slips (PDF)`, `Daily Route Slip (DRR)`, and `Dispatch to Logistics` |
| BR-LIFE-09 | Delivery calendar, dispatch/driver board and manifest views | Implemented | Logistics, Admin |

### 3.3 Proof of delivery & issuer signatures

| ID | Requirement | Status | Notes |
| :--- | :--- | :--- | :--- |
| BR-POD-01 | Upload photos and supporting documents (PDF, JPG/JPEG, PNG, DOCX, XLSX; 10 MiB max/file, 10 files / 50 MiB per record; legacy `.doc` rejected) | Implemented | Verified by magic bytes, ZIP/PDF structural validation, and `sharp` pixel decoding |
| BR-POD-02 | In-app preview and download of POD attachments | Implemented | `GET /api/v1/records/:id/attachments/:attachmentId/preview` (inline image/PDF/XLSX + sanitized Mammoth HTML for DOCX) |
| BR-POD-03 | Remove an attachment with confirmation and an audit entry | Implemented | SC, Logistics, TASS (RMA), Admin (Collections); `409` blocks deleting `completionReviewedPhotoId` or last proof photo on `Transport Complete`/`Delivered`/transport-completed RMAs |
| BR-POD-04 | Private object storage in staging/production with durable deletion cleanup | Implemented | Supabase provider (`POD_STORAGE_PROVIDER=supabase`) or local disk; `PodStorageDeletion` outbox |
| BR-POD-05 | Digital customer POD signature capture and PDC/2307 photo workflows | Planned | Supporting photos attach as documents; no customer canvas capture yet |
| BR-POD-06 | Issuer digital signatures (`UserSignature`) embedded on portrait RMA client slips | Implemented | PNG/JPG <= 2 MiB (16–4096 px, metadata-stripped via `sharp`), self-service + Admin-managed, disjoint outbox cleanup |

### 3.4 RMA (TASS) and collection verification (Logistics)

| ID | Requirement | Status | Notes |
| :--- | :--- | :--- | :--- |
| BR-TASS-01 | TASS works **RMA records only** across 6 slip categories (`POS/RTC/RTS/ARD/RR/TXO`), `TXO` Non-RMA Internal Transfers, multi-contact `RmaContact`, separated Client Slip Remarks vs Internal Logistics Remarks, physical receipt (optional `recipient` omitted in UI, editable Manila receipt date), and final completion (editable Manila completion date) | Implemented | `POST /api/v1/records/:id/rma-receipt`, `PATCH /api/v1/records/:id/status`; completed RMAs support controlled Correction mode |
| BR-TASS-02 | TASS Daily Handoff (`DailyHandoffControl`): bulk/direct `Dispatch to Logistics` (idempotent in-app + email handoff with `Tass_Route_MMDDYY.pdf` + 11-column `DRRMMDDYY.xlsx`) | Implemented | `POST /api/v1/records/rma-logistics-dispatch`, `GET /records/rma-logistics-dispatches` |
| BR-TASS-03 | Logistics verifies Sales-signed-off `Delivered` Accounting Collections once; can also start/complete Logistics-transport RMAs and correct completed RMA transport details | Implemented | `PATCH /api/v1/records/:id/verify-collection` (`LOGISTICS` only; V1 requires `VERIFY_COLLECTION`), `PATCH /api/v1/records/:id/rma-transport-correction` |
| BR-TASS-04 | Confirm whether a dedicated Collection Department role should take over collection verification from Logistics | Open question | See section 9 |

### 3.5 Directories & addition requests

| ID | Requirement | Status | Roles |
| :--- | :--- | :--- | :--- |
| BR-DIR-01 | Companies directory supporting 0..N optional unique SAP numbers (`CompanySapNumber`), 0..N Account Managers (`CompanyAccountManager`), address and contact details | Implemented | Read: permitted record screens. Create/Edit: **Admin only** (CompaniesTab, normalized name + unique SAP) |
| BR-DIR-02 | Customers directory with edit, validation, reason-for-change and audit trail | Implemented | Edit: Sales Coordinator, Logistics, Admin. Create also open to Driver |
| BR-DIR-03 | Suppliers directory with normalized-name duplicate protection and multi-category catalog | Implemented | Create: SC, Logistics, Admin, Driver under supplier permissions (atomic CREATE audit). Existing category assignment edits: Admin only. General editing/deletion remains unavailable |
| BR-DIR-04 | Driver and assistant directory with coverage areas, active flag and Admin-linked login | Implemented | Admin adds Drivers; Logistics adds Assistants and edits coverage/status; type changes and Driver renames are Admin only |
| BR-DIR-05 | Account Manager directory | Implemented | Admin-managed directory tab with unique `normalizedName`, optional email & linked User login |
| BR-DIR-06 | TASS-to-Admin **My Requests** workflow (`MasterDataAdditionRequest`) to request new Companies or Suppliers in-app (from `/my_requests` or inline during RMA creation) | Implemented | TASS submits & views own requests (`MyRequestsPage`, pending badge, Details/Resubmit); Admin reviews (`AdditionRequestsTab`: `Approve & Create` atomically creates Company/Supplier, `Reject` requires 3–1000 char reason) |
| BR-DIR-07 | Admin-managed supplier category catalog (`SupplierCategory`) | Implemented | Admin creates/renames/deactivates/reactivates categories and updates assignments. See [SUPPLIER_CATEGORIES.md](./SUPPLIER_CATEGORIES.md) |
| BR-DIR-08 | Single unified Company/Customer directory | Planned | Two separate directories remain |

### 3.6 SKU Master and stock

| ID | Requirement | Status | Notes |
| :--- | :--- | :--- | :--- |
| BR-SKU-01 | SKU catalog with cost, price, reorder point, warehouse location | Implemented | Create/edit: Admin. SKU Master is Admin-default; Admin can grant per user |
| BR-SKU-02 | Manual stock adjustments written to a ledger with non-negative balance enforcement | Implemented | Admin, Logistics (with SKU Master access) |
| BR-SKU-03 | SKU audit trail | Implemented | Admin |
| BR-SKU-04 | Deliveries/RMA/Procurement automatically move stock | Planned | Operational records do not touch SKU stock |
| BR-SKU-05 | Multiple warehouse locations per SKU | Planned | `WarehousesView` / `WarehouseWorkspace` remain unrouted |

### 3.7 Dashboards, reports and exports

| ID | Requirement | Status | Notes |
| :--- | :--- | :--- | :--- |
| BR-RPT-01 | Role-specific dashboards (**Admin, Sales Coordinator, Logistics, TASS, Driver**) with server-defined KPI tiles and actionable work queues | Implemented | Charts on Admin & SC dashboards; KPI tiles + work-queue tables on Logistics & TASS (TASS `Open RMA` excludes `isInternalTransfer: true` and stays neutral at 0) |
| BR-RPT-02 | Main view (`main`) with cross-module record lists, filters and date-range validation | Implemented | |
| BR-RPT-03 | Statistical Reports summary with filters & Internal Transfer toggle | Implemented | Logistics, Admin; `GET /api/v1/reports/summary` (default excludes TXO Internal Transfers unless `include_internal_transfers=true`) |
| BR-RPT-04 | Transaction Center merging delivery events and stock transactions with paging and source filters | Implemented | Category-scoped delivery rows (SC, LOG, ADM, TASS [RMA only], DRV [own runs]); inventory rows for ADM/SC/LOG with SKU access |
| BR-RPT-05 | Export to CSV, Excel (`DRRMMDDYY.xlsx`, manifests), portrait RMA/tabular PDFs, and Word route slips | Implemented | Generated in the browser |
| BR-RPT-06 | Daily status-history screen | Retired | Removed in TSK-103; `DailyStatusSnapshot` is still written |

### 3.8 Notifications

| ID | Requirement | Status | Notes |
| :--- | :--- | :--- | :--- |
| BR-NOT-01 | In-app bell notifications per user (unread count, mark read / all read, deep-link navigation) | Implemented | Handles Company/Supplier addition request links to Admin `Addition Requests` or TASS `My Requests` |
| BR-NOT-02 | Automated workflow emails (`notificationLog`: `SENT \| FAILED \| MOCKED \| SKIPPED`) via explicit `MAIL_PROVIDER` (`auto \| graph \| smtp \| mock`) | Implemented | Fires on Sales Coordinator completion sign-off (Account Manager email; `BILLING_NOTIFICATION_USER_EMAIL` for collections), Transport Complete → SCs, collection sign-off → Logistics, TASS Daily Handoff → Logistics, and Addition Request alerts → Admins/requester |
| BR-NOT-03 | 4 PM reminders, 6 PM end-of-day alerts, Monday 8 AM weekly report | Implemented | In-process timers, Asia/Manila |
| BR-NOT-04 | UI Output Actions (Record Created, Accomplished, Rescheduled, On-Hold, RMA completed, Collection Verified + PDF export) | Implemented | Active callers (`RecordCreateForm`, `DispatchActionsTab`, `DriverView`) execute real `POST /api/v1/notifications/send-email` + `exportRecordOutputPDF` |

### 3.9 Administration and access

| ID | Requirement | Status | Notes |
| :--- | :--- | :--- | :--- |
| BR-ADM-01 | Create, edit, deactivate, activate and delete users; link Driver logins; manage per-user digital signatures | Implemented | Admin; cannot remove own admin role; users linked to records or master-data addition requests return `409` on delete |
| BR-ADM-02 | Per-user module access and V1 role/user policies with version conflict protection | Implemented | `PERMISSION_MODE=LEGACY` (default) or `V1` (`GH-249` rollout); `moduleAccessRules` ceilings enforced in both modes |
| BR-ADM-03 | System audit log (`CREATE \| UPDATE \| DELETE`, date range filters, business diff accordion) | Implemented | Audited atomically inside business transactions |
| BR-ADM-04 | Integration status, deployment identity check, and test email | Implemented | Admin (`/admin/integration-status`, `/admin/deployment-status`, `/admin/test-email`) |
| BR-ADM-05 | Temporary Data Sampler for local development/testing (`DATA_SAMPLER_ENABLED`) | Dev/test only; removal planned before go-live | Returns `404` on `/api/v1/data-sampler/*` and hidden from UI on staging/production |
| BR-ADM-06 | Local email/password login plus optional corporate Microsoft Entra ID SSO | Implemented (login); SSO deferred pending Microgenesis IT credentials | Auto-provisioning was **removed**: only Admin-preapproved active accounts (`microsoftOid` + `microsoftApprovedAt`) with matching corporate `AZURE_TENANT_ID` may sign in |
| BR-ADM-07 | Microsoft Teams tab packaging | Partial | Manifest and script in `teams/`; not verified in a live tenant |

## 4. Role capability summary

| Capability | SC | Logistics | TASS | Admin | Driver |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Create records | Deliveries, PUP, SO, Collections | Accounting Collection only | RMA only | Accounting Collection only (view-only on other 4) | No |
| Edit records | Deliveries, PUP, SO (before dispatch), Collections | Non-RMA + completed RMA transport correction | RMA only (subject to lifecycle/correction locks) | Accounting Collection only (view-only on other 4) | Own runs (transport actions only) |
| Assign driver / vehicle | No | Yes (incl. `Logistics Transport` RMAs) | No | Accounting Collection only | No |
| Change status | Draft/Scheduled flow + Transport sign-off | Yes (not RMA; starts/completes RMA transport after switch) | RMA only | Accounting Collection only | Own runs (`Start transport` / `Complete transport` only) |
| Record Time In | No | Yes | No | Accounting Collection only | Own runs |
| Sign off transport proof (`Transport Complete` → `Delivered`) | Yes (non-RMA only) | No | No | No | No |
| Verify Accounting Collection | No | **Yes (only)** | No | No | No |
| RMA physical receipt & completion | No | No | **Yes (only)** | No | No |
| Daily RMA handoff to Logistics (`Dispatch to Logistics`) | No | Receives handoffs | **Yes (only)** | No | No |
| Delete record | No (`403`) | No (`403`) | No (`403`) | No (`403`) | No (`403`) |
| Request Company / Supplier addition (`My Requests`) | No | No | **Submit & view own** | **Approve / Reject** | No |
| Manage Digital Signature | Own signature | Own signature | Own signature | Own + any user's signature | Own signature |
| Manage users and module access | No | No | No | Yes | No |
| Manage Companies & Account Managers | Read | Read | Read | **Yes** | No |
| Manage SKUs | No | Adjust only | No | Yes | No |
| Manage driver directory | No | Assistants, coverage, status | No | Yes (adds Drivers) | No |

The exact default screens and ceilings are listed in [Module access](./MODULE_ACCESS.md).

## 5. Business rules

1. Every record has one category governing module rules, role limits, and TASS scope.
2. Reference/SAP number is required on non-draft ordinary records; RMA `rma_reference` (`<PREFIX><MMDDYY>-<NN>`) is server-auto-generated on Save and Draft.
3. Remarks are mandatory for edits and status transitions (except Driver `Start transport`, where an omitted note stores `Transport started`; Logistics/Admin recording Time In and all completions require remarks).
4. A started run (Time In / Start transport / receipt confirmed) cannot return to Draft or Scheduled.
5. Proof of delivery requires a server-decoded JPG/PNG image (`Pdf/Docx/Xlsx` are supporting docs only; `.doc` rejected). Non-RMA completion stops at `Transport Complete` until a Sales Coordinator signs off.
6. Drivers see and act only on active non-draft runs assigned to their linked Driver profile; future-dated unstarted Deliveries are read-only for Drivers.
7. Record deletion (`DELETE /api/v1/records/:id`) is disabled (`403`) for all roles; audit rows and remark logs are immutable.
8. Authorization is evaluated by the server on every request from live account data and immutable `moduleAccessRules` ceilings.
9. Operational dates are `YYYY-MM-DD` strings interpreted in `Asia/Manila` (`UTC+8`).

## 6. Non-functional requirements

| Area | Requirement | Status |
| :--- | :--- | :--- |
| Security | `httpOnly` `mg_session` cookie (8 h), per-request account reload, bcrypt passwords | Implemented |
| Security | Brute-force rate limits (`express-rate-limit`), `helmet` CSP/COOP headers, `X-CSRF-Token` + Origin checks on writes, optional `REQUIRE_PROXY_SECRET` | Implemented |
| Auditability | Atomic `AuditLog` diff entries, append-only `RemarkLog`, comments, `NotificationLog` (`SENT/FAILED/MOCKED/SKIPPED`) | Implemented |
| Availability | Minimal uncached `/api/v1/health` + Admin `/api/v1/admin/deployment-status` & `/integration-status`; client server-unavailable retry gate | Implemented |
| Availability | Multi-instance coordinated cron/rate-limit store (currently in-process single instance) | Planned |
| Performance | Indexed queries (14 indexes on `DeliveryRecord`), cursor/page pagination on `GET /api/v1/records`, paged Transaction Center | Implemented |
| Mobile | Mobile-first Driver dashboard (`Microgenesis Field Mobile`); offline queue not built | Implemented (online); offline Planned |
| Compliance | `Asia/Manila` (`UTC+8`) timezone for all operational deadlines, ages and reports | Implemented |
| Quality | Automated server (`97` test files incl. `15` `*.postgres.test.ts`), client (`110` test files), and Playwright E2E (`sc`, `logistics`, `driver`, `integration`, `rma`) run in GitHub Actions CI | Implemented (Node 20 CI upgrade pending) |

## 7. Integrations

| Integration | Purpose | Status |
| :--- | :--- | :--- |
| Microsoft Graph / SMTP | Outbound email (`MAIL_PROVIDER=auto \| graph \| smtp \| mock`) | Implemented (live Graph creds deferred pending IT) |
| Microsoft Entra ID | Pre-approved corporate SSO | Implemented (live tenant setup deferred pending IT) |
| Supabase Storage | Private POD & UserSignature storage | Implemented |
| Microsoft Teams | Embedded tab app (`teams/`) | Partial (live tenant check pending) |
| SAP | Reference/SAP numbers validated locally on Companies; no direct SAP ERP sync | Out of scope |

## 8. Key workflows

1. **Delivery / Sales Order / Procurement Pick-up:** Sales Coordinator creates (or drafts) → submit notifies Logistics → Logistics assigns driver/vehicle/assistants → Driver taps `Start transport` (`In Transit`) → Driver uploads JPG/PNG POD photo, enters `Received by`, taps `Complete transport` (`Transport Complete`, stamps `timeOut`, notifies SCs) → **Sales Coordinator** reviews photo & signs off (`Confirm receipt and complete` → **`Delivered`**, AM email sent) → audit trail.
2. **Accounting Collection:** Created by SC/Logistics/Admin → dispatched & executed via Driver → `Transport Complete` → Sales Coordinator sign-off (`Verify collection and complete` → **`Delivered`**, Billing email sent & Logistics notified) → **Logistics** verifies collection once (`Verify Collection`).
3. **RMA (TASS):** TASS creates RMA across 6 slip categories (`TXO` can mark Non-RMA Internal Transfer), edits contacts/items/remarks, runs `DailyHandoffControl` (`Extract Slips (PDF)`, `DRRMMDDYY.xlsx`, `Dispatch to Logistics`) → if `Logistics Transport`, Logistics assigns Driver, Driver or Logistics starts/completes transport → TASS runs `Step 1 of 2 · Physical receipt` (editable Manila Receipt date + remarks; no recipient required) → `Step 2 of 2 · Complete RMA` (editable Completion date + remarks → `Delivered`). Logistics may correct completed RMA transport details; TASS may use Correction mode when needed; Admin stays view-only.
4. **Master Data Addition Requests:** TASS submits Company/Supplier request from **My Requests** (or inline in `RecordCreateForm`) → Admins notified → Admin reviews in **Admin Panel → Addition Requests** (`Approve & Create` atomically creates Company/Supplier, or `Reject` with reason) → TASS sees status badge/details and can **Resubmit** rejected entries.
5. **Access change:** Admin edits module/role access → user session refreshes within 30 seconds or on focus (permission change clears stale caches) → backend enforces immediately on next request.

## 9. Open questions and assumptions

- **TASS & Collection Department scope:** TASS is currently RMA-only and Accounting Collection verification belongs to Logistics. Whether a dedicated Collection Department role should later own verification remains TBD with stakeholders.
- **TASS frozen permission defaults:** `ROLE_DEFAULTS.TASS` keeps `procurement_pickup` and `accounting_collection` entries for V1 migration parity, while `moduleAccessRules.ts` enforces their runtime removal in both LEGACY and V1 modes.
- **SAP & Inventory coupling:** Whether SAP numbers should integrate directly with SAP Business One or whether completed deliveries should deduct SKU Master stock remains out of scope until stakeholder sign-off.
- **Data Sampler retirement & password complexity:** Scheduled for completion prior to final production cutover.
