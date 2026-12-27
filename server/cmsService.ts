import crypto from 'node:crypto';
import type { Lang } from '../src/data/translations.ts';
import { sanitizeErrorMessage } from './bookingValidation.ts';
import {
  CMS_EDITABLE_TEXT_KEYS,
  buildDefaultPricingConfig,
  buildDefaultSiteContentConfig,
  computePricingConfigHash,
  validateNoteInput,
  validatePricingConfigInput,
  validateSiteContentConfigInput,
  type CmsActor,
  type CmsAuditRecord,
  type CmsDomain,
  type CmsDraftRecord,
  type CmsVersionRecord,
  type PricingConfig,
  type PricingZoneConfig,
  type SiteContactConfig,
  type SiteContentConfig,
  type SiteContentLangConfig,
} from './cmsTypes.ts';
import { FirestoreStoreError } from './firestoreBookingStore.ts';
import type { FirestoreCmsStore } from './firestoreCmsStore.ts';

export class CmsStoreUnavailableError extends Error {
  readonly statusCode = 503;

  constructor(message: string) {
    super(message);
    this.name = 'CmsStoreUnavailableError';
  }
}

export type PricingVersionResolution =
  | { ok: true; config: PricingConfig; configHash: string }
  | {
      ok: false;
      reason: 'invalid_version' | 'not_found' | 'corrupted' | 'unavailable';
      statusCode: 400 | 503;
      error: string;
    };

/**
 * Strictly allowlisted public pricing projection (never includes updatedByUid, updatedByEmail, or note).
 */
export interface PublicPricingConfig {
  version: number;
  currency: 'RSD';
  eurExchangeRate: number;
  zones: PricingZoneConfig[];
  extraKmPriceRsd: number;
  extraStopPriceRsd: number;
  maxExtraStops: number;
  updatedAt?: string;
}

/**
 * Strictly allowlisted public content projection (never includes updatedByUid, updatedByEmail, or note).
 */
export interface PublicSiteContentConfig {
  version: number;
  contact: SiteContactConfig;
  languages: Record<Lang, SiteContentLangConfig>;
  updatedAt?: string;
}

export interface PublicSiteConfigResponse {
  ok: true;
  pricing: PublicPricingConfig;
  content: PublicSiteContentConfig;
  meta: {
    pricingSource: 'published' | 'default' | 'fallback';
    contentSource: 'published' | 'default' | 'fallback';
    pricingVersion: number;
    contentVersion: number;
    degraded: boolean;
  };
}

export interface CmsServiceResult<T = unknown> {
  ok: boolean;
  statusCode: number;
  data?: T;
  error?: string;
  currentVersion?: number;
  currentDraftRevision?: number;
}

export interface AdminCmsStatePayload {
  pricing: {
    published: PricingConfig;
    publishedSource: 'published' | 'default';
    draft: CmsDraftRecord<PricingConfig> | null;
    hasUnpublishedChanges: boolean;
  };
  content: {
    published: SiteContentConfig;
    publishedSource: 'published' | 'default';
    draft: CmsDraftRecord<SiteContentConfig> | null;
    hasUnpublishedChanges: boolean;
  };
}

export const CMS_DISABLED_ERROR =
  'CMS je isključen. Sve izmene cena, tekstova, FAQ i SEO sadržaja vrše se direktno u kodu aplikacije.';

export interface CmsServiceOptions {
  store: FirestoreCmsStore;
  publicCacheTtlMs?: number;
  nowProvider?: () => Date;
  /**
   * When false (default since Task 11K), active pricing & content ALWAYS come from
   * source code (`src/data/zones.ts`, `src/data/translations.ts`) so stale Firestore CMS
   * documents can never override active pricing or text. Historical pricing versions
   * (`resolvePricingConfigByVersion`) remain readable for historical quotes & bookings.
   */
  publicCmsOverridesEnabled?: boolean;
  /**
   * When false (default since Task 11K), all CMS draft/publish/rollback write operations
   * fail-closed with HTTP 410 Gone without writing to Firestore.
   */
  writesEnabled?: boolean;
}

function buildAuditEventId(domain: CmsDomain): string {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(6).toString('hex');
  return `cms_${domain}_${ts}_${rand}`;
}

function buildVersionId(domain: CmsDomain, version: number): string {
  return `${domain}_v${version}`;
}

function parseNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (value === '') return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) return null;
  return num;
}

function parsePositiveInt(value: unknown): number | null {
  const num = parseNonNegativeInt(value);
  if (num === null || num < 1) return null;
  return num;
}

function isConcurrencyConflictError(err: unknown): boolean {
  return (
    err instanceof FirestoreStoreError && (err.preconditionFailed || err.alreadyExists)
  );
}

/**
 * Explicit allowlist projection for public pricing JSON.
 * Never spreads internal objects and strictly omits `updatedByUid`, `updatedByEmail`, and `note`.
 */
function projectPublicPricing(source: PricingConfig, updatedAt?: string): PublicPricingConfig {
  const projected: PublicPricingConfig = {
    version: source.version,
    currency: source.currency,
    eurExchangeRate: source.eurExchangeRate,
    zones: source.zones.map((z) => ({
      id: z.id,
      minKm: z.minKm,
      maxKm: z.maxKm,
      basePriceRsd: z.basePriceRsd,
      ...(z.featured === true ? { featured: true } : {}),
    })),
    extraKmPriceRsd: source.extraKmPriceRsd,
    extraStopPriceRsd: source.extraStopPriceRsd,
    maxExtraStops: source.maxExtraStops,
  };
  if (typeof updatedAt === 'string' && updatedAt.trim().length > 0) {
    projected.updatedAt = updatedAt;
  }
  return projected;
}

function projectPublicLangContent(langCfg: SiteContentLangConfig): SiteContentLangConfig {
  const texts: Record<string, string> = {};
  for (const key of CMS_EDITABLE_TEXT_KEYS) {
    if (typeof langCfg.texts[key] === 'string') {
      texts[key] = langCfg.texts[key];
    }
  }
  return {
    seo: {
      pageTitle: langCfg.seo.pageTitle,
      pageDesc: langCfg.seo.pageDesc,
      ogImageAlt: langCfg.seo.ogImageAlt,
    },
    texts,
    corpBenefits: [
      langCfg.corpBenefits[0],
      langCfg.corpBenefits[1],
      langCfg.corpBenefits[2],
      langCfg.corpBenefits[3],
      langCfg.corpBenefits[4],
      langCfg.corpBenefits[5],
    ],
    faqs: langCfg.faqs.map((item) => ({ q: item.q, a: item.a })),
  };
}

/**
 * Explicit allowlist projection for public SR/EN/RU site content JSON.
 * Never spreads internal objects and strictly omits `updatedByUid`, `updatedByEmail`, and `note`.
 */
function projectPublicContent(
  source: SiteContentConfig,
  updatedAt?: string
): PublicSiteContentConfig {
  const projected: PublicSiteContentConfig = {
    version: source.version,
    contact: {
      phoneE164: source.contact.phoneE164,
      phoneDisplay: source.contact.phoneDisplay,
      email: source.contact.email,
      facebookUrl: source.contact.facebookUrl,
      instagramUrl: source.contact.instagramUrl,
      googleReviewsUrl: source.contact.googleReviewsUrl,
    },
    languages: {
      sr: projectPublicLangContent(source.languages.sr),
      en: projectPublicLangContent(source.languages.en),
      ru: projectPublicLangContent(source.languages.ru),
    },
  };
  if (typeof updatedAt === 'string' && updatedAt.trim().length > 0) {
    projected.updatedAt = updatedAt;
  }
  return projected;
}

/**
 * Core CMS backend orchestration service:
 * - Persists all drafts, published documents, immutable versions, and audit entries in Firestore.
 * - Enforces true Firestore Compare-And-Swap (`updateTime`, `exists: false`, `verify`) on
 *   draft, publish, and rollback operations; maps conflicts (412/409) strictly to HTTP 409.
 * - Enforces owner-only publish & rollback while allowing admin/owner draft saves.
 * - Public API exposes ONLY allowlisted published configuration (never drafts, never internal
 *   admin metadata such as `updatedByUid`, `updatedByEmail`, or `note`).
 */
export class CmsService {
  private readonly store: FirestoreCmsStore;
  private readonly publicCacheTtlMs: number;
  private readonly nowProvider: () => Date;
  private readonly publicCmsOverridesEnabled: boolean;
  private readonly writesEnabled: boolean;

  private publicCache: {
    value: PublicSiteConfigResponse;
    expiresAtMs: number;
  } | null = null;

  /**
   * Immutable cache for historical published pricing versions (`/site_config_versions/pricing_v{N}`).
   * Published versions are never mutated in Firestore, so caching by version number guarantees
   * fast, deterministic validation across Cloud Run instances even during price updates.
   */
  private readonly immutablePricingVersionCache = new Map<number, PricingConfig>();

  constructor(options: CmsServiceOptions) {
    this.store = options.store;
    this.publicCacheTtlMs = options.publicCacheTtlMs ?? 30_000;
    this.nowProvider = options.nowProvider ?? (() => new Date());
    this.publicCmsOverridesEnabled = options.publicCmsOverridesEnabled ?? false;
    this.writesEnabled = options.writesEnabled ?? false;
  }

  invalidatePublicCache(): void {
    this.publicCache = null;
  }

  private nowIso(): string {
    return this.nowProvider().toISOString();
  }

  /**
   * Returns the currently published PricingConfig (or built-in default v0 if none published yet).
   */
  async getPublishedPricingConfig(forceRefresh = false): Promise<PricingConfig> {
    const pub = await this.getPublicSiteConfig(forceRefresh);
    const cfg: PricingConfig = {
      version: pub.pricing.version,
      currency: pub.pricing.currency,
      eurExchangeRate: pub.pricing.eurExchangeRate,
      zones: pub.pricing.zones.map((z) => ({
        id: z.id,
        minKm: z.minKm,
        maxKm: z.maxKm,
        basePriceRsd: z.basePriceRsd,
        ...(z.featured === true ? { featured: true } : {}),
      })),
      extraKmPriceRsd: pub.pricing.extraKmPriceRsd,
      extraStopPriceRsd: pub.pricing.extraStopPriceRsd,
      maxExtraStops: pub.pricing.maxExtraStops,
      ...(pub.pricing.updatedAt ? { updatedAt: pub.pricing.updatedAt } : {}),
    };
    if (cfg.version > 0) {
      this.immutablePricingVersionCache.set(cfg.version, cfg);
    }
    return cfg;
  }

  /**
   * Resolves the EXACT PricingConfig for a signed quote's `pricingVersion` with full integrity
   * verification and strict separation between missing/corrupted versions (HTTP 400) and temporary
   * Firestore unavailability (HTTP 503):
   * - `version === 0`: returns built-in default pricing (before first publish, or in-flight v0 quotes).
   * - `version > 0`: checks immutable in-memory cache, then warm published cache (only if `sources.pricing === 'published'`),
   *   then authoritative `/site_config_versions/pricing_v{version}` in Firestore.
   * - Verifies `versionDoc.domain === 'pricing'`, `versionDoc.version === version`,
   *   `versionDoc.versionId === 'pricing_v' + version`, strict snapshot validation with
   *   `requireMatchingVersion: true`, and `versionDoc.pricingConfigHash` (when stored).
   * - NEVER falls back to current/active pricing if the requested version is missing, corrupted, or unavailable.
   */
  async resolvePricingConfigByVersion(version: number): Promise<PricingVersionResolution> {
    if (!Number.isInteger(version) || version < 0) {
      return {
        ok: false,
        reason: 'invalid_version',
        statusCode: 400,
        error: 'Verzija cenovnika u potpisanoj ponudi nije validna. Kliknite ponovo na "Izračunaj cenu".',
      };
    }
    if (version === 0) {
      const def = buildDefaultPricingConfig();
      return {
        ok: true,
        config: def,
        configHash: computePricingConfigHash(def),
      };
    }

    const cached = this.immutablePricingVersionCache.get(version);
    if (cached) {
      return {
        ok: true,
        config: cached,
        configHash: computePricingConfigHash(cached),
      };
    }

    // Warm published cache fast-path ONLY when it is genuinely published (never degraded/fallback)
    const nowMs = this.nowProvider().getTime();
    if (
      this.publicCache &&
      nowMs < this.publicCache.expiresAtMs &&
      this.publicCache.value.meta.pricingSource === 'published' &&
      this.publicCache.value.pricing.version === version
    ) {
      const pubPricing = this.publicCache.value.pricing;
      const cfg: PricingConfig = {
        version: pubPricing.version,
        currency: pubPricing.currency,
        eurExchangeRate: pubPricing.eurExchangeRate,
        zones: pubPricing.zones.map((z) => ({
          id: z.id,
          minKm: z.minKm,
          maxKm: z.maxKm,
          basePriceRsd: z.basePriceRsd,
          ...(z.featured === true ? { featured: true } : {}),
        })),
        extraKmPriceRsd: pubPricing.extraKmPriceRsd,
        extraStopPriceRsd: pubPricing.extraStopPriceRsd,
        maxExtraStops: pubPricing.maxExtraStops,
        ...(pubPricing.updatedAt ? { updatedAt: pubPricing.updatedAt } : {}),
      };
      this.immutablePricingVersionCache.set(version, cfg);
      return {
        ok: true,
        config: cfg,
        configHash: computePricingConfigHash(cfg),
      };
    }

    // Authoritative lookup of immutable version snapshot (handles both in-flight old quotes
    // after a new publish AND multi-instance cache skew where another instance already published v+1)
    const expectedVersionId = buildVersionId('pricing', version);
    let versionDoc: CmsVersionRecord | null;
    try {
      versionDoc = await this.store.getVersionById(expectedVersionId);
    } catch (err) {
      console.error(
        `[Book&Go CMS] Temporary Firestore error resolving pricing version v${version}:`,
        sanitizeErrorMessage(err)
      );
      return {
        ok: false,
        reason: 'unavailable',
        statusCode: 503,
        error: 'Baza cenovnika je privremeno nedostupna. Pokušajte ponovo za nekoliko sekundi.',
      };
    }

    if (!versionDoc) {
      return {
        ok: false,
        reason: 'not_found',
        statusCode: 400,
        error: 'Verzija cenovnika u potpisanoj ponudi ne postoji. Kliknite ponovo na "Izračunaj cenu".',
      };
    }

    // Strict historical metadata integrity check
    if (
      versionDoc.domain !== 'pricing' ||
      typeof versionDoc.version !== 'number' ||
      !Number.isInteger(versionDoc.version) ||
      versionDoc.version !== version ||
      versionDoc.versionId !== expectedVersionId ||
      !versionDoc.snapshot ||
      typeof versionDoc.snapshot !== 'object' ||
      Array.isArray(versionDoc.snapshot)
    ) {
      console.error(
        `[Book&Go CMS] Integrity failure for historical pricing document ${expectedVersionId}: metadata mismatch.`
      );
      return {
        ok: false,
        reason: 'corrupted',
        statusCode: 400,
        error: 'Istorijska konfiguracija cenovnika nije prošla proveru integriteta. Kliknite ponovo na "Izračunaj cenu".',
      };
    }

    const validated = validatePricingConfigInput(versionDoc.snapshot, version, {
      requireMatchingVersion: true,
    });
    if (!validated.ok || !validated.data) {
      console.error(
        `[Book&Go CMS] Integrity failure for historical pricing document ${expectedVersionId}: ${validated.error || 'invalid snapshot'}`
      );
      return {
        ok: false,
        reason: 'corrupted',
        statusCode: 400,
        error: 'Istorijska konfiguracija cenovnika nije prošla proveru integriteta. Kliknite ponovo na "Izračunaj cenu".',
      };
    }

    const resolved: PricingConfig = {
      ...validated.data,
      version,
    };
    const configHash = computePricingConfigHash(resolved);

    // If the historical version document includes a stored pricingConfigHash, verify exact match
    if (versionDoc.pricingConfigHash !== undefined) {
      if (
        typeof versionDoc.pricingConfigHash !== 'string' ||
        versionDoc.pricingConfigHash !== configHash
      ) {
        console.error(
          `[Book&Go CMS] Integrity failure for historical pricing document ${expectedVersionId}: pricingConfigHash mismatch.`
        );
        return {
          ok: false,
          reason: 'corrupted',
          statusCode: 400,
          error: 'Istorijska konfiguracija cenovnika nije prošla proveru integriteta. Kliknite ponovo na "Izračunaj cenu".',
        };
      }
    }

    this.immutablePricingVersionCache.set(version, resolved);
    return {
      ok: true,
      config: resolved,
      configHash,
    };
  }

  /**
   * Resolves the EXACT PricingConfig for `version`.
   * - Returns `PricingConfig` when found and verified.
   * - Returns `null` when the version is invalid, missing, or fails integrity checks.
   * - Throws `CmsStoreUnavailableError` when Firestore is temporarily unavailable (so callers
   *   never confuse a database outage with a non-existent pricing version).
   */
  async getPricingConfigByVersion(version: number): Promise<PricingConfig | null> {
    const resolution = await this.resolvePricingConfigByVersion(version);
    if (resolution.ok) {
      return resolution.config;
    }
    if (resolution.reason === 'unavailable') {
      throw new CmsStoreUnavailableError(resolution.error);
    }
    return null;
  }

  /**
   * Public read-only endpoint data:
   * - NEVER reads or returns drafts.
   * - Uses explicit allowlist projection so `updatedByUid`, `updatedByEmail`, and `note`
   *   are NEVER exposed in either published or fallback responses.
   */
  async getPublicSiteConfig(forceRefresh = false): Promise<PublicSiteConfigResponse> {
    if (!this.publicCmsOverridesEnabled) {
      const pricing = projectPublicPricing(buildDefaultPricingConfig());
      const content = projectPublicContent(buildDefaultSiteContentConfig());
      return {
        ok: true,
        pricing,
        content,
        meta: {
          pricingSource: 'default',
          contentSource: 'default',
          pricingVersion: pricing.version,
          contentVersion: content.version,
          degraded: false,
        },
      };
    }

    const nowMs = this.nowProvider().getTime();
    if (!forceRefresh && this.publicCache && nowMs < this.publicCache.expiresAtMs) {
      return this.publicCache.value;
    }

    let pricing = projectPublicPricing(buildDefaultPricingConfig());
    let content = projectPublicContent(buildDefaultSiteContentConfig());
    let pricingSource: 'published' | 'default' | 'fallback' = 'default';
    let contentSource: 'published' | 'default' | 'fallback' = 'default';
    let degraded = false;

    const [pricingRes, contentRes] = await Promise.allSettled([
      this.store.getPublishedPricing(),
      this.store.getPublishedContent(),
    ]);

    if (pricingRes.status === 'fulfilled') {
      if (pricingRes.value) {
        const publishedVersion = Number(pricingRes.value.version);
        const validated =
          Number.isInteger(publishedVersion) && publishedVersion >= 0
            ? validatePricingConfigInput(pricingRes.value, publishedVersion, {
                requireMatchingVersion: true,
              })
            : { ok: false as const, error: 'Neispravna verzija objavljenog cenovnika.' };
        if (validated.ok && validated.data) {
          pricing = projectPublicPricing(validated.data, pricingRes.value.updatedAt);
          pricingSource = 'published';
        } else {
          degraded = true;
          pricingSource = 'fallback';
        }
      }
    } else {
      degraded = true;
      pricingSource = 'fallback';
      console.error(
        '[Book&Go CMS] Public pricing read fallback:',
        sanitizeErrorMessage(pricingRes.reason)
      );
    }

    if (contentRes.status === 'fulfilled') {
      if (contentRes.value) {
        const validated = validateSiteContentConfigInput(
          contentRes.value,
          Number(contentRes.value.version || 0)
        );
        if (validated.ok && validated.data) {
          content = projectPublicContent(validated.data, contentRes.value.updatedAt);
          contentSource = 'published';
        } else {
          degraded = true;
          contentSource = 'fallback';
        }
      }
    } else {
      degraded = true;
      contentSource = 'fallback';
      console.error(
        '[Book&Go CMS] Public content read fallback:',
        sanitizeErrorMessage(contentRes.reason)
      );
    }

    const response: PublicSiteConfigResponse = {
      ok: true,
      pricing,
      content,
      meta: {
        pricingSource,
        contentSource,
        pricingVersion: pricing.version,
        contentVersion: content.version,
        degraded,
      },
    };

    if (!degraded && this.publicCacheTtlMs > 0) {
      this.publicCache = {
        value: response,
        expiresAtMs: nowMs + this.publicCacheTtlMs,
      };
    }

    return response;
  }

  async getAdminState(): Promise<CmsServiceResult<AdminCmsStatePayload>> {
    try {
      const [publishedPricing, pricingDraft, publishedContent, contentDraft] = await Promise.all([
        this.store.getPublishedPricing(),
        this.store.getPricingDraft(),
        this.store.getPublishedContent(),
        this.store.getContentDraft(),
      ]);

      const activePricing = publishedPricing ?? buildDefaultPricingConfig();
      const activeContent = publishedContent ?? buildDefaultSiteContentConfig();

      return {
        ok: true,
        statusCode: 200,
        data: {
          pricing: {
            published: activePricing,
            publishedSource: publishedPricing ? 'published' : 'default',
            draft: pricingDraft,
            hasUnpublishedChanges: Boolean(pricingDraft),
          },
          content: {
            published: activeContent,
            publishedSource: publishedContent ? 'published' : 'default',
            draft: contentDraft,
            hasUnpublishedChanges: Boolean(contentDraft),
          },
        },
      };
    } catch (err) {
      return this.handleFirestoreError('Nije moguće učitati CMS stanje iz baze.', err);
    }
  }

  async savePricingDraft(
    actor: CmsActor,
    rawBody: unknown
  ): Promise<CmsServiceResult<{ draft: CmsDraftRecord<PricingConfig>; auditEventId: string }>> {
    if (!this.writesEnabled) {
      return { ok: false, statusCode: 410, error: CMS_DISABLED_ERROR };
    }
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return { ok: false, statusCode: 400, error: 'Telo zahteva mora biti JSON objekat.' };
    }
    const body = rawBody as Record<string, unknown>;

    const baseVersion = parseNonNegativeInt(body.baseVersion);
    if (baseVersion === null) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Obavezno polje "baseVersion" mora biti nenegativan ceo broj.',
      };
    }

    let expectedDraftRevision: number | undefined;
    if (body.expectedDraftRevision !== undefined) {
      const parsedRev = parseNonNegativeInt(body.expectedDraftRevision);
      if (parsedRev === null) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Polje "expectedDraftRevision" mora biti nenegativan ceo broj.',
        };
      }
      expectedDraftRevision = parsedRev;
    }

    const noteCheck = validateNoteInput(body.note);
    if (!noteCheck.ok) {
      return { ok: false, statusCode: 400, error: noteCheck.error };
    }

    const pricingPayload = body.pricing ?? body.data;
    const pricingCheck = validatePricingConfigInput(pricingPayload, baseVersion);
    if (!pricingCheck.ok || !pricingCheck.data) {
      return { ok: false, statusCode: 400, error: pricingCheck.error };
    }

    try {
      const [publishedMeta, draftMeta] = await Promise.all([
        this.store.getPublishedPricingWithMeta(),
        this.store.getPricingDraftWithMeta(),
      ]);

      const currentPublishedVersion = publishedMeta ? Number(publishedMeta.data.version || 0) : 0;
      const currentDraftRevision = draftMeta ? Number(draftMeta.data.draftRevision || 0) : 0;

      if (baseVersion !== currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: `Konflikt verzije cenovnika: konfiguracija je u međuvremenu promenjena (trenutna verzija v${currentPublishedVersion}, poslata baseVersion v${baseVersion}). Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
          currentDraftRevision,
        };
      }

      // First draft accepts omitted expectedDraftRevision or 0; updating an existing draft REQUIRES exact expectedDraftRevision
      if (draftMeta) {
        if (expectedDraftRevision === undefined) {
          return {
            ok: false,
            statusCode: 409,
            error: `Postojeći nacrt cenovnika (revizija #${currentDraftRevision}) zahteva slanje polja "expectedDraftRevision". Ponovo učitajte trenutno stanje.`,
            currentVersion: currentPublishedVersion,
            currentDraftRevision,
          };
        }
        if (expectedDraftRevision !== currentDraftRevision) {
          return {
            ok: false,
            statusCode: 409,
            error: `Nacrt cenovnika je u međuvremenu promenjen (trenutna revizija #${currentDraftRevision}, poslata #${expectedDraftRevision}). Ponovo učitajte trenutno stanje.`,
            currentVersion: currentPublishedVersion,
            currentDraftRevision,
          };
        }
      } else if (expectedDraftRevision !== undefined && expectedDraftRevision !== 0) {
        return {
          ok: false,
          statusCode: 409,
          error: `Nacrt cenovnika je u međuvremenu obrisan ili objavljen (trenutna revizija #0, poslata #${expectedDraftRevision}). Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
          currentDraftRevision: 0,
        };
      }

      const now = this.nowIso();
      const nextDraftRevision = currentDraftRevision + 1;
      const draftData: PricingConfig = {
        ...pricingCheck.data,
        version: currentPublishedVersion,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByEmail: actor.email,
        note: noteCheck.data || '',
      };

      const draftRecord: CmsDraftRecord<PricingConfig> = {
        domain: 'pricing',
        baseVersion: currentPublishedVersion,
        draftRevision: nextDraftRevision,
        data: draftData,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByEmail: actor.email,
        note: noteCheck.data || '',
      };

      const auditRecord: CmsAuditRecord = {
        eventId: buildAuditEventId('pricing'),
        domain: 'pricing',
        action: 'save_draft',
        fromVersion: currentPublishedVersion,
        toVersion: currentPublishedVersion,
        actorUid: actor.uid,
        actorEmail: actor.email,
        actorRole: actor.role,
        timestamp: now,
        summary: `Sačuvan nacrt cenovnika (revizija #${nextDraftRevision}, baza v${currentPublishedVersion}, zona: ${draftData.zones.length}).`,
        note: noteCheck.data || '',
        targetVersion: null,
      };

      await this.store.saveDraftWithAudit({
        domain: 'pricing',
        draftRecord,
        auditRecord,
        existingDraftUpdateTime: draftMeta ? draftMeta.updateTime : null,
        existingPublishedUpdateTime: publishedMeta ? publishedMeta.updateTime : null,
      });

      return {
        ok: true,
        statusCode: 200,
        data: {
          draft: draftRecord,
          auditEventId: auditRecord.eventId,
        },
      };
    } catch (err) {
      if (isConcurrencyConflictError(err)) {
        return {
          ok: false,
          statusCode: 409,
          error:
            'Konfiguracija cenovnika ili nacrt su u međuvremenu promenjeni. Ponovo učitajte trenutno stanje pre čuvanja.',
        };
      }
      return this.handleFirestoreError('Nije moguće sačuvati nacrt cenovnika u Firestore.', err);
    }
  }

  async publishPricing(
    actor: CmsActor,
    rawBody: unknown
  ): Promise<
    CmsServiceResult<{
      published: PricingConfig;
      versionRecord: CmsVersionRecord<PricingConfig>;
      auditEventId: string;
    }>
  > {
    if (!this.writesEnabled) {
      return { ok: false, statusCode: 410, error: CMS_DISABLED_ERROR };
    }
    if (actor.role !== 'owner') {
      return {
        ok: false,
        statusCode: 403,
        error: 'Samo vlasnik sajta može da objavi izmene cenovnika.',
      };
    }

    const body =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : {};

    const baseVersion = parseNonNegativeInt(body.baseVersion);
    if (baseVersion === null) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Obavezno polje "baseVersion" mora biti nenegativan ceo broj.',
      };
    }

    const noteCheck = validateNoteInput(body.note);
    if (!noteCheck.ok) {
      return { ok: false, statusCode: 400, error: noteCheck.error };
    }

    try {
      const [publishedMeta, draftMeta] = await Promise.all([
        this.store.getPublishedPricingWithMeta(),
        this.store.getPricingDraftWithMeta(),
      ]);

      const currentPublishedVersion = publishedMeta ? Number(publishedMeta.data.version || 0) : 0;
      if (baseVersion !== currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: `Konflikt verzije pri objavljivanju cenovnika: konfiguracija je u međuvremenu promenjena (trenutna v${currentPublishedVersion}, poslata baseVersion v${baseVersion}). Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
        };
      }

      if (!draftMeta) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Ne postoji sačuvan nacrt cenovnika za objavljivanje.',
        };
      }

      const draft = draftMeta.data;
      if (draft.baseVersion !== currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: `Sačuvani nacrt cenovnika pripada starijoj verziji (v${draft.baseVersion}) dok je aktivna v${currentPublishedVersion}. Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
        };
      }

      const nextVersion = currentPublishedVersion + 1;
      const revalidated = validatePricingConfigInput(draft.data, nextVersion);
      if (!revalidated.ok || !revalidated.data) {
        return {
          ok: false,
          statusCode: 400,
          error: revalidated.error || 'Nacrt cenovnika nije prošao završnu validaciju.',
        };
      }

      const now = this.nowIso();
      const effectiveNote = noteCheck.data || draft.note || '';
      const publishedDoc: PricingConfig = {
        ...revalidated.data,
        version: nextVersion,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByEmail: actor.email,
        note: effectiveNote,
      };

      const versionRecord: CmsVersionRecord<PricingConfig> = {
        versionId: buildVersionId('pricing', nextVersion),
        domain: 'pricing',
        version: nextVersion,
        sourceAction: 'publish',
        rolledBackFromVersion: null,
        snapshot: publishedDoc,
        pricingConfigHash: computePricingConfigHash(publishedDoc),
        publishedAt: now,
        publishedByUid: actor.uid,
        publishedByEmail: actor.email,
        note: effectiveNote,
      };

      const auditRecord: CmsAuditRecord = {
        eventId: buildAuditEventId('pricing'),
        domain: 'pricing',
        action: 'publish',
        fromVersion: currentPublishedVersion,
        toVersion: nextVersion,
        actorUid: actor.uid,
        actorEmail: actor.email,
        actorRole: actor.role,
        timestamp: now,
        summary: `Objavljen cenovnik v${nextVersion} (prethodna v${currentPublishedVersion}).`,
        note: effectiveNote,
        targetVersion: null,
      };

      await this.store.commitPublishOrRollback({
        domain: 'pricing',
        publishedDoc,
        versionRecord,
        auditRecord,
        existingPublishedUpdateTime: publishedMeta ? publishedMeta.updateTime : null,
        existingDraftUpdateTime: draftMeta.updateTime,
        clearDraft: true,
      });

      this.invalidatePublicCache();

      return {
        ok: true,
        statusCode: 200,
        data: {
          published: publishedDoc,
          versionRecord,
          auditEventId: auditRecord.eventId,
        },
      };
    } catch (err) {
      if (isConcurrencyConflictError(err)) {
        return {
          ok: false,
          statusCode: 409,
          error:
            'Konfiguracija cenovnika ili nacrt su u međuvremenu promenjeni. Objava je bezbedno zaustavljena — ponovo učitajte trenutno stanje.',
        };
      }
      return this.handleFirestoreError('Nije moguće objaviti cenovnik u Firestore.', err);
    }
  }

  async rollbackPricing(
    actor: CmsActor,
    rawBody: unknown
  ): Promise<
    CmsServiceResult<{
      published: PricingConfig;
      versionRecord: CmsVersionRecord<PricingConfig>;
      auditEventId: string;
    }>
  > {
    if (!this.writesEnabled) {
      return { ok: false, statusCode: 410, error: CMS_DISABLED_ERROR };
    }
    if (actor.role !== 'owner') {
      return {
        ok: false,
        statusCode: 403,
        error: 'Samo vlasnik sajta može da vrati prethodnu verziju cenovnika.',
      };
    }

    const body =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : {};

    const baseVersion = parseNonNegativeInt(body.baseVersion);
    if (baseVersion === null) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Obavezno polje "baseVersion" mora biti nenegativan ceo broj.',
      };
    }

    const targetVersion = parsePositiveInt(body.targetVersion);
    if (targetVersion === null) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Obavezno polje "targetVersion" mora biti pozitivan ceo broj.',
      };
    }

    const noteCheck = validateNoteInput(body.note);
    if (!noteCheck.ok) {
      return { ok: false, statusCode: 400, error: noteCheck.error };
    }

    try {
      const [publishedMeta, draftMeta] = await Promise.all([
        this.store.getPublishedPricingWithMeta(),
        this.store.getPricingDraftWithMeta(),
      ]);

      const currentPublishedVersion = publishedMeta ? Number(publishedMeta.data.version || 0) : 0;

      if (baseVersion !== currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: `Konflikt verzije pri vraćanju cenovnika: konfiguracija je u međuvremenu promenjena (trenutna v${currentPublishedVersion}, poslata baseVersion v${baseVersion}). Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
        };
      }

      if (currentPublishedVersion === 0 || targetVersion >= currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 400,
          error: `Ciljna verzija (${targetVersion}) mora biti starija od trenutne objavljene verzije (${currentPublishedVersion}).`,
        };
      }

      const expectedTargetVersionId = buildVersionId('pricing', targetVersion);
      const targetDoc = await this.store.getVersionById(expectedTargetVersionId);
      if (!targetDoc) {
        return {
          ok: false,
          statusCode: 404,
          error: `Istorijska verzija cenovnika v${targetVersion} nije pronađena.`,
        };
      }
      if (
        targetDoc.domain !== 'pricing' ||
        targetDoc.version !== targetVersion ||
        targetDoc.versionId !== expectedTargetVersionId
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: `Istorijska verzija cenovnika v${targetVersion} nije prošla proveru integriteta.`,
        };
      }

      const targetValidated = validatePricingConfigInput(targetDoc.snapshot, targetVersion, {
        requireMatchingVersion: true,
      });
      if (!targetValidated.ok || !targetValidated.data) {
        return {
          ok: false,
          statusCode: 400,
          error: targetValidated.error || 'Ciljna verzija cenovnika nije validna.',
        };
      }
      if (
        targetDoc.pricingConfigHash !== undefined &&
        targetDoc.pricingConfigHash !== computePricingConfigHash(targetValidated.data)
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: `Hash integriteta ciljne verzije cenovnika v${targetVersion} se ne poklapa.`,
        };
      }

      const nextVersion = currentPublishedVersion + 1;
      const revalidated = validatePricingConfigInput(targetValidated.data, nextVersion);
      if (!revalidated.ok || !revalidated.data) {
        return {
          ok: false,
          statusCode: 400,
          error: revalidated.error || 'Ciljna verzija cenovnika nije validna.',
        };
      }

      const now = this.nowIso();
      const effectiveNote =
        noteCheck.data || `Vraćena verzija cenovnika v${targetVersion} kao nova v${nextVersion}.`;

      const publishedDoc: PricingConfig = {
        ...revalidated.data,
        version: nextVersion,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByEmail: actor.email,
        note: effectiveNote,
      };

      const versionRecord: CmsVersionRecord<PricingConfig> = {
        versionId: buildVersionId('pricing', nextVersion),
        domain: 'pricing',
        version: nextVersion,
        sourceAction: 'rollback',
        rolledBackFromVersion: targetVersion,
        snapshot: publishedDoc,
        pricingConfigHash: computePricingConfigHash(publishedDoc),
        publishedAt: now,
        publishedByUid: actor.uid,
        publishedByEmail: actor.email,
        note: effectiveNote,
      };

      const auditRecord: CmsAuditRecord = {
        eventId: buildAuditEventId('pricing'),
        domain: 'pricing',
        action: 'rollback',
        fromVersion: currentPublishedVersion,
        toVersion: nextVersion,
        actorUid: actor.uid,
        actorEmail: actor.email,
        actorRole: actor.role,
        timestamp: now,
        summary: `Vraćen cenovnik sa v${targetVersion} kao nova verzija v${nextVersion}.`,
        note: effectiveNote,
        targetVersion,
      };

      await this.store.commitPublishOrRollback({
        domain: 'pricing',
        publishedDoc,
        versionRecord,
        auditRecord,
        existingPublishedUpdateTime: publishedMeta ? publishedMeta.updateTime : null,
        existingDraftUpdateTime: draftMeta ? draftMeta.updateTime : null,
        clearDraft: true,
      });

      this.invalidatePublicCache();

      return {
        ok: true,
        statusCode: 200,
        data: {
          published: publishedDoc,
          versionRecord,
          auditEventId: auditRecord.eventId,
        },
      };
    } catch (err) {
      if (isConcurrencyConflictError(err)) {
        return {
          ok: false,
          statusCode: 409,
          error:
            'Konfiguracija cenovnika ili nacrt su u međuvremenu promenjeni. Vraćanje verzije je bezbedno zaustavljeno — ponovo učitajte trenutno stanje.',
        };
      }
      return this.handleFirestoreError('Nije moguće vratiti prethodnu verziju cenovnika.', err);
    }
  }

  async saveContentDraft(
    actor: CmsActor,
    rawBody: unknown
  ): Promise<
    CmsServiceResult<{ draft: CmsDraftRecord<SiteContentConfig>; auditEventId: string }>
  > {
    if (!this.writesEnabled) {
      return { ok: false, statusCode: 410, error: CMS_DISABLED_ERROR };
    }
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return { ok: false, statusCode: 400, error: 'Telo zahteva mora biti JSON objekat.' };
    }
    const body = rawBody as Record<string, unknown>;

    const baseVersion = parseNonNegativeInt(body.baseVersion);
    if (baseVersion === null) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Obavezno polje "baseVersion" mora biti nenegativan ceo broj.',
      };
    }

    let expectedDraftRevision: number | undefined;
    if (body.expectedDraftRevision !== undefined) {
      const parsedRev = parseNonNegativeInt(body.expectedDraftRevision);
      if (parsedRev === null) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Polje "expectedDraftRevision" mora biti nenegativan ceo broj.',
        };
      }
      expectedDraftRevision = parsedRev;
    }

    const noteCheck = validateNoteInput(body.note);
    if (!noteCheck.ok) {
      return { ok: false, statusCode: 400, error: noteCheck.error };
    }

    const contentPayload = body.content ?? body.data;
    const contentCheck = validateSiteContentConfigInput(contentPayload, baseVersion);
    if (!contentCheck.ok || !contentCheck.data) {
      return { ok: false, statusCode: 400, error: contentCheck.error };
    }

    try {
      const [publishedMeta, draftMeta] = await Promise.all([
        this.store.getPublishedContentWithMeta(),
        this.store.getContentDraftWithMeta(),
      ]);

      const currentPublishedVersion = publishedMeta ? Number(publishedMeta.data.version || 0) : 0;
      const currentDraftRevision = draftMeta ? Number(draftMeta.data.draftRevision || 0) : 0;

      if (baseVersion !== currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: `Konflikt verzije sadržaja: konfiguracija je u međuvremenu promenjena (trenutna v${currentPublishedVersion}, poslata baseVersion v${baseVersion}). Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
          currentDraftRevision,
        };
      }

      if (draftMeta) {
        if (expectedDraftRevision === undefined) {
          return {
            ok: false,
            statusCode: 409,
            error: `Postojeći nacrt sadržaja (revizija #${currentDraftRevision}) zahteva slanje polja "expectedDraftRevision". Ponovo učitajte trenutno stanje.`,
            currentVersion: currentPublishedVersion,
            currentDraftRevision,
          };
        }
        if (expectedDraftRevision !== currentDraftRevision) {
          return {
            ok: false,
            statusCode: 409,
            error: `Nacrt sadržaja je u međuvremenu promenjen (trenutna revizija #${currentDraftRevision}, poslata #${expectedDraftRevision}). Ponovo učitajte trenutno stanje.`,
            currentVersion: currentPublishedVersion,
            currentDraftRevision,
          };
        }
      } else if (expectedDraftRevision !== undefined && expectedDraftRevision !== 0) {
        return {
          ok: false,
          statusCode: 409,
          error: `Nacrt sadržaja je u međuvremenu obrisan ili objavljen (trenutna revizija #0, poslata #${expectedDraftRevision}). Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
          currentDraftRevision: 0,
        };
      }

      const now = this.nowIso();
      const nextDraftRevision = currentDraftRevision + 1;
      const draftData: SiteContentConfig = {
        ...contentCheck.data,
        version: currentPublishedVersion,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByEmail: actor.email,
        note: noteCheck.data || '',
      };

      const draftRecord: CmsDraftRecord<SiteContentConfig> = {
        domain: 'content',
        baseVersion: currentPublishedVersion,
        draftRevision: nextDraftRevision,
        data: draftData,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByEmail: actor.email,
        note: noteCheck.data || '',
      };

      const auditRecord: CmsAuditRecord = {
        eventId: buildAuditEventId('content'),
        domain: 'content',
        action: 'save_draft',
        fromVersion: currentPublishedVersion,
        toVersion: currentPublishedVersion,
        actorUid: actor.uid,
        actorEmail: actor.email,
        actorRole: actor.role,
        timestamp: now,
        summary: `Sačuvan nacrt sadržaja SR/EN/RU (revizija #${nextDraftRevision}, baza v${currentPublishedVersion}).`,
        note: noteCheck.data || '',
        targetVersion: null,
      };

      await this.store.saveDraftWithAudit({
        domain: 'content',
        draftRecord,
        auditRecord,
        existingDraftUpdateTime: draftMeta ? draftMeta.updateTime : null,
        existingPublishedUpdateTime: publishedMeta ? publishedMeta.updateTime : null,
      });

      return {
        ok: true,
        statusCode: 200,
        data: {
          draft: draftRecord,
          auditEventId: auditRecord.eventId,
        },
      };
    } catch (err) {
      if (isConcurrencyConflictError(err)) {
        return {
          ok: false,
          statusCode: 409,
          error:
            'Konfiguracija sadržaja ili nacrt su u međuvremenu promenjeni. Ponovo učitajte trenutno stanje pre čuvanja.',
        };
      }
      return this.handleFirestoreError('Nije moguće sačuvati nacrt sadržaja u Firestore.', err);
    }
  }

  async publishContent(
    actor: CmsActor,
    rawBody: unknown
  ): Promise<
    CmsServiceResult<{
      published: SiteContentConfig;
      versionRecord: CmsVersionRecord<SiteContentConfig>;
      auditEventId: string;
    }>
  > {
    if (!this.writesEnabled) {
      return { ok: false, statusCode: 410, error: CMS_DISABLED_ERROR };
    }
    if (actor.role !== 'owner') {
      return {
        ok: false,
        statusCode: 403,
        error: 'Samo vlasnik sajta može da objavi izmene sadržaja.',
      };
    }

    const body =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : {};

    const baseVersion = parseNonNegativeInt(body.baseVersion);
    if (baseVersion === null) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Obavezno polje "baseVersion" mora biti nenegativan ceo broj.',
      };
    }

    const noteCheck = validateNoteInput(body.note);
    if (!noteCheck.ok) {
      return { ok: false, statusCode: 400, error: noteCheck.error };
    }

    try {
      const [publishedMeta, draftMeta] = await Promise.all([
        this.store.getPublishedContentWithMeta(),
        this.store.getContentDraftWithMeta(),
      ]);

      const currentPublishedVersion = publishedMeta ? Number(publishedMeta.data.version || 0) : 0;
      if (baseVersion !== currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: `Konflikt verzije pri objavljivanju sadržaja: konfiguracija je u međuvremenu promenjena (trenutna v${currentPublishedVersion}, poslata baseVersion v${baseVersion}). Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
        };
      }

      if (!draftMeta) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Ne postoji sačuvan nacrt sadržaja za objavljivanje.',
        };
      }

      const draft = draftMeta.data;
      if (draft.baseVersion !== currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: `Sačuvani nacrt sadržaja pripada starijoj verziji (v${draft.baseVersion}) dok je aktivna v${currentPublishedVersion}. Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
        };
      }

      const nextVersion = currentPublishedVersion + 1;
      const revalidated = validateSiteContentConfigInput(draft.data, nextVersion);
      if (!revalidated.ok || !revalidated.data) {
        return {
          ok: false,
          statusCode: 400,
          error: revalidated.error || 'Nacrt sadržaja nije prošao završnu validaciju.',
        };
      }

      const now = this.nowIso();
      const effectiveNote = noteCheck.data || draft.note || '';
      const publishedDoc: SiteContentConfig = {
        ...revalidated.data,
        version: nextVersion,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByEmail: actor.email,
        note: effectiveNote,
      };

      const versionRecord: CmsVersionRecord<SiteContentConfig> = {
        versionId: buildVersionId('content', nextVersion),
        domain: 'content',
        version: nextVersion,
        sourceAction: 'publish',
        rolledBackFromVersion: null,
        snapshot: publishedDoc,
        publishedAt: now,
        publishedByUid: actor.uid,
        publishedByEmail: actor.email,
        note: effectiveNote,
      };

      const auditRecord: CmsAuditRecord = {
        eventId: buildAuditEventId('content'),
        domain: 'content',
        action: 'publish',
        fromVersion: currentPublishedVersion,
        toVersion: nextVersion,
        actorUid: actor.uid,
        actorEmail: actor.email,
        actorRole: actor.role,
        timestamp: now,
        summary: `Objavljen sadržaj sajta SR/EN/RU v${nextVersion} (prethodna v${currentPublishedVersion}).`,
        note: effectiveNote,
        targetVersion: null,
      };

      await this.store.commitPublishOrRollback({
        domain: 'content',
        publishedDoc,
        versionRecord,
        auditRecord,
        existingPublishedUpdateTime: publishedMeta ? publishedMeta.updateTime : null,
        existingDraftUpdateTime: draftMeta.updateTime,
        clearDraft: true,
      });

      this.invalidatePublicCache();

      return {
        ok: true,
        statusCode: 200,
        data: {
          published: publishedDoc,
          versionRecord,
          auditEventId: auditRecord.eventId,
        },
      };
    } catch (err) {
      if (isConcurrencyConflictError(err)) {
        return {
          ok: false,
          statusCode: 409,
          error:
            'Konfiguracija sadržaja ili nacrt su u međuvremenu promenjeni. Objava je bezbedno zaustavljena — ponovo učitajte trenutno stanje.',
        };
      }
      return this.handleFirestoreError('Nije moguće objaviti sadržaj u Firestore.', err);
    }
  }

  async rollbackContent(
    actor: CmsActor,
    rawBody: unknown
  ): Promise<
    CmsServiceResult<{
      published: SiteContentConfig;
      versionRecord: CmsVersionRecord<SiteContentConfig>;
      auditEventId: string;
    }>
  > {
    if (!this.writesEnabled) {
      return { ok: false, statusCode: 410, error: CMS_DISABLED_ERROR };
    }
    if (actor.role !== 'owner') {
      return {
        ok: false,
        statusCode: 403,
        error: 'Samo vlasnik sajta može da vrati prethodnu verziju sadržaja.',
      };
    }

    const body =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : {};

    const baseVersion = parseNonNegativeInt(body.baseVersion);
    if (baseVersion === null) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Obavezno polje "baseVersion" mora biti nenegativan ceo broj.',
      };
    }

    const targetVersion = parsePositiveInt(body.targetVersion);
    if (targetVersion === null) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Obavezno polje "targetVersion" mora biti pozitivan ceo broj.',
      };
    }

    const noteCheck = validateNoteInput(body.note);
    if (!noteCheck.ok) {
      return { ok: false, statusCode: 400, error: noteCheck.error };
    }

    try {
      const [publishedMeta, draftMeta] = await Promise.all([
        this.store.getPublishedContentWithMeta(),
        this.store.getContentDraftWithMeta(),
      ]);

      const currentPublishedVersion = publishedMeta ? Number(publishedMeta.data.version || 0) : 0;

      if (baseVersion !== currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 409,
          error: `Konflikt verzije pri vraćanju sadržaja: konfiguracija je u međuvremenu promenjena (trenutna v${currentPublishedVersion}, poslata baseVersion v${baseVersion}). Ponovo učitajte trenutno stanje.`,
          currentVersion: currentPublishedVersion,
        };
      }

      if (currentPublishedVersion === 0 || targetVersion >= currentPublishedVersion) {
        return {
          ok: false,
          statusCode: 400,
          error: `Ciljna verzija (${targetVersion}) mora biti starija od trenutne objavljene verzije (${currentPublishedVersion}).`,
        };
      }

      const targetDoc = await this.store.getVersionById(buildVersionId('content', targetVersion));
      if (!targetDoc || targetDoc.domain !== 'content') {
        return {
          ok: false,
          statusCode: 404,
          error: `Istorijska verzija sadržaja v${targetVersion} nije pronađena.`,
        };
      }

      const nextVersion = currentPublishedVersion + 1;
      const revalidated = validateSiteContentConfigInput(targetDoc.snapshot, nextVersion);
      if (!revalidated.ok || !revalidated.data) {
        return {
          ok: false,
          statusCode: 400,
          error: revalidated.error || 'Ciljna verzija sadržaja nije validna.',
        };
      }

      const now = this.nowIso();
      const effectiveNote =
        noteCheck.data || `Vraćena verzija sadržaja v${targetVersion} kao nova v${nextVersion}.`;

      const publishedDoc: SiteContentConfig = {
        ...revalidated.data,
        version: nextVersion,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByEmail: actor.email,
        note: effectiveNote,
      };

      const versionRecord: CmsVersionRecord<SiteContentConfig> = {
        versionId: buildVersionId('content', nextVersion),
        domain: 'content',
        version: nextVersion,
        sourceAction: 'rollback',
        rolledBackFromVersion: targetVersion,
        snapshot: publishedDoc,
        publishedAt: now,
        publishedByUid: actor.uid,
        publishedByEmail: actor.email,
        note: effectiveNote,
      };

      const auditRecord: CmsAuditRecord = {
        eventId: buildAuditEventId('content'),
        domain: 'content',
        action: 'rollback',
        fromVersion: currentPublishedVersion,
        toVersion: nextVersion,
        actorUid: actor.uid,
        actorEmail: actor.email,
        actorRole: actor.role,
        timestamp: now,
        summary: `Vraćen sadržaj sa v${targetVersion} kao nova verzija v${nextVersion}.`,
        note: effectiveNote,
        targetVersion,
      };

      await this.store.commitPublishOrRollback({
        domain: 'content',
        publishedDoc,
        versionRecord,
        auditRecord,
        existingPublishedUpdateTime: publishedMeta ? publishedMeta.updateTime : null,
        existingDraftUpdateTime: draftMeta ? draftMeta.updateTime : null,
        clearDraft: true,
      });

      this.invalidatePublicCache();

      return {
        ok: true,
        statusCode: 200,
        data: {
          published: publishedDoc,
          versionRecord,
          auditEventId: auditRecord.eventId,
        },
      };
    } catch (err) {
      if (isConcurrencyConflictError(err)) {
        return {
          ok: false,
          statusCode: 409,
          error:
            'Konfiguracija sadržaja ili nacrt su u međuvremenu promenjeni. Vraćanje verzije je bezbedno zaustavljeno — ponovo učitajte trenutno stanje.',
        };
      }
      return this.handleFirestoreError('Nije moguće vratiti prethodnu verziju sadržaja.', err);
    }
  }

  async listVersions(
    domain?: CmsDomain,
    limit = 50
  ): Promise<CmsServiceResult<{ versions: CmsVersionRecord[]; total: number }>> {
    try {
      const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit || 50)));
      const all = await this.store.listVersions(250);
      const filtered = domain ? all.filter((v) => v.domain === domain) : all;
      filtered.sort((a, b) => {
        const timeDiff = String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''));
        if (timeDiff !== 0) return timeDiff;
        return Number(b.version || 0) - Number(a.version || 0);
      });
      return {
        ok: true,
        statusCode: 200,
        data: {
          versions: filtered.slice(0, safeLimit),
          total: filtered.length,
        },
      };
    } catch (err) {
      return this.handleFirestoreError('Nije moguće učitati istoriju CMS verzija.', err);
    }
  }

  async listAuditRecords(
    domain?: CmsDomain,
    limit = 100
  ): Promise<CmsServiceResult<{ events: CmsAuditRecord[]; total: number }>> {
    try {
      const safeLimit = Math.max(1, Math.min(250, Math.trunc(limit || 100)));
      const all = await this.store.listAuditRecords(300);
      const filtered = domain ? all.filter((e) => e.domain === domain) : all;
      filtered.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
      return {
        ok: true,
        statusCode: 200,
        data: {
          events: filtered.slice(0, safeLimit),
          total: filtered.length,
        },
      };
    } catch (err) {
      return this.handleFirestoreError('Nije moguće učitati CMS audit evidenciju.', err);
    }
  }

  private handleFirestoreError(fallbackMessage: string, err: unknown): CmsServiceResult<never> {
    console.error('[Book&Go CMS]', fallbackMessage, sanitizeErrorMessage(err));
    if (err instanceof FirestoreStoreError && err.permissionDenied) {
      return {
        ok: false,
        statusCode: 503,
        error: 'Serverski pristup Firestore CMS kolekcijama nije autorizovan (IAM).',
      };
    }
    return {
      ok: false,
      statusCode: 503,
      error: fallbackMessage,
    };
  }
}
