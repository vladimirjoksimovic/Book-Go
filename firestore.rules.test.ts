/**
 * Book&Go Firestore Rules Security Test Matrix (Dirty Dozen Verification)
 * Run against Firebase Local Emulator Suite when testing locally with @firebase/rules-unit-testing.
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
    name: 'Status Shortcutting on Booking Create',
    actor: 'anonymous',
    operation: 'create',
    path: '/bookings/BG-123ABC',
    payload: { bookingId: 'BG-123ABC', status: 'zavrseno' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Forged Timestamp on Booking Create',
    actor: 'anonymous',
    operation: 'create',
    path: '/bookings/BG-123ABC',
    payload: { bookingId: 'BG-123ABC', createdAt: '2020-01-01T00:00:00Z' },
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
    name: 'Value Poisoning on Analytics Event',
    actor: 'anonymous',
    operation: 'create',
    path: '/analytics_events/evt_123456',
    payload: { type: 'drop_table', detail: 'x'.repeat(500) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Analytics Immutability Violation',
    actor: 'verified_admin',
    operation: 'update',
    path: '/analytics_events/evt_123456',
    payload: { valueRsd: 999999 },
    expected: 'PERMISSION_DENIED',
  },
];
