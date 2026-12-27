import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Baby,
  Briefcase,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  History,
  Lock,
  Mail,
  MapPin,
  MessageSquare,
  Phone,
  Plane,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import type { BookingStatus } from '../../utils/analytics';
import {
  BUSINESS_STATUS_LABELS,
  BUSINESS_STATUS_OPTIONS,
  NOTIFICATION_CHANNEL_LABELS,
  NOTIFICATION_STATUS_LABELS,
  QUEUE_JOB_LAST_RESULT_LABELS,
  QUEUE_JOB_MESSAGE_TYPE_LABELS,
  QUEUE_JOB_STATUS_LABELS,
  formatAdminDistanceKm,
  type AdminBookingRecord,
  type BookingHistoryRecord,
  type QueueJobStatus,
  type QueueJobSummaryRecord,
  type ResolvedEmailNotificationMeta,
  type ResolvedNotificationMeta,
} from '../../utils/adminAnalytics';
import {
  buildViberLink,
  buildWhatsAppLink,
  formatClientConfirmationMessage,
} from '../../utils/messagingTemplates';
import { ViberIcon, WhatsAppIcon } from '../Icons';

interface BookingDetailsModalProps {
  booking: AdminBookingRecord;
  notification: ResolvedNotificationMeta;
  emailNotification?: ResolvedEmailNotificationMeta;
  queueJobs?: QueueJobSummaryRecord[];
  history: BookingHistoryRecord[];
  loadingHistory?: boolean;
  saving: boolean;
  resending: boolean;
  resendingEmail?: boolean;
  resendingJobId?: string | null;
  initialFocusCancel?: boolean;
  onClose: () => void;
  onSaveUpdate: (payload: {
    status: BookingStatus;
    internalNotes: string;
    cancellationReason: string;
  }) => Promise<boolean>;
  onResendNotification: () => Promise<void>;
  onResendEmail?: () => Promise<void>;
  onResendQueueJob?: (jobId: string) => Promise<void>;
}

const QUEUE_STATUS_BADGE_STYLES: Record<QueueJobStatus, string> = {
  pending: 'bg-slate-100 text-slate-700 border-slate-200',
  processing: 'bg-sky-50 text-sky-800 border-sky-200',
  sent: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  retry: 'bg-amber-50 text-amber-800 border-amber-200',
  failed: 'bg-rose-50 text-rose-700 border-rose-200',
  dead_letter: 'bg-rose-100 text-rose-900 border-rose-300',
};

const STATUS_BADGE_STYLES: Record<BookingStatus, string> = {
  novo: 'bg-amber-50 text-amber-800 border-amber-200',
  potvrdjeno: 'bg-sky-50 text-sky-800 border-sky-200',
  u_realizaciji: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  zavrseno: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  otkazano: 'bg-rose-50 text-rose-800 border-rose-200',
};

const HISTORY_ACTION_LABELS: Record<BookingHistoryRecord['action'], string> = {
  status_change: 'Promena statusa',
  internal_note: 'Interna napomena',
  cancel: 'Otkazivanje rezervacije',
  notification_resend: 'Ponovno slanje obaveštenja',
};

function formatIsoDateTime(iso?: string): string {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString('sr-RS', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const BookingDetailsModal: React.FC<BookingDetailsModalProps> = ({
  booking,
  notification,
  emailNotification,
  queueJobs = [],
  history,
  loadingHistory = false,
  saving,
  resending,
  resendingEmail = false,
  resendingJobId = null,
  initialFocusCancel = false,
  onClose,
  onSaveUpdate,
  onResendNotification,
  onResendEmail,
  onResendQueueJob,
}) => {
  const [status, setStatus] = useState<BookingStatus>(
    initialFocusCancel ? 'otkazano' : booking.status
  );
  const [internalNotes, setInternalNotes] = useState(booking.internalNotes || '');
  const [cancellationReason, setCancellationReason] = useState(booking.cancellationReason || '');
  const [validationError, setValidationError] = useState<string | null>(null);

  // Client confirmation composer state (manual review & edit before opening WhatsApp / Viber)
  const [manualFlightOverride, setManualFlightOverride] = useState(booking.flight || '');
  const initialTemplate = useMemo(
    () =>
      formatClientConfirmationMessage({
        direction: booking.direction,
        firstName: booking.firstName,
        lastName: booking.lastName,
        date: booking.date,
        time: booking.time,
        pickupAddress: booking.pickupAddress,
        dropoffAddress: booking.dropoffAddress,
        extraAddresses: booking.extraAddresses,
        flight: manualFlightOverride,
        totalRsd: booking.totalRsd,
      }),
    [
      booking.direction,
      booking.firstName,
      booking.lastName,
      booking.date,
      booking.time,
      booking.pickupAddress,
      booking.dropoffAddress,
      booking.extraAddresses,
      booking.totalRsd,
      manualFlightOverride,
    ]
  );
  const [confirmationDraft, setConfirmationDraft] = useState(initialTemplate.message);
  const [draftManuallyEdited, setDraftManuallyEdited] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [openedChannelNotice, setOpenedChannelNotice] = useState<'whatsapp' | 'viber' | null>(null);

  useEffect(() => {
    setStatus(initialFocusCancel ? 'otkazano' : booking.status);
    setInternalNotes(booking.internalNotes || '');
    setCancellationReason(booking.cancellationReason || '');
    setValidationError(null);
    setManualFlightOverride(booking.flight || '');
    setDraftManuallyEdited(false);
    setCopiedNotice(false);
    setOpenedChannelNotice(null);
  }, [
    booking.bookingId,
    booking.status,
    booking.internalNotes,
    booking.cancellationReason,
    booking.flight,
    initialFocusCancel,
  ]);

  useEffect(() => {
    if (!draftManuallyEdited) {
      setConfirmationDraft(initialTemplate.message);
    }
  }, [initialTemplate.message, draftManuallyEdited]);

  const waConfirmLink = useMemo(
    () => buildWhatsAppLink(booking.phone, confirmationDraft),
    [booking.phone, confirmationDraft]
  );
  const viberConfirmLink = useMemo(
    () => buildViberLink(booking.phone, confirmationDraft),
    [booking.phone, confirmationDraft]
  );

  const handleCopyConfirmation = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(confirmationDraft);
        setCopiedNotice(true);
        window.setTimeout(() => setCopiedNotice(false), 2500);
      }
    } catch {
      // Clipboard API unavailable in non-secure context; user can still copy directly from textarea
    }
  };

  const handleResetConfirmationTemplate = () => {
    setDraftManuallyEdited(false);
    setConfirmationDraft(initialTemplate.message);
    setOpenedChannelNotice(null);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (status === 'otkazano' && cancellationReason.trim().length < 3) {
      setValidationError('Za otkazivanje rezervacije obavezan je unos razloga (najmanje 3 karaktera).');
      return;
    }

    const ok = await onSaveUpdate({
      status,
      internalNotes: internalNotes.trim(),
      cancellationReason: status === 'otkazano' ? cancellationReason.trim() : '',
    });
    if (ok) {
      setValidationError(null);
    }
  };

  const cleanPhoneHref = `tel:${booking.phone.replace(/[^\d+]/g, '')}`;
  const cleanWaDigits = booking.phone.replace(/\D/g, '');
  const waHref = cleanWaDigits
    ? `https://wa.me/${cleanWaDigits.startsWith('0') ? `381${cleanWaDigits.slice(1)}` : cleanWaDigits}`
    : '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#0A192F]/70 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="booking-details-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white w-full sm:max-w-3xl max-h-[95vh] sm:max-h-[90vh] rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        {/* Sticky Header */}
        <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200 bg-slate-50/90 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                id="booking-details-title"
                className="font-mono font-bold text-base sm:text-lg text-[#0A192F]"
              >
                {booking.bookingId}
              </span>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${STATUS_BADGE_STYLES[booking.status]}`}
              >
                {BUSINESS_STATUS_LABELS[booking.status]}
              </span>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                  notification.status === 'notification_sent'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : notification.status === 'notification_failed'
                    ? 'bg-rose-50 text-rose-700 border-rose-200'
                    : 'bg-amber-50 text-amber-700 border-amber-200'
                }`}
              >
                Obaveštenje: {NOTIFICATION_STATUS_LABELS[notification.status]}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Zakazan transfer: <strong className="text-slate-800">{booking.date} u {booking.time}</strong>
              {booking.lastUpdatedBy ? ` · Poslednja izmena: ${booking.lastUpdatedBy}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors cursor-pointer shrink-0"
            aria-label="Zatvori detalje"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto px-4 sm:px-6 py-5 space-y-5 flex-1">
          {/* Original Immutable Booking Summary */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-slate-400" />
                Originalni podaci rezervacije (nepromenljivi)
              </h3>
              <span className="text-sm font-extrabold text-[#0A192F]">
                {booking.totalRsd.toLocaleString('sr-RS')} RSD{' '}
                <span className="text-xs font-semibold text-slate-500">(~{booking.approxEur} €)</span>
              </span>
            </div>

            {/* Client info + Quick Contact */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-white rounded-xl p-3.5 border border-slate-200/80">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Klijent
                </p>
                <p className="font-bold text-slate-900 text-sm sm:text-base">
                  {booking.firstName} {booking.lastName}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Jezik: {booking.lang.toUpperCase()} · Preferirani kanal:{' '}
                  {booking.channel === 'viber' ? 'Viber' : 'WhatsApp'}
                </p>
                <div className="mt-2 pt-2 border-t border-slate-100">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    E-mail klijenta
                  </p>
                  {booking.customerEmail?.trim() ? (
                    <a
                      href={`mailto:${booking.customerEmail.trim()}`}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-700 hover:underline break-all mt-0.5"
                    >
                      <Mail className="w-3.5 h-3.5 shrink-0" />
                      {booking.customerEmail.trim()}
                    </a>
                  ) : (
                    <p className="text-xs text-slate-400 italic mt-0.5">Nije unet</p>
                  )}
                </div>
              </div>
              <div className="flex flex-col justify-between gap-2">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Telefon
                  </p>
                  <p className="font-mono font-bold text-slate-900 text-sm">{booking.phone}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={cleanPhoneHref}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-colors"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    Pozovi
                  </a>
                  {waHref && (
                    <a
                      href={waHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition-colors"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      WhatsApp
                    </a>
                  )}
                </div>
              </div>
            </div>

            {/* Route with ordered stops */}
            <div className="bg-white rounded-xl p-3.5 border border-slate-200/80 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 w-5 h-5 rounded-full bg-emerald-100 text-emerald-700 text-[11px] font-bold flex items-center justify-center shrink-0">
                  A
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase text-slate-400">Polazna adresa</p>
                  <p className="text-sm font-semibold text-slate-900 break-words">
                    {booking.pickupAddress}
                  </p>
                </div>
              </div>

              {booking.extraAddresses && booking.extraAddresses.length > 0 && (
                <div className="pl-2.5 border-l-2 border-dashed border-amber-300 ml-2.5 space-y-2">
                  {booking.extraAddresses.map((stop, idx) => (
                    <div key={`${stop}-${idx}`} className="flex items-start gap-2">
                      <span className="mt-0.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold shrink-0">
                        Stop {idx + 1}
                      </span>
                      <p className="text-xs sm:text-sm text-slate-700 break-words">{stop}</p>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 w-5 h-5 rounded-full bg-sky-100 text-sky-700 text-[11px] font-bold flex items-center justify-center shrink-0">
                  B
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase text-slate-400">
                    Odredišna adresa
                  </p>
                  <p className="text-sm font-semibold text-slate-900 break-words">
                    {booking.dropoffAddress}
                  </p>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                  <MapPin className="w-3.5 h-3.5 text-amber-600" />
                  {formatAdminDistanceKm(Number(booking.distanceKm || 0))} km ({booking.zoneLabel})
                </span>
                <span className="inline-flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  {booking.date} · {booking.time}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Users className="w-3.5 h-3.5 text-slate-400" />
                  {booking.passengers} putnika
                </span>
                <span className="inline-flex items-center gap-1">
                  <Briefcase className="w-3.5 h-3.5 text-slate-400" />
                  {booking.bags} kofera
                </span>
                {booking.childSeat && (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                    <Baby className="w-3.5 h-3.5" />
                    Dečije sedište
                  </span>
                )}
                {booking.flight && (
                  <span className="inline-flex items-center gap-1 text-sky-700 font-semibold">
                    <Plane className="w-3.5 h-3.5" />
                    Let: {booking.flight}
                  </span>
                )}
              </div>
            </div>

            {/* Customer Note (Read-only) */}
            <div className="bg-amber-50/60 rounded-xl p-3 border border-amber-200/70">
              <p className="text-[11px] font-bold uppercase tracking-wide text-amber-800 mb-1">
                Napomena klijenta (originalna poruka putnika)
              </p>
              <p className="text-sm text-slate-800 whitespace-pre-wrap break-words">
                {booking.notes?.trim() ? booking.notes : 'Klijent nije ostavio dodatnu napomenu.'}
              </p>
            </div>
          </section>

          {/* Client Confirmation Composer (WhatsApp & Viber — manual review before sending) */}
          <section className="rounded-2xl border border-emerald-200/90 bg-emerald-50/40 p-4 space-y-3.5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[#0A192F] flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-emerald-700" />
                  Priprema potvrde rezervacije za klijenta (WhatsApp / Viber)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Poruka se ne šalje automatski. Pregledajte tekst, po potrebi ga izmenite i otvorite WhatsApp ili Viber za ručno slanje.
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                  initialTemplate.direction === 'from_airport'
                    ? 'bg-sky-50 text-sky-800 border-sky-200'
                    : 'bg-emerald-100/80 text-emerald-900 border-emerald-300'
                }`}
              >
                <Plane className="w-3.5 h-3.5" />
                {initialTemplate.direction === 'from_airport'
                  ? 'Dolazni transfer sa aerodroma'
                  : 'Odlazni transfer ka aerodromu'}
              </span>
            </div>

            {/* Missing flight number warning & quick inline fill for arrival transfers */}
            {initialTemplate.direction === 'from_airport' && !booking.flight?.trim() && (
              <div className="rounded-xl bg-amber-50 border border-amber-300 p-3 space-y-2">
                <div className="flex items-start gap-2 text-xs text-amber-950">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">
                    <strong>Nedostaje broj leta za dolazni transfer.</strong> Polje za broj leta nije prikazano u poruci dok ga ne dopunite. Možete ga upisati ispod ili ručno izmeniti tekst pre slanja.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={manualFlightOverride}
                    onChange={(e) => {
                      const nextFlight = e.target.value;
                      setManualFlightOverride(nextFlight);
                      if (!draftManuallyEdited) {
                        const updated = formatClientConfirmationMessage({
                          direction: booking.direction,
                          firstName: booking.firstName,
                          lastName: booking.lastName,
                          date: booking.date,
                          time: booking.time,
                          pickupAddress: booking.pickupAddress,
                          dropoffAddress: booking.dropoffAddress,
                          extraAddresses: booking.extraAddresses,
                          flight: nextFlight,
                          totalRsd: booking.totalRsd,
                        });
                        setConfirmationDraft(updated.message);
                      }
                    }}
                    maxLength={30}
                    placeholder="Dopunite broj leta (npr. JU 310, W6 4012)..."
                    className="flex-1 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  {draftManuallyEdited && (
                    <button
                      type="button"
                      onClick={handleResetConfirmationTemplate}
                      className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
                    >
                      Ubaci u šablon
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Editable Confirmation Preview */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="client-confirmation-textarea"
                  className="text-xs font-semibold text-slate-700"
                >
                  Tekst potvrde za klijenta ({booking.firstName} {booking.lastName} · {booking.phone})
                </label>
                <div className="flex items-center gap-2">
                  {draftManuallyEdited && (
                    <button
                      type="button"
                      onClick={handleResetConfirmationTemplate}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Vrati šablon
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyConfirmation()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-[11px] font-bold text-slate-700 transition-colors cursor-pointer"
                  >
                    {copiedNotice ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        Kopirano
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        Kopiraj tekst
                      </>
                    )}
                  </button>
                </div>
              </div>
              <textarea
                id="client-confirmation-textarea"
                rows={11}
                value={confirmationDraft}
                onChange={(e) => {
                  setConfirmationDraft(e.target.value);
                  setDraftManuallyEdited(true);
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed text-slate-900 font-sans focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>
                  Dužina poruke: {waConfirmLink.charLength} karaktera ({waConfirmLink.encodedLength} URL bajtova)
                </span>
                <span>
                  Preferirani kanal klijenta:{' '}
                  <strong className="text-slate-700">
                    {booking.channel === 'viber' ? 'Viber' : 'WhatsApp'}
                  </strong>
                </span>
              </div>
            </div>

            {/* Action Buttons: WhatsApp & Viber (identical message content, no auto-status change) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <a
                href={waConfirmLink.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpenedChannelNotice('whatsapp')}
                className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#189b52] hover:bg-[#148345] text-white text-xs sm:text-sm font-extrabold transition-colors shadow-sm"
              >
                <WhatsAppIcon className="w-4 h-4 shrink-0" />
                <span>Otvori WhatsApp sa porukom</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              </a>

              <a
                href={viberConfirmLink.href}
                onClick={() => {
                  void handleCopyConfirmation();
                  setOpenedChannelNotice('viber');
                }}
                className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#6b56a3] hover:bg-[#59448e] text-white text-xs sm:text-sm font-extrabold transition-colors shadow-sm"
              >
                <ViberIcon className="w-4 h-4 shrink-0" />
                <span>Otvori Viber sa porukom</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              </a>
            </div>

            {/* Honest Viber length & platform note + viber://forward fallback */}
            {viberConfirmLink.viberLengthWarning && (
              <div className="rounded-lg bg-white/80 border border-slate-200 px-3 py-2 text-[11px] text-slate-600 leading-relaxed flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span>
                  <strong>Napomena za Viber:</strong> Pojedine verzije Vibera (iOS / Desktop) ne popunjavaju automatski duže poruke preko URL-a, pa klik na Viber automatski kopira tekst — samo uradite <strong>Nalepi (Paste)</strong> u otvorenom četu.
                </span>
                {viberConfirmLink.forwardHref && (
                  <a
                    href={viberConfirmLink.forwardHref}
                    onClick={() => {
                      void handleCopyConfirmation();
                      setOpenedChannelNotice('viber');
                    }}
                    className="text-[#6b56a3] font-bold hover:underline whitespace-nowrap shrink-0"
                  >
                    Viber prosledi tekst ↗
                  </a>
                )}
              </div>
            )}

            {/* Honest manual-review notice — never claims sent/delivered and never changes status */}
            {openedChannelNotice && (
              <div className="rounded-xl bg-sky-50 border border-sky-200 px-3 py-2.5 text-xs text-sky-900 leading-relaxed">
                Otvorena je aplikacija{' '}
                <strong>{openedChannelNotice === 'viber' ? 'Viber' : 'WhatsApp'}</strong> sa pripremljenom porukom
                {openedChannelNotice === 'viber' ? ' (tekst je istovremeno kopiran u clipboard)' : ''}.
                Sistem ne beleži poruku kao poslatu i <strong>nije automatski promenio status rezervacije</strong> — nakon ručnog slanja izaberite status „Potvrđena“ i kliknite na Sačuvaj.
              </div>
            )}
          </section>

          {/* Operational Management Form (Status, Cancellation Reason, Internal Admin Note) */}
          <form
            onSubmit={handleSave}
            className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4 shadow-sm"
          >
            <h3 className="text-sm font-bold text-[#0A192F] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-600" />
              Upravljanje statusom i internom evidencijom
            </h3>

            {/* Business Status Buttons */}
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-2">
                Poslovni status vožnje (odvojen od statusa obaveštenja)
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {BUSINESS_STATUS_OPTIONS.map((opt) => {
                  const active = status === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setStatus(opt.value);
                        setValidationError(null);
                      }}
                      className={`px-3 py-2.5 rounded-xl text-xs font-bold border transition-all cursor-pointer text-center ${
                        active
                          ? opt.value === 'otkazano'
                            ? 'bg-rose-600 text-white border-rose-600 shadow-sm'
                            : opt.value === 'zavrseno'
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                            : 'bg-[#0A192F] text-white border-[#0A192F] shadow-sm'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {status === 'zavrseno' && (
                <p className="text-xs text-emerald-700 mt-2 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  Označavanjem kao „Realizovana“ iznos transfera ulazi u ostvareni prihod.
                </p>
              )}
            </div>

            {/* Mandatory Cancellation Reason when status === 'otkazano' */}
            {status === 'otkazano' && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 space-y-1.5">
                <label
                  htmlFor="cancel-reason-input"
                  className="block text-xs font-bold text-rose-900"
                >
                  Razlog otkazivanja (obavezno polje) *
                </label>
                <input
                  id="cancel-reason-input"
                  type="text"
                  value={cancellationReason}
                  onChange={(e) => setCancellationReason(e.target.value)}
                  maxLength={240}
                  placeholder="Npr. Klijent otkazao let, promena termina, dupla rezervacija..."
                  className="w-full rounded-xl border border-rose-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
                <p className="text-[11px] text-rose-700">
                  Otkazane rezervacije se automatski isključuju iz ostvarenog prihoda i čuvaju u izveštaju otkazivanja.
                </p>
              </div>
            )}

            {/* Internal Admin Note (Strictly hidden from customer) */}
            <div>
              <label
                htmlFor="internal-notes-input"
                className="block text-xs font-semibold text-slate-600 mb-1.5"
              >
                Interna napomena (vidljiva isključivo administratoru — klijent je nikada ne vidi)
              </label>
              <textarea
                id="internal-notes-input"
                rows={3}
                maxLength={400}
                value={internalNotes}
                onChange={(e) => setInternalNotes(e.target.value)}
                placeholder="Dodajte internu belešku za vozača, dispečera ili naplatu..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <div className="flex justify-between items-center mt-1 text-[11px] text-slate-400">
                <span>Odvojeno od napomene klijenta</span>
                <span>{internalNotes.length}/400</span>
              </div>
            </div>

            {validationError && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs font-semibold text-rose-800 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                {validationError}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#0A192F] hover:bg-slate-800 text-white text-sm font-bold transition-colors disabled:opacity-60 cursor-pointer"
              >
                {saving ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                {saving ? 'Čuvanje izmene...' : 'Sačuvaj status i internu napomenu'}
              </button>
              {status !== 'otkazano' && (
                <button
                  type="button"
                  onClick={() => {
                    setStatus('otkazano');
                    setValidationError(null);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 text-sm font-bold transition-colors cursor-pointer"
                >
                  <XCircle className="w-4 h-4" />
                  Otkaži rezervaciju
                </button>
              )}
            </div>
          </form>

          {/* Notification Delivery Panel & Resend */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#0A192F]">Status slanja obaveštenja</h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Status: <strong>{NOTIFICATION_STATUS_LABELS[notification.status]}</strong>
                  {notification.channel
                    ? ` · Kanal: ${NOTIFICATION_CHANNEL_LABELS[notification.channel] || notification.channel}`
                    : ''}
                  {` · Pokušaja: ${notification.attempts}`}
                </p>
                {notification.lastAttemptAt && (
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Poslednji pokušaj: {formatIsoDateTime(notification.lastAttemptAt)}
                  </p>
                )}
                {notification.error && (
                  <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5 mt-2">
                    Poslednja greška: {notification.error}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={resending}
                onClick={() => void onResendNotification()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold transition-colors disabled:opacity-60 cursor-pointer shrink-0"
              >
                <RefreshCw className={`w-4 h-4 ${resending ? 'animate-spin' : ''}`} />
                {resending ? 'Slanje...' : 'Pošalji obaveštenje ponovo'}
              </button>
            </div>

            {queueJobs.length > 0 && (
              <div className="pt-3 border-t border-slate-200/80 space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Zadaci u trajnom Firestore redu ({queueJobs.length})
                </p>
                <div className="space-y-2">
                  {queueJobs.map((job) => {
                    const canManualResend =
                      Boolean(onResendQueueJob) &&
                      (job.status === 'failed' ||
                        job.status === 'dead_letter' ||
                        job.status === 'retry');
                    return (
                      <div
                        key={job.jobId}
                        className="rounded-xl bg-white border border-slate-200/80 p-3 text-xs space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold text-slate-900">
                              {QUEUE_JOB_MESSAGE_TYPE_LABELS[job.messageType] || job.messageType}
                            </span>
                            <span className="text-[11px] text-slate-500 uppercase font-semibold">
                              ({job.channel})
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                QUEUE_STATUS_BADGE_STYLES[job.status]
                              }`}
                            >
                              {QUEUE_JOB_STATUS_LABELS[job.status]}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              Pokušaji: <strong>{job.attempts}/{job.maxAttempts}</strong>
                            </span>
                          </div>
                          {canManualResend && onResendQueueJob && (
                            <button
                              type="button"
                              disabled={resendingJobId === job.jobId}
                              onClick={() => void onResendQueueJob(job.jobId)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-[11px] font-bold disabled:opacity-60 cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${
                                  resendingJobId === job.jobId ? 'animate-spin' : ''
                                }`}
                              />
                              {resendingJobId === job.jobId ? 'Slanje...' : 'Ponovo pošalji zadatak'}
                            </button>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-600">
                          Ishod:{' '}
                          <strong>{QUEUE_JOB_LAST_RESULT_LABELS[job.lastResult] || job.lastResult}</strong>
                          {job.lastChannel
                            ? ` · Kanal: ${NOTIFICATION_CHANNEL_LABELS[job.lastChannel] || job.lastChannel}`
                            : ''}
                          {job.createdAt ? ` · Kreirano: ${formatIsoDateTime(job.createdAt)}` : ''}
                        </p>
                        {job.sentAt && (
                          <p className="text-[11px] text-emerald-700">
                            Poslato: {formatIsoDateTime(job.sentAt)}
                          </p>
                        )}
                        {job.nextAttemptAt && (job.status === 'retry' || job.status === 'pending') && (
                          <p className="text-[11px] text-amber-700">
                            Sledeći pokušaj: {formatIsoDateTime(job.nextAttemptAt)}
                          </p>
                        )}
                        {job.uncertainDelivery && (
                          <p className="text-[11px] font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
                            Pažnja: Istekao je odgovor provajdera (timeout) nakon slanja zahteva. Automatsko ponavljanje je zaustavljeno radi sprečavanja duplikata — proverite prijem pre ručnog ponovnog slanja.
                          </p>
                        )}
                        {job.lastError && (
                          <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1 break-words">
                            Greška: {job.lastError}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* Client E-mail Confirmation Status & Resend */}
          {(() => {
            const clientEmail = (emailNotification?.email || booking.customerEmail || '').trim();
            const hasEmail = Boolean(clientEmail);
            const emailStatus = emailNotification?.status || (hasEmail ? 'received' : 'not_provided');
            const emailStatusLabel =
              emailStatus === 'not_provided'
                ? 'Klijent nije uneo e-mail adresu'
                : NOTIFICATION_STATUS_LABELS[emailStatus];
            return (
              <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-[#0A192F] flex items-center gap-1.5">
                      <Mail className="w-4 h-4 text-slate-500" />
                      E-mail potvrda prijema klijentu
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      E-mail adresa:{' '}
                      <strong className="text-slate-900">
                        {hasEmail ? clientEmail : 'Nije uneta'}
                      </strong>
                    </p>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Status: <strong>{emailStatusLabel}</strong>
                      {hasEmail && emailNotification?.channel
                        ? ` · Kanal: ${NOTIFICATION_CHANNEL_LABELS[emailNotification.channel] || emailNotification.channel}`
                        : ''}
                      {hasEmail && typeof emailNotification?.attempts === 'number'
                        ? ` · Pokušaja: ${emailNotification.attempts}`
                        : ''}
                    </p>
                    {hasEmail && emailNotification?.lastAttemptAt && (
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Poslednje slanje: {formatIsoDateTime(emailNotification.lastAttemptAt)}
                      </p>
                    )}
                    {hasEmail && emailNotification?.error && (
                      <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5 mt-2">
                        Poslednja greška: {emailNotification.error}
                      </p>
                    )}
                  </div>
                  {hasEmail && onResendEmail && (
                    <button
                      type="button"
                      disabled={resendingEmail}
                      onClick={() => void onResendEmail()}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#0A192F] hover:bg-slate-800 text-white text-xs font-bold transition-colors disabled:opacity-60 cursor-pointer shrink-0"
                    >
                      <Mail className={`w-4 h-4 ${resendingEmail ? 'animate-pulse' : ''}`} />
                      {resendingEmail ? 'Slanje e-maila...' : 'Pošalji e-mail ponovo'}
                    </button>
                  )}
                </div>
              </section>
            );
          })()}

          {/* Immutable Booking Change History */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0A192F] flex items-center gap-2">
                <History className="w-4 h-4 text-slate-500" />
                Istorija promena rezervacije ({history.length})
              </h3>
            </div>

            {loadingHistory && history.length === 0 ? (
              <div className="text-xs text-slate-500 bg-slate-50 rounded-xl p-3 border border-slate-100 flex items-center gap-2">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-600" />
                Učitavanje istorije promena...
              </div>
            ) : history.length === 0 ? (
              <p className="text-xs text-slate-500 bg-slate-50 rounded-xl p-3 border border-slate-100">
                Još uvek nema zabeleženih administratorskih izmena za ovu rezervaciju. Svaka buduća promena statusa, otkazivanje, interna napomena ili ponovno slanje biće trajno evidentirani sa vremenom i identitetom administratora.
              </p>
            ) : (
              <div className="space-y-2.5">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-900">
                        {HISTORY_ACTION_LABELS[item.action] || item.action}
                      </span>
                      <span className="inline-flex items-center gap-1 text-slate-500">
                        <Clock className="w-3 h-3" />
                        {formatIsoDateTime(item.changedAt)}
                      </span>
                    </div>
                    <p className="text-slate-700">{item.summary}</p>
                    {item.fromStatus !== item.toStatus && (
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
                        <span>{BUSINESS_STATUS_LABELS[item.fromStatus] || item.fromStatus}</span>
                        <ArrowRight className="w-3 h-3" />
                        <span className="text-slate-900">
                          {BUSINESS_STATUS_LABELS[item.toStatus] || item.toStatus}
                        </span>
                      </div>
                    )}
                    {item.cancellationReason && (
                      <p className="text-[11px] text-rose-700">
                        Razlog otkazivanja: {item.cancellationReason}
                      </p>
                    )}
                    <p className="text-[11px] text-slate-500">
                      Administrator: <span className="font-medium text-slate-700">{item.actorEmail}</span>
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
