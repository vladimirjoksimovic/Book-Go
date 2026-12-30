/**
 * BOOK&GO — ZADATAK 11P (TEST C)
 * Real Firebase Firestore Local Emulator Suite Security Rules Runner
 *
 * Strictly isolated:
 * - Connects ONLY to local FIRESTORE_EMULATOR_HOST using demo project `demo-bookandgo-rules`.
 * - NEVER connects to any real Firebase project (staging or production).
 * - NEVER modifies `firestore.rules`.
 * - Executes all 12 cases from `firestore.rules.test.ts` (DIRTY_DOZEN_TESTS) PLUS
 *   a complete allow/deny matrix across every collection defined in `firestore.rules`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DIRTY_DOZEN_TESTS, type SecurityTestCase } from '../firestore.rules.test.ts';

const ROOT = path.resolve(process.cwd());
const REPORTS_DIR = path.join(ROOT, 'data', 'reports');
const EMULATOR_PROJECT_ID = 'demo-bookandgo-rules';
const OWNER_EMAIL = 'vladimirjoksimovic986@gmail.com';
const ADMIN_UID = 'uid_listed_admin_11p';
const ADMIN_EMAIL = 'dispatcher@bookandgo.rs';

type Actor = 'anonymous' | 'non_admin' | 'unverified_owner_spoof' | 'verified_admin' | 'verified_owner';
type Operation = 'get' | 'list' | 'create' | 'update' | 'delete';

interface EmulatorRuleCase {
  id: string;
  category: string;
  name: string;
  actor: Actor;
  operation: Operation;
  path: string;
  payload?: Record<string, unknown>;
  expected: 'ALLOW' | 'PERMISSION_DENIED';
}

interface EmulatorRuleResult extends EmulatorRuleCase {
  actual: 'ALLOW' | 'PERMISSION_DENIED' | 'ERROR';
  httpStatus: number;
  status: 'PASS' | 'FAIL';
  detail: string;
}

function makeEmulatorJwt(claims: { sub: string; email: string; email_verified: boolean }): string {
  // Firebase Local Emulator explicitly accepts alg:"none" synthetic auth JWTs for local rules testing
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(
    JSON.stringify({
      iss: `https://securetoken.google.com/${EMULATOR_PROJECT_ID}`,
      aud: EMULATOR_PROJECT_ID,
      auth_time: now - 30,
      user_id: claims.sub,
      sub: claims.sub,
      iat: now - 30,
      exp: now + 3600,
      email: claims.email,
      email_verified: claims.email_verified,
      firebase: { sign_in_provider: 'google.com' },
    })
  ).toString('base64url');
  return `${header}.${body}.`;
}

function authHeaderForActor(actor: Actor): Record<string, string> {
  if (actor === 'anonymous') return {};
  if (actor === 'non_admin') {
    return {
      Authorization: `Bearer ${makeEmulatorJwt({
        sub: 'uid_regular_user_11p',
        email: 'regular.user@example.com',
        email_verified: true,
      })}`,
    };
  }
  if (actor === 'unverified_owner_spoof') {
    return {
      Authorization: `Bearer ${makeEmulatorJwt({
        sub: 'uid_spoof_11p',
        email: OWNER_EMAIL,
        email_verified: false,
      })}`,
    };
  }
  if (actor === 'verified_admin') {
    return {
      Authorization: `Bearer ${makeEmulatorJwt({
        sub: ADMIN_UID,
        email: ADMIN_EMAIL,
        email_verified: true,
      })}`,
    };
  }
  return {
    Authorization: `Bearer ${makeEmulatorJwt({
      sub: 'uid_owner_11p',
      email: OWNER_EMAIL,
      email_verified: true,
    })}`,
  };
}

const TIMESTAMP_FIELD_NAMES = new Set(['createdAt', 'updatedAt']);

function encodeFsValue(value: unknown, fieldName?: string): Record<string, unknown> {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (typeof value === 'string') {
    if (
      fieldName &&
      TIMESTAMP_FIELD_NAMES.has(fieldName) &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    ) {
      return { timestampValue: value };
    }
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map((item) => encodeFsValue(item)) } };
  }
  if (typeof value === 'object') {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      fields[k] = encodeFsValue(v, k);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function encodeFields(obj: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    fields[k] = encodeFsValue(v, k);
  }
  return fields;
}

function validBookingDoc(bookingId: string) {
  return {
    bookingId,
    status: 'novo',
    channel: 'whatsapp',
    lang: 'sr',
    direction: 'to_airport',
    pickupAddress: 'Kralja Milana 22, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla',
    zoneLabel: 'Zona 1',
    distanceKm: 20.5,
    totalRsd: 2500,
    approxEur: 21,
    date: '2027-02-20',
    time: '11:00',
    passengers: 2,
    bags: 2,
    extraStopsCount: 0,
    extraAddresses: [],
    childSeat: false,
    flight: 'JU 100',
    firstName: 'Marko',
    lastName: 'Petrović',
    phone: '+381641234567',
    notes: '',
    day: '2027-02-20',
    createdAt: '2027-01-15T10:00:00.000Z',
    updatedAt: '2027-01-15T10:00:00.000Z',
  };
}

async function seedEmulatorFixtures(baseDocUrl: string): Promise<void> {
  const ownerHeaders = {
    Authorization: 'Bearer owner',
    'Content-Type': 'application/json',
  };

  const putDoc = async (docPath: string, data: Record<string, unknown>) => {
    const res = await fetch(`${baseDocUrl}${docPath}`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ fields: encodeFields(data) }),
    });
    if (!res.ok) {
      throw new Error(`Emulator seed failed for ${docPath}: HTTP ${res.status} ${await res.text()}`);
    }
  };

  await putDoc(`/admins/${ADMIN_UID}`, {
    email: ADMIN_EMAIL,
    createdAt: '2027-01-01T00:00:00.000Z',
  });
  await putDoc('/bookings/BG-DEL001', validBookingDoc('BG-DEL001'));
  await putDoc('/booking_notifications/ntf_seed_1', {
    bookingId: 'BG-123ABC',
    status: 'notification_sent',
    channel: 'sandbox_mock',
    createdAt: '2027-01-15T10:01:00.000Z',
  });
  await putDoc('/analytics_events/evt_seed_0001', {
    type: 'pageview',
    detail: 'home',
    createdAt: '2027-01-15T10:01:00.000Z',
  });
  await putDoc('/booking_idempotency/idem_0123456789abcdef0123456789ab', {
    bookingId: 'BG-123ABC',
    createdAt: '2027-01-15T10:00:00.000Z',
  });
  await putDoc('/rate_limits/bucket_seed_1', { count: 1 });
  await putDoc('/notification_queue/nq_BG-123ABC_owner', { status: 'sent' });
}

async function seedPrimaryBooking(baseDocUrl: string): Promise<void> {
  const res = await fetch(`${baseDocUrl}/bookings/BG-123ABC`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: encodeFields(validBookingDoc('BG-123ABC')) }),
  });
  if (!res.ok) {
    throw new Error(`Emulator seed failed for /bookings/BG-123ABC: HTTP ${res.status} ${await res.text()}`);
  }
}

async function executeRuleCase(
  baseDocUrl: string,
  docNamePrefix: string,
  tc: EmulatorRuleCase
): Promise<EmulatorRuleResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...authHeaderForActor(tc.actor),
  };

  let res: Response;
  const cleanPath = tc.path.startsWith('/') ? tc.path : `/${tc.path}`;

  if (tc.operation === 'get' || tc.operation === 'list') {
    res = await fetch(`${baseDocUrl}${cleanPath}`, { method: 'GET', headers });
  } else if (tc.operation === 'delete') {
    res = await fetch(`${baseDocUrl}${cleanPath}`, { method: 'DELETE', headers });
  } else if (tc.operation === 'create') {
    // Use :commit with serverTransform REQUEST_TIME when payload uses __SERVER_TIMESTAMP__
    const payload = { ...(tc.payload || {}) };
    const serverTimeFields: string[] = [];
    for (const [k, v] of Object.entries(payload)) {
      if (v === '__SERVER_TIMESTAMP__') {
        serverTimeFields.push(k);
        delete payload[k];
      }
    }
    const writes: unknown[] = [
      {
        update: {
          name: `${docNamePrefix}${cleanPath}`,
          fields: encodeFields(payload),
        },
        currentDocument: { exists: false },
        ...(serverTimeFields.length > 0
          ? {
              updateTransforms: serverTimeFields.map((fieldPath) => ({
                fieldPath,
                setToServerValue: 'REQUEST_TIME',
              })),
            }
          : {}),
      },
    ];
    res = await fetch(`${baseDocUrl}:commit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ writes }),
    });
  } else {
    // update via :commit with updateMask + optional REQUEST_TIME transform
    const payload = { ...(tc.payload || {}) };
    const serverTimeFields: string[] = [];
    for (const [k, v] of Object.entries(payload)) {
      if (v === '__SERVER_TIMESTAMP__') {
        serverTimeFields.push(k);
        delete payload[k];
      }
    }
    const fieldPaths = Object.keys(payload);
    const writes: unknown[] = [
      {
        update: {
          name: `${docNamePrefix}${cleanPath}`,
          fields: encodeFields(payload),
        },
        updateMask: { fieldPaths },
        currentDocument: { exists: true },
        ...(serverTimeFields.length > 0
          ? {
              updateTransforms: serverTimeFields.map((fieldPath) => ({
                fieldPath,
                setToServerValue: 'REQUEST_TIME',
              })),
            }
          : {}),
      },
    ];
    res = await fetch(`${baseDocUrl}:commit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ writes }),
    });
  }

  const bodyText = await res.text();
  let actual: 'ALLOW' | 'PERMISSION_DENIED' | 'ERROR';
  if (res.status >= 200 && res.status < 300) {
    actual = 'ALLOW';
  } else if (res.status === 403 || bodyText.includes('PERMISSION_DENIED')) {
    actual = 'PERMISSION_DENIED';
  } else {
    actual = 'ERROR';
  }

  const status = actual === tc.expected ? 'PASS' : 'FAIL';
  return {
    ...tc,
    actual,
    httpStatus: res.status,
    status,
    detail:
      status === 'PASS'
        ? `expected=${tc.expected}, actual=${actual} (HTTP ${res.status})`
        : `MISMATCH expected=${tc.expected}, actual=${actual} (HTTP ${res.status}): ${bodyText.slice(0, 220)}`,
  };
}

async function main(): Promise<void> {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST?.trim();
  if (!emulatorHost) {
    console.error('[BLOCKED] FIRESTORE_EMULATOR_HOST is not set. Run via `firebase emulators:exec --only firestore --project demo-bookandgo-rules "npx tsx scripts/run-firestore-emulator-11p.ts"`.');
    process.exit(2);
  }
  if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(emulatorHost)) {
    throw new Error(`Refusing non-local FIRESTORE_EMULATOR_HOST: ${emulatorHost}`);
  }

  const docNamePrefix = `projects/${EMULATOR_PROJECT_ID}/databases/(default)/documents`;
  const baseDocUrl = `http://${emulatorHost}/v1/${docNamePrefix}`;

  console.log('====================================================================');
  console.log(`BOOK&GO — ZADATAK 11P (TEST C): FIRESTORE LOCAL EMULATOR SUITE`);
  console.log(`Emulator: ${emulatorHost} | Demo Project: ${EMULATOR_PROJECT_ID} (100% LOCAL)`);
  console.log('====================================================================');

  await seedEmulatorFixtures(baseDocUrl);

  const dirtyDozenMapped: EmulatorRuleCase[] = DIRTY_DOZEN_TESTS.map((t: SecurityTestCase) => ({
    id: `DD-${String(t.id).padStart(2, '0')}`,
    category: 'firestore.rules.test.ts (Dirty Dozen)',
    name: t.name,
    actor: t.actor,
    operation: t.operation,
    path: t.path,
    payload: t.payload,
    expected: t.expected,
  }));

  const extendedMatrix: EmulatorRuleCase[] = [
    // Default deny unknown collections
    {
      id: 'EX-01',
      category: 'Default Deny',
      name: 'Anonymous read on unknown collection denied',
      actor: 'anonymous',
      operation: 'get',
      path: '/unknown_collection/doc1',
      expected: 'PERMISSION_DENIED',
    },
    {
      id: 'EX-02',
      category: 'Default Deny',
      name: 'Verified owner write on unknown collection denied',
      actor: 'verified_owner',
      operation: 'create',
      path: '/unknown_collection/doc1',
      payload: { test: true },
      expected: 'PERMISSION_DENIED',
    },
    // /admins/{adminId}
    {
      id: 'EX-03',
      category: 'Admins Collection',
      name: 'Listed admin can read own membership document',
      actor: 'verified_admin',
      operation: 'get',
      path: `/admins/${ADMIN_UID}`,
      expected: 'ALLOW',
    },
    {
      id: 'EX-04',
      category: 'Admins Collection',
      name: 'Listed admin cannot list all admins (Owner only)',
      actor: 'verified_admin',
      operation: 'list',
      path: '/admins',
      expected: 'PERMISSION_DENIED',
    },
    {
      id: 'EX-05',
      category: 'Admins Collection',
      name: 'Verified owner can create a new admin document',
      actor: 'verified_owner',
      operation: 'create',
      path: '/admins/uid_new_admin_11p',
      payload: { email: 'new.admin@bookandgo.rs', createdAt: '__SERVER_TIMESTAMP__' },
      expected: 'ALLOW',
    },
    {
      id: 'EX-06',
      category: 'Admins Collection',
      name: 'Admin document update is forbidden even for owner',
      actor: 'verified_owner',
      operation: 'update',
      path: `/admins/${ADMIN_UID}`,
      payload: { email: 'tampered@bookandgo.rs' },
      expected: 'PERMISSION_DENIED',
    },
    // /bookings/{bookingId}
    {
      id: 'EX-07',
      category: 'Bookings Collection',
      name: 'Verified owner client-side booking create is FORBIDDEN (server IAM only)',
      actor: 'verified_owner',
      operation: 'create',
      path: '/bookings/BG-NEW11P',
      payload: validBookingDoc('BG-NEW11P'),
      expected: 'PERMISSION_DENIED',
    },
    {
      id: 'EX-08',
      category: 'Bookings Collection',
      name: 'Verified listed admin can read and list bookings',
      actor: 'verified_admin',
      operation: 'list',
      path: '/bookings',
      expected: 'ALLOW',
    },
    {
      id: 'EX-09',
      category: 'Bookings Collection',
      name: 'Verified admin can update allowed operational status fields',
      actor: 'verified_admin',
      operation: 'update',
      path: '/bookings/BG-123ABC',
      payload: {
        status: 'potvrdjeno',
        internalNotes: 'Vozač dodeljen',
        lastUpdatedBy: ADMIN_EMAIL,
        updatedAt: '__SERVER_TIMESTAMP__',
      },
      expected: 'ALLOW',
    },
    {
      id: 'EX-10',
      category: 'Bookings Collection',
      name: 'Admin cancellation without cancellationReason (>=3 chars) denied',
      actor: 'verified_admin',
      operation: 'update',
      path: '/bookings/BG-123ABC',
      payload: {
        status: 'otkazano',
        cancellationReason: '',
        updatedAt: '__SERVER_TIMESTAMP__',
      },
      expected: 'PERMISSION_DENIED',
    },
    {
      id: 'EX-11',
      category: 'Bookings Collection',
      name: 'Regular admin cannot delete bookings (Owner only)',
      actor: 'verified_admin',
      operation: 'delete',
      path: '/bookings/BG-DEL001',
      expected: 'PERMISSION_DENIED',
    },
    {
      id: 'EX-12',
      category: 'Bookings Collection',
      name: 'Verified owner can delete booking',
      actor: 'verified_owner',
      operation: 'delete',
      path: '/bookings/BG-DEL001',
      expected: 'ALLOW',
    },
    // /booking_history/{historyId}
    {
      id: 'EX-13',
      category: 'Booking History',
      name: 'Verified admin can append valid immutable history entry for existing booking',
      actor: 'verified_admin',
      operation: 'create',
      path: '/booking_history/hist_11p_001',
      payload: {
        bookingId: 'BG-123ABC',
        action: 'status_change',
        fromStatus: 'novo',
        toStatus: 'potvrdjeno',
        internalNotes: 'Potvrđeno',
        cancellationReason: '',
        summary: 'Status promenjen u potvrđeno',
        actorUid: ADMIN_UID,
        actorEmail: ADMIN_EMAIL,
        changedAt: '2027-01-16T10:00:00.000Z',
        createdAt: '__SERVER_TIMESTAMP__',
      },
      expected: 'ALLOW',
    },
    {
      id: 'EX-14',
      category: 'Booking History',
      name: 'Booking history deletion is strictly forbidden even for owner',
      actor: 'verified_owner',
      operation: 'delete',
      path: '/booking_history/hist_11p_001',
      expected: 'PERMISSION_DENIED',
    },
    // /booking_notifications, /analytics_events, /booking_idempotency
    {
      id: 'EX-15',
      category: 'Booking Notifications',
      name: 'Verified admin can list booking_notifications',
      actor: 'verified_admin',
      operation: 'list',
      path: '/booking_notifications',
      expected: 'ALLOW',
    },
    {
      id: 'EX-16',
      category: 'Analytics Events',
      name: 'Verified admin can read analytics_events',
      actor: 'verified_admin',
      operation: 'get',
      path: '/analytics_events/evt_seed_0001',
      expected: 'ALLOW',
    },
    {
      id: 'EX-17',
      category: 'Booking Idempotency',
      name: 'Regular admin denied reading booking_idempotency (Owner only)',
      actor: 'verified_admin',
      operation: 'get',
      path: '/booking_idempotency/idem_0123456789abcdef0123456789ab',
      expected: 'PERMISSION_DENIED',
    },
    {
      id: 'EX-18',
      category: 'Booking Idempotency',
      name: 'Verified owner can read booking_idempotency',
      actor: 'verified_owner',
      operation: 'get',
      path: '/booking_idempotency/idem_0123456789abcdef0123456789ab',
      expected: 'ALLOW',
    },
    // Server-only coordination collections (rate_limits & notification_queue)
    {
      id: 'EX-19',
      category: 'Server-Only Collections',
      name: 'Verified owner denied reading rate_limits (zero client access)',
      actor: 'verified_owner',
      operation: 'get',
      path: '/rate_limits/bucket_seed_1',
      expected: 'PERMISSION_DENIED',
    },
    {
      id: 'EX-20',
      category: 'Server-Only Collections',
      name: 'Verified owner denied reading notification_queue (zero client access)',
      actor: 'verified_owner',
      operation: 'get',
      path: '/notification_queue/nq_BG-123ABC_owner',
      expected: 'PERMISSION_DENIED',
    },
    {
      id: 'EX-21',
      category: 'Server-Only Collections',
      name: 'Anonymous write to notification_queue denied',
      actor: 'anonymous',
      operation: 'create',
      path: '/notification_queue/nq_forged_1',
      payload: { status: 'pending' },
      expected: 'PERMISSION_DENIED',
    },
  ];

  const allCases = [...dirtyDozenMapped, ...extendedMatrix];
  const results: EmulatorRuleResult[] = [];
  let primaryBookingSeeded = false;

  for (const tc of allCases) {
    if (!primaryBookingSeeded && tc.id === 'DD-10') {
      await seedPrimaryBooking(baseDocUrl);
      primaryBookingSeeded = true;
    }
    const r = await executeRuleCase(baseDocUrl, docNamePrefix, tc);
    results.push(r);
    console.log(`  [${r.status}] ${r.id} | ${r.name} -> ${r.detail}`);
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const summaryStatus = failed === 0 ? 'PASS' : 'FAIL';

  const payload = {
    generatedAtUtc: new Date().toISOString(),
    status: summaryStatus,
    emulatorHost,
    projectId: EMULATOR_PROJECT_ID,
    total: results.length,
    passed,
    failed,
    results,
  };
  fs.writeFileSync(
    path.join(REPORTS_DIR, '11p-firestore-emulator.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8'
  );

  const md = [
    '## Test C — Firebase Firestore Local Emulator Suite (JDK 25)',
    '',
    `- Status: **${summaryStatus}** (${passed}/${results.length} PASS, ${failed} FAIL)`,
    `- Local Emulator: \`${emulatorHost}\` | Demo Project: \`${EMULATOR_PROJECT_ID}\` (zero connection to real Firebase)`,
    '',
    '| ID | Category | Test Case | Actor | Expected | Actual | Result |',
    '|---|---|---|---|---|---|---|',
    ...results.map(
      (r) =>
        `| ${r.id} | ${r.category} | ${r.name} | \`${r.actor}\` | \`${r.expected}\` | \`${r.actual}\` (HTTP ${r.httpStatus}) | **${r.status}** |`
    ),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(REPORTS_DIR, '11p-firestore-emulator.md'), `${md}\n`, 'utf8');

  console.log(`\n=== TEST C FIRESTORE EMULATOR SUMMARY: ${summaryStatus} (${passed}/${results.length} PASS, ${failed} FAIL) ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL] run-firestore-emulator-11p failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
