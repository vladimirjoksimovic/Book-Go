import React, { useEffect, useMemo, useState } from 'react';
import {
  User,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  ArrowLeft,
  Baby,
  Check,
  Download,
  ExternalLink,
  Loader2,
  LogOut,
  Phone,
  Plane,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  OWNER_ADMIN_EMAIL,
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
} from '../firebase';
import {
  BookingStatus,
  FirestoreEventType,
  TrafficSource,
  getLocalDayString,
} from '../utils/analytics';
import { rsdToApproxEur } from '../data/zones';
import { GoogleMarkIcon, ViberIcon, WhatsAppIcon } from './Icons';

interface BookingRecord {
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
  notes: string;
  day: string;
  createdAt?: Timestamp | null;
}

interface AnalyticsEventRecord {
  id: string;
  type: FirestoreEventType;
  day: string;
  sessionId: string;
  lang: 'sr' | 'en' | 'ru';
  source: TrafficSource;
  detail: string;
  valueRsd: number;
}

type DateRangeKey = 'today' | '7d' | '30d' | 'all';
type AdminTab = 'overview' | 'bookings' | 'traffic';

interface AdminPanelProps {
  onExit: () => void;
}

const STATUS_META: Record<BookingStatus, { label: string; textClass: string }> = {
  novo: { label: 'Novo', textClass: 'text-[#9e7b00]' },
  potvrdjeno: { label: 'Potvrđeno', textClass: 'text-[#15803d]' },
  zavrseno: { label: 'Završeno', textClass: 'text-[#0d261c]' },
  otkazano: { label: 'Otkazano', textClass: 'text-[#b91c1c]' },
};

const SOURCE_LABELS: Record<TrafficSource, string> = {
  direct: 'Direktna poseta',
  google: 'Google pretraga',
  instagram: 'Instagram',
  facebook: 'Facebook',
  other: 'Ostali izvori',
};

function getCutoffDay(range: DateRangeKey): string | null {
  if (range === 'all') return null;
  const d = new Date();
  if (range === '7d') d.setDate(d.getDate() - 6);
  if (range === '30d') d.setDate(d.getDate() - 29);
  return getLocalDayString(d);
}

function getLastNDays(n: number): string[] {
  const days: string[] = [];
  const base = new Date();
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = new Date(base);
    d.setDate(base.getDate() - i);
    days.push(getLocalDayString(d));
  }
  return days;
}

function normalizeClientPhone(rawPhone: string): string {
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/[^\d]/g, '');
  if (!digits) return '';
  if (trimmed.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('0') && digits.length >= 8 && digits.length <= 10) {
    return `381${digits.slice(1)}`;
  }
  return digits;
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  // Neutralize spreadsheet formula injection
  const safe = /^[=+\-@]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

export const AdminPanel: React.FC<AdminPanelProps> = ({ onExit }) => {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [checkingRole, setCheckingRole] = useState(false);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [tab, setTab] = useState<AdminTab>('overview');
  const [range, setRange] = useState<DateRangeKey>('30d');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | BookingStatus>('all');

  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [events, setEvents] = useState<AnalyticsEventRecord[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState('');

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  // Set noindex while inside admin view
  useEffect(() => {
    const robotsMeta = document.querySelector('meta[name="robots"]');
    const prevRobots = robotsMeta?.getAttribute('content') || 'index, follow';
    robotsMeta?.setAttribute('content', 'noindex, nofollow');
    document.title = 'Book&Go — Admin panel';
    return () => {
      robotsMeta?.setAttribute('content', prevRobots);
    };
  }, []);

  // Auth readiness gate
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthError('');

      if (!nextUser) {
        setIsAdmin(false);
        setAuthReady(true);
        return;
      }

      setCheckingRole(true);
      try {
        const isVerifiedOwner =
          nextUser.email?.toLowerCase() === OWNER_ADMIN_EMAIL.toLowerCase() &&
          nextUser.emailVerified;

        if (isVerifiedOwner) {
          setIsAdmin(true);
        } else {
          try {
            const adminSnap = await getDoc(doc(db, 'admins', nextUser.uid));
            setIsAdmin(adminSnap.exists());
          } catch {
            setIsAdmin(false);
          }
        }
      } finally {
        setCheckingRole(false);
        setAuthReady(true);
      }
    });
    return unsub;
  }, []);

  // Live bookings listener (strictly gated on authReady && isAdmin, bounded limit)
  useEffect(() => {
    if (!authReady || !user || !isAdmin) return;
    setLoadingData(true);
    setDataError('');

    const bookingsQuery = query(
      collection(db, 'bookings'),
      orderBy('createdAt', 'desc'),
      limit(200)
    );

    const unsubscribe = onSnapshot(
      bookingsQuery,
      (snapshot) => {
        const rows: BookingRecord[] = snapshot.docs.map((snap) => {
          const d = snap.data();
          return {
            bookingId: String(d.bookingId || snap.id),
            status: (d.status as BookingStatus) || 'novo',
            channel: d.channel === 'viber' ? 'viber' : 'whatsapp',
            lang: d.lang === 'en' || d.lang === 'ru' ? d.lang : 'sr',
            direction: d.direction === 'from_airport' ? 'from_airport' : 'to_airport',
            pickupAddress: String(d.pickupAddress || ''),
            dropoffAddress: String(d.dropoffAddress || ''),
            zoneLabel: String(d.zoneLabel || ''),
            distanceKm: Number(d.distanceKm || 0),
            totalRsd: Number(d.totalRsd || 0),
            approxEur: Number(d.approxEur || 0),
            date: String(d.date || ''),
            time: String(d.time || ''),
            passengers: Number(d.passengers || 1),
            bags: Number(d.bags || 0),
            extraStopsCount: Number(d.extraStopsCount || 0),
            extraAddresses: Array.isArray(d.extraAddresses) ? d.extraAddresses.map(String) : [],
            childSeat: Boolean(d.childSeat),
            flight: String(d.flight || ''),
            firstName: String(d.firstName || ''),
            lastName: String(d.lastName || ''),
            phone: String(d.phone || ''),
            notes: String(d.notes || ''),
            day: String(d.day || ''),
            createdAt: (d.createdAt as Timestamp) || null,
          };
        });
        setBookings(rows);
        setLoadingData(false);
      },
      (err) => {
        setLoadingData(false);
        setDataError('Nije moguće učitati rezervacije. Proverite prava pristupa.');
        try {
          handleFirestoreError(err, OperationType.LIST, 'bookings');
        } catch {
          // Logged with structured context; keep UI error visible
        }
      }
    );

    return unsubscribe;
  }, [authReady, user, isAdmin]);

  // One-time bounded fetch for analytics_events (quota-efficient)
  useEffect(() => {
    if (!authReady || !user || !isAdmin) return;
    let active = true;

    const loadAnalytics = async () => {
      try {
        const cutoff30 = getCutoffDay('30d');
        const eventsQuery =
          range === 'all'
            ? query(collection(db, 'analytics_events'), orderBy('createdAt', 'desc'), limit(1000))
            : query(
                collection(db, 'analytics_events'),
                where('day', '>=', cutoff30 || '2020-01-01'),
                orderBy('day', 'desc'),
                limit(1000)
              );

        const snap = await getDocs(eventsQuery);
        if (!active) return;

        const parsed: AnalyticsEventRecord[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            type: (d.type as FirestoreEventType) || 'pageview',
            day: String(d.day || ''),
            sessionId: String(d.sessionId || ''),
            lang: d.lang === 'en' || d.lang === 'ru' ? d.lang : 'sr',
            source: (d.source as TrafficSource) || 'direct',
            detail: String(d.detail || ''),
            valueRsd: Number(d.valueRsd || 0),
          };
        });
        setEvents(parsed);
      } catch (err) {
        if (!active) return;
        try {
          handleFirestoreError(err, OperationType.LIST, 'analytics_events');
        } catch {
          // Keep dashboard usable even if analytics query fails
        }
      }
    };

    void loadAnalytics();
    return () => {
      active = false;
    };
  }, [authReady, user, isAdmin, range, refreshTick]);

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError('Prijava nije uspela. Dozvolite iskačući prozor i pokušajte ponovo.');
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  const handleUpdateBooking = async (
    booking: BookingRecord,
    nextStatus: BookingStatus,
    nextNotes: string
  ) => {
    setSavingId(booking.bookingId);
    const cleanedNotes = nextNotes.replace(/\s+/g, ' ').trim().slice(0, 240);
    try {
      await updateDoc(doc(db, 'bookings', booking.bookingId), {
        status: nextStatus,
        notes: cleanedNotes,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      setDataError('Izmena nije sačuvana. Proverite internet vezu i pokušajte ponovo.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `bookings/${booking.bookingId}`);
      } catch {
        // Handled cleanly
      }
    } finally {
      setSavingId(null);
    }
  };

  const handleDeleteBooking = async (bookingId: string) => {
    setSavingId(bookingId);
    try {
      await deleteDoc(doc(db, 'bookings', bookingId));
      setConfirmDeleteId(null);
      if (expandedId === bookingId) setExpandedId(null);
    } catch (err) {
      setDataError('Brisanje nije uspelo.');
      try {
        handleFirestoreError(err, OperationType.DELETE, `bookings/${bookingId}`);
      } catch {
        // Handled cleanly
      }
    } finally {
      setSavingId(null);
    }
  };

  const cutoffDay = useMemo(() => getCutoffDay(range), [range]);

  const filteredEvents = useMemo(() => {
    if (!cutoffDay) return events;
    return events.filter((e) => e.day >= cutoffDay);
  }, [events, cutoffDay]);

  const filteredBookingsByRange = useMemo(() => {
    if (!cutoffDay) return bookings;
    return bookings.filter((b) => (b.day || b.date) >= cutoffDay);
  }, [bookings, cutoffDay]);

  const kpis = useMemo(() => {
    const pageviews = filteredEvents.filter((e) => e.type === 'pageview');
    const uniqueSessions = new Set(pageviews.map((e) => e.sessionId)).size;
    const priceCalcs = filteredEvents.filter((e) => e.type === 'calculate_price').length;
    const contactClicks = filteredEvents.filter((e) => e.type === 'contact_click');

    const totalBookings = filteredBookingsByRange.length;
    const newBookings = filteredBookingsByRange.filter((b) => b.status === 'novo').length;
    const activeRevenueRsd = filteredBookingsByRange
      .filter((b) => b.status !== 'otkazano')
      .reduce((acc, b) => acc + b.totalRsd, 0);

    const conversionRate =
      priceCalcs > 0 ? Math.min(100, Math.round((totalBookings / priceCalcs) * 100)) : 0;

    const contactBreakdown = {
      whatsapp: contactClicks.filter((c) => c.detail.startsWith('whatsapp')).length,
      viber: contactClicks.filter((c) => c.detail.startsWith('viber')).length,
      phone: contactClicks.filter((c) => c.detail.startsWith('phone')).length,
      email: contactClicks.filter((c) => c.detail.startsWith('email')).length,
    };

    const sourceBreakdown: Record<TrafficSource, number> = {
      direct: 0,
      google: 0,
      instagram: 0,
      facebook: 0,
      other: 0,
    };
    for (const pv of pageviews) {
      sourceBreakdown[pv.source] = (sourceBreakdown[pv.source] || 0) + 1;
    }

    const langBreakdown = { sr: 0, en: 0, ru: 0 };
    for (const pv of pageviews) {
      langBreakdown[pv.lang] = (langBreakdown[pv.lang] || 0) + 1;
    }

    return {
      pageviewsCount: pageviews.length,
      uniqueSessions,
      priceCalcs,
      totalBookings,
      newBookings,
      activeRevenueRsd,
      activeRevenueEur: rsdToApproxEur(activeRevenueRsd),
      conversionRate,
      contactClicksTotal: contactClicks.length,
      contactBreakdown,
      sourceBreakdown,
      langBreakdown,
    };
  }, [filteredEvents, filteredBookingsByRange]);

  const dailySeries = useMemo(() => {
    const days = getLastNDays(14);
    const visitsByDay = new Map<string, number>();
    const bookingsByDay = new Map<string, number>();

    for (const e of events) {
      if (e.type === 'pageview') {
        visitsByDay.set(e.day, (visitsByDay.get(e.day) || 0) + 1);
      }
    }
    for (const b of bookings) {
      const key = b.day || b.date;
      bookingsByDay.set(key, (bookingsByDay.get(key) || 0) + 1);
    }

    const items = days.map((day) => ({
      day,
      shortLabel: `${day.slice(8, 10)}.${day.slice(5, 7)}.`,
      visits: visitsByDay.get(day) || 0,
      bookings: bookingsByDay.get(day) || 0,
    }));

    const maxVisits = Math.max(1, ...items.map((i) => i.visits));
    const maxBookings = Math.max(1, ...items.map((i) => i.bookings));
    return { items, maxVisits, maxBookings };
  }, [events, bookings]);

  const visibleBookings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return bookings.filter((b) => {
      if (statusFilter !== 'all' && b.status !== statusFilter) return false;
      if (!q) return true;
      const hay = [
        b.bookingId,
        b.firstName,
        b.lastName,
        b.phone,
        b.pickupAddress,
        b.dropoffAddress,
        b.flight,
        b.date,
        b.notes,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [bookings, searchQuery, statusFilter]);

  const handleExportCsv = () => {
    const headers = [
      'Šifra',
      'Status',
      'Datum',
      'Vreme',
      'Smer',
      'Polazak',
      'Odredište',
      'Zona',
      'Km',
      'Cena RSD',
      'Cena EUR',
      'Putnik',
      'Telefon',
      'Kanal',
      'Putnici',
      'Prtljag',
      'Dečije sedište',
      'Let',
      'Napomena',
    ];
    const rows = visibleBookings.map((b) => [
      b.bookingId,
      STATUS_META[b.status].label,
      b.date,
      b.time,
      b.direction === 'to_airport' ? 'Do aerodroma' : 'Od aerodroma',
      b.pickupAddress,
      b.dropoffAddress,
      b.zoneLabel,
      b.distanceKm,
      b.totalRsd,
      b.approxEur,
      `${b.firstName} ${b.lastName}`,
      b.phone,
      b.channel,
      b.passengers,
      b.bags,
      b.childSeat ? 'Da' : 'Ne',
      b.flight,
      b.notes,
    ]);

    const csvContent =
      '\uFEFF' +
      [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `bookandgo-rezervacije-${getLocalDayString()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Loading auth state
  if (!authReady || checkingRole) {
    return (
      <div className="min-h-screen bg-[#f4f7f5] flex items-center justify-center p-6">
        <div className="flex items-center gap-3 text-sm font-semibold text-[#0d261c]">
          <Loader2 className="w-5 h-5 animate-spin text-[#9e7b00]" />
          <span>Provera pristupa...</span>
        </div>
      </div>
    );
  }

  // Signed-out login screen
  if (!user) {
    return (
      <div className="min-h-screen bg-[#f4f7f5] flex flex-col items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white border border-[#dfe7e2] rounded-2xl p-7 sm:p-8">
          <div className="flex items-center gap-2.5 font-display font-extrabold text-xl text-[#0d261c] mb-6">
            <span className="w-9 h-9 rounded-xl bg-[#ffd43b] text-[#0d261c] grid place-items-center -rotate-6">
              <Plane className="w-5 h-5" />
            </span>
            <span>
              Book<span className="text-[#c99f08]">&amp;</span>Go Admin
            </span>
          </div>

          <h1 className="font-display font-extrabold text-2xl text-[#0d261c] tracking-tight mb-2">
            Prijava za vlasnika
          </h1>
          <p className="text-sm text-[#5a6b63] leading-relaxed mb-6">
            Pristup statistici poseta, obračunima cena i listi svih rezervacija dozvoljen je isključivo ovlašćenom Google nalogu.
          </p>

          {authError && (
            <div className="mb-4 text-xs font-semibold text-[#b91c1c] bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
              {authError}
            </div>
          )}

          <button
            type="button"
            disabled={signingIn}
            onClick={handleGoogleSignIn}
            className="w-full inline-flex items-center justify-center gap-2.5 bg-[#0d261c] hover:bg-[#153a2b] disabled:opacity-60 text-white px-5 py-3 rounded-xl font-bold text-sm transition-colors cursor-pointer"
          >
            {signingIn ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#ffd43b]" />
            ) : (
              <GoogleMarkIcon className="w-4 h-4" />
            )}
            <span>Prijavi se Google nalogom</span>
          </button>

          <button
            type="button"
            onClick={onExit}
            className="w-full mt-3 inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-[#5a6b63] hover:text-[#0d261c] py-2 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Nazad na sajt</span>
          </button>
        </div>
      </div>
    );
  }

  // Signed in, but NOT authorized admin
  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-[#f4f7f5] flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white border border-[#dfe7e2] rounded-2xl p-7 text-center">
          <div className="w-11 h-11 rounded-xl bg-red-50 text-[#b91c1c] grid place-items-center mx-auto mb-4">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <h1 className="font-display font-extrabold text-xl text-[#0d261c] mb-2">
            Pristup odbijen
          </h1>
          <p className="text-sm text-[#5a6b63] mb-1">
            Nalog <strong className="text-[#0d261c]">{user.email}</strong> nema ovlašćenje za Book&amp;Go Admin panel.
          </p>
          <p className="text-xs text-[#5a6b63] mb-6">
            Odjavite se i prijavite sa Google nalogom vlasnika sajta.
          </p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 bg-[#0d261c] hover:bg-[#153a2b] text-[#ffd43b] px-4 py-2.5 rounded-xl font-bold text-sm cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Promeni nalog</span>
            </button>
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 border border-[#dfe7e2] bg-white hover:bg-[#f4f7f5] text-[#0d261c] px-4 py-2.5 rounded-xl font-bold text-sm cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Nazad na sajt</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f4f7f5] text-[#13211b] flex flex-col">
      {/* 3-Zone Executive Top Bar */}
      <header className="h-16 bg-[#0d261c] text-white border-b border-[#ffd43b]/15 sticky top-0 z-30">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 h-full flex items-center justify-between gap-4 sm:gap-8">
          <div className="inline-flex items-center gap-2.5 font-display font-extrabold text-lg tracking-tight whitespace-nowrap shrink-0">
            <span className="w-8 h-8 rounded-lg bg-[#ffd43b] text-[#0d261c] grid place-items-center -rotate-6">
              <Plane className="w-4 h-4" />
            </span>
            <span>
              Book<span className="text-[#ffd43b]">&amp;</span>Go
              <span className="text-[#9bb5a9] font-semibold"> / Admin</span>
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-6 text-sm font-semibold text-[#dce8e2]">
            {(
              [
                ['overview', 'Pregled'],
                ['bookings', `Rezervacije (${bookings.length})`],
                ['traffic', 'Posete i izvori'],
              ] as [AdminTab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === key
                    ? 'border-[#ffd43b] text-[#ffd43b]'
                    : 'border-transparent text-[#dce8e2] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold text-[#dce8e2] hover:text-white hover:bg-white/10 transition-colors whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Nazad na sajt</span>
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              title={user.email || 'Odjava'}
              className="inline-flex items-center gap-1.5 bg-[#ffd43b] hover:bg-[#ffe270] text-[#0d261c] px-3.5 py-2 rounded-lg text-xs font-extrabold transition-colors whitespace-nowrap cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Odjava</span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Tab Switcher */}
      <div className="md:hidden bg-white border-b border-[#dfe7e2] px-4 py-2 flex items-center gap-1">
        {(
          [
            ['overview', 'Pregled'],
            ['bookings', `Rezervacije (${bookings.length})`],
            ['traffic', 'Posete'],
          ] as [AdminTab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`flex-1 py-2 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
              tab === key ? 'bg-[#0d261c] text-[#ffd43b]' : 'text-[#5a6b63]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <main className="flex-1 max-w-[1280px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {/* Toolbar: Period selector + refresh */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display font-extrabold text-xl sm:text-2xl text-[#0d261c] tracking-tight">
              {tab === 'overview'
                ? 'Pregled poslovanja'
                : tab === 'bookings'
                ? 'Lista rezervacija'
                : 'Posete i izvori saobraćaja'}
            </h1>
            <p className="text-xs text-[#5a6b63] mt-0.5">
              Prijavljen nalog: {user.email}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div
              className="inline-flex items-center bg-white border border-[#dfe7e2] rounded-xl p-1 gap-0.5"
              role="group"
              aria-label="Period"
            >
              {(
                [
                  ['today', 'Danas'],
                  ['7d', '7 dana'],
                  ['30d', '30 dana'],
                  ['all', 'Sve'],
                ] as [DateRangeKey, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRange(key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                    range === key
                      ? 'bg-[#0d261c] text-[#ffd43b]'
                      : 'text-[#5a6b63] hover:text-[#0d261c]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setRefreshTick((n) => n + 1)}
              title="Osveži statistiku"
              className="inline-flex items-center gap-1.5 bg-white border border-[#dfe7e2] hover:border-[#0d261c] text-[#0d261c] px-3 py-2 rounded-xl text-xs font-bold cursor-pointer transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Osveži</span>
            </button>
          </div>
        </div>

        {dataError && (
          <div className="bg-red-50 border border-red-200 text-[#b91c1c] rounded-xl px-4 py-3 text-sm font-medium">
            {dataError}
          </div>
        )}

        {/* 4-Column KPI Strip */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-[#dfe7e2] rounded-xl p-5">
            <p className="text-xs font-semibold text-[#5a6b63]">Posete sajtu</p>
            <p className="font-display font-extrabold text-3xl text-[#0d261c] mt-1.5 tabular-nums">
              {kpis.pageviewsCount.toLocaleString('sr-RS')}
            </p>
            <p className="text-xs text-[#5a6b63] mt-1 tabular-nums">
              {kpis.uniqueSessions.toLocaleString('sr-RS')} jedinstvenih sesija
            </p>
          </div>

          <div className="bg-white border border-[#dfe7e2] rounded-xl p-5">
            <p className="text-xs font-semibold text-[#5a6b63]">Izračunate cene</p>
            <p className="font-display font-extrabold text-3xl text-[#0d261c] mt-1.5 tabular-nums">
              {kpis.priceCalcs.toLocaleString('sr-RS')}
            </p>
            <p className="text-xs text-[#5a6b63] mt-1 tabular-nums">
              {kpis.conversionRate}% prelazi u rezervaciju
            </p>
          </div>

          <div className="bg-white border border-[#dfe7e2] rounded-xl p-5">
            <p className="text-xs font-semibold text-[#5a6b63]">Zakazane vožnje</p>
            <p className="font-display font-extrabold text-3xl text-[#0d261c] mt-1.5 tabular-nums">
              {kpis.totalBookings.toLocaleString('sr-RS')}
            </p>
            <p className="text-xs text-[#5a6b63] mt-1 tabular-nums">
              {kpis.newBookings} novih čeka potvrdu · {kpis.contactClicksTotal} direktnih klikova
            </p>
          </div>

          <div className="bg-white border border-[#dfe7e2] rounded-xl p-5">
            <p className="text-xs font-semibold text-[#5a6b63]">Vrednost rezervacija</p>
            <p className="font-display font-extrabold text-3xl text-[#0d261c] mt-1.5 tabular-nums">
              {kpis.activeRevenueRsd.toLocaleString('sr-RS')}{' '}
              <span className="text-base font-bold text-[#5a6b63]">RSD</span>
            </p>
            <p className="text-xs text-[#5a6b63] mt-1 tabular-nums">
              ≈ {kpis.activeRevenueEur.toLocaleString('sr-RS')} EUR (bez otkazanih)
            </p>
          </div>
        </section>

        {/* Overview & Traffic Charts */}
        {(tab === 'overview' || tab === 'traffic') && (
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* 14-Day Daily Bar Chart */}
            <div className="lg:col-span-8 bg-white border border-[#dfe7e2] rounded-xl p-5 sm:p-6">
              <div className="flex items-center justify-between gap-4 mb-5">
                <div>
                  <h2 className="font-display font-bold text-base text-[#0d261c]">
                    Posete i rezervacije (poslednjih 14 dana)
                  </h2>
                  <p className="text-xs text-[#5a6b63] mt-0.5">
                    Tamnozeleno: posete · Zlatno: zakazane vožnje
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-14 gap-1.5 sm:gap-2 items-end h-44 pt-4 border-b border-[#dfe7e2]">
                {dailySeries.items.map((item) => {
                  const visitPct = Math.round((item.visits / dailySeries.maxVisits) * 100);
                  const bookPct = Math.round((item.bookings / dailySeries.maxBookings) * 100);
                  return (
                    <div
                      key={item.day}
                      title={`${item.shortLabel} — Posete: ${item.visits}, Rezervacije: ${item.bookings}`}
                      className="flex flex-col items-center justify-end h-full gap-1 group"
                    >
                      <div className="w-full flex items-end justify-center gap-0.5 h-32">
                        <div
                          className="w-1/2 max-w-[14px] rounded-t bg-[#0d261c]/85 transition-opacity group-hover:opacity-100"
                          style={{ height: `${item.visits > 0 ? Math.max(8, visitPct) : 2}%` }}
                        />
                        <div
                          className="w-1/2 max-w-[14px] rounded-t bg-[#ffd43b] border border-[#c99f08]/40"
                          style={{ height: `${item.bookings > 0 ? Math.max(10, bookPct) : 0}%` }}
                        />
                      </div>
                      <span className="text-[10px] font-medium text-[#5a6b63] tabular-nums pb-1">
                        {item.shortLabel.slice(0, 5)}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <span className="text-[#5a6b63] block">Klikovi WhatsApp</span>
                  <strong className="text-[#0d261c] text-sm tabular-nums">
                    {kpis.contactBreakdown.whatsapp}
                  </strong>
                </div>
                <div>
                  <span className="text-[#5a6b63] block">Klikovi Viber</span>
                  <strong className="text-[#0d261c] text-sm tabular-nums">
                    {kpis.contactBreakdown.viber}
                  </strong>
                </div>
                <div>
                  <span className="text-[#5a6b63] block">Klikovi Telefon</span>
                  <strong className="text-[#0d261c] text-sm tabular-nums">
                    {kpis.contactBreakdown.phone}
                  </strong>
                </div>
                <div>
                  <span className="text-[#5a6b63] block">Klikovi Email</span>
                  <strong className="text-[#0d261c] text-sm tabular-nums">
                    {kpis.contactBreakdown.email}
                  </strong>
                </div>
              </div>
            </div>

            {/* Traffic Sources & Language Breakdown */}
            <div className="lg:col-span-4 bg-white border border-[#dfe7e2] rounded-xl p-5 sm:p-6 flex flex-col justify-between gap-6">
              <div>
                <h2 className="font-display font-bold text-base text-[#0d261c] mb-4">
                  Izvori poseta
                </h2>
                <div className="space-y-3">
                  {(Object.keys(SOURCE_LABELS) as TrafficSource[]).map((src) => {
                    const count = kpis.sourceBreakdown[src] || 0;
                    const pct =
                      kpis.pageviewsCount > 0 ? Math.round((count / kpis.pageviewsCount) * 100) : 0;
                    return (
                      <div key={src}>
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="font-medium text-[#13211b]">{SOURCE_LABELS[src]}</span>
                          <span className="text-[#5a6b63] tabular-nums">
                            {count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 bg-[#edf2ef] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[#0d261c] rounded-full"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="pt-4 border-t border-[#dfe7e2]">
                <h3 className="text-xs font-bold text-[#5a6b63] mb-2.5">Jezici posetilaca</h3>
                <div className="flex items-center justify-between text-xs text-[#13211b] tabular-nums">
                  <span>Srpski: <strong>{kpis.langBreakdown.sr}</strong></span>
                  <span className="text-[#dfe7e2]" aria-hidden="true">|</span>
                  <span>English: <strong>{kpis.langBreakdown.en}</strong></span>
                  <span className="text-[#dfe7e2]" aria-hidden="true">|</span>
                  <span>Русский: <strong>{kpis.langBreakdown.ru}</strong></span>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Bookings Table Section */}
        {(tab === 'overview' || tab === 'bookings') && (
          <section className="bg-white border border-[#dfe7e2] rounded-xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-[#dfe7e2] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 text-[#5a6b63] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Pretraga po imenu, telefonu, adresi, letu..."
                    className="w-full pl-9 pr-3 py-2 text-sm border border-[#dfe7e2] rounded-xl bg-[#f9fbfa] focus:outline-none focus:border-[#0d261c]"
                  />
                </div>

                <div className="inline-flex items-center bg-[#f4f7f5] border border-[#dfe7e2] rounded-xl p-1 gap-0.5 overflow-x-auto">
                  {(
                    [
                      ['all', 'Sve'],
                      ['novo', 'Novo'],
                      ['potvrdjeno', 'Potvrđeno'],
                      ['zavrseno', 'Završeno'],
                      ['otkazano', 'Otkazano'],
                    ] as ['all' | BookingStatus, string][]
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setStatusFilter(key)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                        statusFilter === key
                          ? 'bg-white text-[#0d261c] shadow-xs'
                          : 'text-[#5a6b63] hover:text-[#0d261c]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                disabled={visibleBookings.length === 0}
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 border border-[#dfe7e2] hover:border-[#0d261c] disabled:opacity-40 text-[#0d261c] px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Preuzmi CSV</span>
              </button>
            </div>

            {loadingData ? (
              <div className="p-8 text-center text-sm text-[#5a6b63] flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-[#9e7b00]" />
                <span>Učitavanje rezervacija...</span>
              </div>
            ) : visibleBookings.length === 0 ? (
              <div className="p-10 text-center">
                <p className="font-display font-bold text-base text-[#0d261c] mb-1">
                  Nema rezervacija za prikaz
                </p>
                <p className="text-sm text-[#5a6b63]">
                  Čim putnik popuni kalkulator na sajtu i klikne zakazivanje, vožnja će se pojaviti ovde u realnom vremenu.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[#dfe7e2] bg-[#f9fbfa] text-xs font-bold text-[#5a6b63]">
                      <th className="py-3 px-4">Termin / Šifra</th>
                      <th className="py-3 px-4">Putnik</th>
                      <th className="py-3 px-4">Ruta</th>
                      <th className="py-3 px-4 text-right">Cena</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Detalji</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#edf2ef]">
                    {visibleBookings.map((b) => {
                      const isExpanded = expandedId === b.bookingId;
                      const currentNote = noteDrafts[b.bookingId] ?? b.notes;
                      const digits = normalizeClientPhone(b.phone);
                      const waReplyHref = digits
                        ? `https://wa.me/${digits}?text=${encodeURIComponent(
                            `Poštovani ${b.firstName}, potvrđujemo Vašu Book&Go rezervaciju #${b.bookingId} za ${b.date} u ${b.time}. Fiksna cena: ${b.totalRsd.toLocaleString('sr-RS')} RSD.`
                          )}`
                        : '';
                      const viberReplyHref = digits ? `viber://chat?number=%2B${digits}` : '';

                      return (
                        <React.Fragment key={b.bookingId}>
                          <tr className="hover:bg-[#f9fbfa] transition-colors">
                            <td className="py-3 px-4 whitespace-nowrap align-top">
                              <div className="font-bold text-[#0d261c] tabular-nums">
                                {b.date} · {b.time}
                              </div>
                              <div className="text-xs text-[#5a6b63] font-mono">
                                {b.bookingId} · {b.channel === 'whatsapp' ? 'WhatsApp' : 'Viber'}
                              </div>
                            </td>

                            <td className="py-3 px-4 align-top">
                              <div className="font-bold text-[#0d261c]">
                                {b.firstName} {b.lastName}
                              </div>
                              <a
                                href={`tel:${b.phone}`}
                                className="text-xs text-[#5a6b63] hover:text-[#0d261c] tabular-nums"
                              >
                                {b.phone}
                              </a>
                            </td>

                            <td className="py-3 px-4 align-top max-w-xs">
                              <div className="text-xs font-semibold text-[#0d261c] truncate" title={b.pickupAddress}>
                                {b.pickupAddress}
                              </div>
                              <div className="text-xs text-[#5a6b63] truncate" title={b.dropoffAddress}>
                                → {b.dropoffAddress}
                              </div>
                              <div className="text-[11px] text-[#5a6b63] mt-0.5 tabular-nums">
                                {b.zoneLabel} · {b.distanceKm.toFixed(1)} km · {b.passengers} put. · {b.bags} prtlj.
                                {b.flight ? ` · Let ${b.flight}` : ''}
                              </div>
                            </td>

                            <td className="py-3 px-4 text-right whitespace-nowrap align-top">
                              <div className="font-extrabold text-[#0d261c] tabular-nums">
                                {b.totalRsd.toLocaleString('sr-RS')} RSD
                              </div>
                              <div className="text-xs text-[#5a6b63] tabular-nums">
                                ≈ {b.approxEur} EUR
                              </div>
                            </td>

                            <td className="py-3 px-4 whitespace-nowrap align-top">
                              <select
                                aria-label={`Status za ${b.bookingId}`}
                                value={b.status}
                                disabled={savingId === b.bookingId}
                                onChange={(e) =>
                                  void handleUpdateBooking(
                                    b,
                                    e.target.value as BookingStatus,
                                    currentNote
                                  )
                                }
                                className={`text-xs font-bold bg-[#f9fbfa] border border-[#dfe7e2] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#0d261c] cursor-pointer ${STATUS_META[b.status].textClass}`}
                              >
                                <option value="novo">Novo</option>
                                <option value="potvrdjeno">Potvrđeno</option>
                                <option value="zavrseno">Završeno</option>
                                <option value="otkazano">Otkazano</option>
                              </select>
                            </td>

                            <td className="py-3 px-4 text-right whitespace-nowrap align-top">
                              <button
                                type="button"
                                onClick={() => setExpandedId(isExpanded ? null : b.bookingId)}
                                className="text-xs font-bold text-[#0d261c] hover:text-[#9e7b00] underline cursor-pointer"
                              >
                                {isExpanded ? 'Sakrij' : 'Otvori'}
                              </button>
                            </td>
                          </tr>

                          {isExpanded && (
                            <tr className="bg-[#f9fbfa]">
                              <td colSpan={6} className="px-4 py-4">
                                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                                  <div className="lg:col-span-6 space-y-1.5 text-xs text-[#394a42]">
                                    <p>
                                      <strong className="text-[#0d261c]">Polazak:</strong> {b.pickupAddress}
                                    </p>
                                    <p>
                                      <strong className="text-[#0d261c]">Odredište:</strong> {b.dropoffAddress}
                                    </p>
                                    {b.extraAddresses.length > 0 && (
                                      <p>
                                        <strong className="text-[#0d261c]">Usputne adrese:</strong>{' '}
                                        {b.extraAddresses.join(' / ')}
                                      </p>
                                    )}
                                    <div className="flex flex-wrap items-center gap-4 pt-1 text-[#5a6b63]">
                                      <span>Broj leta: <strong className="text-[#0d261c]">{b.flight || 'Nije unet'}</strong></span>
                                      {b.childSeat && (
                                        <span className="inline-flex items-center gap-1 text-[#0d261c] font-semibold">
                                          <Baby className="w-3.5 h-3.5 text-[#9e7b00]" />
                                          Dečije sedište (besplatno)
                                        </span>
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 pt-2">
                                      <a
                                        href={`tel:${b.phone}`}
                                        className="inline-flex items-center gap-1.5 bg-[#0d261c] text-white px-3 py-1.5 rounded-lg text-xs font-bold"
                                      >
                                        <Phone className="w-3.5 h-3.5 text-[#ffd43b]" />
                                        <span>Pozovi</span>
                                      </a>
                                      {waReplyHref && (
                                        <a
                                          href={waReplyHref}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="inline-flex items-center gap-1.5 bg-[#189b52] text-white px-3 py-1.5 rounded-lg text-xs font-bold"
                                        >
                                          <WhatsAppIcon className="w-3.5 h-3.5" />
                                          <span>Odgovori na WhatsApp</span>
                                          <ExternalLink className="w-3 h-3" />
                                        </a>
                                      )}
                                      {viberReplyHref && (
                                        <a
                                          href={viberReplyHref}
                                          className="inline-flex items-center gap-1.5 bg-[#6b56a3] text-white px-3 py-1.5 rounded-lg text-xs font-bold"
                                        >
                                          <ViberIcon className="w-3.5 h-3.5" />
                                          <span>Otvori Viber</span>
                                        </a>
                                      )}
                                    </div>
                                  </div>

                                  <div className="lg:col-span-6 space-y-2">
                                    <label
                                      htmlFor={`note-${b.bookingId}`}
                                      className="block text-xs font-bold text-[#0d261c]"
                                    >
                                      Interna napomena (npr. vozač, način plaćanja)
                                    </label>
                                    <div className="flex items-center gap-2">
                                      <input
                                        id={`note-${b.bookingId}`}
                                        type="text"
                                        maxLength={240}
                                        value={currentNote}
                                        onChange={(e) =>
                                          setNoteDrafts((prev) => ({
                                            ...prev,
                                            [b.bookingId]: e.target.value,
                                          }))
                                        }
                                        placeholder="Unesite kratku napomenu..."
                                        className="flex-1 px-3 py-2 text-xs bg-white border border-[#dfe7e2] rounded-lg focus:outline-none focus:border-[#0d261c]"
                                      />
                                      <button
                                        type="button"
                                        disabled={savingId === b.bookingId}
                                        onClick={() =>
                                          void handleUpdateBooking(b, b.status, currentNote)
                                        }
                                        className="inline-flex items-center gap-1 bg-[#0d261c] hover:bg-[#153a2b] text-[#ffd43b] px-3 py-2 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer"
                                      >
                                        <Check className="w-3.5 h-3.5" />
                                        <span>Sačuvaj</span>
                                      </button>
                                    </div>

                                    <div className="pt-2 flex justify-end">
                                      {confirmDeleteId === b.bookingId ? (
                                        <div className="inline-flex items-center gap-2 text-xs">
                                          <span className="text-[#b91c1c] font-semibold">
                                            Obrisati rezervaciju?
                                          </span>
                                          <button
                                            type="button"
                                            disabled={savingId === b.bookingId}
                                            onClick={() => void handleDeleteBooking(b.bookingId)}
                                            className="px-2.5 py-1 rounded-lg bg-[#b91c1c] text-white font-bold cursor-pointer"
                                          >
                                            Da, obriši
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteId(null)}
                                            className="px-2.5 py-1 rounded-lg border border-[#dfe7e2] bg-white text-[#5a6b63] font-bold cursor-pointer"
                                          >
                                            Odustani
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteId(b.bookingId)}
                                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#b91c1c] hover:underline cursor-pointer"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                          <span>Obriši unos</span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
};
