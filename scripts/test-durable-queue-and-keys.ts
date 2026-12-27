import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { AdminReportingService } from '../server/adminReportingService.ts';
import type { BookingPayload } from '../server/bookingTypes.ts';
import { FirestoreBookingStore } from '../server/firestoreBookingStore.ts';
import {
  BookingOrchestrator,
  DEFAULT_RETRY_BACKOFF_MS,
  MAX_AUTO_ATTEMPTS,
  decryptQueuePayload,
  encryptQueuePayload,
} from '../server/notificationQueue.ts';
import { NotificationService, type NotificationEnvConfig } from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import { computeSecretFingerprint, validateRuntimeConfig } from '../server/runtimeConfig.ts';
import { PersistentRateLimiter } from '../server/securityService.ts';

interface StoredFirestoreDoc {
  name: string;
  fields: Record<string, unknown>;
  createTime: string;
  updateTime: string;
}

class MockFirestoreServer {
  readonly docs = new Map<string, StoredFirestoreDoc>();
  private server: http.Server | null = null;
  baseUrl = '';
  private seq = 1;
  failCommitsWithStatus: number | null = null;
  failAllWithStatus: number | null = null;
  commitCalls = 0;

  private nextTimestamp(): string {
    const ms = Date.now() + this.seq * 10;
    this.seq += 1;
    return new Date(ms).toISOString();
  }

  async start(): Promise<string> {
    this.server = http.createServer(async (req, res) => {
      try {
        if (this.failAllWithStatus) {
          res.writeHead(this.failAllWithStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Simulated outage' } }));
          return;
        }

        const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = parsedUrl.pathname;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const rawBody = Buffer.concat(chunks).toString('utf-8');
        const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

        // 1. Atomic batch commit: POST /v1/projects/{p}/databases/{d}/documents:commit
        if (req.method === 'POST' && pathname.endsWith('/documents:commit')) {
          this.commitCalls += 1;
          if (this.failCommitsWithStatus) {
            res.writeHead(this.failCommitsWithStatus, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                error: { status: 'UNAVAILABLE', message: 'Simulated atomic commit failure' },
              })
            );
            return;
          }

          const writes = Array.isArray(body.writes)
            ? (body.writes as Array<Record<string, unknown>>)
            : [];

          // Pre-validate ALL preconditions before mutating state (atomic semantics)
          for (const write of writes) {
            const cond = write.currentDocument as
              | { exists?: boolean; updateTime?: string }
              | undefined;
            const updateObj = write.update as
              | { name: string; fields?: Record<string, unknown> }
              | undefined;
            const targetName =
              updateObj?.name || (typeof write.delete === 'string' ? write.delete : '');
            const existing = targetName ? this.docs.get(targetName) : undefined;

            if (cond?.exists === false && existing) {
              res.writeHead(409, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({ error: { status: 'ALREADY_EXISTS', message: 'Document exists' } })
              );
              return;
            }
            if (cond?.exists === true && !existing) {
              res.writeHead(404, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({ error: { status: 'NOT_FOUND', message: 'Document missing' } })
              );
              return;
            }
            if (cond?.updateTime && (!existing || existing.updateTime !== cond.updateTime)) {
              res.writeHead(412, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  error: { status: 'FAILED_PRECONDITION', message: 'updateTime mismatch' },
                })
              );
              return;
            }
          }

          const writeResults: Array<{ updateTime: string }> = [];
          for (const write of writes) {
            const now = this.nextTimestamp();
            if (typeof write.delete === 'string') {
              this.docs.delete(write.delete);
              writeResults.push({ updateTime: now });
              continue;
            }
            const updateObj = write.update as
              | { name: string; fields?: Record<string, unknown> }
              | undefined;
            if (updateObj?.name) {
              const existing = this.docs.get(updateObj.name);
              const mask = write.updateMask as { fieldPaths?: string[] } | undefined;
              let nextFields: Record<string, unknown>;
              if (mask?.fieldPaths && existing) {
                nextFields = { ...existing.fields };
                for (const fp of mask.fieldPaths) {
                  if (updateObj.fields && fp in updateObj.fields) {
                    nextFields[fp] = updateObj.fields[fp];
                  }
                }
              } else {
                nextFields = { ...(updateObj.fields || {}) };
              }
              const doc: StoredFirestoreDoc = {
                name: updateObj.name,
                fields: nextFields,
                createTime: existing?.createTime || now,
                updateTime: now,
              };
              this.docs.set(updateObj.name, doc);
              writeResults.push({ updateTime: now });
            }
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ writeResults }));
          return;
        }

        // Document resource paths: /v1/projects/{p}/databases/{d}/documents/{collection}[/{docId}]
        const docIdx = pathname.indexOf('/documents/');
        if (docIdx === -1) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'Bad path' } }));
          return;
        }

        const rel = pathname.slice(docIdx + '/documents/'.length);
        const parts = rel.split('/').filter(Boolean);
        const fullName = pathname.replace(/^\/v1\//, '');

        // List collection: GET .../documents/{collection}
        if (req.method === 'GET' && parts.length === 1) {
          const prefix = `${fullName}/`;
          const allDocs = Array.from(this.docs.values())
            .filter((d) => d.name.startsWith(prefix))
            .sort((a, b) => a.name.localeCompare(b.name));
          const pageSize = Math.max(1, Number(parsedUrl.searchParams.get('pageSize') || 200));
          const offset = Number(parsedUrl.searchParams.get('pageToken') || 0);
          const slice = allDocs.slice(offset, offset + pageSize);
          const nextOffset = offset + slice.length;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              documents: slice,
              ...(nextOffset < allDocs.length ? { nextPageToken: String(nextOffset) } : {}),
            })
          );
          return;
        }

        // Create document: POST .../documents/{collection}?documentId=...
        if (req.method === 'POST' && parts.length === 1) {
          const documentId =
            parsedUrl.searchParams.get('documentId') || crypto.randomBytes(8).toString('hex');
          const docName = `${fullName}/${documentId}`;
          if (this.docs.has(docName)) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({ error: { status: 'ALREADY_EXISTS', message: 'Already exists' } })
            );
            return;
          }
          const now = this.nextTimestamp();
          const stored: StoredFirestoreDoc = {
            name: docName,
            fields: (body.fields as Record<string, unknown>) || {},
            createTime: now,
            updateTime: now,
          };
          this.docs.set(docName, stored);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(stored));
          return;
        }

        // Get document: GET .../documents/{collection}/{docId}
        if (req.method === 'GET' && parts.length === 2) {
          const stored = this.docs.get(fullName);
          if (!stored) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'Not found' } }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(stored));
          return;
        }

        // Patch document: PATCH .../documents/{collection}/{docId}
        if (req.method === 'PATCH' && parts.length === 2) {
          const existing = this.docs.get(fullName);
          const expectedUpdateTime = parsedUrl.searchParams.get('currentDocument.updateTime');
          const expectedExists = parsedUrl.searchParams.get('currentDocument.exists');
          if (expectedExists === 'false' && existing) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { status: 'ALREADY_EXISTS' } }));
            return;
          }
          if (expectedExists === 'true' && !existing) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { status: 'NOT_FOUND' } }));
            return;
          }
          if (expectedUpdateTime && (!existing || existing.updateTime !== expectedUpdateTime)) {
            res.writeHead(412, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                error: { status: 'FAILED_PRECONDITION', message: 'CAS updateTime mismatch' },
              })
            );
            return;
          }

          const maskPaths = parsedUrl.searchParams.getAll('updateMask.fieldPaths');
          const incomingFields = (body.fields as Record<string, unknown>) || {};
          let mergedFields: Record<string, unknown>;
          if (maskPaths.length > 0 && existing) {
            mergedFields = { ...existing.fields };
            for (const fp of maskPaths) {
              if (fp in incomingFields) {
                mergedFields[fp] = incomingFields[fp];
              }
            }
          } else {
            mergedFields = { ...incomingFields };
          }
          const now = this.nextTimestamp();
          const updated: StoredFirestoreDoc = {
            name: fullName,
            fields: mergedFields,
            createTime: existing?.createTime || now,
            updateTime: now,
          };
          this.docs.set(fullName, updated);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(updated));
          return;
        }

        // Delete document: DELETE .../documents/{collection}/{docId}
        if (req.method === 'DELETE' && parts.length === 2) {
          this.docs.delete(fullName);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({}));
          return;
        }

        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Method not allowed' } }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: String(err) } }));
      }
    });

    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }

  getDocsByCollection(collection: string): StoredFirestoreDoc[] {
    const marker = `/documents/${collection}/`;
    return Array.from(this.docs.values()).filter((d) => d.name.includes(marker));
  }

  getDoc(collection: string, id: string): StoredFirestoreDoc | undefined {
    const suffix = `/documents/${collection}/${id}`;
    return Array.from(this.docs.values()).find((d) => d.name.endsWith(suffix));
  }
}

const STRONG_QUOTE_SECRET = 'q9K4mR7xV2nL8pW5zB3cF6hJ1dT0yG4uA9sE2vN7kM5wX8rQ3';
const STRONG_QUOTE_SECRET_NEW = 'X7mN2pQ9vR4kL1zB6cW8hJ3dT5yG0uA4sE7vF9kM2wX1rZ6';
const STRONG_QUEUE_KEY = 'e4H8nP2tW6bM9kR3xV7zC1fJ5dL0yS4uG8qA2vE6mN9wK3rT7';
const STRONG_QUEUE_KEY_NEW = 'Z3vB8nM1kL5pQ9wR2xT6yC4fH7dJ0sG3uE8qA5mN2wK7rV4';
const STRONG_RATE_SALT = 'r5T9yU2iO6pA3sD7fG1hJ4kL8zX0cV5bN2mQ9wE3rT6yU1iO8';

function makeSampleBooking(overrides: Partial<BookingPayload> = {}): BookingPayload {
  return {
    channel: 'whatsapp',
    lang: 'sr',
    direction: 'from_airport',
    pickupAddress: 'Aerodrom Nikola Tesla Beograd (Terminal 2)',
    dropoffAddress: 'Bulevar Mihajla Pupina 115, Novi Beograd',
    zoneLabel: 'Zona 1 (do 15 km)',
    distanceKm: 13.4,
    totalRsd: 2800,
    approxEur: 24,
    date: '2026-06-15',
    time: '14:30',
    passengers: 2,
    bags: 2,
    extraStopsCount: 0,
    extraAddresses: [],
    childSeat: false,
    flight: 'JU312',
    firstName: 'Marko',
    lastName: 'Petrović',
    phone: '+381641234567',
    customerEmail: 'marko.petrovic@example.com',
    notes: 'Terminal 2 izlaz',
    idempotencyKey: `idem_${crypto.randomBytes(6).toString('hex')}`,
    ...overrides,
  };
}

function makeStore(baseUrl: string): FirestoreBookingStore {
  return new FirestoreBookingStore({
    config: {
      projectId: 'bookgo-staging-test',
      apiKey: 'fake-api-key',
      firestoreDatabaseId: 'bookgo-staging-db',
    },
    baseUrl,
    serverBearerTokenProvider: async () => 'mock-iam-oauth2-token',
    requireServerIamAuth: true,
    timeoutMs: 3000,
  });
}

function makeNotifService(
  cfg: NotificationEnvConfig,
  fetchImpl: typeof fetch
): NotificationService {
  return new NotificationService({
    env: () => ({
      ownerWhatsAppTo: '+381658319222',
      sandboxMode: false,
      ...cfg,
    }),
    fetchImpl,
  });
}

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

async function run(): Promise<void> {
  console.log('\n=== ZADATAK 9: Durable Firestore Queue, Multi-Instance Locks & Stable Keys ===\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookgo-z9-'));
  const queueDiskPath = path.join(tmpDir, 'notification-queue.json');
  const rateDiskPath = path.join(tmpDir, 'rate-limits.json');
  const mockFs = new MockFirestoreServer();
  const baseUrl = await mockFs.start();

  try {
    // -----------------------------------------------------------------------
    // 1. Happy Path: Atomic Booking + Durable Queue Creation + Delivery
    // -----------------------------------------------------------------------
    await test('1. Happy path: atomic booking + queue commit, delivery, sentAt, payload wiped, zero disk files', async () => {
      const store = makeStore(baseUrl);
      const providerCalls: string[] = [];

      const notif = makeNotifService(
        {
          greenApiIdInstance: '1101999999',
          greenApiTokenInstance: 'green-token-test',
          resendApiKey: 're_test_key',
          emailFrom: 'Book&Go <noreply@bookandgo.rs>',
          adminNotificationEmail: 'owner@bookandgo.rs',
          ownerEmail: 'owner@bookandgo.rs',
        },
        (async (url: string | URL) => {
          providerCalls.push(String(url));
          return new Response(JSON.stringify({ id: 'ok_123', idMessage: 'ok_wa' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }) as typeof fetch
      );

      const orchestrator = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: notif,
        queueFilePath: queueDiskPath,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-inst-1',
        enableBackgroundWorker: false,
      });

      const payload = makeSampleBooking();
      const outcome = await orchestrator.submitBooking(payload);

      assert.equal(outcome.ok, true);
      assert.equal(outcome.saved, true);
      assert.equal(outcome.statusCode, 201);
      assert.equal(outcome.notificationStatus, 'notification_sent');
      assert.equal(outcome.clientEmailStatus, 'notification_sent');
      assert.equal(outcome.adminEmailStatus, 'notification_sent');
      assert.ok(outcome.bookingId);

      // Verify booking + 3 queue jobs exist in Firestore
      const bookingDoc = mockFs.getDoc('bookings', outcome.bookingId!);
      assert.ok(bookingDoc, 'Booking doc must exist in Firestore');

      const ownerJob = await store.getNotificationQueueJobAsServer(`nq_${outcome.bookingId}_owner`);
      const clientJob = await store.getNotificationQueueJobAsServer(
        `nq_${outcome.bookingId}_client_email`
      );
      const adminJob = await store.getNotificationQueueJobAsServer(
        `nq_${outcome.bookingId}_admin_email`
      );

      assert.ok(ownerJob && clientJob && adminJob);
      assert.equal(ownerJob.status, 'sent');
      assert.equal(ownerJob.attempts, 1);
      assert.equal(ownerJob.maxAttempts, MAX_AUTO_ATTEMPTS);
      assert.ok(ownerJob.sentAt, 'sentAt must be recorded');
      assert.equal(ownerJob.encryptedPayload, '', 'encryptedPayload must be wiped after sent');
      assert.equal(clientJob.status, 'sent');
      assert.equal(clientJob.encryptedPayload, '');
      assert.equal(adminJob.status, 'sent');
      assert.equal(adminJob.encryptedPayload, '');

      // Verify ZERO local disk queue file written
      assert.equal(fs.existsSync(queueDiskPath), false, 'notification-queue.json must NOT be created');
      assert.equal(providerCalls.length, 3);
    });

    // -----------------------------------------------------------------------
    // 2. Transient Failure -> retry status + backoff schedule + booking intact
    // -----------------------------------------------------------------------
    await test('2. Transient error (HTTP 503/429) schedules retry with backoff while booking stays valid', async () => {
      const store = makeStore(baseUrl);
      const notif = makeNotifService(
        {
          greenApiIdInstance: '1101999999',
          greenApiTokenInstance: 'green-token-test',
        },
        (async () => new Response('Service Unavailable', { status: 503 })) as typeof fetch
      );

      const orchestrator = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: notif,
        queueFilePath: queueDiskPath,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-inst-2',
        enableBackgroundWorker: false,
      });

      const outcome = await orchestrator.submitBooking(makeSampleBooking({ customerEmail: '' }));
      assert.equal(outcome.ok, true);
      assert.equal(outcome.saved, true);
      assert.equal(outcome.notificationStatus, 'notification_failed');

      const booking = await store.getBookingAsAdmin(outcome.bookingId!, 'mock-admin-token');
      assert.ok(booking);
      assert.equal(booking.status, 'novo', 'Notification failure must NEVER change booking.status');

      const ownerJob = await store.getNotificationQueueJobAsServer(`nq_${outcome.bookingId}_owner`);
      assert.ok(ownerJob);
      assert.equal(ownerJob.status, 'retry');
      assert.equal(ownerJob.attempts, 1);
      assert.equal(ownerJob.maxAttempts, 5);
      assert.equal(ownerJob.errorKind, 'transient');
      assert.equal(ownerJob.lastResult, 'retry_scheduled');
      assert.ok(ownerJob.nextAttemptAt, 'nextAttemptAt must be set for retry');
      assert.ok(ownerJob.nextRetryAtMs >= Date.now() + DEFAULT_RETRY_BACKOFF_MS[0] - 5000);
      assert.ok(ownerJob.encryptedPayload.length > 20, 'encryptedPayload must remain for retries');
    });

    // -----------------------------------------------------------------------
    // 3. Exhausted Retries (5 attempts) -> dead_letter, booking untouched
    // -----------------------------------------------------------------------
    await test('3. Transient errors reaching maxAttempts (5) move job to dead_letter & keep booking valid', async () => {
      const store = makeStore(baseUrl);
      let callCount = 0;
      const notif = makeNotifService(
        {
          greenApiIdInstance: '1101999999',
          greenApiTokenInstance: 'green-token-test',
        },
        (async () => {
          callCount += 1;
          return new Response('Rate limited', { status: 429 });
        }) as typeof fetch
      );

      const orchestrator = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: notif,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-inst-3',
        retryBackoffMs: [10, 10, 10, 10],
        enableBackgroundWorker: false,
      });

      const outcome = await orchestrator.submitBooking(makeSampleBooking({ customerEmail: '' }));
      const jobId = `nq_${outcome.bookingId}_owner`;

      // Attempt 1 already happened on submit -> run 4 more forced retries
      for (let i = 2; i <= 5; i += 1) {
        const exec = await orchestrator.processDistributedJob(jobId, 'retry', {
          forceImmediate: true,
        });
        assert.equal(exec.acquired, true);
        const doc = await store.getNotificationQueueJobAsServer(jobId);
        assert.ok(doc);
        assert.equal(doc.attempts, i);
        if (i < 5) {
          assert.equal(doc.status, 'retry');
        } else {
          assert.equal(doc.status, 'dead_letter');
          assert.equal(doc.lastResult, 'failed_exhausted');
          assert.equal(doc.encryptedPayload, '', 'encryptedPayload wiped on dead_letter');
        }
      }

      // Subsequent worker sweep MUST NOT pick up dead_letter job
      const extraAttempt = await orchestrator.processDistributedJob(jobId, 'retry', {
        forceImmediate: true,
      });
      assert.equal(extraAttempt.acquired, false);
      assert.equal(callCount, 5);

      const booking = await store.getBookingAsAdmin(outcome.bookingId!, 'mock-admin-token');
      assert.equal(booking?.status, 'novo');
      assert.equal(booking?.notificationStatus, 'notification_failed');
    });

    // -----------------------------------------------------------------------
    // 4. Permanent Failure (HTTP 401/400) -> immediate dead_letter
    // -----------------------------------------------------------------------
    await test('4. Permanent error (HTTP 401/400) moves job immediately to dead_letter without wasted retries', async () => {
      const store = makeStore(baseUrl);
      let callCount = 0;
      const notif = makeNotifService(
        {
          greenApiIdInstance: '1101999999',
          greenApiTokenInstance: 'invalid-token',
        },
        (async () => {
          callCount += 1;
          return new Response('Unauthorized', { status: 401 });
        }) as typeof fetch
      );

      const orchestrator = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: notif,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-inst-4',
        enableBackgroundWorker: false,
      });

      const outcome = await orchestrator.submitBooking(makeSampleBooking({ customerEmail: '' }));
      const job = await store.getNotificationQueueJobAsServer(`nq_${outcome.bookingId}_owner`);
      assert.ok(job);
      assert.equal(callCount, 1);
      assert.equal(job.status, 'dead_letter');
      assert.equal(job.errorKind, 'permanent');
      assert.equal(job.lastResult, 'failed_permanent');
      assert.equal(job.attempts, 1);
    });

    // -----------------------------------------------------------------------
    // 5. Uncertain Provider Timeout -> failed + uncertainDelivery, NO blind auto-retry
    // -----------------------------------------------------------------------
    await test('5. Uncertain provider timeout stops blind auto-retry to prevent duplicate messages', async () => {
      mockFs.docs.clear();
      const store = makeStore(baseUrl);
      let providerCalls = 0;
      const notif = makeNotifService(
        {
          greenApiIdInstance: '1101999999',
          greenApiTokenInstance: 'green-token-test',
          // Secondary fallback channel inside owner_booking_alert: MUST NOT fire after uncertain timeout!
          whatsappAccessToken: 'meta_backup_should_not_fire_on_uncertain_timeout',
          whatsappPhoneNumberId: '100999888777',
        },
        (async () => {
          providerCalls += 1;
          const timeoutErr = new Error('The operation was aborted due to timeout');
          timeoutErr.name = 'TimeoutError';
          throw timeoutErr;
        }) as typeof fetch
      );

      const orchestrator = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: notif,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-inst-5',
        enableBackgroundWorker: false,
      });

      const outcome = await orchestrator.submitBooking(makeSampleBooking({ customerEmail: '' }));
      const jobId = `nq_${outcome.bookingId}_owner`;
      const job = await store.getNotificationQueueJobAsServer(jobId);

      assert.ok(job);
      assert.equal(job.status, 'failed');
      assert.equal(job.errorKind, 'uncertain_timeout');
      assert.equal(job.uncertainDelivery, true);
      assert.equal(job.lastResult, 'uncertain_timeout');
      // Must NOT have fanned out to secondary channel inside dispatch() on uncertain timeout!
      assert.equal(providerCalls, 1, 'Must halt fallback fan-out after uncertain timeout');

      // Direct acquisition AND automatic retry sweep MUST NOT re-acquire a status=failed (uncertain) job
      const directRetry = await orchestrator.processDistributedJob(jobId, 'retry', {
        forceImmediate: true,
      });
      assert.equal(directRetry.acquired, false);
      const autoRetryCount = await orchestrator.processDueRetries(true);
      const stillJob = await store.getNotificationQueueJobAsServer(jobId);
      assert.equal(stillJob?.attempts, 1, 'Uncertain timeout job must NOT be blindly auto-retried');
      assert.equal(autoRetryCount, 0);
    });

    // -----------------------------------------------------------------------
    // 6. Multi-Instance Concurrency Race (Atomic Firestore updateTime CAS)
    // -----------------------------------------------------------------------
    await test('6. Multi-instance concurrency race: ONLY ONE instance acquires CAS lock & sends message', async () => {
      const store = makeStore(baseUrl);
      let totalSends = 0;

      const makeNotif = () =>
        makeNotifService(
          {
            greenApiIdInstance: '1101999999',
            greenApiTokenInstance: 'green-token-test',
          },
          (async () => {
            totalSends += 1;
            await new Promise((r) => setTimeout(r, 25));
            return new Response(JSON.stringify({ idMessage: 'sent_once' }), { status: 200 });
          }) as typeof fetch
        );

      const instA = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: makeNotif(),
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-race-A',
        enableBackgroundWorker: false,
      });
      const instB = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: makeNotif(),
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-race-B',
        enableBackgroundWorker: false,
      });

      const payload = makeSampleBooking({ customerEmail: '' });
      const nowIso = new Date().toISOString();
      const jobId = 'nq_BG-RACE99_owner';
      await store.enqueueDistributedNotificationJob({
        jobId,
        bookingId: 'BG-RACE99',
        channel: 'whatsapp',
        recipient: '+381****222',
        messageType: 'owner_booking_alert',
        status: 'pending',
        state: 'pending',
        attempts: 0,
        attemptCount: 0,
        maxAttempts: 5,
        createdAt: nowIso,
        updatedAt: nowIso,
        nextAttemptAt: nowIso,
        nextRetryAtMs: Date.now() - 1000,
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
        idempotencyKey: 'BG-RACE99:owner_booking_alert:whatsapp',
        triggeredBy: 'initial',
        actorEmail: '',
        encryptedPayload: encryptQueuePayload(
          payload,
          crypto.createHash('sha256').update(STRONG_QUEUE_KEY).digest()
        ),
      });

      const [resA, resB] = await Promise.all([
        instA.processDistributedJob(jobId, 'retry', { forceImmediate: true }),
        instB.processDistributedJob(jobId, 'retry', { forceImmediate: true }),
      ]);

      const winners = [resA, resB].filter((r) => r.acquired);
      assert.equal(winners.length, 1, 'Exactly ONE instance must win the CAS lease');
      assert.equal(totalSends, 1, 'Provider must be called ONCE');

      const finalDoc = await store.getNotificationQueueJobAsServer(jobId);
      assert.equal(finalDoc?.status, 'sent');
    });

    // -----------------------------------------------------------------------
    // 7. Expired Lease Takeover After Instance Crash
    // -----------------------------------------------------------------------
    await test('7. Expired processing lease takeover: healthy instance recovers crashed worker job', async () => {
      const store = makeStore(baseUrl);
      let delivered = 0;
      const notif = makeNotifService(
        {
          greenApiIdInstance: '1101999999',
          greenApiTokenInstance: 'green-token-test',
        },
        (async () => {
          delivered += 1;
          return new Response(JSON.stringify({ idMessage: 'recovered' }), { status: 200 });
        }) as typeof fetch
      );

      const healthyInst = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: notif,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-healthy-2',
        enableBackgroundWorker: false,
      });

      const jobId = 'nq_BG-CRSH01_owner';
      const expiredIso = new Date(Date.now() - 120_000).toISOString();
      await store.enqueueDistributedNotificationJob({
        jobId,
        bookingId: 'BG-CRSH01',
        channel: 'whatsapp',
        recipient: '+381****222',
        messageType: 'owner_booking_alert',
        status: 'processing',
        state: 'processing',
        attempts: 0,
        attemptCount: 0,
        maxAttempts: 5,
        createdAt: expiredIso,
        updatedAt: expiredIso,
        nextAttemptAt: expiredIso,
        nextRetryAtMs: Date.now() - 120_000,
        lockedAt: expiredIso,
        lockedBy: 'cloudrun-crashed-1',
        leaseOwner: 'cloudrun-crashed-1',
        leaseUntilMs: Date.now() - 60_000, // Lease already expired!
        lastChannel: '',
        lastResult: 'pending',
        lastError: '',
        errorKind: '',
        uncertainDelivery: false,
        sentAt: '',
        idempotencyKey: 'BG-CRSH01:owner_booking_alert:whatsapp',
        triggeredBy: 'initial',
        actorEmail: '',
        encryptedPayload: encryptQueuePayload(
          makeSampleBooking({ customerEmail: '' }),
          crypto.createHash('sha256').update(STRONG_QUEUE_KEY).digest()
        ),
      });

      const processed = await healthyInst.processDueRetries(false);
      assert.ok(processed >= 1, 'Healthy instance must recover expired-lease job');
      assert.equal(delivered, 1);

      const finalDoc = await store.getNotificationQueueJobAsServer(jobId);
      assert.equal(finalDoc?.status, 'sent');
      assert.equal(finalDoc?.lockedBy, '', 'Lock must be released on completion');
    });

    // -----------------------------------------------------------------------
    // 8. Simulated Instance Restart Persistence (Zero Local Disk State)
    // -----------------------------------------------------------------------
    await test('8. Simulated Cloud Run restart: brand-new instance recovers retry job from Firestore', async () => {
      const store = makeStore(baseUrl);
      let failProvider = true;

      const makeNotif = () =>
        makeNotifService(
          {
            greenApiIdInstance: '1101999999',
            greenApiTokenInstance: 'green-token-test',
          },
          (async () =>
            failProvider
              ? new Response('Temporary 503', { status: 503 })
              : new Response(JSON.stringify({ idMessage: 'after_restart' }), {
                  status: 200,
                })) as typeof fetch
        );

      const inst1 = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: makeNotif(),
        queueFilePath: queueDiskPath,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-before-restart',
        retryBackoffMs: [10, 10, 10, 10],
        enableBackgroundWorker: false,
      });

      const outcome = await inst1.submitBooking(makeSampleBooking({ customerEmail: '' }));
      assert.equal(outcome.saved, true);
      assert.equal(outcome.notificationStatus, 'notification_failed');
      inst1.stopWorker();

      // Simulate restart: provider recovers, brand-new instance starts with NO shared memory & NO disk file
      failProvider = false;
      assert.equal(fs.existsSync(queueDiskPath), false);

      await new Promise((r) => setTimeout(r, 25));
      const inst2 = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: makeNotif(),
        queueFilePath: queueDiskPath,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-after-restart',
        enableBackgroundWorker: false,
      });

      const recovered = await inst2.processDueRetries(false);
      assert.ok(recovered >= 1);

      const job = await store.getNotificationQueueJobAsServer(`nq_${outcome.bookingId}_owner`);
      assert.equal(job?.status, 'sent');
      assert.equal(job?.attempts, 2);
      assert.ok(job?.sentAt);
    });

    // -----------------------------------------------------------------------
    // 9. Atomic Commit Failure -> Zero Booking, Zero Queue Job, Zero Sent Messages
    // -----------------------------------------------------------------------
    await test('9. Atomic commit failure rolls back booking + queue and sends ZERO external notifications', async () => {
      const store = makeStore(baseUrl);
      let externalNotifCalls = 0;
      const notif = makeNotifService(
        {
          greenApiIdInstance: '1101999999',
          greenApiTokenInstance: 'green-token-test',
        },
        (async () => {
          externalNotifCalls += 1;
          return new Response(JSON.stringify({ idMessage: 'must_not_happen' }), { status: 200 });
        }) as typeof fetch
      );

      const orchestrator = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: notif,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-atomic-fail',
        enableBackgroundWorker: false,
      });

      const beforeBookings = mockFs.getDocsByCollection('bookings').length;
      const beforeQueueJobs = mockFs.getDocsByCollection('notification_queue').length;

      mockFs.failCommitsWithStatus = 503;
      const outcome = await orchestrator.submitBooking(makeSampleBooking());
      mockFs.failCommitsWithStatus = null;

      assert.equal(outcome.ok, false);
      assert.equal(outcome.saved, false);
      assert.equal(outcome.statusCode, 503);
      assert.equal(externalNotifCalls, 0, 'NEVER send notifications when booking commit fails');
      assert.equal(mockFs.getDocsByCollection('bookings').length, beforeBookings);
      assert.equal(mockFs.getDocsByCollection('notification_queue').length, beforeQueueJobs);
    });

    // -----------------------------------------------------------------------
    // 10. Duplicate Prevention (Idempotency Key + Owner Email Fallback Dedup)
    // -----------------------------------------------------------------------
    await test('10. Duplicate booking submission deduplicated & owner email fallback deduplicates admin email', async () => {
      const store = makeStore(baseUrl);
      let emailSends = 0;
      const notif = makeNotifService(
        {
          resendApiKey: 're_test_key',
          emailFrom: 'Book&Go <noreply@bookandgo.rs>',
          adminNotificationEmail: 'owner@bookandgo.rs',
          ownerEmail: 'owner@bookandgo.rs',
        },
        (async () => {
          emailSends += 1;
          return new Response(JSON.stringify({ id: 'email_1' }), { status: 200 });
        }) as typeof fetch
      );

      const orchestrator = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: notif,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-dedup',
        enableBackgroundWorker: false,
      });

      const payload = makeSampleBooking({ customerEmail: '' });
      const first = await orchestrator.submitBooking(payload);
      const second = await orchestrator.submitBooking(payload);

      assert.equal(first.saved, true);
      assert.equal(second.deduplicated, true);
      assert.equal(second.bookingId, first.bookingId);
      // Owner alert fell back to email_resend -> admin_new_booking_email MUST be deduplicated (only 1 email sent!)
      assert.equal(emailSends, 1, 'Owner email fallback must deduplicate separate admin email');
    });

    // -----------------------------------------------------------------------
    // 11. Admin Manual Resend + AdminReportingService Sanitization (Zero encryptedPayload)
    // -----------------------------------------------------------------------
    await test('11. Admin manual resend creates explicit audit trail, preserves booking.status & hides encryptedPayload', async () => {
      const store = makeStore(baseUrl);
      let shouldFail = true;
      const notif = makeNotifService(
        {
          greenApiIdInstance: '1101999999',
          greenApiTokenInstance: 'green-token-test',
        },
        (async () =>
          shouldFail
            ? new Response('Bad Request', { status: 400 })
            : new Response(JSON.stringify({ idMessage: 'manual_ok' }), {
                status: 200,
              })) as typeof fetch
      );

      const orchestrator = new BookingOrchestrator({
        firestoreStore: store,
        notificationService: notif,
        queueEncryptionSecret: STRONG_QUEUE_KEY,
        durableFirestoreOnly: true,
        instanceId: 'cloudrun-admin-resend',
        enableBackgroundWorker: false,
      });

      const created = await orchestrator.submitBooking(makeSampleBooking({ customerEmail: '' }));
      const origJobId = `nq_${created.bookingId}_owner`;
      const failedJob = await store.getNotificationQueueJobAsServer(origJobId);
      assert.equal(failedJob?.status, 'dead_letter');

      // Admin triggers manual resend after fixing provider config
      shouldFail = false;
      const resendRes = await orchestrator.resendNotificationJobAsAdmin(
        origJobId,
        'valid-mock-admin-id-token-1234567890',
        { uid: 'admin-uid-1', email: 'owner@bookandgo.rs' }
      );
      assert.equal(resendRes.ok, true);
      assert.equal(resendRes.statusCode, 200);
      assert.ok(resendRes.newJobId && resendRes.newJobId !== origJobId);
      assert.equal(resendRes.job?.status, 'sent');
      assert.equal(resendRes.job?.triggeredBy, 'admin');

      // Original dead_letter job is now marked sent so background worker never touches it
      const updatedOrig = await store.getNotificationQueueJobAsServer(origJobId);
      assert.equal(updatedOrig?.status, 'sent');

      // Booking status MUST remain 'novo'
      const bookingAfter = await store.getBookingAsAdmin(
        created.bookingId!,
        'valid-mock-admin-id-token-1234567890'
      );
      assert.equal(bookingAfter?.status, 'novo');
      assert.equal(bookingAfter?.notificationStatus, 'notification_sent');

      // Verify immutable /booking_history logged notification_resend
      const historyDocs = mockFs.getDocsByCollection('booking_history');
      assert.ok(
        historyDocs.some((d) => JSON.stringify(d.fields).includes('notification_resend')),
        'Admin resend must log immutable booking_history entry'
      );

      // Verify AdminReportingService returns 6-status queueSummary and NEVER leaks encryptedPayload
      const reporting = new AdminReportingService({ firestoreStore: store, cacheTtlMs: 0 });
      const notifView = await reporting.listNotificationsPaginated(
        'valid-mock-admin-id-token-1234567890',
        { page: 1, pageSize: 50 }
      );
      assert.ok(notifView.queueSummary);
      assert.ok(typeof notifView.queueSummary.deadLetter === 'number');
      assert.ok(typeof notifView.queueSummary.retry === 'number');
      const serialized = JSON.stringify(notifView);
      assert.equal(
        serialized.includes('encryptedPayload'),
        false,
        'encryptedPayload must NEVER be exposed in admin API'
      );
    });

    // -----------------------------------------------------------------------
    // 12. Stable Cryptographic Keys & Fail-Fast in Staging & Production
    // -----------------------------------------------------------------------
    await test('12. Fail-fast rejects missing, short, weak, reused, or cross-env keys in staging & production', () => {
      const baseStagingEnv: Record<string, string> = {
        APP_ENV: 'staging',
        SITE_URL: 'https://staging.bookandgo.rs',
        FIREBASE_PROJECT_ID: 'bookgo-staging-proj',
        FIREBASE_DATABASE_ID: 'bookgo-staging-db',
        ENABLE_GCP_METADATA_AUTH: 'true',
        OWNER_ADMIN_EMAIL: 'owner@bookandgo.rs',
        QUOTE_SIGNING_SECRET: STRONG_QUOTE_SECRET,
        QUEUE_ENCRYPTION_KEY: STRONG_QUEUE_KEY,
        RATE_LIMIT_HASH_SALT: STRONG_RATE_SALT,
      };

      const validCfg = validateRuntimeConfig(baseStagingEnv);
      assert.equal(validCfg.errors.length, 0, validCfg.errors.join('; '));

      // Missing RATE_LIMIT_HASH_SALT fails
      const missingSalt = validateRuntimeConfig({ ...baseStagingEnv, RATE_LIMIT_HASH_SALT: '' });
      assert.ok(missingSalt.errors.some((e: string) => e.includes('RATE_LIMIT_HASH_SALT')));

      // Reused QUOTE_SIGNING_SECRET === RATE_LIMIT_HASH_SALT is now a HARD error
      const reusedSalt = validateRuntimeConfig({
        ...baseStagingEnv,
        RATE_LIMIT_HASH_SALT: STRONG_QUOTE_SECRET,
      });
      assert.ok(reusedSalt.errors.some((e: string) => e.includes('RATE_LIMIT_HASH_SALT')));

      // Reused QUEUE_ENCRYPTION_KEY === RATE_LIMIT_HASH_SALT is a HARD error
      const reusedQueueSalt = validateRuntimeConfig({
        ...baseStagingEnv,
        QUEUE_ENCRYPTION_KEY: STRONG_RATE_SALT,
      });
      assert.ok(reusedQueueSalt.errors.some((e: string) => e.includes('QUEUE_ENCRYPTION_KEY')));

      // Cross-environment key reuse guard (staging key matching production fingerprint)
      const crossEnv = validateRuntimeConfig({
        ...baseStagingEnv,
        PRODUCTION_SECRET_FINGERPRINTS: computeSecretFingerprint(STRONG_QUEUE_KEY),
      });
      assert.ok(
        crossEnv.errors.some(
          (e: string) => e.includes('IZOLACIJA NARUŠENA') && e.includes('QUEUE_ENCRYPTION_KEY')
        ),
        'Cross-env secret fingerprint collision must fail startup'
      );

      // Direct module fail-fast guards (RoutePricingService, BookingOrchestrator, PersistentRateLimiter)
      assert.throws(
        () => new RoutePricingService({ strictSecrets: true, signingSecret: '' }),
        /QUOTE_SIGNING_SECRET/
      );
      assert.throws(
        () => new RoutePricingService({ strictSecrets: true, signingSecret: 'short-test-secret' }),
        /QUOTE_SIGNING_SECRET/
      );
      assert.throws(
        () =>
          new BookingOrchestrator({
            firestoreStore: makeStore(baseUrl),
            notificationService: new NotificationService({}),
            durableFirestoreOnly: true,
            queueEncryptionSecret: '',
            enableBackgroundWorker: false,
          }),
        /QUEUE_ENCRYPTION_KEY/
      );
      assert.throws(
        () =>
          new PersistentRateLimiter({
            strictSecrets: true,
            disableDiskFallback: true,
            hashSalt: '',
          }),
        /RATE_LIMIT_HASH_SALT/
      );
    });

    // -----------------------------------------------------------------------
    // 13. Restart & Key Rotation Stability (Quote Signing & Queue Encryption)
    // -----------------------------------------------------------------------
    await test('13. Signed quotes & encrypted queue payloads survive restarts and planned key rotation', async () => {
      const pricing1 = new RoutePricingService({
        strictSecrets: true,
        signingSecret: STRONG_QUOTE_SECRET,
        googleRoutesApiKey: () => '',
        requireServerRouteVerification: () => false,
      });
      const quote = await pricing1.createSignedQuote({
        direction: 'from_airport',
        origin: { lat: 44.8194, lng: 20.3069 },
        destination: { lat: 44.8125, lng: 20.4612 },
        resolvedAddress: 'Trg Republike 1, Beograd',
        extraStopsCount: 0,
        clientDistanceMeters: 18400,
      });
      assert.equal(quote.ok, true, quote.error);
      assert.ok(quote.quoteToken);

      const pricing2 = new RoutePricingService({
        strictSecrets: true,
        signingSecret: STRONG_QUOTE_SECRET,
        googleRoutesApiKey: () => '',
        requireServerRouteVerification: () => false,
      });
      assert.equal(pricing2.verifyQuoteToken(quote.quoteToken!).ok, true);

      const pricingRotated = new RoutePricingService({
        strictSecrets: true,
        signingSecret: STRONG_QUOTE_SECRET_NEW,
        previousSigningSecret: STRONG_QUOTE_SECRET,
        googleRoutesApiKey: () => '',
        requireServerRouteVerification: () => false,
      });
      assert.equal(pricingRotated.verifyQuoteToken(quote.quoteToken!).ok, true);

      // Encrypted queue payload decrypts on restarted instance AND after planned key rotation
      const oldKeyBuf = crypto.createHash('sha256').update(STRONG_QUEUE_KEY).digest();
      const newKeyBuf = crypto.createHash('sha256').update(STRONG_QUEUE_KEY_NEW).digest();
      const blob = encryptQueuePayload(makeSampleBooking({ firstName: 'Nikola' }), oldKeyBuf);

      const decryptedSame = decryptQueuePayload(blob, oldKeyBuf, null);
      assert.equal(decryptedSame?.firstName, 'Nikola');

      const decryptedRotated = decryptQueuePayload(blob, newKeyBuf, oldKeyBuf);
      assert.equal(decryptedRotated?.firstName, 'Nikola');

      const decryptedWrongKey = decryptQueuePayload(blob, newKeyBuf, null);
      assert.equal(decryptedWrongKey, null);
    });

    // -----------------------------------------------------------------------
    // 14. Zero Local Disk Fallback & Fail-Closed Rate Limiter on Firestore Outage
    // -----------------------------------------------------------------------
    await test('14. Rate limiter never creates data/rate-limits.json and fails closed (unavailable) if Firestore is down', async () => {
      const store = makeStore(baseUrl);
      const limiter = new PersistentRateLimiter({
        firestoreStore: store,
        diskFilePath: rateDiskPath,
        disableDiskFallback: true,
        strictSecrets: true,
        hashSalt: STRONG_RATE_SALT,
      });

      // Normal Firestore-backed consume works
      const ok1 = await limiter.consume('booking_ip', '203.0.113.42', 2, 60_000);
      assert.equal(ok1.allowed, true);
      assert.equal(ok1.unavailable, undefined);
      assert.equal(fs.existsSync(rateDiskPath), false, 'data/rate-limits.json must NEVER be created');

      // Simulate Firestore outage -> must FAIL CLOSED (allowed: false, unavailable: true) with zero disk fallback
      mockFs.failAllWithStatus = 503;
      const outage = await limiter.consume('booking_ip', '203.0.113.42', 2, 60_000);
      mockFs.failAllWithStatus = null;

      assert.equal(outage.allowed, false);
      assert.equal(outage.unavailable, true);
      assert.equal(
        fs.existsSync(rateDiskPath),
        false,
        'data/rate-limits.json must STILL not exist after outage'
      );
    });

    console.log(`\n✅ ALL ${passed}/14 ZADATAK 9 DURABLE QUEUE & STABLE KEYS TESTS PASSED!\n`);
  } finally {
    await mockFs.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\n❌ ZADATAK 9 TEST FAILED:', err);
  process.exit(1);
});
