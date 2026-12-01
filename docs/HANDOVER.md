# Intern Handover & Onboarding Guide — Microgenesis Supply Chain Portal

> Last verified: **2026-12-01** against `dev` commit `decfe04`.

This is the starting point for incoming interns taking over the Microgenesis Supply Chain Portal. Read this page first, then use the canonical references linked below. Historical dated audits and archive files are preserved for context only and must **not** override the canonical docs or current source code.

---

## 1. Current System & Release Snapshot

| Item | State as of 2026-12-01 | Notes |
| :--- | :--- | :--- |
| **Repository** | `https://github.com/OatiesMilk/Supply-Chain.git` | npm workspaces (`client/`, `server/`) + Playwright suite (`e2e/`) |
| **`dev` branch** | `decfe04` | Includes TSK / Track A+B RMA workflows, Sales transport sign-off, Logistics collection verification, TASS `My Requests`, wide 2-column addition modals, User Digital Signatures, security/rate-limit hardening |
| **`staging` branch** | `604eaea` (PR `#380`) | Promotes PRs `#376`–`#379` from `dev`; ready for staging UAT review |
| **`main` branch** | `c2a924f` (PR `#375`) | Production release branch |
| **Database schema** | 37 Prisma models, 3 native enums, 26 migrations | Latest migration: `20261125180000_master_data_addition_requests` |
| **Express API** | 113 routes across 19 route files | Strict `/api/v1/*` prefix (non-v1 `/api/*` returns JSON 404) |
| **Pages / Worker** | `worker.js` == `client/public/_worker.js` | Checked by CI (`cmp --silent`) on every PR |

---

## 2. Which Docs to Read First (Canonical Map)

There are many dated audit files in `docs/` and `docs/archive/`. Start with these **canonical living docs** only:

1. **[Local Setup & Troubleshooting](./GETTING_STARTED.md)** — Node, Docker PostgreSQL (`127.0.0.1:5433`), `.env` files, guarded local `_sandbox` / `_test` seeding, and test commands.
2. **[Don't Break This](../DONT_BREAK_THIS.md)** — Critical architectural guardrails (single `DeliveryRecord` table, server+client permissions, real Output Actions, `MAIL_PROVIDER`, Prisma migrations, seed safety, TASS RMA-only rules, shelved `Warehouses` views, UUID + `RecordSequence` IDs, private POD/signature storage).
3. **[Business Requirements](./BUSINESS_REQUIREMENTS.md)** — Functional scope, all 5 roles, lifecycles (`Transport Complete` -> Sales sign-off -> `Delivered`; TASS RMA receipt/completion), directories, notifications, and open stakeholder questions.
4. **[Staff Operating Manuals](./USER_MANUALS.md)** ([Word edition](./USER_MANUALS.docx)) — Step-by-step UI guide for Sales Coordinator, Logistics, Driver, TASS, and Admin.
5. **[System Architecture](./SYSTEM_ARCHITECTURE.md)** & **[Unified Deployment Runbook](./DEPLOYMENT.md)** — Stack, middleware/security, Cloudflare Pages + Render API + Supabase Storage, SSO/Mail, and rollback. *(Plus [Staging Configuration](./STAGING_CONFIGURATION.md) and [Cloudflare Deployment](./CLOUDFLARE_DEPLOYMENT.md).)*
6. **[API Contract](./API_CONTRACT.md)** & **[Module Access](./MODULE_ACCESS.md)** — All 113 `/api/v1/*` endpoints, guards, payload/attachment rules, role defaults, and `LEGACY` vs. `V1` modes.
7. **[Git Cheat Sheet](./git-cheat-sheet.md)** & **[AI Agent Rules](../AGENTS.md)** / **[Claude Context](../CLAUDE.md)** — Branch naming, `.githooks/commit-msg`, zero-AI-attribution rule, and PR workflow.

> [!NOTE]
> Files matching `*_2026-*.md`, `DOCS_SYNC_REPORT.md`, `PROJECT_ISSUES_REPORT.md`, `SECURITY_AUDIT_REPORT.md`, `docs/plans/`, `docs/qa-handoff/`, and `docs/archive/` are **point-in-time snapshots**. Always verify claims against the canonical docs above and current source code.

---

## 3. Infrastructure & Access Handover Checklist (External Accounts)

Never store passwords, tokens, API keys, or connection strings in Git. During handover, confirm your team and at least one **Microgenesis supervisor / IT owner** have active access to every external service below, and revoke personal tokens tied to outgoing interns:

| Service | What Must Be Transferred / Verified | Where Docs Live |
| :--- | :--- | :--- |
| **GitHub** (`OatiesMilk/Supply-Chain`) | Maintainer/Admin access, GitHub Actions (`ci.yml`), branch rulesets (`CI Check (dev)` and `CI Check (staging & main)`), repo secrets | [Git Cheat Sheet](./git-cheat-sheet.md) |
| **Cloudflare Pages / Workers** | Access to staging & production projects, connected Git branches (`staging`, `main`), runtime vars (`API_BASE_URL`, `PROXY_SHARED_SECRET`), build vars (`VITE_SHOW_DEMO_ACCOUNTS=false`) | [Cloudflare Deployment](./CLOUDFLARE_DEPLOYMENT.md) |
| **Render** | Access to staging & production Express API services, all live runtime env vars (note [render.yaml](../render.yaml) intentionally omits secrets and storage provider flags), `/api/v1/health` check | [Deployment Runbook](./DEPLOYMENT.md#3-configure-each-environment-layer) |
| **Supabase** | Staging & production projects, PostgreSQL connection strings (`DATABASE_URL`), server-only `SUPABASE_SERVICE_ROLE_KEY`, private POD & signature buckets, backup/restore procedure | [Staging Configuration](./STAGING_CONFIGURATION.md) |
| **Notion** | Workspace access to the `TSK-XX` Tickets database (ID `3e4df087-849c-80e8-96fb-fd136a743e8b`), rotation of `NOTION_API_KEY` in local `.env` | [AGENTS.md](../AGENTS.md#notion-ticketing) |
| **Microsoft Entra ID & Mail** | Clarify status with Microgenesis IT: corporate `AZURE_TENANT_ID`, client app registration (`Mail.Send` admin consent), redirect URI `<APP_URL>/api/v1/auth/microsoft/callback`, and `SMTP_*` / `BILLING_NOTIFICATION_USER_EMAIL` | [Staging Configuration](./STAGING_CONFIGURATION.md#api-settings) |

---

## 4. Quick Local Setup & Verification Reference

1. Install dependencies from the repo root (never run `npm install` separately inside `server/`):
   ```powershell
   git clone https://github.com/OatiesMilk/Supply-Chain.git
   cd Supply-Chain
   git config core.hooksPath .githooks
   npm install
   Copy-Item .env.example .env
   Copy-Item server/.env.example server/.env
   ```
2. Start PostgreSQL (`127.0.0.1:5433`), generate Prisma Client, and run committed migrations:
   ```powershell
   docker compose up -d
   cd server
   npx prisma generate
   npx prisma migrate deploy
   cd ..
   ```
3. To seed disposable local demo data, follow [Getting Started — Secure local seed policy](./GETTING_STARTED.md#secure-local-seed-and-reset-policy-tsk-122) using a loopback `*_sandbox` or `*_test` database, then run `npm run dev` (frontend `:3000`, API `:4000`).
4. Before opening any PR, run all static checks and tests from the repository root:
   ```powershell
   npm run lint --workspace=client
   npm run lint --workspace=mg-portal-server
   npx tsc -p e2e/tsconfig.seeded.json --noEmit
   npm run test:client
   npm run test:server
   git diff --check
   ```

> [!IMPORTANT] Two Testing Gotchas in This Repo
> - **Client test discovery glob:** `npm run test:client` runs only `client/tests/*.test.ts`, `client/src/components/__tests__/*.test.ts`, `client/src/utils/__tests__/*.test.ts`, and `client/src/utils/tests/*.test.ts`. Tests placed under `client/src/features/*/__tests__/` are **not** executed.
> - **PostgreSQL & provider test rules:** The 15 `server/tests/*.postgres.test.ts` suites require a disposable `127.0.0.1` PostgreSQL target and must run **serially** (`--test-concurrency=1`, one file at a time) to avoid sequence races. Any server unit test stubbing `mailer` or external providers must blank real env vars (`''`, not `delete`) before importing `db.ts` or `mailer.ts`.

---

## 5. Branching, Promotion & Release Rules

- **Everyday feature/fix work:** Branch off `origin/dev`, push your branch, and open a PR targeting `dev`. Never push directly to `dev`, `staging`, or `main`, and never pass `--admin` to `gh pr merge`. Enable commit hooks once with `git config core.hooksPath .githooks` — **zero AI attribution** (`Co-Authored-By:` or `Generated with ...`) is permitted in commits or PRs.
- **`dev` → `staging` promotion (important!):** Because `staging` uses squashed release commits (`release: promote dev to staging ...`), raw `git merge origin/dev` can hit spurious conflicts. Instead:
  1. Fetch `origin dev staging` and confirm zero unintended migrations or `worker.js` drift (`worker.js` == `client/public/_worker.js`).
  2. Cut `release/dev-to-staging-YYYY-MM-DD` from `origin/staging`.
  3. Sync tracked files from `origin/dev` (`git checkout origin/dev -- .`, plus `git rm` for any files deleted on `dev`) while preserving staging-only `quality-assurance/06-reports/2026-11-12-staging-uat-results.md`.
  4. Verify `git diff --cached --name-status origin/dev` shows **only** that staging UAT report, run lint & unit tests, push, and open a PR targeting `staging` (leave open without `--auto` for CI + 1 approving review per `CI Check (staging & main)`).
- **`staging` → `main` promotion:** Follows the same release-PR workflow after staging UAT sign-off, excluding staging-only artifacts if applicable per the release owner.

---

## 6. Known Deferred Items & Intentional Design Decisions

Do **not** treat these as forgotten bugs or accidentally reverse them without stakeholder approval:

1. **Microsoft Entra ID SSO & Live Graph Mail (Deferred):** Backend and UI support SSO (`OAuthLoginState`, pre-approved `microsoftOid`) and Microsoft Graph mail, but live tenant activation waits on Microgenesis IT company credentials upon handoff. Local development uses email/password login and `MAIL_PROVIDER=mock`.
2. **`PERMISSION_MODE` defaults to `LEGACY`:** Code and migrations for `V1` action-level RBAC exist (`RolePolicy`, `UserPermissionOverride`), but environments stay on `LEGACY` until `GH-249` role-policy initialization, verification, and cutover checks are completed ([permission rollout](./GH-249-permission-rollout.md)).
3. **TASS Role Scope:** TASS has been narrowed strictly to **RMA operations** (`6` slip categories, `TXO` internal transfers, Daily Handoff to Logistics, physical receipt/completion, `My Requests`) and intentionally has **no** Accounting Collection or Procurement Pick-up access. Accounting Collection verification belongs solely to **Logistics**. However, final long-term business alignment with the TASS and Accounting departments still has open questions logged in [Business Requirements Section 9](./BUSINESS_REQUIREMENTS.md#9-open-questions-and-assumptions).
4. **Data Sampler is temporary dev-only tooling:** `Data Sampler` (and Quick Switch demo accounts) are omitted from staging/production frontend builds and return `404` on `/api/v1/data-sampler/*` outside local `development`/`test`. Stakeholder guidance is to retire/remove Data Sampler cleanly once development is complete.
5. **Shelved `Warehouses` UI & Manual Stock Movement:** `WarehousesView.tsx` and `WarehouseWorkspace.tsx` remain intentionally unrouted in `client/src/features/inventory/` (the inventory schema does not support multi-location stock per SKU). Deliveries do **not** automatically deduct SKU Master stock.
6. **Deferred Password Policy Hardening:** Complex local-account password complexity rules were intentionally deferred during active development for easier QA logins; revisit before production rollout ([AI_CONTEXT.md](./AI_CONTEXT.md#user-decisions-after-pr-297)).
7. **Node.js CI Runtime Upgrade:** `.github/workflows/ci.yml` still pins **Node 20** (EOL). Upgrading CI and Render to a supported active Node LTS release (e.g., Node 22 LTS) is an explicit open engineering task.
8. **Regenerating the Word Staff Manual:** When you update [`docs/USER_MANUALS.md`](./USER_MANUALS.md), run `node scripts/export-user-manual.cjs` from the repo root to regenerate [`docs/USER_MANUALS.docx`](./USER_MANUALS.docx) cleanly in Node (no Python required).

---

## 7. Day-1 to Sign-Off Onboarding Checklist

- [ ] **Access confirmed:** GitHub repo write/PR access, Render, Cloudflare Pages/Workers, Supabase, and Notion `TSK-XX` board verified for all incoming interns + supervisor.
- [ ] **Local environment running:** Repo cloned, `.githooks` configured, Docker Postgres + migrations applied, disposable `_sandbox` seeded, `npm run dev` running on `:3000` / `:4000`.
- [ ] **Checks verified:** `npm run lint --workspace=client`, `npm run lint --workspace=mg-portal-server`, `npx tsc -p e2e/tsconfig.seeded.json --noEmit`, `npm run test:client`, and `npm run test:server` all exit `0`.
- [ ] **End-to-end role walkthrough completed:** Walked through Deliveries (`Scheduled -> In Transit -> Transport Complete -> Delivered`), Accounting Collections (Sales sign-off -> Logistics verification), TASS RMA (6 slip categories, Daily Handoff `Dispatch to Logistics`, `Step 1` Physical Receipt, `Step 2` Completion), Driver mobile flow (`Start transport` -> `Complete transport`), and TASS `My Requests` -> Admin approval.
- [ ] **Staging UAT & promotion practice:** Reviewed active staging PR (`#380` / latest `staging`), inspected Render `/api/v1/health` and Admin `Integrations` / `deployment-status` read-only, and confirmed who owns final `staging` → `main` release approval.
- [ ] **Token hygiene:** Rotated/revoked all personal PATs or API keys used by outgoing interns.
