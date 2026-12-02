# Microgenesis Supply Chain Portal

> Last verified: 2026-12-01 against commit `decfe04` (`dev`).
>
> **Taking over the project?** Start with the **[Intern Handover & Onboarding Guide](./docs/HANDOVER.md)**.

An internal, full-stack Supply Chain Management portal that replaces legacy SharePoint-based trackers. It unifies deliveries, RMA/TASS, procurement pick-ups, accounting collections, sales orders, driver operations and SKU master data in one role-controlled source of truth.

## Overview

The portal provides role-based tracking from record creation through dispatch, field proof of delivery, Sales transport sign-off and Logistics collection verification, with an audit trail on every change.

### Key Features
- **Operational records:** Deliveries, RMA, Accounting Collection, Procurement Pick-up and Sales Orders in one model (`DeliveryRecord`), with Draft, Scheduled, In Transit, Transport Complete, Pending, On-Hold, Rescheduled and Delivered states enforced on the server, plus human-readable `{PREFIX}-{YY}-{NNNNN}` record numbers and TASS RMA slip auto-referencing (`POS/RTC/RTS/ARD/RR/TXO` and `TXO` Non-RMA Internal Transfers).
- **Dispatch, field execution & sign-off:** Driver Manager, Driver Board, Delivery Calendar and a mobile-first Driver dashboard (`Start transport` / `Complete transport`) with server-stamped Time In/Out, verified JPG/PNG proof-of-delivery photos, Sales Coordinator transport verification sign-off (`Transport Complete` → `Delivered`), Logistics collection verification, and two-step TASS RMA receipt/completion + Daily Handoff (`Dispatch to Logistics`).
- **Role-based access control:** Sales Coordinator, Logistics, TASS (RMA-only), Admin (view-only on operational deliveries/RMA/pick-up/sales orders) and Driver roles, supporting both `LEGACY` (default) and `V1` (`PERMISSION_MODE`) action-level permissions with server-enforced immutable role ceilings.
- **Directories, addition requests & SKU Master:** Multi-SAP and multi-Account-Manager Companies, Customers, multi-category Suppliers, Drivers, Account Managers, TASS-to-Admin **My Requests** addition workflow, Admin-managed user Digital Signatures (`UserSignature` for RMA slips), and an Admin-managed SKU catalog with stock ledger.
- **Dashboards, reports and exports:** Role-specific dashboards with actionable work queues, Transaction Center, Reports, and CSV/Excel/PDF/Word exports (including portrait RMA client slips and `DRRMMDDYY.xlsx` daily route slips).
- **Notifications:** In-app bell, explicit mail provider selection (`MAIL_PROVIDER` = `auto | graph | smtp | mock`) with secret-safe Graph/SMTP diagnostics, UI Output Actions, daily TASS→Logistics dispatch emails, and scheduled 4 PM / 6 PM / weekly jobs.

## Tech Stack
- **Frontend:** React 19, TypeScript, Vite 6, Tailwind CSS v4, TanStack Query, Zustand, Recharts, Lucide, `@floating-ui/react`, Sonner
- **Backend:** Node.js, Express 4, TypeScript (`tsx`), `helmet`, `express-rate-limit`, `sharp`, `mammoth`, `sanitize-html`
- **Database:** PostgreSQL 16, Prisma 7 ORM (`@prisma/adapter-pg`)
- **Authentication:** JWT in an `httpOnly` cookie (`mg_session`) with session-bound `X-CSRF-Token` + Origin checks, plus optional Microsoft Entra ID (Azure AD) SSO (pre-approved accounts only)
- **Storage:** Local disk (development) or private Supabase Storage (staging/production) for POD files and user digital signatures, backed by a durable `PodStorageDeletion` cleanup outbox
- **Testing & CI:** Node's built-in test runner (`node:test` via `tsx`) including disposable PostgreSQL race tests, Playwright E2E suite, and GitHub Actions CI
- **Hosting:** Render (Express API), Cloudflare Pages/Worker (frontend), Docker Compose (local PostgreSQL)
- **Monorepo:** npm workspaces (`client/` and `server/`)

## Quick Start

```bash
npm install
cp .env.example .env && cp server/.env.example server/.env
docker compose up -d
cd server && npx prisma generate && npx prisma migrate deploy && cd ..
npm run dev
```

Frontend: <http://localhost:3000> · API: <http://localhost:4000>. Demo seeding is intentionally omitted from this short sequence because it requires explicit disposable-local-database safeguards. Follow the [Getting Started guide](./docs/GETTING_STARTED.md) for guarded seed setup, Windows PowerShell, accounts, tests and troubleshooting.

## Documentation

- [Intern Handover & Onboarding Guide](./docs/HANDOVER.md): canonical entry point for incoming interns, release status, access transfer checklist, deferred decisions and onboarding checklist.
- [User Operating Manuals](./docs/USER_MANUALS.md) ([staff Word manual](./docs/USER_MANUALS.docx)): role-by-role workflows, limits and known limitations synced with `dev`.
- [Features Inventory](./docs/FEATURES_INVENTORY.md): code-grounded catalogue of modules, UI components, routes and permissions.
- [Dashboard Metrics & Filter Parity](./docs/DASHBOARD_METRICS.md): role tiles, work-queue definitions and Asia/Manila `Completed today` rules.
- [Unified Deployment Runbook](./docs/DEPLOYMENT.md): Cloudflare Pages, Render API, database/storage, SSO/mail, API v1 cutover, verification and rollback.
- [Staging Configuration](./docs/STAGING_CONFIGURATION.md), [Cloudflare Deployment](./docs/CLOUDFLARE_DEPLOYMENT.md), [API v1 Migration](./docs/API_V1_MIGRATION.md): hosted staging, Worker proxy and v1 contract details.
- [Getting Started](./docs/GETTING_STARTED.md): local setup, database, seeds, tests and troubleshooting.
- [System Architecture](./docs/SYSTEM_ARCHITECTURE.md): stack, components, auth, data model, lifecycle and security posture.
- [Business Requirements](./docs/BUSINESS_REQUIREMENTS.md): what the system does, by module and role, with status and open questions.
- [API Contract](./docs/API_CONTRACT.md): all `/api/v1/*` routes, guards and payloads.
- [Module Access](./docs/MODULE_ACCESS.md): role defaults, immutable ceilings and per-user access rules (`LEGACY` and `V1`).
- [Admin Master Data](./docs/ADMIN_MASTER_DATA.md) & [Sales Transport Sign-Off](./docs/SALES_TRANSPORT_SIGNOFF.md): directory governance and two-step transport verification specifications.
- [Git Cheat Sheet](./docs/git-cheat-sheet.md) & [AI Context](./docs/AI_CONTEXT.md): branching, PR workflow, commit hooks and historical audit index.
- [Don't Break This](./DONT_BREAK_THIS.md): fragile areas and invariants to read before changing code.
- [Driver demo seed](./docs/driver-demo-seed.md), [Historical driver import](./server/prisma/DRIVER_IMPORT.md), [Teams tab app](./teams/README.md), [Staging seed](./docs/staging-seed.md), [Archive](./docs/archive).
