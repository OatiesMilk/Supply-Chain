# Supply Chain — Claude Project Context

This file is automatically read by Claude when working in this repository.
It provides the context, conventions, and constraints Claude must follow at all times.

---

## Project Overview

**Supply Chain Management System** for Microgenesis. A full-stack internal portal for managing deliveries, RMA/TASS, procurement, accounting collection, sales orders, driver operations, directories, and SKU master data.

## Stack

| Layer | Technology |
| :--- | :--- |
| Frontend | React 19 + TypeScript, Vite 6, TanStack Query, Zustand, Tailwind CSS v4, Lucide, `@floating-ui/react`, Sonner, Recharts |
| Backend | Node.js, Express 4, TypeScript (`tsx`), `helmet`, `express-rate-limit`, `multer`, `sharp`, `mammoth`, `sanitize-html`, `nodemailer`, MSAL/Graph |
| ORM | Prisma 7 (PostgreSQL 16 via `@prisma/adapter-pg`) |
| Auth | JWT in `httpOnly` cookie (`mg_session`), session-bound `X-CSRF-Token` + Origin checks, optional corporate Microsoft Entra ID SSO (pre-approved accounts) |
| Testing | Node built-in test runner (`node:test` via `tsx`) for client and server (including disposable `*.postgres.test.ts`); Playwright E2E in `e2e/` |

## Dev Environment

| Service | Port |
| :--- | :--- |
| Frontend (Vite) | `3000` |
| Backend (Express) | `4000` |

Vite proxies `/api` -> `http://localhost:4000` in development. All live backend API endpoints are mounted strictly under `/api/v1/*` (unversioned `/api/*` requests return JSON `404`).
Root `.env` holds the Docker PostgreSQL settings (`POSTGRES_*`); `server/.env` holds `DATABASE_URL`, `JWT_SECRET` and the other API settings (see `docs/GETTING_STARTED.md`). `NOTION_API_KEY` is only used for the Notion ticketing workflow; no application code reads it.

## Common Commands

```bash
# Run both frontend and backend
npm run dev

# Frontend only / Backend only
npm run dev --workspace=client
npm run dev --workspace=mg-portal-server

# Strict TypeScript checks
npm run lint --workspace=client
npm run lint --workspace=mg-portal-server
npx tsc -p e2e/tsconfig.seeded.json --noEmit

# Builds & Prisma checks
npm run prisma:validate --workspace=mg-portal-server
npm run prisma:generate --workspace=mg-portal-server
npm run build --workspace=client
npm run build --workspace=mg-portal-server

# Unit tests (node:test, not Vitest)
npm run test:client
npm run test:server
npm run test:seeded-db

# End-to-end (Playwright)
npm run e2e
npm run e2e:sc
npm run e2e:logistics
npm run e2e:driver
npm run e2e:integration
npm run e2e:rma

# Prisma migration / Studio / Staff manual DOCX export
cd server && npx prisma migrate dev --name <migration-name>
cd server && npx prisma studio
node scripts/export-user-manual.cjs
```

## Project Structure

```
/
├── client/src/
│   ├── api/                 # API wrapper (index.ts), queryClient, availability, queries/ (TanStack Query hooks)
│   ├── components/          # Shared UI controls (ActionDialog, GlobalSearch, NotificationBell, etc.)
│   ├── features/            # Per-module feature workspaces (deliveries, drivers, masterDataRequests, etc.)
│   ├── hooks/               # Reusable React hooks
│   ├── layouts/             # MainLayout.tsx, Navbar.tsx, Sidebar.tsx, AccountMenu.tsx, AccountSettingsDialog.tsx, accountSettingsAccess.ts
│   ├── pages/               # Top-level page components
│   ├── routes/              # AppRouter.tsx (screen -> page switch), screenRouting.ts (canonical routing)
│   ├── store/               # Zustand stores (authStore.ts, uiStore.ts)
│   ├── types/               # Shared TypeScript types (incl. PERMISSION_SCREENS)
│   ├── utils/               # Lifecycle, permissions, exports, PDF/CSV helpers
│   ├── api.ts               # Re-exports client/src/api/index.ts
│   └── screenRouting.ts     # Re-exports client/src/routes/screenRouting.ts
├── client/tests/            # Client unit/DOM tests matched by test:client
├── server/src/
│   ├── routes/              # 19 Express route files mounted under /api/v1/*
│   ├── middleware/          # 8 files: auth.ts, security.ts, csrf.ts, rateLimits.ts, accessLog.ts, asyncRoute.ts, policyRoute.ts, uploadErrors.ts
│   ├── services/            # 73 service modules (permissions, moduleAccessRules, recordAccess, recordOperations, deliveryLifecycle, mailer, mailProvider, storage, etc.)
│   ├── db.ts                # Prisma client singleton
│   └── mappings.ts          # Role/status/category mappings
└── server/prisma/
    └── schema.prisma        # Database schema (37 models, 3 native enums, 26 migrations)
```

## Roles (RBAC)

```
SALES_COORDINATOR | LOGISTICS | TASS | ADMIN | DRIVER
```

Defined in `server/src/middleware/auth.ts` and enforced alongside canonical policy rules in `server/src/services/permissions.ts`, `moduleAccessRules.ts`, `permissionEvaluator.ts`, `recordAccess.ts`, and `recordOperations.ts`:
```ts
requireRole('ADMIN', 'SALES_COORDINATOR')
```

## Conventions Claude Must Follow

### Backend
- Every **write** route (`POST`, `PATCH`, `PUT`, `DELETE`) must have `requireAuth` + `requireRole(...)` plus applicable resource/screen/action/ownership guards — no exceptions.
- Related multi-model writes and audits use `prisma.$transaction` (interactive `async (tx) => ...` or array form) with row/advisory locks or optimistic version tokens (`edit_version`, `rmaVersion`, `version`) inside the transaction, keeping tx queries single-flight (one `await` at a time).
- New routes must be imported and mounted under `/api/v1/*` in `server/src/index.ts`, using `asyncRoute` / `policyRoute` error wrappers.
- Never touch `dist/` — build artifacts only.

### Frontend
- New screens must be registered in canonical `client/src/routes/screenRouting.ts` (top-level `client/src/screenRouting.ts` re-exports it), `client/src/routes/AppRouter.tsx`, `client/src/layouts/Sidebar.tsx`, `client/src/types/permissions.ts` (`PERMISSION_SCREENS`), and server permission catalogs (`server/src/services/permissions.ts` / `permissionCatalog.ts`).
- Sidebar buttons use `canAccess(screen)` from the effective session snapshot; frontend checks never replace server authorization or role ceilings.
- API calls go through `client/src/api/index.ts` (re-exported by `client/src/api.ts`) or TanStack Query hooks in `client/src/api/queries/`.
- Global UI/auth state lives in Zustand stores in `client/src/store/`; server state lives in TanStack Query.
- TypeScript strict mode is on — all code must pass `tsc --noEmit`.

### Testing
- Client tests run via `client/package.json` glob: `client/tests/*.test.ts`, `client/src/components/__tests__/*.test.ts`, `client/src/utils/__tests__/*.test.ts`, and `client/src/utils/tests/*.test.ts`. Do **not** put tests under `client/src/features/*/__tests__/` or they will not be executed by `npm run test:client`.
- Server `*.postgres.test.ts` suites require a designated disposable `127.0.0.1` PostgreSQL target and must run serially (`--test-concurrency=1`, one file at a time) to prevent shared sequence races.
- Server tests stubbing `mailer` or external providers must blank real provider env vars to empty strings (`''`, not `delete`) via `server/tests/isolateProviderEnv.ts` before dynamically importing `db.ts` or `mailer.ts`.
- Do **not** run `npm run dev` inside tests — servers run on `:3000` / `:4000`.

### Security
- Never expose `JWT_SECRET`, `NOTION_API_KEY`, `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, or any `.env` value in logs or responses.
- JWT tokens stay in `httpOnly` cookies (`mg_session`) — never in `localStorage` or response bodies. Keep session-bound CSRF/origin checks intact.

### Git (from `docs/git-cheat-sheet.md` & `AGENTS.md`)
| Type | Branch pattern |
| :--- | :--- |
| Feature | `feature/<subsystem>-TSK-XX-<description>` |
| Bug fix | `fix/<subsystem>-TSK-XX-<description>` |
| Hotfix | `hotfix/<subsystem>-TSK-XX-<description>` |
| Refactor | `refactor/<subsystem>-TSK-XX-<description>` |
| Docs | `docs/<subsystem>-<description>` (or `docs/<description>`) |
| Chore | `chore/<description>` |

Commit format: `<type>(<subsystem>): <message> (TSK-XX)`

Subsystems: `client`, `server`, `api`, `db`, `admin`

- **Automated shipping (`ship-pr`):** After implementing and verifying a fix or feature, follow `.agents/skills/ship-pr/SKILL.md` — create a new branch off `origin/dev`, stage only the task's files, commit, push, open a PR targeting `dev`, and run `gh pr merge --auto --squash --delete-branch` (never push directly to `dev`/`staging`/`main`, and never pass `--admin`).
- **No AI attribution:** Never add `Co-Authored-By:` trailers or `Generated with ...` footers to commit messages or PR descriptions (`.claude/settings.json` and `.githooks/commit-msg` enforce this).

## Notion Ticketing

Tickets use the `TSK-XX` prefix. The API key is in `.env` as `NOTION_API_KEY`.
Tickets database ID: `3e4df087-849c-80e8-96fb-fd136a743e8b`

## What NOT to Do

- Do not weaken or remove `requireAuth` / `requireRole` / action/resource guards.
- Do not modify `schema.prisma` without running `npx prisma migrate dev`.
- Do not refactor code outside the scope of the requested task.
- Do not create new frontend modules without registering them in `routes/screenRouting.ts`, `AppRouter.tsx`, `Sidebar.tsx`, and permission catalogs.
- Do not run `npm run dev` in tests or scripts.
- Do not write to or commit `dist/`.
- Do not commit `.env*`.
