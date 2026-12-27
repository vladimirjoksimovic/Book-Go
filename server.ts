import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import { AdminAuthVerifier } from './server/adminAuth.ts';
import { AdminReportingService } from './server/adminReportingService.ts';
import { CMS_DISABLED_ERROR, CmsService } from './server/cmsService.ts';
import {
  isValidPhoneInput,
  normalizeClientPhone,
  sanitizeErrorMessage,
  validateAnalyticsEventPayload,
  validateBookingPayload,
} from './server/bookingValidation.ts';
import type { Server } from 'node:http';
import { FirestoreBookingStore } from './server/firestoreBookingStore.ts';
import { FirestoreCmsStore } from './server/firestoreCmsStore.ts';
import { createFirestoreServerTokenProvider } from './server/gcpAuth.ts';
import { BookingOrchestrator } from './server/notificationQueue.ts';
import { NotificationService } from './server/notificationService.ts';
import { RoutePricingService, type SignedQuotePayload } from './server/routePricingService.ts';
import {
  RuntimeConfigError,
  assertValidRuntimeConfig,
  resolveAppEnv,
  resolveProjectRoot,
} from './server/runtimeConfig.ts';
import {
  buildPreviewRobotsTxt,
  buildRobotsTxt,
  buildSitemapXml,
  classifyHtmlRoute,
  renderSeoHtml,
  resolveCanonicalProductionOrigin,
  resolveCanonicalRedirectTarget,
  resolvePublicSeoOrigin,
} from './server/seoService.ts';
import {
  AppCheckVerifier,
  PersistentRateLimiter,
  TurnstileVerifier,
} from './server/securityService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = resolveProjectRoot(__dirname);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const ADMIN_CSRF_HEADER = 'x-requested-with';
const ADMIN_CSRF_VALUE = 'BookAndGo-Admin';

function buildAllowedOrigins(req: Request, extraAllowed?: string[]): Set<string> {
  const allowed = new Set<string>();
  const host = req.get('host');
  if (host && /^[a-zA-Z0-9.-]+(:\d+)?$/.test(host)) {
    allowed.add(`http://${host}`.toLowerCase());
    allowed.add(`https://${host}`.toLowerCase());
  }
  const sources = [
    process.env.PUBLIC_SITE_URL || '',
    process.env.APP_URL || '',
    ...(process.env.ALLOWED_ORIGINS || '').split(','),
    ...(extraAllowed || []),
  ];
  for (const raw of sources) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        allowed.add(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entry
    }
  }
  return allowed;
}

function resolveGaMeasurementId(): string | null {
  const raw = (process.env.GA_MEASUREMENT_ID || process.env.VITE_GA_MEASUREMENT_ID || '')
    .trim()
    .toUpperCase();
  return /^G-[A-Z0-9]{6,15}$/.test(raw) ? raw : null;
}

function resolveSearchConsoleToken(): string | null {
  let raw = (
    process.env.GOOGLE_SITE_VERIFICATION ||
    process.env.VITE_GOOGLE_SITE_VERIFICATION ||
    ''
  ).trim();
  if (!raw) return null;
  const metaMatch = raw.match(/content\s*=\s*["']([^"']+)["']/i);
  if (metaMatch?.[1]) {
    raw = metaMatch[1].trim();
  }
  return /^[A-Za-z0-9._-]{10,128}$/.test(raw) ? raw : null;
}

export function applyCanonicalDomainRedirectMiddleware(app: Express): void {
  app.use((req: Request, res: Response, next: NextFunction) => {
    const prodOrigin = resolveCanonicalProductionOrigin(req);
    const redirectTarget = resolveCanonicalRedirectTarget(req, prodOrigin);
    if (redirectTarget) {
      res.redirect(301, redirectTarget);
      return;
    }
    next();
  });
}

export function registerPublicSeoRoutes(app: Express): void {
  app.get('/robots.txt', (req: Request, res: Response) => {
    const prodOrigin = resolveCanonicalProductionOrigin(req);
    res.type('text/plain; charset=utf-8');
    if (!prodOrigin) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.send(buildPreviewRobotsTxt());
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buildRobotsTxt(prodOrigin));
  });

  app.get('/sitemap.xml', (req: Request, res: Response) => {
    const prodOrigin = resolveCanonicalProductionOrigin(req);
    if (!prodOrigin) {
      res
        .status(404)
        .setHeader('Cache-Control', 'no-store')
        .setHeader('X-Robots-Tag', 'noindex, nofollow')
        .type('text/plain; charset=utf-8')
        .send('Sitemap unavailable until PUBLIC_SITE_URL is configured for production.');
      return;
    }
    res.type('application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buildSitemapXml(prodOrigin));
  });

  // Canonicalize /index.html -> / before express.static can serve dist/index.html directly
  app.get('/index.html', (_req: Request, res: Response) => {
    res.redirect(301, '/');
  });

  // Prevent indexing or serving of legacy static HTML snapshot
  app.get('/bookandgo.html', (_req: Request, res: Response) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.status(404).type('text/plain; charset=utf-8').send('Not Found');
  });
}

// Iframe-compatible security headers (omits X-Frame-Options: DENY / frame-ancestors 'none' for AI Studio iframe)
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://maps.googleapis.com https://maps.gstatic.com https://apis.google.com https://www.googletagmanager.com https://challenges.cloudflare.com https://www.google.com https://www.gstatic.com https://www.recaptcha.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https://maps.googleapis.com https://maps.gstatic.com https://*.googleusercontent.com https://www.google-analytics.com https://www.googletagmanager.com",
  "connect-src 'self' https://maps.googleapis.com https://routes.googleapis.com https://places.googleapis.com https://*.googleapis.com https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firebaseappcheck.googleapis.com https://challenges.cloudflare.com https://www.google-analytics.com https://region1.google-analytics.com https://www.google.com https://www.recaptcha.net",
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://challenges.cloudflare.com https://www.google.com https://www.recaptcha.net",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export function applySecurityHeadersMiddleware(app: Express): void {
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(self), payment=(), usb=()'
    );
    // Keep same-origin-allow-popups so Firebase Google signInWithPopup works reliably
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);

    if (req.secure || req.get('x-forwarded-proto') === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    } else if (req.path === '/admin' || req.path.startsWith('/admin/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    } else if (
      req.path.startsWith('/images/') ||
      req.path.startsWith('/assets/') ||
      req.path === '/favicon.svg'
    ) {
      res.setHeader(
        'Cache-Control',
        IS_PROD ? 'public, max-age=2592000, immutable' : 'public, max-age=3600'
      );
    }
    next();
  });
}

export function applyJsonErrorHandler(app: Express): void {
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (!err) {
      next();
      return;
    }
    const e = err as { type?: string; status?: number; statusCode?: number };
    if (e.type === 'entity.too.large' || e.status === 413 || e.statusCode === 413) {
      res.status(413).json({
        ok: false,
        error: 'Zahtev je prevelik (maksimalna veličina je 16 KB).',
      });
      return;
    }
    if (
      err instanceof SyntaxError ||
      e.type === 'entity.parse.failed' ||
      e.status === 400 ||
      e.statusCode === 400
    ) {
      res.status(400).json({
        ok: false,
        error: 'Neispravan JSON format zahteva.',
      });
      return;
    }
    console.error('[Book&Go] Unhandled server error:', sanitizeErrorMessage(err));
    res.status(500).json({
      ok: false,
      error: 'Došlo je do neočekivane greške na serveru.',
    });
  });
}

export interface RegisterBookingApiRoutesOptions {
  firestoreStore?: FirestoreBookingStore;
  cmsService?: CmsService;
  adminReportingService?: AdminReportingService;
  routePricingService?: RoutePricingService;
  turnstileVerifier?: TurnstileVerifier;
  appCheckVerifier?: AppCheckVerifier;
  rateLimiter?: PersistentRateLimiter;
  adminAuthVerifier?: AdminAuthVerifier;
  requireSignedQuote?: boolean;
  maxBookingsPerWindow?: number;
  maxBookingsPerDay?: number;
  maxBookingsPerPhoneWindow?: number;
  maxQuotesPerWindow?: number;
  maxAnalyticsPerWindow?: number;
  allowedOrigins?: string[];
  turnstileSiteKey?: () => string;
  appCheckSiteKey?: () => string;
  isShuttingDown?: () => boolean;
}

export function registerBookingApiRoutes(
  app: Express,
  orchestrator: BookingOrchestrator,
  options: RegisterBookingApiRoutesOptions = {}
): void {
  const firestoreStore = options.firestoreStore;
  const cmsService = options.cmsService;
  const adminReportingService =
    options.adminReportingService ??
    (firestoreStore ? new AdminReportingService({ firestoreStore }) : undefined);
  const routePricingService = options.routePricingService ?? new RoutePricingService();
  const turnstileVerifier = options.turnstileVerifier ?? new TurnstileVerifier();
  const appCheckVerifier = options.appCheckVerifier ?? new AppCheckVerifier();
  const rateLimiter = options.rateLimiter ?? new PersistentRateLimiter({ firestoreStore });
  const adminAuthVerifier = options.adminAuthVerifier ?? new AdminAuthVerifier({ firestoreStore });
  const requireSignedQuote = options.requireSignedQuote ?? true;

  const maxBookingsPerIp10m = options.maxBookingsPerWindow ?? 5;
  const maxBookingsPerIp24h = options.maxBookingsPerDay ?? 15;
  const maxBookingsPerPhone15m = options.maxBookingsPerPhoneWindow ?? 3;
  const maxQuotesPerIp10m = options.maxQuotesPerWindow ?? 30;
  const maxAnalyticsPerIp10m = options.maxAnalyticsPerWindow ?? 60;

  const getTurnstileSiteKey =
    options.turnstileSiteKey ??
    (() =>
      process.env.TURNSTILE_SITE_KEY?.trim() || process.env.VITE_TURNSTILE_SITE_KEY?.trim() || '');
  const getAppCheckSiteKey =
    options.appCheckSiteKey ??
    (() => process.env.VITE_FIREBASE_APP_CHECK_SITE_KEY?.trim() || '');

  // Strict CORS / Origin validation on all /api/* endpoints (never wildcard *)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.get('origin');
    if (origin) {
      const allowed = buildAllowedOrigins(req, options.allowedOrigins);
      if (!allowed.has(origin.toLowerCase())) {
        res.status(403).json({
          ok: false,
          error: 'Nedozvoljeno poreklo zahteva.',
        });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Firebase-AppCheck, X-Requested-With'
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const handleHealthCheck = (_req: Request, res: Response) => {
    const shuttingDown = options.isShuttingDown?.() ?? false;
    let appEnv = 'development';
    try {
      appEnv = resolveAppEnv();
    } catch {
      appEnv = 'invalid';
    }
    if (shuttingDown) {
      res.status(503).json({ ok: false, status: 'shutting_down', appEnv });
      return;
    }
    res.status(200).json({ ok: true, status: 'ok', appEnv });
  };

  app.get('/api/health', handleHealthCheck);
  app.get('/healthz', handleHealthCheck);

  // Exposes ONLY non-secret public client widget keys/flags
  app.get('/api/public-config', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      turnstileSiteKey: getTurnstileSiteKey(),
      turnstileRequired: turnstileVerifier.isEnforced(),
      appCheckSiteKey: getAppCheckSiteKey(),
      appCheckRequired: appCheckVerifier.isEnforced(),
    });
  });

  // Public published-only CMS configuration (never exposes drafts; falls back to static defaults)
  app.get('/api/site-config', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const ipLimit = await rateLimiter.consume('site_config_ip', clientIp, 120, 5 * 60 * 1000);
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec));
      res.status(ipLimit.unavailable ? 503 : 429).json({
        ok: false,
        error: 'Previše zahteva za učitavanje konfiguracije sajta. Pokušajte ponovo ubrzo.',
      });
      return;
    }

    if (!cmsService) {
      res.status(503).json({
        ok: false,
        error: 'CMS servis nije inicijalizovan.',
      });
      return;
    }

    const payload = await cmsService.getPublicSiteConfig();
    res.status(200).json(payload);
  });

  // Server-verified route pricing & short-lived HMAC-SHA256 signed quote
  app.post('/api/quote', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const ipLimit = await rateLimiter.consume('quote_ip', clientIp, maxQuotesPerIp10m, 10 * 60 * 1000);
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec));
      res.status(ipLimit.unavailable ? 503 : 429).json({
        ok: false,
        error: ipLimit.unavailable
          ? 'Servis za proveru zahteva trenutno nije dostupan. Pokušajte ponovo za nekoliko sekundi.'
          : 'Previše obračuna cene u kratkom vremenu. Pokušajte ponovo za nekoliko minuta.',
      });
      return;
    }

    const appCheck = await appCheckVerifier.verify(req.get('x-firebase-appcheck'));
    if (!appCheck.ok) {
      res.status(403).json({ ok: false, error: appCheck.error || 'App Check verifikacija nije uspela.' });
      return;
    }

    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ ok: false, error: 'Neispravan format zahteva za ponudu cene.' });
      return;
    }

    const originObj = body.origin as Record<string, unknown> | undefined;
    const destObj = body.destination as Record<string, unknown> | undefined;
    const origin = {
      lat: Number(originObj?.lat),
      lng: Number(originObj?.lng),
    };
    const destination = {
      lat: Number(destObj?.lat),
      lng: Number(destObj?.lng),
    };
    const direction =
      body.direction === 'from_airport'
        ? 'from_airport'
        : body.direction === 'to_airport'
        ? 'to_airport'
        : ('' as 'to_airport');
    const resolvedAddress = typeof body.resolvedAddress === 'string' ? body.resolvedAddress.trim() : '';
    const pickupAddress = typeof body.pickupAddress === 'string' ? body.pickupAddress.trim() : undefined;
    const dropoffAddress = typeof body.dropoffAddress === 'string' ? body.dropoffAddress.trim() : undefined;
    const extraStopsCount = Number(body.extraStopsCount ?? 0);
    const rawWaypoints = Array.isArray(body.waypoints) ? body.waypoints.slice(0, 5) : undefined;
    const waypoints = rawWaypoints
      ? rawWaypoints.map((item) => {
          const wp = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
          const loc = wp.location && typeof wp.location === 'object' ? (wp.location as Record<string, unknown>) : {};
          return {
            address: typeof wp.address === 'string' ? wp.address.trim() : '',
            location: {
              lat: Number(loc.lat),
              lng: Number(loc.lng),
            },
          };
        })
      : undefined;
    const clientDistanceMeters =
      body.clientDistanceMeters !== undefined ? Number(body.clientDistanceMeters) : undefined;
    const clientDurationMin =
      body.clientDurationMin !== undefined && body.clientDurationMin !== null
        ? Number(body.clientDurationMin)
        : null;
    const clientEncodedPolyline =
      typeof body.clientEncodedPolyline === 'string'
        ? body.clientEncodedPolyline.slice(0, 24000)
        : undefined;
    const clientRouteStrategy =
      body.clientRouteStrategy === 'standard_motorway' ||
      body.clientRouteStrategy === 'motorway_via_m11' ||
      body.clientRouteStrategy === 'natural_ledine' ||
      body.clientRouteStrategy === 'standard_fallback'
        ? body.clientRouteStrategy
        : undefined;

    const activePricing = cmsService
      ? await cmsService.getPublishedPricingConfig()
      : undefined;

    const quote = await routePricingService.createSignedQuote(
      {
        direction,
        origin,
        destination,
        resolvedAddress,
        pickupAddress,
        dropoffAddress,
        extraStopsCount,
        waypoints,
        clientDistanceMeters,
        clientDurationMin,
        clientEncodedPolyline,
        clientRouteStrategy,
      },
      activePricing
    );

    res.status(quote.statusCode).json(quote);
  });

  // Rate-limited, strictly validated server endpoint for public non-PII analytics events
  app.post('/api/analytics', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    const ipLimit = await rateLimiter.consume(
      'analytics_ip',
      clientIp,
      maxAnalyticsPerIp10m,
      10 * 60 * 1000
    );
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec));
      res.status(ipLimit.unavailable ? 503 : 429).json({
        ok: false,
        error: ipLimit.unavailable
          ? 'Analitički servis trenutno nije dostupan.'
          : 'Previše analitičkih zahteva.',
      });
      return;
    }

    const serializedLen = Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf-8');
    if (serializedLen > 1024) {
      res.status(413).json({
        ok: false,
        error: 'Analitički događaj je prevelik (maksimalna veličina je 1 KB).',
      });
      return;
    }

    const appCheck = await appCheckVerifier.verify(req.get('x-firebase-appcheck'));
    if (!appCheck.ok) {
      res.status(403).json({
        ok: false,
        error: appCheck.error || 'App Check verifikacija nije uspela.',
      });
      return;
    }

    const activeAnalyticsPricing = cmsService
      ? await cmsService.getPublishedPricingConfig()
      : undefined;
    const validated = validateAnalyticsEventPayload(req.body, {
      pricingConfig: activeAnalyticsPricing,
    });
    if (!validated.data) {
      res.status(400).json({ ok: false, error: validated.error || 'Neispravan događaj.' });
      return;
    }

    // Per-session rate limit prevents automated event flooding from rotating IPs
    const sessionLimit = await rateLimiter.consume(
      'analytics_session',
      validated.data.sessionId,
      Math.min(40, maxAnalyticsPerIp10m),
      10 * 60 * 1000
    );
    if (!sessionLimit.allowed) {
      res.setHeader('Retry-After', String(sessionLimit.retryAfterSec));
      res.status(429).json({ ok: false, error: 'Previše analitičkih zahteva za ovu sesiju.' });
      return;
    }

    if (firestoreStore) {
      try {
        await firestoreStore.createAnalyticsEvent(validated.data);
      } catch (err) {
        console.warn('[Book&Go] Analytics write skipped:', sanitizeErrorMessage(err));
      }
    }

    res.status(202).json({ ok: true });
  });

  // Centralized, multi-layer protected booking submission endpoint
  app.post('/api/bookings', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';

    // 1. Persistent per-IP rate limits (short window + daily cap)
    const ipShort = await rateLimiter.consume(
      'booking_ip_10m',
      clientIp,
      maxBookingsPerIp10m,
      10 * 60 * 1000
    );
    if (!ipShort.allowed) {
      res.setHeader('Retry-After', String(ipShort.retryAfterSec));
      res.status(ipShort.unavailable ? 503 : 429).json({
        ok: false,
        saved: false,
        error: ipShort.unavailable
          ? 'Sistem za zaštitu i čuvanje rezervacija trenutno nije dostupan. Pokušajte ponovo za nekoliko sekundi.'
          : 'Previše zahteva u kratkom vremenu. Pokušajte ponovo za nekoliko minuta.',
      });
      return;
    }

    const ipDaily = await rateLimiter.consume(
      'booking_ip_24h',
      clientIp,
      maxBookingsPerIp24h,
      24 * 60 * 60 * 1000
    );
    if (!ipDaily.allowed) {
      res.setHeader('Retry-After', String(ipDaily.retryAfterSec));
      res.status(ipDaily.unavailable ? 503 : 429).json({
        ok: false,
        saved: false,
        error: ipDaily.unavailable
          ? 'Sistem za zaštitu i čuvanje rezervacija trenutno nije dostupan. Pokušajte ponovo za nekoliko sekundi.'
          : 'Dostignut je dnevni limit rezervacija sa ove mreže. Pozovite nas direktno.',
      });
      return;
    }

    // 2. Firebase App Check verification (enforced when REQUIRE_FIREBASE_APP_CHECK=true)
    const appCheck = await appCheckVerifier.verify(req.get('x-firebase-appcheck'));
    if (!appCheck.ok) {
      res.status(403).json({
        ok: false,
        saved: false,
        error: appCheck.error || 'App Check verifikacija nije uspela.',
      });
      return;
    }

    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ ok: false, saved: false, error: 'Neispravan format zahteva.' });
      return;
    }

    // 3. Hidden honeypot trap (reject bots silently before calling external verifiers)
    const honeypotVal =
      typeof body.website === 'string'
        ? body.website.trim()
        : typeof body.companyWebsite === 'string'
        ? body.companyWebsite.trim()
        : '';
    if (honeypotVal.length > 0) {
      res.status(400).json({
        ok: false,
        saved: false,
        error: 'Zahtev je odbijen sigurnosnom proverom.',
      });
      return;
    }

    // 4. Cloudflare Turnstile verification (enforced when TURNSTILE_SECRET_KEY or REQUIRE_TURNSTILE=true)
    const turnstileRes = await turnstileVerifier.verify(body.turnstileToken, clientIp);
    if (!turnstileRes.ok) {
      res.status(403).json({
        ok: false,
        saved: false,
        error: turnstileRes.error || 'Sigurnosna provera (Turnstile) nije uspela.',
      });
      return;
    }

    // 5. Verify HMAC-SHA256 server-signed route quote (blocks forged mileage / price / version tampering)
    let verifiedQuote: SignedQuotePayload | undefined;
    const rawQuoteToken = typeof body.quoteToken === 'string' ? body.quoteToken.trim() : '';
    if (requireSignedQuote || rawQuoteToken.length > 0) {
      const quoteCheck = routePricingService.verifyQuoteToken(rawQuoteToken);
      if (!quoteCheck.ok) {
        res.status(400).json({
          ok: false,
          saved: false,
          error: quoteCheck.error,
        });
        return;
      }
      verifiedQuote = quoteCheck.payload;
    }

    // 5b. Resolve the EXACT CMS PricingConfig matching quote.pricingVersion (supports in-flight quotes
    //     across CMS publishes and multi-instance cache skew; rejects unknown/corrupted versions with 400
    //     and propagates temporary Firestore outages as 503 without falling back to active pricing!)
    let resolvedPricingConfig = undefined;
    if (verifiedQuote) {
      if (cmsService) {
        const resolution = await cmsService.resolvePricingConfigByVersion(
          verifiedQuote.pricingVersion
        );
        if (!resolution.ok) {
          res.status(resolution.statusCode).json({
            ok: false,
            saved: false,
            error: resolution.error,
          });
          return;
        }
        resolvedPricingConfig = resolution.config;
      } else if (verifiedQuote.pricingVersion !== 0) {
        res.status(400).json({
          ok: false,
          saved: false,
          error:
            'Verzija cenovnika u potpisanoj ponudi nije dostupna. Kliknite ponovo na "Izračunaj cenu".',
        });
        return;
      }
    } else if (cmsService) {
      resolvedPricingConfig = await cmsService.getPublishedPricingConfig();
    }

    // 6. Strict server-side payload validation & authoritative pricing calculation
    const validation = validateBookingPayload(body, {
      verifiedQuote,
      requireSignedQuote,
      pricingConfig: resolvedPricingConfig,
    });
    if (!validation.data) {
      res.status(400).json({
        ok: false,
        saved: false,
        error: validation.error || 'Neispravni podaci.',
      });
      return;
    }

    // 7. Persistent per-phone rate limit (prevents phone spam across rotating IPs without burning quota on typos)
    if (isValidPhoneInput(validation.data.phone)) {
      const normalizedPhone = normalizeClientPhone(validation.data.phone);
      if (normalizedPhone) {
        const phoneLimit = await rateLimiter.consume(
          'booking_phone_15m',
          normalizedPhone,
          maxBookingsPerPhone15m,
          15 * 60 * 1000
        );
        if (!phoneLimit.allowed) {
          res.setHeader('Retry-After', String(phoneLimit.retryAfterSec));
          res.status(phoneLimit.unavailable ? 503 : 429).json({
            ok: false,
            saved: false,
            error: phoneLimit.unavailable
              ? 'Sistem za zaštitu i čuvanje rezervacija trenutno nije dostupan. Pokušajte ponovo za nekoliko sekundi.'
              : 'Previše rezervacija sa ovog broja telefona u kratkom vremenu. Pokušajte ponovo kasnije ili nas pozovite.',
          });
          return;
        }
      }
    }

    try {
      const outcome = await orchestrator.submitBooking(validation.data);
      if (outcome.saved) {
        adminReportingService?.invalidate();
      }
      res.status(outcome.statusCode).json({
        ok: outcome.ok,
        saved: outcome.saved,
        deduplicated: Boolean(outcome.deduplicated),
        bookingId: outcome.bookingId,
        channel: outcome.channel,
        notificationStatus: outcome.notificationStatus,
        notificationChannel: outcome.notificationChannel,
        notificationError: outcome.notificationError,
        clientEmailStatus: outcome.clientEmailStatus,
        clientEmailError: outcome.clientEmailError,
        adminEmailStatus: outcome.adminEmailStatus,
        error: outcome.error,
      });
    } catch (err) {
      console.error('[Book&Go] Unexpected booking route error:', sanitizeErrorMessage(err));
      res.status(500).json({
        ok: false,
        saved: false,
        error: 'Došlo je do greške pri čuvanju zahteva. Pokušajte ponovo.',
      });
    }
  });

  // Shared server-side Admin Auth + CSRF + Rate Limit guard
  const verifyAdminRequest = async (
    req: Request,
    res: Response,
    bucket: string,
    maxRequests: number,
    windowMs: number
  ): Promise<{ token: string; uid: string; email: string; role: 'owner' | 'admin' } | null> => {
    const clientIp = req.ip || 'unknown';
    const ipLimit = await rateLimiter.consume(bucket, clientIp, maxRequests, windowMs);
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec));
      res.status(ipLimit.unavailable ? 503 : 429).json({
        ok: false,
        error: ipLimit.unavailable
          ? 'Serverski sistem zaštite trenutno nije dostupan. Pokušajte ponovo za nekoliko sekundi.'
          : 'Previše administratorskih zahteva u kratkom vremenu. Pokušajte ponovo za minut.',
      });
      return null;
    }

    if (req.get(ADMIN_CSRF_HEADER) !== ADMIN_CSRF_VALUE) {
      res.status(403).json({
        ok: false,
        error: 'Nedostaje sigurnosno zaglavlje administratorskog zahteva.',
      });
      return null;
    }

    const authHeader = req.get('authorization') || '';
    const bearerMatch = authHeader.match(/^Bearer\s+([A-Za-z0-9._\-]+)$/i);
    if (!bearerMatch?.[1]) {
      res.status(401).json({
        ok: false,
        error: 'Nedostaje administratorska autentifikacija.',
      });
      return null;
    }

    const authResult = await adminAuthVerifier.verifyAdminToken(bearerMatch[1]);
    if (!authResult.ok || !authResult.uid || !authResult.email) {
      res.status(authResult.statusCode).json({
        ok: false,
        error: authResult.error || 'Pristup odbijen.',
      });
      return null;
    }

    return {
      token: bearerMatch[1],
      uid: authResult.uid,
      email: authResult.email,
      role: authResult.role || 'admin',
    };
  };

  // Server-verified Admin session check (eliminates owner email hardcoding from public client bundle)
  app.get('/api/admin/session', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_session_ip', 30, 5 * 60 * 1000);
    if (!verified) return;
    res.status(200).json({
      ok: true,
      isAdmin: true,
      uid: verified.uid,
      email: verified.email,
      role: verified.role,
    });
  });

  // Complete (untruncated) dashboard metrics, traffic stats & notification summary
  app.get('/api/admin/dashboard', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_read_ip', 120, 5 * 60 * 1000);
    if (!verified) return;
    if (!adminReportingService) {
      res.status(503).json({ ok: false, error: 'Servis izveštavanja nije inicijalizovan.' });
      return;
    }
    try {
      const data = await adminReportingService.getDashboardData(verified.token, {
        period: typeof req.query.period === 'string' ? req.query.period : undefined,
        customFrom: typeof req.query.from === 'string' ? req.query.from : undefined,
        customTo: typeof req.query.to === 'string' ? req.query.to : undefined,
        timeZone: typeof req.query.tz === 'string' ? req.query.tz : undefined,
        forceRefresh: req.query.refresh === '1',
      });
      res.status(200).json(data);
    } catch (err) {
      console.error('[Book&Go] Admin dashboard read error:', sanitizeErrorMessage(err));
      res.status(503).json({ ok: false, error: 'Nije moguće učitati kontrolnu tablu iz baze.' });
    }
  });

  // Server-side paginated bookings list across ALL bookings in Firestore
  app.get('/api/admin/bookings', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_read_ip', 120, 5 * 60 * 1000);
    if (!verified) return;
    if (!adminReportingService) {
      res.status(503).json({ ok: false, error: 'Servis izveštavanja nije inicijalizovan.' });
      return;
    }
    try {
      const data = await adminReportingService.listBookingsPaginated(verified.token, {
        page: Number(req.query.page || 1),
        pageSize: Number(req.query.pageSize || 25),
        query: typeof req.query.q === 'string' ? req.query.q : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        notificationStatus:
          typeof req.query.notificationStatus === 'string'
            ? req.query.notificationStatus
            : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        sortBy: typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined,
        forceRefresh: req.query.refresh === '1',
      });
      res.status(200).json(data);
    } catch (err) {
      console.error('[Book&Go] Admin bookings list error:', sanitizeErrorMessage(err));
      res.status(503).json({ ok: false, error: 'Nije moguće učitati listu rezervacija.' });
    }
  });

  // Complete booking details + immutable change history for a single booking
  app.get('/api/admin/bookings/:bookingId/history', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_read_ip', 120, 5 * 60 * 1000);
    if (!verified) return;
    if (!adminReportingService) {
      res.status(503).json({ ok: false, error: 'Servis izveštavanja nije inicijalizovan.' });
      return;
    }
    try {
      const bookingId = String(req.params.bookingId || '').trim();
      const result = await adminReportingService.getBookingDetailsWithHistory(
        verified.token,
        bookingId,
        req.query.refresh === '1'
      );
      res.status(result.statusCode).json(result);
    } catch (err) {
      console.error('[Book&Go] Admin booking history error:', sanitizeErrorMessage(err));
      res.status(503).json({ ok: false, error: 'Nije moguće učitati istoriju promena.' });
    }
  });

  // Complete phone-normalized Client CRM directory with server-side pagination
  app.get('/api/admin/clients', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_read_ip', 120, 5 * 60 * 1000);
    if (!verified) return;
    if (!adminReportingService) {
      res.status(503).json({ ok: false, error: 'Servis izveštavanja nije inicijalizovan.' });
      return;
    }
    try {
      const data = await adminReportingService.listClientsPaginated(verified.token, {
        page: Number(req.query.page || 1),
        pageSize: Number(req.query.pageSize || 25),
        query: typeof req.query.q === 'string' ? req.query.q : undefined,
        sortBy: typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined,
        forceRefresh: req.query.refresh === '1',
      });
      res.status(200).json(data);
    } catch (err) {
      console.error('[Book&Go] Admin clients CRM error:', sanitizeErrorMessage(err));
      res.status(503).json({ ok: false, error: 'Nije moguće učitati evidenciju klijenata.' });
    }
  });

  // Complete notification delivery overview + server-side pagination
  app.get('/api/admin/notifications', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_read_ip', 120, 5 * 60 * 1000);
    if (!verified) return;
    if (!adminReportingService) {
      res.status(503).json({ ok: false, error: 'Servis izveštavanja nije inicijalizovan.' });
      return;
    }
    try {
      const data = await adminReportingService.listNotificationsPaginated(verified.token, {
        page: Number(req.query.page || 1),
        pageSize: Number(req.query.pageSize || 25),
        filter: typeof req.query.filter === 'string' ? req.query.filter : undefined,
        query: typeof req.query.q === 'string' ? req.query.q : undefined,
        forceRefresh: req.query.refresh === '1',
      });
      res.status(200).json(data);
    } catch (err) {
      console.error('[Book&Go] Admin notifications error:', sanitizeErrorMessage(err));
      res.status(503).json({ ok: false, error: 'Nije moguće učitati pregled obaveštenja.' });
    }
  });

  // Complete CSV (UTF-8 BOM) & REAL Excel (.xlsx OOXML) exports across ALL matching records
  app.get('/api/admin/reports/export', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_export_ip', 40, 5 * 60 * 1000);
    if (!verified) return;
    if (!adminReportingService) {
      res.status(503).json({ ok: false, error: 'Servis izveštavanja nije inicijalizovan.' });
      return;
    }
    try {
      const result = await adminReportingService.exportReport(verified.token, {
        report: typeof req.query.report === 'string' ? req.query.report : 'bookings',
        format: typeof req.query.format === 'string' ? req.query.format : 'xlsx',
        period: typeof req.query.period === 'string' ? req.query.period : undefined,
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        timeZone: typeof req.query.tz === 'string' ? req.query.tz : undefined,
        query: typeof req.query.q === 'string' ? req.query.q : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        notificationStatus:
          typeof req.query.notificationStatus === 'string'
            ? req.query.notificationStatus
            : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        sortBy: typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined,
        clientQuery:
          typeof req.query.clientQuery === 'string' ? req.query.clientQuery : undefined,
        clientSort: typeof req.query.clientSort === 'string' ? req.query.clientSort : undefined,
      });

      if (!result.ok || !result.body || !result.contentType || !result.filename) {
        res.status(result.statusCode).json({ ok: false, error: result.error || 'Greška pri izvozu.' });
        return;
      }

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.status(200).send(result.body);
    } catch (err) {
      console.error('[Book&Go] Admin export error:', sanitizeErrorMessage(err));
      res.status(503).json({ ok: false, error: 'Nije moguće generisati izveštaj.' });
    }
  });

  // Admin-only operational booking update (status, internalNotes, cancellationReason + immutable booking_history)
  const handleAdminBookingUpdate = async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_update_ip', 60, 5 * 60 * 1000);
    if (!verified) return;

    const bookingId = String(req.params.bookingId || '').trim();
    const result = await orchestrator.updateBookingAsAdmin(bookingId, verified.token, req.body, {
      uid: verified.uid,
      email: verified.email,
    });
    if (result.ok) {
      adminReportingService?.invalidate();
    }
    res.status(result.statusCode).json(result);
  };

  app.post('/api/admin/bookings/:bookingId/update', handleAdminBookingUpdate);
  app.patch('/api/admin/bookings/:bookingId', handleAdminBookingUpdate);

  // Admin-only manual notification resend (cryptographic Firebase ID Token + explicit admin role + CSRF header)
  app.post('/api/admin/bookings/:bookingId/resend', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_resend_ip', 20, 5 * 60 * 1000);
    if (!verified) return;

    const bookingId = String(req.params.bookingId || '').trim();
    const result = await orchestrator.resendBookingNotificationAsAdmin(bookingId, verified.token, {
      uid: verified.uid,
      email: verified.email,
    });
    if (result.statusCode === 200) {
      adminReportingService?.invalidate();
    }
    res.status(result.statusCode).json(result);
  });

  // Admin-only manual client confirmation email resend (never creates a new booking)
  app.post('/api/admin/bookings/:bookingId/resend-email', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_resend_email_ip', 20, 5 * 60 * 1000);
    if (!verified) return;

    const bookingId = String(req.params.bookingId || '').trim();
    const result = await orchestrator.resendClientEmailAsAdmin(bookingId, verified.token, {
      uid: verified.uid,
      email: verified.email,
    });
    if (result.statusCode === 200) {
      adminReportingService?.invalidate();
    }
    res.status(result.statusCode).json(result);
  });

  // Admin-only manual resend of a specific durable notification queue job (creates explicit audit job identity)
  app.post('/api/admin/notifications/jobs/:jobId/resend', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_resend_job_ip', 30, 5 * 60 * 1000);
    if (!verified) return;

    const jobId = String(req.params.jobId || '').trim();
    const result = await orchestrator.resendNotificationJobAsAdmin(jobId, verified.token, {
      uid: verified.uid,
      email: verified.email,
    });
    if (result.statusCode === 200) {
      adminReportingService?.invalidate();
    }
    res.status(result.statusCode).json(result);
  });

  // Admin / Cloud Scheduler trigger endpoint to process due retries & expired leases on demand
  // (ensures Cloud Run scale-to-zero instances do not rely solely on in-process setInterval)
  app.post('/api/admin/notifications/process-queue', async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_process_queue_ip', 20, 5 * 60 * 1000);
    if (!verified) return;

    try {
      const processedCount = await orchestrator.processDueRetries(false);
      if (processedCount > 0) {
        adminReportingService?.invalidate();
      }
      res.status(200).json({
        ok: true,
        processedCount,
      });
    } catch (err) {
      console.error('[Book&Go] Manual queue processing failed:', sanitizeErrorMessage(err));
      res.status(503).json({
        ok: false,
        error: 'Nije moguće obraditi red obaveštenja u ovom trenutku.',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // CMS Admin API (DISABLED in ZADATAK 11K)
  // All future pricing, text, FAQ, and SEO updates are managed directly in code.
  // Admin auth still runs first (401/403 for unauthorized callers), then fail-closed 410 Gone.
  // Historical pricing version lookup (`resolvePricingConfigByVersion`) stays active for bookings.
  // ---------------------------------------------------------------------------
  const handleDisabledCmsRoute = async (req: Request, res: Response) => {
    const verified = await verifyAdminRequest(req, res, 'admin_cms_disabled_ip', 60, 5 * 60 * 1000);
    if (!verified) return;
    res.status(410).json({
      ok: false,
      cmsDisabled: true,
      error: CMS_DISABLED_ERROR,
    });
  };

  app.use('/api/admin/cms', handleDisabledCmsRoute);
}

async function startServer(): Promise<Server> {
  const runtimeConfig = assertValidRuntimeConfig(process.env, { projectRoot: PROJECT_ROOT });
  const app = express();
  let shuttingDown = false;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb', strict: true }));
  applySecurityHeadersMiddleware(app);
  applyCanonicalDomainRedirectMiddleware(app);

  const serverBearerTokenProvider = createFirestoreServerTokenProvider(process.env);
  const requireServerIamAuth =
    runtimeConfig.appEnv === 'production' || runtimeConfig.appEnv === 'staging';
  const firestoreConfig = {
    projectId: runtimeConfig.firebase.projectId,
    firestoreDatabaseId: runtimeConfig.firebase.databaseId,
    apiKey: runtimeConfig.firebase.apiKey,
  };
  const firestoreStore = new FirestoreBookingStore({
    config: firestoreConfig,
    serverBearerTokenProvider,
    requireServerIamAuth,
  });
  const firestoreCmsStore = new FirestoreCmsStore({
    config: firestoreConfig,
    serverBearerTokenProvider,
    requireServerIamAuth,
  });
  const cmsService = new CmsService({
    store: firestoreCmsStore,
  });
  const notificationService = new NotificationService();
  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: runtimeConfig.firebase.projectId,
    firestoreStore,
  });
  const routePricingService = new RoutePricingService({
    strictSecrets: requireServerIamAuth,
  });
  const turnstileVerifier = new TurnstileVerifier();
  const appCheckVerifier = new AppCheckVerifier({
    projectNumber: runtimeConfig.firebase.projectNumber || undefined,
  });
  const rateLimiter = new PersistentRateLimiter({
    firestoreStore,
    disableDiskFallback: requireServerIamAuth,
    strictSecrets: requireServerIamAuth,
  });

  const orchestrator = new BookingOrchestrator({
    firestoreStore,
    notificationService,
    adminAuthVerifier,
    durableFirestoreOnly: requireServerIamAuth,
  });

  registerPublicSeoRoutes(app);

  registerBookingApiRoutes(app, orchestrator, {
    firestoreStore,
    cmsService,
    routePricingService,
    turnstileVerifier,
    appCheckVerifier,
    rateLimiter,
    adminAuthVerifier,
    isShuttingDown: () => shuttingDown,
  });

  const buildSeoHeadOptions = async (
    allowIndexing: boolean,
    isPublicRoute: boolean
  ) => {
    const publicSiteConfig = isPublicRoute ? await cmsService.getPublicSiteConfig() : undefined;
    return {
      gaMeasurementId: allowIndexing ? resolveGaMeasurementId() : null,
      googleSiteVerification: allowIndexing ? resolveSearchConsoleToken() : null,
      allowIndexing,
      ...(publicSiteConfig
        ? {
            cmsConfig: {
              pricing: publicSiteConfig.pricing,
              content: publicSiteConfig.content,
            },
            cmsBootstrap: publicSiteConfig,
          }
        : {}),
    };
  };

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.get(
      ['/', '/en', '/ru', '/en/', '/ru/', '/sr', '/sr/', '/index.html', '/admin', '/admin/*'],
      async (req: Request, res: Response, next) => {
        try {
          const classified = classifyHtmlRoute(req.path);
          if (classified.kind === 'redirect') {
            res.redirect(301, classified.to);
            return;
          }
          if (classified.kind === 'not_found') {
            res.setHeader('X-Robots-Tag', 'noindex, nofollow');
            res.status(404).type('text/plain; charset=utf-8').send('Not Found');
            return;
          }
          const indexPath = path.join(PROJECT_ROOT, 'index.html');
          const rawHtml = fs.readFileSync(indexPath, 'utf-8');
          const prodOrigin = resolveCanonicalProductionOrigin(req);
          if (!prodOrigin && classified.kind === 'public') {
            res.setHeader('X-Robots-Tag', 'noindex, nofollow');
          }
          const headOpts = await buildSeoHeadOptions(
            Boolean(prodOrigin),
            classified.kind === 'public'
          );
          const injected = renderSeoHtml(
            rawHtml,
            resolvePublicSeoOrigin(req, runtimeConfig.port),
            classified,
            headOpts
          );
          const transformed = await vite.transformIndexHtml(req.originalUrl, injected);
          res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').end(transformed);
        } catch (err) {
          next(err);
        }
      }
    );

    app.use(vite.middlewares);
  } else {
    const distDir = path.join(PROJECT_ROOT, 'dist');
    const indexFile = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexFile)) {
      throw new Error(
        `Produkcioni frontend build nije pronađen (${indexFile}). Pokrenite "npm run build" pre pokretanja servera.`
      );
    }

    app.use(
      express.static(distDir, {
        index: false,
        etag: true,
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (
            filePath.includes(`${path.sep}assets${path.sep}`) ||
            filePath.includes(`${path.sep}images${path.sep}`)
          ) {
            res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
          }
        },
      })
    );
    app.get('*', async (req: Request, res: Response) => {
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
            '<!doctype html><html lang="sr-Latn-RS"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>404 | Book&amp;Go</title></head><body style="font-family:sans-serif;padding:48px 20px;text-align:center;color:#0d261c;"><h1>404 — Stranica nije pronađena</h1><p><a href="/" style="color:#0d261c;font-weight:700;">Povratak na početnu stranicu Book&amp;Go</a></p></body></html>'
          );
        return;
      }

      if (fs.existsSync(indexFile)) {
        const rawHtml = fs.readFileSync(indexFile, 'utf-8');
        const prodOrigin = resolveCanonicalProductionOrigin(req);
        if (!prodOrigin && classified.kind === 'public') {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        const headOpts = await buildSeoHeadOptions(
          Boolean(prodOrigin),
          classified.kind === 'public'
        );
        const injected = renderSeoHtml(
          rawHtml,
          resolvePublicSeoOrigin(req, runtimeConfig.port),
          classified,
          headOpts
        );
        res
          .status(200)
          .setHeader('Cache-Control', classified.kind === 'private_admin' ? 'no-store' : 'no-cache')
          .setHeader('Content-Type', 'text/html; charset=utf-8')
          .send(injected);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  applyJsonErrorHandler(app);

  const server = app.listen(runtimeConfig.port, '0.0.0.0', () => {
    const target = firestoreStore.getTargetInfo();
    console.log(
      `Book&Go server listening on http://0.0.0.0:${runtimeConfig.port} ` +
        `(nodeEnv=${runtimeConfig.nodeEnv}, appEnv=${runtimeConfig.appEnv}, ` +
        `notifications=${runtimeConfig.notificationMode}, iamAuth=${target.usesServerIamAuth})`
    );
    // Resume any pending notification jobs left over from before a server restart
    void orchestrator.processDueRetries(false).then((count) => {
      if (count > 0) {
        console.info(`[Book&Go] Recovered ${count} pending notification job(s) after startup.`);
      }
    });
  });

  server.on('error', (err) => {
    console.error('[Book&Go] Fatal HTTP server error:', sanitizeErrorMessage(err));
    orchestrator.stopWorker();
    process.exit(1);
  });

  const handleGracefulShutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`[Book&Go] Received ${signal}. Starting graceful shutdown...`);
    orchestrator.stopWorker();

    const forceExitTimer = setTimeout(() => {
      console.error('[Book&Go] Graceful shutdown timed out after 8s; forcing exit.');
      process.exit(1);
    }, 8000);
    if (typeof forceExitTimer.unref === 'function') {
      forceExitTimer.unref();
    }

    server.close((closeErr) => {
      clearTimeout(forceExitTimer);
      if (closeErr) {
        console.error('[Book&Go] Error closing HTTP server:', sanitizeErrorMessage(closeErr));
        process.exit(1);
      }
      console.info('[Book&Go] HTTP server closed cleanly.');
      process.exit(0);
    });
  };

  process.once('SIGTERM', () => handleGracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => handleGracefulShutdown('SIGINT'));

  return server;
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  startServer().catch((err) => {
    if (err instanceof RuntimeConfigError) {
      console.error(err.message);
    } else {
      console.error('[Book&Go] Server startup failed:', sanitizeErrorMessage(err));
    }
    process.exit(1);
  });
}
