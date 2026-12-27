export type BookingChannel = 'whatsapp' | 'viber';
export type BookingLang = 'sr' | 'en' | 'ru';
export type BookingDirection = 'to_airport' | 'from_airport';
export type BookingBusinessStatus =
  | 'novo'
  | 'potvrdjeno'
  | 'u_realizaciji'
  | 'zavrseno'
  | 'otkazano';

export type BookingHistoryAction =
  | 'status_change'
  | 'internal_note'
  | 'cancel'
  | 'notification_resend';

export type NotificationStatus =
  | 'received'
  | 'notification_pending'
  | 'notification_sent'
  | 'notification_failed';

export type NotificationChannelId =
  | ''
  | 'whatsapp_green_api'
  | 'whatsapp_cloud_api'
  | 'whatsapp_callmebot'
  | 'viber_bot_api'
  | 'webhook'
  | 'email_resend'
  | 'email_smtp'
  | 'client_email_resend'
  | 'client_email_smtp'
  | 'client_email'
  | 'admin_email_resend'
  | 'admin_email_smtp'
  | 'admin_email'
  | 'client_email_meta'
  | 'sandbox_mock';

export interface BookingPayload {
  channel: BookingChannel;
  lang: BookingLang;
  direction: BookingDirection;
  pickupAddress: string;
  dropoffAddress: string;
  zoneLabel: string;
  distanceKm: number;
  totalRsd: number;
  approxEur: number;
  pricingVersion?: number;
  baseRsd?: number;
  extraKmCount?: number;
  extraKmRsd?: number;
  extraStopsRsd?: number;
  date: string;
  time: string;
  passengers: number;
  bags: number;
  extraStopsCount: number;
  extraAddresses: string[];
  childSeat: boolean;
  flight: string;
  firstName: string;
  lastName: string;
  phone: string;
  customerEmail?: string;
  notes: string;
  idempotencyKey: string;
}

export interface BookingDocument extends BookingPayload {
  bookingId: string;
  status: BookingBusinessStatus;
  day: string;
  internalNotes?: string;
  cancellationReason?: string;
  lastUpdatedBy?: string;
  notificationStatus: NotificationStatus;
  notificationChannel: NotificationChannelId;
  notificationLastAttemptAt: string;
  notificationError: string;
  notificationAttempts: number;
}

export interface BookingHistoryEntry {
  historyId: string;
  bookingId: string;
  action: BookingHistoryAction;
  fromStatus: BookingBusinessStatus;
  toStatus: BookingBusinessStatus;
  internalNotes: string;
  cancellationReason: string;
  summary: string;
  actorUid: string;
  actorEmail: string;
  changedAt: string;
}

export interface AdminBookingUpdateOutcome {
  ok: boolean;
  statusCode: number;
  bookingId: string;
  status?: BookingBusinessStatus;
  internalNotes?: string;
  cancellationReason?: string;
  lastUpdatedBy?: string;
  historyEntry?: BookingHistoryEntry;
  error?: string;
}

export interface BookingNotificationEvent {
  eventId: string;
  bookingId: string;
  status: NotificationStatus;
  channel: NotificationChannelId;
  channelsTried: string[];
  attemptNumber: number;
  attemptedAt: string;
  error: string;
  triggeredBy: 'initial' | 'retry' | 'admin';
}

export type NotificationErrorKind = '' | 'transient' | 'permanent' | 'uncertain_timeout';

export interface ChannelAttemptResult {
  channel: Exclude<NotificationChannelId, ''>;
  ok: boolean;
  error?: string;
  errorKind?: NotificationErrorKind;
  uncertainDelivery?: boolean;
  httpStatus?: number;
}

export interface NotificationDispatchResult {
  status: 'notification_sent' | 'notification_failed';
  channel: NotificationChannelId;
  channelsTried: string[];
  attemptedAt: string;
  error: string;
  errorKind?: NotificationErrorKind;
  uncertainDelivery?: boolean;
  attempts: ChannelAttemptResult[];
}

export interface QueuedNotificationJob {
  bookingId: string;
  idempotencyKey: string;
  fingerprint: string;
  notificationStatus: NotificationStatus;
  notificationChannel: NotificationChannelId;
  notificationLastAttemptAt: string;
  notificationError: string;
  notificationAttempts: number;
  nextRetryAt: string | null;
  clientEmailStatus?: NotificationStatus | 'not_provided';
  clientEmailChannel?: NotificationChannelId;
  clientEmailLastAttemptAt?: string;
  clientEmailError?: string;
  clientEmailAttempts?: number;
  adminEmailStatus?: NotificationStatus | 'not_configured';
  adminEmailChannel?: NotificationChannelId;
  adminEmailLastAttemptAt?: string;
  adminEmailError?: string;
  adminEmailAttempts?: number;
  payload: BookingPayload | null;
  createdAt: string;
  updatedAt: string;
}

export type QueueJobStatus =
  | 'pending'
  | 'processing'
  | 'sent'
  | 'retry'
  | 'failed'
  | 'dead_letter';

/** Legacy compatibility alias preserved for older callers/documents. */
export type DistributedQueueState = QueueJobStatus | 'exhausted';

export type QueueJobChannel = 'whatsapp' | 'viber' | 'email';

export type QueueMessageType =
  | 'owner_booking_alert'
  | 'client_booking_received_email'
  | 'admin_new_booking_email';

export type QueueLastResult =
  | 'pending'
  | 'sent'
  | 'retry_scheduled'
  | 'failed_permanent'
  | 'failed_exhausted'
  | 'dead_letter'
  | 'uncertain_timeout'
  | 'decrypt_error';

export interface DistributedNotificationQueueDoc {
  /** Unique Firestore document ID in /notification_queue/{jobId}. Defaults to bookingId for legacy compatibility. */
  jobId?: string;
  bookingId: string;
  channel?: QueueJobChannel;
  recipient?: string;
  messageType?: QueueMessageType;
  /** Canonical ZADATAK 9 queue lifecycle status. */
  status?: QueueJobStatus;
  /** Legacy mirror of status kept for backwards compatibility with existing records/tests. */
  state: DistributedQueueState;
  attempts?: number;
  /** Legacy mirror of attempts. */
  attemptCount: number;
  maxAttempts?: number;
  createdAt?: string;
  updatedAt?: string;
  nextAttemptAt?: string;
  /** Numeric epoch ms counterpart to nextAttemptAt for deterministic due-job queries. */
  nextRetryAtMs: number;
  lockedAt?: string;
  lockedBy?: string;
  /** Legacy mirror of lockedBy. */
  leaseOwner: string;
  leaseUntilMs: number;
  lastChannel: NotificationChannelId;
  lastResult?: QueueLastResult;
  lastError: string;
  errorKind?: NotificationErrorKind;
  uncertainDelivery?: boolean;
  sentAt?: string;
  idempotencyKey?: string;
  triggeredBy?: 'initial' | 'retry' | 'admin';
  actorEmail?: string;
  encryptedPayload: string;
  updateTime?: string;
}

/** Sanitized queue job view exposed exclusively to verified Admin Panel API responses (never contains encryptedPayload). */
export interface AdminQueueJobSummary {
  jobId: string;
  bookingId: string;
  channel: QueueJobChannel;
  recipient: string;
  messageType: QueueMessageType;
  status: QueueJobStatus;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt: string;
  lockedAt: string;
  lockedBy: string;
  lastChannel: NotificationChannelId;
  lastResult: QueueLastResult;
  lastError: string;
  errorKind: NotificationErrorKind;
  uncertainDelivery: boolean;
  sentAt: string;
  idempotencyKey: string;
  triggeredBy: 'initial' | 'retry' | 'admin';
  actorEmail?: string;
}

export interface AnalyticsEventInput {
  eventId: string;
  type: 'pageview' | 'calculate_price' | 'contact_click' | 'language_switch';
  day: string;
  sessionId: string;
  lang: BookingLang;
  source: 'direct' | 'google' | 'instagram' | 'facebook' | 'other';
  detail: string;
  valueRsd: number;
}

export interface BookingCreateOutcome {
  ok: boolean;
  saved: boolean;
  deduplicated?: boolean;
  bookingId?: string;
  channel?: BookingChannel;
  notificationStatus?: NotificationStatus;
  notificationChannel?: NotificationChannelId;
  notificationError?: string;
  clientEmailStatus?: NotificationStatus | 'not_provided';
  clientEmailError?: string;
  adminEmailStatus?: NotificationStatus | 'not_configured';
  error?: string;
  statusCode: number;
}
