import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpDown,
  BarChart3,
  Bell,
  Calendar,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  Filter,
  Globe,
  LogOut,
  MapPin,
  MousePointerClick,
  Phone,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  GoogleAuthProvider,
  User,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import { auth, getAppCheckHeader } from '../firebase';
import type { BookingStatus, NotificationStatus } from '../utils/analytics';
import {
  BUSINESS_STATUS_LABELS,
  BUSINESS_STATUS_OPTIONS,
  DEFAULT_ADMIN_TIMEZONE,
  NOTIFICATION_CHANNEL_LABELS,
  NOTIFICATION_STATUS_LABELS,
  QUEUE_JOB_LAST_RESULT_LABELS,
  QUEUE_JOB_MESSAGE_TYPE_LABELS,
  QUEUE_JOB_STATUS_LABELS,
  formatAdminDistanceKm,
  triggerBlobDownload,
  type AdminBookingRecord,
  type BookingHistoryRecord,
  type BookingSortOption,
  type ClientProfile,
  type ClientSortOption,
  type DashboardMetrics,
  type DashboardPeriodPreset,
  type QueueJobStatus,
  type QueueJobSummaryRecord,
  type ResolvedEmailNotificationMeta,
  type ResolvedNotificationMeta,
} from '../utils/adminAnalytics';
import { BookingDetailsModal } from './admin/BookingDetailsModal';

type AdminTab = 'overview' | 'bookings' | 'clients' | 'notifications' | 'reports';

interface PaginatedBookingItem extends AdminBookingRecord {
  resolvedNotification: ResolvedNotificationMeta;
  resolvedEmailNotification?: ResolvedEmailNotificationMeta;
}

interface TrafficStats {
  totalPageviews: number;
  uniqueSessions: number;
  calcCount: number;
  contactClicksCount: number;
  sources: Record<'direct' | 'google' | 'instagram' | 'facebook' | 'other', number>;
  langs: Record<'sr' | 'en' | 'ru', number>;
  contactBreakdown: Record<string, number>;
}

interface DashboardPayload {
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
  trafficStats: TrafficStats;
}

interface BookingsPagePayload {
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
}

interface ClientsPagePayload {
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
}

interface NotificationsPagePayload {
  ok: true;
  summary: { sent: number; pending: number; failed: number };
  queueSummary?: {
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
    queueJobs?: QueueJobSummaryRecord[];
  }>;
  page: number;
  pageSize: number;
  totalFiltered: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

const STATUS_BADGE_CLASSES: Record<BookingStatus, string> = {
  novo: 'bg-amber-50 text-amber-800 border-amber-200',
  potvrdjeno: 'bg-sky-50 text-sky-800 border-sky-200',
  u_realizaciji: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  zavrseno: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  otkazano: 'bg-rose-50 text-rose-800 border-rose-200',
};

const NOTIF_BADGE_CLASSES: Record<NotificationStatus, string> = {
  received: 'bg-slate-100 text-slate-700 border-slate-200',
  notification_pending: 'bg-amber-50 text-amber-800 border-amber-200',
  notification_sent: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  notification_failed: 'bg-rose-50 text-rose-700 border-rose-200',
};

const QUEUE_STATUS_BADGE_CLASSES: Record<QueueJobStatus, string> = {
  pending: 'bg-slate-100 text-slate-700 border-slate-200',
  processing: 'bg-sky-50 text-sky-800 border-sky-200',
  sent: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  retry: 'bg-amber-50 text-amber-800 border-amber-200',
  failed: 'bg-rose-50 text-rose-700 border-rose-200',
  dead_letter: 'bg-rose-100 text-rose-900 border-rose-300',
};

const SOURCE_LABELS: Record<'direct' | 'google' | 'instagram' | 'facebook' | 'other', string> = {
  direct: 'Direktno',
  google: 'Google pretraga',
  instagram: 'Instagram',
  facebook: 'Facebook',
  other: 'Ostalo',
};

const PERIOD_LABELS: Record<DashboardPeriodPreset, string> = {
  today: 'Danas',
  week: 'Tekuća nedelja',
  month: 'Tekući mesec',
  '30d': 'Poslednjih 30 dana',
  all: 'Sve vreme',
  custom: 'Prilagođeni period',
};

const PAGE_SIZE = 25;

function formatIsoTime(iso?: string): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleString('sr-RS', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function extractFilenameFromHeader(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = header.match(/filename="?([^";]+)"?/i);
  return match && match[1] ? match[1].trim() : fallback;
}

interface PaginationBarProps {
  page: number;
  totalPages: number;
  pageSize: number;
  totalItems: number;
  loading?: boolean;
  onPageChange: (nextPage: number) => void;
}

const PaginationBar: React.FC<PaginationBarProps> = ({
  page,
  totalPages,
  pageSize,
  totalItems,
  loading = false,
  onPageChange,
}) => {
  if (totalItems === 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(totalItems, page * pageSize);

  return (
    <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
      <p className="text-slate-600">
        Prikazano <strong className="text-slate-900">{from}–{to}</strong> od{' '}
        <strong className="text-slate-900">{totalItems.toLocaleString('sr-RS')}</strong> zapisa
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={loading || page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold disabled:opacity-45 cursor-pointer"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          Prethodna
        </button>
        <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 font-bold">
          Strana {page} / {totalPages}
        </span>
        <button
          type="button"
          disabled={loading || page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold disabled:opacity-45 cursor-pointer"
        >
          Sledeća
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export const AdminPanel: React.FC<{ onExit: () => void }> = ({ onExit }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminRole, setAdminRole] = useState<'owner' | 'admin' | null>(null);
  const [checkingAdmin, setCheckingAdmin] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [period, setPeriod] = useState<DashboardPeriodPreset>('month');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  // Server-backed datasets (zero 500-booking truncation)
  const [dashboardData, setDashboardData] = useState<DashboardPayload | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(false);

  const [bookingsPageData, setBookingsPageData] = useState<BookingsPagePayload | null>(null);
  const [loadingBookings, setLoadingBookings] = useState(false);
  const [bookingsPage, setBookingsPage] = useState(1);

  const [clientsPageData, setClientsPageData] = useState<ClientsPagePayload | null>(null);
  const [loadingClients, setLoadingClients] = useState(false);
  const [clientsPage, setClientsPage] = useState(1);

  const [notifsPageData, setNotifsPageData] = useState<NotificationsPagePayload | null>(null);
  const [loadingNotifs, setLoadingNotifs] = useState(false);
  const [notifsPage, setNotifsPage] = useState(1);

  const [dataError, setDataError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const forceRefreshNextRef = useRef(false);

  // Bookings filters & sorting (debounced search)
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | BookingStatus>('all');
  const [notifFilter, setNotifFilter] = useState<'all' | NotificationStatus>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<BookingSortOption>('date_desc');

  // Clients directory filters (debounced search)
  const [clientQuery, setClientQuery] = useState('');
  const [debouncedClientQuery, setDebouncedClientQuery] = useState('');
  const [clientSort, setClientSort] = useState<ClientSortOption>('last_booking_desc');
  const [expandedClientKey, setExpandedClientKey] = useState<string | null>(null);

  // Notifications tab filter (debounced search)
  const [notifTabFilter, setNotifTabFilter] = useState<
    'all' | 'failed' | 'retry' | 'dead_letter' | 'pending' | 'sent'
  >('all');
  const [notifTabQuery, setNotifTabQuery] = useState('');
  const [debouncedNotifQuery, setDebouncedNotifQuery] = useState('');

  // Details modal & action feedback
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(null);
  const [selectedBookingDetail, setSelectedBookingDetail] = useState<PaginatedBookingItem | null>(
    null
  );
  const [selectedBookingHistory, setSelectedBookingHistory] = useState<BookingHistoryRecord[]>([]);
  const [selectedBookingQueueJobs, setSelectedBookingQueueJobs] = useState<QueueJobSummaryRecord[]>(
    []
  );
  const [loadingBookingDetail, setLoadingBookingDetail] = useState(false);
  const [modalFocusCancel, setModalFocusCancel] = useState(false);

  const [savingBookingId, setSavingBookingId] = useState<string | null>(null);
  const [resendingBookingId, setResendingBookingId] = useState<string | null>(null);
  const [resendingEmailBookingId, setResendingEmailBookingId] = useState<string | null>(null);
  const [resendingJobId, setResendingJobId] = useState<string | null>(null);
  const [processingQueue, setProcessingQueue] = useState(false);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Debounce text search inputs (250ms) and reset pagination to page 1
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
      setBookingsPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchQuery]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedClientQuery(clientQuery);
      setClientsPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [clientQuery]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedNotifQuery(notifTabQuery);
      setNotifsPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [notifTabQuery]);

  const authorizedFetch = useCallback(
    async (url: string, init: RequestInit = {}): Promise<Response> => {
      if (!user) throw new Error('Niste prijavljeni.');
      const [idToken, appCheckHeaders] = await Promise.all([
        user.getIdToken(),
        getAppCheckHeader(),
      ]);
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${idToken}`);
      headers.set('X-Requested-With', 'BookAndGo-Admin');
      for (const [k, v] of Object.entries(appCheckHeaders)) {
        headers.set(k, v);
      }
      return fetch(url, { ...init, headers });
    },
    [user]
  );

  // 1. Auth & Server-Verified Admin Session
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthError(null);
      if (!nextUser) {
        setIsAdmin(false);
        setAdminRole(null);
        setDashboardData(null);
        setBookingsPageData(null);
        setClientsPageData(null);
        setNotifsPageData(null);
        setAuthReady(true);
        return;
      }

      setCheckingAdmin(true);
      try {
        const idToken = await nextUser.getIdToken();
        const res = await fetch('/api/admin/session', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'X-Requested-With': 'BookAndGo-Admin',
          },
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          isAdmin?: boolean;
          role?: 'owner' | 'admin';
          error?: string;
        };
        if (res.ok && data.ok && data.isAdmin) {
          setIsAdmin(true);
          setAdminRole(data.role || 'admin');
        } else {
          setIsAdmin(false);
          setAdminRole(null);
          if (data.error) setAuthError(data.error);
        }
      } catch {
        setIsAdmin(false);
        setAdminRole(null);
        setAuthError('Nije moguće proveriti administratorsku sesiju na serveru.');
      } finally {
        setCheckingAdmin(false);
        setAuthReady(true);
      }
    });
    return () => unsub();
  }, []);

  // 2. Load Complete Dashboard Aggregations (All Bookings, Belgrade Timezone)
  useEffect(() => {
    if (!authReady || !user || !isAdmin) return;
    let cancelled = false;

    const loadDashboard = async () => {
      setLoadingDashboard(true);
      setDataError(null);
      try {
        const qs = new URLSearchParams({
          period,
          tz: DEFAULT_ADMIN_TIMEZONE,
        });
        if (period === 'custom') {
          if (customFrom) qs.set('from', customFrom);
          if (customTo) qs.set('to', customTo);
        }
        if (forceRefreshNextRef.current) {
          qs.set('refresh', '1');
        }

        const res = await authorizedFetch(`/api/admin/dashboard?${qs.toString()}`);
        const data = (await res.json().catch(() => ({}))) as Partial<DashboardPayload> & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok || !data.ok) {
          setDataError(data.error || 'Nije moguće učitati kontrolnu tablu sa servera.');
          return;
        }
        setDashboardData(data as DashboardPayload);
      } catch {
        if (!cancelled) {
          setDataError('Mrežna greška pri učitavanju kontrolne table.');
        }
      } finally {
        if (!cancelled) setLoadingDashboard(false);
      }
    };

    void loadDashboard();
    return () => {
      cancelled = true;
    };
  }, [authReady, user, isAdmin, period, customFrom, customTo, refreshTick, authorizedFetch]);

  // 3. Load Paginated Bookings (Server-Side Search, Filter, Sort & Pagination)
  useEffect(() => {
    if (!authReady || !user || !isAdmin || activeTab !== 'bookings') return;
    let cancelled = false;

    const loadBookings = async () => {
      setLoadingBookings(true);
      setDataError(null);
      try {
        const qs = new URLSearchParams({
          page: String(bookingsPage),
          pageSize: String(PAGE_SIZE),
          status: statusFilter,
          notificationStatus: notifFilter,
          sortBy,
        });
        if (debouncedSearchQuery.trim()) qs.set('q', debouncedSearchQuery.trim());
        if (dateFrom) qs.set('dateFrom', dateFrom);
        if (dateTo) qs.set('dateTo', dateTo);
        if (forceRefreshNextRef.current) {
          qs.set('refresh', '1');
        }

        const res = await authorizedFetch(`/api/admin/bookings?${qs.toString()}`);
        const data = (await res.json().catch(() => ({}))) as Partial<BookingsPagePayload> & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok || !data.ok) {
          setDataError(data.error || 'Nije moguće učitati listu rezervacija.');
          return;
        }
        setBookingsPageData(data as BookingsPagePayload);
        if (typeof data.page === 'number' && data.page !== bookingsPage) {
          setBookingsPage(data.page);
        }
      } catch {
        if (!cancelled) {
          setDataError('Mrežna greška pri učitavanju rezervacija.');
        }
      } finally {
        if (!cancelled) setLoadingBookings(false);
      }
    };

    void loadBookings();
    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    user,
    isAdmin,
    activeTab,
    bookingsPage,
    debouncedSearchQuery,
    statusFilter,
    notifFilter,
    dateFrom,
    dateTo,
    sortBy,
    refreshTick,
    authorizedFetch,
  ]);

  // 4. Load Complete Paginated CRM Clients (Merged Across ALL Bookings)
  useEffect(() => {
    if (!authReady || !user || !isAdmin || activeTab !== 'clients') return;
    let cancelled = false;

    const loadClients = async () => {
      setLoadingClients(true);
      setDataError(null);
      try {
        const qs = new URLSearchParams({
          page: String(clientsPage),
          pageSize: String(PAGE_SIZE),
          sortBy: clientSort,
        });
        if (debouncedClientQuery.trim()) qs.set('q', debouncedClientQuery.trim());
        if (forceRefreshNextRef.current) qs.set('refresh', '1');

        const res = await authorizedFetch(`/api/admin/clients?${qs.toString()}`);
        const data = (await res.json().catch(() => ({}))) as Partial<ClientsPagePayload> & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok || !data.ok) {
          setDataError(data.error || 'Nije moguće učitati evidenciju klijenata.');
          return;
        }
        setClientsPageData(data as ClientsPagePayload);
        if (typeof data.page === 'number' && data.page !== clientsPage) {
          setClientsPage(data.page);
        }
      } catch {
        if (!cancelled) {
          setDataError('Mrežna greška pri učitavanju evidencije klijenata.');
        }
      } finally {
        if (!cancelled) setLoadingClients(false);
      }
    };

    void loadClients();
    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    user,
    isAdmin,
    activeTab,
    clientsPage,
    debouncedClientQuery,
    clientSort,
    refreshTick,
    authorizedFetch,
  ]);

  // 5. Load Paginated Notifications Control
  useEffect(() => {
    if (!authReady || !user || !isAdmin || activeTab !== 'notifications') return;
    let cancelled = false;

    const loadNotifications = async () => {
      setLoadingNotifs(true);
      setDataError(null);
      try {
        const qs = new URLSearchParams({
          page: String(notifsPage),
          pageSize: String(PAGE_SIZE),
          filter: notifTabFilter,
        });
        if (debouncedNotifQuery.trim()) qs.set('q', debouncedNotifQuery.trim());
        if (forceRefreshNextRef.current) qs.set('refresh', '1');

        const res = await authorizedFetch(`/api/admin/notifications?${qs.toString()}`);
        const data = (await res.json().catch(() => ({}))) as Partial<NotificationsPagePayload> & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok || !data.ok) {
          setDataError(data.error || 'Nije moguće učitati status obaveštenja.');
          return;
        }
        setNotifsPageData(data as NotificationsPagePayload);
        if (typeof data.page === 'number' && data.page !== notifsPage) {
          setNotifsPage(data.page);
        }
      } catch {
        if (!cancelled) {
          setDataError('Mrežna greška pri učitavanju obaveštenja.');
        }
      } finally {
        if (!cancelled) setLoadingNotifs(false);
      }
    };

    void loadNotifications();
    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    user,
    isAdmin,
    activeTab,
    notifsPage,
    notifTabFilter,
    debouncedNotifQuery,
    refreshTick,
    authorizedFetch,
  ]);

  // Clear one-shot force-refresh flag once current render cycle's effects are queued
  useEffect(() => {
    if (forceRefreshNextRef.current) {
      forceRefreshNextRef.current = false;
    }
  }, [refreshTick]);

  // 6. Fetch Full Booking Details + Complete Immutable History when Modal Opens
  const loadBookingModalDetail = useCallback(
    async (bookingId: string, forceRefresh = false) => {
      setLoadingBookingDetail(true);
      try {
        const qs = forceRefresh ? '?refresh=1' : '';
        const res = await authorizedFetch(
          `/api/admin/bookings/${encodeURIComponent(bookingId)}/history${qs}`
        );
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          booking?: PaginatedBookingItem;
          history?: BookingHistoryRecord[];
          queueJobs?: QueueJobSummaryRecord[];
          error?: string;
        };
        if (res.ok && data.ok && data.booking) {
          setSelectedBookingDetail(data.booking);
          setSelectedBookingHistory(Array.isArray(data.history) ? data.history : []);
          setSelectedBookingQueueJobs(Array.isArray(data.queueJobs) ? data.queueJobs : []);
        } else if (data.error) {
          setActionBanner({ type: 'error', text: data.error });
        }
      } catch {
        setActionBanner({
          type: 'error',
          text: 'Nije moguće učitati kompletnu istoriju rezervacije.',
        });
      } finally {
        setLoadingBookingDetail(false);
      }
    },
    [authorizedFetch]
  );

  const openBookingModal = useCallback(
    (bookingId: string, focusCancel = false, preview?: PaginatedBookingItem) => {
      setSelectedBookingId(bookingId);
      setModalFocusCancel(focusCancel);
      setSelectedBookingHistory([]);
      setSelectedBookingQueueJobs([]);
      if (preview) {
        setSelectedBookingDetail(preview);
      } else {
        const fromBookings = bookingsPageData?.items.find((b) => b.bookingId === bookingId);
        const fromRecent = dashboardData?.recentBookings.find((b) => b.bookingId === bookingId);
        setSelectedBookingDetail(fromBookings || fromRecent || null);
      }
      void loadBookingModalDetail(bookingId, false);
    },
    [bookingsPageData, dashboardData, loadBookingModalDetail]
  );

  const triggerManualRefresh = () => {
    forceRefreshNextRef.current = true;
    setRefreshTick((t) => t + 1);
  };

  // 7. Server-Authorized Admin Actions
  const handleSignIn = async () => {
    setAuthError(null);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);
    } catch {
      setAuthError('Prijava nije uspela ili je prozor zatvoren. Pokušajte ponovo.');
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  const handleServerUpdateBooking = async (
    bookingId: string,
    payload: {
      status?: BookingStatus;
      internalNotes?: string;
      cancellationReason?: string;
    }
  ): Promise<boolean> => {
    if (!user) return false;
    setSavingBookingId(bookingId);
    setActionBanner(null);

    try {
      const res = await authorizedFetch(`/api/admin/bookings/${encodeURIComponent(bookingId)}/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setActionBanner({
          type: 'error',
          text: data.error || `Izmena za ${bookingId} nije sačuvana.`,
        });
        return false;
      }

      setActionBanner({
        type: 'success',
        text: `Izmena za rezervaciju ${bookingId} je sačuvana i zabeležena u istoriji promena.`,
      });
      forceRefreshNextRef.current = true;
      setRefreshTick((t) => t + 1);
      if (selectedBookingId === bookingId) {
        void loadBookingModalDetail(bookingId, true);
      }
      return true;
    } catch {
      setActionBanner({
        type: 'error',
        text: 'Mrežna greška prilikom čuvanja izmene rezervacije.',
      });
      return false;
    } finally {
      setSavingBookingId(null);
    }
  };

  const handleResendNotification = async (bookingId: string) => {
    if (!user) return;
    setResendingBookingId(bookingId);
    setActionBanner(null);

    try {
      const res = await authorizedFetch(`/api/admin/bookings/${encodeURIComponent(bookingId)}/resend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        notificationStatus?: string;
        notificationChannel?: string;
        notificationError?: string;
        error?: string;
      };

      if (res.ok && data.ok && data.notificationStatus === 'notification_sent') {
        const ch = data.notificationChannel
          ? NOTIFICATION_CHANNEL_LABELS[data.notificationChannel] || data.notificationChannel
          : 'primarni kanal';
        setActionBanner({
          type: 'success',
          text: `Obaveštenje za ${bookingId} uspešno ponovo poslato (${ch}).`,
        });
      } else {
        setActionBanner({
          type: 'error',
          text:
            data.notificationError ||
            data.error ||
            `Ponovno slanje za ${bookingId} nije uspelo. Rezervacija ostaje sačuvana.`,
        });
      }

      forceRefreshNextRef.current = true;
      setRefreshTick((t) => t + 1);
      if (selectedBookingId === bookingId) {
        void loadBookingModalDetail(bookingId, true);
      }
    } catch {
      setActionBanner({
        type: 'error',
        text: 'Greška u konekciji pri ponovnom slanju obaveštenja.',
      });
    } finally {
      setResendingBookingId(null);
    }
  };

  const handleResendClientEmail = async (bookingId: string) => {
    if (!user) return;
    setResendingEmailBookingId(bookingId);
    setActionBanner(null);

    try {
      const res = await authorizedFetch(
        `/api/admin/bookings/${encodeURIComponent(bookingId)}/resend-email`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        customerEmail?: string;
        emailStatus?: string;
        emailError?: string;
        error?: string;
      };

      if (res.ok && data.ok && data.emailStatus === 'notification_sent') {
        setActionBanner({
          type: 'success',
          text: `E-mail potvrda za ${bookingId} uspešno ponovo poslata na ${data.customerEmail || 'klijenta'}.`,
        });
      } else {
        setActionBanner({
          type: 'error',
          text:
            data.emailError ||
            data.error ||
            `Ponovno slanje e-mail potvrde za ${bookingId} nije uspelo.`,
        });
      }

      forceRefreshNextRef.current = true;
      setRefreshTick((t) => t + 1);
      if (selectedBookingId === bookingId) {
        void loadBookingModalDetail(bookingId, true);
      }
    } catch {
      setActionBanner({
        type: 'error',
        text: 'Greška u konekciji pri ponovnom slanju e-mail potvrde klijentu.',
      });
    } finally {
      setResendingEmailBookingId(null);
    }
  };

  const handleResendQueueJob = async (jobId: string, bookingId?: string) => {
    if (!user) return;
    setResendingJobId(jobId);
    setActionBanner(null);

    try {
      const res = await authorizedFetch(
        `/api/admin/notifications/jobs/${encodeURIComponent(jobId)}/resend`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        bookingId?: string;
        error?: string;
      };

      if (res.ok && data.ok) {
        setActionBanner({
          type: 'success',
          text: `Zadatak obaveštavanja ${jobId} je uspešno ponovo poslat.`,
        });
      } else {
        setActionBanner({
          type: 'error',
          text:
            data.error ||
            `Ponovno slanje zadatka ${jobId} nije uspelo. Rezervacija ostaje sačuvana.`,
        });
      }

      forceRefreshNextRef.current = true;
      setRefreshTick((t) => t + 1);
      const targetBooking = bookingId || data.bookingId;
      if (selectedBookingId && targetBooking && selectedBookingId === targetBooking) {
        void loadBookingModalDetail(targetBooking, true);
      }
    } catch {
      setActionBanner({
        type: 'error',
        text: 'Greška u konekciji pri ponovnom slanju zadatka obaveštavanja.',
      });
    } finally {
      setResendingJobId(null);
    }
  };

  const handleProcessDueQueue = async () => {
    if (!user) return;
    setProcessingQueue(true);
    setActionBanner(null);
    try {
      const res = await authorizedFetch('/api/admin/notifications/process-queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        processedCount?: number;
        error?: string;
      };
      if (res.ok && data.ok) {
        const count = data.processedCount ?? 0;
        setActionBanner({
          type: 'success',
          text:
            count > 0
              ? `Obrađeno je ${count} zadataka obaveštavanja koji su čekali ponovni pokušaj.`
              : 'Trenutno nema zadataka koji su dospeli za ponovno slanje.',
        });
        forceRefreshNextRef.current = true;
        setRefreshTick((t) => t + 1);
      } else {
        setActionBanner({
          type: 'error',
          text: data.error || 'Nije moguće pokrenuti obradu reda obaveštenja.',
        });
      }
    } catch {
      setActionBanner({
        type: 'error',
        text: 'Greška u konekciji pri obradi reda obaveštenja.',
      });
    } finally {
      setProcessingQueue(false);
    }
  };

  // 8. Complete Server-Side Export (UTF-8 BOM CSV + Real Excel OOXML .xlsx)
  const downloadServerReport = async (
    key: string,
    params: Record<string, string | undefined>,
    fallbackFilename: string
  ) => {
    if (!user) return;
    setExportingKey(key);
    setActionBanner(null);
    try {
      const qs = new URLSearchParams();
      qs.set('tz', DEFAULT_ADMIN_TIMEZONE);
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '') {
          qs.set(k, v);
        }
      }
      const res = await authorizedFetch(`/api/admin/reports/export?${qs.toString()}`);
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setActionBanner({
          type: 'error',
          text: errData.error || 'Izvoz izveštaja nije uspeo.',
        });
        return;
      }

      const blob = await res.blob();
      const filename = extractFilenameFromHeader(
        res.headers.get('Content-Disposition'),
        fallbackFilename
      );
      triggerBlobDownload(blob, filename);
    } catch {
      setActionBanner({
        type: 'error',
        text: 'Mrežna greška prilikom preuzimanja izveštaja.',
      });
    } finally {
      setExportingKey(null);
    }
  };

  // -------------------------------------------------------------------------
  // Auth Screens
  // -------------------------------------------------------------------------
  if (!authReady || checkingAdmin) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="flex items-center gap-3 text-slate-600 font-medium">
          <RefreshCw className="w-5 h-5 animate-spin text-amber-600" />
          Provera administratorskog pristupa...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#0A192F] flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full p-7 sm:p-8 text-center">
          <div className="w-14 h-14 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center mx-auto mb-5">
            <ShieldCheck className="w-7 h-7 text-amber-600" />
          </div>
          <h1 className="text-2xl font-bold text-[#0A192F] mb-2">Book&amp;Go Admin Panel</h1>
          <p className="text-sm text-slate-500 mb-6">
            Prijavite se ovlašćenim Google nalogom da biste upravljali rezervacijama, klijentima, obaveštenjima i izveštajima.
          </p>
          {authError && (
            <div className="mb-4 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
              {authError}
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleSignIn()}
            className="w-full py-3.5 px-4 rounded-xl bg-[#0A192F] hover:bg-slate-800 text-white font-bold text-sm transition-colors shadow-lg cursor-pointer"
          >
            Prijava Google nalogom
          </button>
          <button
            type="button"
            onClick={onExit}
            className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Nazad na Book&amp;Go sajt
          </button>
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl shadow-xl border border-slate-200 max-w-md w-full p-7 text-center">
          <div className="w-14 h-14 rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center mx-auto mb-4">
            <ShieldAlert className="w-7 h-7 text-rose-600" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 mb-2">Pristup odbijen</h1>
          <p className="text-sm text-slate-600 mb-2">
            Prijavljeni nalog <strong className="break-all">{user.email}</strong> nema administratorska ovlašćenja.
          </p>
          {authError && <p className="text-xs text-rose-600 mb-4">{authError}</p>}
          <div className="flex flex-col sm:flex-row gap-2.5 justify-center mt-5">
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 cursor-pointer"
            >
              Odjavi se i probaj drugi nalog
            </button>
            <button
              type="button"
              onClick={onExit}
              className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-700 text-sm font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Nazad na sajt
            </button>
          </div>
        </div>
      </div>
    );
  }

  const metrics = dashboardData?.metrics;
  const notificationSummary = notifsPageData?.summary || dashboardData?.notificationSummary || {
    sent: 0,
    pending: 0,
    failed: 0,
  };
  const trafficStats = dashboardData?.trafficStats || {
    totalPageviews: 0,
    uniqueSessions: 0,
    calcCount: 0,
    contactClicksCount: 0,
    sources: { direct: 0, google: 0, instagram: 0, facebook: 0, other: 0 },
    langs: { sr: 0, en: 0, ru: 0 },
    contactBreakdown: {},
  };

  const maxDailyRevenue = Math.max(
    1,
    ...(metrics?.dailySeries.map((d) => d.realizedRevenueRsd) || [1])
  );

  const totalNewBadge = bookingsPageData?.totalNewAll ?? metrics?.newCount;
  const totalClientsBadge =
    clientsPageData?.totalAllClients ?? dashboardData?.totalUniqueClientsAllTime;

  const navItems: Array<{
    id: AdminTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeDanger?: boolean;
  }> = [
    { id: 'overview', label: 'Kontrolna tabla', icon: <BarChart3 className="w-4 h-4" /> },
    {
      id: 'bookings',
      label: 'Rezervacije',
      icon: <CalendarDays className="w-4 h-4" />,
      badge: totalNewBadge && totalNewBadge > 0 ? totalNewBadge : undefined,
    },
    {
      id: 'clients',
      label: 'Klijenti',
      icon: <Users className="w-4 h-4" />,
      badge: totalClientsBadge && totalClientsBadge > 0 ? totalClientsBadge : undefined,
    },
    {
      id: 'notifications',
      label: 'Obaveštenja',
      icon: <Bell className="w-4 h-4" />,
      badge: notificationSummary.failed > 0 ? notificationSummary.failed : undefined,
      badgeDanger: notificationSummary.failed > 0,
    },
    { id: 'reports', label: 'Izveštaji', icon: <FileSpreadsheet className="w-4 h-4" /> },
  ];

  const hasActiveBookingFilters =
    Boolean(searchQuery.trim()) ||
    statusFilter !== 'all' ||
    notifFilter !== 'all' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  const isAnyLoading = loadingDashboard || loadingBookings || loadingClients || loadingNotifs;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-12">
      {/* Top Sticky Header */}
      <header className="sticky top-0 z-30 bg-[#0A192F] text-white border-b border-slate-800 shadow-sm">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onExit}
              className="p-2 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 transition-colors cursor-pointer shrink-0"
              title="Nazad na javni sajt"
              aria-label="Nazad na javni sajt"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-extrabold tracking-tight text-sm sm:text-base truncate">
                  Book&amp;Go <span className="text-amber-400">Admin</span>
                </span>
                <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-[11px] font-semibold">
                  <ShieldCheck className="w-3 h-3" />
                  {adminRole === 'owner' ? 'Vlasnik' : 'Administrator'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 truncate">{user.email}</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={triggerManualRefresh}
              disabled={isAnyLoading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
              title="Osveži podatke sa servera"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isAnyLoading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Osveži</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-rose-500/20 text-slate-200 hover:text-rose-200 text-xs font-semibold transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Odjava</span>
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="max-w-7xl mx-auto px-3 sm:px-6 border-t border-white/10">
          <nav
            className="flex items-center gap-1 overflow-x-auto py-2 no-scrollbar"
            aria-label="Administratorska navigacija"
          >
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold whitespace-nowrap transition-all cursor-pointer shrink-0 ${
                    active
                      ? 'bg-amber-500 text-slate-950 shadow-sm'
                      : 'text-slate-300 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.badge !== undefined && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                        item.badgeDanger
                          ? 'bg-rose-500 text-white'
                          : active
                          ? 'bg-slate-950/20 text-slate-950'
                          : 'bg-white/15 text-white'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-3 sm:px-6 pt-5 space-y-5">
        {/* Global Status / Error Banners */}
        {dataError && (
          <div className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-800 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {dataError}
          </div>
        )}

        {actionBanner && (
          <div
            className={`rounded-2xl px-4 py-3 text-xs sm:text-sm font-semibold flex items-center justify-between gap-3 border ${
              actionBanner.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            <span className="flex items-center gap-2">
              {actionBanner.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
              )}
              {actionBanner.text}
            </span>
            <button
              type="button"
              onClick={() => setActionBanner(null)}
              className="text-xs underline opacity-75 hover:opacity-100 cursor-pointer shrink-0"
            >
              Zatvori
            </button>
          </div>
        )}

        {loadingDashboard && !dashboardData && (
          <div className="rounded-2xl bg-white border border-slate-200 p-8 text-center text-sm text-slate-500 flex items-center justify-center gap-2.5">
            <RefreshCw className="w-4 h-4 animate-spin text-amber-600" />
            Učitavanje kompletnih podataka iz baze...
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 1: KONTROLNA TABLA (OVERVIEW)                                 */}
        {/* ================================================================= */}
        {activeTab === 'overview' && metrics && (
          <div className="space-y-5">
            {/* Period Picker */}
            <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg sm:text-xl font-extrabold text-[#0A192F]">
                    Kontrolna tabla poslovanja
                  </h1>
                  <p className="text-xs text-slate-500">
                    Aktivni period: <strong className="text-slate-700">{PERIOD_LABELS[period]}</strong>
                    {metrics.periodStartDay || metrics.periodEndDay
                      ? ` (${metrics.periodStartDay || 'početka'} — ${
                          metrics.periodEndDay || metrics.todayDay
                        })`
                      : ` (kompletna baza: ${dashboardData.totalBookingsAllTime.toLocaleString('sr-RS')} rezervacija)`}
                    {' · '}Vremenska zona: <strong className="text-slate-700">{metrics.timeZone}</strong>
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(['today', 'week', 'month', '30d', 'all', 'custom'] as DashboardPeriodPreset[]).map(
                    (preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setPeriod(preset)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                          period === preset
                            ? 'bg-[#0A192F] text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {PERIOD_LABELS[preset]}
                      </button>
                    )
                  )}
                </div>
              </div>

              {period === 'custom' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Od datuma transfera
                    </label>
                    <input
                      type="date"
                      value={customFrom}
                      onChange={(e) => setCustomFrom(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Do datuma transfera
                    </label>
                    <input
                      type="date"
                      value={customTo}
                      onChange={(e) => setCustomTo(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              )}
            </section>

            {/* Failed notifications alert strip */}
            {notificationSummary.failed > 0 && (
              <div className="rounded-2xl bg-rose-50 border border-rose-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-bold text-rose-900">
                      Neuspešna obaveštenja: {notificationSummary.failed}
                    </p>
                    <p className="text-xs text-rose-700">
                      Rezervacije su bezbedno sačuvane u bazi, ali obaveštenje nije isporučeno. Možete ga poslati ponovo jednim klikom.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setNotifTabFilter('failed');
                    setNotifsPage(1);
                    setActiveTab('notifications');
                  }}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer shrink-0"
                >
                  Otvori neuspešna obaveštenja
                </button>
              </div>
            )}

            {/* Realized Revenue Strip (STRICTLY status === 'zavrseno' ONLY, Transfer Date, Belgrade TZ) */}
            <section className="rounded-2xl bg-[#0A192F] text-white p-5 shadow-md space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                    <Wallet className="w-4 h-4" />
                    Ostvareni prihod ({PERIOD_LABELS[period]} — isključivo realizovani transferi)
                  </p>
                  <p className="text-3xl sm:text-4xl font-extrabold mt-1">
                    {metrics.realizedRevenueRsd.toLocaleString('sr-RS')}{' '}
                    <span className="text-lg font-bold text-amber-400">RSD</span>
                  </p>
                  <p className="text-xs text-slate-300 mt-1">
                    ~{metrics.realizedRevenueEur.toLocaleString('sr-RS')} € ·{' '}
                    {metrics.realizedCount.toLocaleString('sr-RS')} realizovanih transfera u izabranom periodu
                  </p>
                </div>

                <div className="bg-white/10 rounded-xl px-4 py-2.5 text-xs">
                  <p className="text-slate-300">Prosečna vrednost realizovanog transfera</p>
                  <p className="text-lg font-extrabold text-white mt-0.5">
                    {metrics.averageRealizedRsd.toLocaleString('sr-RS')} RSD
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-white/10">
                <div className="rounded-xl bg-white/5 border border-white/10 p-3">
                  <p className="text-[11px] text-slate-300 font-semibold">Ostvareni prihod — Danas</p>
                  <p className="text-lg font-extrabold text-emerald-400 mt-0.5">
                    {metrics.todayRealizedRevenueRsd.toLocaleString('sr-RS')} RSD
                  </p>
                </div>
                <div className="rounded-xl bg-white/5 border border-white/10 p-3">
                  <p className="text-[11px] text-slate-300 font-semibold">
                    Ostvareni prihod — Tekuća nedelja
                  </p>
                  <p className="text-lg font-extrabold text-emerald-400 mt-0.5">
                    {metrics.weekRealizedRevenueRsd.toLocaleString('sr-RS')} RSD
                  </p>
                </div>
                <div className="rounded-xl bg-white/5 border border-white/10 p-3">
                  <p className="text-[11px] text-slate-300 font-semibold">
                    Ostvareni prihod — Tekući mesec
                  </p>
                  <p className="text-lg font-extrabold text-emerald-400 mt-0.5">
                    {metrics.monthRealizedRevenueRsd.toLocaleString('sr-RS')} RSD
                  </p>
                </div>
                <div className="rounded-xl bg-amber-400/10 border border-amber-400/25 p-3">
                  <p className="text-[11px] text-amber-200 font-semibold">
                    Ukupan prihod — Sve vreme ({metrics.allTimeRealizedCount.toLocaleString('sr-RS')} vožnji)
                  </p>
                  <p className="text-lg font-extrabold text-amber-300 mt-0.5">
                    {metrics.allTimeRealizedRevenueRsd.toLocaleString('sr-RS')} RSD
                  </p>
                </div>
              </div>

              <p className="text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Prihod se obračunava po datumu transfera (Beograd) isključivo iz statusa „Realizovana“. Otkazane i nerealizovane rezervacije nisu uračunate.
                </span>
                <span>
                  Očekivana vrednost aktivnih (nerealizovanih):{' '}
                  <strong className="text-slate-200">
                    {metrics.plannedPipelineRsd.toLocaleString('sr-RS')} RSD
                  </strong>
                </span>
              </p>
            </section>

            {/* Operational KPI Cards */}
            <section className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
              <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
                <p className="text-[11px] font-semibold text-slate-500">Ukupno rezervacija</p>
                <p className="text-2xl font-extrabold text-[#0A192F] mt-1">
                  {metrics.totalBookings.toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-amber-200 p-3.5 shadow-sm">
                <p className="text-[11px] font-semibold text-amber-700">Nove</p>
                <p className="text-2xl font-extrabold text-amber-700 mt-1">
                  {metrics.newCount.toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-sky-200 p-3.5 shadow-sm">
                <p className="text-[11px] font-semibold text-sky-700">Potvrđene</p>
                <p className="text-2xl font-extrabold text-sky-700 mt-1">
                  {metrics.confirmedCount.toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-indigo-200 p-3.5 shadow-sm">
                <p className="text-[11px] font-semibold text-indigo-700">U realizaciji</p>
                <p className="text-2xl font-extrabold text-indigo-700 mt-1">
                  {metrics.inProgressCount.toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-emerald-200 p-3.5 shadow-sm">
                <p className="text-[11px] font-semibold text-emerald-700">Realizovane</p>
                <p className="text-2xl font-extrabold text-emerald-700 mt-1">
                  {metrics.realizedCount.toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-rose-200 p-3.5 shadow-sm">
                <p className="text-[11px] font-semibold text-rose-700">Otkazane</p>
                <p className="text-2xl font-extrabold text-rose-700 mt-1">
                  {metrics.cancelledCount.toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm col-span-2 md:col-span-2 lg:col-span-1">
                <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                  <UserCheck className="w-3.5 h-3.5 text-amber-600" />
                  Novi klijenti
                </p>
                <p className="text-2xl font-extrabold text-[#0A192F] mt-1">
                  {metrics.newClientsCount.toLocaleString('sr-RS')}
                </p>
              </div>
            </section>

            {/* Daily Realized Revenue Chart & Recent Transfers */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              <section className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
                <div className="flex items-center justify-between gap-2 mb-4">
                  <div>
                    <h2 className="text-sm font-bold text-[#0A192F] flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-emerald-600" />
                      Ostvareni prihod po danima (izabrani period)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Prikazuje isključivo realizovane transfere po datumu vožnje
                    </p>
                  </div>
                </div>

                {metrics.dailySeries.length === 0 ? (
                  <p className="text-sm text-slate-500 py-8 text-center bg-slate-50 rounded-xl">
                    Nema evidentiranih rezervacija u izabranom periodu.
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                    {metrics.dailySeries.slice(-14).map((pt) => {
                      const pct = Math.round((pt.realizedRevenueRsd / maxDailyRevenue) * 100);
                      return (
                        <div key={pt.day} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-mono font-semibold text-slate-700">{pt.day}</span>
                            <span className="text-slate-600">
                              <strong className="text-emerald-700">
                                {pt.realizedRevenueRsd.toLocaleString('sr-RS')} RSD
                              </strong>{' '}
                              <span className="text-slate-400">
                                ({pt.realizedCount}/{pt.bookingsCount} realiz.)
                              </span>
                            </span>
                          </div>
                          <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-emerald-500 transition-all"
                              style={{ width: `${Math.max(pt.realizedRevenueRsd > 0 ? 6 : 0, pct)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-[#0A192F]">Poslednje rezervacije</h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('bookings')}
                    className="text-xs font-bold text-amber-700 hover:text-amber-800 cursor-pointer"
                  >
                    Sve ({dashboardData.totalBookingsAllTime.toLocaleString('sr-RS')}) →
                  </button>
                </div>

                {dashboardData.recentBookings.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center bg-slate-50 rounded-xl">
                    Još uvek nema rezervacija.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {dashboardData.recentBookings.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => openBookingModal(b.bookingId, false, b)}
                        className="w-full text-left rounded-xl border border-slate-200/80 hover:border-amber-300 hover:bg-amber-50/30 p-3 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-bold text-[#0A192F]">
                            {b.bookingId}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${STATUS_BADGE_CLASSES[b.status]}`}
                          >
                            {BUSINESS_STATUS_LABELS[b.status]}
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-slate-800 mt-1 truncate">
                          {b.firstName} {b.lastName} · {b.date} {b.time}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {b.pickupAddress} → {b.dropoffAddress}
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 2: UPRAVLJANJE REZERVACIJAMA (BOOKINGS — SERVER PAGINATION)   */}
        {/* ================================================================= */}
        {activeTab === 'bookings' && (
          <div className="space-y-4">
            {/* Filters, Search, Sorting & Matching Full Export */}
            <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg font-extrabold text-[#0A192F]">
                    Upravljanje rezervacijama
                  </h1>
                  <p className="text-xs text-slate-500">
                    Pronađeno{' '}
                    <strong className="text-slate-800">
                      {(bookingsPageData?.totalFiltered ?? 0).toLocaleString('sr-RS')}
                    </strong>{' '}
                    od {(bookingsPageData?.totalAll ?? 0).toLocaleString('sr-RS')} rezervacija (serverska paginacija)
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={exportingKey === 'bookings-csv'}
                    onClick={() =>
                      void downloadServerReport(
                        'bookings-csv',
                        {
                          report: 'bookings',
                          format: 'csv',
                          period: 'all',
                          q: debouncedSearchQuery.trim(),
                          status: statusFilter,
                          notificationStatus: notifFilter,
                          dateFrom,
                          dateTo,
                          sortBy,
                        },
                        'bookandgo-rezervacije.csv'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 disabled:opacity-60 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {exportingKey === 'bookings-csv'
                      ? 'Izvoz...'
                      : `CSV (${(bookingsPageData?.totalFiltered ?? 0).toLocaleString('sr-RS')})`}
                  </button>
                  <button
                    type="button"
                    disabled={exportingKey === 'bookings-xlsx'}
                    onClick={() =>
                      void downloadServerReport(
                        'bookings-xlsx',
                        {
                          report: 'bookings',
                          format: 'xlsx',
                          period: 'all',
                          q: debouncedSearchQuery.trim(),
                          status: statusFilter,
                          notificationStatus: notifFilter,
                          dateFrom,
                          dateTo,
                          sortBy,
                        },
                        'bookandgo-rezervacije.xlsx'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white disabled:opacity-60 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    {exportingKey === 'bookings-xlsx'
                      ? 'Generisanje...'
                      : `Excel (.xlsx) (${(bookingsPageData?.totalFiltered ?? 0).toLocaleString('sr-RS')})`}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                {/* Search */}
                <div className="relative sm:col-span-2">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Pretraga: ime, telefon, BG broj, adresa..."
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                {/* Business Status */}
                <div className="relative">
                  <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <select
                    value={statusFilter}
                    onChange={(e) => {
                      setStatusFilter(e.target.value as 'all' | BookingStatus);
                      setBookingsPage(1);
                    }}
                    aria-label="Filter po statusu rezervacije"
                    className="w-full pl-8 pr-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  >
                    <option value="all">Svi statusi vožnje</option>
                    {BUSINESS_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Notification Status */}
                <div>
                  <select
                    value={notifFilter}
                    onChange={(e) => {
                      setNotifFilter(e.target.value as 'all' | NotificationStatus);
                      setBookingsPage(1);
                    }}
                    aria-label="Filter po statusu obaveštenja"
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  >
                    <option value="all">Sva obaveštenja</option>
                    <option value="notification_sent">Obaveštenje: Poslato</option>
                    <option value="notification_pending">Obaveštenje: Čeka</option>
                    <option value="received">Obaveštenje: Evidentirano</option>
                    <option value="notification_failed">Obaveštenje: Neuspešno</option>
                  </select>
                </div>

                {/* Date From */}
                <div>
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => {
                      setDateFrom(e.target.value);
                      setBookingsPage(1);
                    }}
                    aria-label="Datum od"
                    title="Datum transfera od"
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                {/* Date To */}
                <div>
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => {
                      setDateTo(e.target.value);
                      setBookingsPage(1);
                    }}
                    aria-label="Datum do"
                    title="Datum transfera do"
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                <div className="flex items-center gap-2">
                  <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
                  <span className="text-xs text-slate-500 font-semibold">Sortiranje:</span>
                  <select
                    value={sortBy}
                    onChange={(e) => {
                      setSortBy(e.target.value as BookingSortOption);
                      setBookingsPage(1);
                    }}
                    aria-label="Sortiranje rezervacija"
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-50"
                  >
                    <option value="date_desc">Datum (najnovije prvo)</option>
                    <option value="date_asc">Datum (najstarije prvo)</option>
                    <option value="price_desc">Cena (najviša prvo)</option>
                    <option value="price_asc">Cena (najniža prvo)</option>
                  </select>
                </div>

                {hasActiveBookingFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setDebouncedSearchQuery('');
                      setStatusFilter('all');
                      setNotifFilter('all');
                      setDateFrom('');
                      setDateTo('');
                      setBookingsPage(1);
                    }}
                    className="text-xs font-bold text-rose-600 hover:text-rose-700 cursor-pointer"
                  >
                    Poništi filtere
                  </button>
                )}
              </div>
            </section>

            {/* Loading / Empty State */}
            {loadingBookings && !bookingsPageData ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin text-amber-600" />
                Učitavanje rezervacija...
              </div>
            ) : !bookingsPageData || bookingsPageData.items.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
                Nema rezervacija koje odgovaraju izabranim filterima.
              </div>
            ) : (
              <>
                {/* Desktop Bookings Table (lg+) */}
                <div className="hidden lg:block bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          <th className="py-3 px-4">BG broj</th>
                          <th className="py-3 px-3">Datum i vreme</th>
                          <th className="py-3 px-3">Klijent i telefon</th>
                          <th className="py-3 px-3">Ruta i dodatna stajanja</th>
                          <th className="py-3 px-3">Km</th>
                          <th className="py-3 px-3">Cena</th>
                          <th className="py-3 px-3">Status vožnje</th>
                          <th className="py-3 px-3">Obaveštenje</th>
                          <th className="py-3 px-4 text-right">Detalji</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {bookingsPageData.items.map((b) => {
                          const notif = b.resolvedNotification;
                          const isBusy = savingBookingId === b.bookingId;
                          return (
                            <tr
                              key={b.id}
                              className="hover:bg-slate-50/80 transition-colors align-top"
                            >
                              <td className="py-3 px-4 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => openBookingModal(b.bookingId, false, b)}
                                  className="font-mono font-bold text-[#0A192F] hover:text-amber-700 cursor-pointer"
                                >
                                  {b.bookingId}
                                </button>
                                {(b.notes || b.internalNotes) && (
                                  <p className="text-[10px] text-amber-700 font-semibold mt-0.5">
                                    {b.notes ? 'Napomena klijenta' : ''}
                                    {b.notes && b.internalNotes ? ' · ' : ''}
                                    {b.internalNotes ? 'Interna beleška' : ''}
                                  </p>
                                )}
                              </td>
                              <td className="py-3 px-3 whitespace-nowrap">
                                <p className="font-bold text-slate-900">{b.date}</p>
                                <p className="text-slate-500">{b.time}</p>
                              </td>
                              <td className="py-3 px-3">
                                <p className="font-bold text-slate-900">
                                  {b.firstName} {b.lastName}
                                </p>
                                <a
                                  href={`tel:${b.phone.replace(/[^\d+]/g, '')}`}
                                  className="font-mono text-slate-600 hover:text-amber-700"
                                >
                                  {b.phone}
                                </a>
                              </td>
                              <td className="py-3 px-3 max-w-xs">
                                <p className="text-slate-800 font-medium truncate" title={b.pickupAddress}>
                                  <span className="text-emerald-600 font-bold">Od:</span> {b.pickupAddress}
                                </p>
                                {b.extraAddresses && b.extraAddresses.length > 0 && (
                                  <p
                                    className="text-amber-700 text-[11px] truncate"
                                    title={b.extraAddresses.join(' → ')}
                                  >
                                    +{b.extraAddresses.length} stajanja: {b.extraAddresses.join(' → ')}
                                  </p>
                                )}
                                <p className="text-slate-800 font-medium truncate" title={b.dropoffAddress}>
                                  <span className="text-sky-600 font-bold">Do:</span> {b.dropoffAddress}
                                </p>
                              </td>
                              <td className="py-3 px-3 whitespace-nowrap font-semibold text-slate-700">
                                {formatAdminDistanceKm(Number(b.distanceKm || 0))} km
                              </td>
                              <td className="py-3 px-3 whitespace-nowrap">
                                <p className="font-extrabold text-[#0A192F]">
                                  {b.totalRsd.toLocaleString('sr-RS')} RSD
                                </p>
                                <p className="text-[11px] text-slate-400">~{b.approxEur} €</p>
                              </td>
                              <td className="py-3 px-3 whitespace-nowrap">
                                <select
                                  value={b.status}
                                  disabled={isBusy}
                                  aria-label={`Status za ${b.bookingId}`}
                                  onChange={(e) => {
                                    const next = e.target.value as BookingStatus;
                                    if (next === 'otkazano') {
                                      openBookingModal(b.bookingId, true, b);
                                      return;
                                    }
                                    void handleServerUpdateBooking(b.bookingId, { status: next });
                                  }}
                                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${STATUS_BADGE_CLASSES[b.status]}`}
                                >
                                  {BUSINESS_STATUS_OPTIONS.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td className="py-3 px-3 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center px-2 py-1 rounded-full text-[11px] font-bold border ${NOTIF_BADGE_CLASSES[notif.status]}`}
                                >
                                  {NOTIFICATION_STATUS_LABELS[notif.status]}
                                </span>
                                {notif.channel && (
                                  <p className="text-[10px] text-slate-400 mt-0.5">
                                    {NOTIFICATION_CHANNEL_LABELS[notif.channel] || notif.channel}
                                  </p>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => openBookingModal(b.bookingId, false, b)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  Detalji
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Mobile & Tablet Bookings Cards (< lg) */}
                <div className="lg:hidden space-y-3" data-mobile-view="bookings-cards">
                  {bookingsPageData.items.map((b) => {
                    const notif = b.resolvedNotification;
                    return (
                      <article
                        key={b.id}
                        className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-extrabold text-sm text-[#0A192F]">
                                {b.bookingId}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${STATUS_BADGE_CLASSES[b.status]}`}
                              >
                                {BUSINESS_STATUS_LABELS[b.status]}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500 mt-1 flex items-center gap-1">
                              <Calendar className="w-3.5 h-3.5" />
                              {b.date} u {b.time}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="font-extrabold text-base text-[#0A192F]">
                              {b.totalRsd.toLocaleString('sr-RS')} RSD
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {formatAdminDistanceKm(Number(b.distanceKm || 0))} km · ~{b.approxEur} €
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 bg-slate-50 rounded-xl px-3 py-2">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-900 truncate">
                              {b.firstName} {b.lastName}
                            </p>
                            <a
                              href={`tel:${b.phone.replace(/[^\d+]/g, '')}`}
                              className="text-xs font-mono text-slate-600 inline-flex items-center gap-1"
                            >
                              <Phone className="w-3 h-3" />
                              {b.phone}
                            </a>
                          </div>
                          <span
                            className={`px-2 py-1 rounded-full text-[10px] font-bold border shrink-0 ${NOTIF_BADGE_CLASSES[notif.status]}`}
                          >
                            {NOTIFICATION_STATUS_LABELS[notif.status]}
                          </span>
                        </div>

                        <div className="text-xs space-y-1 text-slate-700">
                          <p className="break-words">
                            <strong className="text-emerald-700">Polazak:</strong> {b.pickupAddress}
                          </p>
                          {b.extraAddresses && b.extraAddresses.length > 0 && (
                            <p className="text-amber-800 break-words">
                              <strong>Stajanja ({b.extraAddresses.length}):</strong>{' '}
                              {b.extraAddresses.join(' → ')}
                            </p>
                          )}
                          <p className="break-words">
                            <strong className="text-sky-700">Odredište:</strong> {b.dropoffAddress}
                          </p>
                        </div>

                        {b.notes && (
                          <p className="text-xs bg-amber-50 text-amber-900 border border-amber-200/70 rounded-xl px-3 py-2">
                            <strong>Napomena klijenta:</strong> {b.notes}
                          </p>
                        )}

                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => openBookingModal(b.bookingId, false, b)}
                            className="w-full py-2.5 px-3 rounded-xl bg-[#0A192F] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Eye className="w-4 h-4" />
                            Otvori detalje i izmene
                          </button>
                          {notif.status === 'notification_failed' && (
                            <button
                              type="button"
                              disabled={resendingBookingId === b.bookingId}
                              onClick={() => void handleResendNotification(b.bookingId)}
                              className="w-full py-2.5 px-3 rounded-xl bg-amber-500 text-slate-950 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-4 h-4 ${
                                  resendingBookingId === b.bookingId ? 'animate-spin' : ''
                                }`}
                              />
                              Pošalji obaveštenje ponovo
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>

                <PaginationBar
                  page={bookingsPageData.page}
                  totalPages={bookingsPageData.totalPages}
                  pageSize={bookingsPageData.pageSize}
                  totalItems={bookingsPageData.totalFiltered}
                  loading={loadingBookings}
                  onPageChange={(next) => setBookingsPage(next)}
                />
              </>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 3: EVIDENCIJA KLIJENATA (CRM — FULL DATABASE, PAGINATED)      */}
        {/* ================================================================= */}
        {activeTab === 'clients' && (
          <div className="space-y-4">
            <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg font-extrabold text-[#0A192F]">Evidencija klijenata</h1>
                  <p className="text-xs text-slate-500">
                    Kompletna baza klijenata spojena po normalizovanom broju telefona kroz sve rezervacije
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={exportingKey === 'clients-csv'}
                    onClick={() =>
                      void downloadServerReport(
                        'clients-csv',
                        {
                          report: 'clients',
                          format: 'csv',
                          clientQuery: debouncedClientQuery.trim(),
                          clientSort,
                        },
                        'bookandgo-klijenti.csv'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 disabled:opacity-60 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {exportingKey === 'clients-csv'
                      ? 'Izvoz...'
                      : `CSV (${(clientsPageData?.totalFiltered ?? 0).toLocaleString('sr-RS')})`}
                  </button>
                  <button
                    type="button"
                    disabled={exportingKey === 'clients-xlsx'}
                    onClick={() =>
                      void downloadServerReport(
                        'clients-xlsx',
                        {
                          report: 'clients',
                          format: 'xlsx',
                          clientQuery: debouncedClientQuery.trim(),
                          clientSort,
                        },
                        'bookandgo-klijenti.xlsx'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white disabled:opacity-60 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    {exportingKey === 'clients-xlsx'
                      ? 'Generisanje...'
                      : `Excel (.xlsx) (${(clientsPageData?.totalFiltered ?? 0).toLocaleString('sr-RS')})`}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="relative sm:col-span-2">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={clientQuery}
                    onChange={(e) => setClientQuery(e.target.value)}
                    placeholder="Pretraga klijenata po imenu ili telefonu (npr. 064... ili +381...)"
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
                <select
                  value={clientSort}
                  onChange={(e) => {
                    setClientSort(e.target.value as ClientSortOption);
                    setClientsPage(1);
                  }}
                  aria-label="Sortiranje klijenata"
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white"
                >
                  <option value="last_booking_desc">Poslednja rezervacija</option>
                  <option value="bookings_desc">Najviše rezervacija</option>
                  <option value="revenue_desc">Najveći ostvareni prihod</option>
                  <option value="name_asc">Ime (A–Ž)</option>
                </select>
              </div>
            </section>

            {/* Client KPI Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
                <p className="text-xs font-semibold text-slate-500">Ukupno jedinstvenih klijenata</p>
                <p className="text-2xl font-extrabold text-[#0A192F] mt-1">
                  {(clientsPageData?.totalAllClients ?? 0).toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
                <p className="text-xs font-semibold text-slate-500">Stalni klijenti (2+ rezervacije)</p>
                <p className="text-2xl font-extrabold text-amber-600 mt-1">
                  {(clientsPageData?.repeatClientsCount ?? 0).toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
                <p className="text-xs font-semibold text-slate-500">
                  Realizovana vrednost (filtrirani klijenti)
                </p>
                <p className="text-2xl font-extrabold text-emerald-700 mt-1">
                  {(clientsPageData?.filteredRealizedRevenueRsd ?? 0).toLocaleString('sr-RS')} RSD
                </p>
              </div>
            </div>

            {loadingClients && !clientsPageData ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin text-amber-600" />
                Učitavanje evidencije klijenata...
              </div>
            ) : !clientsPageData || clientsPageData.items.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
                Nema pronađenih klijenata za zadatu pretragu.
              </div>
            ) : (
              <>
                <div className="space-y-3">
                  {clientsPageData.items.map((client) => {
                    const isExpanded = expandedClientKey === client.clientKey;
                    return (
                      <div
                        key={client.clientKey}
                        className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedClientKey(isExpanded ? null : client.clientKey)
                          }
                          className="w-full text-left p-4 hover:bg-slate-50/70 transition-colors cursor-pointer"
                        >
                          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="font-bold text-slate-900 text-sm sm:text-base">
                                  {client.displayName}
                                </h3>
                                {client.totalBookings >= 2 && (
                                  <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold">
                                    Stalni klijent
                                  </span>
                                )}
                              </div>
                              <p className="text-xs font-mono text-slate-600 mt-0.5">
                                {client.displayPhone}
                                {client.alternatePhones.length > 0 && (
                                  <span className="text-slate-400 font-sans ml-2">
                                    (spojeni formati: {client.alternatePhones.join(', ')})
                                  </span>
                                )}
                              </p>
                            </div>

                            <div className="grid grid-cols-3 md:flex md:items-center gap-3 md:gap-6 text-xs">
                              <div>
                                <p className="text-[10px] text-slate-400 uppercase font-semibold">
                                  Rezervacije
                                </p>
                                <p className="font-extrabold text-slate-900">
                                  {client.totalBookings}{' '}
                                  <span className="font-normal text-slate-500">
                                    ({client.realizedBookings} realiz.)
                                  </span>
                                </p>
                              </div>
                              <div>
                                <p className="text-[10px] text-slate-400 uppercase font-semibold">
                                  Realizovano
                                </p>
                                <p className="font-extrabold text-emerald-700">
                                  {client.realizedRevenueRsd.toLocaleString('sr-RS')} RSD
                                </p>
                              </div>
                              <div className="flex items-center justify-between md:justify-end gap-2">
                                <div>
                                  <p className="text-[10px] text-slate-400 uppercase font-semibold">
                                    Poslednja
                                  </p>
                                  <p className="font-semibold text-slate-800">
                                    {client.lastBookingDate || '—'}
                                  </p>
                                </div>
                                {isExpanded ? (
                                  <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                                ) : (
                                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                                )}
                              </div>
                            </div>
                          </div>
                        </button>

                        {isExpanded && (
                          <div className="border-t border-slate-100 bg-slate-50/70 p-4 space-y-2">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                              Kompletna istorija rezervacija klijenta ({client.bookings.length})
                            </p>
                            {client.bookings.map((b) => (
                              <div
                                key={b.id}
                                className="bg-white rounded-xl border border-slate-200/80 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono font-bold text-[#0A192F]">
                                      {b.bookingId}
                                    </span>
                                    <span className="text-slate-600">
                                      {b.date} · {b.time}
                                    </span>
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${STATUS_BADGE_CLASSES[b.status]}`}
                                    >
                                      {BUSINESS_STATUS_LABELS[b.status]}
                                    </span>
                                  </div>
                                  <p className="text-slate-600 truncate">
                                    {b.pickupAddress} → {b.dropoffAddress} ({formatAdminDistanceKm(Number(b.distanceKm || 0))} km)
                                  </p>
                                </div>
                                <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                                  <span className="font-extrabold text-slate-900">
                                    {b.totalRsd.toLocaleString('sr-RS')} RSD
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => openBookingModal(b.bookingId, false)}
                                    className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 cursor-pointer"
                                  >
                                    Detalji
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <PaginationBar
                  page={clientsPageData.page}
                  totalPages={clientsPageData.totalPages}
                  pageSize={clientsPageData.pageSize}
                  totalItems={clientsPageData.totalFiltered}
                  loading={loadingClients}
                  onPageChange={(next) => setClientsPage(next)}
                />
              </>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 4: OBAVEŠTENJA I TEHNIČKA KONTROLA (SERVER PAGINATED)         */}
        {/* ================================================================= */}
        {activeTab === 'notifications' && (
          <div className="space-y-4">
            <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-white rounded-2xl border border-emerald-200 p-4 shadow-sm">
                <p className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  Uspešno poslata obaveštenja
                </p>
                <p className="text-2xl font-extrabold text-emerald-700 mt-1">
                  {notificationSummary.sent.toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-amber-200 p-4 shadow-sm">
                <p className="text-xs font-semibold text-amber-700 flex items-center gap-1.5">
                  <Clock className="w-4 h-4" />
                  Na čekanju / evidentirano
                </p>
                <p className="text-2xl font-extrabold text-amber-700 mt-1">
                  {notificationSummary.pending.toLocaleString('sr-RS')}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-rose-200 p-4 shadow-sm">
                <p className="text-xs font-semibold text-rose-700 flex items-center gap-1.5">
                  <XCircle className="w-4 h-4" />
                  Neuspešno poslata obaveštenja
                </p>
                <p className="text-2xl font-extrabold text-rose-700 mt-1">
                  {notificationSummary.failed.toLocaleString('sr-RS')}
                </p>
              </div>
            </section>

            {notifsPageData?.queueSummary && notifsPageData.queueSummary.total > 0 && (
              <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Trajni Firestore red obaveštenja ({notifsPageData.queueSummary.total})
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Statusi zadataka nezavisni od pojedinačne instance · neuspešno slanje nikada ne menja status rezervacije.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={processingQueue}
                    onClick={() => void handleProcessDueQueue()}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-800 disabled:opacity-60 cursor-pointer shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${processingQueue ? 'animate-spin' : ''}`} />
                    {processingQueue ? 'Obrada reda...' : 'Obradi dospele pokušaje'}
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                    <p className="text-[10px] font-semibold text-slate-500">Čeka slanje</p>
                    <p className="text-base font-extrabold text-slate-800">
                      {notifsPageData.queueSummary.pending}
                    </p>
                  </div>
                  <div className="rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2">
                    <p className="text-[10px] font-semibold text-sky-700">U obradi</p>
                    <p className="text-base font-extrabold text-sky-800">
                      {notifsPageData.queueSummary.processing}
                    </p>
                  </div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2">
                    <p className="text-[10px] font-semibold text-emerald-700">Poslato</p>
                    <p className="text-base font-extrabold text-emerald-800">
                      {notifsPageData.queueSummary.sent}
                    </p>
                  </div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2">
                    <p className="text-[10px] font-semibold text-amber-700">Ponovni pokušaj</p>
                    <p className="text-base font-extrabold text-amber-800">
                      {notifsPageData.queueSummary.retry}
                    </p>
                  </div>
                  <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2">
                    <p className="text-[10px] font-semibold text-rose-700">Neuspešno</p>
                    <p className="text-base font-extrabold text-rose-800">
                      {notifsPageData.queueSummary.failed}
                    </p>
                  </div>
                  <div className="rounded-xl border border-rose-300 bg-rose-100/70 px-3 py-2">
                    <p className="text-[10px] font-semibold text-rose-900">Dead letter</p>
                    <p className="text-base font-extrabold text-rose-950">
                      {notifsPageData.queueSummary.deadLetter}
                    </p>
                  </div>
                </div>
              </section>
            )}

            <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg font-extrabold text-[#0A192F]">
                    Kontrola isporuke obaveštenja
                  </h1>
                  <p className="text-xs text-slate-500">
                    Ponovno slanje nikada ne kreira novu rezervaciju. Osetljivi ključevi i tokeni se nikada ne prikazuju u interfejsu.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ['all', 'Sva'],
                      ['failed', 'Neuspešna'],
                      ['retry', 'Retry'],
                      ['dead_letter', 'Dead letter'],
                      ['pending', 'Na čekanju'],
                      ['sent', 'Poslata'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setNotifTabFilter(val);
                        setNotifsPage(1);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                        notifTabFilter === val
                          ? 'bg-[#0A192F] text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={notifTabQuery}
                  onChange={(e) => setNotifTabQuery(e.target.value)}
                  placeholder="Pretraga po BG broju, klijentu, telefonu ili opisu greške..."
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm"
                />
              </div>
            </section>

            {loadingNotifs && !notifsPageData ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin text-amber-600" />
                Učitavanje obaveštenja...
              </div>
            ) : !notifsPageData || notifsPageData.items.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
                Nema obaveštenja za izabrani filter.
              </div>
            ) : (
              <>
                <div className="space-y-2.5">
                  {notifsPageData.items.map(({ booking, meta, queueJobs }) => (
                    <div
                      key={booking.id}
                      className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-col gap-3"
                    >
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                openBookingModal(booking.bookingId, false, {
                                  ...booking,
                                  resolvedNotification: meta,
                                })
                              }
                              className="font-mono font-extrabold text-sm text-[#0A192F] hover:text-amber-700 cursor-pointer"
                            >
                              {booking.bookingId}
                            </button>
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${NOTIF_BADGE_CLASSES[meta.status]}`}
                            >
                              {NOTIFICATION_STATUS_LABELS[meta.status]}
                            </span>
                            <span className="text-xs text-slate-500">
                              Pokušaja: <strong>{meta.attempts}</strong>
                            </span>
                          </div>
                          <p className="text-xs font-semibold text-slate-800">
                            {booking.firstName} {booking.lastName} ({booking.phone}) · {booking.date} {booking.time}
                          </p>
                          <p className="text-xs text-slate-500">
                            Kanal:{' '}
                            <strong>
                              {meta.channel
                                ? NOTIFICATION_CHANNEL_LABELS[meta.channel] || meta.channel
                                : 'Nije isporučeno'}
                            </strong>
                            {meta.lastAttemptAt
                              ? ` · Poslednji pokušaj: ${formatIsoTime(meta.lastAttemptAt)}`
                              : ''}
                          </p>
                          {meta.error && (
                            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5 mt-1 break-words">
                              Greška: {meta.error}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-col sm:flex-row gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={resendingBookingId === booking.bookingId}
                            onClick={() => void handleResendNotification(booking.bookingId)}
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold disabled:opacity-60 cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${
                                resendingBookingId === booking.bookingId ? 'animate-spin' : ''
                              }`}
                            />
                            {resendingBookingId === booking.bookingId
                              ? 'Slanje...'
                              : 'Pošalji ponovo'}
                          </button>
                        </div>
                      </div>

                      {queueJobs && queueJobs.length > 0 && (
                        <div className="pt-2.5 border-t border-slate-100 space-y-1.5">
                          {queueJobs.map((job) => (
                            <div
                              key={job.jobId}
                              className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px]"
                            >
                              <div className="space-y-0.5 min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-bold text-slate-800">
                                    {QUEUE_JOB_MESSAGE_TYPE_LABELS[job.messageType] || job.messageType}
                                  </span>
                                  <span className="uppercase text-slate-500 font-semibold">
                                    ({job.channel})
                                  </span>
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                      QUEUE_STATUS_BADGE_CLASSES[job.status]
                                    }`}
                                  >
                                    {QUEUE_JOB_STATUS_LABELS[job.status]}
                                  </span>
                                  <span className="text-slate-600">
                                    {job.attempts}/{job.maxAttempts}
                                  </span>
                                  <span className="text-slate-500">
                                    · {QUEUE_JOB_LAST_RESULT_LABELS[job.lastResult] || job.lastResult}
                                  </span>
                                </div>
                                <p className="text-slate-500">
                                  Kreirano: {formatIsoTime(job.createdAt)}
                                  {job.sentAt ? ` · Poslato: ${formatIsoTime(job.sentAt)}` : ''}
                                  {job.nextAttemptAt &&
                                  (job.status === 'retry' || job.status === 'pending')
                                    ? ` · Sledeći pokušaj: ${formatIsoTime(job.nextAttemptAt)}`
                                    : ''}
                                </p>
                                {job.uncertainDelivery && (
                                  <p className="text-amber-800 font-semibold">
                                    Timeout nakon slanja — automatski retry zaustavljen, potrebna provera.
                                  </p>
                                )}
                                {job.lastError && (
                                  <p className="text-rose-700 break-words">Greška: {job.lastError}</p>
                                )}
                              </div>
                              {(job.status === 'failed' ||
                                job.status === 'dead_letter' ||
                                job.status === 'retry') && (
                                <button
                                  type="button"
                                  disabled={resendingJobId === job.jobId}
                                  onClick={() => void handleResendQueueJob(job.jobId, booking.bookingId)}
                                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0A192F] hover:bg-slate-800 text-white text-[11px] font-bold disabled:opacity-60 cursor-pointer shrink-0"
                                >
                                  <RefreshCw
                                    className={`w-3 h-3 ${
                                      resendingJobId === job.jobId ? 'animate-spin' : ''
                                    }`}
                                  />
                                  {resendingJobId === job.jobId ? 'Slanje...' : 'Ponovo pošalji'}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <PaginationBar
                  page={notifsPageData.page}
                  totalPages={notifsPageData.totalPages}
                  pageSize={notifsPageData.pageSize}
                  totalItems={notifsPageData.totalFiltered}
                  loading={loadingNotifs}
                  onPageChange={(next) => setNotifsPage(next)}
                />
              </>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 5: IZVEŠTAJI, IZVOZ (CSV + PRAVI XLSX) I POSETE               */}
        {/* ================================================================= */}
        {activeTab === 'reports' && metrics && dashboardData && (
          <div className="space-y-5">
            <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="text-lg font-extrabold text-[#0A192F]">
                    Izveštaji i izvoz podataka (CSV i pravi Excel .xlsx)
                  </h1>
                  <p className="text-xs text-slate-500">
                    Izveštaji obuhvataju kompletan izabrani period bez ograničenja na broj redova:{' '}
                    <strong className="text-slate-800">{PERIOD_LABELS[period]}</strong>
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(['today', 'week', 'month', '30d', 'all', 'custom'] as DashboardPeriodPreset[]).map(
                    (p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setPeriod(p)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                          period === p
                            ? 'bg-[#0A192F] text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {PERIOD_LABELS[p]}
                      </button>
                    )
                  )}
                </div>
              </div>

              {period === 'custom' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Od datuma transfera
                    </label>
                    <input
                      type="date"
                      value={customFrom}
                      onChange={(e) => setCustomFrom(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Do datuma transfera
                    </label>
                    <input
                      type="date"
                      value={customTo}
                      onChange={(e) => setCustomTo(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {/* 1. Bookings for period */}
                <div className="rounded-2xl border border-slate-200 p-4 flex flex-col justify-between gap-3 bg-slate-50/60">
                  <div>
                    <h2 className="text-sm font-bold text-[#0A192F]">
                      1. Rezervacije za izabrani period
                    </h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Kompletna tabela svih rezervacija u periodu (
                      {dashboardData.periodCounts.bookings.toLocaleString('sr-RS')} stavki).
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-bookings-csv'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-bookings-csv',
                          {
                            report: 'bookings',
                            format: 'csv',
                            period,
                            from: period === 'custom' ? customFrom : undefined,
                            to: period === 'custom' ? customTo : undefined,
                          },
                          'bookandgo-rezervacije.csv'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-bookings-csv' ? 'Izvoz...' : 'CSV'}
                    </button>
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-bookings-xlsx'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-bookings-xlsx',
                          {
                            report: 'bookings',
                            format: 'xlsx',
                            period,
                            from: period === 'custom' ? customFrom : undefined,
                            to: period === 'custom' ? customTo : undefined,
                          },
                          'bookandgo-rezervacije.xlsx'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-bookings-xlsx' ? 'Generisanje...' : 'Excel (.xlsx)'}
                    </button>
                  </div>
                </div>

                {/* 2. Realized transfers */}
                <div className="rounded-2xl border border-emerald-200 p-4 flex flex-col justify-between gap-3 bg-emerald-50/40">
                  <div>
                    <h2 className="text-sm font-bold text-emerald-950">2. Realizovani transferi</h2>
                    <p className="text-xs text-emerald-800/80 mt-1">
                      Isključivo završene vožnje (
                      {dashboardData.periodCounts.realized.toLocaleString('sr-RS')} transfera ·{' '}
                      {metrics.realizedRevenueRsd.toLocaleString('sr-RS')} RSD).
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-realized-csv'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-realized-csv',
                          {
                            report: 'realized',
                            format: 'csv',
                            period,
                            from: period === 'custom' ? customFrom : undefined,
                            to: period === 'custom' ? customTo : undefined,
                          },
                          'bookandgo-realizovani-transferi.csv'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl border border-emerald-300 bg-white hover:bg-emerald-50 text-xs font-bold text-emerald-900 disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-realized-csv' ? 'Izvoz...' : 'CSV'}
                    </button>
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-realized-xlsx'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-realized-xlsx',
                          {
                            report: 'realized',
                            format: 'xlsx',
                            period,
                            from: period === 'custom' ? customFrom : undefined,
                            to: period === 'custom' ? customTo : undefined,
                          },
                          'bookandgo-realizovani-transferi.xlsx'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-realized-xlsx' ? 'Generisanje...' : 'Excel (.xlsx)'}
                    </button>
                  </div>
                </div>

                {/* 3. Cancelled bookings */}
                <div className="rounded-2xl border border-rose-200 p-4 flex flex-col justify-between gap-3 bg-rose-50/40">
                  <div>
                    <h2 className="text-sm font-bold text-rose-950">3. Otkazane rezervacije</h2>
                    <p className="text-xs text-rose-800/80 mt-1">
                      Otkazane vožnje sa zabeleženim razlogom otkazivanja (
                      {dashboardData.periodCounts.cancelled.toLocaleString('sr-RS')} stavki).
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-cancelled-csv'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-cancelled-csv',
                          {
                            report: 'cancelled',
                            format: 'csv',
                            period,
                            from: period === 'custom' ? customFrom : undefined,
                            to: period === 'custom' ? customTo : undefined,
                          },
                          'bookandgo-otkazane-rezervacije.csv'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl border border-rose-300 bg-white hover:bg-rose-50 text-xs font-bold text-rose-900 disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-cancelled-csv' ? 'Izvoz...' : 'CSV'}
                    </button>
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-cancelled-xlsx'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-cancelled-xlsx',
                          {
                            report: 'cancelled',
                            format: 'xlsx',
                            period,
                            from: period === 'custom' ? customFrom : undefined,
                            to: period === 'custom' ? customTo : undefined,
                          },
                          'bookandgo-otkazane-rezervacije.xlsx'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-cancelled-xlsx' ? 'Generisanje...' : 'Excel (.xlsx)'}
                    </button>
                  </div>
                </div>

                {/* 4. Revenue by day & month */}
                <div className="rounded-2xl border border-slate-200 p-4 flex flex-col justify-between gap-3 bg-slate-50/60">
                  <div>
                    <h2 className="text-sm font-bold text-[#0A192F]">
                      4. Prihodi po danima i mesecima
                    </h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Ostvareni prihod od realizovanih transfera ({metrics.monthlySeries.length}{' '}
                      meseci, {metrics.dailySeries.length} dana).
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-revenue-csv'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-revenue-csv',
                          {
                            report: 'revenue',
                            format: 'csv',
                            period,
                            from: period === 'custom' ? customFrom : undefined,
                            to: period === 'custom' ? customTo : undefined,
                          },
                          'bookandgo-prihodi.csv'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-revenue-csv' ? 'Izvoz...' : 'CSV'}
                    </button>
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-revenue-xlsx'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-revenue-xlsx',
                          {
                            report: 'revenue',
                            format: 'xlsx',
                            period,
                            from: period === 'custom' ? customFrom : undefined,
                            to: period === 'custom' ? customTo : undefined,
                          },
                          'bookandgo-prihodi.xlsx'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-revenue-xlsx' ? 'Generisanje...' : 'Excel .xlsx (2 lista)'}
                    </button>
                  </div>
                </div>

                {/* 5. Clients directory */}
                <div className="rounded-2xl border border-slate-200 p-4 flex flex-col justify-between gap-3 bg-slate-50/60">
                  <div>
                    <h2 className="text-sm font-bold text-[#0A192F]">5. Evidencija klijenata</h2>
                    <p className="text-xs text-slate-500 mt-1">
                      Svi jedinstveni klijenti iz kompletne baze sa brojem rezervacija i ostvarenom vrednošću (
                      {dashboardData.totalUniqueClientsAllTime.toLocaleString('sr-RS')} klijenata).
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-clients-csv'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-clients-csv',
                          { report: 'clients', format: 'csv' },
                          'bookandgo-klijenti.csv'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-clients-csv' ? 'Izvoz...' : 'CSV'}
                    </button>
                    <button
                      type="button"
                      disabled={exportingKey === 'rep-clients-xlsx'}
                      onClick={() =>
                        void downloadServerReport(
                          'rep-clients-xlsx',
                          { report: 'clients', format: 'xlsx' },
                          'bookandgo-klijenti.xlsx'
                        )
                      }
                      className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-60 cursor-pointer"
                    >
                      {exportingKey === 'rep-clients-xlsx' ? 'Generisanje...' : 'Excel (.xlsx)'}
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* Monthly Realized Revenue Table */}
            <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm space-y-3">
              <h2 className="text-sm font-bold text-[#0A192F]">
                Mesečni pregled ostvarenog prihoda (realizovani transferi)
              </h2>
              {metrics.monthlySeries.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">Nema podataka za izabrani period.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                        <th className="py-2.5 px-3">Mesec</th>
                        <th className="py-2.5 px-3">Ukupno rez.</th>
                        <th className="py-2.5 px-3">Realizovano</th>
                        <th className="py-2.5 px-3">Otkazano</th>
                        <th className="py-2.5 px-3 text-right">Ostvareni prihod (RSD)</th>
                        <th className="py-2.5 px-3 text-right">Približno EUR</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {metrics.monthlySeries.map((m) => (
                        <tr key={m.month}>
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-800">{m.month}</td>
                          <td className="py-2.5 px-3">{m.bookingsCount}</td>
                          <td className="py-2.5 px-3 font-semibold text-emerald-700">
                            {m.realizedCount}
                          </td>
                          <td className="py-2.5 px-3 text-rose-600">{m.cancelledCount}</td>
                          <td className="py-2.5 px-3 text-right font-extrabold text-[#0A192F]">
                            {m.realizedRevenueRsd.toLocaleString('sr-RS')} RSD
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-500">
                            ~{m.realizedRevenueEur.toLocaleString('sr-RS')} €
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Website Traffic Analytics */}
            <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm space-y-4">
              <h2 className="text-sm font-bold text-[#0A192F] flex items-center gap-2">
                <Globe className="w-4 h-4 text-sky-600" />
                Posete i interakcije na sajtu ({PERIOD_LABELS[period]})
              </h2>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                  <p className="text-[11px] font-semibold text-slate-500">Pregledi stranice</p>
                  <p className="text-xl font-extrabold text-[#0A192F] mt-1">
                    {trafficStats.totalPageviews.toLocaleString('sr-RS')}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                  <p className="text-[11px] font-semibold text-slate-500">Jedinstvene sesije</p>
                  <p className="text-xl font-extrabold text-[#0A192F] mt-1">
                    {trafficStats.uniqueSessions.toLocaleString('sr-RS')}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                  <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-amber-600" />
                    Obračuni cene
                  </p>
                  <p className="text-xl font-extrabold text-[#0A192F] mt-1">
                    {trafficStats.calcCount.toLocaleString('sr-RS')}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                  <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                    <MousePointerClick className="w-3.5 h-3.5 text-emerald-600" />
                    Klikovi na kontakt
                  </p>
                  <p className="text-xl font-extrabold text-[#0A192F] mt-1">
                    {trafficStats.contactClicksCount.toLocaleString('sr-RS')}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200/80 p-3.5 space-y-2">
                  <h3 className="text-xs font-bold text-slate-700 uppercase">Izvori poseta</h3>
                  {(Object.keys(SOURCE_LABELS) as Array<keyof typeof SOURCE_LABELS>).map((src) => (
                    <div key={src} className="flex items-center justify-between text-xs">
                      <span className="text-slate-600">{SOURCE_LABELS[src]}</span>
                      <span className="font-bold text-slate-900">
                        {trafficStats.sources[src].toLocaleString('sr-RS')}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="rounded-xl border border-slate-200/80 p-3.5 space-y-2">
                  <h3 className="text-xs font-bold text-slate-700 uppercase">Jezici posetilaca</h3>
                  {(['sr', 'en', 'ru'] as const).map((lng) => (
                    <div key={lng} className="flex items-center justify-between text-xs">
                      <span className="text-slate-600 uppercase font-semibold">{lng}</span>
                      <span className="font-bold text-slate-900">
                        {trafficStats.langs[lng].toLocaleString('sr-RS')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        )}
      </main>

      {/* Booking Details Slide-Over / Modal */}
      {selectedBookingId && selectedBookingDetail && (
        <BookingDetailsModal
          booking={selectedBookingDetail}
          notification={selectedBookingDetail.resolvedNotification}
          emailNotification={selectedBookingDetail.resolvedEmailNotification}
          queueJobs={selectedBookingQueueJobs}
          history={selectedBookingHistory}
          loadingHistory={loadingBookingDetail}
          saving={savingBookingId === selectedBookingDetail.bookingId}
          resending={resendingBookingId === selectedBookingDetail.bookingId}
          resendingEmail={resendingEmailBookingId === selectedBookingDetail.bookingId}
          resendingJobId={resendingJobId}
          initialFocusCancel={modalFocusCancel}
          onClose={() => {
            setSelectedBookingId(null);
            setSelectedBookingDetail(null);
            setSelectedBookingHistory([]);
            setSelectedBookingQueueJobs([]);
            setModalFocusCancel(false);
          }}
          onSaveUpdate={(payload) =>
            handleServerUpdateBooking(selectedBookingDetail.bookingId, payload)
          }
          onResendNotification={() => handleResendNotification(selectedBookingDetail.bookingId)}
          onResendEmail={() => handleResendClientEmail(selectedBookingDetail.bookingId)}
          onResendQueueJob={(jobId) =>
            handleResendQueueJob(jobId, selectedBookingDetail.bookingId)
          }
        />
      )}
    </div>
  );
};
