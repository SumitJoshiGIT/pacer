// Must run before any other import — better-auth.instance.ts reads
// process.env.POSTGRES_URL etc. at module-load time, so apps/api/.env has to
// be loaded before that module (or anything importing it) is evaluated.
// dotenv's default lookup (relative to process.cwd()) is enough here since
// both `pnpm --filter @pacer/api dev` and the Dockerfile's `node
// dist/main.js` run with cwd = apps/api, right where .env lives.
import { config } from 'dotenv';
config();

import { NestFactory, Reflector } from '@nestjs/core';
import { AppModule } from './app.module';
import { TransformInterceptor } from './utils/transform.interceptor';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { toNodeHandler } from 'better-auth/node';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { Request } from 'express';
import { auth } from './auth/better-auth.instance';
import { unconfiguredSocialProviders } from './auth/social-providers';
import { PgInvalidInputFilter } from './common/pg-invalid-input.filter';
import { validateEnv } from './utils/validate-env';

// Augmented onto every request by express.json()'s verify callback below —
// the GitHub webhook handler needs the exact raw bytes GitHub signed, not a
// value re-serialized from the parsed JSON (whitespace/key-order differences
// would break the HMAC comparison).
declare module 'express' {
  interface Request {
    rawBody?: Buffer;
  }
}

const WINDOW_MS = 60 * 1000;

async function bootstrap() {
  validateEnv();
  for (const provider of unconfiguredSocialProviders()) {
    console.warn(`[auth] ${provider} sign-in is disabled: its client ID and secret are not both set`);
  }
  // bodyParser: false — Better Auth reads the raw request body itself (it
  // builds a Fetch API Request internally), so its handler must run before
  // any body-parser middleware consumes the request stream. express.json()
  // is applied manually below, after the Better Auth mount, for every other
  // route.
  const app = await NestFactory.create(AppModule, { bodyParser: false });

  // Must be registered before the Better Auth mount below. Express runs
  // middleware in registration order, and toNodeHandler's handler fully
  // resolves every /api/v1/auth/* request itself (it never calls next()) —
  // so CORS headers registered after it would never actually reach those
  // routes, even though enableCors() "succeeds" and works fine for routes
  // that come later (Nest's own controllers). Same origin-resolution
  // fallback as authBaseUrl in better-auth.instance.ts. Better Auth's own
  // `trustedOrigins` only governs cookies it sets itself — without this,
  // the browser blocks every credentialed cross-origin request from
  // apps/web before it reaches Nest at all.
  app.use(helmet());
  // Only when told how many proxies sit in front; trusting them blindly would
  // let a client set its own X-Forwarded-For and dodge the limits below.
  if (process.env.TRUST_PROXY_HOPS) {
    app.getHttpAdapter().getInstance().set('trust proxy', Number(process.env.TRUST_PROXY_HOPS));
  }

  app.enableCors({
    origin: process.env.WEB_ORIGIN ?? `http://localhost:${process.env.WEB_PORT ?? 3000}`,
    credentials: true,
  });

  // Per-process counters, so the real ceiling is this times the API replicas.
  // Webhooks are unlimited: they're signed, and a throttled delivery is lost work.
  const limiter = (limit: number) => rateLimit({ windowMs: WINDOW_MS, limit, standardHeaders: 'draft-7', legacyHeaders: false });
  app.use('/api/v1/auth', limiter(30));
  app.use('/api/v1/projects/:projectId/conversations', limiter(30));
  app.use('/api/v1/projects/:projectId/query', limiter(30));
  app.use('/api/v1', limiter(300));

  app.use('/api/v1/auth', toNodeHandler(auth));
  app.use(
    express.json({
      verify: (req: Request, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: true }));

  // github/setup and github/webhook are excluded because both paths are
  // already configured verbatim in the GitHub App's dashboard (Setup URL /
  // Webhook URL) without the /api/v1 prefix — GitHub calls the exact URL
  // configured there, so matching it here avoids going back to reconfigure
  // the App. slack/oauth/callback and slack/events are excluded for the
  // same reason, matching what's configured in the Slack App's dashboard
  // (OAuth Redirect URL / Event Subscriptions Request URL). Every other
  // route keeps the prefix as normal.
  app.setGlobalPrefix('api/v1', {
    exclude: [
      { path: 'github/setup', method: RequestMethod.GET },
      { path: 'github/webhook', method: RequestMethod.POST },
      { path: 'slack/oauth/callback', method: RequestMethod.GET },
      { path: 'slack/events', method: RequestMethod.POST },
    ],
  });
  app.useGlobalFilters(new PgInvalidInputFilter());
  app.useGlobalInterceptors(new TransformInterceptor(app.get(Reflector)));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  // API_PORT is what docker-compose.yml maps (4000:4000) and what
  // better-auth.instance.ts's own baseURL fallback assumes — PORT (unset in
  // this project's .env) is only honored first for platforms that inject it.
  await app.listen(process.env.PORT ?? process.env.API_PORT ?? 4000);
}
bootstrap().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
