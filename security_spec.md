# Book&Go Firestore Security Specification

## 1. Data Invariants
1. **Default Deny**: Every unmatched path in `/databases/{database}/documents` is denied for both reads and writes.
2. **Strict PII Isolation**: Passenger personal data (`firstName`, `lastName`, `phone`, `pickupAddress`, `dropoffAddress`, `extraAddresses`, `flight`) in `/bookings/{bookingId}` can NEVER be read, listed, updated, or deleted by unauthenticated users or non-admin authenticated users. Only verified admins (`isAdmin()`) may access bookings.
3. **Verified Admin Identity**: The bootstrapped owner account MUST have `request.auth.token.email_verified == true`. Additional admins are verified strictly via `exists(/databases/$(database)/documents/admins/$(request.auth.uid))` and can only be managed by an existing admin.
4. **Booking Creation Integrity & Exact Pricing Rule Enforcement**: Creating `/bookings/{bookingId}` requires `bookingId` to match `^BG-[A-Z0-9]{6}$`, `status == 'novo'`, `notes == ''`, strict allowed keys (`hasAll` + `hasOnly`), bounded string/number/array values, server timestamps (`createdAt == request.time && updatedAt == request.time`), AND exact database-level tariff validation (`isValidBookingFare(data)`):
   - `<= 25.00 km`: `2500 + extraStopsCount * 300`
   - `25.01–30.00 km`: `2800 + extraStopsCount * 300`
   - `30.01–35.00 km`: `3300 + extraStopsCount * 300`
   - `> 35.00 km`: `3500 + math.ceil(distanceKm - 35.0) * 75 + extraStopsCount * 300`
5. **Booking Immutability & Action-Based Updates**: Admins updating `/bookings/{bookingId}` are restricted to two explicit actions:
   - Operational status/notes update: `['status', 'notes', 'updatedAt']`
   - Notification status/resend update: `['notificationStatus', 'notificationChannel', 'notificationLastAttemptAt', 'notificationError', 'notificationAttempts', 'updatedAt']`
   All core booking fields (`bookingId`, passenger PII, route, price, `day`, `createdAt`) remain strictly immutable, and `updatedAt == request.time`.
6. **Referential Integrity on Notification Audit Events**: `/booking_notifications/{eventId}` accepts append-only creation ONLY when the referenced `/bookings/{bookingId}` exists (`exists(...)`), with strictly bounded fields and `createdAt == request.time`. Updates are permanently forbidden (`allow update: if false;`), and reads/lists/deletes are strictly Admin-only.
7. **Cross-Instance Idempotency Locks**: `/booking_idempotency/{keyHash}` enforces strict `idem_[a-f0-9]{16,48}` IDs, zero PII, immutable records (`allow update: if false`), and Admin-only reads/deletes.
8. **Hardened Non-PII Analytics**: `/analytics_events/{eventId}` enforces `evt_[a-zA-Z0-9_-]{6,40}` IDs, safe regex-restricted `detail`, `valueRsd == 0` unless `type == 'calculate_price'` (`2500..200000`), and `createdAt == request.time`. Updates are forbidden; reads/lists/deletes are strictly Admin-only.
9. **Server-Only Coordination Collections**: `/rate_limits/{bucketId}` and `/notification_queue/{bookingId}` enforce `allow read, write: if false;` — completely unreachable by any browser or client token, accessible solely by a Cloud Run IAM service account with `roles/datastore.user`.

## 2. Adversarial Payloads Covered
1. **Unauthenticated Booking Read (PII Leak)**: Anonymous user calls `get('/bookings/BG-123ABC')` -> `PERMISSION_DENIED`.
2. **Non-Admin Signed-In Booking List (PII Blanket Scrape)**: Signed-in non-admin user calls `list('/bookings')` -> `PERMISSION_DENIED`.
3. **Email Spoofing Attack**: User with unverified owner email tries to list `/bookings` -> `PERMISSION_DENIED`.
4. **Self-Assigned Admin Escalation**: Non-admin user tries to create `/admins/{theirUid}` -> `PERMISSION_DENIED`.
5. **Shadow Field Injection on Booking Create**: Visitor creates `/bookings/BG-123ABC` with extra ghost field `isApproved: true` -> `PERMISSION_DENIED`.
6. **Status Shortcutting on Booking Create**: Visitor creates `/bookings/BG-123ABC` with `status: 'zavrseno'` or `notificationStatus: 'notification_sent'` -> `PERMISSION_DENIED`.
7. **Forged Price / Mileage Tampering on Booking Create**: Visitor submits `distanceKm: 25.01` with `totalRsd: 2500` (should be `2800`) -> `PERMISSION_DENIED`.
8. **Forged Timestamp / ID Poisoning on Booking Create**: Client timestamp or invalid bookingId -> `PERMISSION_DENIED`.
9. **Array Overflow on Booking Create**: Visitor passes 4 items in `extraAddresses` (max 3) -> `PERMISSION_DENIED`.
10. **Immutable Field Tampering on Booking Update**: Admin tries to mutate `totalRsd` or `createdAt` on `/bookings/BG-123ABC` -> `PERMISSION_DENIED`.
11. **Orphaned Notification Event Injection**: Caller creates `/booking_notifications/ntf_1` referencing a non-existent `/bookings/BG-999999` -> `PERMISSION_DENIED`.
12. **Fake Analytics Event Injection**: Caller sends arbitrary script/text in `detail` or non-zero `valueRsd` on `pageview` -> `PERMISSION_DENIED`.
13. **Server-Only Collection Probing**: Any client (even verified admin) reads or writes `/rate_limits/*` or `/notification_queue/*` -> `PERMISSION_DENIED`.
