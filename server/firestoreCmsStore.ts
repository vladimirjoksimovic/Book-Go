import { sanitizeErrorMessage } from './bookingValidation.ts';
import {
  FirestoreStoreError,
  loadFirebaseAppletConfig,
  type FirebaseAppletConfig,
} from './firestoreBookingStore.ts';
import type {
  CmsAuditRecord,
  CmsDomain,
  CmsDraftRecord,
  CmsVersionRecord,
  PricingConfig,
  SiteContentConfig,
} from './cmsTypes.ts';

export const CMS_COLLECTION_CONFIG = 'site_config';
export const CMS_COLLECTION_VERSIONS = 'site_config_versions';
export const CMS_COLLECTION_AUDIT = 'site_config_audit';

export const CMS_DOC_PRICING_PUBLISHED = 'pricing_published';
export const CMS_DOC_PRICING_DRAFT = 'pricing_draft';
export const CMS_DOC_CONTENT_PUBLISHED = 'content_published';
export const CMS_DOC_CONTENT_DRAFT = 'content_draft';

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface FirestoreDocumentResponse {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export interface FirestoreDocWithMeta<T> {
  data: T;
  updateTime: string;
}

function toFirestoreValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      return { nullValue: null };
    }
    if (Number.isInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map((item) => toFirestoreValue(item)),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFirestoreFields(obj: Record<string, unknown>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return fields;
}

function fromFirestoreValue(val: FirestoreValue | undefined): unknown {
  if (!val) return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map((item) => fromFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    const fields = val.mapValue.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function fromFirestoreFields(fields: Record<string, FirestoreValue> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

export interface FirestoreCmsStoreOptions {
  config?: FirebaseAppletConfig;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  serverBearerTokenProvider?: () => Promise<string | null>;
  requireServerIamAuth?: boolean;
}

export interface CmsDraftSaveParams<T extends PricingConfig | SiteContentConfig> {
  domain: CmsDomain;
  draftRecord: CmsDraftRecord<T>;
  auditRecord: CmsAuditRecord;
  /**
   * Exact Firestore updateTime of the draft read before saving, or null if no draft existed.
   * Enforces atomic CAS via `currentDocument: { updateTime }` or `{ exists: false }`.
   */
  existingDraftUpdateTime: string | null;
  /**
   * Exact Firestore updateTime of the published document read before saving, or null if unpublished.
   * Verified in the same atomic commit via `verify` + `currentDocument` so a concurrent publish
   * cannot silently race with a draft save.
   */
  existingPublishedUpdateTime: string | null;
}

export interface CmsAtomicPublishParams {
  domain: CmsDomain;
  publishedDoc: PricingConfig | SiteContentConfig;
  versionRecord: CmsVersionRecord;
  auditRecord: CmsAuditRecord;
  /**
   * Exact Firestore updateTime of the published doc read before publish/rollback, or null if v0.
   * Enforces atomic CAS via `currentDocument: { updateTime }` or `{ exists: false }`.
   */
  existingPublishedUpdateTime: string | null;
  /**
   * Exact Firestore updateTime of the draft doc read before publish/rollback, or null if no draft existed.
   * When clearDraft is true:
   * - non-null => `delete` with `currentDocument: { updateTime }` (blocks deleting a newer draft)
   * - null     => `verify` with `currentDocument: { exists: false }` (blocks racing with a newly created draft)
   */
  existingDraftUpdateTime: string | null;
  clearDraft: boolean;
}

/**
 * Dedicated Firestore REST/IAM persistence adapter for Book&Go CMS collections:
 * - /site_config/pricing_published
 * - /site_config/pricing_draft
 * - /site_config/content_published
 * - /site_config/content_draft
 * - /site_config_versions/{versionId} (immutable: currentDocument.exists = false)
 * - /site_config_audit/{eventId} (immutable: currentDocument.exists = false)
 *
 * Uses strict Firestore Compare-And-Swap (CAS) preconditions (`updateTime`, `exists: false`,
 * and `verify`) inside atomic `:commit` batches so concurrent draft/publish/rollback requests
 * never suffer lost updates or partial commits.
 */
export class FirestoreCmsStore {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly serverBearerTokenProvider?: () => Promise<string | null>;
  private readonly requireServerIamAuth: boolean;

  constructor(options: FirestoreCmsStoreOptions = {}) {
    const cfg = options.config ?? loadFirebaseAppletConfig();
    this.projectId = cfg.projectId;
    this.databaseId = cfg.firestoreDatabaseId || '(default)';
    this.apiKey = (cfg.apiKey || '').trim();
    this.baseUrl = (options.baseUrl || 'https://firestore.googleapis.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.serverBearerTokenProvider = options.serverBearerTokenProvider;
    this.requireServerIamAuth = Boolean(options.requireServerIamAuth);
  }

  private get databasePath(): string {
    return `projects/${this.projectId}/databases/${this.databaseId}`;
  }

  private get documentsBasePath(): string {
    return `${this.databasePath}/documents`;
  }

  private buildUrl(suffix: string): string {
    const base = `${this.baseUrl}/v1/${this.documentsBasePath}${suffix}`;
    if (!this.apiKey) {
      return base;
    }
    const sep = suffix.includes('?') ? '&' : '?';
    return `${base}${sep}key=${encodeURIComponent(this.apiKey)}`;
  }

  private docName(collection: string, docId: string): string {
    return `${this.documentsBasePath}/${collection}/${docId}`;
  }

  private async getServerAuthHeaders(): Promise<Record<string, string>> {
    if (!this.serverBearerTokenProvider) {
      if (this.requireServerIamAuth) {
        throw new FirestoreStoreError(
          'Serverska Google Cloud IAM autentifikacija za CMS Firestore nije konfigurisana.',
          503,
          false,
          true
        );
      }
      return {};
    }
    const token = await this.serverBearerTokenProvider();
    if (!token) {
      if (this.requireServerIamAuth) {
        throw new FirestoreStoreError(
          'Nije moguće pribaviti Google Cloud IAM pristupni token za CMS Firestore.',
          503,
          false,
          true
        );
      }
      return {};
    }
    return { Authorization: `Bearer ${token}` };
  }

  private async requestFirestore(
    url: string,
    init: RequestInit
  ): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new FirestoreStoreError(`Firestore CMS nedostupan: ${sanitizeErrorMessage(err)}`, 503);
    }

    const bodyText = await res.text().catch(() => '');
    let parsed: Record<string, unknown> = {};
    if (bodyText) {
      try {
        parsed = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
    }

    if (!res.ok) {
      const errorObj = (parsed.error as Record<string, unknown> | undefined) || {};
      const statusText = String(errorObj.status || '');
      const messageText = sanitizeErrorMessage(
        errorObj.message || `Firestore CMS HTTP ${res.status}`,
        180
      );
      const alreadyExists = res.status === 409 || statusText === 'ALREADY_EXISTS';
      const preconditionFailed =
        res.status === 412 ||
        statusText === 'FAILED_PRECONDITION' ||
        statusText === 'ABORTED';
      const permissionDenied =
        res.status === 401 ||
        res.status === 403 ||
        statusText === 'PERMISSION_DENIED' ||
        statusText === 'UNAUTHENTICATED';
      throw new FirestoreStoreError(
        messageText,
        res.status,
        alreadyExists,
        permissionDenied,
        preconditionFailed
      );
    }

    return parsed;
  }

  /**
   * Reads a Firestore document together with its authoritative server-side `updateTime`
   * metadata for strict Compare-And-Swap (CAS) concurrency control.
   */
  async getDocWithMeta<T = Record<string, unknown>>(
    collection: string,
    docId: string
  ): Promise<FirestoreDocWithMeta<T> | null> {
    const headers = await this.getServerAuthHeaders();
    const url = this.buildUrl(`/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`);
    try {
      const parsed = (await this.requestFirestore(url, {
        method: 'GET',
        headers,
      })) as FirestoreDocumentResponse;
      const updateTime = typeof parsed.updateTime === 'string' ? parsed.updateTime.trim() : '';
      if (!updateTime) {
        throw new FirestoreStoreError(
          `Firestore dokument ${collection}/${docId} ne sadrži updateTime metapodatak potreban za CAS zaštitu.`,
          503
        );
      }
      return {
        data: fromFirestoreFields(parsed.fields) as unknown as T,
        updateTime,
      };
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.statusCode === 404) {
        return null;
      }
      throw err;
    }
  }

  private async listCollectionDocs(
    collection: string,
    maxDocs = 200
  ): Promise<Record<string, unknown>[]> {
    const headers = await this.getServerAuthHeaders();
    const results: Record<string, unknown>[] = [];
    let pageToken = '';

    for (let page = 0; page < 10 && results.length < maxDocs; page++) {
      const pageSize = Math.min(100, maxDocs - results.length);
      const query = new URLSearchParams({ pageSize: String(pageSize) });
      if (pageToken) {
        query.set('pageToken', pageToken);
      }
      const url = this.buildUrl(`/${encodeURIComponent(collection)}?${query.toString()}`);
      const parsed = await this.requestFirestore(url, {
        method: 'GET',
        headers,
      });

      const docs = Array.isArray(parsed.documents)
        ? (parsed.documents as FirestoreDocumentResponse[])
        : [];
      for (const doc of docs) {
        results.push(fromFirestoreFields(doc.fields));
      }

      const nextToken = typeof parsed.nextPageToken === 'string' ? parsed.nextPageToken : '';
      if (!nextToken || docs.length === 0) break;
      pageToken = nextToken;
    }

    return results;
  }

  async getPublishedPricingWithMeta(): Promise<FirestoreDocWithMeta<PricingConfig> | null> {
    return this.getDocWithMeta<PricingConfig>(CMS_COLLECTION_CONFIG, CMS_DOC_PRICING_PUBLISHED);
  }

  async getPricingDraftWithMeta(): Promise<FirestoreDocWithMeta<CmsDraftRecord<PricingConfig>> | null> {
    return this.getDocWithMeta<CmsDraftRecord<PricingConfig>>(
      CMS_COLLECTION_CONFIG,
      CMS_DOC_PRICING_DRAFT
    );
  }

  async getPublishedContentWithMeta(): Promise<FirestoreDocWithMeta<SiteContentConfig> | null> {
    return this.getDocWithMeta<SiteContentConfig>(CMS_COLLECTION_CONFIG, CMS_DOC_CONTENT_PUBLISHED);
  }

  async getContentDraftWithMeta(): Promise<
    FirestoreDocWithMeta<CmsDraftRecord<SiteContentConfig>> | null
  > {
    return this.getDocWithMeta<CmsDraftRecord<SiteContentConfig>>(
      CMS_COLLECTION_CONFIG,
      CMS_DOC_CONTENT_DRAFT
    );
  }

  async getPublishedPricing(): Promise<PricingConfig | null> {
    const meta = await this.getPublishedPricingWithMeta();
    return meta ? meta.data : null;
  }

  async getPricingDraft(): Promise<CmsDraftRecord<PricingConfig> | null> {
    const meta = await this.getPricingDraftWithMeta();
    return meta ? meta.data : null;
  }

  async getPublishedContent(): Promise<SiteContentConfig | null> {
    const meta = await this.getPublishedContentWithMeta();
    return meta ? meta.data : null;
  }

  async getContentDraft(): Promise<CmsDraftRecord<SiteContentConfig> | null> {
    const meta = await this.getContentDraftWithMeta();
    return meta ? meta.data : null;
  }

  async getVersionById(versionId: string): Promise<CmsVersionRecord | null> {
    const meta = await this.getDocWithMeta<CmsVersionRecord>(CMS_COLLECTION_VERSIONS, versionId);
    return meta ? meta.data : null;
  }

  /**
   * Atomically saves a draft + immutable audit record with strict Firestore CAS preconditions:
   * 1) Draft document: `currentDocument: { updateTime }` if updating, or `{ exists: false }` if creating.
   * 2) Published document: `verify` with `currentDocument: { updateTime }` or `{ exists: false }`
   *    so a concurrent publish invalidates the stale draft save atomically.
   * 3) Audit document: `currentDocument: { exists: false }` (immutable).
   */
  async saveDraftWithAudit<T extends PricingConfig | SiteContentConfig>(
    params: CmsDraftSaveParams<T>
  ): Promise<void> {
    const headers = await this.getServerAuthHeaders();
    const draftDocId = params.domain === 'pricing' ? CMS_DOC_PRICING_DRAFT : CMS_DOC_CONTENT_DRAFT;
    const publishedDocId =
      params.domain === 'pricing' ? CMS_DOC_PRICING_PUBLISHED : CMS_DOC_CONTENT_PUBLISHED;

    const writes: Array<Record<string, unknown>> = [
      {
        update: {
          name: this.docName(CMS_COLLECTION_CONFIG, draftDocId),
          fields: toFirestoreFields(params.draftRecord as unknown as Record<string, unknown>),
        },
        currentDocument: params.existingDraftUpdateTime
          ? { updateTime: params.existingDraftUpdateTime }
          : { exists: false },
      },
      {
        verify: this.docName(CMS_COLLECTION_CONFIG, publishedDocId),
        currentDocument: params.existingPublishedUpdateTime
          ? { updateTime: params.existingPublishedUpdateTime }
          : { exists: false },
      },
      {
        update: {
          name: this.docName(CMS_COLLECTION_AUDIT, params.auditRecord.eventId),
          fields: toFirestoreFields(params.auditRecord as unknown as Record<string, unknown>),
        },
        currentDocument: { exists: false },
      },
    ];

    const url = this.buildUrl(':commit');
    await this.requestFirestore(url, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes }),
    });
  }

  /**
   * Atomically executes publish or rollback in a single Firestore `:commit` batch with strict CAS:
   * 1) Version snapshot: `update` with `currentDocument: { exists: false }` (immutable history).
   * 2) Published document: `update` with `currentDocument: { updateTime }` or `{ exists: false }`.
   * 3) Audit record: `update` with `currentDocument: { exists: false }` (immutable audit).
   * 4) Draft guard (when clearDraft is true):
   *    - If draft existed at read time: `delete` with `currentDocument: { updateTime: existingDraftUpdateTime }`
   *      so any newer draft saved concurrently aborts the entire commit instead of being deleted!
   *    - If no draft existed at read time: `verify` with `currentDocument: { exists: false }`
   *      so any draft created concurrently aborts the commit safely!
   */
  async commitPublishOrRollback(params: CmsAtomicPublishParams): Promise<void> {
    const headers = await this.getServerAuthHeaders();
    const publishedDocId =
      params.domain === 'pricing' ? CMS_DOC_PRICING_PUBLISHED : CMS_DOC_CONTENT_PUBLISHED;
    const draftDocId =
      params.domain === 'pricing' ? CMS_DOC_PRICING_DRAFT : CMS_DOC_CONTENT_DRAFT;

    const writes: Array<Record<string, unknown>> = [
      {
        update: {
          name: this.docName(CMS_COLLECTION_VERSIONS, params.versionRecord.versionId),
          fields: toFirestoreFields(params.versionRecord as unknown as Record<string, unknown>),
        },
        currentDocument: { exists: false },
      },
      {
        update: {
          name: this.docName(CMS_COLLECTION_CONFIG, publishedDocId),
          fields: toFirestoreFields(params.publishedDoc as unknown as Record<string, unknown>),
        },
        currentDocument: params.existingPublishedUpdateTime
          ? { updateTime: params.existingPublishedUpdateTime }
          : { exists: false },
      },
      {
        update: {
          name: this.docName(CMS_COLLECTION_AUDIT, params.auditRecord.eventId),
          fields: toFirestoreFields(params.auditRecord as unknown as Record<string, unknown>),
        },
        currentDocument: { exists: false },
      },
    ];

    if (params.clearDraft) {
      if (params.existingDraftUpdateTime) {
        writes.push({
          delete: this.docName(CMS_COLLECTION_CONFIG, draftDocId),
          currentDocument: { updateTime: params.existingDraftUpdateTime },
        });
      } else {
        writes.push({
          verify: this.docName(CMS_COLLECTION_CONFIG, draftDocId),
          currentDocument: { exists: false },
        });
      }
    }

    const url = this.buildUrl(':commit');
    await this.requestFirestore(url, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes }),
    });
  }

  async listVersions(limit = 100): Promise<CmsVersionRecord[]> {
    const docs = await this.listCollectionDocs(CMS_COLLECTION_VERSIONS, Math.min(250, limit));
    return docs as unknown as CmsVersionRecord[];
  }

  async listAuditRecords(limit = 150): Promise<CmsAuditRecord[]> {
    const docs = await this.listCollectionDocs(CMS_COLLECTION_AUDIT, Math.min(300, limit));
    return docs as unknown as CmsAuditRecord[];
  }
}
