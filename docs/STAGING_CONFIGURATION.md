# Staging configuration

Start with the [unified deployment runbook](DEPLOYMENT.md). This page retains detailed staging settings and operational notes. API URL references were reviewed against `1f46bfb` on 2026-11-04.

Use the example files as templates and replace placeholders privately. They do
not change a running environment or create accounts/data. Keep the staging
frontend, API, database and private storage pointed at the intended staging
resources.

## Separate the three environments

| Layer | Example / location | Settings |
|---|---|---|
| Express API runtime | [server/.env.staging.example](../server/.env.staging.example) → backend service variables | `NODE_ENV=production`, `APP_ENV=staging`, database/auth/storage settings, allowed origins |
| Vite frontend build | [client/.env.staging.example](../client/.env.staging.example) → `client/.env.staging` or build environment | `VITE_SHOW_DEMO_ACCOUNTS=false` |
| Cloudflare Worker runtime | Worker service variables and secrets | `API_BASE_URL` points to the staging API; `PROXY_SHARED_SECRET` matches the API secret when configured |

The root `.env` configures local Docker PostgreSQL. The API uses plain dotenv,
which loads `.env` from its working directory (normally `server/`); it does not
automatically select `.env.staging`. Hosted API settings belong in the backend
service environment. `APP_ENV=staging` is used by the guarded staging seed CLI
and disables the Data Sampler API; it does not control the frontend build or
hide login content.

Vite loads its files from `client/`, not the repository root or `server/`.
Every `VITE_*` value is public browser configuration. Keep `DATABASE_URL`,
`JWT_SECRET`, Microsoft client secrets and `SUPABASE_SERVICE_ROLE_KEY` on the
server. The Worker's `API_BASE_URL` is a runtime setting, not a Vite variable;
the browser sends API requests to same-origin `/api/v1/*`.

## Hide login demo content

Copy the frontend staging template to `client/.env.staging`, or set
`VITE_SHOW_DEMO_ACCOUNTS=false` in the frontend build environment. Build with:

```bash
npm run build --workspace=client -- --mode staging
```

Deploy the resulting `client/dist` assets through the existing deployment
workflow. The login Quick Switch, its demo-account buttons and demo setup text
are hidden in staging and production builds, even if the flag was mistakenly
set to `true`. Setting only a backend runtime variable cannot modify assets
already built by Vite; rebuild and deploy the frontend for frontend changes.

Local demos require Vite development mode and an explicit
`VITE_SHOW_DEMO_ACCOUNTS=true` in `client/.env` (restart the dev server after
changing it). [client/.env.example](../client/.env.example) defaults to false.
Normal Microsoft/email sign-in remains available. This flag hides demo UI; it
does not deactivate existing demo users or change authentication permissions.

## API settings

Data Sampler is development-only. Staging and production frontend builds omit
its page bundle, sidebar entry, search result and Generate Sample controls.
Direct navigation cannot mount the page. Only the Vite development server in
`development` mode includes these tools; there is no deployed enable flag.

All `/api/v1/data-sampler/*` endpoints return `404` before authentication or database
access when `NODE_ENV` or `APP_ENV` identifies staging/production (or another
unsupported environment), or a supported hosting-provider marker is present.
Local development and test runtimes retain the existing Admin/permission checks;
reset additionally requires the existing verified disposable-database guard.
Existing records and permission catalog entries are preserved. The separate,
explicitly authorized staging seed CLI remains available under its own guards.

Set `NODE_ENV=production` for hosted staging, a distinct random `JWT_SECRET`,
the reviewed staging `DATABASE_URL`, and the staging frontend HTTPS origin in
both `CLIENT_ORIGIN` and `APP_URL`. Use `POD_STORAGE_PROVIDER=supabase` with the
private staging project/bucket settings. Add `TRUSTED_ORIGINS` only when another
frontend origin is intentionally permitted.

If requests go through the Cloudflare Worker, configure the same
`PROXY_SHARED_SECRET` on both sides. Enable `REQUIRE_PROXY_SECRET=true` only
after both sides are configured. For another reverse proxy without that secret,
set `TRUST_PROXY` to the verified hop count. Leave `LOCAL_DESTRUCTIVE_SEED=false`;
local demo/UAT reset commands remain unavailable on hosted staging.

The staging API template leaves Microsoft and SMTP credentials empty. Enabling
Microsoft SSO requires a specific corporate `AZURE_TENANT_ID` GUID and approved
client credentials.

`MAIL_PROVIDER` selects the mail transport: `auto` (default when unset or
blank), `graph`, `smtp` or `mock`. With `auto`, the mailer uses Microsoft
Graph when all three `AZURE_*` values are set, otherwise SMTP when `SMTP_HOST`
is set, otherwise the console mock. Because SSO and Graph share the Azure
credentials, set `MAIL_PROVIDER=mock` or `MAIL_PROVIDER=smtp` to enable
Microsoft SSO without sending mail through Graph. An explicit `graph` or `smtp`
whose credentials are missing fails each send with a configuration error, and an
unsupported value fails sends with a generic configuration error; the mailer never
falls back to another provider or to the mock, and runtime delivery failures are
reported as failed. `GET /api/v1/admin/integration-status` uses the same resolver
and reports `email.method`, `email.provider_setting`, `email.configured` and
`email.config_error`. Graph sends as the bare mailbox address in `SMTP_FROM`, so
`Display Name <user@domain>` is accepted; SMTP passes `SMTP_FROM` unchanged.
Graph delivery additionally requires the Entra `Mail.Send` application
permission with admin consent, which is configured outside this repository.

Microsoft sign-in requests an account picker. Users can choose a remembered
corporate account or use another account; choosing an existing session does not
require entering their email/password again. Portal logout clears only the
portal session, preserving Microsoft 365 and Teams sessions. This avoids global
Microsoft sign-out when switching portal accounts. Tenant and Admin-approved
Microsoft identity checks still apply to the chosen account.

Register the exact Web redirect URI `<APP_URL>/api/v1/auth/microsoft/callback` using the staging frontend origin. The unversioned callback is retired. See the [SSO deployment steps](DEPLOYMENT.md#microsoft-entra-sign-in).

Leave the Entra app registration's **Front-channel logout URL** blank: the portal
does not implement that endpoint. This account picker does not implement or
verify native Teams SDK SSO or sign-in within an embedded Teams tab; validate
those deployment flows separately.

Staging data preparation is optional and never runs automatically during startup
or deployment. The commented `STAGING_SEED_*` settings in the API template are
used only by the [guarded staging seed commands](./staging-seed.md); supply them
only for that separate reviewed operation.

## Attachment deletion cleanup

Apply the additive `20261103010000_pod_storage_deletion_outbox` migration before
starting the updated backend. It creates `PodStorageDeletion`; it does not modify
existing business rows or stored files. Use the normal reviewed migration-deploy
workflow against the intended database; do not reset or seed it for this change.

Attachment removal commits its metadata deletion, audit entry and cleanup job in
one database transaction. Only after commit may the file be removed. The API's
existing `204` response means the attachment is removed from the record; storage
cleanup may still be pending after an outage. Startup and a one-minute background
check retry committed jobs in batches of at most 25. Storage calls have a 15-second
timeout for Supabase deletion. Missing files are safe to retry; a database failure
while acknowledging cleanup leaves the job available for another attempt.

Jobs are bound to a hash of their storage provider and target directory or
Supabase URL/bucket. When changing those settings, drain the old target's jobs
first. Jobs from a different target are retained, never sent to the new target.
Inspect `PodStorageDeletion` counts, `attempts`, `nextAttemptAt` and `lastError`
when investigating `[POD cleanup]` warnings. Provider errors are recorded without
credentials or raw upstream error content. No client-facing cleanup queue API or
additional account authority is introduced.

## Collection billing notifications

Set `BILLING_NOTIFICATION_USER_EMAIL` in the API environment to the exact email
of the approved billing recipient's existing active portal account. The account
must currently be allowed to read Accounting Collection records. This mapping
works in LEGACY and V1; V1 also requires verified permission conversion. It does
not grant permissions or create an account. Missing, ambiguous, inactive or denied
mappings are recorded as `SKIPPED` in the notification log, with no placeholder
address or inferred mailbox. Account Manager completion emails similarly require
one exact active portal identity with record access.

Completion workflow notifications run automatically. The UI's additional output
preferences govern extra emails and PDF exports, and cannot suppress the required
completion handoff. A mock provider records `MOCKED`, not `SENT`; a configured
provider's acceptance still does not prove inbox delivery. Review recipient
mapping and provider configuration separately before enabling live delivery.
