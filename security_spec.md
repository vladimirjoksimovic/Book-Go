# Book&Go Firestore Security Specification

## 1. Data Invariants
1. **Default Deny**: Every unmatched path in `/databases/{database}/documents` is denied for both reads and writes.
2. **Strict PII Isolation**: Passenger personal data (`firstName`, `lastName`, `phone`, `pickupAddress`, `dropoffAddress`, `extraAddresses`, `flight`) in `/bookings/{bookingId}` can NEVER be read, listed, updated, or deleted by unauthenticated users or non-admin authenticated users. Only verified admins (`isAdmin()`) may access bookings.
3. **Verified Admin Identity**: The bootstrapped owner (`vladimirjoksimovic986@gmail.com`) MUST have `request.auth.token.email_verified == true`. Additional admins are verified strictly via `exists(/databases/$(database)/documents/admins/$(request.auth.uid))` and can only be managed by an existing admin.
4. **Booking Creation Integrity**: Public booking creation on `/bookings/{bookingId}` requires `bookingId` to match `^BG-[A-Z0-9]{6}$`, `status == 'novo'`, `notes == ''`, strict allowed keys (`hasAll` + `hasOnly`), bounded string/number/array values, and server timestamps (`createdAt == request.time && updatedAt == request.time`).
5. **Booking Immutability & Action-Based Updates**: Admins updating `/bookings/{bookingId}` can only modify `status`, `notes`, and `updatedAt`, preserving `bookingId`, passenger details, route, price, `day`, and `createdAt`, with `updatedAt == request.time`.
6. **Immutable Privacy-Safe Analytics**: `/analytics_events/{eventId}` accepts write-only creation with strictly validated non-PII fields and `createdAt == request.time`. Updates are permanently forbidden (`allow update: if false;`), and reads/lists/deletes are restricted strictly to `isAdmin()`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Booking Read (PII Leak)**: Anonymous user calls `get('/bookings/BG-123ABC')` -> `PERMISSION_DENIED`.
2. **Non-Admin Signed-In Booking List (PII Blanket Scrape)**: Signed-in non-admin user calls `list('/bookings')` -> `PERMISSION_DENIED`.
3. **Email Spoofing Attack**: User with `email == 'vladimirjoksimovic986@gmail.com'` and `email_verified == false` tries to list `/bookings` -> `PERMISSION_DENIED`.
4. **Self-Assigned Admin Escalation**: Non-admin user tries to create `/admins/{theirUid}` -> `PERMISSION_DENIED`.
5. **Shadow Field Injection on Booking Create**: Visitor creates `/bookings/BG-123ABC` with extra ghost field `isApproved: true` -> `PERMISSION_DENIED`.
6. **Status Shortcutting on Booking Create**: Visitor creates `/bookings/BG-123ABC` with `status: 'zavrseno'` instead of `'novo'` -> `PERMISSION_DENIED`.
7. **Forged Timestamp on Booking Create**: Visitor sends client timestamp instead of `request.time` for `createdAt` -> `PERMISSION_DENIED`.
8. **ID Poisoning on Booking Create**: Visitor creates `/bookings/../../../evil_id_1500_chars` -> `PERMISSION_DENIED`.
9. **Array Overflow on Booking Create**: Visitor passes 4 items in `extraAddresses` (max 3) -> `PERMISSION_DENIED`.
10. **Immutable Field Tampering on Booking Update**: Admin tries to mutate `totalRsd` or `createdAt` on `/bookings/BG-123ABC` -> `PERMISSION_DENIED`.
11. **Value Poisoning on Analytics Event**: Visitor creates `/analytics_events/evt1` with 500-char `detail` or invalid `type: 'drop_table'` -> `PERMISSION_DENIED`.
12. **Analytics Tampering**: Any user (even admin) tries to `update` an existing `/analytics_events/evt1` -> `PERMISSION_DENIED`.
