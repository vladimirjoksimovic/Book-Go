/**
 * Book&Go Firestore Rules Security Test Matrix (Hardened Verification)
 * Run against Firebase Local Emulator Suite when testing locally with @firebase/rules-unit-testing,
 * or verified via scripts/test-security-hardening.ts against the isolated mock rules engine and live read-only probes.
 */
export interface SecurityTestCase {
  id: number;
  name: string;
  actor: 'anonymous' | 'non_admin' | 'unverified_owner_spoof' | 'verified_admin';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED' | 'ALLOW';
}

export const DIRTY_DOZEN_TESTS: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Booking Read (PII Leak)',
    actor: 'anonymous',
    operation: 'get',
    path: '/bookings/BG-123ABC',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Non-Admin Signed-In Booking List (PII Blanket Scrape)',
    actor: 'non_admin',
    operation: 'list',
    path: '/bookings',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Email Spoofing Attack (unverified owner email)',
    actor: 'unverified_owner_spoof',
    operation: 'list',
    path: '/bookings',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Self-Assigned Admin Escalation',
    actor: 'non_admin',
    operation: 'create',
    path: '/admins/attacker_uid',
    payload: { email: 'attacker@example.com' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow Field Injection on Booking Create',
    actor: 'anonymous',
    operation: 'create',
    path: '/bookings/BG-123ABC',
    payload: { bookingId: 'BG-123ABC', status: 'novo', isApproved: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Status Shortcutting on Booking Create (forging potvrdjeno or notification_sent)',
    actor: 'anonymous',
    operation: 'create',
    path: '/bookings/BG-123ABC',
    payload: { bookingId: 'BG-123ABC', status: 'zavrseno', notificationStatus: 'notification_sent' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Tariff Boundary Tampering on Booking Create (25.01 km billed as 2500 RSD)',
    actor: 'anonymous',
    operation: 'create',
    path: '/bookings/BG-123ABC',
    payload: { bookingId: 'BG-123ABC', distanceKm: 25.01, extraStopsCount: 0, totalRsd: 2500 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'ID Poisoning on Booking Create',
    actor: 'anonymous',
    operation: 'create',
    path: '/bookings/INVALID_ID_WITH_BAD_FORMAT',
    payload: { bookingId: 'INVALID_ID_WITH_BAD_FORMAT', status: 'novo' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Array Overflow on Booking Create (4 extraAddresses > 3)',
    actor: 'anonymous',
    operation: 'create',
    path: '/bookings/BG-123ABC',
    payload: { extraAddresses: ['a', 'b', 'c', 'd'] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Immutable Field Tampering on Booking Update',
    actor: 'verified_admin',
    operation: 'update',
    path: '/bookings/BG-123ABC',
    payload: { totalRsd: 100 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Orphaned Notification Audit Event Injection (non-existent bookingId)',
    actor: 'anonymous',
    operation: 'create',
    path: '/booking_notifications/ntf_orphan_1',
    payload: { bookingId: 'BG-999999', status: 'notification_sent', channel: 'whatsapp_green_api' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Arbitrary Analytics Event Injection (invalid detail / forged valueRsd)',
    actor: 'anonymous',
    operation: 'create',
    path: '/analytics_events/evt_bad_1',
    payload: { type: 'pageview', detail: '<script>alert(1)</script>', valueRsd: 99999 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 13,
    name: 'Direct Client Access to Server-Only Rate Limits & Notification Queue',
    actor: 'verified_admin',
    operation: 'get',
    path: '/notification_queue/BG-123ABC',
    expected: 'PERMISSION_DENIED',
  },
];
