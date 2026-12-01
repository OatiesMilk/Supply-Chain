# System Architecture: Microgenesis Supply Chain Portal

> Last verified: **2026-12-01** against commit `decfe04` (`dev`).
> The code is the source of truth. Companion documents: [Intern Handover](./HANDOVER.md), [Business Requirements](./BUSINESS_REQUIREMENTS.md), [API Contract](./API_CONTRACT.md), [Module Access](./MODULE_ACCESS.md), [`DONT_BREAK_THIS.md`](../DONT_BREAK_THIS.md), [Unified Deployment Runbook](./DEPLOYMENT.md).

## 1. System overview

**System:** Microgenesis Supply Chain Portal, an internal portal that replaces legacy SharePoint trackers.
**Purpose:** one source of truth for deliveries, RMA/TASS workflows, procurement pick-ups, accounting collections, sales orders, driver operations, directories, TASS-to-Admin addition requests, digital signatures, and SKU master data.
**Roles:** `SALES_COORDINATOR`, `LOGISTICS`, `TASS`, `ADMIN`, `DRIVER`.
**Style:** modular monolith in an npm-workspaces monorepo (`client/`, `server/`), one PostgreSQL database.

## 2. Technology stack

| Layer | Technology |
| :--- | :--- |
| Frontend | React 19, TypeScript, Vite 6, Tailwind CSS v4, TanStack Query 5, Zustand 5, Recharts 3, Lucide, `@floating-ui/react`, `@fontsource/inter`, Sonner (toasts); exports & previews via `exceljs`, `xlsx`, `jspdf`/`jspdf-autotable`, `docx`, `docx-preview` |
| Backend | Node.js, Express 4, TypeScript (`tsx`), `helmet`, `express-rate-limit`, `morgan`, `multer`, `sharp` (POD & signature image validation/re-encoding), `mammoth` + `sanitize-html` (DOCX preview), `nodemailer`, `@azure/identity` / MSAL / Microsoft Graph. Request bodies are validated directly in route handlers and services (`zod` and `swagger-*` remain unused dependencies) |
| Database | PostgreSQL 16, Prisma 7 (`@prisma/adapter-pg`) — 37 models, 3 native enums, 26 committed migrations |
| Auth & Security | bcrypt-hashed passwords, 8 h JWT in `httpOnly` cookie (`mg_session`), session-bound `X-CSRF-Token` + Origin checks, `helmet` CSP/COOP headers, route-tiered rate limiters, optional `REQUIRE_PROXY_SECRET`, optional corporate Microsoft Entra ID SSO |
| File storage | Local disk (`server/uploads/pod`, `server/uploads/signatures`) in development, private Supabase Storage in staging/production (`POD_STORAGE_PROVIDER` / `SIGNATURE_STORAGE_PROVIDER`), backed by quarantine temp dirs and the durable `PodStorageDeletion` outbox |
| Email | Configurable via `MAIL_PROVIDER` (`auto \| graph \| smtp \| mock`, default `auto`), with secret-safe readiness/config diagnostics in `mailProvider.ts` |
| Tests & CI | `node:test` via `tsx` (97 server test files incl. 15 real PostgreSQL `*.postgres.test.ts` suites; 110 client unit/DOM test files), Playwright E2E suite in `e2e/`. GitHub Actions CI (`.github/workflows/ci.yml`) enforces `worker.js` parity, Prisma validate/generate, TypeScript lint & builds, both unit suites, and full Playwright E2E against PostgreSQL 16 |
| Hosting | Express API on Render (`render.yaml`), frontend on Cloudflare Pages Advanced Mode (`client/public/_worker.js` mirrored byte-for-byte from root `worker.js`; standalone Worker option via `wrangler.json`), Docker Compose for local PostgreSQL |
| Not present | External distributed cache (Redis) or multi-instance background job queue (rate-limit counters and cron-style timers currently run in-process) |

## 3. Context and deployment

```mermaid
flowchart TD
    User([Sales Coordinator / Logistics / TASS / Admin])
    Driver([Driver, mobile])

    subgraph Cloudflare
        Worker[Pages Worker _worker.js\nserves client/dist + SPA fallback\nproxies /api/v1/* + proxy secret]
    end

    subgraph Render
        API[Express API\nNode.js, port 4000\nbackground jobs + cleanup outbox]
        Disk[(Persistent disk /data)]
    end

    DB[(PostgreSQL)]
    Storage[(Private Supabase Storage\nPOD & signature files)]
    Mail[Microsoft Graph / SMTP]
    SSO[Microsoft Entra ID]

    User --> Worker
    Driver --> Worker
    Worker -->|/api/v1/*| API
    API --> DB
    API --> Storage
    API --> Mail
    API --> SSO
    API --- Disk
```

In local development the Vite dev server (port `3000`) proxies `/api` to Express (port `4000`), so cookies and CSRF checks remain same-origin. All active backend routes are mounted under `/api/v1/*`; unversioned `/api/*` requests return JSON `404` without hitting SPA fallback. In production/staging, Cloudflare Pages Advanced Mode serves `client/dist` via `_worker.js` (mirrored from `worker.js`), injects `x-mg-proxy-secret` and `x-mg-client-ip`, returns `503` if `API_BASE_URL` is unset, `502` on upstream fetch failure, and JSON `404` for retired `/api/*` paths. See [Unified Deployment Runbook](./DEPLOYMENT.md) and [Cloudflare Deployment](./CLOUDFLARE_DEPLOYMENT.md).

Deployment blueprint (`render.yaml`): `healthCheckPath: /api/v1/health`, `buildCommand: npm install --include=dev && npx prisma generate && npm run build`, `startCommand: npx prisma migrate deploy && npm run start`. The seed is **not** run on deploy. Public `GET /api/v1/health` checks database reachability and required production env vars, returning `200 {"ok":true}` or `503 {"ok":false}` with `Cache-Control: no-store`. Detailed deployment and integration diagnostics require authenticated Admin access (`/api/v1/admin/deployment-status`, `/api/v1/admin/integration-status`). `RENDER_EXTERNAL_URL` enables a 10-minute self-ping.

## 4. Frontend (`client/src`)

```text
client/src
├── App.tsx            Session bootstrap, server-availability gate, 30 s permission refresh, Sonner <Toaster> (bottom-right)
├── routes/            AppRouter.tsx (screen -> page switch), screenRouting.ts (category <-> screen keys, URL sync)
├── layouts/           MainLayout.tsx, Navbar.tsx, Sidebar.tsx, AccountMenu.tsx, AccountSettingsDialog.tsx
├── pages/             Thin top-level page components (one per screen, incl. MyRequestsPage.tsx)
├── features/          accounting, admin, auth, customers, dashboard, deliveries, drivers, inventory,
│                      masterDataRequests, suppliers, transactions
├── api/               fetch wrapper (index.ts, X-CSRF-Token handling), permissionRuntime.ts,
│                      queryClient.ts, availability.ts, queries/ (TanStack Query hooks)
├── store/             authStore.ts, uiStore.ts (Zustand)
├── hooks/, utils/, types/, components/
```

- **Navigation:** URL path maps to screen keys (`/deliveries`, `/rma`, `/my-requests`, `/driver_board`, etc.). `AppRouter.tsx` renders the active screen; `syncAuthenticatedRoute` remaps legacy aliases and falls back to an allowed screen (`/` / `/no-access` when none are granted).
- **Permissions:** the client never invents defaults. It receives the session snapshot (`effectiveScreens`, `activeMode`, `capabilities`, `decisions`, `permissionVersion`) from `POST /api/v1/auth/login` and `GET /api/v1/auth/me` and derives the TASS-only `my_requests` screen via `client/src/utils/permissions.ts`. Snapshots refresh every 30 s, on window focus/reconnect, and after `401`/`403`; a changed `permissionVersion` invalidates the query cache.
- **Drivers:** the `DRIVER` role gets a standalone mobile dashboard (`driver_dashboard`) with no sidebar.
- **Screens (sidebar):** Top links (`Main`, `Dashboard`), `Operations` (`Deliveries`, `RMA`, `Accounting Collection`, `Procurement Pick-up`, `Sales Orders`), `Fleet & Activity` (`Delivery Calendar`, `Drivers` [`View`/`Board`/`Manager`], `Transaction Center`), `Master Data` (`Customers`, `Suppliers`, `My Requests` [TASS-only with pending count badge], `AM Directory`, `SKU Master` [`inventory`]), and `Reports & Admin` (`Reports` [`statistical_reports`], `Admin Panel`, plus `Data Sampler` strictly in local dev/test builds).
- **Retired / hidden screens:** Status History was removed (`TSK-103`). `WarehousesView.tsx` and `WarehouseWorkspace.tsx` remain in `features/inventory/` deliberately unrouted. `Data Sampler` is stripped from staging/production frontend builds and returns `404` on the API outside local dev/test.

## 5. Backend (`server/src`)

```text
server/src
├── index.ts           Express app, /api/v1/* mounting, scheduled notifications, startup & 60 s cleanup loops
├── db.ts              Prisma client singleton (Pg adapter + dotenv)
├── mappings.ts        UI <-> DB category/status mappings, record serializer
├── areaHierarchy.ts   Area/Subregion hierarchy for driver coverage matching
├── middleware/        auth.ts (requireAuth, requireRole, requireResource, requireScreen, requireAction),
│                      security.ts (helmet CSP/COOP, non-v1 404 gate, requireProxySecret, origin/CSRF, rate limits),
│                      csrf.ts, rateLimits.ts, accessLog.ts (query redaction), asyncRoute.ts, policyRoute.ts, uploadErrors.ts
├── routes/            19 files under /api/v1/: health, auth, records, rmaDispatch, companies, accountManagers,
│                      customers, suppliers, masterDataRequests, users, drivers, dashboard, admin, skus,
│                      transactions, notifications, reports, data-sampler, dev
└── services/          73 modules covering RBAC/V1 evaluator, moduleAccessRules, recordAccess, recordOperations,
                       deliveryLifecycle, rma* workflows, driver* matching, masterDataRequests, mailProvider,
                       mailer, podStorage, podDeletionCleanup, signatureStorage, signatureDeletionCleanup,
                       dispatchUpload, sso*, scheduledNotifications, scopedSummaries, audit, recordIds, dailyStatusSnapshot
```

### Request flow

```mermaid
sequenceDiagram
    participant C as Client / Pages Worker
    participant S as Security Middleware
    participant A as Auth & Policy Guards
    participant R as Route Handler & Services
    participant P as Prisma / PostgreSQL

    C->>S: HTTP /api/v1/... (mg_session + X-CSRF-Token on writes)
    S->>S: cors, accessLog, helmet, v1 gate, requireProxySecret, rateLimits, Origin/CSRF
    S->>A: requireAuth reloads active account & permissions from DB
    A->>A: requireResource / requireScreen / requireAction / requireRole / recordOperations
    A->>R: authorized request
    R->>P: single-flight prisma.$transaction + row/advisory locks & version checks
    P-->>C: JSON response (or private binary stream / 204)
```

## 6. Authentication and authorization

1. `POST /api/v1/auth/login` verifies the bcrypt password hash, signs an 8-hour JWT in the `httpOnly` cookie `mg_session` (`sameSite=lax` in dev, `sameSite=none` + `secure` in production), and returns a session-bound `X-CSRF-Token` response header (writes require both allowed `Origin`/`Referer` and matching `X-CSRF-Token`). Production startup throws if `JWT_SECRET` is missing.
2. **Optional Microsoft Entra ID SSO:** `POST /api/v1/auth/microsoft`, `GET /api/v1/auth/microsoft/callback`, `GET /api/v1/auth/microsoft/status`. Uses an explicit corporate `AZURE_TENANT_ID` GUID, DB-backed single-use `OAuthLoginState` + `mg_sso_state` cookie, and `prompt: 'select_account'`. **Auto-provisioning and email auto-linking are disabled**: only an existing, active, Admin-preapproved portal user matching `microsoftOid` (`microsoftApprovedAt != null`) may sign in via SSO (`ssoIdentity.ts`). Live tenant setup is deferred pending Microgenesis IT credentials.
3. **Every authenticated request reloads the user and effective permissions from the database**, so deactivating an account or revoking access takes effect immediately.
4. Authorization is layered across both `PERMISSION_MODE=LEGACY` (default) and `PERMISSION_MODE=V1`:
   - `requireResource` / `requireScreen` / `requireAction` + `permissionEvaluator.ts`: enforces granted screens, role policies (`RolePolicy`), and per-user `ALLOW`/`DENY` overrides (`UserPermissionOverride`).
   - `moduleAccessRules.ts`: immutable role ceilings enforced in **both** modes (TASS is strictly RMA-only with zero Accounting Collection or Procurement Pick-up access; Admin is view-only on Deliveries, RMA, Procurement Pick-up, and Sales Orders; Logistics owns Accounting Collection verification; Sales Coordinator owns non-RMA transport verification sign-off and is sole creator of Deliveries, Procurement Pick-up, and Sales Orders).
   - `recordAccess.ts`, `recordOperations.ts`, `deliveryLifecycle.ts`: category filters, Driver profile ownership (`driverId`), RMA workflow capabilities (`rmaDispatch.ts`), optimistic concurrency tokens (`expected_edit_version` / `expected_version`), and future-dated Driver run locks.

## 7. Data model

All 5 operational categories (`DELIVERY | RMA | ACCOUNTING_COLLECTION | PROCUREMENT_PICKUP | SALES_ORDERS`) share `DeliveryRecord` (`server/prisma/schema.prisma`, **37 models**, **3 native PostgreSQL enums** `PermissionEffect`, `PermissionScope`, `PermissionAction`, **26 committed migrations**, latest **`20261125180000_master_data_addition_requests`**).

```mermaid
erDiagram
    User ||--o{ UserPermission : has
    User ||--o{ UserPermissionOverride : overrides
    User ||--o| UserSignature : signs
    User ||--o| Driver : "linked login"
    User ||--o{ MasterDataAdditionRequest : requests
    Company ||--o{ CompanySapNumber : sapNumbers
    Company ||--o{ CompanyAccountManager : assignedAMs
    AccountManager ||--o{ CompanyAccountManager : handles
    Company ||--o{ DeliveryRecord : has
    Driver ||--o{ DeliveryRecord : "assigned (driverId)"
    DeliveryRecord ||--o{ LineItem : contains
    DeliveryRecord ||--o{ RmaContact : contacts
    DeliveryRecord ||--o{ PodAttachment : proof
    DeliveryRecord ||--o{ RmaLogisticsDispatch : dispatchedIn
    DeliveryRecord ||--o{ DeliveryRecord : "collection link"
    Product ||--o| InventoryItem : stock
    Product ||--o{ InventoryTransaction : ledger
```

Key model groups in `schema.prisma`:
- **Identity, Auth & Permissions:** `User`, `OAuthLoginState`, `UserPermission`, `PermissionDefinition`, `RolePolicy`, `RolePermission`, `UserPermissionOverride`, `PermissionConversion`, `PermissionQuarantine`, `UserSignature`.
- **Master Data & Directories:** `Driver`, `Company`, `CompanySapNumber`, `CompanyAccountManager`, `AccountManager`, `Customer`, `Supplier`, `SupplierCategory`, `SupplierCategoryAssignment`, `MasterDataAdditionRequest`, `Product`, `InventoryItem`, `InventoryTransaction`.
- **Operations & RMA Dispatch:** `DeliveryRecord` (UUID `id`, trigger-assigned `recordNo` via `RecordSequence`, `submittedAt`, `editVersion`, `rmaReference` via `RmaReferenceSequence`, `rmaType`, `isInternalTransfer`, `caseNumber`, `serviceSlipNo`, `clientRemarks`, `internalLogisticsRemarks`, `rmaMovement`, `rmaTransport*`, `rmaReceived*`, `rmaCompletedAt`, `rmaVersion`, Sales sign-off `completionSignedOffBy/At`, `completionRemarks`, `completionReviewedPhotoId`, collection verification fields; **14 indexes**), `LineItem` (extended for RMA serial/repair/statusTag fields), `RmaContact`, `PodAttachment`, `RmaLogisticsDispatch`, `PodStorageDeletion`.
- **Audit, Communication & Reporting:** `Comment`, `RemarkLog`, `AuditLog`, `Notification`, `NotificationLog` (`SENT | FAILED | MOCKED | SKIPPED`), `DailyStatusSnapshot`.

## 8. Operational lifecycles

1. **Ordinary & Collection Runs (`DELIVERY`, `ACCOUNTING_COLLECTION`, `PROCUREMENT_PICKUP`, `SALES_ORDERS`):**
   `Draft -> Scheduled -> In Transit -> Transport Complete -> Delivered` (with `Pending`, `On-Hold`, `Rescheduled` branches in `deliveryLifecycle.ts`).
   - `In Transit` requires assigned driver + Time In (`Start transport` for Driver, optional note).
   - Completing transport (`Complete transport` with verified JPG/PNG POD photo, recipient, and remarks) stamps `timeOut` and transitions to **`Transport Complete`** (`TRANSPORT_COMPLETE`).
   - Final **`Delivered`** (`ACCOMPLISHED`) requires **Sales Coordinator Transport Verification Sign-Off** (`PATCH /api/v1/records/:id/complete` with `reviewed_photo_id`, `remarks`, `expected_edit_version`). For `ACCOUNTING_COLLECTION`, Sales sign-off notifies **Logistics** for one-time collection verification (`PATCH /api/v1/records/:id/verify-collection`).
2. **RMA Lifecycle (`RMA` — TASS-owned):**
   - TASS creates drafts or active RMAs across 6 slip categories (`POS`, `RTC`, `RTS`, `ARD`, `RR`, `TXO`), with `TXO` supporting Non-RMA Internal Transfers (`isInternalTransfer`). Auto-reference `<PREFIX><MMDDYY>-<NN>` is generated server-side.
   - Movement methods: `LOGISTICS_TRANSPORT` (Logistics assigns Driver -> Driver or Logistics starts/completes RMA transport -> Logistics can correct completed transport details via `PATCH /api/v1/records/:id/rma-transport-correction`), `SUPPLIER_DELIVERY_PICKUP`, or `INTERNAL_PRINTING` (daily printing handoff via `DailyHandoffControl` -> `POST /api/v1/records/rma-logistics-dispatch`).
   - TASS confirms physical receipt (`POST /api/v1/records/:id/rma-receipt`, editable Manila Receipt date + remarks, `recipient` optional) and completes the RMA (`PATCH /api/v1/records/:id/status`, editable Completion date + remarks).
3. **Draft rules:** Submit / Return-to-Draft is restricted by category (`SALES_COORDINATOR` for deliveries/PUP/SO; `TASS` for RMA; `LOGISTICS`/`ADMIN` for Accounting Collection) before transport start/receipt. Record deletion (`DELETE /api/v1/records/:id`) returns `403` for all roles.

## 9. Integrations and background jobs

- **Mailer (`mailProvider.ts` & `mailer.ts`):** explicit `MAIL_PROVIDER` selector (`auto | graph | smtp | mock`) with secret-safe readiness reporting (`GET /api/v1/admin/integration-status`).
- **Notifications & Output Actions:** In-app bell alerts (`inAppNotify`) trigger on record submissions, driver assignment, Transport Complete (to SCs), SC sign-off (to Logistics for collections, plus AM/Billing email via `notify.ts`), TASS RMA dispatch/receipt/completion, and `MasterDataAdditionRequest` lifecycle events. UI Output Actions (`client/src/outputActions.ts`) invoke real `POST /api/v1/notifications/send-email` and real `exportRecordOutputPDF`.
- **In-process background tasks (`server/src/index.ts`):**
  - Boot-time: `saveDailyStatusSnapshot()`, stale temp quarantine sweeps for POD (`removeStaleUploads`), signatures (`removeStaleSignatureUploads`), and dispatches (`removeStaleDispatchUploads`).
  - 60-second durable cleanup intervals (batch 25): `startPodDeletionCleanup()` and `startSignatureDeletionCleanup()` draining `PodStorageDeletion`.
  - Scheduled notifications (`Asia/Manila` clock): daily 4 PM AM reminders (`notify4PM`), 6 PM snapshot/alerts (`notify6PM`), Monday 8 AM weekly report (`notifyWeeklyReport`).
  - Self-ping: 10-minute `RENDER_EXTERNAL_URL` ping to `/api/v1/health`.
- **Microsoft Teams:** `teams/` holds a tab-app manifest and packaging script (SSO within an embedded Teams tab remains unverified pending IT tenant rollout).

## 10. Testing

- **Server (`npm run test:server`):** 97 files in `server/tests/*.test.ts`, including 15 `*.postgres.test.ts` real-PostgreSQL race/rollback suites (run serially with `--test-concurrency=1` against a disposable `127.0.0.1` target; provider tests blank env vars via `isolateProviderEnv.ts`).
- **Client (`npm run test:client`):** 110 test files across `client/tests/*.test.ts`, `client/src/components/__tests__/*.test.ts`, `client/src/utils/__tests__/*.test.ts`, and `client/src/utils/tests/*.test.ts`.
- **E2E (Playwright in `e2e/`):** Full role specs (`e2e:sc`, `e2e:logistics`, `e2e:driver`, `e2e:integration`, `e2e:rma`) plus permission & seeded specs (`e2e/seeded/*.spec.ts`). GitHub Actions CI runs `quality-gate` and `e2e-tests` on every PR.

## 11. Security posture

Implemented controls across Express and Cloudflare Worker: `httpOnly` `mg_session` JWT cookie, per-request DB account/permission reload, `PERMISSION_MODE` + immutable `moduleAccessRules` ceilings, `helmet` CSP/COOP headers, session-bound `X-CSRF-Token` + Origin validation on writes (`POST/PUT/PATCH/DELETE`), route-tiered `express-rate-limit` (`api`, `loginPerIp`, `loginPerAccount`, `microsoftAuth`, `mail`, `upload`), optional `REQUIRE_PROXY_SECRET`, `accessLog` query redaction, magic-byte + `sharp` image verification and upload quarantine/quotas, Data Sampler `404` outside local dev/test, and fail-closed disposable-DB seed guards.

Remaining operational caveats: in-process rate-limit counters and scheduled timers are single-instance (coordinate before scaling Express horizontally), `deliveryDate` remains a Manila `YYYY-MM-DD` string, CI currently runs on Node 20 (EOL), and localhost tunnel detection during disposable-DB seeding relies on operator verification.

## 12. Known documentation limits

> ⚠️ UNVERIFIED: Microsoft SSO and Graph Mail in a live Microgenesis tenant were verified only with local stubs/mocks pending corporate Azure credentials.
> ⚠️ UNVERIFIED: Live Render, Cloudflare, and Supabase dashboard configurations are documented from repo configuration/templates; always inspect `GET /api/v1/admin/deployment-status` and hosted dashboards directly during releases.
