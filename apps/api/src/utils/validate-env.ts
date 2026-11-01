const ALWAYS_REQUIRED = ['POSTGRES_URL', 'REDIS_URL', 'BETTER_AUTH_SECRET', 'ENCRYPTION_KEY'];
const REQUIRED_IN_PRODUCTION = ['WEB_ORIGIN', 'API_BASE_URL', 'MAILER_HOST', 'MAILER_FROM'];
const FORBIDDEN_IN_PRODUCTION = ['LLM_ALLOW_PRIVATE_URLS'];

/** Fails at boot, with every problem at once, rather than on some later request. */
export function validateEnv(env: NodeJS.ProcessEnv = process.env): void {
  const production = env.NODE_ENV === 'production';
  const required = production ? [...ALWAYS_REQUIRED, ...REQUIRED_IN_PRODUCTION] : ALWAYS_REQUIRED;
  const problems = required.filter((key) => !env[key]).map((key) => `${key} is not set`);

  if (production) {
    problems.push(...FORBIDDEN_IN_PRODUCTION.filter((key) => env[key] === 'true').map((key) => `${key} must not be enabled in production`));
    if (env.BILLING_ENFORCEMENT === 'off') problems.push('BILLING_ENFORCEMENT must not be off in production');
  }

  if (problems.length > 0) {
    throw new Error(`Invalid environment:\n  ${problems.join('\n  ')}`);
  }
}
