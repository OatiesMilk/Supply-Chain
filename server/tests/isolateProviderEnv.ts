// Side-effect module: import it FIRST in a test file whose app imports are static.
// src/db.ts runs dotenv.config(), which never overrides a defined key, so every
// provider key (plus MAIL_PROVIDER) is blanked to '' — never deleted — before any
// application module loads, and server/.env cannot rehydrate it.
const ISOLATED_PROVIDER_KEYS = [
  'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TENANT_ID', 'AZURE_REDIRECT_URI',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_SECURE',
  'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_STORAGE_BUCKET', 'SUPABASE_SIGNATURE_BUCKET',
  'NOTION_API_KEY', 'BILLING_NOTIFICATION_USER_EMAIL', 'MAIL_PROVIDER',
] as const;

export function blankProviderEnv() {
  for (const key of Object.keys(process.env)) {
    if (/^(AZURE_|SMTP_|SUPABASE_|NOTION_|BILLING_NOTIFICATION_|MAIL_PROVIDER$)/.test(key)) process.env[key] = '';
  }
  for (const key of ISOLATED_PROVIDER_KEYS) process.env[key] = '';
}

blankProviderEnv();
