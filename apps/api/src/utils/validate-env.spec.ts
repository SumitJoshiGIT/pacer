import { validateEnv } from './validate-env';

const base = { POSTGRES_URL: 'x', REDIS_URL: 'x', BETTER_AUTH_SECRET: 'x', ENCRYPTION_KEY: 'x' };
const production = { ...base, NODE_ENV: 'production', WEB_ORIGIN: 'x', API_BASE_URL: 'x', MAILER_HOST: 'x', MAILER_FROM: 'x' };

describe('validateEnv', () => {
  it('accepts a complete environment', () => {
    expect(() => validateEnv(base)).not.toThrow();
    expect(() => validateEnv(production)).not.toThrow();
  });

  it('names every missing variable at once', () => {
    expect(() => validateEnv({ POSTGRES_URL: 'x' })).toThrow(/REDIS_URL[\s\S]*BETTER_AUTH_SECRET[\s\S]*ENCRYPTION_KEY/);
  });

  it('asks for more in production', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow('MAILER_HOST');
  });

  it('refuses development escape hatches in production', () => {
    expect(() => validateEnv({ ...production, LLM_ALLOW_PRIVATE_URLS: 'true' })).toThrow('LLM_ALLOW_PRIVATE_URLS');
    expect(() => validateEnv({ ...production, BILLING_ENFORCEMENT: 'off' })).toThrow('BILLING_ENFORCEMENT');
  });
});
