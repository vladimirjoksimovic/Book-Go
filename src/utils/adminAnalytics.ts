import type { BookingStatus, NotificationStatus } from './analytics';

export const DEFAULT_ADMIN_TIMEZONE = 'Europe/Belgrade';

/**
 * Preserves boundary-critical distance decimals (e.g., 25.04 -> 25.04, 18.4 -> 18.4)
 * so admin displays and Excel/CSV exports never visually round across 25 / 28 / 32 km zone boundaries.
 */
export function formatAdminDistanceKmNumber(km: number): number {
  if (!Number.isFinite(km) || km <= 0) return 0;
  const rounded2 = Number(km.toFixed(2));
  const hasHundredths = Math.abs(rounded2 * 10 - Math.round(rounded2 * 10)) > 1e-6;
  return hasHundredths ? rounded2 : Number(rounded2.toFixed(1));
}

export function formatAdminDistanceKm(km: number): string {
  if (!Number.isFinite(km) || km <= 0) return '0.0';
  const rounded2 = Number(km.toFixed(2));
  const hasHundredths = Math.abs(rounded2 * 10 - Math.round(rounded2 * 10)) > 1e-6;
  return hasHundredths ? rounded2.toFixed(2) : rounded2.toFixed(1);
}

export interface AdminBookingRecord {
  id: string;
  bookingId: string;
  status: BookingStatus;
  channel: 'whatsapp' | 'viber';
  lang: 'sr' | 'en' | 'ru';
  direction: 'to_airport' | 'from_airport';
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
  internalNotes?: string;
  cancellationReason?: string;
  lastUpdatedBy?: string;
  day: string;
  notificationStatus?: NotificationStatus;
  notificationChannel?: string;
  notificationLastAttemptAt?: string;
  notificationError?: string;
  notificationAttempts?: number;
  idempotencyKey?: string;
  createdAt?: { toDate?: () => Date } | string | null;
  updatedAt?: { toDate?: () => Date } | string | null;
}

export interface BookingNotificationAuditRecord {
  id: string;
  bookingId: string;
  status: NotificationStatus;
  channel: string;
  channelsTried: string[];
  attemptNumber: number;
  attemptedAt: string;
  error: string;
  triggeredBy: 'initial' | 'retry' | 'admin';
  createdAt?: { toDate?: () => Date } | string | null;
}

export interface BookingHistoryRecord {
  id: string;
  bookingId: string;
  action: 'status_change' | 'internal_note' | 'cancel' | 'notification_resend';
  fromStatus: BookingStatus;
  toStatus: BookingStatus;
  internalNotes: string;
  cancellationReason: string;
  summary: string;
  actorUid: string;
  actorEmail: string;
  changedAt: string;
  createdAt?: { toDate?: () => Date } | string | null;
}

export interface ResolvedNotificationMeta {
  status: NotificationStatus;
  channel: string;
  attempts: number;
  lastAttemptAt: string;
  error: string;
}

export interface ResolvedEmailNotificationMeta {
  provided: boolean;
  email: string;
  status: NotificationStatus | 'not_provided';
  channel: string;
  attempts: number;
  lastAttemptAt: string;
  error: string;
}

export type DashboardPeriodPreset = 'today' | 'week' | 'month' | '30d' | 'all' | 'custom';
export type BookingSortOption = 'date_desc' | 'date_asc' | 'price_desc' | 'price_asc';
export type ClientSortOption = 'last_booking_desc' | 'bookings_desc' | 'revenue_desc' | 'name_asc';

export interface BookingFilterCriteria {
  query: string;
  status: 'all' | BookingStatus;
  notificationStatus: 'all' | NotificationStatus;
  dateFrom: string;
  dateTo: string;
  sortBy: BookingSortOption;
}

export interface DailyRevenuePoint {
  day: string;
  bookingsCount: number;
  realizedCount: number;
  cancelledCount: number;
  realizedRevenueRsd: number;
  realizedRevenueEur: number;
}

export interface MonthlyRevenuePoint {
  month: string;
  bookingsCount: number;
  realizedCount: number;
  cancelledCount: number;
  realizedRevenueRsd: number;
  realizedRevenueEur: number;
}

export interface DashboardMetrics {
  timeZone: string;
  todayDay: string;
  periodStartDay: string | null;
  periodEndDay: string | null;
  totalBookings: number;
  newCount: number;
  confirmedCount: number;
  inProgressCount: number;
  realizedCount: number;
  cancelledCount: number;
  /** Strictly sums status === 'zavrseno' ONLY (never cancelled or unrealized). */
  realizedRevenueRsd: number;
  realizedRevenueEur: number;
  averageRealizedRsd: number;
  /** Strictly sums status === 'zavrseno' ONLY for today / current week / current month / all time in target timezone. */
  todayRealizedRevenueRsd: number;
  weekRealizedRevenueRsd: number;
  monthRealizedRevenueRsd: number;
  allTimeRealizedRevenueRsd: number;
  allTimeRealizedCount: number;
  /** Clearly separated non-realized pipeline (novo + potvrdjeno + u_realizaciji). */
  plannedPipelineRsd: number;
  cancelledValueRsd: number;
  newClientsCount: number;
  dailySeries: DailyRevenuePoint[];
  monthlySeries: MonthlyRevenuePoint[];
}

export interface ClientProfile {
  clientKey: string;
  displayName: string;
  displayPhone: string;
  normalizedPhone: string;
  alternatePhones: string[];
  totalBookings: number;
  realizedBookings: number;
  cancelledBookings: number;
  activeBookings: number;
  /** Strictly sums status === 'zavrseno' ONLY. */
  realizedRevenueRsd: number;
  realizedRevenueEur: number;
  firstBookingDate: string;
  lastBookingDate: string;
  bookings: AdminBookingRecord[];
}

export const BUSINESS_STATUS_OPTIONS: Array<{
  value: BookingStatus;
  label: string;
  shortLabel: string;
}> = [
  { value: 'novo', label: 'Nova', shortLabel: 'Nova' },
  { value: 'potvrdjeno', label: 'Potvrđena', shortLabel: 'Potvrđena' },
  { value: 'u_realizaciji', label: 'U realizaciji', shortLabel: 'U realizaciji' },
  { value: 'zavrseno', label: 'Realizovana', shortLabel: 'Realizovana' },
  { value: 'otkazano', label: 'Otkazana', shortLabel: 'Otkazana' },
];

export const BUSINESS_STATUS_LABELS: Record<BookingStatus, string> = {
  novo: 'Nova',
  potvrdjeno: 'Potvrđena',
  u_realizaciji: 'U realizaciji',
  zavrseno: 'Realizovana',
  otkazano: 'Otkazana',
};

export const NOTIFICATION_STATUS_LABELS: Record<NotificationStatus, string> = {
  received: 'Evidentirano',
  notification_pending: 'Čeka slanje',
  notification_sent: 'Poslato',
  notification_failed: 'Neuspešno',
};

export type QueueJobStatus =
  | 'pending'
  | 'processing'
  | 'sent'
  | 'retry'
  | 'failed'
  | 'dead_letter';

export interface QueueJobSummaryRecord {
  jobId: string;
  bookingId: string;
  channel: 'whatsapp' | 'viber' | 'email';
  recipient: string;
  messageType:
    | 'owner_booking_alert'
    | 'client_booking_received_email'
    | 'admin_new_booking_email';
  status: QueueJobStatus;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt: string;
  lockedAt: string;
  lockedBy: string;
  lastChannel: string;
  lastResult:
    | 'pending'
    | 'sent'
    | 'retry_scheduled'
    | 'failed_permanent'
    | 'failed_exhausted'
    | 'uncertain_timeout'
    | 'decrypt_error';
  lastError: string;
  errorKind: '' | 'transient' | 'permanent' | 'uncertain_timeout';
  uncertainDelivery: boolean;
  sentAt: string;
  idempotencyKey: string;
  triggeredBy: 'initial' | 'retry' | 'admin';
  actorEmail?: string;
}

export const QUEUE_JOB_STATUS_LABELS: Record<QueueJobStatus, string> = {
  pending: 'Čeka slanje',
  processing: 'U obradi',
  sent: 'Poslato',
  retry: 'Čeka ponovni pokušaj',
  failed: 'Neuspešno (provera)',
  dead_letter: 'Dead letter',
};

export const QUEUE_JOB_MESSAGE_TYPE_LABELS: Record<QueueJobSummaryRecord['messageType'], string> = {
  owner_booking_alert: 'Obaveštenje vlasniku',
  client_booking_received_email: 'E-mail klijentu',
  admin_new_booking_email: 'Admin e-mail',
};

export const QUEUE_JOB_LAST_RESULT_LABELS: Record<QueueJobSummaryRecord['lastResult'], string> = {
  pending: 'Na čekanju',
  sent: 'Uspešno isporučeno',
  retry_scheduled: 'Zakazan ponovni pokušaj',
  failed_permanent: 'Trajna greška',
  failed_exhausted: 'Iscrpljeni pokušaji',
  uncertain_timeout: 'Timeout (neizvesna isporuka)',
  decrypt_error: 'Greška dekripcije',
};

export const NOTIFICATION_CHANNEL_LABELS: Record<string, string> = {
  whatsapp_green_api: 'WhatsApp (GREEN-API)',
  whatsapp_cloud_api: 'WhatsApp (Meta Cloud)',
  whatsapp_callmebot: 'WhatsApp (CallMeBot)',
  viber_bot_api: 'Viber Bot',
  webhook: 'Webhook',
  email_resend: 'Email (Resend)',
  email_smtp: 'Email (SMTP)',
  client_email_resend: 'E-mail klijentu (Resend)',
  client_email_smtp: 'E-mail klijentu (SMTP)',
  client_email: 'E-mail klijentu',
  admin_email_resend: 'Admin e-mail (Resend)',
  admin_email_smtp: 'Admin e-mail (SMTP)',
  admin_email: 'Admin e-mail',
};

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates an IANA timezone string safely, falling back to Europe/Belgrade.
 */
export function resolveSafeTimeZone(rawTz?: string): string {
  const candidate = (rawTz || '').trim();
  if (!candidate || candidate.length > 64) return DEFAULT_ADMIN_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return DEFAULT_ADMIN_TIMEZONE;
  }
}

/**
 * Formats a Date into YYYY-MM-DD in the specified IANA timezone (default: Europe/Belgrade).
 * Prevents UTC vs Belgrade midnight / month / year rollover drift on Cloud Run servers.
 */
export function formatDayString(
  dateObj = new Date(),
  timeZone = DEFAULT_ADMIN_TIMEZONE
): string {
  const tz = resolveSafeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(dateObj);
  const year = parts.find((p) => p.type === 'year')?.value || '1970';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

/**
 * Shifts a YYYY-MM-DD day string by deltaDays using UTC calendar arithmetic (DST-safe).
 */
export function shiftDayString(dayStr: string, deltaDays: number): string {
  const [y, m, d] = dayStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Returns the exact last calendar day (YYYY-MM-DD) for a YYYY-MM month string (handles leap years).
 */
export function getMonthEndDay(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m || 1, 0)).getUTCDate();
  return `${yearMonth}-${String(lastDay).padStart(2, '0')}`;
}

/**
 * Returns Monday (YYYY-MM-DD) of the ISO week containing `now` in the specified timezone.
 */
export function getWeekStartDay(
  now = new Date(),
  timeZone = DEFAULT_ADMIN_TIMEZONE
): string {
  const today = formatDayString(now, timeZone);
  const [y, m, d] = today.split('-').map(Number);
  const dayOfWeek = new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const diffFromMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  return shiftDayString(today, diffFromMonday);
}

/**
 * Returns Sunday (YYYY-MM-DD) of the ISO week containing `now` in the specified timezone.
 */
export function getWeekEndDay(
  now = new Date(),
  timeZone = DEFAULT_ADMIN_TIMEZONE
): string {
  return shiftDayString(getWeekStartDay(now, timeZone), 6);
}

/**
 * Canonical phone normalizer matching server/bookingValidation.ts so the same client
 * entered as "064 123-4567", "+381641234567", or "00381 64 123 4567" merges into one profile.
 */
export function normalizeClientPhone(rawPhone: string): string {
  if (!rawPhone || typeof rawPhone !== 'string') return '';
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00381') && digits.length >= 13) {
    return digits.slice(2);
  }
  if (digits.startsWith('00') && digits.length >= 9) {
    return digits.slice(2);
  }
  if (digits.startsWith('381') && digits.length >= 11) {
    return digits;
  }
  if (digits.startsWith('0') && digits.length >= 9 && digits.length <= 10) {
    return `381${digits.slice(1)}`;
  }
  return digits;
}

/**
 * Returns the canonical operational day for a booking: ALWAYS scheduled transfer date (`date`),
 * NOT booking creation date (`day`), falling back to `day` only if `date` is missing/malformed.
 */
export function getBookingEffectiveDay(booking: Pick<AdminBookingRecord, 'date' | 'day'>): string {
  if (booking.date && ISO_DAY_RE.test(booking.date)) return booking.date;
  if (booking.day && ISO_DAY_RE.test(booking.day)) return booking.day;
  return '';
}

/**
 * Resolves the latest notification status by combining the booking doc with /booking_notifications audit logs.
 */
export function resolveBookingNotification(
  booking: AdminBookingRecord,
  latestEventsByBooking: Map<string, BookingNotificationAuditRecord>
): ResolvedNotificationMeta {
  const latestEvent = latestEventsByBooking.get(booking.bookingId);
  const docAttempts = booking.notificationAttempts ?? 0;
  const docLastAttempt = booking.notificationLastAttemptAt || '';

  const useEvent =
    latestEvent &&
    (latestEvent.attemptNumber > docAttempts ||
      (latestEvent.attemptNumber === docAttempts &&
        Boolean(latestEvent.attemptedAt) &&
        latestEvent.attemptedAt > docLastAttempt) ||
      !booking.notificationStatus ||
      booking.notificationStatus === 'received');

  if (useEvent && latestEvent) {
    return {
      status: latestEvent.status,
      channel: latestEvent.channel || '',
      attempts: Math.max(latestEvent.attemptNumber, docAttempts),
      lastAttemptAt: latestEvent.attemptedAt || docLastAttempt,
      error: latestEvent.status === 'notification_sent' ? '' : latestEvent.error || '',
    };
  }

  const fallbackStatus: NotificationStatus = booking.notificationStatus || 'received';
  return {
    status: fallbackStatus,
    channel: booking.notificationChannel || '',
    attempts: docAttempts,
    lastAttemptAt: docLastAttempt,
    error: fallbackStatus === 'notification_sent' ? '' : booking.notificationError || '',
  };
}

export function isAuxiliaryEmailEvent(evt: Pick<BookingNotificationAuditRecord, 'channel'>): boolean {
  const ch = (evt.channel || '').trim();
  return (
    ch === 'client_email_meta' ||
    ch.startsWith('client_email') ||
    ch.startsWith('admin_email')
  );
}

export function decodeCustomerEmailFromMetaEvent(
  evt: Pick<BookingNotificationAuditRecord, 'channel' | 'channelsTried'>
): string {
  if (evt.channel !== 'client_email_meta' || !Array.isArray(evt.channelsTried)) return '';
  const ordered = evt.channelsTried
    .filter((c) => typeof c === 'string' && /^em\d:/.test(c))
    .sort((a, b) => Number(a[2]) - Number(b[2]));
  return ordered.map((c) => c.slice(4)).join('').trim();
}

export function resolveBookingClientEmailNotification(
  booking: AdminBookingRecord,
  latestClientEmailByBooking: Map<string, BookingNotificationAuditRecord>
): ResolvedEmailNotificationMeta {
  const email = (booking.customerEmail || '').trim();
  if (!email) {
    return {
      provided: false,
      email: '',
      status: 'not_provided',
      channel: '',
      attempts: 0,
      lastAttemptAt: '',
      error: '',
    };
  }

  const latestEvent = latestClientEmailByBooking.get(booking.bookingId);
  if (latestEvent) {
    return {
      provided: true,
      email,
      status: latestEvent.status,
      channel: latestEvent.channel || 'client_email',
      attempts: latestEvent.attemptNumber || 1,
      lastAttemptAt: latestEvent.attemptedAt || '',
      error: latestEvent.status === 'notification_sent' ? '' : latestEvent.error || '',
    };
  }

  return {
    provided: true,
    email,
    status: 'received',
    channel: '',
    attempts: 0,
    lastAttemptAt: '',
    error: '',
  };
}

/**
 * Resolves start/end day strings for a selected dashboard period in the target timezone.
 */
export function resolvePeriodBounds(
  period: DashboardPeriodPreset,
  now = new Date(),
  customFrom = '',
  customTo = '',
  timeZone = DEFAULT_ADMIN_TIMEZONE
): { startDay: string | null; endDay: string | null } {
  const tz = resolveSafeTimeZone(timeZone);
  const today = formatDayString(now, tz);
  if (period === 'all') return { startDay: null, endDay: null };
  if (period === 'today') return { startDay: today, endDay: today };
  if (period === 'week') {
    return { startDay: getWeekStartDay(now, tz), endDay: getWeekEndDay(now, tz) };
  }
  if (period === 'month') {
    const ym = today.slice(0, 7);
    return { startDay: `${ym}-01`, endDay: getMonthEndDay(ym) };
  }
  if (period === '30d') {
    return { startDay: shiftDayString(today, -29), endDay: today };
  }
  const startDay = ISO_DAY_RE.test(customFrom) ? customFrom : null;
  const endDay = ISO_DAY_RE.test(customTo) ? customTo : null;
  if (startDay && endDay && startDay > endDay) {
    return { startDay: endDay, endDay: startDay };
  }
  return { startDay, endDay };
}

export function isDayInRange(
  day: string,
  startDay: string | null,
  endDay: string | null
): boolean {
  if (!startDay && !endDay) return true;
  if (!day) return false;
  if (startDay && day < startDay) return false;
  if (endDay && day > endDay) return false;
  return true;
}

/**
 * Computes accurate executive KPIs across the COMPLETE set of bookings (no 500-doc truncation).
 * CRITICAL RULES:
 * 1. Realized revenue sums ONLY bookings with status === 'zavrseno'.
 * 2. Period attribution uses scheduled transfer date (`booking.date`), NOT booking creation date (`booking.day`).
 * 3. Today / Current Week / Current Month boundaries use target timezone (default: Europe/Belgrade).
 */
export function computeDashboardMetrics(
  allBookings: AdminBookingRecord[],
  period: DashboardPeriodPreset,
  now = new Date(),
  customFrom = '',
  customTo = '',
  timeZone = DEFAULT_ADMIN_TIMEZONE
): DashboardMetrics {
  const tz = resolveSafeTimeZone(timeZone);
  const today = formatDayString(now, tz);
  const weekStart = getWeekStartDay(now, tz);
  const weekEnd = getWeekEndDay(now, tz);
  const monthPrefix = today.slice(0, 7);
  const { startDay, endDay } = resolvePeriodBounds(period, now, customFrom, customTo, tz);

  // Track earliest-ever transfer day per normalized client phone across ALL bookings
  const clientFirstDay = new Map<string, string>();
  for (const b of allBookings) {
    const day = getBookingEffectiveDay(b);
    const key =
      normalizeClientPhone(b.phone) ||
      `name:${`${b.firstName} ${b.lastName}`.trim().toLowerCase()}`;
    if (!key) continue;
    const prev = clientFirstDay.get(key);
    if (!prev || (day && day < prev)) {
      clientFirstDay.set(key, day);
    }
  }

  let newClientsCount = 0;
  for (const firstDay of clientFirstDay.values()) {
    if (isDayInRange(firstDay, startDay, endDay)) {
      newClientsCount += 1;
    }
  }

  let todayRealizedRevenueRsd = 0;
  let weekRealizedRevenueRsd = 0;
  let monthRealizedRevenueRsd = 0;
  let allTimeRealizedRevenueRsd = 0;
  let allTimeRealizedCount = 0;

  let totalBookings = 0;
  let newCount = 0;
  let confirmedCount = 0;
  let inProgressCount = 0;
  let realizedCount = 0;
  let cancelledCount = 0;

  let realizedRevenueRsd = 0;
  let realizedRevenueEur = 0;
  let plannedPipelineRsd = 0;
  let cancelledValueRsd = 0;

  const dailyMap = new Map<string, DailyRevenuePoint>();
  const monthlyMap = new Map<string, MonthlyRevenuePoint>();

  for (const b of allBookings) {
    const day = getBookingEffectiveDay(b);
    const rsd = Number.isFinite(b.totalRsd) ? b.totalRsd : 0;
    const eur = Number.isFinite(b.approxEur) ? b.approxEur : 0;

    // Global today / week / month / all-time realized revenue (strictly status === 'zavrseno' by transfer date)
    if (b.status === 'zavrseno') {
      allTimeRealizedRevenueRsd += rsd;
      allTimeRealizedCount += 1;
      if (day) {
        if (day === today) todayRealizedRevenueRsd += rsd;
        if (day >= weekStart && day <= weekEnd) weekRealizedRevenueRsd += rsd;
        if (day.startsWith(monthPrefix)) monthRealizedRevenueRsd += rsd;
      }
    }

    if (!isDayInRange(day, startDay, endDay)) {
      continue;
    }

    totalBookings += 1;
    if (b.status === 'novo') {
      newCount += 1;
      plannedPipelineRsd += rsd;
    } else if (b.status === 'potvrdjeno') {
      confirmedCount += 1;
      plannedPipelineRsd += rsd;
    } else if (b.status === 'u_realizaciji') {
      inProgressCount += 1;
      plannedPipelineRsd += rsd;
    } else if (b.status === 'zavrseno') {
      realizedCount += 1;
      realizedRevenueRsd += rsd;
      realizedRevenueEur += eur;
    } else if (b.status === 'otkazano') {
      cancelledCount += 1;
      cancelledValueRsd += rsd;
    }

    if (day) {
      const dEntry = dailyMap.get(day) || {
        day,
        bookingsCount: 0,
        realizedCount: 0,
        cancelledCount: 0,
        realizedRevenueRsd: 0,
        realizedRevenueEur: 0,
      };
      dEntry.bookingsCount += 1;
      if (b.status === 'zavrseno') {
        dEntry.realizedCount += 1;
        dEntry.realizedRevenueRsd += rsd;
        dEntry.realizedRevenueEur += eur;
      } else if (b.status === 'otkazano') {
        dEntry.cancelledCount += 1;
      }
      dailyMap.set(day, dEntry);

      const monthKey = day.slice(0, 7);
      const mEntry = monthlyMap.get(monthKey) || {
        month: monthKey,
        bookingsCount: 0,
        realizedCount: 0,
        cancelledCount: 0,
        realizedRevenueRsd: 0,
        realizedRevenueEur: 0,
      };
      mEntry.bookingsCount += 1;
      if (b.status === 'zavrseno') {
        mEntry.realizedCount += 1;
        mEntry.realizedRevenueRsd += rsd;
        mEntry.realizedRevenueEur += eur;
      } else if (b.status === 'otkazano') {
        mEntry.cancelledCount += 1;
      }
      monthlyMap.set(monthKey, mEntry);
    }
  }

  const dailySeries = Array.from(dailyMap.values()).sort((a, b) => a.day.localeCompare(b.day));
  const monthlySeries = Array.from(monthlyMap.values()).sort((a, b) =>
    b.month.localeCompare(a.month)
  );

  return {
    timeZone: tz,
    todayDay: today,
    periodStartDay: startDay,
    periodEndDay: endDay,
    totalBookings,
    newCount,
    confirmedCount,
    inProgressCount,
    realizedCount,
    cancelledCount,
    realizedRevenueRsd,
    realizedRevenueEur,
    averageRealizedRsd: realizedCount > 0 ? Math.round(realizedRevenueRsd / realizedCount) : 0,
    todayRealizedRevenueRsd,
    weekRealizedRevenueRsd,
    monthRealizedRevenueRsd,
    allTimeRealizedRevenueRsd,
    allTimeRealizedCount,
    plannedPipelineRsd,
    cancelledValueRsd,
    newClientsCount,
    dailySeries,
    monthlySeries,
  };
}

/**
 * Automatically aggregates unique clients across ALL bookings using normalized phone numbers
 * so phone formatting variations never create duplicate client profiles.
 */
export function buildClientDirectory(bookings: AdminBookingRecord[]): ClientProfile[] {
  const byKey = new Map<
    string,
    {
      clientKey: string;
      normalizedPhone: string;
      phones: Set<string>;
      bookings: AdminBookingRecord[];
    }
  >();

  for (const b of bookings) {
    const normPhone = normalizeClientPhone(b.phone);
    const fallbackName = `${b.firstName} ${b.lastName}`.trim().toLowerCase();
    const key = normPhone ? `phone:${normPhone}` : `name:${fallbackName || b.bookingId}`;

    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = {
        clientKey: key,
        normalizedPhone: normPhone,
        phones: new Set<string>(),
        bookings: [],
      };
      byKey.set(key, bucket);
    }
    if (b.phone && b.phone.trim()) {
      bucket.phones.add(b.phone.trim());
    }
    bucket.bookings.push(b);
  }

  const profiles: ClientProfile[] = [];
  for (const bucket of byKey.values()) {
    const sorted = [...bucket.bookings].sort((a, b) => {
      const aKey = `${getBookingEffectiveDay(a)} ${a.time || '00:00'}`;
      const bKey = `${getBookingEffectiveDay(b)} ${b.time || '00:00'}`;
      return bKey.localeCompare(aKey);
    });

    const latest = sorted[0];
    const earliest = sorted[sorted.length - 1];
    const displayName =
      sorted
        .map((item) => `${item.firstName || ''} ${item.lastName || ''}`.trim())
        .find((name) => name.length > 0) || 'Nepoznat klijent';

    const displayPhone = latest.phone?.trim() || Array.from(bucket.phones)[0] || '—';
    const alternatePhones = Array.from(bucket.phones).filter((p) => p !== displayPhone);

    let realizedBookings = 0;
    let cancelledBookings = 0;
    let activeBookings = 0;
    let realizedRevenueRsd = 0;
    let realizedRevenueEur = 0;

    for (const item of sorted) {
      if (item.status === 'zavrseno') {
        realizedBookings += 1;
        realizedRevenueRsd += Number.isFinite(item.totalRsd) ? item.totalRsd : 0;
        realizedRevenueEur += Number.isFinite(item.approxEur) ? item.approxEur : 0;
      } else if (item.status === 'otkazano') {
        cancelledBookings += 1;
      } else {
        activeBookings += 1;
      }
    }

    profiles.push({
      clientKey: bucket.clientKey,
      displayName,
      displayPhone,
      normalizedPhone: bucket.normalizedPhone,
      alternatePhones,
      totalBookings: sorted.length,
      realizedBookings,
      cancelledBookings,
      activeBookings,
      realizedRevenueRsd,
      realizedRevenueEur,
      firstBookingDate: getBookingEffectiveDay(earliest),
      lastBookingDate: getBookingEffectiveDay(latest),
      bookings: sorted,
    });
  }

  return profiles.sort((a, b) => b.lastBookingDate.localeCompare(a.lastBookingDate));
}

function matchesPhoneSearch(
  rawPhone: string,
  normalizedPhone: string,
  query: string
): boolean {
  const queryDigits = query.replace(/\D/g, '');
  if (queryDigits.length < 3) return false;
  const normQuery = normalizeClientPhone(query);
  const strippedLeadingZero = queryDigits.replace(/^0+/, '');
  const rawPhoneDigits = rawPhone.replace(/\D/g, '');

  if (normQuery.length >= 3 && normalizedPhone.includes(normQuery)) return true;
  if (rawPhoneDigits.includes(queryDigits)) return true;
  if (strippedLeadingZero.length >= 3 && normalizedPhone.includes(strippedLeadingZero)) return true;
  return false;
}

/**
 * Filters and sorts bookings for the Bookings table and matching exports.
 */
export function filterAndSortBookings(
  bookings: AdminBookingRecord[],
  criteria: BookingFilterCriteria,
  latestEventsByBooking: Map<string, BookingNotificationAuditRecord>
): AdminBookingRecord[] {
  const rawQuery = criteria.query.trim().toLowerCase();

  const filtered = bookings.filter((b) => {
    if (criteria.status !== 'all' && b.status !== criteria.status) {
      return false;
    }

    if (criteria.notificationStatus !== 'all') {
      const resolved = resolveBookingNotification(b, latestEventsByBooking);
      if (resolved.status !== criteria.notificationStatus) {
        return false;
      }
    }

    const effectiveDay = getBookingEffectiveDay(b);
    if (criteria.dateFrom && ISO_DAY_RE.test(criteria.dateFrom)) {
      if (!effectiveDay || effectiveDay < criteria.dateFrom) return false;
    }
    if (criteria.dateTo && ISO_DAY_RE.test(criteria.dateTo)) {
      if (!effectiveDay || effectiveDay > criteria.dateTo) return false;
    }

    if (rawQuery) {
      const haystack = [
        b.bookingId,
        `${b.firstName} ${b.lastName}`,
        b.phone,
        b.pickupAddress,
        b.dropoffAddress,
        ...(b.extraAddresses || []),
        b.flight,
        b.notes,
        b.internalNotes || '',
        b.cancellationReason || '',
      ]
        .join(' ')
        .toLowerCase();

      const matchesText = haystack.includes(rawQuery);
      const matchesPhone = matchesPhoneSearch(b.phone, normalizeClientPhone(b.phone), criteria.query);
      if (!matchesText && !matchesPhone) {
        return false;
      }
    }

    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (criteria.sortBy === 'price_desc') {
      return (b.totalRsd || 0) - (a.totalRsd || 0);
    }
    if (criteria.sortBy === 'price_asc') {
      return (a.totalRsd || 0) - (b.totalRsd || 0);
    }
    const aStamp = `${getBookingEffectiveDay(a)} ${a.time || '00:00'} ${a.bookingId}`;
    const bStamp = `${getBookingEffectiveDay(b)} ${b.time || '00:00'} ${b.bookingId}`;
    if (criteria.sortBy === 'date_asc') {
      return aStamp.localeCompare(bStamp);
    }
    return bStamp.localeCompare(aStamp);
  });

  return sorted;
}

/**
 * Searches and sorts the automatic Client CRM directory.
 */
export function filterClientDirectory(
  clients: ClientProfile[],
  query: string,
  sortBy: ClientSortOption
): ClientProfile[] {
  const q = query.trim().toLowerCase();

  const filtered = q
    ? clients.filter((c) => {
        if (c.displayName.toLowerCase().includes(q)) return true;
        if (c.displayPhone.toLowerCase().includes(q)) return true;
        if (c.alternatePhones.some((p) => p.toLowerCase().includes(q))) return true;
        if (matchesPhoneSearch(c.displayPhone, c.normalizedPhone, query)) return true;
        return false;
      })
    : [...clients];

  filtered.sort((a, b) => {
    if (sortBy === 'bookings_desc') return b.totalBookings - a.totalBookings;
    if (sortBy === 'revenue_desc') return b.realizedRevenueRsd - a.realizedRevenueRsd;
    if (sortBy === 'name_asc') return a.displayName.localeCompare(b.displayName, 'sr');
    return b.lastBookingDate.localeCompare(a.lastBookingDate);
  });

  return filtered;
}

// ---------------------------------------------------------------------------
// Reports & Spreadsheet Data Builders (CSV UTF-8 BOM + Shared XLSX Table Data)
// ---------------------------------------------------------------------------

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @, tab, CR) on text cells.
 */
export function sanitizeSpreadsheetText(raw: string): string {
  return /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
}

export function sanitizeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = sanitizeSpreadsheetText(raw);
  return `"${safe.replace(/"/g, '""')}"`;
}

export function toCsvContent(
  headers: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>
): string {
  const lines = [
    headers.map((h) => sanitizeCsvCell(h)).join(','),
    ...rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}`;
}

export function buildBookingsReportTable(
  bookings: AdminBookingRecord[],
  latestEventsByBooking: Map<string, BookingNotificationAuditRecord>
): { headers: string[]; rows: Array<Array<string | number>> } {
  const headers = [
    'BG broj',
    'Datum transfera',
    'Vreme',
    'Status vožnje',
    'Status obaveštenja',
    'Kanal obaveštenja',
    'Ime i prezime',
    'Telefon',
    'Polazna adresa',
    'Dodatna stajanja',
    'Odredišna adresa',
    'Zona',
    'Kilometraža (km)',
    'Cena (RSD)',
    'Cena (EUR)',
    'Putnici',
    'Koferi',
    'Broj leta',
    'Napomena klijenta',
    'Interna napomena',
    'Razlog otkazivanja',
    'Poslednja izmena',
  ];

  const rows = bookings.map((b) => {
    const notif = resolveBookingNotification(b, latestEventsByBooking);
    return [
      b.bookingId,
      b.date,
      b.time,
      BUSINESS_STATUS_LABELS[b.status] || b.status,
      NOTIFICATION_STATUS_LABELS[notif.status] || notif.status,
      NOTIFICATION_CHANNEL_LABELS[notif.channel] || notif.channel || '',
      `${b.firstName} ${b.lastName}`.trim(),
      b.phone,
      b.pickupAddress,
      (b.extraAddresses || []).join(' -> '),
      b.dropoffAddress,
      b.zoneLabel,
      Number.isFinite(b.distanceKm) ? formatAdminDistanceKmNumber(b.distanceKm) : 0,
      Number.isFinite(b.totalRsd) ? b.totalRsd : 0,
      Number.isFinite(b.approxEur) ? b.approxEur : 0,
      b.passengers,
      b.bags,
      b.flight || '',
      b.notes || '',
      b.internalNotes || '',
      b.cancellationReason || '',
      b.lastUpdatedBy || '',
    ];
  });

  return { headers, rows };
}

export function buildRevenueReports(
  bookings: AdminBookingRecord[],
  timeZone = DEFAULT_ADMIN_TIMEZONE
): {
  daily: { headers: string[]; rows: Array<Array<string | number>> };
  monthly: { headers: string[]; rows: Array<Array<string | number>> };
} {
  const metrics = computeDashboardMetrics(bookings, 'all', new Date(), '', '', timeZone);
  const daily = {
    headers: [
      'Datum transfera',
      'Ukupno rezervacija',
      'Realizovani transferi',
      'Otkazane rezervacije',
      'Ostvareni prihod (RSD)',
      'Ostvareni prihod (EUR)',
    ],
    rows: [...metrics.dailySeries]
      .reverse()
      .map((d) => [
        d.day,
        d.bookingsCount,
        d.realizedCount,
        d.cancelledCount,
        d.realizedRevenueRsd,
        d.realizedRevenueEur,
      ]),
  };

  const monthly = {
    headers: [
      'Mesec',
      'Ukupno rezervacija',
      'Realizovani transferi',
      'Otkazane rezervacije',
      'Ostvareni prihod (RSD)',
      'Ostvareni prihod (EUR)',
    ],
    rows: metrics.monthlySeries.map((m) => [
      m.month,
      m.bookingsCount,
      m.realizedCount,
      m.cancelledCount,
      m.realizedRevenueRsd,
      m.realizedRevenueEur,
    ]),
  };

  return { daily, monthly };
}

export function buildClientsReportTable(clients: ClientProfile[]): {
  headers: string[];
  rows: Array<Array<string | number>>;
} {
  const headers = [
    'Ime i prezime',
    'Telefon',
    'Ukupan broj rezervacija',
    'Realizovani transferi',
    'Otkazane rezervacije',
    'Ukupna vrednost realizovanih transfera (RSD)',
    'Ukupna vrednost realizovanih transfera (EUR)',
    'Prva rezervacija',
    'Poslednja rezervacija',
  ];

  const rows = clients.map((c) => [
    c.displayName,
    c.displayPhone,
    c.totalBookings,
    c.realizedBookings,
    c.cancelledBookings,
    c.realizedRevenueRsd,
    c.realizedRevenueEur,
    c.firstBookingDate,
    c.lastBookingDate,
  ]);

  return { headers, rows };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
