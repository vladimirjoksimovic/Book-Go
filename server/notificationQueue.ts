import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AdminAuthVerifier } from './adminAuth.ts';
import type {
  AdminBookingUpdateOutcome,
  AdminQueueJobSummary,
  BookingBusinessStatus,
  BookingCreateOutcome,
  BookingDocument,
  BookingHistoryAction,
  BookingHistoryEntry,
  BookingPayload,
  DistributedNotificationQueueDoc,
  NotificationDispatchResult,
  NotificationStatus,
  QueuedNotificationJob,
  QueueJobChannel,
  QueueJobStatus,
  QueueLastResult,
  QueueMessageType,
} from './bookingTypes.ts';
import {
  computeBookingFingerprint,
  getBelgradeDayString,
  sanitizeErrorMessage,
} from './bookingValidation.ts';
import { FirestoreBookingStore, FirestoreStoreError } from './firestoreBookingStore.ts';
import { NotificationService } from './notificationService.ts';

interface PersistedQueueState {
  version: 1;
  jobs: Record<string, QueuedNotificationJob>;
  idempotencyIndex: Record<string, { bookingId: string; createdAtMs: number }>;
  fingerprintIndex: Record<string, { bookingId: string; createdAtMs: number }>;
}

const DEFAULT_FINGERPRINT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes duplicate guard
const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_AUTO_ATTEMPTS = 5; // 1 initial + 4 retries -> 5th failure goes to dead_letter
export const DEFAULT_RETRY_BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000]; // 30s, 2m, 10m, 30m
const DEFAULT_LEASE_MS = 60_000;

const WEAK_SECRET_MARKERS = [
  'change-me',
  'changeme',
  'secret',
  'dev',
  'test',
  'example',
  'placeholder',
  'replace_with',
  '123456',
  'bookandgo',
  'default',
];

// Lazily initialized outside module global scope so Cloudflare workerd does not reject module load.
let ephemeralDevQueueKey: Buffer | null = null;
function getEphemeralDevQueueKey(): Buffer {
  if (!ephemeralDevQueueKey) {
    ephemeralDevQueueKey = crypto.randomBytes(32);
  }
  return ephemeralDevQueueKey;
}

function isStrictRuntimeEnv(): boolean {
  const raw = (process.env.APP_ENV || '').trim().toLowerCase();
  return raw === 'production' || raw === 'prod' || raw === 'staging' || raw === 'stage';
}

function isWeakSecret(val: string): boolean {
  const lower = val.trim().toLowerCase();
  if (lower.length < 32) return true;
  return WEAK_SECRET_MARKERS.some((marker) => lower.includes(marker));
}

function deriveQueueEncryptionKeys(options: {
  queueEncryptionSecret?: string;
  previousQueueEncryptionSecret?: string;
  strictSecrets: boolean;
}): { primary: Buffer; previous: Buffer | null } {
  const explicit = options.queueEncryptionSecret?.trim() || '';
  const envKey = process.env.QUEUE_ENCRYPTION_KEY?.trim() || '';
  const chosen = explicit || envKey;

  if (options.strictSecrets) {
    if (!chosen) {
      throw new Error(
        '[Book&Go] QUEUE_ENCRYPTION_KEY je obavezan u staging/production okruženju (nasumični i fallback ključevi su zabranjeni).'
      );
    }
    if (isWeakSecret(chosen)) {
      throw new Error(
        '[Book&Go] QUEUE_ENCRYPTION_KEY mora imati najmanje 32 nasumična karaktera bez placeholder vrednosti u staging/production okruženju.'
      );
    }
    const quoteSecret = process.env.QUOTE_SIGNING_SECRET?.trim() || '';
    if (quoteSecret && quoteSecret === chosen) {
      throw new Error(
        '[Book&Go] QUEUE_ENCRYPTION_KEY mora biti kriptografski odvojen od QUOTE_SIGNING_SECRET.'
      );
    }
    const rateSalt = process.env.RATE_LIMIT_HASH_SALT?.trim() || '';
    if (rateSalt && rateSalt === chosen) {
      throw new Error(
        '[Book&Go] QUEUE_ENCRYPTION_KEY mora biti kriptografski odvojen od RATE_LIMIT_HASH_SALT.'
      );
    }
  }

  const devFallback = chosen || process.env.QUOTE_SIGNING_SECRET?.trim() || '';
  const primary = devFallback
    ? crypto.createHash('sha256').update(devFallback).digest()
    : getEphemeralDevQueueKey();

  const prevRaw =
    options.previousQueueEncryptionSecret?.trim() ||
    process.env.QUEUE_ENCRYPTION_KEY_PREVIOUS?.trim() ||
    '';
  const previous =
    prevRaw.length >= 32 ? crypto.createHash('sha256').update(prevRaw).digest() : null;

  return { primary, previous };
}

export function encryptQueuePayload(payload: BookingPayload, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf-8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function tryDecryptWithKey(blob: string, key: Buffer): BookingPayload | null {
  try {
    const parts = blob.split('.');
    if (parts.length !== 3) return null;
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString('utf-8')) as BookingPayload;
  } catch {
    return null;
  }
}

export function decryptQueuePayload(
  blob: string,
  primaryKey: Buffer,
  previousKey: Buffer | null = null
): BookingPayload | null {
  const fromPrimary = tryDecryptWithKey(blob, primaryKey);
  if (fromPrimary) return fromPrimary;
  if (previousKey) {
    return tryDecryptWithKey(blob, previousKey);
  }
  return null;
}

function maskRecipient(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) {
    const [local, domain] = trimmed.split('@');
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}***@${domain || ''}`.slice(0, 100);
  }
  const digits = trimmed.replace(/\s+/g, '');
  if (digits.length <= 5) return '***';
  return `${digits.slice(0, 4)}****${digits.slice(-3)}`.slice(0, 60);
}

export interface BookingOrchestratorOptions {
  firestoreStore: FirestoreBookingStore;
  notificationService: NotificationService;
  adminAuthVerifier?: AdminAuthVerifier;
  queueFilePath?: string;
  queueEncryptionSecret?: string;
  previousQueueEncryptionSecret?: string;
  /**
   * When true (automatically enforced in APP_ENV=staging|production and when
   * firestoreStore.requireServerIamAuth is true):
   * - Local disk queue (`data/notification-queue.json`) is NEVER read or written.
   * - Local secret fallbacks are forbidden (QUEUE_ENCRYPTION_KEY must be strong & explicit).
   * - Booking submission fails closed (HTTP 503) if Firestore/IAM is unavailable.
   */
  durableFirestoreOnly?: boolean;
  instanceId?: string;
  leaseMs?: number;
  maxAutoAttempts?: number;
  fingerprintWindowMs?: number;
  retryBackoffMs?: number[];
  enableBackgroundWorker?: boolean;
  workerPollIntervalMs?: number;
}

/**
 * Coordinates atomic booking + durable notification queue persistence and resilient multi-instance dispatch.
 *
 * Delivery semantics (explicitly distinguished):
 * - Booking creation + initial queue job creation: ATOMIC & EXACTLY-ONCE across instances via
 *   `/booking_idempotency/{keyHash}` + single Firestore `:commit` writing `/bookings/{bookingId}`
 *   together with `/notification_queue/{jobId}`.
 * - External notification delivery (WhatsApp/Viber/Email):
 *   - Multi-instance mutual exclusion via atomic `updateTime` CAS lock (`lockedAt`, `lockedBy`, `leaseUntilMs`).
 *   - Transient errors (429, 5xx, connection refused/DNS) retry with exponential backoff up to 5 attempts,
 *     then transition to `dead_letter`.
 *   - Permanent errors (4xx/config/invalid recipient) transition immediately to `dead_letter`.
 *   - Uncertain provider timeouts (request sent, response timed out) stop blind automatic retries and mark
 *     `status: 'failed'` with `uncertainDelivery: true` so admin can verify before manual resend.
 */
export class BookingOrchestrator {
  private readonly firestoreStore: FirestoreBookingStore;
  private readonly notificationService: NotificationService;
  private readonly adminAuthVerifier?: AdminAuthVerifier;
  private readonly queueFilePath: string;
  private readonly durableFirestoreOnly: boolean;
  private readonly encryptionKey: Buffer;
  private readonly previousEncryptionKey: Buffer | null;
  readonly instanceId: string;
  private readonly leaseMs: number;
  private readonly maxAutoAttempts: number;
  private readonly fingerprintWindowMs: number;
  private readonly retryBackoffMs: number[];
  private state: PersistedQueueState;
  private readonly inFlightCreations = new Map<string, Promise<BookingCreateOutcome>>();
  private readonly inFlightDispatches = new Set<string>();
  private readonly inFlightEmailDispatches = new Set<string>();
  private workerTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: BookingOrchestratorOptions) {
    this.firestoreStore = options.firestoreStore;
    this.notificationService = options.notificationService;
    this.adminAuthVerifier = options.adminAuthVerifier;

    const strictEnv = isStrictRuntimeEnv();
    const storeStrict = this.firestoreStore.getTargetInfo().requireServerIamAuth;
    this.durableFirestoreOnly = options.durableFirestoreOnly ?? (strictEnv || storeStrict);

    const keys = deriveQueueEncryptionKeys({
      queueEncryptionSecret: options.queueEncryptionSecret,
      previousQueueEncryptionSecret: options.previousQueueEncryptionSecret,
      strictSecrets: strictEnv || this.durableFirestoreOnly,
    });
    this.encryptionKey = keys.primary;
    this.previousEncryptionKey = keys.previous;

    this.queueFilePath =
      options.queueFilePath || path.resolve(process.cwd(), 'data', 'notification-queue.json');
    this.instanceId =
      options.instanceId || `inst_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.maxAutoAttempts = options.maxAutoAttempts ?? MAX_AUTO_ATTEMPTS;
    this.fingerprintWindowMs = options.fingerprintWindowMs ?? DEFAULT_FINGERPRINT_WINDOW_MS;
    this.retryBackoffMs = options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
    this.state = this.durableFirestoreOnly ? this.createEmptyState() : this.loadStateFromDisk();

    if (options.enableBackgroundWorker !== false) {
      const intervalMs = options.workerPollIntervalMs ?? 30_000;
      this.workerTimer = setInterval(() => {
        void this.processDueRetries();
      }, intervalMs);
      if (typeof this.workerTimer.unref === 'function') {
        this.workerTimer.unref();
      }
    }
  }

  isDurableFirestoreOnly(): boolean {
    return this.durableFirestoreOnly;
  }

  stopWorker(): void {
    if (this.workerTimer) {
      clearInterval(this.workerTimer);
      this.workerTimer = null;
    }
  }

  private createEmptyState(): PersistedQueueState {
    return {
      version: 1,
      jobs: {},
      idempotencyIndex: {},
      fingerprintIndex: {},
    };
  }

  private loadStateFromDisk(): PersistedQueueState {
    if (this.durableFirestoreOnly) {
      return this.createEmptyState();
    }
    try {
      if (!fs.existsSync(this.queueFilePath)) {
        return this.createEmptyState();
      }
      const raw = fs.readFileSync(this.queueFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedQueueState>;
      return {
        version: 1,
        jobs: parsed.jobs && typeof parsed.jobs === 'object' ? parsed.jobs : {},
        idempotencyIndex:
          parsed.idempotencyIndex && typeof parsed.idempotencyIndex === 'object'
            ? parsed.idempotencyIndex
            : {},
        fingerprintIndex:
          parsed.fingerprintIndex && typeof parsed.fingerprintIndex === 'object'
            ? parsed.fingerprintIndex
            : {},
      };
    } catch (err) {
      console.error(
        '[Book&Go] Could not read notification queue state, starting fresh:',
        sanitizeErrorMessage(err)
      );
      return this.createEmptyState();
    }
  }

  private persistStateToDisk(): void {
    // STRICT CLOUD RUN RULE: Never touch local filesystem queue in staging/production
    if (this.durableFirestoreOnly) {
      return;
    }
    const now = Date.now();
    for (const [key, entry] of Object.entries(this.state.idempotencyIndex)) {
      if (now - entry.createdAtMs > DEFAULT_IDEMPOTENCY_TTL_MS) {
        delete this.state.idempotencyIndex[key];
      }
    }
    for (const [fp, entry] of Object.entries(this.state.fingerprintIndex)) {
      if (now - entry.createdAtMs > this.fingerprintWindowMs) {
        delete this.state.fingerprintIndex[fp];
      }
    }
    const jobEntries = Object.values(this.state.jobs);
    if (jobEntries.length > 500) {
      const removable = jobEntries
        .filter((j) => j.payload === null)
        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
      for (const oldJob of removable.slice(0, jobEntries.length - 500)) {
        delete this.state.jobs[oldJob.bookingId];
      }
    }

    try {
      const dir = path.dirname(this.queueFilePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmpPath = `${this.queueFilePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      });
      fs.renameSync(tmpPath, this.queueFilePath);
    } catch (err) {
      console.error(
        '[Book&Go] Failed to persist notification queue state:',
        sanitizeErrorMessage(err)
      );
    }
  }

  private computeIdempotencyDocId(idempotencyKey: string, fingerprint: string): string {
    if (idempotencyKey) {
      const digest = crypto
        .createHash('sha256')
        .update(`key:${idempotencyKey}`)
        .digest('hex')
        .slice(0, 40);
      return `idem_${digest}`;
    }
    // 10-minute bucketed fingerprint for requests without explicit client key
    const bucket = Math.floor(Date.now() / this.fingerprintWindowMs);
    const digest = crypto
      .createHash('sha256')
      .update(`fp:${fingerprint}:${bucket}`)
      .digest('hex')
      .slice(0, 40);
    return `idem_${digest}`;
  }

  private deriveDeterministicBookingId(idempotencyKey: string, fingerprint: string): string {
    const seed = idempotencyKey ? `key:${idempotencyKey}` : `fp:${fingerprint}`;
    const hex6 = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 6).toUpperCase();
    return `BG-${hex6}`;
  }

  private findExistingDuplicate(
    idempotencyKey: string,
    fingerprint: string
  ): QueuedNotificationJob | null {
    if (this.durableFirestoreOnly) {
      return null;
    }
    const now = Date.now();
    if (idempotencyKey) {
      const entry = this.state.idempotencyIndex[idempotencyKey];
      if (entry && now - entry.createdAtMs <= DEFAULT_IDEMPOTENCY_TTL_MS) {
        const job = this.state.jobs[entry.bookingId];
        if (job) return job;
      }
    }
    const fpEntry = this.state.fingerprintIndex[fingerprint];
    if (fpEntry && now - fpEntry.createdAtMs <= this.fingerprintWindowMs) {
      const job = this.state.jobs[fpEntry.bookingId];
      if (job) return job;
    }
    return null;
  }

  private resolvePrimaryOwnerQueueChannel(payload: BookingPayload): QueueJobChannel {
    const channels = this.notificationService.getConfiguredChannelsSummary();
    if (channels.viberConfigured && payload.channel === 'viber') return 'viber';
    if (channels.whatsappConfigured || channels.webhookConfigured) return 'whatsapp';
    if (channels.viberConfigured) return 'viber';
    if (channels.emailConfigured) return 'email';
    return payload.channel === 'viber' ? 'viber' : 'whatsapp';
  }

  private buildInitialQueueJobs(
    bookingId: string,
    payload: BookingPayload,
    nowMs: number,
    nowIso: string
  ): {
    all: Array<DistributedNotificationQueueDoc & { jobId: string }>;
    ownerJob: DistributedNotificationQueueDoc & { jobId: string };
    clientEmailJob: (DistributedNotificationQueueDoc & { jobId: string }) | null;
    adminEmailJob: (DistributedNotificationQueueDoc & { jobId: string }) | null;
  } {
    const encryptedPayload = encryptQueuePayload(payload, this.encryptionKey);
    const ownerChannel = this.resolvePrimaryOwnerQueueChannel(payload);
    const ownerTarget =
      ownerChannel === 'email'
        ? this.notificationService.resolveAdminNotificationEmail() || 'owner'
        : this.notificationService.resolveOwnerPhone() || 'owner';

    const ownerJob: DistributedNotificationQueueDoc & { jobId: string } = {
      jobId: `nq_${bookingId}_owner`,
      bookingId,
      channel: ownerChannel,
      recipient: maskRecipient(ownerTarget),
      messageType: 'owner_booking_alert',
      status: 'pending',
      state: 'pending',
      attempts: 0,
      attemptCount: 0,
      maxAttempts: this.maxAutoAttempts,
      createdAt: nowIso,
      updatedAt: nowIso,
      nextAttemptAt: nowIso,
      nextRetryAtMs: nowMs,
      lockedAt: '',
      lockedBy: '',
      leaseOwner: '',
      leaseUntilMs: 0,
      lastChannel: '',
      lastResult: 'pending',
      lastError: '',
      errorKind: '',
      uncertainDelivery: false,
      sentAt: '',
      idempotencyKey: `${bookingId}:owner_booking_alert:${ownerChannel}`,
      triggeredBy: 'initial',
      actorEmail: '',
      encryptedPayload,
    };

    const all: Array<DistributedNotificationQueueDoc & { jobId: string }> = [ownerJob];

    const customerEmail = (payload.customerEmail || '').trim().toLowerCase();
    let clientEmailJob: (DistributedNotificationQueueDoc & { jobId: string }) | null = null;
    if (customerEmail) {
      clientEmailJob = {
        jobId: `nq_${bookingId}_client_email`,
        bookingId,
        channel: 'email',
        recipient: maskRecipient(customerEmail),
        messageType: 'client_booking_received_email',
        status: 'pending',
        state: 'pending',
        attempts: 0,
        attemptCount: 0,
        maxAttempts: this.maxAutoAttempts,
        createdAt: nowIso,
        updatedAt: nowIso,
        nextAttemptAt: nowIso,
        nextRetryAtMs: nowMs,
        lockedAt: '',
        lockedBy: '',
        leaseOwner: '',
        leaseUntilMs: 0,
        lastChannel: '',
        lastResult: 'pending',
        lastError: '',
        errorKind: '',
        uncertainDelivery: false,
        sentAt: '',
        idempotencyKey: `${bookingId}:client_booking_received_email:email`,
        triggeredBy: 'initial',
        actorEmail: '',
        encryptedPayload,
      };
      all.push(clientEmailJob);
    }

    const adminEmail = this.notificationService.resolveAdminNotificationEmail();
    let adminEmailJob: (DistributedNotificationQueueDoc & { jobId: string }) | null = null;
    if (adminEmail) {
      adminEmailJob = {
        jobId: `nq_${bookingId}_admin_email`,
        bookingId,
        channel: 'email',
        recipient: maskRecipient(adminEmail),
        messageType: 'admin_new_booking_email',
        status: 'pending',
        state: 'pending',
        attempts: 0,
        attemptCount: 0,
        maxAttempts: this.maxAutoAttempts,
        createdAt: nowIso,
        updatedAt: nowIso,
        nextAttemptAt: nowIso,
        nextRetryAtMs: nowMs,
        lockedAt: '',
        lockedBy: '',
        leaseOwner: '',
        leaseUntilMs: 0,
        lastChannel: '',
        lastResult: 'pending',
        lastError: '',
        errorKind: '',
        uncertainDelivery: false,
        sentAt: '',
        idempotencyKey: `${bookingId}:admin_new_booking_email:email`,
        triggeredBy: 'initial',
        actorEmail: '',
        encryptedPayload,
      };
      all.push(adminEmailJob);
    }

    return { all, ownerJob, clientEmailJob, adminEmailJob };
  }

  async submitBooking(payload: BookingPayload): Promise<BookingCreateOutcome> {
    const fingerprint = computeBookingFingerprint(payload);
    const lockKey = payload.idempotencyKey || `fp:${fingerprint}`;

    // 1. Coalesce simultaneous identical requests hitting the same instance
    const activePromise = this.inFlightCreations.get(lockKey);
    if (activePromise) {
      const result = await activePromise;
      return result.saved ? { ...result, deduplicated: true } : result;
    }

    // 2. Fast local ledger check (disabled in durableFirestoreOnly mode — Firestore is authoritative)
    const existingJob = this.findExistingDuplicate(payload.idempotencyKey, fingerprint);
    if (existingJob) {
      return {
        ok: true,
        saved: true,
        deduplicated: true,
        bookingId: existingJob.bookingId,
        channel: payload.channel,
        notificationStatus: existingJob.notificationStatus,
        notificationChannel: existingJob.notificationChannel,
        notificationError:
          existingJob.notificationStatus === 'notification_sent'
            ? ''
            : existingJob.notificationError,
        statusCode: 200,
      };
    }

    const work = this.executeBookingSubmission(payload, fingerprint);
    this.inFlightCreations.set(lockKey, work);
    try {
      return await work;
    } finally {
      this.inFlightCreations.delete(lockKey);
    }
  }

  private async executeBookingSubmission(
    payload: BookingPayload,
    fingerprint: string
  ): Promise<BookingCreateOutcome> {
    if (this.durableFirestoreOnly && !this.firestoreStore.canUseServerCollections()) {
      console.error(
        '[Book&Go] Rejecting booking submission: durableFirestoreOnly requires server IAM Firestore access.'
      );
      return {
        ok: false,
        saved: false,
        error:
          'Sistem za trajno čuvanje rezervacija trenutno nije dostupan. Pokušajte ponovo za nekoliko trenutaka.',
        statusCode: 503,
      };
    }

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const day = getBelgradeDayString();

    // 1. Cross-instance atomic idempotency claim in Firestore (/booking_idempotency/{keyHash})
    const idempotencyDocId = this.computeIdempotencyDocId(payload.idempotencyKey, fingerprint);
    const primaryBookingId = this.deriveDeterministicBookingId(payload.idempotencyKey, fingerprint);

    let crossInstanceLockAcquired = false;
    try {
      const lockRes = await this.firestoreStore.claimIdempotencyLock(
        idempotencyDocId,
        primaryBookingId,
        nowMs + DEFAULT_IDEMPOTENCY_TTL_MS
      );
      if (!lockRes.acquired) {
        const winnerBookingId = lockRes.existingBookingId || primaryBookingId;
        return {
          ok: true,
          saved: true,
          deduplicated: true,
          bookingId: winnerBookingId,
          channel: payload.channel,
          notificationStatus: 'notification_pending',
          notificationChannel: '',
          notificationError: '',
          statusCode: 200,
        };
      }
      crossInstanceLockAcquired = true;
    } catch (err) {
      if (this.durableFirestoreOnly || (err instanceof FirestoreStoreError && err.statusCode >= 500)) {
        console.error('[Book&Go] Firestore idempotency lock failed:', sanitizeErrorMessage(err));
        return {
          ok: false,
          saved: false,
          error:
            'Rezervacija trenutno nije mogla biti sačuvana u bazi. Vaši podaci su sačuvani na ekranu — pokušajte ponovo za nekoliko sekundi.',
          statusCode: 503,
        };
      }
    }

    let bookingId = '';
    let saved = false;
    let createdQueueBundle: ReturnType<BookingOrchestrator['buildInitialQueueJobs']> | null = null;
    const useServerQueue = this.firestoreStore.canUseServerCollections();

    // 2. Atomically write `/bookings/{bookingId}` AND all `/notification_queue/{jobId}` docs in ONE commit!
    //    Guarantees no booking can ever be saved without its durable notification jobs, and
    //    no external notification is ever sent before the booking is durably committed.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const candidateId =
        attempt === 0
          ? primaryBookingId
          : `BG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      const doc: BookingDocument = {
        ...payload,
        bookingId: candidateId,
        status: 'novo',
        notes: payload.notes || '',
        internalNotes: '',
        cancellationReason: '',
        lastUpdatedBy: '',
        day,
        notificationStatus: 'received',
        notificationChannel: '',
        notificationLastAttemptAt: '',
        notificationError: '',
        notificationAttempts: 0,
      };

      const queueBundle = useServerQueue
        ? this.buildInitialQueueJobs(candidateId, payload, nowMs, nowIso)
        : null;

      try {
        if (queueBundle) {
          await this.firestoreStore.createBookingWithQueueJobs(doc, queueBundle.all);
        } else {
          await this.firestoreStore.createBooking(doc);
        }
        bookingId = candidateId;
        createdQueueBundle = queueBundle;
        saved = true;
        break;
      } catch (err) {
        if (err instanceof FirestoreStoreError && err.alreadyExists) {
          continue;
        }
        if (crossInstanceLockAcquired) {
          await this.firestoreStore.releaseIdempotencyLock(idempotencyDocId);
        }
        console.error('[Book&Go] Atomic booking + queue commit failed:', sanitizeErrorMessage(err));
        return {
          ok: false,
          saved: false,
          error:
            'Rezervacija trenutno nije mogla biti sačuvana u bazi. Vaši podaci su sačuvani na ekranu — pokušajte ponovo za nekoliko sekundi.',
          statusCode: 503,
        };
      }
    }

    if (!saved || !bookingId) {
      if (crossInstanceLockAcquired) {
        await this.firestoreStore.releaseIdempotencyLock(idempotencyDocId);
      }
      return {
        ok: false,
        saved: false,
        error: 'Nije uspelo generisanje jedinstvene šifre rezervacije. Pokušajte ponovo.',
        statusCode: 503,
      };
    }

    const hasClientEmail = Boolean((payload.customerEmail || '').trim());
    const hasAdminEmail = Boolean(this.notificationService.resolveAdminNotificationEmail());

    // 3. In development preview mode only (non-durableFirestoreOnly), keep local mirror
    if (!this.durableFirestoreOnly) {
      const localJob: QueuedNotificationJob = {
        bookingId,
        idempotencyKey: payload.idempotencyKey,
        fingerprint,
        notificationStatus: 'notification_pending',
        notificationChannel: '',
        notificationLastAttemptAt: '',
        notificationError: '',
        notificationAttempts: 0,
        nextRetryAt: nowIso,
        clientEmailStatus: hasClientEmail ? 'notification_pending' : 'not_provided',
        clientEmailChannel: '',
        clientEmailLastAttemptAt: '',
        clientEmailError: '',
        clientEmailAttempts: 0,
        adminEmailStatus: hasAdminEmail ? 'notification_pending' : 'not_configured',
        adminEmailChannel: '',
        adminEmailLastAttemptAt: '',
        adminEmailError: '',
        adminEmailAttempts: 0,
        payload,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.state.jobs[bookingId] = localJob;
      if (payload.idempotencyKey) {
        this.state.idempotencyIndex[payload.idempotencyKey] = { bookingId, createdAtMs: nowMs };
      }
      this.state.fingerprintIndex[fingerprint] = { bookingId, createdAtMs: nowMs };
      this.persistStateToDisk();
    }

    // 4. Dispatch durable Firestore queue jobs (primary path when server IAM is active)
    if (useServerQueue && createdQueueBundle) {
      const ownerExec = await this.processDistributedJob(
        createdQueueBundle.ownerJob.jobId,
        'initial',
        { forceImmediate: true }
      );
      const dispatchResult: NotificationDispatchResult = ownerExec.result ?? {
        status: 'notification_failed',
        channel: '',
        channelsTried: [],
        attemptedAt: new Date().toISOString(),
        error: 'Zadatak je već preuzet od strane druge instance.',
        attempts: [],
      };

      let clientEmailStatus: NotificationStatus | 'not_provided' = hasClientEmail
        ? 'notification_pending'
        : 'not_provided';
      let clientEmailError = '';
      if (createdQueueBundle.clientEmailJob) {
        const clientExec = await this.processDistributedJob(
          createdQueueBundle.clientEmailJob.jobId,
          'initial',
          { forceImmediate: true }
        );
        if (clientExec.result) {
          clientEmailStatus = clientExec.result.status;
          clientEmailError =
            clientExec.result.status === 'notification_sent' ? '' : clientExec.result.error;
        }
      }

      let adminEmailStatus: NotificationStatus | 'not_configured' = hasAdminEmail
        ? 'notification_pending'
        : 'not_configured';
      if (createdQueueBundle.adminEmailJob) {
        const primaryAlreadySentAdminEmail =
          dispatchResult.status === 'notification_sent' &&
          (dispatchResult.channel === 'email_resend' || dispatchResult.channel === 'email_smtp');

        if (primaryAlreadySentAdminEmail) {
          adminEmailStatus = 'notification_sent';
          await this.firestoreStore.completeDistributedNotificationJob(
            createdQueueBundle.adminEmailJob.jobId,
            {
              status: 'sent',
              state: 'sent',
              attempts: 1,
              attemptCount: 1,
              nextAttemptAt: '',
              nextRetryAtMs: 0,
              lastChannel:
                dispatchResult.channel === 'email_resend'
                  ? 'admin_email_resend'
                  : 'admin_email_smtp',
              lastResult: 'sent',
              lastError: '',
              errorKind: '',
              uncertainDelivery: false,
              sentAt: dispatchResult.attemptedAt,
              wipePayload: true,
            }
          );
        } else {
          const adminExec = await this.processDistributedJob(
            createdQueueBundle.adminEmailJob.jobId,
            'initial',
            { forceImmediate: true }
          );
          if (adminExec.result) {
            adminEmailStatus = adminExec.result.status;
          }
        }
      }

      console.info(`[Book&Go] Booking ${bookingId} saved (durable Firestore queue)`, {
        zone: payload.zoneLabel,
        totalRsd: payload.totalRsd,
        notificationStatus: dispatchResult.status,
        notificationChannel: dispatchResult.channel || 'none',
        clientEmailStatus,
        adminEmailStatus,
      });

      return {
        ok: true,
        saved: true,
        bookingId,
        channel: payload.channel,
        notificationStatus: dispatchResult.status,
        notificationChannel: dispatchResult.channel,
        notificationError:
          dispatchResult.status === 'notification_sent' ? '' : dispatchResult.error,
        clientEmailStatus,
        clientEmailError,
        adminEmailStatus,
        statusCode: 201,
      };
    }

    // 5. Local development preview fallback (non-staging/non-production without server IAM)
    const dispatchResult = await this.dispatchJob(bookingId, 'initial');
    const emailOutcome = await this.dispatchBookingEmails(
      bookingId,
      payload,
      dispatchResult,
      'initial'
    );

    console.info(`[Book&Go] Booking ${bookingId} saved`, {
      zone: payload.zoneLabel,
      totalRsd: payload.totalRsd,
      notificationStatus: dispatchResult.status,
      notificationChannel: dispatchResult.channel || 'none',
      clientEmailStatus: emailOutcome.clientEmailStatus,
      adminEmailStatus: emailOutcome.adminEmailStatus,
    });

    return {
      ok: true,
      saved: true,
      bookingId,
      channel: payload.channel,
      notificationStatus: dispatchResult.status,
      notificationChannel: dispatchResult.channel,
      notificationError: dispatchResult.status === 'notification_sent' ? '' : dispatchResult.error,
      clientEmailStatus: emailOutcome.clientEmailStatus,
      clientEmailError: emailOutcome.clientEmailError,
      adminEmailStatus: emailOutcome.adminEmailStatus,
      statusCode: 201,
    };
  }

  private hasPendingWork(job: QueuedNotificationJob): boolean {
    const primaryPending =
      job.notificationStatus !== 'notification_sent' &&
      job.notificationAttempts < this.maxAutoAttempts;
    const clientEmailPending =
      job.clientEmailStatus === 'notification_pending' ||
      (job.clientEmailStatus === 'notification_failed' &&
        (job.clientEmailAttempts || 0) < this.maxAutoAttempts);
    const adminEmailPending =
      job.adminEmailStatus === 'notification_pending' ||
      (job.adminEmailStatus === 'notification_failed' &&
        (job.adminEmailAttempts || 0) < this.maxAutoAttempts);
    return primaryPending || clientEmailPending || adminEmailPending;
  }

  private async dispatchBookingEmails(
    bookingId: string,
    payload: BookingPayload,
    primaryResult: NotificationDispatchResult | null,
    triggeredBy: 'initial' | 'retry'
  ): Promise<{
    clientEmailStatus: NotificationStatus | 'not_provided';
    clientEmailError: string;
    adminEmailStatus: NotificationStatus | 'not_configured';
  }> {
    const job = this.state.jobs[bookingId];
    const hasClientEmail = Boolean((payload.customerEmail || '').trim());
    const hasAdminEmail = Boolean(this.notificationService.resolveAdminNotificationEmail());
    const defaultClientStatus: NotificationStatus | 'not_provided' = hasClientEmail
      ? job?.clientEmailStatus || 'notification_pending'
      : 'not_provided';
    const defaultAdminStatus: NotificationStatus | 'not_configured' = hasAdminEmail
      ? job?.adminEmailStatus || 'notification_pending'
      : 'not_configured';

    if (!hasClientEmail && !hasAdminEmail) {
      return {
        clientEmailStatus: 'not_provided',
        clientEmailError: '',
        adminEmailStatus: 'not_configured',
      };
    }

    if (this.inFlightEmailDispatches.has(bookingId)) {
      return {
        clientEmailStatus: defaultClientStatus,
        clientEmailError: job?.clientEmailError || '',
        adminEmailStatus: defaultAdminStatus,
      };
    }

    this.inFlightEmailDispatches.add(bookingId);
    try {
      let clientStatus: NotificationStatus | 'not_provided' = defaultClientStatus;
      let clientError = job?.clientEmailError || '';
      let adminStatus: NotificationStatus | 'not_configured' = defaultAdminStatus;

      if (hasClientEmail && clientStatus !== 'notification_sent') {
        const nextAttempt = Math.min(100, (job?.clientEmailAttempts || 0) + 1);
        const res = await this.notificationService.sendClientRequestReceivedEmail(bookingId, payload);
        clientStatus = res.status;
        clientError = res.status === 'notification_sent' ? '' : res.error;

        if (job) {
          job.clientEmailStatus = res.status;
          job.clientEmailChannel = res.channel || 'client_email';
          job.clientEmailLastAttemptAt = res.attemptedAt;
          job.clientEmailError = clientError;
          job.clientEmailAttempts = nextAttempt;
          job.updatedAt = res.attemptedAt;
        }

        await this.recordAuditEvent(
          bookingId,
          nextAttempt,
          {
            ...res,
            channel: res.channel || 'client_email',
            channelsTried:
              res.channelsTried.length > 0 ? res.channelsTried : ['client_email'],
          },
          triggeredBy
        );
      }

      const primaryAlreadySentAdminEmail =
        primaryResult?.status === 'notification_sent' &&
        (primaryResult.channel === 'email_resend' || primaryResult.channel === 'email_smtp');

      if (hasAdminEmail && adminStatus !== 'notification_sent') {
        if (primaryAlreadySentAdminEmail) {
          adminStatus = 'notification_sent';
          if (job) {
            job.adminEmailStatus = 'notification_sent';
            job.adminEmailChannel =
              primaryResult.channel === 'email_resend' ? 'admin_email_resend' : 'admin_email_smtp';
            job.adminEmailLastAttemptAt = primaryResult.attemptedAt;
            job.adminEmailError = '';
            job.adminEmailAttempts = Math.max(1, job.adminEmailAttempts || 0);
          }
        } else {
          const nextAttempt = Math.min(100, (job?.adminEmailAttempts || 0) + 1);
          const res = await this.notificationService.sendAdminNewBookingEmail(bookingId, payload);
          adminStatus = res.status;

          if (job) {
            job.adminEmailStatus = res.status;
            job.adminEmailChannel = res.channel || 'admin_email';
            job.adminEmailLastAttemptAt = res.attemptedAt;
            job.adminEmailError = res.status === 'notification_sent' ? '' : res.error;
            job.adminEmailAttempts = nextAttempt;
            job.updatedAt = res.attemptedAt;
          }

          await this.recordAuditEvent(
            bookingId,
            nextAttempt,
            {
              ...res,
              channel: res.channel || 'admin_email',
              channelsTried:
                res.channelsTried.length > 0 ? res.channelsTried : ['admin_email'],
            },
            triggeredBy
          );
        }
      }

      if (job) {
        if (this.hasPendingWork(job)) {
          const attemptsSoFar = Math.max(
            job.notificationAttempts,
            job.clientEmailAttempts || 0,
            job.adminEmailAttempts || 0,
            1
          );
          const delayMs =
            this.retryBackoffMs[Math.min(attemptsSoFar - 1, this.retryBackoffMs.length - 1)] ??
            60_000;
          job.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
          if (!job.payload) {
            job.payload = payload;
          }
        } else {
          job.nextRetryAt = null;
          job.payload = null;
        }
        this.persistStateToDisk();
      }

      return {
        clientEmailStatus: clientStatus,
        clientEmailError: clientError,
        adminEmailStatus: adminStatus,
      };
    } catch (err) {
      const safeErr = sanitizeErrorMessage(err, 180);
      console.error(`[Book&Go] Email dispatch error for ${bookingId}:`, safeErr);
      return {
        clientEmailStatus: hasClientEmail ? 'notification_failed' : 'not_provided',
        clientEmailError: hasClientEmail ? safeErr : '',
        adminEmailStatus: hasAdminEmail ? 'notification_failed' : 'not_configured',
      };
    } finally {
      this.inFlightEmailDispatches.delete(bookingId);
    }
  }

  private async dispatchMessageByType(
    messageType: QueueMessageType,
    bookingId: string,
    payload: BookingPayload
  ): Promise<NotificationDispatchResult> {
    if (messageType === 'client_booking_received_email') {
      const res = await this.notificationService.sendClientRequestReceivedEmail(bookingId, payload);
      return {
        ...res,
        channel: res.channel || 'client_email',
        channelsTried: res.channelsTried.length > 0 ? res.channelsTried : ['client_email'],
      };
    }
    if (messageType === 'admin_new_booking_email') {
      const res = await this.notificationService.sendAdminNewBookingEmail(bookingId, payload);
      return {
        ...res,
        channel: res.channel || 'admin_email',
        channelsTried: res.channelsTried.length > 0 ? res.channelsTried : ['admin_email'],
      };
    }
    return this.notificationService.dispatch(bookingId, payload);
  }

  /**
   * Claims and processes a single durable Firestore notification job atomically.
   * Safe to invoke concurrently from multiple Cloud Run instances — ONLY ONE instance
   * wins the Firestore `updateTime` CAS lock.
   */
  async processDistributedJob(
    jobId: string,
    triggeredBy: 'initial' | 'retry' | 'admin',
    options?: { forceImmediate?: boolean }
  ): Promise<{
    acquired: boolean;
    result?: NotificationDispatchResult;
    finalStatus?: QueueJobStatus;
  }> {
    const lease = await this.firestoreStore.tryAcquireDistributedNotificationLease(
      jobId,
      this.instanceId,
      this.leaseMs,
      options
    );
    if (!lease.acquired || !lease.job) {
      return { acquired: false };
    }

    const jobDoc = lease.job;
    const bookingId = jobDoc.bookingId;
    const messageType: QueueMessageType = jobDoc.messageType || 'owner_booking_alert';
    const maxAttempts = jobDoc.maxAttempts ?? this.maxAutoAttempts;
    const prevAttempts = jobDoc.attempts ?? jobDoc.attemptCount ?? 0;

    const payload = decryptQueuePayload(
      jobDoc.encryptedPayload,
      this.encryptionKey,
      this.previousEncryptionKey
    );
    if (!payload) {
      const nextAttempts = Math.min(100, prevAttempts + 1);
      await this.firestoreStore.completeDistributedNotificationJob(jobId, {
        status: 'dead_letter',
        state: 'exhausted',
        attempts: nextAttempts,
        attemptCount: nextAttempts,
        nextAttemptAt: '',
        nextRetryAtMs: 0,
        lastChannel: '',
        lastResult: 'decrypt_error',
        lastError: 'Nije moguće dekriptovati zadatak obaveštavanja (proverite QUEUE_ENCRYPTION_KEY).',
        errorKind: 'permanent',
        uncertainDelivery: false,
        wipePayload: true,
      });
      return { acquired: true, finalStatus: 'dead_letter' };
    }

    const dispatchResult = await this.dispatchMessageByType(messageType, bookingId, payload);
    const nextAttempts = Math.min(100, prevAttempts + 1);
    let finalStatus: QueueJobStatus;

    if (dispatchResult.status === 'notification_sent') {
      finalStatus = 'sent';
      await this.firestoreStore.completeDistributedNotificationJob(jobId, {
        status: 'sent',
        state: 'sent',
        attempts: nextAttempts,
        attemptCount: nextAttempts,
        nextAttemptAt: '',
        nextRetryAtMs: 0,
        lastChannel: dispatchResult.channel,
        lastResult: 'sent',
        lastError: '',
        errorKind: '',
        uncertainDelivery: false,
        sentAt: dispatchResult.attemptedAt,
        wipePayload: true,
      });
    } else if (
      dispatchResult.errorKind === 'uncertain_timeout' ||
      dispatchResult.uncertainDelivery
    ) {
      // Request was sent but provider response timed out -> stop blind auto-retry to prevent duplicates!
      finalStatus = 'failed';
      await this.firestoreStore.completeDistributedNotificationJob(jobId, {
        status: 'failed',
        state: 'failed',
        attempts: nextAttempts,
        attemptCount: nextAttempts,
        nextAttemptAt: '',
        nextRetryAtMs: 0,
        lastChannel: '',
        lastResult: 'uncertain_timeout',
        lastError:
          dispatchResult.error ||
          'Timeout provajdera nakon slanja zahteva — proveriti isporuku pre ručnog ponovnog slanja.',
        errorKind: 'uncertain_timeout',
        uncertainDelivery: true,
        wipePayload: false,
      });
    } else if (dispatchResult.errorKind === 'permanent') {
      finalStatus = 'dead_letter';
      await this.firestoreStore.completeDistributedNotificationJob(jobId, {
        status: 'dead_letter',
        state: 'exhausted',
        attempts: nextAttempts,
        attemptCount: nextAttempts,
        nextAttemptAt: '',
        nextRetryAtMs: 0,
        lastChannel: '',
        lastResult: 'failed_permanent',
        lastError: dispatchResult.error,
        errorKind: 'permanent',
        uncertainDelivery: false,
        wipePayload: true,
      });
    } else {
      const exhausted = nextAttempts >= maxAttempts;
      if (exhausted) {
        finalStatus = 'dead_letter';
        await this.firestoreStore.completeDistributedNotificationJob(jobId, {
          status: 'dead_letter',
          state: 'exhausted',
          attempts: nextAttempts,
          attemptCount: nextAttempts,
          nextAttemptAt: '',
          nextRetryAtMs: 0,
          lastChannel: '',
          lastResult: 'failed_exhausted',
          lastError: dispatchResult.error,
          errorKind: 'transient',
          uncertainDelivery: false,
          wipePayload: true,
        });
      } else {
        finalStatus = 'retry';
        const delayMs =
          this.retryBackoffMs[Math.min(nextAttempts - 1, this.retryBackoffMs.length - 1)] ??
          1_800_000;
        const nextRetryAtMs = Date.now() + delayMs;
        await this.firestoreStore.completeDistributedNotificationJob(jobId, {
          status: 'retry',
          state: 'failed',
          attempts: nextAttempts,
          attemptCount: nextAttempts,
          nextAttemptAt: new Date(nextRetryAtMs).toISOString(),
          nextRetryAtMs,
          lastChannel: '',
          lastResult: 'retry_scheduled',
          lastError: dispatchResult.error,
          errorKind: 'transient',
          uncertainDelivery: false,
          wipePayload: false,
        });
      }
    }

    // Sync booking notification metadata for owner alerts (NEVER modifies booking.status!)
    if (messageType === 'owner_booking_alert') {
      await this.firestoreStore.updateBookingNotificationAsServer(bookingId, {
        notificationStatus:
          dispatchResult.status === 'notification_sent'
            ? 'notification_sent'
            : finalStatus === 'retry'
            ? 'notification_pending'
            : 'notification_failed',
        notificationChannel: dispatchResult.channel,
        notificationLastAttemptAt: dispatchResult.attemptedAt,
        notificationError:
          dispatchResult.status === 'notification_sent' ? '' : dispatchResult.error,
        notificationAttempts: nextAttempts,
      });
    }

    // Sync local dev mirror only if non-durableFirestoreOnly
    if (!this.durableFirestoreOnly) {
      const localJob = this.state.jobs[bookingId];
      if (localJob && messageType === 'owner_booking_alert') {
        localJob.notificationAttempts = nextAttempts;
        localJob.notificationLastAttemptAt = dispatchResult.attemptedAt;
        localJob.updatedAt = dispatchResult.attemptedAt;
        localJob.notificationStatus = dispatchResult.status;
        localJob.notificationChannel = dispatchResult.channel;
        localJob.notificationError = dispatchResult.error;
        if (finalStatus === 'sent' || finalStatus === 'dead_letter') {
          localJob.nextRetryAt = null;
          localJob.payload = null;
        }
        this.persistStateToDisk();
      }
    }

    await this.recordAuditEvent(bookingId, nextAttempts, dispatchResult, triggeredBy);
    return { acquired: true, result: dispatchResult, finalStatus };
  }

  private async recordAuditEvent(
    bookingId: string,
    attemptNumber: number,
    dispatchResult: NotificationDispatchResult,
    triggeredBy: 'initial' | 'retry' | 'admin'
  ): Promise<void> {
    const suffix = triggeredBy === 'admin' ? 'adm_' : '';
    const eventId = `ntf_${bookingId.replace(/[^A-Z0-9]/g, '')}_${suffix}${attemptNumber}_${crypto
      .randomBytes(3)
      .toString('hex')}`;
    try {
      await this.firestoreStore.appendNotificationEvent({
        eventId,
        bookingId,
        status: dispatchResult.status,
        channel: dispatchResult.channel,
        channelsTried: dispatchResult.channelsTried,
        attemptNumber,
        attemptedAt: dispatchResult.attemptedAt,
        error: dispatchResult.error,
        triggeredBy,
      });
    } catch (auditErr) {
      console.error(
        `[Book&Go] Failed to log notification audit event for ${bookingId}:`,
        sanitizeErrorMessage(auditErr)
      );
    }
  }

  async dispatchJob(
    bookingId: string,
    triggeredBy: 'initial' | 'retry'
  ): Promise<NotificationDispatchResult> {
    // Primary multi-instance path: atomic lease claim in Firestore /notification_queue
    if (this.firestoreStore.canUseServerCollections()) {
      const targetJobId = (await this.firestoreStore.getNotificationQueueJobAsServer(
        `nq_${bookingId}_owner`
      ))
        ? `nq_${bookingId}_owner`
        : bookingId;
      const distributed = await this.processDistributedJob(targetJobId, triggeredBy);
      if (distributed.acquired && distributed.result) {
        return distributed.result;
      }
      if (!distributed.acquired) {
        const local = this.state.jobs[bookingId];
        return {
          status:
            local?.notificationStatus === 'notification_sent'
              ? 'notification_sent'
              : 'notification_failed',
          channel: local?.notificationChannel || '',
          channelsTried: [],
          attemptedAt: new Date().toISOString(),
          error:
            local?.notificationStatus === 'notification_sent'
              ? ''
              : 'Zadatak je već preuzet od strane druge instance.',
          attempts: [],
        };
      }
    }

    if (this.durableFirestoreOnly) {
      return {
        status: 'notification_failed',
        channel: '',
        channelsTried: [],
        attemptedAt: new Date().toISOString(),
        error: 'Serverski Firestore queue nije dostupan.',
        attempts: [],
      };
    }

    // Single-instance local dev fallback
    const job = this.state.jobs[bookingId];
    if (!job) {
      return {
        status: 'notification_failed',
        channel: '',
        channelsTried: [],
        attemptedAt: new Date().toISOString(),
        error: 'Zadatak obaveštavanja nije pronađen.',
        attempts: [],
      };
    }

    if (job.notificationStatus === 'notification_sent') {
      return {
        status: 'notification_sent',
        channel: job.notificationChannel,
        channelsTried: job.notificationChannel ? [job.notificationChannel] : [],
        attemptedAt: job.notificationLastAttemptAt || new Date().toISOString(),
        error: '',
        attempts: [],
      };
    }

    if (!job.payload) {
      return {
        status: 'notification_failed',
        channel: '',
        channelsTried: [],
        attemptedAt: new Date().toISOString(),
        error: job.notificationError || 'Podaci zadatka više nisu u lokalnom redu.',
        attempts: [],
      };
    }

    if (this.inFlightDispatches.has(bookingId)) {
      return {
        status: 'notification_failed',
        channel: '',
        channelsTried: [],
        attemptedAt: new Date().toISOString(),
        error: 'Slanje obaveštenja je već u toku.',
        attempts: [],
      };
    }

    this.inFlightDispatches.add(bookingId);
    try {
      const dispatchResult = await this.notificationService.dispatch(bookingId, job.payload);
      const nextAttempts = Math.min(100, job.notificationAttempts + 1);

      job.notificationAttempts = nextAttempts;
      job.notificationLastAttemptAt = dispatchResult.attemptedAt;
      job.updatedAt = dispatchResult.attemptedAt;

      if (dispatchResult.status === 'notification_sent') {
        job.notificationStatus = 'notification_sent';
        job.notificationChannel = dispatchResult.channel;
        job.notificationError = '';
        if (!this.hasPendingWork(job)) {
          job.nextRetryAt = null;
          job.payload = null;
        }
      } else {
        job.notificationStatus = 'notification_failed';
        job.notificationChannel = '';
        job.notificationError = dispatchResult.error;
        if (
          dispatchResult.errorKind !== 'permanent' &&
          dispatchResult.errorKind !== 'uncertain_timeout' &&
          nextAttempts < this.maxAutoAttempts
        ) {
          const delayMs =
            this.retryBackoffMs[Math.min(nextAttempts - 1, this.retryBackoffMs.length - 1)] ??
            60_000;
          job.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
        } else if (!this.hasPendingWork(job)) {
          job.nextRetryAt = null;
          job.payload = null;
        }
      }

      this.persistStateToDisk();
      await this.recordAuditEvent(bookingId, nextAttempts, dispatchResult, triggeredBy);
      return dispatchResult;
    } finally {
      this.inFlightDispatches.delete(bookingId);
    }
  }

  /**
   * Recovers pending/retry/expired-lease jobs across the durable Firestore queue.
   * Safe to trigger from periodic worker, Cloud Scheduler / HTTP trigger endpoint, or Admin Panel.
   */
  async processDueRetries(forceImmediate = false): Promise<number> {
    let processed = 0;

    if (this.firestoreStore.canUseServerCollections()) {
      const dueDocs = await this.firestoreStore.listDueDistributedNotificationJobs(
        forceImmediate ? Number.MAX_SAFE_INTEGER : Date.now()
      );
      for (const doc of dueDocs) {
        const targetId = doc.jobId || doc.bookingId;
        const res = await this.processDistributedJob(targetId, 'retry', { forceImmediate });
        if (res.acquired) processed += 1;
      }
      return processed;
    }

    if (this.durableFirestoreOnly) {
      return 0;
    }

    const nowMs = Date.now();
    for (const job of Object.values(this.state.jobs)) {
      if (!job.payload) continue;
      if (!this.hasPendingWork(job)) continue;

      const isPendingStartup =
        job.notificationStatus === 'received' ||
        job.notificationStatus === 'notification_pending' ||
        job.clientEmailStatus === 'notification_pending' ||
        job.adminEmailStatus === 'notification_pending';
      const isDueRetry =
        job.nextRetryAt !== null &&
        (forceImmediate || Date.parse(job.nextRetryAt) <= nowMs);

      if (!isPendingStartup && !isDueRetry) continue;

      const payloadSnapshot = job.payload;
      let primaryResult: NotificationDispatchResult | null = null;
      let didWork = false;

      if (
        job.notificationStatus !== 'notification_sent' &&
        job.notificationAttempts < this.maxAutoAttempts &&
        !this.inFlightDispatches.has(job.bookingId)
      ) {
        primaryResult = await this.dispatchJob(job.bookingId, 'retry');
        didWork = true;
      }

      const needsEmailRetry =
        (job.clientEmailStatus === 'notification_pending' ||
          (job.clientEmailStatus === 'notification_failed' &&
            (job.clientEmailAttempts || 0) < this.maxAutoAttempts)) ||
        (job.adminEmailStatus === 'notification_pending' ||
          (job.adminEmailStatus === 'notification_failed' &&
            (job.adminEmailAttempts || 0) < this.maxAutoAttempts));

      if (needsEmailRetry && !this.inFlightEmailDispatches.has(job.bookingId)) {
        await this.dispatchBookingEmails(job.bookingId, payloadSnapshot, primaryResult, 'retry');
        didWork = true;
      }

      if (didWork) {
        processed += 1;
      }
    }

    return processed;
  }

  /**
   * Admin-triggered operational update (status, internalNotes, cancellationReason) for an EXISTING booking.
   */
  async updateBookingAsAdmin(
    bookingId: string,
    adminIdToken: string,
    rawInput: unknown,
    verifiedActor?: { uid: string; email: string }
  ): Promise<AdminBookingUpdateOutcome> {
    if (!/^BG-[A-Z0-9]{6}$/.test(bookingId)) {
      return { ok: false, statusCode: 400, bookingId, error: 'Neispravna šifra rezervacije.' };
    }
    if (!adminIdToken || adminIdToken.length < 20) {
      return { ok: false, statusCode: 401, bookingId, error: 'Nedostaje administratorska prijava.' };
    }
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      return { ok: false, statusCode: 400, bookingId, error: 'Neispravan format zahteva za izmenu.' };
    }

    const inputObj = rawInput as Record<string, unknown>;
    const allowedKeys = new Set(['status', 'internalNotes', 'cancellationReason']);
    for (const key of Object.keys(inputObj)) {
      if (!allowedKeys.has(key)) {
        return {
          ok: false,
          statusCode: 400,
          bookingId,
          error: `Originalni podatak rezervacije ("${key}") ne može biti naknadno izmenjen.`,
        };
      }
    }

    let actorUid = verifiedActor?.uid || '';
    let actorEmail = verifiedActor?.email || '';
    if (this.adminAuthVerifier) {
      const authCheck = await this.adminAuthVerifier.verifyAdminToken(adminIdToken);
      if (!authCheck.ok) {
        return {
          ok: false,
          statusCode: authCheck.statusCode,
          bookingId,
          error: authCheck.error || 'Pristup odbijen.',
        };
      }
      actorUid = authCheck.uid || actorUid;
      actorEmail = authCheck.email || actorEmail;
    }

    const ALLOWED_STATUSES: ReadonlyArray<BookingBusinessStatus> = [
      'novo',
      'potvrdjeno',
      'u_realizaciji',
      'zavrseno',
      'otkazano',
    ];
    const STATUS_LABELS_SR: Record<BookingBusinessStatus, string> = {
      novo: 'Nova',
      potvrdjeno: 'Potvrđena',
      u_realizaciji: 'U realizaciji',
      zavrseno: 'Realizovana',
      otkazano: 'Otkazana',
    };

    if (
      inputObj.status !== undefined &&
      (typeof inputObj.status !== 'string' ||
        !ALLOWED_STATUSES.includes(inputObj.status as BookingBusinessStatus))
    ) {
      return {
        ok: false,
        statusCode: 400,
        bookingId,
        error: 'Nevažeći poslovni status rezervacije.',
      };
    }

    if (inputObj.internalNotes !== undefined && typeof inputObj.internalNotes !== 'string') {
      return { ok: false, statusCode: 400, bookingId, error: 'Interna napomena mora biti tekst.' };
    }
    if (
      inputObj.cancellationReason !== undefined &&
      typeof inputObj.cancellationReason !== 'string'
    ) {
      return { ok: false, statusCode: 400, bookingId, error: 'Razlog otkazivanja mora biti tekst.' };
    }

    const cleanField = (val: string, maxLen: number): string =>
      val.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim().slice(0, maxLen);

    let existingBooking: BookingDocument | null;
    try {
      existingBooking = await this.firestoreStore.getBookingAsAdmin(bookingId, adminIdToken);
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.permissionDenied) {
        return {
          ok: false,
          statusCode: 403,
          bookingId,
          error: 'Pristup odbijen. Samo ovlašćeni administrator može menjati rezervacije.',
        };
      }
      return {
        ok: false,
        statusCode: 503,
        bookingId,
        error: 'Nije moguće učitati rezervaciju iz baze.',
      };
    }

    if (!existingBooking) {
      return {
        ok: false,
        statusCode: 404,
        bookingId,
        error: 'Rezervacija nije pronađena u bazi.',
      };
    }

    const prevStatus: BookingBusinessStatus = existingBooking.status;
    const nextStatus: BookingBusinessStatus =
      (inputObj.status as BookingBusinessStatus | undefined) ?? prevStatus;

    const prevInternalNotes = existingBooking.internalNotes || '';
    const nextInternalNotes =
      inputObj.internalNotes !== undefined
        ? cleanField(inputObj.internalNotes, 400)
        : prevInternalNotes;

    const prevReason = existingBooking.cancellationReason || '';
    let nextReason =
      inputObj.cancellationReason !== undefined
        ? cleanField(inputObj.cancellationReason, 240)
        : nextStatus === 'otkazano'
        ? prevReason
        : '';

    if (nextStatus === 'otkazano') {
      if (nextReason.length < 3) {
        return {
          ok: false,
          statusCode: 400,
          bookingId,
          error: 'Za otkazivanje rezervacije obavezan je razlog otkazivanja (najmanje 3 karaktera).',
        };
      }
    } else {
      nextReason = '';
    }

    const changedStatus = nextStatus !== prevStatus;
    const changedNotes = nextInternalNotes !== prevInternalNotes;
    const changedReason = nextReason !== prevReason;

    if (!changedStatus && !changedNotes && !changedReason) {
      return {
        ok: true,
        statusCode: 200,
        bookingId,
        status: nextStatus,
        internalNotes: nextInternalNotes,
        cancellationReason: nextReason,
        lastUpdatedBy: existingBooking.lastUpdatedBy || actorEmail,
      };
    }

    const action: BookingHistoryAction =
      nextStatus === 'otkazano' && changedStatus
        ? 'cancel'
        : changedStatus
        ? 'status_change'
        : 'internal_note';

    const summaryParts: string[] = [];
    if (changedStatus) {
      summaryParts.push(
        `Status: ${STATUS_LABELS_SR[prevStatus]} → ${STATUS_LABELS_SR[nextStatus]}`
      );
    }
    if (nextStatus === 'otkazano' && nextReason) {
      summaryParts.push(`Razlog: ${nextReason}`);
    }
    if (changedNotes) {
      summaryParts.push(
        nextInternalNotes ? 'Ažurirana interna napomena' : 'Uklonjena interna napomena'
      );
    }

    const changedAt = new Date().toISOString();
    const resolvedActorEmail = actorEmail || 'admin@bookandgo.local';
    const resolvedActorUid = actorUid || 'verified-admin';

    const historyEntry: BookingHistoryEntry = {
      historyId: `hst_${bookingId.replace(/[^A-Z0-9]/g, '')}_${Date.now().toString(36)}_${crypto
        .randomBytes(3)
        .toString('hex')}`,
      bookingId,
      action,
      fromStatus: prevStatus,
      toStatus: nextStatus,
      internalNotes: nextInternalNotes,
      cancellationReason: nextReason,
      summary: summaryParts.join(' | ').slice(0, 240),
      actorUid: resolvedActorUid,
      actorEmail: resolvedActorEmail,
      changedAt,
    };

    try {
      await this.firestoreStore.updateBookingAsAdmin(bookingId, adminIdToken, {
        status: nextStatus,
        internalNotes: nextInternalNotes,
        cancellationReason: nextReason,
        lastUpdatedBy: resolvedActorEmail,
      });

      await this.firestoreStore.appendBookingHistoryAsAdmin(historyEntry, adminIdToken);

      console.info(`[Book&Go] Admin updated ${bookingId}`, {
        action,
        fromStatus: prevStatus,
        toStatus: nextStatus,
      });

      return {
        ok: true,
        statusCode: 200,
        bookingId,
        status: nextStatus,
        internalNotes: nextInternalNotes,
        cancellationReason: nextReason,
        lastUpdatedBy: resolvedActorEmail,
        historyEntry,
      };
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.permissionDenied) {
        return {
          ok: false,
          statusCode: 403,
          bookingId,
          error: 'Pristup odbijen prilikom čuvanja izmene rezervacije.',
        };
      }
      console.error(
        `[Book&Go] Admin booking update failed for ${bookingId}:`,
        sanitizeErrorMessage(err)
      );
      return {
        ok: false,
        statusCode: 500,
        bookingId,
        error: 'Došlo je do greške pri čuvanju izmene rezervacije.',
      };
    }
  }

  /**
   * Admin-triggered manual resend of a specific durable queue job (`/notification_queue/{jobId}`).
   * - Creates a brand-new explicit admin resend job identity in `/notification_queue` so manual
   *   resends have their own idempotency key and full auditability.
   * - NEVER creates a new booking and NEVER alters `booking.status`.
   * - Logs attempt in `/booking_notifications` and immutable `/booking_history`.
   */
  async resendNotificationJobAsAdmin(
    jobId: string,
    adminIdToken: string,
    verifiedActor?: { uid: string; email: string }
  ): Promise<{
    ok: boolean;
    statusCode: number;
    jobId: string;
    newJobId?: string;
    bookingId?: string;
    job?: AdminQueueJobSummary;
    error?: string;
  }> {
    if (!jobId || !/^[A-Za-z0-9_-]{4,120}$/.test(jobId)) {
      return { ok: false, statusCode: 400, jobId, error: 'Neispravan identifikator zadatka.' };
    }
    if (!adminIdToken || adminIdToken.length < 20) {
      return { ok: false, statusCode: 401, jobId, error: 'Nedostaje administratorska prijava.' };
    }

    let actorUid = verifiedActor?.uid || '';
    let actorEmail = verifiedActor?.email || '';
    if (this.adminAuthVerifier) {
      const authCheck = await this.adminAuthVerifier.verifyAdminToken(adminIdToken);
      if (!authCheck.ok) {
        return {
          ok: false,
          statusCode: authCheck.statusCode,
          jobId,
          error: authCheck.error || 'Pristup odbijen.',
        };
      }
      actorUid = authCheck.uid || actorUid;
      actorEmail = authCheck.email || actorEmail;
    }

    if (!this.firestoreStore.canUseServerCollections()) {
      return {
        ok: false,
        statusCode: 503,
        jobId,
        error: 'Trajni Firestore red obaveštenja nije aktivan u ovom okruženju.',
      };
    }

    let sourceJob: DistributedNotificationQueueDoc | null;
    try {
      sourceJob = await this.firestoreStore.getNotificationQueueJobAsServer(jobId);
    } catch {
      return {
        ok: false,
        statusCode: 503,
        jobId,
        error: 'Nije moguće pročitati zadatak iz Firestore reda obaveštenja.',
      };
    }

    if (!sourceJob) {
      return {
        ok: false,
        statusCode: 404,
        jobId,
        error: 'Zadatak obaveštenja nije pronađen.',
      };
    }

    const currentStatus = sourceJob.status || 'pending';
    if (currentStatus === 'sent') {
      return {
        ok: false,
        statusCode: 409,
        jobId,
        bookingId: sourceJob.bookingId,
        error: 'Ovo obaveštenje je već uspešno poslato.',
      };
    }
    if (currentStatus === 'processing' && sourceJob.leaseUntilMs > Date.now()) {
      return {
        ok: false,
        statusCode: 409,
        jobId,
        bookingId: sourceJob.bookingId,
        error: 'Obaveštenje je trenutno u obradi na drugoj instanci.',
      };
    }

    let booking: BookingDocument | null;
    try {
      booking = await this.firestoreStore.getBookingAsAdmin(sourceJob.bookingId, adminIdToken);
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.permissionDenied) {
        return {
          ok: false,
          statusCode: 403,
          jobId,
          bookingId: sourceJob.bookingId,
          error: 'Pristup odbijen.',
        };
      }
      return {
        ok: false,
        statusCode: 503,
        jobId,
        bookingId: sourceJob.bookingId,
        error: 'Nije moguće učitati rezervaciju za ponovno slanje.',
      };
    }

    if (!booking) {
      return {
        ok: false,
        statusCode: 404,
        jobId,
        bookingId: sourceJob.bookingId,
        error: 'Povezana rezervacija nije pronađena.',
      };
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const rand = crypto.randomBytes(3).toString('hex');
    const shortType =
      sourceJob.messageType === 'client_booking_received_email'
        ? 'client'
        : sourceJob.messageType === 'admin_new_booking_email'
        ? 'admin'
        : 'owner';
    const newJobId = `nq_${sourceJob.bookingId}_adm_${shortType}_${nowMs.toString(36)}_${rand}`;

    const manualJob: DistributedNotificationQueueDoc = {
      jobId: newJobId,
      bookingId: sourceJob.bookingId,
      channel: sourceJob.channel || 'whatsapp',
      recipient: sourceJob.recipient || '',
      messageType: sourceJob.messageType || 'owner_booking_alert',
      status: 'pending',
      state: 'pending',
      attempts: 0,
      attemptCount: 0,
      maxAttempts: 1, // Manual admin resend executes once explicitly; does not start a new auto-loop
      createdAt: nowIso,
      updatedAt: nowIso,
      nextAttemptAt: nowIso,
      nextRetryAtMs: nowMs,
      lockedAt: '',
      lockedBy: '',
      leaseOwner: '',
      leaseUntilMs: 0,
      lastChannel: '',
      lastResult: 'pending',
      lastError: '',
      errorKind: '',
      uncertainDelivery: false,
      sentAt: '',
      idempotencyKey: `${sourceJob.bookingId}:${sourceJob.messageType || 'owner_booking_alert'}:admin_resend:${nowMs}:${rand}`,
      triggeredBy: 'admin',
      actorEmail: actorEmail || 'admin',
      encryptedPayload: encryptQueuePayload(booking, this.encryptionKey),
    };

    try {
      await this.firestoreStore.enqueueDistributedNotificationJob(manualJob);
      const exec = await this.processDistributedJob(newJobId, 'admin', { forceImmediate: true });
      const res = exec.result;

      if (res && res.status === 'notification_sent') {
        // Mark the original failed/retry/dead_letter job as sent so background workers never re-run it
        await this.firestoreStore.completeDistributedNotificationJob(jobId, {
          status: 'sent',
          state: 'sent',
          attempts: Math.max(1, (sourceJob.attempts ?? sourceJob.attemptCount ?? 0) + 1),
          attemptCount: Math.max(1, (sourceJob.attempts ?? sourceJob.attemptCount ?? 0) + 1),
          nextAttemptAt: '',
          nextRetryAtMs: 0,
          lastChannel: res.channel,
          lastResult: 'sent',
          lastError: '',
          errorKind: '',
          uncertainDelivery: false,
          sentAt: res.attemptedAt,
          wipePayload: true,
        });

        if (sourceJob.messageType === 'owner_booking_alert') {
          await this.firestoreStore.updateBookingNotificationAsAdmin(
            sourceJob.bookingId,
            adminIdToken,
            {
              notificationStatus: 'notification_sent',
              notificationChannel: res.channel,
              notificationLastAttemptAt: res.attemptedAt,
              notificationError: '',
              notificationAttempts: Math.min(100, (booking.notificationAttempts || 0) + 1),
            }
          );
        }
      }

      if (actorUid && actorEmail) {
        try {
          await this.firestoreStore.appendBookingHistoryAsAdmin(
            {
              historyId: `hst_${sourceJob.bookingId.replace(/[^A-Z0-9]/g, '')}_${Date.now().toString(36)}_${crypto
                .randomBytes(3)
                .toString('hex')}`,
              bookingId: sourceJob.bookingId,
              action: 'notification_resend',
              fromStatus: booking.status,
              toStatus: booking.status,
              internalNotes: booking.internalNotes || '',
              cancellationReason: booking.cancellationReason || '',
              summary:
                res?.status === 'notification_sent'
                  ? `Ručno ponovno slanje zadatka ${jobId} uspešno (${res.channel || sourceJob.channel})`
                  : `Ručno ponovno slanje zadatka ${jobId} neuspešno (${res?.error || 'greška kanala'})`,
              actorUid,
              actorEmail,
              changedAt: res?.attemptedAt || new Date().toISOString(),
            },
            adminIdToken
          );
        } catch (histErr) {
          console.warn(
            `[Book&Go] Could not record resend history for ${jobId}:`,
            sanitizeErrorMessage(histErr)
          );
        }
      }

      const refreshed = await this.firestoreStore.getNotificationQueueJobAsServer(newJobId);
      return {
        ok: res?.status === 'notification_sent',
        statusCode: 200,
        jobId,
        newJobId,
        bookingId: sourceJob.bookingId,
        job: refreshed ? FirestoreBookingStore.toAdminQueueJobSummary(refreshed) : undefined,
        error: res?.status === 'notification_sent' ? undefined : res?.error,
      };
    } catch (err) {
      console.error(`[Book&Go] Admin resend job ${jobId} failed:`, sanitizeErrorMessage(err));
      return {
        ok: false,
        statusCode: 500,
        jobId,
        bookingId: sourceJob.bookingId,
        error: 'Došlo je do greške pri ponovnom slanju obaveštenja.',
      };
    }
  }

  /**
   * Admin-triggered manual resend for an EXISTING booking's owner alert.
   * - NEVER creates a new booking and NEVER modifies `booking.status`.
   */
  async resendBookingNotificationAsAdmin(
    bookingId: string,
    adminIdToken: string,
    verifiedActor?: { uid: string; email: string }
  ): Promise<{
    ok: boolean;
    statusCode: number;
    bookingId: string;
    notificationStatus?: 'notification_sent' | 'notification_failed';
    notificationChannel?: string;
    notificationLastAttemptAt?: string;
    notificationError?: string;
    notificationAttempts?: number;
    error?: string;
  }> {
    if (!/^BG-[A-Z0-9]{6}$/.test(bookingId)) {
      return { ok: false, statusCode: 400, bookingId, error: 'Neispravna šifra rezervacije.' };
    }
    if (!adminIdToken || adminIdToken.length < 20) {
      return { ok: false, statusCode: 401, bookingId, error: 'Nedostaje administratorska prijava.' };
    }

    let actorUid = verifiedActor?.uid || '';
    let actorEmail = verifiedActor?.email || '';

    if (this.adminAuthVerifier) {
      const authCheck = await this.adminAuthVerifier.verifyAdminToken(adminIdToken);
      if (!authCheck.ok) {
        return {
          ok: false,
          statusCode: authCheck.statusCode,
          bookingId,
          error: authCheck.error || 'Pristup odbijen.',
        };
      }
      actorUid = authCheck.uid || actorUid;
      actorEmail = authCheck.email || actorEmail;
    }

    let booking: BookingDocument | null;
    try {
      booking = await this.firestoreStore.getBookingAsAdmin(bookingId, adminIdToken);
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.permissionDenied) {
        return {
          ok: false,
          statusCode: 403,
          bookingId,
          error: 'Pristup odbijen. Samo ovlašćeni administrator može ponovo poslati obaveštenje.',
        };
      }
      return {
        ok: false,
        statusCode: 503,
        bookingId,
        error: 'Nije moguće pročitati rezervaciju iz Firestore baze.',
      };
    }

    if (!booking) {
      return {
        ok: false,
        statusCode: 404,
        bookingId,
        error: 'Rezervacija nije pronađena u bazi.',
      };
    }

    if (this.inFlightDispatches.has(bookingId)) {
      return {
        ok: false,
        statusCode: 409,
        bookingId,
        error: 'Ponovno slanje za ovu rezervaciju je već u toku.',
      };
    }

    this.inFlightDispatches.add(bookingId);
    try {
      const dispatchResult = await this.notificationService.dispatch(bookingId, booking);
      const existingLocalAttempts = this.state.jobs[bookingId]?.notificationAttempts ?? 0;
      const nextAttempts = Math.min(
        100,
        Math.max(booking.notificationAttempts || 0, existingLocalAttempts) + 1
      );

      await this.firestoreStore.updateBookingNotificationAsAdmin(bookingId, adminIdToken, {
        notificationStatus: dispatchResult.status,
        notificationChannel: dispatchResult.channel,
        notificationLastAttemptAt: dispatchResult.attemptedAt,
        notificationError: dispatchResult.error,
        notificationAttempts: nextAttempts,
      });

      await this.recordAuditEvent(bookingId, nextAttempts, dispatchResult, 'admin');

      // Record durable queue trail for explicit admin manual resend
      if (this.firestoreStore.canUseServerCollections()) {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const rand = crypto.randomBytes(3).toString('hex');
        const ownerChannel = this.resolvePrimaryOwnerQueueChannel(booking);
        const manualJobStatus: QueueJobStatus =
          dispatchResult.status === 'notification_sent'
            ? 'sent'
            : dispatchResult.uncertainDelivery
            ? 'failed'
            : 'dead_letter';
        const manualLastResult: QueueLastResult =
          dispatchResult.status === 'notification_sent'
            ? 'sent'
            : dispatchResult.uncertainDelivery
            ? 'uncertain_timeout'
            : 'failed_permanent';

        await this.firestoreStore.enqueueDistributedNotificationJob({
          jobId: `nq_${bookingId}_adm_owner_${nowMs.toString(36)}_${rand}`,
          bookingId,
          channel: ownerChannel,
          recipient: maskRecipient(this.notificationService.resolveOwnerPhone() || 'owner'),
          messageType: 'owner_booking_alert',
          status: manualJobStatus,
          state: manualJobStatus === 'sent' ? 'sent' : 'exhausted',
          attempts: 1,
          attemptCount: 1,
          maxAttempts: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
          nextAttemptAt: '',
          nextRetryAtMs: 0,
          lockedAt: '',
          lockedBy: '',
          leaseOwner: '',
          leaseUntilMs: 0,
          lastChannel: dispatchResult.channel,
          lastResult: manualLastResult,
          lastError: dispatchResult.status === 'notification_sent' ? '' : dispatchResult.error,
          errorKind: dispatchResult.errorKind || '',
          uncertainDelivery: Boolean(dispatchResult.uncertainDelivery),
          sentAt: dispatchResult.status === 'notification_sent' ? dispatchResult.attemptedAt : '',
          idempotencyKey: `${bookingId}:owner_booking_alert:admin_resend:${nowMs}:${rand}`,
          triggeredBy: 'admin',
          actorEmail: actorEmail || 'admin',
          encryptedPayload: '',
        });

        if (dispatchResult.status === 'notification_sent') {
          for (const candidateId of [`nq_${bookingId}_owner`, bookingId]) {
            const existing = await this.firestoreStore.getNotificationQueueJobAsServer(candidateId);
            if (existing && existing.status !== 'sent') {
              await this.firestoreStore.completeDistributedNotificationJob(candidateId, {
                status: 'sent',
                state: 'sent',
                attempts: nextAttempts,
                attemptCount: nextAttempts,
                nextAttemptAt: '',
                nextRetryAtMs: 0,
                lastChannel: dispatchResult.channel,
                lastResult: 'sent',
                lastError: '',
                errorKind: '',
                uncertainDelivery: false,
                sentAt: dispatchResult.attemptedAt,
                wipePayload: true,
              });
            }
          }
        }
      }

      if (actorUid && actorEmail) {
        try {
          await this.firestoreStore.appendBookingHistoryAsAdmin(
            {
              historyId: `hst_${bookingId.replace(/[^A-Z0-9]/g, '')}_${Date.now().toString(36)}_${crypto
                .randomBytes(3)
                .toString('hex')}`,
              bookingId,
              action: 'notification_resend',
              fromStatus: booking.status,
              toStatus: booking.status,
              internalNotes: booking.internalNotes || '',
              cancellationReason: booking.cancellationReason || '',
              summary:
                dispatchResult.status === 'notification_sent'
                  ? `Ručno ponovno slanje uspešno (${dispatchResult.channel || 'kanal'})`
                  : `Ručno ponovno slanje neuspešno (${dispatchResult.error || 'greška kanala'})`,
              actorUid,
              actorEmail,
              changedAt: dispatchResult.attemptedAt,
            },
            adminIdToken
          );
        } catch (histErr) {
          console.warn(
            `[Book&Go] Could not record resend history for ${bookingId}:`,
            sanitizeErrorMessage(histErr)
          );
        }
      }

      if (!this.durableFirestoreOnly) {
        const existingJob = this.state.jobs[bookingId];
        if (existingJob) {
          existingJob.notificationStatus = dispatchResult.status;
          existingJob.notificationChannel = dispatchResult.channel;
          existingJob.notificationLastAttemptAt = dispatchResult.attemptedAt;
          existingJob.notificationError = dispatchResult.error;
          existingJob.notificationAttempts = nextAttempts;
          existingJob.updatedAt = dispatchResult.attemptedAt;
          if (dispatchResult.status === 'notification_sent') {
            existingJob.nextRetryAt = null;
            existingJob.payload = null;
          }
          this.persistStateToDisk();
        }
      }

      console.info(`[Book&Go] Admin resend for ${bookingId}`, {
        notificationStatus: dispatchResult.status,
        notificationChannel: dispatchResult.channel || 'none',
        attempts: nextAttempts,
      });

      return {
        ok: dispatchResult.status === 'notification_sent',
        statusCode: 200,
        bookingId,
        notificationStatus: dispatchResult.status,
        notificationChannel: dispatchResult.channel,
        notificationLastAttemptAt: dispatchResult.attemptedAt,
        notificationError: dispatchResult.error,
        notificationAttempts: nextAttempts,
      };
    } catch (err) {
      console.error(
        `[Book&Go] Admin resend failed for ${bookingId}:`,
        sanitizeErrorMessage(err)
      );
      return {
        ok: false,
        statusCode: 500,
        bookingId,
        error: 'Došlo je do greške pri ažuriranju statusa obaveštenja.',
      };
    } finally {
      this.inFlightDispatches.delete(bookingId);
    }
  }

  /**
   * Admin-triggered manual resend of the client request-received confirmation email for an EXISTING booking.
   */
  async resendClientEmailAsAdmin(
    bookingId: string,
    adminIdToken: string,
    verifiedActor?: { uid: string; email: string }
  ): Promise<{
    ok: boolean;
    statusCode: number;
    bookingId: string;
    customerEmail?: string;
    emailStatus?: 'notification_sent' | 'notification_failed';
    emailChannel?: string;
    emailLastAttemptAt?: string;
    emailError?: string;
    emailAttempts?: number;
    error?: string;
  }> {
    if (!/^BG-[A-Z0-9]{6}$/.test(bookingId)) {
      return { ok: false, statusCode: 400, bookingId, error: 'Neispravna šifra rezervacije.' };
    }
    if (!adminIdToken || adminIdToken.length < 20) {
      return { ok: false, statusCode: 401, bookingId, error: 'Nedostaje administratorska prijava.' };
    }

    let actorUid = verifiedActor?.uid || '';
    let actorEmail = verifiedActor?.email || '';

    if (this.adminAuthVerifier) {
      const authCheck = await this.adminAuthVerifier.verifyAdminToken(adminIdToken);
      if (!authCheck.ok) {
        return {
          ok: false,
          statusCode: authCheck.statusCode,
          bookingId,
          error: authCheck.error || 'Pristup odbijen.',
        };
      }
      actorUid = authCheck.uid || actorUid;
      actorEmail = authCheck.email || actorEmail;
    }

    let booking: BookingDocument | null;
    try {
      booking = await this.firestoreStore.getBookingAsAdmin(bookingId, adminIdToken);
    } catch (err) {
      if (err instanceof FirestoreStoreError && err.permissionDenied) {
        return {
          ok: false,
          statusCode: 403,
          bookingId,
          error: 'Pristup odbijen. Samo ovlašćeni administrator može ponovo poslati e-mail potvrdu.',
        };
      }
      return {
        ok: false,
        statusCode: 503,
        bookingId,
        error: 'Nije moguće pročitati rezervaciju iz Firestore baze.',
      };
    }

    if (!booking) {
      return {
        ok: false,
        statusCode: 404,
        bookingId,
        error: 'Rezervacija nije pronađena u bazi.',
      };
    }

    const customerEmail = (booking.customerEmail || '').trim();
    if (!customerEmail) {
      return {
        ok: false,
        statusCode: 400,
        bookingId,
        error: 'Ova rezervacija nema unetu e-mail adresu klijenta.',
      };
    }

    if (this.inFlightEmailDispatches.has(bookingId)) {
      return {
        ok: false,
        statusCode: 409,
        bookingId,
        error: 'Slanje e-mail potvrde za ovu rezervaciju je već u toku.',
      };
    }

    this.inFlightEmailDispatches.add(bookingId);
    try {
      const dispatchResult = await this.notificationService.sendClientRequestReceivedEmail(
        bookingId,
        booking
      );
      const existingAttempts = this.state.jobs[bookingId]?.clientEmailAttempts ?? 0;
      const nextAttempts = Math.min(100, Math.max(1, existingAttempts + 1));
      const resolvedChannel = dispatchResult.channel || 'client_email';

      await this.recordAuditEvent(
        bookingId,
        nextAttempts,
        {
          ...dispatchResult,
          channel: resolvedChannel,
          channelsTried:
            dispatchResult.channelsTried.length > 0
              ? dispatchResult.channelsTried
              : ['client_email'],
        },
        'admin'
      );

      if (this.firestoreStore.canUseServerCollections()) {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const rand = crypto.randomBytes(3).toString('hex');
        const manualJobStatus: QueueJobStatus =
          dispatchResult.status === 'notification_sent'
            ? 'sent'
            : dispatchResult.uncertainDelivery
            ? 'failed'
            : 'dead_letter';

        await this.firestoreStore.enqueueDistributedNotificationJob({
          jobId: `nq_${bookingId}_adm_client_${nowMs.toString(36)}_${rand}`,
          bookingId,
          channel: 'email',
          recipient: maskRecipient(customerEmail),
          messageType: 'client_booking_received_email',
          status: manualJobStatus,
          state: manualJobStatus === 'sent' ? 'sent' : 'exhausted',
          attempts: 1,
          attemptCount: 1,
          maxAttempts: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
          nextAttemptAt: '',
          nextRetryAtMs: 0,
          lockedAt: '',
          lockedBy: '',
          leaseOwner: '',
          leaseUntilMs: 0,
          lastChannel: resolvedChannel,
          lastResult:
            dispatchResult.status === 'notification_sent'
              ? 'sent'
              : dispatchResult.uncertainDelivery
              ? 'uncertain_timeout'
              : 'failed_permanent',
          lastError: dispatchResult.status === 'notification_sent' ? '' : dispatchResult.error,
          errorKind: dispatchResult.errorKind || '',
          uncertainDelivery: Boolean(dispatchResult.uncertainDelivery),
          sentAt: dispatchResult.status === 'notification_sent' ? dispatchResult.attemptedAt : '',
          idempotencyKey: `${bookingId}:client_booking_received_email:admin_resend:${nowMs}:${rand}`,
          triggeredBy: 'admin',
          actorEmail: actorEmail || 'admin',
          encryptedPayload: '',
        });

        if (dispatchResult.status === 'notification_sent') {
          const origId = `nq_${bookingId}_client_email`;
          const existing = await this.firestoreStore.getNotificationQueueJobAsServer(origId);
          if (existing && existing.status !== 'sent') {
            await this.firestoreStore.completeDistributedNotificationJob(origId, {
              status: 'sent',
              state: 'sent',
              attempts: nextAttempts,
              attemptCount: nextAttempts,
              nextAttemptAt: '',
              nextRetryAtMs: 0,
              lastChannel: resolvedChannel,
              lastResult: 'sent',
              lastError: '',
              errorKind: '',
              uncertainDelivery: false,
              sentAt: dispatchResult.attemptedAt,
              wipePayload: true,
            });
          }
        }
      }

      if (actorUid && actorEmail) {
        try {
          await this.firestoreStore.appendBookingHistoryAsAdmin(
            {
              historyId: `hst_${bookingId.replace(/[^A-Z0-9]/g, '')}_${Date.now().toString(36)}_${crypto
                .randomBytes(3)
                .toString('hex')}`,
              bookingId,
              action: 'notification_resend',
              fromStatus: booking.status,
              toStatus: booking.status,
              internalNotes: booking.internalNotes || '',
              cancellationReason: booking.cancellationReason || '',
              summary:
                dispatchResult.status === 'notification_sent'
                  ? `Ručno ponovno slanje e-mail potvrde klijentu uspešno (${resolvedChannel})`
                  : `Ručno ponovno slanje e-mail potvrde klijentu neuspešno (${dispatchResult.error || 'greška e-mail servisa'})`,
              actorUid,
              actorEmail,
              changedAt: dispatchResult.attemptedAt,
            },
            adminIdToken
          );
        } catch (histErr) {
          console.warn(
            `[Book&Go] Could not record email resend history for ${bookingId}:`,
            sanitizeErrorMessage(histErr)
          );
        }
      }

      if (!this.durableFirestoreOnly) {
        const existingJob = this.state.jobs[bookingId];
        if (existingJob) {
          existingJob.clientEmailStatus = dispatchResult.status;
          existingJob.clientEmailChannel = resolvedChannel;
          existingJob.clientEmailLastAttemptAt = dispatchResult.attemptedAt;
          existingJob.clientEmailError =
            dispatchResult.status === 'notification_sent' ? '' : dispatchResult.error;
          existingJob.clientEmailAttempts = nextAttempts;
          existingJob.updatedAt = dispatchResult.attemptedAt;
          if (!this.hasPendingWork(existingJob)) {
            existingJob.nextRetryAt = null;
            existingJob.payload = null;
          }
          this.persistStateToDisk();
        }
      }

      return {
        ok: dispatchResult.status === 'notification_sent',
        statusCode: 200,
        bookingId,
        customerEmail,
        emailStatus: dispatchResult.status,
        emailChannel: resolvedChannel,
        emailLastAttemptAt: dispatchResult.attemptedAt,
        emailError: dispatchResult.status === 'notification_sent' ? '' : dispatchResult.error,
        emailAttempts: nextAttempts,
      };
    } catch (err) {
      console.error(
        `[Book&Go] Admin client email resend failed for ${bookingId}:`,
        sanitizeErrorMessage(err)
      );
      return {
        ok: false,
        statusCode: 500,
        bookingId,
        error: 'Došlo je do greške pri ponovnom slanju e-mail potvrde klijentu.',
      };
    } finally {
      this.inFlightEmailDispatches.delete(bookingId);
    }
  }

  getJobSnapshot(bookingId: string): QueuedNotificationJob | null {
    return this.state.jobs[bookingId] ?? null;
  }
}
