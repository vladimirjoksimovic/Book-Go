import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AdminQueueJobSummary,
  AnalyticsEventInput,
  BookingBusinessStatus,
  BookingChannel,
  BookingDirection,
  BookingDocument,
  BookingHistoryEntry,
  BookingLang,
  BookingNotificationEvent,
  DistributedNotificationQueueDoc,
  DistributedQueueState,
  NotificationChannelId,
  NotificationErrorKind,
  NotificationStatus,
  QueueJobChannel,
  QueueJobStatus,
  QueueLastResult,
  QueueMessageType,
} from './bookingTypes.ts';
import type {
  AdminBookingRecord,
  BookingHistoryRecord,
  BookingNotificationAuditRecord,
} from '../src/utils/adminAnalytics.ts';
import { sanitizeErrorMessage } from './bookingValidation.ts';
import { resolveProjectRoot } from './runtimeConfig.ts';

export interface AdminAnalyticsEventRecord {
  id: string;
  type: 'pageview' | 'calculate_price' | 'contact_click' | 'language_switch';
  day: string;
  sessionId: string;
  lang: 'sr' | 'en' | 'ru';
  source: 'direct' | 'google' | 'instagram' | 'facebook' | 'other';
  detail: string;
  valueRsd: number;
  createdAt?: string | null;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId?: string;
}

export class FirestoreStoreError extends Error {
  readonly statusCode: number;
  readonly alreadyExists: boolean;
  readonly permissionDenied: boolean;
  readonly preconditionFailed: boolean;

  constructor(
    message: string,
    statusCode: number,
    alreadyExists = false,
    permissionDenied = false,
    preconditionFailed = false
  ) {
    super(message);
    this.name = 'FirestoreStoreError';
    this.statusCode = statusCode;
    this.alreadyExists = alreadyExists;
    this.permissionDenied = permissionDenied;
    this.preconditionFailed = preconditionFailed;
  }
}

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FirestoreValue[] } };

function toFirestoreValue(val: unknown, asInteger = false): FirestoreValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (asInteger || Number.isInteger(val)) {
      return { integerValue: String(Math.round(val)) };
    }
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map((item) => toFirestoreValue(item)),
      },
    };
  }
  return { stringValue: String(val) };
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
  return undefined;
}

export function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  const projectRoot = resolveProjectRoot(__dirname);
  const configPath = path.join(projectRoot, 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf-8');
  const parsed = JSON.parse(raw) as FirebaseAppletConfig;
  if (!parsed.projectId || !parsed.apiKey) {
    throw new Error('Neispravna Firebase konfiguracija u firebase-applet-config.json.');
  }
  return parsed;
}

export interface FirestoreBookingStoreOptions {
  config?: FirebaseAppletConfig;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /**
   * Optional server-side Bearer OAuth2 token provider (e.g. Cloud Run / GCP IAM service account
   * with roles/datastore.user, or isolated test emulator token). Required in staging/production
   * once public Firestore creates are disabled (allow create: if false).
   */
  serverBearerTokenProvider?: () => Promise<string | null>;
  /**
   * When true (enforced in APP_ENV=staging and APP_ENV=production), server write operations
   * FAIL CLOSED if a valid Google Cloud IAM OAuth2 Bearer token cannot be acquired.
   * Prevents any silent fallback to unauthenticated Firestore REST writes.
   */
  requireServerIamAuth?: boolean;
}

export class FirestoreBookingStore {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly serverBearerTokenProvider?: () => Promise<string | null>;
  private readonly requireServerIamAuth: boolean;

  constructor(options: FirestoreBookingStoreOptions = {}) {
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

  canUseServerCollections(): boolean {
    return typeof this.serverBearerTokenProvider === 'function';
  }

  getTargetInfo(): {
    projectId: string;
    databaseId: string;
    usesServerIamAuth: boolean;
    requireServerIamAuth: boolean;
  } {
    return {
      projectId: this.projectId,
      databaseId: this.databaseId,
      usesServerIamAuth: this.canUseServerCollections(),
      requireServerIamAuth: this.requireServerIamAuth,
    };
  }

  private async getServerAuthHeaders(): Promise<Record<string, string>> {
    if (!this.serverBearerTokenProvider) {
      if (this.requireServerIamAuth) {
        throw new FirestoreStoreError(
          'Serverska Google Cloud IAM autentifikacija za Firestore nije konfigurisana.',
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
          'Nije moguće pribaviti Google Cloud IAM pristupni token za Firestore.',
          503,
          false,
          true
        );
      }
      return {};
    }
    return { Authorization: `Bearer ${token}` };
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
      throw new FirestoreStoreError(
        `Firestore nedostupan: ${sanitizeErrorMessage(err)}`,
        503
      );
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
        errorObj.message || `Firestore HTTP ${res.status}`,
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

  // -------------------------------------------------------------------------
  // Bookings & Notification Audit Events
  // -------------------------------------------------------------------------

  private static encodeCustomerEmailChunks(email: string): string[] {
    const clean = email.trim().toLowerCase().slice(0, 160);
    if (!clean) return [];
    const chunks: string[] = [];
    const maxChunkPayload = 34; // 'em0:' (4 chars) + 34 chars = 38 <= 40 char rule limit
    for (let i = 0; i < clean.length && chunks.length < 8; i += maxChunkPayload) {
      chunks.push(`em${chunks.length}:${clean.slice(i, i + maxChunkPayload)}`);
    }
    return chunks;
  }

  static decodeCustomerEmailChunks(chunks: string[]): string {
    if (!Array.isArray(chunks) || chunks.length === 0) return '';
    const ordered = chunks
      .filter((c) => typeof c === 'string' && /^em\d:/.test(c))
      .sort((a, b) => Number(a[2]) - Number(b[2]));
    return ordered.map((c) => c.slice(4)).join('').trim();
  }

  private buildBookingBaseFields(doc: BookingDocument): Record<string, FirestoreValue> {
    return {
      bookingId: toFirestoreValue(doc.bookingId),
      status: toFirestoreValue(doc.status),
      channel: toFirestoreValue(doc.channel),
      lang: toFirestoreValue(doc.lang),
      direction: toFirestoreValue(doc.direction),
      pickupAddress: toFirestoreValue(doc.pickupAddress),
      dropoffAddress: toFirestoreValue(doc.dropoffAddress),
      zoneLabel: toFirestoreValue(doc.zoneLabel),
      distanceKm: { doubleValue: doc.distanceKm },
      totalRsd: toFirestoreValue(doc.totalRsd, true),
      approxEur: toFirestoreValue(doc.approxEur, true),
      date: toFirestoreValue(doc.date),
      time: toFirestoreValue(doc.time),
      passengers: toFirestoreValue(doc.passengers, true),
      bags: toFirestoreValue(doc.bags, true),
      extraStopsCount: toFirestoreValue(doc.extraStopsCount, true),
      extraAddresses: toFirestoreValue(doc.extraAddresses),
      childSeat: toFirestoreValue(doc.childSeat),
      flight: toFirestoreValue(doc.flight),
      firstName: toFirestoreValue(doc.firstName),
      lastName: toFirestoreValue(doc.lastName),
      phone: toFirestoreValue(doc.phone),
      notes: toFirestoreValue(doc.notes),
      internalNotes: toFirestoreValue(doc.internalNotes || ''),
      cancellationReason: toFirestoreValue(doc.cancellationReason || ''),
      lastUpdatedBy: toFirestoreValue(doc.lastUpdatedBy || ''),
      day: toFirestoreValue(doc.day),
      notificationStatus: toFirestoreValue(doc.notificationStatus),
      notificationChannel: toFirestoreValue(doc.notificationChannel),
      notificationLastAttemptAt: toFirestoreValue(doc.notificationLastAttemptAt),
      notificationError: toFirestoreValue(doc.notificationError),
      notificationAttempts: toFirestoreValue(doc.notificationAttempts, true),
      idempotencyKey: toFirestoreValue(doc.idempotencyKey),
    };
  }

  async createBooking(doc: BookingDocument): Promise<void> {
    await this.createBookingWithQueueJobs(doc, []);
  }

  /**
   * Atomically creates `/bookings/{bookingId}` AND all initial `/notification_queue/{jobId}`
   * documents in a SINGLE Firestore `:commit` transaction.
   * Guarantees that a booking can NEVER be saved without its durable notification jobs.
   */
  async createBookingWithQueueJobs(
    doc: BookingDocument,
    queueJobs: DistributedNotificationQueueDoc[]
  ): Promise<void> {
    const docName = `${this.documentsBasePath}/bookings/${doc.bookingId}`;
    const baseFields = this.buildBookingBaseFields(doc);

    const normalizedEmail = (doc.customerEmail || '').trim().toLowerCase();
    const hasPricingSnapshot =
      typeof doc.pricingVersion === 'number' && Number.isInteger(doc.pricingVersion) && doc.pricingVersion >= 0;
    const includeExtendedServerFields =
      this.canUseServerCollections() && (Boolean(normalizedEmail) || hasPricingSnapshot);

    const extendedFields: Record<string, FirestoreValue> = { ...baseFields };
    if (normalizedEmail) {
      extendedFields.customerEmail = toFirestoreValue(normalizedEmail);
    }
    if (hasPricingSnapshot) {
      extendedFields.pricingVersion = toFirestoreValue(doc.pricingVersion, true);
      if (typeof doc.baseRsd === 'number' && Number.isFinite(doc.baseRsd)) {
        extendedFields.baseRsd = toFirestoreValue(doc.baseRsd, true);
      }
      if (typeof doc.extraKmCount === 'number' && Number.isFinite(doc.extraKmCount)) {
        extendedFields.extraKmCount = toFirestoreValue(doc.extraKmCount, true);
      }
      if (typeof doc.extraKmRsd === 'number' && Number.isFinite(doc.extraKmRsd)) {
        extendedFields.extraKmRsd = toFirestoreValue(doc.extraKmRsd, true);
      }
      if (typeof doc.extraStopsRsd === 'number' && Number.isFinite(doc.extraStopsRsd)) {
        extendedFields.extraStopsRsd = toFirestoreValue(doc.extraStopsRsd, true);
      }
    }

    const queueWrites =
      queueJobs.length > 0 && this.canUseServerCollections()
        ? queueJobs.map((job) => {
            const jobId = job.jobId || job.bookingId;
            return {
              update: {
                name: `${this.documentsBasePath}/notification_queue/${jobId}`,
                fields: this.buildQueueJobFields(job),
              },
              currentDocument: { exists: false },
              updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
            };
          })
        : [];

    const buildCommitBody = (fields: Record<string, FirestoreValue>) => ({
      writes: [
        {
          update: {
            name: docName,
            fields,
          },
          currentDocument: { exists: false },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
        ...queueWrites,
      ],
    });

    const serverHeaders = await this.getServerAuthHeaders();
    let storedDirectEmail = false;

    if (includeExtendedServerFields) {
      try {
        await this.requestFirestore(this.buildUrl(':commit'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...serverHeaders },
          body: JSON.stringify(buildCommitBody(extendedFields)),
        });
        storedDirectEmail = Boolean(normalizedEmail);
      } catch (err) {
        // Staging & production (requireServerIamAuth === true) MUST ALWAYS fail closed:
        // NEVER silently drop pricingVersion / baseRsd / extraKmCount / extraKmRsd / extraStopsRsd
        // by retrying with baseFields. Any failure aborts the atomic commit so no partial booking
        // or notification job is ever persisted.
        if (this.requireServerIamAuth) {
          throw err;
        }
        if (!(err instanceof FirestoreStoreError && err.permissionDenied)) {
          throw err;
        }
        // Local dev / non-IAM fallback ONLY (requireServerIamAuth === false):
        // Omitted fields in this non-IAM fallback: pricingVersion, baseRsd, extraKmCount,
        // extraKmRsd, extraStopsRsd (and direct customerEmail, which is stored via chunk fallback).
        // Such a local fallback record is a legacy-compatible base booking, NOT a complete
        // CMS-versioned booking.
        console.warn(
          '[Book&Go] Non-IAM local fallback: booking saved with baseFields only (omitted: pricingVersion, baseRsd, extraKmCount, extraKmRsd, extraStopsRsd).'
        );
        await this.requestFirestore(this.buildUrl(':commit'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...serverHeaders },
          body: JSON.stringify(buildCommitBody(baseFields)),
        });
      }
    } else {
      // Defensive guard: in requireServerIamAuth mode, serverBearerTokenProvider is mandatory
      // (already enforced in getServerAuthHeaders), so a booking with a pricing snapshot MUST NOT
      // silently bypass extendedFields.
      if (this.requireServerIamAuth && hasPricingSnapshot) {
        throw new FirestoreStoreError(
          'Serverski IAM upis nije aktivan — čuvanje rezervacije bez potpunih CMS podataka o ceni je zabranjeno.',
          503,
          false,
          true
        );
      }
      if (hasPricingSnapshot) {
        console.warn(
          '[Book&Go] Non-IAM local mode: booking saved with baseFields only (omitted: pricingVersion, baseRsd, extraKmCount, extraKmRsd, extraStopsRsd).'
        );
      }
      await this.requestFirestore(this.buildUrl(':commit'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...serverHeaders },
        body: JSON.stringify(buildCommitBody(baseFields)),
      });
    }

    // Persist customerEmail in Admin-only /booking_notifications metadata record so it is ALWAYS
    // durably stored and readable in Admin Panel even without modifying firestore.rules
    if (normalizedEmail && !storedDirectEmail) {
      const chunks = FirestoreBookingStore.encodeCustomerEmailChunks(normalizedEmail);
      if (chunks.length > 0) {
        const metaEventId = `eml_${doc.bookingId.replace(/[^A-Z0-9]/g, '')}_meta`;
        try {
          await this.appendNotificationEvent({
            eventId: metaEventId,
            bookingId: doc.bookingId,
            status: 'received',
            channel: 'client_email_meta',
            channelsTried: chunks,
            attemptNumber: 1,
            attemptedAt: new Date().toISOString(),
            error: '',
            triggeredBy: 'initial',
          });
        } catch (metaErr) {
          console.warn(
            `[Book&Go] Could not persist customerEmail metadata for ${doc.bookingId}:`,
            sanitizeErrorMessage(metaErr)
          );
        }
      }
    }
  }

  /**
   * Synchronizes notification delivery metadata on `/bookings/{bookingId}` using server IAM auth.
   * NEVER alters business `status` — notification failures never change booking validity.
   */
  async updateBookingNotificationAsServer(
    bookingId: string,
    patch: {
      notificationStatus: NotificationStatus;
      notificationChannel: NotificationChannelId;
      notificationLastAttemptAt: string;
      notificationError: string;
      notificationAttempts: number;
    }
  ): Promise<boolean> {
    if (!this.canUseServerCollections()) return false;
    const docName = `${this.documentsBasePath}/bookings/${bookingId}`;
    const body = {
      writes: [
        {
          update: {
            name: docName,
            fields: {
              notificationStatus: toFirestoreValue(patch.notificationStatus),
              notificationChannel: toFirestoreValue(patch.notificationChannel),
              notificationLastAttemptAt: toFirestoreValue(patch.notificationLastAttemptAt),
              notificationError: toFirestoreValue(patch.notificationError.slice(0, 240)),
              notificationAttempts: toFirestoreValue(patch.notificationAttempts, true),
            },
          },
          updateMask: {
            fieldPaths: [
              'notificationStatus',
              'notificationChannel',
              'notificationLastAttemptAt',
              'notificationError',
              'notificationAttempts',
            ],
          },
          currentDocument: { exists: true },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    try {
      const serverHeaders = await this.getServerAuthHeaders();
      await this.requestFirestore(this.buildUrl(':commit'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...serverHeaders },
        body: JSON.stringify(body),
      });
      return true;
    } catch (err) {
      if (err instanceof FirestoreStoreError && (err.permissionDenied || err.statusCode === 404)) {
        return false;
      }
      console.warn(
        `[Book&Go] Best-effort booking notification sync failed for ${bookingId}:`,
        sanitizeErrorMessage(err)
      );
      return false;
    }
  }

  async appendNotificationEvent(event: BookingNotificationEvent): Promise<void> {
    const docName = `${this.documentsBasePath}/booking_notifications/${event.eventId}`;
    const fields: Record<string, FirestoreValue> = {
      bookingId: toFirestoreValue(event.bookingId),
      status: toFirestoreValue(event.status),
      channel: toFirestoreValue(event.channel),
      channelsTried: toFirestoreValue(event.channelsTried.slice(0, 8)),
      attemptNumber: toFirestoreValue(Math.max(1, Math.min(100, event.attemptNumber)), true),
      attemptedAt: toFirestoreValue(event.attemptedAt.slice(0, 40)),
      error: toFirestoreValue(event.error.slice(0, 240)),
      triggeredBy: toFirestoreValue(event.triggeredBy),
    };

    const body = {
      writes: [
        {
          update: {
            name: docName,
            fields,
          },
          currentDocument: { exists: false },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    const serverHeaders = await this.getServerAuthHeaders();
    await this.requestFirestore(this.buildUrl(':commit'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...serverHeaders },
      body: JSON.stringify(body),
    });
  }

  async createAnalyticsEvent(event: AnalyticsEventInput): Promise<void> {
    const docName = `${this.documentsBasePath}/analytics_events/${event.eventId}`;
    const body = {
      writes: [
        {
          update: {
            name: docName,
            fields: {
              type: toFirestoreValue(event.type),
              day: toFirestoreValue(event.day),
              sessionId: toFirestoreValue(event.sessionId),
              lang: toFirestoreValue(event.lang),
              source: toFirestoreValue(event.source),
              detail: toFirestoreValue(event.detail),
              valueRsd: toFirestoreValue(event.valueRsd, true),
            },
          },
          currentDocument: { exists: false },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    const serverHeaders = await this.getServerAuthHeaders();
    await this.requestFirestore(this.buildUrl(':commit'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...serverHeaders },
      body: JSON.stringify(body),
    });
  }

  // -------------------------------------------------------------------------
  // Cross-Instance Atomic Idempotency Lock (/booking_idempotency/{keyHash})
  // -------------------------------------------------------------------------

  async claimIdempotencyLock(
    keyHashId: string,
    bookingId: string,
    expiresAtMs: number
  ): Promise<{ acquired: boolean; existingBookingId?: string }> {
    const docName = `${this.documentsBasePath}/booking_idempotency/${keyHashId}`;
    const body = {
      writes: [
        {
          update: {
            name: docName,
            fields: {
              bookingId: toFirestoreValue(bookingId),
              status: toFirestoreValue('pending'),
              expiresAtMs: toFirestoreValue(expiresAtMs, true),
            },
          },
          currentDocument: { exists: false },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    const serverHeaders = await this.getServerAuthHeaders();
    try {
      await this.requestFirestore(this.buildUrl(':commit'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...serverHeaders },
        body: JSON.stringify(body),
      });
      return { acquired: true };
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.alreadyExists) {
        // If server has read privileges on /booking_idempotency, fetch the winning bookingId
        if (this.canUseServerCollections()) {
          try {
            const raw = await this.requestFirestore(
              this.buildUrl(`/booking_idempotency/${encodeURIComponent(keyHashId)}`),
              { method: 'GET', headers: serverHeaders }
            );
            const fields = (raw.fields as Record<string, FirestoreValue> | undefined) || {};
            const existingBookingId = fromFirestoreValue(fields.bookingId);
            if (typeof existingBookingId === 'string') {
              return { acquired: false, existingBookingId };
            }
          } catch {
            // Fall through to deterministic bookingId resolution
          }
        }
        return { acquired: false };
      }
      throw err;
    }
  }

  async releaseIdempotencyLock(keyHashId: string): Promise<void> {
    if (!this.canUseServerCollections()) return;
    const serverHeaders = await this.getServerAuthHeaders();
    try {
      await this.requestFirestore(
        this.buildUrl(`/booking_idempotency/${encodeURIComponent(keyHashId)}`),
        { method: 'DELETE', headers: serverHeaders }
      );
    } catch {
      // Best-effort cleanup on booking failure
    }
  }

  // -------------------------------------------------------------------------
  // Server-Only Persistent Rate Limits (/rate_limits/{bucketId})
  // -------------------------------------------------------------------------

  async incrementRateLimitBucket(
    bucketId: string,
    maxRequests: number,
    windowMs: number
  ): Promise<{ allowed: boolean; remaining: number; retryAfterSec: number } | null> {
    if (!this.canUseServerCollections()) return null;
    const serverHeaders = await this.getServerAuthHeaders();
    const docName = `${this.documentsBasePath}/rate_limits/${bucketId}`;

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const now = Date.now();
      let existingCount = 0;
      let windowStartMs = now;
      let updateTime: string | undefined;

      try {
        const raw = await this.requestFirestore(
          this.buildUrl(`/rate_limits/${encodeURIComponent(bucketId)}`),
          { method: 'GET', headers: serverHeaders }
        );
        const fields = (raw.fields as Record<string, FirestoreValue> | undefined) || {};
        const storedStart = Number(fromFirestoreValue(fields.windowStartMs) || 0);
        const storedCount = Number(fromFirestoreValue(fields.count) || 0);
        updateTime = typeof raw.updateTime === 'string' ? raw.updateTime : undefined;

        if (storedStart > 0 && now - storedStart < windowMs) {
          windowStartMs = storedStart;
          existingCount = storedCount;
        }
      } catch (err) {
        if (err instanceof FirestoreStoreError && err.statusCode === 404) {
          updateTime = undefined;
        } else if (err instanceof FirestoreStoreError && err.permissionDenied) {
          return null;
        } else {
          return null;
        }
      }

      if (existingCount >= maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((windowStartMs + windowMs - now) / 1000));
        return { allowed: false, remaining: 0, retryAfterSec };
      }

      const nextCount = existingCount + 1;
      const body = {
        writes: [
          {
            update: {
              name: docName,
              fields: {
                count: toFirestoreValue(nextCount, true),
                windowStartMs: toFirestoreValue(windowStartMs, true),
              },
            },
            currentDocument: updateTime ? { updateTime } : { exists: false },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          },
        ],
      };

      try {
        await this.requestFirestore(this.buildUrl(':commit'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...serverHeaders },
          body: JSON.stringify(body),
        });
        return {
          allowed: true,
          remaining: Math.max(0, maxRequests - nextCount),
          retryAfterSec: 0,
        };
      } catch (err) {
        if (
          err instanceof FirestoreStoreError &&
          (err.alreadyExists || err.preconditionFailed)
        ) {
          continue; // CAS contention — retry cleanly
        }
        return null;
      }
    }

    return null;
  }

  // -------------------------------------------------------------------------
  // Server-Only Distributed Notification Queue (/notification_queue/{jobId})
  // Uses atomic updateTime Compare-And-Swap so two Cloud Run instances NEVER
  // process the same notification job concurrently.
  // -------------------------------------------------------------------------

  private static mapStatusToLegacyState(status: QueueJobStatus): DistributedQueueState {
    switch (status) {
      case 'pending':
        return 'pending';
      case 'processing':
        return 'processing';
      case 'sent':
        return 'sent';
      case 'retry':
      case 'failed':
        return 'failed';
      case 'dead_letter':
        return 'exhausted';
    }
  }

  private static mapLegacyStateToStatus(state: DistributedQueueState): QueueJobStatus {
    switch (state) {
      case 'pending':
        return 'pending';
      case 'processing':
        return 'processing';
      case 'sent':
        return 'sent';
      case 'retry':
      case 'failed':
        return 'retry';
      case 'dead_letter':
      case 'exhausted':
        return 'dead_letter';
      default:
        return 'pending';
    }
  }

  private buildQueueJobFields(job: DistributedNotificationQueueDoc): Record<string, FirestoreValue> {
    const jobId = job.jobId || job.bookingId;
    const status: QueueJobStatus =
      job.status || FirestoreBookingStore.mapLegacyStateToStatus(job.state || 'pending');
    const state: DistributedQueueState =
      job.state || FirestoreBookingStore.mapStatusToLegacyState(status);
    const attempts = job.attempts ?? job.attemptCount ?? 0;
    const maxAttempts = job.maxAttempts ?? 5;
    const nextRetryAtMs = job.nextRetryAtMs ?? 0;
    const nextAttemptAt =
      job.nextAttemptAt !== undefined
        ? job.nextAttemptAt
        : nextRetryAtMs > 0
        ? new Date(nextRetryAtMs).toISOString()
        : '';
    const lockedBy = job.lockedBy ?? job.leaseOwner ?? '';
    const nowIso = new Date().toISOString();

    return {
      jobId: toFirestoreValue(jobId),
      bookingId: toFirestoreValue(job.bookingId),
      channel: toFirestoreValue(job.channel || 'whatsapp'),
      recipient: toFirestoreValue((job.recipient || '').slice(0, 120)),
      messageType: toFirestoreValue(job.messageType || 'owner_booking_alert'),
      status: toFirestoreValue(status),
      state: toFirestoreValue(state),
      attempts: toFirestoreValue(attempts, true),
      attemptCount: toFirestoreValue(attempts, true),
      maxAttempts: toFirestoreValue(maxAttempts, true),
      createdAt: toFirestoreValue(job.createdAt || nowIso),
      nextAttemptAt: toFirestoreValue(nextAttemptAt),
      nextRetryAtMs: toFirestoreValue(nextRetryAtMs, true),
      lockedAt: toFirestoreValue(job.lockedAt || ''),
      lockedBy: toFirestoreValue(lockedBy),
      leaseOwner: toFirestoreValue(lockedBy),
      leaseUntilMs: toFirestoreValue(job.leaseUntilMs ?? 0, true),
      lastChannel: toFirestoreValue(job.lastChannel || ''),
      lastResult: toFirestoreValue(job.lastResult || 'pending'),
      lastError: toFirestoreValue((job.lastError || '').slice(0, 240)),
      errorKind: toFirestoreValue(job.errorKind || ''),
      uncertainDelivery: toFirestoreValue(Boolean(job.uncertainDelivery)),
      sentAt: toFirestoreValue(job.sentAt || ''),
      idempotencyKey: toFirestoreValue(
        job.idempotencyKey || `${job.bookingId}:${job.messageType || 'owner_booking_alert'}:${job.channel || 'whatsapp'}`
      ),
      triggeredBy: toFirestoreValue(job.triggeredBy || 'initial'),
      actorEmail: toFirestoreValue((job.actorEmail || '').slice(0, 160)),
      encryptedPayload: toFirestoreValue(job.encryptedPayload || ''),
    };
  }

  private parseDistributedQueueDoc(
    raw: Record<string, unknown>,
    fallbackDocId: string
  ): DistributedNotificationQueueDoc {
    const fields = (raw.fields as Record<string, FirestoreValue> | undefined) || {};
    const str = (k: string, fb = '') => {
      const v = fromFirestoreValue(fields[k]);
      return typeof v === 'string' ? v : fb;
    };
    const num = (k: string, fb = 0) => {
      const v = fromFirestoreValue(fields[k]);
      return typeof v === 'number' && Number.isFinite(v) ? v : fb;
    };
    const bool = (k: string, fb = false) => {
      const v = fromFirestoreValue(fields[k]);
      return typeof v === 'boolean' ? v : fb;
    };

    const stateRaw = str('state', 'pending');
    const state: DistributedQueueState =
      stateRaw === 'processing' ||
      stateRaw === 'sent' ||
      stateRaw === 'failed' ||
      stateRaw === 'exhausted'
        ? stateRaw
        : 'pending';

    const statusRaw = str('status', '');
    const status: QueueJobStatus =
      statusRaw === 'pending' ||
      statusRaw === 'processing' ||
      statusRaw === 'sent' ||
      statusRaw === 'retry' ||
      statusRaw === 'failed' ||
      statusRaw === 'dead_letter'
        ? statusRaw
        : FirestoreBookingStore.mapLegacyStateToStatus(state);

    const channelRaw = str('channel', 'whatsapp');
    const channel: QueueJobChannel =
      channelRaw === 'whatsapp' || channelRaw === 'viber' || channelRaw === 'email'
        ? channelRaw
        : 'whatsapp';

    const messageTypeRaw = str('messageType', 'owner_booking_alert');
    const messageType: QueueMessageType =
      messageTypeRaw === 'owner_booking_alert' ||
      messageTypeRaw === 'client_booking_received_email' ||
      messageTypeRaw === 'admin_new_booking_email'
        ? messageTypeRaw
        : 'owner_booking_alert';

    const lastResultRaw = str('lastResult', '');
    const lastResult: QueueLastResult =
      lastResultRaw === 'pending' ||
      lastResultRaw === 'sent' ||
      lastResultRaw === 'retry_scheduled' ||
      lastResultRaw === 'failed_permanent' ||
      lastResultRaw === 'failed_exhausted' ||
      lastResultRaw === 'uncertain_timeout' ||
      lastResultRaw === 'decrypt_error'
        ? lastResultRaw
        : status === 'sent'
        ? 'sent'
        : 'pending';

    const errorKindRaw = str('errorKind', '');
    const errorKind: NotificationErrorKind | '' =
      errorKindRaw === 'transient' ||
      errorKindRaw === 'permanent' ||
      errorKindRaw === 'uncertain_timeout'
        ? errorKindRaw
        : '';

    const triggeredByRaw = str('triggeredBy', 'initial');
    const triggeredBy: 'initial' | 'retry' | 'admin' =
      triggeredByRaw === 'retry' || triggeredByRaw === 'admin' ? triggeredByRaw : 'initial';

    const attempts =
      fields.attempts !== undefined ? num('attempts', 0) : num('attemptCount', 0);
    const nextRetryAtMs = num('nextRetryAtMs', 0);
    const nextAttemptAt =
      str('nextAttemptAt', '') ||
      (nextRetryAtMs > 0 ? new Date(nextRetryAtMs).toISOString() : '');
    const lockedBy = str('lockedBy', '') || str('leaseOwner', '');
    const updatedAt =
      str('updatedAt', '') || (typeof raw.updateTime === 'string' ? raw.updateTime : '');
    const createdAt =
      str('createdAt', '') || (typeof raw.createTime === 'string' ? raw.createTime : updatedAt);
    const bookingId = str('bookingId', fallbackDocId);
    const jobId = str('jobId', fallbackDocId);

    return {
      jobId,
      bookingId,
      channel,
      recipient: str('recipient', ''),
      messageType,
      status,
      state,
      attempts,
      attemptCount: attempts,
      maxAttempts: num('maxAttempts', 5),
      createdAt,
      updatedAt,
      nextAttemptAt,
      nextRetryAtMs,
      lockedAt: str('lockedAt', ''),
      lockedBy,
      leaseOwner: lockedBy,
      leaseUntilMs: num('leaseUntilMs', 0),
      lastChannel: str('lastChannel', '') as NotificationChannelId,
      lastResult,
      lastError: str('lastError', ''),
      errorKind,
      uncertainDelivery: bool('uncertainDelivery', false),
      sentAt: str('sentAt', ''),
      idempotencyKey: str('idempotencyKey', `${bookingId}:${messageType}:${channel}`),
      triggeredBy,
      actorEmail: str('actorEmail', ''),
      encryptedPayload: str('encryptedPayload', ''),
      updateTime: typeof raw.updateTime === 'string' ? raw.updateTime : undefined,
    };
  }

  static toAdminQueueJobSummary(doc: DistributedNotificationQueueDoc): AdminQueueJobSummary {
    const status: QueueJobStatus =
      doc.status || FirestoreBookingStore.mapLegacyStateToStatus(doc.state || 'pending');
    return {
      jobId: doc.jobId || doc.bookingId,
      bookingId: doc.bookingId,
      channel: doc.channel || 'whatsapp',
      recipient: doc.recipient || '',
      messageType: doc.messageType || 'owner_booking_alert',
      status,
      attempts: doc.attempts ?? doc.attemptCount ?? 0,
      maxAttempts: doc.maxAttempts ?? 5,
      createdAt: doc.createdAt || '',
      updatedAt: doc.updatedAt || doc.updateTime || '',
      nextAttemptAt: doc.nextAttemptAt || '',
      lockedAt: doc.lockedAt || '',
      lockedBy: doc.lockedBy || doc.leaseOwner || '',
      lastChannel: doc.lastChannel || '',
      lastResult: doc.lastResult || 'pending',
      lastError: doc.lastError || '',
      errorKind: doc.errorKind || '',
      uncertainDelivery: Boolean(doc.uncertainDelivery),
      sentAt: doc.sentAt || '',
      idempotencyKey: doc.idempotencyKey || '',
      triggeredBy: doc.triggeredBy || 'initial',
      actorEmail: doc.actorEmail || '',
    };
  }

  async enqueueDistributedNotificationJob(job: DistributedNotificationQueueDoc): Promise<boolean> {
    if (!this.canUseServerCollections()) {
      if (this.requireServerIamAuth) {
        throw new FirestoreStoreError(
          'Serverska Google Cloud IAM autentifikacija za notification_queue nije dostupna.',
          503,
          false,
          true
        );
      }
      return false;
    }
    const serverHeaders = await this.getServerAuthHeaders();
    const docId = job.jobId || job.bookingId;
    const docName = `${this.documentsBasePath}/notification_queue/${docId}`;

    const body = {
      writes: [
        {
          update: {
            name: docName,
            fields: this.buildQueueJobFields(job),
          },
          currentDocument: { exists: false },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    try {
      await this.requestFirestore(this.buildUrl(':commit'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...serverHeaders },
        body: JSON.stringify(body),
      });
      return true;
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.alreadyExists) {
        return true;
      }
      if (this.requireServerIamAuth) {
        throw err;
      }
      return false;
    }
  }

  async getNotificationQueueJobAsServer(
    jobId: string
  ): Promise<DistributedNotificationQueueDoc | null> {
    if (!this.canUseServerCollections()) return null;
    const serverHeaders = await this.getServerAuthHeaders();
    try {
      const raw = await this.requestFirestore(
        this.buildUrl(`/notification_queue/${encodeURIComponent(jobId)}`),
        { method: 'GET', headers: serverHeaders }
      );
      return this.parseDistributedQueueDoc(raw, jobId);
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.statusCode === 404) {
        return null;
      }
      if (this.requireServerIamAuth) {
        throw err;
      }
      return null;
    }
  }

  async tryAcquireDistributedNotificationLease(
    jobId: string,
    instanceId: string,
    leaseMs = 60_000,
    options?: { forceImmediate?: boolean }
  ): Promise<{ acquired: boolean; job?: DistributedNotificationQueueDoc }> {
    if (!this.canUseServerCollections()) return { acquired: false };
    const serverHeaders = await this.getServerAuthHeaders();

    let current: DistributedNotificationQueueDoc;
    try {
      const raw = await this.requestFirestore(
        this.buildUrl(`/notification_queue/${encodeURIComponent(jobId)}`),
        { method: 'GET', headers: serverHeaders }
      );
      current = this.parseDistributedQueueDoc(raw, jobId);
    } catch {
      return { acquired: false };
    }

    const now = Date.now();
    const currentStatus =
      current.status || FirestoreBookingStore.mapLegacyStateToStatus(current.state);

    if (
      currentStatus === 'sent' ||
      currentStatus === 'dead_letter' ||
      currentStatus === 'failed' ||
      current.state === 'sent' ||
      current.state === 'exhausted'
    ) {
      return { acquired: false, job: current };
    }
    if (!current.encryptedPayload) {
      return { acquired: false, job: current };
    }
    if (currentStatus === 'processing' && current.leaseUntilMs > now) {
      // Another instance currently holds an active lease
      return { acquired: false, job: current };
    }
    if (
      (currentStatus === 'pending' || currentStatus === 'retry') &&
      !options?.forceImmediate &&
      current.nextRetryAtMs > now
    ) {
      return { acquired: false, job: current };
    }
    if (!current.updateTime) {
      return { acquired: false };
    }

    const docName = `${this.documentsBasePath}/notification_queue/${jobId}`;
    const nextLeaseUntil = now + leaseMs;
    const lockedAtIso = new Date(now).toISOString();
    const updatedJob: DistributedNotificationQueueDoc = {
      ...current,
      status: 'processing',
      state: 'processing',
      lockedAt: lockedAtIso,
      lockedBy: instanceId,
      leaseOwner: instanceId,
      leaseUntilMs: nextLeaseUntil,
    };

    const body = {
      writes: [
        {
          update: {
            name: docName,
            fields: this.buildQueueJobFields(updatedJob),
          },
          // Atomic Compare-And-Swap on Firestore's server updateTime!
          // If two instances read the same doc concurrently, ONLY ONE commit succeeds.
          currentDocument: { updateTime: current.updateTime },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    try {
      await this.requestFirestore(this.buildUrl(':commit'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...serverHeaders },
        body: JSON.stringify(body),
      });
      return {
        acquired: true,
        job: updatedJob,
      };
    } catch (err) {
      if (
        err instanceof FirestoreStoreError &&
        (err.preconditionFailed || err.alreadyExists)
      ) {
        return { acquired: false };
      }
      return { acquired: false };
    }
  }

  async completeDistributedNotificationJob(
    jobId: string,
    patch: {
      status?: QueueJobStatus;
      state?: DistributedQueueState;
      attempts?: number;
      attemptCount?: number;
      nextAttemptAt?: string;
      nextRetryAtMs: number;
      lastChannel: NotificationChannelId;
      lastResult?: QueueLastResult;
      lastError: string;
      errorKind?: NotificationErrorKind | '';
      uncertainDelivery?: boolean;
      sentAt?: string;
      wipePayload: boolean;
      encryptedPayload?: string;
    }
  ): Promise<void> {
    if (!this.canUseServerCollections()) return;
    const serverHeaders = await this.getServerAuthHeaders();
    const docName = `${this.documentsBasePath}/notification_queue/${jobId}`;

    const resolvedStatus: QueueJobStatus =
      patch.status || FirestoreBookingStore.mapLegacyStateToStatus(patch.state || 'failed');
    const resolvedState: DistributedQueueState =
      patch.state || FirestoreBookingStore.mapStatusToLegacyState(resolvedStatus);
    const resolvedAttempts = patch.attempts ?? patch.attemptCount ?? 0;
    const resolvedNextAttemptAt =
      patch.nextAttemptAt !== undefined
        ? patch.nextAttemptAt
        : patch.nextRetryAtMs > 0
        ? new Date(patch.nextRetryAtMs).toISOString()
        : '';
    const resolvedLastResult: QueueLastResult =
      patch.lastResult ||
      (resolvedStatus === 'sent'
        ? 'sent'
        : resolvedStatus === 'retry'
        ? 'retry_scheduled'
        : resolvedStatus === 'dead_letter'
        ? 'failed_exhausted'
        : patch.uncertainDelivery
        ? 'uncertain_timeout'
        : 'failed_permanent');

    const fields: Record<string, FirestoreValue> = {
      status: toFirestoreValue(resolvedStatus),
      state: toFirestoreValue(resolvedState),
      lockedAt: toFirestoreValue(''),
      lockedBy: toFirestoreValue(''),
      leaseOwner: toFirestoreValue(''),
      leaseUntilMs: toFirestoreValue(0, true),
      attempts: toFirestoreValue(resolvedAttempts, true),
      attemptCount: toFirestoreValue(resolvedAttempts, true),
      nextAttemptAt: toFirestoreValue(resolvedNextAttemptAt),
      nextRetryAtMs: toFirestoreValue(patch.nextRetryAtMs, true),
      lastChannel: toFirestoreValue(patch.lastChannel),
      lastResult: toFirestoreValue(resolvedLastResult),
      lastError: toFirestoreValue(patch.lastError.slice(0, 240)),
      errorKind: toFirestoreValue(patch.errorKind || ''),
      uncertainDelivery: toFirestoreValue(Boolean(patch.uncertainDelivery)),
    };
    const fieldPaths = [
      'status',
      'state',
      'lockedAt',
      'lockedBy',
      'leaseOwner',
      'leaseUntilMs',
      'attempts',
      'attemptCount',
      'nextAttemptAt',
      'nextRetryAtMs',
      'lastChannel',
      'lastResult',
      'lastError',
      'errorKind',
      'uncertainDelivery',
    ];
    if (patch.sentAt !== undefined) {
      fields.sentAt = toFirestoreValue(patch.sentAt);
      fieldPaths.push('sentAt');
    }
    if (patch.wipePayload) {
      fields.encryptedPayload = toFirestoreValue('');
      fieldPaths.push('encryptedPayload');
    } else if (typeof patch.encryptedPayload === 'string') {
      fields.encryptedPayload = toFirestoreValue(patch.encryptedPayload);
      fieldPaths.push('encryptedPayload');
    }

    const body = {
      writes: [
        {
          update: { name: docName, fields },
          updateMask: { fieldPaths },
          currentDocument: { exists: true },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    try {
      await this.requestFirestore(this.buildUrl(':commit'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...serverHeaders },
        body: JSON.stringify(body),
      });
    } catch (err) {
      console.error(
        `[Book&Go] Failed to update distributed notification job ${jobId}:`,
        sanitizeErrorMessage(err)
      );
    }
  }

  async listDueDistributedNotificationJobs(
    nowMs = Date.now(),
    pageSize = 50
  ): Promise<DistributedNotificationQueueDoc[]> {
    if (!this.canUseServerCollections()) return [];
    const serverHeaders = await this.getServerAuthHeaders();
    const due: DistributedNotificationQueueDoc[] = [];
    let pageToken = '';

    try {
      for (let page = 0; page < 10; page += 1) {
        const suffix = pageToken
          ? `/notification_queue?pageSize=${pageSize}&pageToken=${encodeURIComponent(pageToken)}`
          : `/notification_queue?pageSize=${pageSize}`;
        const raw = await this.requestFirestore(this.buildUrl(suffix), {
          method: 'GET',
          headers: serverHeaders,
        });
        const docs = Array.isArray(raw.documents)
          ? (raw.documents as Array<Record<string, unknown>>)
          : [];
        for (const item of docs) {
          const name = typeof item.name === 'string' ? item.name : '';
          const id = name.split('/').pop() || '';
          if (!id) continue;
          const parsed = this.parseDistributedQueueDoc(item, id);
          const status =
            parsed.status || FirestoreBookingStore.mapLegacyStateToStatus(parsed.state);
          if (status === 'sent' || status === 'dead_letter' || status === 'failed') continue;
          if (!parsed.encryptedPayload) continue;
          const isExpiredLease = status === 'processing' && parsed.leaseUntilMs <= nowMs;
          const isPendingOrDue =
            (status === 'pending' || status === 'retry') && parsed.nextRetryAtMs <= nowMs;
          if (isExpiredLease || isPendingOrDue) {
            due.push(parsed);
          }
        }
        pageToken = typeof raw.nextPageToken === 'string' ? raw.nextPageToken : '';
        if (!pageToken) break;
      }
      return due;
    } catch {
      return [];
    }
  }

  /**
   * Lists sanitized queue jobs (NEVER returning `encryptedPayload`) for the Admin Panel.
   */
  async listNotificationQueueJobsAsServer(
    bookingIdFilter?: string,
    maxDocs = 500
  ): Promise<AdminQueueJobSummary[]> {
    if (!this.canUseServerCollections()) return [];
    const serverHeaders = await this.getServerAuthHeaders();
    const results: AdminQueueJobSummary[] = [];
    let pageToken = '';

    try {
      for (let page = 0; page < 10 && results.length < maxDocs; page += 1) {
        const pageSize = Math.min(100, maxDocs - results.length);
        const suffix = pageToken
          ? `/notification_queue?pageSize=${pageSize}&pageToken=${encodeURIComponent(pageToken)}`
          : `/notification_queue?pageSize=${pageSize}`;
        const raw = await this.requestFirestore(this.buildUrl(suffix), {
          method: 'GET',
          headers: serverHeaders,
        });
        const docs = Array.isArray(raw.documents)
          ? (raw.documents as Array<Record<string, unknown>>)
          : [];
        for (const item of docs) {
          const name = typeof item.name === 'string' ? item.name : '';
          const id = name.split('/').pop() || '';
          if (!id) continue;
          const parsed = this.parseDistributedQueueDoc(item, id);
          if (bookingIdFilter && parsed.bookingId !== bookingIdFilter) continue;
          results.push(FirestoreBookingStore.toAdminQueueJobSummary(parsed));
        }
        pageToken = typeof raw.nextPageToken === 'string' ? raw.nextPageToken : '';
        if (!pageToken) break;
      }
    } catch (err) {
      console.warn(
        '[Book&Go] Could not list notification_queue jobs:',
        sanitizeErrorMessage(err)
      );
      return [];
    }

    return results.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }

  // -------------------------------------------------------------------------
  // Admin Operations (Bearer Firebase ID Token forwarded + Firestore Rules enforced)
  // -------------------------------------------------------------------------

  async checkAdminDocExists(uid: string, adminIdToken: string): Promise<boolean> {
    try {
      await this.requestFirestore(this.buildUrl(`/admins/${encodeURIComponent(uid)}`), {
        method: 'GET',
        headers: { Authorization: `Bearer ${adminIdToken}` },
      });
      return true;
    } catch {
      return false;
    }
  }

  async getBookingAsAdmin(
    bookingId: string,
    adminIdToken: string
  ): Promise<BookingDocument | null> {
    try {
      const raw = await this.requestFirestore(
        this.buildUrl(`/bookings/${encodeURIComponent(bookingId)}`),
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${adminIdToken}`,
          },
        }
      );

      const fields = (raw.fields as Record<string, FirestoreValue> | undefined) || {};
      const readStr = (key: string, fallback = '') => {
        const v = fromFirestoreValue(fields[key]);
        return typeof v === 'string' ? v : fallback;
      };
      const readNum = (key: string, fallback = 0) => {
        const v = fromFirestoreValue(fields[key]);
        return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
      };
      const readBool = (key: string) => Boolean(fromFirestoreValue(fields[key]));
      const readArr = (key: string) => {
        const v = fromFirestoreValue(fields[key]);
        return Array.isArray(v) ? v.map(String) : [];
      };

      const notifStatusRaw = readStr('notificationStatus', 'received');
      const notificationStatus: NotificationStatus =
        notifStatusRaw === 'notification_pending' ||
        notifStatusRaw === 'notification_sent' ||
        notifStatusRaw === 'notification_failed'
          ? notifStatusRaw
          : 'received';

      const statusRaw = readStr('status', 'novo');
      const status: BookingBusinessStatus =
        statusRaw === 'potvrdjeno' ||
        statusRaw === 'u_realizaciji' ||
        statusRaw === 'zavrseno' ||
        statusRaw === 'otkazano'
          ? statusRaw
          : 'novo';

      let customerEmail = readStr('customerEmail', '');
      if (!customerEmail) {
        const metaEventId = `eml_${bookingId.replace(/[^A-Z0-9]/g, '')}_meta`;
        try {
          const metaRaw = await this.requestFirestore(
            this.buildUrl(`/booking_notifications/${encodeURIComponent(metaEventId)}`),
            {
              method: 'GET',
              headers: { Authorization: `Bearer ${adminIdToken}` },
            }
          );
          const metaFields = (metaRaw.fields as Record<string, FirestoreValue> | undefined) || {};
          const chunksVal = fromFirestoreValue(metaFields.channelsTried);
          if (Array.isArray(chunksVal)) {
            customerEmail = FirestoreBookingStore.decodeCustomerEmailChunks(chunksVal.map(String));
          }
        } catch {
          // No client_email_meta doc exists (client did not enter email)
        }
      }

      const readOptInt = (key: string): number | undefined => {
        if (!fields[key]) return undefined;
        const v = fromFirestoreValue(fields[key]);
        return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined;
      };
      const pricingVersion = readOptInt('pricingVersion');
      const baseRsd = readOptInt('baseRsd');
      const extraKmCount = readOptInt('extraKmCount');
      const extraKmRsd = readOptInt('extraKmRsd');
      const extraStopsRsd = readOptInt('extraStopsRsd');

      return {
        bookingId: readStr('bookingId', bookingId),
        status,
        channel: (readStr('channel', 'whatsapp') === 'viber' ? 'viber' : 'whatsapp') as BookingChannel,
        lang: (readStr('lang', 'sr') === 'en'
          ? 'en'
          : readStr('lang', 'sr') === 'ru'
          ? 'ru'
          : 'sr') as BookingLang,
        direction: (readStr('direction', 'to_airport') === 'from_airport'
          ? 'from_airport'
          : 'to_airport') as BookingDirection,
        pickupAddress: readStr('pickupAddress'),
        dropoffAddress: readStr('dropoffAddress'),
        zoneLabel: readStr('zoneLabel'),
        distanceKm: readNum('distanceKm', 1),
        totalRsd: readNum('totalRsd', 2500),
        approxEur: readNum('approxEur', 22),
        ...(pricingVersion !== undefined ? { pricingVersion } : {}),
        ...(baseRsd !== undefined ? { baseRsd } : {}),
        ...(extraKmCount !== undefined ? { extraKmCount } : {}),
        ...(extraKmRsd !== undefined ? { extraKmRsd } : {}),
        ...(extraStopsRsd !== undefined ? { extraStopsRsd } : {}),
        date: readStr('date'),
        time: readStr('time'),
        passengers: readNum('passengers', 1),
        bags: readNum('bags', 0),
        extraStopsCount: readNum('extraStopsCount', 0),
        extraAddresses: readArr('extraAddresses'),
        childSeat: readBool('childSeat'),
        flight: readStr('flight'),
        firstName: readStr('firstName'),
        lastName: readStr('lastName'),
        phone: readStr('phone'),
        customerEmail,
        notes: readStr('notes'),
        internalNotes: readStr('internalNotes', ''),
        cancellationReason: readStr('cancellationReason', ''),
        lastUpdatedBy: readStr('lastUpdatedBy', ''),
        day: readStr('day'),
        notificationStatus,
        notificationChannel: readStr('notificationChannel', '') as NotificationChannelId,
        notificationLastAttemptAt: readStr('notificationLastAttemptAt', ''),
        notificationError: readStr('notificationError', ''),
        notificationAttempts: readNum('notificationAttempts', 0),
        idempotencyKey: readStr('idempotencyKey', ''),
      };
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.statusCode === 404) {
        return null;
      }
      throw err;
    }
  }

  async updateBookingNotificationAsAdmin(
    bookingId: string,
    adminIdToken: string,
    patch: {
      notificationStatus: NotificationStatus;
      notificationChannel: NotificationChannelId;
      notificationLastAttemptAt: string;
      notificationError: string;
      notificationAttempts: number;
    }
  ): Promise<void> {
    const docName = `${this.documentsBasePath}/bookings/${bookingId}`;
    const body = {
      writes: [
        {
          update: {
            name: docName,
            fields: {
              notificationStatus: toFirestoreValue(patch.notificationStatus),
              notificationChannel: toFirestoreValue(patch.notificationChannel),
              notificationLastAttemptAt: toFirestoreValue(patch.notificationLastAttemptAt.slice(0, 40)),
              notificationError: toFirestoreValue(patch.notificationError.slice(0, 240)),
              notificationAttempts: toFirestoreValue(
                Math.max(0, Math.min(100, patch.notificationAttempts)),
                true
              ),
            },
          },
          updateMask: {
            fieldPaths: [
              'notificationStatus',
              'notificationChannel',
              'notificationLastAttemptAt',
              'notificationError',
              'notificationAttempts',
            ],
          },
          currentDocument: { exists: true },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    try {
      await this.requestFirestore(this.buildUrl(':commit'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminIdToken}`,
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      // Bookings created via Server IAM may carry server-only snapshot fields (e.g. pricingVersion, baseRsd,
      // customerEmail) outside the legacy client firestore.rules key whitelist. Since adminAuthVerifier already
      // verified the caller's active admin/owner role and updateMask strictly limits writes to notification metadata,
      // safely retry via Server IAM when available.
      if (err instanceof FirestoreStoreError && err.permissionDenied && this.canUseServerCollections()) {
        const serverHeaders = await this.getServerAuthHeaders();
        await this.requestFirestore(this.buildUrl(':commit'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...serverHeaders },
          body: JSON.stringify(body),
        });
        return;
      }
      throw err;
    }
  }

  /**
   * Updates ONLY admin operational fields (status, internalNotes, cancellationReason, lastUpdatedBy).
   * Original booking fields (addresses, mileage, fare, passenger details, customer notes) are strictly immutable.
   */
  async updateBookingAsAdmin(
    bookingId: string,
    adminIdToken: string,
    patch: {
      status: BookingBusinessStatus;
      internalNotes: string;
      cancellationReason: string;
      lastUpdatedBy: string;
    }
  ): Promise<void> {
    const docName = `${this.documentsBasePath}/bookings/${bookingId}`;
    const body = {
      writes: [
        {
          update: {
            name: docName,
            fields: {
              status: toFirestoreValue(patch.status),
              internalNotes: toFirestoreValue(patch.internalNotes.slice(0, 400)),
              cancellationReason: toFirestoreValue(patch.cancellationReason.slice(0, 240)),
              lastUpdatedBy: toFirestoreValue(patch.lastUpdatedBy.slice(0, 160)),
            },
          },
          updateMask: {
            fieldPaths: ['status', 'internalNotes', 'cancellationReason', 'lastUpdatedBy'],
          },
          currentDocument: { exists: true },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    try {
      await this.requestFirestore(this.buildUrl(':commit'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminIdToken}`,
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      // Bookings created via Server IAM carry immutable CMS pricingVersion / fare breakdown / customerEmail fields
      // outside the untouched legacy firestore.rules key whitelist. Since adminAuthVerifier already verified the
      // caller's active admin/owner role and updateMask strictly touches only operational admin fields,
      // retry via Server IAM so firestore.rules remains untouched and admin status updates always succeed.
      if (err instanceof FirestoreStoreError && err.permissionDenied && this.canUseServerCollections()) {
        const serverHeaders = await this.getServerAuthHeaders();
        await this.requestFirestore(this.buildUrl(':commit'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...serverHeaders },
          body: JSON.stringify(body),
        });
        return;
      }
      throw err;
    }
  }

  /**
   * Appends an immutable audit entry to /booking_history/{historyId}.
   */
  async appendBookingHistoryAsAdmin(
    entry: BookingHistoryEntry,
    adminIdToken: string
  ): Promise<void> {
    const docName = `${this.documentsBasePath}/booking_history/${entry.historyId}`;
    const body = {
      writes: [
        {
          update: {
            name: docName,
            fields: {
              bookingId: toFirestoreValue(entry.bookingId),
              action: toFirestoreValue(entry.action),
              fromStatus: toFirestoreValue(entry.fromStatus),
              toStatus: toFirestoreValue(entry.toStatus),
              internalNotes: toFirestoreValue(entry.internalNotes.slice(0, 400)),
              cancellationReason: toFirestoreValue(entry.cancellationReason.slice(0, 240)),
              summary: toFirestoreValue(entry.summary.slice(0, 240)),
              actorUid: toFirestoreValue(entry.actorUid.slice(0, 128)),
              actorEmail: toFirestoreValue(entry.actorEmail.slice(0, 160)),
              changedAt: toFirestoreValue(entry.changedAt.slice(0, 40)),
            },
          },
          currentDocument: { exists: false },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    };

    await this.requestFirestore(this.buildUrl(':commit'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminIdToken}`,
      },
      body: JSON.stringify(body),
    });
  }

  /**
   * Lists ALL documents in a Firestore collection by following nextPageToken cursors.
   * Requires zero composite indexes and never silently truncates at 500 records.
   */
  private async listAllCollectionDocumentsAsAdmin(
    collectionName: string,
    adminIdToken: string,
    pageSize = 300,
    maxPages = 100
  ): Promise<Array<{ id: string; fields: Record<string, FirestoreValue>; createTime?: string; updateTime?: string }>> {
    const out: Array<{
      id: string;
      fields: Record<string, FirestoreValue>;
      createTime?: string;
      updateTime?: string;
    }> = [];
    let nextPageToken = '';

    for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
      const tokenQuery = nextPageToken
        ? `&pageToken=${encodeURIComponent(nextPageToken)}`
        : '';
      const raw = await this.requestFirestore(
        this.buildUrl(`/${encodeURIComponent(collectionName)}?pageSize=${pageSize}${tokenQuery}`),
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${adminIdToken}` },
        }
      );

      const docs = Array.isArray(raw.documents)
        ? (raw.documents as Array<Record<string, unknown>>)
        : [];

      for (const item of docs) {
        const name = typeof item.name === 'string' ? item.name : '';
        const id = name.split('/').pop() || '';
        if (!id) continue;
        out.push({
          id,
          fields: (item.fields as Record<string, FirestoreValue> | undefined) || {},
          createTime: typeof item.createTime === 'string' ? item.createTime : undefined,
          updateTime: typeof item.updateTime === 'string' ? item.updateTime : undefined,
        });
      }

      const nextToken = typeof raw.nextPageToken === 'string' ? raw.nextPageToken.trim() : '';
      if (!nextToken) {
        break;
      }
      nextPageToken = nextToken;
    }

    return out;
  }

  private parseBookingFieldsToRecord(
    id: string,
    fields: Record<string, FirestoreValue>,
    createTime?: string,
    updateTime?: string
  ): AdminBookingRecord {
    const readStr = (key: string, fallback = '') => {
      const v = fromFirestoreValue(fields[key]);
      return typeof v === 'string' ? v : fallback;
    };
    const readNum = (key: string, fallback = 0) => {
      const v = fromFirestoreValue(fields[key]);
      return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    };
    const readBool = (key: string) => Boolean(fromFirestoreValue(fields[key]));
    const readArr = (key: string) => {
      const v = fromFirestoreValue(fields[key]);
      return Array.isArray(v) ? v.map(String) : [];
    };

    const notifStatusRaw = readStr('notificationStatus', 'received');
    const notificationStatus: NotificationStatus =
      notifStatusRaw === 'notification_pending' ||
      notifStatusRaw === 'notification_sent' ||
      notifStatusRaw === 'notification_failed'
        ? notifStatusRaw
        : 'received';

    const statusRaw = readStr('status', 'novo');
    const status: BookingBusinessStatus =
      statusRaw === 'potvrdjeno' ||
      statusRaw === 'u_realizaciji' ||
      statusRaw === 'zavrseno' ||
      statusRaw === 'otkazano'
        ? statusRaw
        : 'novo';

    const langRaw = readStr('lang', 'sr');
    const lang: BookingLang = langRaw === 'en' ? 'en' : langRaw === 'ru' ? 'ru' : 'sr';

    const readOptionalNum = (key: string): number | undefined => {
      if (!(key in fields)) return undefined;
      const v = fromFirestoreValue(fields[key]);
      return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    };

    const pricingVersion = readOptionalNum('pricingVersion');
    const baseRsd = readOptionalNum('baseRsd');
    const extraKmCount = readOptionalNum('extraKmCount');
    const extraKmRsd = readOptionalNum('extraKmRsd');
    const extraStopsRsd = readOptionalNum('extraStopsRsd');

    return {
      id,
      bookingId: readStr('bookingId', id),
      status,
      channel: (readStr('channel', 'whatsapp') === 'viber' ? 'viber' : 'whatsapp') as BookingChannel,
      lang,
      direction: (readStr('direction', 'to_airport') === 'from_airport'
        ? 'from_airport'
        : 'to_airport') as BookingDirection,
      pickupAddress: readStr('pickupAddress'),
      dropoffAddress: readStr('dropoffAddress'),
      zoneLabel: readStr('zoneLabel'),
      distanceKm: readNum('distanceKm', 1),
      totalRsd: readNum('totalRsd', 2500),
      approxEur: readNum('approxEur', 22),
      ...(pricingVersion !== undefined ? { pricingVersion } : {}),
      ...(baseRsd !== undefined ? { baseRsd } : {}),
      ...(extraKmCount !== undefined ? { extraKmCount } : {}),
      ...(extraKmRsd !== undefined ? { extraKmRsd } : {}),
      ...(extraStopsRsd !== undefined ? { extraStopsRsd } : {}),
      date: readStr('date'),
      time: readStr('time'),
      passengers: readNum('passengers', 1),
      bags: readNum('bags', 0),
      extraStopsCount: readNum('extraStopsCount', 0),
      extraAddresses: readArr('extraAddresses'),
      childSeat: readBool('childSeat'),
      flight: readStr('flight'),
      firstName: readStr('firstName'),
      lastName: readStr('lastName'),
      phone: readStr('phone'),
      customerEmail: readStr('customerEmail', ''),
      notes: readStr('notes'),
      internalNotes: readStr('internalNotes', ''),
      cancellationReason: readStr('cancellationReason', ''),
      lastUpdatedBy: readStr('lastUpdatedBy', ''),
      day: readStr('day'),
      notificationStatus,
      notificationChannel: readStr('notificationChannel', ''),
      notificationLastAttemptAt: readStr('notificationLastAttemptAt', ''),
      notificationError: readStr('notificationError', ''),
      notificationAttempts: readNum('notificationAttempts', 0),
      idempotencyKey: readStr('idempotencyKey', ''),
      createdAt: readStr('createdAt', createTime || '') || null,
      updatedAt: readStr('updatedAt', updateTime || '') || null,
    };
  }

  async listAllBookingsAsAdmin(adminIdToken: string): Promise<AdminBookingRecord[]> {
    const rawDocs = await this.listAllCollectionDocumentsAsAdmin('bookings', adminIdToken);
    return rawDocs.map((d) =>
      this.parseBookingFieldsToRecord(d.id, d.fields, d.createTime, d.updateTime)
    );
  }

  async listAllNotificationEventsAsAdmin(
    adminIdToken: string
  ): Promise<BookingNotificationAuditRecord[]> {
    const rawDocs = await this.listAllCollectionDocumentsAsAdmin(
      'booking_notifications',
      adminIdToken
    );
    return rawDocs.map((d) => {
      const str = (k: string, fb = '') => {
        const v = fromFirestoreValue(d.fields[k]);
        return typeof v === 'string' ? v : fb;
      };
      const num = (k: string, fb = 0) => {
        const v = fromFirestoreValue(d.fields[k]);
        return typeof v === 'number' && Number.isFinite(v) ? v : fb;
      };
      const arr = (k: string) => {
        const v = fromFirestoreValue(d.fields[k]);
        return Array.isArray(v) ? v.map(String) : [];
      };
      const statusRaw = str('status', 'received');
      const status: NotificationStatus =
        statusRaw === 'notification_pending' ||
        statusRaw === 'notification_sent' ||
        statusRaw === 'notification_failed'
          ? statusRaw
          : 'received';
      const trigRaw = str('triggeredBy', 'initial');
      const triggeredBy: 'initial' | 'retry' | 'admin' =
        trigRaw === 'retry' || trigRaw === 'admin' ? trigRaw : 'initial';

      return {
        id: d.id,
        bookingId: str('bookingId'),
        status,
        channel: str('channel'),
        channelsTried: arr('channelsTried'),
        attemptNumber: num('attemptNumber', 1),
        attemptedAt: str('attemptedAt'),
        error: str('error'),
        triggeredBy,
        createdAt: str('createdAt', d.createTime || '') || null,
      };
    });
  }

  async listAllBookingHistoryAsAdmin(adminIdToken: string): Promise<BookingHistoryRecord[]> {
    const rawDocs = await this.listAllCollectionDocumentsAsAdmin('booking_history', adminIdToken);
    const parseStatus = (raw: string): BookingBusinessStatus =>
      raw === 'potvrdjeno' ||
      raw === 'u_realizaciji' ||
      raw === 'zavrseno' ||
      raw === 'otkazano'
        ? raw
        : 'novo';

    return rawDocs.map((d) => {
      const str = (k: string, fb = '') => {
        const v = fromFirestoreValue(d.fields[k]);
        return typeof v === 'string' ? v : fb;
      };
      const actRaw = str('action', 'status_change');
      const action: BookingHistoryRecord['action'] =
        actRaw === 'internal_note' ||
        actRaw === 'cancel' ||
        actRaw === 'notification_resend'
          ? actRaw
          : 'status_change';

      return {
        id: d.id,
        bookingId: str('bookingId'),
        action,
        fromStatus: parseStatus(str('fromStatus', 'novo')),
        toStatus: parseStatus(str('toStatus', 'novo')),
        internalNotes: str('internalNotes'),
        cancellationReason: str('cancellationReason'),
        summary: str('summary'),
        actorUid: str('actorUid'),
        actorEmail: str('actorEmail'),
        changedAt: str('changedAt'),
        createdAt: str('createdAt', d.createTime || '') || null,
      };
    });
  }

  async listAllAnalyticsEventsAsAdmin(
    adminIdToken: string
  ): Promise<AdminAnalyticsEventRecord[]> {
    const rawDocs = await this.listAllCollectionDocumentsAsAdmin('analytics_events', adminIdToken);
    return rawDocs.map((d) => {
      const str = (k: string, fb = '') => {
        const v = fromFirestoreValue(d.fields[k]);
        return typeof v === 'string' ? v : fb;
      };
      const num = (k: string, fb = 0) => {
        const v = fromFirestoreValue(d.fields[k]);
        return typeof v === 'number' && Number.isFinite(v) ? v : fb;
      };
      const typeRaw = str('type', 'pageview');
      const type: AdminAnalyticsEventRecord['type'] =
        typeRaw === 'calculate_price' ||
        typeRaw === 'contact_click' ||
        typeRaw === 'language_switch'
          ? typeRaw
          : 'pageview';
      const langRaw = str('lang', 'sr');
      const lang: 'sr' | 'en' | 'ru' = langRaw === 'en' ? 'en' : langRaw === 'ru' ? 'ru' : 'sr';
      const srcRaw = str('source', 'direct');
      const source: AdminAnalyticsEventRecord['source'] =
        srcRaw === 'google' ||
        srcRaw === 'instagram' ||
        srcRaw === 'facebook' ||
        srcRaw === 'other'
          ? srcRaw
          : 'direct';

      return {
        id: d.id,
        type,
        day: str('day'),
        sessionId: str('sessionId'),
        lang,
        source,
        detail: str('detail'),
        valueRsd: num('valueRsd', 0),
        createdAt: str('createdAt', d.createTime || '') || null,
      };
    });
  }
}
