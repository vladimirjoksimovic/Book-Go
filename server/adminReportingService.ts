import ExcelJS from 'exceljs';
import type { BookingStatus, NotificationStatus } from '../src/utils/analytics.ts';
import {
  DEFAULT_ADMIN_TIMEZONE,
  buildBookingsReportTable,
  buildClientDirectory,
  buildClientsReportTable,
  buildRevenueReports,
  computeDashboardMetrics,
  decodeCustomerEmailFromMetaEvent,
  filterAndSortBookings,
  filterClientDirectory,
  formatDayString,
  getBookingEffectiveDay,
  isAuxiliaryEmailEvent,
  isDayInRange,
  resolveBookingClientEmailNotification,
  resolveBookingNotification,
  resolvePeriodBounds,
  resolveSafeTimeZone,
  sanitizeSpreadsheetText,
  toCsvContent,
  type AdminBookingRecord,
  type BookingHistoryRecord,
  type BookingNotificationAuditRecord,
  type BookingSortOption,
  type ClientProfile,
  type ClientSortOption,
  type DashboardMetrics,
  type DashboardPeriodPreset,
  type ResolvedEmailNotificationMeta,
  type ResolvedNotificationMeta,
} from '../src/utils/adminAnalytics.ts';
import type { AdminQueueJobSummary } from './bookingTypes.ts';
import type {
  AdminAnalyticsEventRecord,
  FirestoreBookingStore,
} from './firestoreBookingStore.ts';

export interface XlsxSheetSpec {
  name: string;
  headers: string[];
  rows: Array<Array<string | number>>;
}

export interface PaginatedBookingItem extends AdminBookingRecord {
  resolvedNotification: ResolvedNotificationMeta;
  resolvedEmailNotification?: ResolvedEmailNotificationMeta;
}

export interface AdminTrafficSummary {
  totalPageviews: number;
  uniqueSessions: number;
  calcCount: number;
  contactClicksCount: number;
  sources: Record<'direct' | 'google' | 'instagram' | 'facebook' | 'other', number>;
  langs: Record<'sr' | 'en' | 'ru', number>;
  contactBreakdown: Record<string, number>;
}

export interface AdminDashboardResponse {
  ok: true;
  metrics: DashboardMetrics;
  totalBookingsAllTime: number;
  totalUniqueClientsAllTime: number;
  notificationSummary: {
    sent: number;
    pending: number;
    failed: number;
  };
  periodCounts: {
    bookings: number;
    realized: number;
    cancelled: number;
  };
  recentBookings: PaginatedBookingItem[];
  trafficStats: AdminTrafficSummary;
}

interface SnapshotCache {
  fetchedAtMs: number;
  bookings: AdminBookingRecord[];
  notificationEvents: BookingNotificationAuditRecord[];
  latestEventsByBooking: Map<string, BookingNotificationAuditRecord>;
  latestClientEmailByBooking: Map<string, BookingNotificationAuditRecord>;
}

interface SecondaryCache<T> {
  fetchedAtMs: number;
  items: T[];
}

export interface AdminReportingServiceOptions {
  firestoreStore: FirestoreBookingStore;
  cacheTtlMs?: number;
}

/**
 * Generates a TRUE OpenXML (.xlsx) workbook buffer using ExcelJS.
 * - Real ZIP-compressed OOXML structure ([Content_Types].xml, xl/workbook.xml, xl/worksheets/*).
 * - Multi-sheet support, frozen styled navy header row, auto column widths, strict Number vs String cells.
 * - Neutralizes leading spreadsheet formula characters (=, +, -, @) on all text cells.
 */
export async function buildXlsxWorkbookBuffer(sheets: XlsxSheetSpec[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Book&Go Admin';
  workbook.created = new Date();
  workbook.modified = new Date();

  for (const sheetSpec of sheets) {
    const cleanSheetName =
      sheetSpec.name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Izvestaj';
    const ws = workbook.addWorksheet(cleanSheetName, {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    const headerRow = ws.addRow(sheetSpec.headers);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0A192F' },
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
    headerRow.height = 22;

    const maxWidths = sheetSpec.headers.map((h) => Math.max(12, h.length + 3));

    for (const row of sheetSpec.rows) {
      const sanitizedRow = row.map((cell, idx) => {
        if (typeof cell === 'number' && Number.isFinite(cell)) {
          maxWidths[idx] = Math.max(maxWidths[idx] || 12, String(cell).length + 3);
          return cell;
        }
        const safeStr = sanitizeSpreadsheetText(String(cell ?? ''));
        maxWidths[idx] = Math.min(48, Math.max(maxWidths[idx] || 12, safeStr.length + 2));
        return safeStr;
      });
      ws.addRow(sanitizedRow);
    }

    ws.columns = maxWidths.map((w) => ({ width: Math.min(48, Math.max(12, w)) }));
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export function parsePeriodPreset(raw?: string): DashboardPeriodPreset {
  if (
    raw === 'today' ||
    raw === 'week' ||
    raw === 'month' ||
    raw === '30d' ||
    raw === 'all' ||
    raw === 'custom'
  ) {
    return raw;
  }
  return 'month';
}

export function parseBookingSort(raw?: string): BookingSortOption {
  if (raw === 'date_asc' || raw === 'price_desc' || raw === 'price_asc') {
    return raw;
  }
  return 'date_desc';
}

export function parseClientSort(raw?: string): ClientSortOption {
  if (raw === 'bookings_desc' || raw === 'revenue_desc' || raw === 'name_asc') {
    return raw;
  }
  return 'last_booking_desc';
}

/**
 * Provides complete (untruncated) server-side admin aggregations, pagination, CRM,
 * booking history lookup, and real CSV / XLSX report generation with quota-friendly caching.
 */
export class AdminReportingService {
  private readonly firestoreStore: FirestoreBookingStore;
  private readonly cacheTtlMs: number;
  private bookingCache: SnapshotCache | null = null;
  private historyCache: SecondaryCache<BookingHistoryRecord> | null = null;
  private analyticsCache: SecondaryCache<AdminAnalyticsEventRecord> | null = null;

  constructor(options: AdminReportingServiceOptions) {
    this.firestoreStore = options.firestoreStore;
    this.cacheTtlMs = options.cacheTtlMs ?? 20_000;
  }

  /**
   * Immediately invalidates cached snapshots after any booking write/update/resend.
   */
  invalidate(): void {
    this.bookingCache = null;
    this.historyCache = null;
  }

  private async loadCompleteBookingsSnapshot(
    adminIdToken: string,
    forceRefresh = false
  ): Promise<SnapshotCache> {
    const now = Date.now();
    if (!forceRefresh && this.bookingCache && now - this.bookingCache.fetchedAtMs < this.cacheTtlMs) {
      return this.bookingCache;
    }

    const [bookings, notificationEvents] = await Promise.all([
      this.firestoreStore.listAllBookingsAsAdmin(adminIdToken),
      this.firestoreStore.listAllNotificationEventsAsAdmin(adminIdToken).catch(() => []),
    ]);

    const latestEventsByBooking = new Map<string, BookingNotificationAuditRecord>();
    const latestClientEmailByBooking = new Map<string, BookingNotificationAuditRecord>();
    const emailMetaByBooking = new Map<string, string>();

    for (const evt of notificationEvents) {
      if (evt.channel === 'client_email_meta') {
        const decoded = decodeCustomerEmailFromMetaEvent(evt);
        if (decoded) {
          emailMetaByBooking.set(evt.bookingId, decoded);
        }
        continue;
      }

      if (evt.channel.startsWith('client_email')) {
        const existingEmailEvt = latestClientEmailByBooking.get(evt.bookingId);
        if (
          !existingEmailEvt ||
          evt.attemptNumber > existingEmailEvt.attemptNumber ||
          (evt.attemptNumber === existingEmailEvt.attemptNumber &&
            evt.attemptedAt > existingEmailEvt.attemptedAt)
        ) {
          latestClientEmailByBooking.set(evt.bookingId, evt);
        }
        continue;
      }

      if (isAuxiliaryEmailEvent(evt)) {
        continue;
      }

      const existing = latestEventsByBooking.get(evt.bookingId);
      if (
        !existing ||
        evt.attemptNumber > existing.attemptNumber ||
        (evt.attemptNumber === existing.attemptNumber && evt.attemptedAt > existing.attemptedAt)
      ) {
        latestEventsByBooking.set(evt.bookingId, evt);
      }
    }

    const hydratedBookings = bookings.map((b) => {
      if (b.customerEmail && b.customerEmail.trim().length > 0) return b;
      const fallbackEmail = emailMetaByBooking.get(b.bookingId) || '';
      return fallbackEmail ? { ...b, customerEmail: fallbackEmail } : b;
    });

    this.bookingCache = {
      fetchedAtMs: now,
      bookings: hydratedBookings,
      notificationEvents,
      latestEventsByBooking,
      latestClientEmailByBooking,
    };
    return this.bookingCache;
  }

  private async loadCompleteHistory(
    adminIdToken: string,
    forceRefresh = false
  ): Promise<BookingHistoryRecord[]> {
    const now = Date.now();
    if (!forceRefresh && this.historyCache && now - this.historyCache.fetchedAtMs < this.cacheTtlMs) {
      return this.historyCache.items;
    }
    const items = await this.firestoreStore
      .listAllBookingHistoryAsAdmin(adminIdToken)
      .catch(() => []);
    this.historyCache = { fetchedAtMs: now, items };
    return items;
  }

  private async loadCompleteAnalytics(
    adminIdToken: string,
    forceRefresh = false
  ): Promise<AdminAnalyticsEventRecord[]> {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.analyticsCache &&
      now - this.analyticsCache.fetchedAtMs < this.cacheTtlMs
    ) {
      return this.analyticsCache.items;
    }
    const items = await this.firestoreStore
      .listAllAnalyticsEventsAsAdmin(adminIdToken)
      .catch(() => []);
    this.analyticsCache = { fetchedAtMs: now, items };
    return items;
  }

  async getDashboardData(
    adminIdToken: string,
    params: {
      period?: string;
      customFrom?: string;
      customTo?: string;
      timeZone?: string;
      now?: Date;
      forceRefresh?: boolean;
    } = {}
  ): Promise<AdminDashboardResponse> {
    const tz = resolveSafeTimeZone(params.timeZone || DEFAULT_ADMIN_TIMEZONE);
    const period = parsePeriodPreset(params.period);
    const nowDate = params.now ?? new Date();

    const [snapshot, analyticsEvents] = await Promise.all([
      this.loadCompleteBookingsSnapshot(adminIdToken, Boolean(params.forceRefresh)),
      this.loadCompleteAnalytics(adminIdToken, Boolean(params.forceRefresh)),
    ]);

    const metrics = computeDashboardMetrics(
      snapshot.bookings,
      period,
      nowDate,
      params.customFrom || '',
      params.customTo || '',
      tz
    );

    let sent = 0;
    let pending = 0;
    let failed = 0;
    for (const b of snapshot.bookings) {
      const meta = resolveBookingNotification(b, snapshot.latestEventsByBooking);
      if (meta.status === 'notification_sent') sent += 1;
      else if (meta.status === 'notification_failed') failed += 1;
      else pending += 1;
    }

    const sortedNewest = filterAndSortBookings(
      snapshot.bookings,
      {
        query: '',
        status: 'all',
        notificationStatus: 'all',
        dateFrom: '',
        dateTo: '',
        sortBy: 'date_desc',
      },
      snapshot.latestEventsByBooking
    );
    const recentBookings: PaginatedBookingItem[] = sortedNewest.slice(0, 5).map((b) => ({
      ...b,
      resolvedNotification: resolveBookingNotification(b, snapshot.latestEventsByBooking),
      resolvedEmailNotification: resolveBookingClientEmailNotification(
        b,
        snapshot.latestClientEmailByBooking
      ),
    }));

    const allClients = buildClientDirectory(snapshot.bookings);

    // Complete traffic stats across ALL analytics_events in the selected period
    const filteredEvents = analyticsEvents.filter((e) =>
      isDayInRange(e.day, metrics.periodStartDay, metrics.periodEndDay)
    );
    const pageviews = filteredEvents.filter((e) => e.type === 'pageview');
    const uniqueSessions = new Set(pageviews.map((e) => e.sessionId)).size;
    const calcCount = filteredEvents.filter((e) => e.type === 'calculate_price').length;
    const contactClicks = filteredEvents.filter((e) => e.type === 'contact_click');

    const sources: AdminTrafficSummary['sources'] = {
      direct: 0,
      google: 0,
      instagram: 0,
      facebook: 0,
      other: 0,
    };
    const langs: AdminTrafficSummary['langs'] = { sr: 0, en: 0, ru: 0 };
    for (const pv of pageviews) {
      sources[pv.source] = (sources[pv.source] || 0) + 1;
      langs[pv.lang] = (langs[pv.lang] || 0) + 1;
    }
    const contactBreakdown: Record<string, number> = {};
    for (const cc of contactClicks) {
      const method = (cc.detail || 'other').split(':')[0] || 'other';
      contactBreakdown[method] = (contactBreakdown[method] || 0) + 1;
    }

    return {
      ok: true,
      metrics,
      totalBookingsAllTime: snapshot.bookings.length,
      totalUniqueClientsAllTime: allClients.length,
      notificationSummary: { sent, pending, failed },
      periodCounts: {
        bookings: metrics.totalBookings,
        realized: metrics.realizedCount,
        cancelled: metrics.cancelledCount,
      },
      recentBookings,
      trafficStats: {
        totalPageviews: pageviews.length,
        uniqueSessions,
        calcCount,
        contactClicksCount: contactClicks.length,
        sources,
        langs,
        contactBreakdown,
      },
    };
  }

  async listBookingsPaginated(
    adminIdToken: string,
    params: {
      page?: number;
      pageSize?: number;
      query?: string;
      status?: string;
      notificationStatus?: string;
      dateFrom?: string;
      dateTo?: string;
      sortBy?: string;
      forceRefresh?: boolean;
    } = {}
  ): Promise<{
    ok: true;
    items: PaginatedBookingItem[];
    page: number;
    pageSize: number;
    totalFiltered: number;
    totalAll: number;
    totalNewAll: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  }> {
    const snapshot = await this.loadCompleteBookingsSnapshot(
      adminIdToken,
      Boolean(params.forceRefresh)
    );

    const statusParam = params.status || 'all';
    const validStatuses: ReadonlyArray<string> = [
      'novo',
      'potvrdjeno',
      'u_realizaciji',
      'zavrseno',
      'otkazano',
    ];
    const status: 'all' | BookingStatus = validStatuses.includes(statusParam)
      ? (statusParam as BookingStatus)
      : 'all';

    const notifParam = params.notificationStatus || 'all';
    const validNotifs: ReadonlyArray<string> = [
      'received',
      'notification_pending',
      'notification_sent',
      'notification_failed',
    ];
    const notificationStatus: 'all' | NotificationStatus = validNotifs.includes(notifParam)
      ? (notifParam as NotificationStatus)
      : 'all';

    const filtered = filterAndSortBookings(
      snapshot.bookings,
      {
        query: params.query || '',
        status,
        notificationStatus,
        dateFrom: params.dateFrom || '',
        dateTo: params.dateTo || '',
        sortBy: parseBookingSort(params.sortBy),
      },
      snapshot.latestEventsByBooking
    );

    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 25)));
    const totalFiltered = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const page = Math.max(1, Math.min(totalPages, Math.floor(Number(params.page) || 1)));
    const startIdx = (page - 1) * pageSize;

    const items: PaginatedBookingItem[] = filtered
      .slice(startIdx, startIdx + pageSize)
      .map((b) => ({
        ...b,
        resolvedNotification: resolveBookingNotification(b, snapshot.latestEventsByBooking),
        resolvedEmailNotification: resolveBookingClientEmailNotification(
          b,
          snapshot.latestClientEmailByBooking
        ),
      }));

    return {
      ok: true,
      items,
      page,
      pageSize,
      totalFiltered,
      totalAll: snapshot.bookings.length,
      totalNewAll: snapshot.bookings.filter((b) => b.status === 'novo').length,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    };
  }

  async getBookingDetailsWithHistory(
    adminIdToken: string,
    bookingId: string,
    forceRefresh = false
  ): Promise<{
    ok: boolean;
    statusCode: number;
    booking?: PaginatedBookingItem;
    history?: BookingHistoryRecord[];
    queueJobs?: AdminQueueJobSummary[];
    error?: string;
  }> {
    if (!/^BG-[A-Z0-9]{6}$/.test(bookingId)) {
      return { ok: false, statusCode: 400, error: 'Neispravna šifra rezervacije.' };
    }

    const [snapshot, allHistory, queueJobs] = await Promise.all([
      this.loadCompleteBookingsSnapshot(adminIdToken, forceRefresh),
      this.loadCompleteHistory(adminIdToken, forceRefresh),
      this.firestoreStore.listNotificationQueueJobsAsServer(bookingId).catch(() => []),
    ]);

    const found = snapshot.bookings.find((b) => b.bookingId === bookingId);
    if (!found) {
      return { ok: false, statusCode: 404, error: 'Rezervacija nije pronađena.' };
    }

    const history = allHistory
      .filter((h) => h.bookingId === bookingId)
      .sort((a, b) => (b.changedAt || '').localeCompare(a.changedAt || ''));

    return {
      ok: true,
      statusCode: 200,
      booking: {
        ...found,
        resolvedNotification: resolveBookingNotification(found, snapshot.latestEventsByBooking),
        resolvedEmailNotification: resolveBookingClientEmailNotification(
          found,
          snapshot.latestClientEmailByBooking
        ),
      },
      history,
      queueJobs,
    };
  }

  async listClientsPaginated(
    adminIdToken: string,
    params: {
      page?: number;
      pageSize?: number;
      query?: string;
      sortBy?: string;
      forceRefresh?: boolean;
    } = {}
  ): Promise<{
    ok: true;
    items: ClientProfile[];
    page: number;
    pageSize: number;
    totalFiltered: number;
    totalAllClients: number;
    repeatClientsCount: number;
    filteredRealizedRevenueRsd: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  }> {
    const snapshot = await this.loadCompleteBookingsSnapshot(
      adminIdToken,
      Boolean(params.forceRefresh)
    );

    const allClients = buildClientDirectory(snapshot.bookings);
    const filtered = filterClientDirectory(
      allClients,
      params.query || '',
      parseClientSort(params.sortBy)
    );

    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 25)));
    const totalFiltered = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const page = Math.max(1, Math.min(totalPages, Math.floor(Number(params.page) || 1)));
    const startIdx = (page - 1) * pageSize;

    const filteredRealizedRevenueRsd = filtered.reduce(
      (sum, c) => sum + c.realizedRevenueRsd,
      0
    );

    return {
      ok: true,
      items: filtered.slice(startIdx, startIdx + pageSize),
      page,
      pageSize,
      totalFiltered,
      totalAllClients: allClients.length,
      repeatClientsCount: allClients.filter((c) => c.totalBookings >= 2).length,
      filteredRealizedRevenueRsd,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    };
  }

  async listNotificationsPaginated(
    adminIdToken: string,
    params: {
      page?: number;
      pageSize?: number;
      filter?: string;
      query?: string;
      forceRefresh?: boolean;
    } = {}
  ): Promise<{
    ok: true;
    summary: { sent: number; pending: number; failed: number };
    queueSummary: {
      pending: number;
      processing: number;
      sent: number;
      retry: number;
      failed: number;
      deadLetter: number;
      total: number;
    };
    items: Array<{
      booking: AdminBookingRecord;
      meta: ResolvedNotificationMeta;
      queueJobs: AdminQueueJobSummary[];
    }>;
    page: number;
    pageSize: number;
    totalFiltered: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  }> {
    const [snapshot, allQueueJobs] = await Promise.all([
      this.loadCompleteBookingsSnapshot(adminIdToken, Boolean(params.forceRefresh)),
      this.firestoreStore.listNotificationQueueJobsAsServer().catch(() => []),
    ]);

    const queueSummary = {
      pending: 0,
      processing: 0,
      sent: 0,
      retry: 0,
      failed: 0,
      deadLetter: 0,
      total: allQueueJobs.length,
    };
    const jobsByBooking = new Map<string, AdminQueueJobSummary[]>();
    for (const qJob of allQueueJobs) {
      if (qJob.status === 'pending') queueSummary.pending += 1;
      else if (qJob.status === 'processing') queueSummary.processing += 1;
      else if (qJob.status === 'sent') queueSummary.sent += 1;
      else if (qJob.status === 'retry') queueSummary.retry += 1;
      else if (qJob.status === 'failed') queueSummary.failed += 1;
      else if (qJob.status === 'dead_letter') queueSummary.deadLetter += 1;

      const list = jobsByBooking.get(qJob.bookingId) || [];
      list.push(qJob);
      jobsByBooking.set(qJob.bookingId, list);
    }

    let sent = 0;
    let pending = 0;
    let failed = 0;
    const sortedBookings = filterAndSortBookings(
      snapshot.bookings,
      {
        query: '',
        status: 'all',
        notificationStatus: 'all',
        dateFrom: '',
        dateTo: '',
        sortBy: 'date_desc',
      },
      snapshot.latestEventsByBooking
    );

    const rows = sortedBookings.map((b) => {
      const meta = resolveBookingNotification(b, snapshot.latestEventsByBooking);
      const queueJobs = jobsByBooking.get(b.bookingId) || [];
      if (meta.status === 'notification_sent') sent += 1;
      else if (meta.status === 'notification_failed') failed += 1;
      else pending += 1;
      return { booking: b, meta, queueJobs };
    });

    const filterMode = params.filter || 'all';
    const q = (params.query || '').trim().toLowerCase();

    const filtered = rows.filter(({ booking, meta, queueJobs }) => {
      if (filterMode === 'failed') {
        const hasFailedJob = queueJobs.some(
          (j) => j.status === 'failed' || j.status === 'dead_letter'
        );
        if (meta.status !== 'notification_failed' && !hasFailedJob) return false;
      } else if (filterMode === 'retry') {
        if (!queueJobs.some((j) => j.status === 'retry' || j.status === 'processing')) return false;
      } else if (filterMode === 'dead_letter') {
        if (!queueJobs.some((j) => j.status === 'dead_letter')) return false;
      } else if (filterMode === 'sent') {
        if (meta.status !== 'notification_sent') return false;
      } else if (filterMode === 'pending') {
        const hasPendingJob = queueJobs.some(
          (j) => j.status === 'pending' || j.status === 'processing' || j.status === 'retry'
        );
        if (
          meta.status !== 'notification_pending' &&
          meta.status !== 'received' &&
          !hasPendingJob
        ) {
          return false;
        }
      }
      if (q) {
        const jobErrors = queueJobs.map((j) => `${j.jobId} ${j.lastError} ${j.status}`).join(' ');
        const hay = `${booking.bookingId} ${booking.firstName} ${booking.lastName} ${booking.phone} ${meta.error} ${jobErrors}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 25)));
    const totalFiltered = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const page = Math.max(1, Math.min(totalPages, Math.floor(Number(params.page) || 1)));
    const startIdx = (page - 1) * pageSize;

    return {
      ok: true,
      summary: { sent, pending, failed },
      queueSummary,
      items: filtered.slice(startIdx, startIdx + pageSize),
      page,
      pageSize,
      totalFiltered,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    };
  }

  /**
   * Generates a complete CSV (UTF-8 BOM) or real XLSX (OOXML via ExcelJS) export
   * covering 100% of matching bookings/clients across the entire database.
   */
  async exportReport(
    adminIdToken: string,
    params: {
      report: string;
      format: string;
      period?: string;
      from?: string;
      to?: string;
      timeZone?: string;
      query?: string;
      status?: string;
      notificationStatus?: string;
      dateFrom?: string;
      dateTo?: string;
      sortBy?: string;
      clientQuery?: string;
      clientSort?: string;
      now?: Date;
    }
  ): Promise<{
    ok: boolean;
    statusCode: number;
    contentType?: string;
    filename?: string;
    body?: Buffer;
    error?: string;
  }> {
    const report = params.report;
    const format = params.format === 'xlsx' ? 'xlsx' : params.format === 'csv' ? 'csv' : '';
    if (!format) {
      return { ok: false, statusCode: 400, error: 'Podržani formati izvoza su csv i xlsx.' };
    }
    if (!['bookings', 'realized', 'cancelled', 'revenue', 'clients'].includes(report)) {
      return { ok: false, statusCode: 400, error: 'Nepoznat tip izveštaja.' };
    }

    const tz = resolveSafeTimeZone(params.timeZone || DEFAULT_ADMIN_TIMEZONE);
    const nowDate = params.now ?? new Date();
    const todayStamp = formatDayString(nowDate, tz);
    const snapshot = await this.loadCompleteBookingsSnapshot(adminIdToken, false);

    // Scope bookings either by explicit table filters (when passed) or by period preset
    const hasExplicitTableFilters = Boolean(
      params.query ||
        (params.status && params.status !== 'all') ||
        (params.notificationStatus && params.notificationStatus !== 'all') ||
        params.dateFrom ||
        params.dateTo
    );

    const getPeriodScopedBookings = (): AdminBookingRecord[] => {
      if (hasExplicitTableFilters && report === 'bookings') {
        const validStatuses = ['novo', 'potvrdjeno', 'u_realizaciji', 'zavrseno', 'otkazano'];
        const validNotifs = [
          'received',
          'notification_pending',
          'notification_sent',
          'notification_failed',
        ];
        return filterAndSortBookings(
          snapshot.bookings,
          {
            query: params.query || '',
            status: validStatuses.includes(params.status || '')
              ? (params.status as BookingStatus)
              : 'all',
            notificationStatus: validNotifs.includes(params.notificationStatus || '')
              ? (params.notificationStatus as NotificationStatus)
              : 'all',
            dateFrom: params.dateFrom || '',
            dateTo: params.dateTo || '',
            sortBy: parseBookingSort(params.sortBy),
          },
          snapshot.latestEventsByBooking
        );
      }

      const period = parsePeriodPreset(params.period || 'all');
      const { startDay, endDay } = resolvePeriodBounds(
        period,
        nowDate,
        params.from || '',
        params.to || '',
        tz
      );
      const inPeriod = snapshot.bookings.filter((b) =>
        isDayInRange(getBookingEffectiveDay(b), startDay, endDay)
      );
      return filterAndSortBookings(
        inPeriod,
        {
          query: '',
          status: 'all',
          notificationStatus: 'all',
          dateFrom: '',
          dateTo: '',
          sortBy: parseBookingSort(params.sortBy),
        },
        snapshot.latestEventsByBooking
      );
    };

    if (report === 'clients') {
      const allClients = buildClientDirectory(snapshot.bookings);
      const filteredClients = filterClientDirectory(
        allClients,
        params.clientQuery || '',
        parseClientSort(params.clientSort)
      );
      const table = buildClientsReportTable(filteredClients);
      if (format === 'csv') {
        return {
          ok: true,
          statusCode: 200,
          contentType: 'text/csv; charset=utf-8',
          filename: `bookandgo-klijenti-${todayStamp}.csv`,
          body: Buffer.from(toCsvContent(table.headers, table.rows), 'utf-8'),
        };
      }
      const xlsxBuf = await buildXlsxWorkbookBuffer([
        { name: 'Evidencija klijenata', headers: table.headers, rows: table.rows },
      ]);
      return {
        ok: true,
        statusCode: 200,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filename: `bookandgo-klijenti-${todayStamp}.xlsx`,
        body: xlsxBuf,
      };
    }

    const scopedBookings = getPeriodScopedBookings();

    if (report === 'revenue') {
      const rev = buildRevenueReports(scopedBookings, tz);
      if (format === 'csv') {
        const combinedHeaders = ['Tip pregleda', ...rev.daily.headers];
        const combinedRows: Array<Array<string | number>> = [
          ...rev.monthly.rows.map((r) => ['Mesečni pregled', ...r]),
          ...rev.daily.rows.map((r) => ['Dnevni pregled', ...r]),
        ];
        return {
          ok: true,
          statusCode: 200,
          contentType: 'text/csv; charset=utf-8',
          filename: `bookandgo-prihodi-${todayStamp}.csv`,
          body: Buffer.from(toCsvContent(combinedHeaders, combinedRows), 'utf-8'),
        };
      }
      const xlsxBuf = await buildXlsxWorkbookBuffer([
        { name: 'Prihodi po mesecima', headers: rev.monthly.headers, rows: rev.monthly.rows },
        { name: 'Prihodi po danima', headers: rev.daily.headers, rows: rev.daily.rows },
      ]);
      return {
        ok: true,
        statusCode: 200,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filename: `bookandgo-prihodi-${todayStamp}.xlsx`,
        body: xlsxBuf,
      };
    }

    const finalBookings =
      report === 'realized'
        ? scopedBookings.filter((b) => b.status === 'zavrseno')
        : report === 'cancelled'
        ? scopedBookings.filter((b) => b.status === 'otkazano')
        : scopedBookings;

    const table = buildBookingsReportTable(finalBookings, snapshot.latestEventsByBooking);
    const metaMap: Record<'bookings' | 'realized' | 'cancelled', { prefix: string; sheet: string }> = {
      bookings: { prefix: 'bookandgo-rezervacije', sheet: 'Rezervacije' },
      realized: { prefix: 'bookandgo-realizovani-transferi', sheet: 'Realizovani transferi' },
      cancelled: { prefix: 'bookandgo-otkazane-rezervacije', sheet: 'Otkazane rezervacije' },
    };
    const meta = metaMap[report as 'bookings' | 'realized' | 'cancelled'];

    if (format === 'csv') {
      return {
        ok: true,
        statusCode: 200,
        contentType: 'text/csv; charset=utf-8',
        filename: `${meta.prefix}-${todayStamp}.csv`,
        body: Buffer.from(toCsvContent(table.headers, table.rows), 'utf-8'),
      };
    }

    const xlsxBuf = await buildXlsxWorkbookBuffer([
      { name: meta.sheet, headers: table.headers, rows: table.rows },
    ]);
    return {
      ok: true,
      statusCode: 200,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: `${meta.prefix}-${todayStamp}.xlsx`,
      body: xlsxBuf,
    };
  }
}
