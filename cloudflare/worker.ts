/**
 * Book&Go — Isolated Cloudflare Workers Compatibility Adapter (ZADATAK 11O)
 *
 * Mounts the EXISTING Express 4 application & business logic via Cloudflare's
 * official `cloudflare:node` `httpServerHandler` + `nodejs_compat` without
 * rewriting business logic, pricing, auth, SEO, or Firestore REST layers.
 *
 * Local staging/testing ONLY — never deployed to production in ZADATAK 11O.
 */
import express from 'express';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
// @ts-expect-error cloudflare:node is provided at runtime by Cloudflare workerd / Wrangler
import { httpServerHandler } from 'cloudflare:node';
import {
  applyJsonErrorHandler,
  applySecurityHeadersMiddleware,
  registerBookingApiRoutes,
  registerPublicSeoRoutes,
} from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { AdminReportingService } from '../server/adminReportingService.ts';
import { CmsService } from '../server/cmsService.ts';
import { FirestoreBookingStore } from '../server/firestoreBookingStore.ts';
import { FirestoreCmsStore } from '../server/firestoreCmsStore.ts';
import { createFirestoreServerTokenProvider } from '../server/gcpAuth.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import { assertValidRuntimeConfig } from '../server/runtimeConfig.ts';
import {
  AppCheckVerifier,
  PersistentRateLimiter,
  TurnstileVerifier,
} from '../server/securityService.ts';
import {
  classifyHtmlRoute,
  renderSeoHtml,
  resolveCanonicalProductionOrigin,
  resolvePublicSeoOrigin,
} from '../server/seoService.ts';

interface AssetsBinding {
  fetch(request: Request | string): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS?: AssetsBinding;
  NODE_ENV?: string;
  APP_ENV?: string;
  NOTIFICATION_MODE?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_PROJECT_NUMBER?: string;
  FIREBASE_DATABASE_ID?: string;
  FIREBASE_API_KEY?: string;
  OWNER_ADMIN_EMAIL?: string;
  APP_URL?: string;
  ALLOWED_ORIGINS?: string;
  PUBLIC_SITE_URL?: string;
  REQUIRE_SERVER_ROUTE_VERIFICATION?: string;
  REQUIRE_TURNSTILE?: string;
  REQUIRE_FIREBASE_APP_CHECK?: string;
  QUOTE_SIGNING_SECRET?: string;
  QUEUE_ENCRYPTION_KEY?: string;
  RATE_LIMIT_HASH_SALT?: string;
  GOOGLE_MAPS_SERVER_API_KEY?: string;
  GCP_SERVICE_ACCOUNT_JSON?: string;
  /** Optional local isolated mock overrides used ONLY in local 11O test runs */
  LOCAL_MOCK_FIRESTORE_BASE_URL?: string;
  LOCAL_MOCK_ROUTES_ENDPOINT?: string;
  LOCAL_MOCK_AUTH_CERTS_URL?: string;
  LOCAL_MOCK_IAM_TOKEN?: string;
  [key: string]: unknown;
}

const WORKER_EXPRESS_PORT = 8788;

let initialized = false;
let initError: Error | null = null;
let cachedOrchestrator: BookingOrchestrator | null = null;
let cachedIndexHtml: string | null = null;
let currentAssetsBinding: AssetsBinding | undefined;

const FALLBACK_HTML =
  '<!doctype html><html lang="sr-Latn-RS"><head><meta charset="utf-8"><title>Book&amp;Go</title></head><body><div id="root"></div></body></html>';

// Cloudflare workerd enforces WebIDL `this` binding on native global `fetch`:
// calling `this.fetchImpl(...)` on a service instance throws `TypeError: Illegal invocation`
// unless wrapped so `globalThis.fetch` is always invoked with the global receiver.
const workerFetch: typeof fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  globalThis.fetch(input, init)) as typeof fetch;

function syncEnvToProcessEnv(env: WorkerEnv): void {
  const stringKeys = [
    'NODE_ENV',
    'APP_ENV',
    'NOTIFICATION_MODE',
    'FIREBASE_PROJECT_ID',
    'FIREBASE_PROJECT_NUMBER',
    'FIREBASE_DATABASE_ID',
    'FIREBASE_API_KEY',
    'OWNER_ADMIN_EMAIL',
    'APP_URL',
    'ALLOWED_ORIGINS',
    'PUBLIC_SITE_URL',
    'REQUIRE_SERVER_ROUTE_VERIFICATION',
    'REQUIRE_TURNSTILE',
    'REQUIRE_FIREBASE_APP_CHECK',
    'QUOTE_SIGNING_SECRET',
    'QUEUE_ENCRYPTION_KEY',
    'RATE_LIMIT_HASH_SALT',
    'GOOGLE_MAPS_SERVER_API_KEY',
    'GCP_SERVICE_ACCOUNT_JSON',
    'ENABLE_GCP_METADATA_AUTH',
    'RESEND_API_KEY',
    'EMAIL_FROM',
    'ADMIN_NOTIFICATION_EMAIL',
  ];
  for (const key of stringKeys) {
    const val = env[key];
    if (typeof val === 'string') {
      process.env[key] = val;
    }
  }
}

async function loadIndexHtmlTemplate(): Promise<string> {
  if (cachedIndexHtml) return cachedIndexHtml;
  if (currentAssetsBinding) {
    try {
      const res = await currentAssetsBinding.fetch(new Request('https://assets.local/index.html'));
      if (res.ok) {
        cachedIndexHtml = await res.text();
        return cachedIndexHtml;
      }
    } catch {
      // Fall through to minimal fallback template
    }
  }
  return FALLBACK_HTML;
}

function ensureExpressAppInitialized(env: WorkerEnv): void {
  currentAssetsBinding = env.ASSETS;
  if (initialized) return;
  if (initError) throw initError;

  try {
    syncEnvToProcessEnv(env);
    const runtimeConfig = assertValidRuntimeConfig(process.env);
    const isStrictEnv =
      runtimeConfig.appEnv === 'staging' || runtimeConfig.appEnv === 'production';

    const localMockToken =
      typeof env.LOCAL_MOCK_IAM_TOKEN === 'string' && env.LOCAL_MOCK_IAM_TOKEN.trim()
        ? env.LOCAL_MOCK_IAM_TOKEN.trim()
        : '';

    const serverTokenProvider = localMockToken
      ? async () => localMockToken
      : createFirestoreServerTokenProvider(process.env, workerFetch);

    const firestoreBaseUrl =
      typeof env.LOCAL_MOCK_FIRESTORE_BASE_URL === 'string' && env.LOCAL_MOCK_FIRESTORE_BASE_URL.trim()
        ? env.LOCAL_MOCK_FIRESTORE_BASE_URL.trim()
        : undefined;

    const firestoreStore = new FirestoreBookingStore({
      config: {
        projectId: runtimeConfig.firebase.projectId,
        firestoreDatabaseId: runtimeConfig.firebase.databaseId,
        apiKey: runtimeConfig.firebase.apiKey,
      },
      baseUrl: firestoreBaseUrl,
      fetchImpl: workerFetch,
      serverBearerTokenProvider: serverTokenProvider,
      requireServerIamAuth: isStrictEnv,
    });

    const cmsStore = new FirestoreCmsStore({
      config: {
        projectId: runtimeConfig.firebase.projectId,
        firestoreDatabaseId: runtimeConfig.firebase.databaseId,
        apiKey: runtimeConfig.firebase.apiKey,
      },
      baseUrl: firestoreBaseUrl,
      fetchImpl: workerFetch,
      serverBearerTokenProvider: serverTokenProvider,
      requireServerIamAuth: isStrictEnv,
    });

    const cmsService = new CmsService({ store: cmsStore });
    const adminReportingService = new AdminReportingService({ firestoreStore, cacheTtlMs: 0 });
    const routePricingService = new RoutePricingService({
      strictSecrets: isStrictEnv,
      fetchImpl: workerFetch,
      googleRoutesEndpoint:
        typeof env.LOCAL_MOCK_ROUTES_ENDPOINT === 'string' && env.LOCAL_MOCK_ROUTES_ENDPOINT.trim()
          ? env.LOCAL_MOCK_ROUTES_ENDPOINT.trim()
          : undefined,
    });
    const adminAuthVerifier = new AdminAuthVerifier({
      projectId: runtimeConfig.firebase.projectId,
      ownerAdminEmail: () => runtimeConfig.ownerAdminEmail,
      fetchImpl: workerFetch,
      certsUrl:
        typeof env.LOCAL_MOCK_AUTH_CERTS_URL === 'string' && env.LOCAL_MOCK_AUTH_CERTS_URL.trim()
          ? env.LOCAL_MOCK_AUTH_CERTS_URL.trim()
          : undefined,
      firestoreStore,
    });

    const notificationService = new NotificationService({ fetchImpl: workerFetch });

    // CRITICAL FOR WORKERS: disable long-lived setInterval; use Workers scheduled() Cron Trigger!
    const orchestrator = new BookingOrchestrator({
      firestoreStore,
      notificationService,
      adminAuthVerifier,
      durableFirestoreOnly: true,
      enableBackgroundWorker: false,
    });
    cachedOrchestrator = orchestrator;

    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', 1);
    app.use(express.json({ limit: '16kb' }));
    applySecurityHeadersMiddleware(app);
    registerPublicSeoRoutes(app);
    registerBookingApiRoutes(app, orchestrator, {
      firestoreStore,
      cmsService,
      adminReportingService,
      routePricingService,
      turnstileVerifier: new TurnstileVerifier({ fetchImpl: workerFetch }),
      appCheckVerifier: new AppCheckVerifier({
        projectNumber: runtimeConfig.firebase.projectNumber,
        fetchImpl: workerFetch,
      }),
      rateLimiter: new PersistentRateLimiter({
        firestoreStore,
        disableDiskFallback: true,
      }),
      adminAuthVerifier,
    });

    app.get('*', async (req: ExpressRequest, res: ExpressResponse) => {
      const classified = classifyHtmlRoute(req.path);
      if (classified.kind === 'redirect') {
        res.redirect(301, classified.to);
        return;
      }
      if (classified.kind === 'not_found') {
        res
          .status(404)
          .setHeader('X-Robots-Tag', 'noindex, nofollow')
          .setHeader('Cache-Control', 'no-store')
          .type('text/html; charset=utf-8')
          .send(
            '<!doctype html><html lang="sr-Latn-RS"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>404 | Book&amp;Go</title></head><body><h1>404 — Stranica nije pronađena</h1></body></html>'
          );
        return;
      }

      const rawHtml = await loadIndexHtmlTemplate();
      const prodOrigin = resolveCanonicalProductionOrigin(req);
      if (!prodOrigin && classified.kind === 'public') {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      }
      const pub = classified.kind === 'public' ? await cmsService.getPublicSiteConfig() : undefined;
      const injected = renderSeoHtml(
        rawHtml,
        resolvePublicSeoOrigin(req, WORKER_EXPRESS_PORT),
        classified,
        {
          allowIndexing: Boolean(prodOrigin),
          ...(pub
            ? {
                cmsConfig: { pricing: pub.pricing, content: pub.content },
                cmsBootstrap: pub,
              }
            : {}),
        }
      );
      res
        .status(200)
        .setHeader('Cache-Control', classified.kind === 'private_admin' ? 'no-store' : 'no-cache')
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(injected);
    });

    applyJsonErrorHandler(app);
    app.listen(WORKER_EXPRESS_PORT);
    initialized = true;
  } catch (err) {
    initError = err instanceof Error ? err : new Error(String(err));
    throw initError;
  }
}

const expressHandler = httpServerHandler({ port: WORKER_EXPRESS_PORT });

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: unknown): Promise<Response> {
    ensureExpressAppInitialized(env);
    return expressHandler.fetch(request, env, ctx);
  },

  async scheduled(_controller: unknown, env: WorkerEnv, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    ensureExpressAppInitialized(env);
    if (cachedOrchestrator) {
      ctx.waitUntil(cachedOrchestrator.processDueRetries(false));
    }
  },
};
