// Single source of truth for which mail transport the server uses. Both the
// sender (services/mailer.ts) and the Admin diagnostics endpoint
// (GET /api/v1/admin/integration-status) call this, so they cannot disagree.
// Pure and dependency-free: it reads only the env object it is given and never
// returns secret values (only env var names in configuration errors).

export type SendMethod = 'graph' | 'smtp' | 'mock';
export type MailProviderSetting = 'auto' | 'graph' | 'smtp' | 'mock' | 'invalid';

export interface ResolvedMailProvider {
  setting: MailProviderSetting;
  method: SendMethod;
  configured: boolean;
  configError: string | null;
  graphConfigured: boolean;
  smtpConfigured: boolean;
}

const GRAPH_VARS = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET'] as const;
export const UNSUPPORTED_MAIL_PROVIDER_ERROR = 'Unsupported MAIL_PROVIDER configuration. Use "auto", "graph", "smtp", or "mock".';

const filled = (value: string | undefined) => Boolean(value?.trim());

export function resolveMailProvider(env: NodeJS.ProcessEnv = process.env): ResolvedMailProvider {
  const raw = (env.MAIL_PROVIDER ?? '').trim().toLowerCase();
  const graphConfigured = GRAPH_VARS.every(key => filled(env[key]));
  const smtpConfigured = filled(env.SMTP_HOST);
  const base = { graphConfigured, smtpConfigured };
  const ok = (setting: MailProviderSetting, method: SendMethod): ResolvedMailProvider =>
    ({ setting, method, configured: true, configError: null, ...base });

  if (raw === '' || raw === 'auto') {
    // Backward-compatible precedence: Graph -> SMTP -> console mock.
    return ok('auto', graphConfigured ? 'graph' : smtpConfigured ? 'smtp' : 'mock');
  }
  if (raw === 'graph') {
    if (graphConfigured) return ok('graph', 'graph');
    const missing = GRAPH_VARS.filter(key => !filled(env[key]));
    return { setting: 'graph', method: 'graph', configured: false, ...base,
      configError: `MAIL_PROVIDER is set to "graph", but required Azure credentials are missing: ${missing.join(', ')}.` };
  }
  if (raw === 'smtp') {
    if (smtpConfigured) return ok('smtp', 'smtp');
    return { setting: 'smtp', method: 'smtp', configured: false, ...base,
      configError: 'MAIL_PROVIDER is set to "smtp", but SMTP_HOST is not configured.' };
  }
  if (raw === 'mock') return ok('mock', 'mock');
  // Never echo the untrusted raw value into errors or logs.
  return { setting: 'invalid', method: 'mock', configured: false, configError: UNSUPPORTED_MAIL_PROVIDER_ERROR, ...base };
}
