const PROVIDERS = {
  google: { clientId: 'GOOGLE_CLIENT_ID', clientSecret: 'GOOGLE_SECRET' },
  github: { clientId: 'GITHUB_CLIENT_ID', clientSecret: 'GITHUB_SECRET' },
} as const;

type Provider = keyof typeof PROVIDERS;
type ProviderCredentials = { clientId: string; clientSecret: string };

/**
 * Only providers with both credentials are registered. Better Auth accepts a
 * provider with empty credentials at boot, then answers every sign-in with an
 * unhandled 500; an unregistered provider gets its own 404 instead.
 */
export function configuredSocialProviders(env: NodeJS.ProcessEnv = process.env): Partial<Record<Provider, ProviderCredentials>> {
  const configured: Partial<Record<Provider, ProviderCredentials>> = {};
  for (const provider of Object.keys(PROVIDERS) as Provider[]) {
    const clientId = env[PROVIDERS[provider].clientId];
    const clientSecret = env[PROVIDERS[provider].clientSecret];
    if (clientId && clientSecret) configured[provider] = { clientId, clientSecret };
  }
  return configured;
}

export function unconfiguredSocialProviders(env: NodeJS.ProcessEnv = process.env): Provider[] {
  const configured = configuredSocialProviders(env);
  return (Object.keys(PROVIDERS) as Provider[]).filter((provider) => !configured[provider]);
}
