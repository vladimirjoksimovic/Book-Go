import nodemailer from 'nodemailer';
import type {
  BookingPayload,
  ChannelAttemptResult,
  NotificationDispatchResult,
  NotificationErrorKind,
} from './bookingTypes.ts';
import {
  DEFAULT_OWNER_PHONE,
  formatClientBookingReceivedEmail,
  formatOwnerEmailHtml,
  formatOwnerEmailText,
  formatOwnerMessage,
  isValidOptionalEmailInput,
  sanitizeErrorMessage,
  validatePublicHttpsUrl,
} from './bookingValidation.ts';
import { validatePublicHttpsUrlWithDns } from './securityService.ts';

export function classifyHttpFailure(status: number, detail = ''): NotificationErrorKind {
  const lower = detail.toLowerCase();
  if (
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('temporarily unavailable')
  ) {
    return 'transient';
  }
  if (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 422 ||
    lower.includes('invalid') ||
    lower.includes('not found') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('apikey is wrong') ||
    lower.includes('bad request') ||
    lower.includes('unsubscribed') ||
    lower.includes('not_a_viber_user')
  ) {
    return 'permanent';
  }
  return 'transient';
}

export function classifyThrownProviderError(err: unknown): {
  errorKind: NotificationErrorKind;
  uncertainDelivery: boolean;
} {
  const errObj = err && typeof err === 'object' ? (err as { name?: unknown; code?: unknown; cause?: unknown; message?: unknown }) : null;
  const causeObj =
    errObj?.cause && typeof errObj.cause === 'object'
      ? (errObj.cause as { name?: unknown; code?: unknown; message?: unknown })
      : null;

  const name = String(errObj?.name || causeObj?.name || '').toLowerCase();
  const code = String(errObj?.code || causeObj?.code || '').toUpperCase();
  const msg = String(errObj?.message || causeObj?.message || err || '').toLowerCase();

  // Connection refused / DNS lookup failures occur BEFORE the remote provider accepts the request -> safe transient retry
  if (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'ENETUNREACH' ||
    code === 'EHOSTUNREACH' ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('eai_again')
  ) {
    return { errorKind: 'transient', uncertainDelivery: false };
  }

  // Timeout or socket reset AFTER request dispatch -> provider may have accepted the message without delivering HTTP response
  if (
    name === 'timeouterror' ||
    name === 'aborterror' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'UND_ERR_SOCKET' ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('aborted') ||
    msg.includes('socket hang up') ||
    msg.includes('other side closed')
  ) {
    return { errorKind: 'uncertain_timeout', uncertainDelivery: true };
  }

  // SMTP 5xx permanent rejection (e.g. 550 User unknown, 535 Authentication failed)
  if (/\b5[0-9]{2}\b/.test(msg) && (msg.includes('550') || msg.includes('551') || msg.includes('553') || msg.includes('535') || msg.includes('invalid') || msg.includes('rejected'))) {
    return { errorKind: 'permanent', uncertainDelivery: false };
  }

  return { errorKind: 'transient', uncertainDelivery: false };
}

export function summarizeDispatchFailure(attempts: ChannelAttemptResult[]): {
  errorKind: NotificationErrorKind;
  uncertainDelivery: boolean;
} {
  const failed = attempts.filter((a) => !a.ok);
  if (failed.length === 0) {
    return { errorKind: 'permanent', uncertainDelivery: false };
  }
  if (failed.some((a) => a.uncertainDelivery || a.errorKind === 'uncertain_timeout')) {
    return { errorKind: 'uncertain_timeout', uncertainDelivery: true };
  }
  if (failed.some((a) => a.errorKind === 'transient')) {
    return { errorKind: 'transient', uncertainDelivery: false };
  }
  return { errorKind: 'permanent', uncertainDelivery: false };
}

export interface NotificationEnvConfig {
  ownerWhatsAppTo?: string;
  greenApiIdInstance?: string;
  greenApiTokenInstance?: string;
  greenApiHost?: string;
  whatsappAccessToken?: string;
  whatsappPhoneNumberId?: string;
  callMeBotApiKey?: string;
  viberBotAuthToken?: string;
  viberReceiverId?: string;
  bookingWebhookUrl?: string;
  resendApiKey?: string;
  resendApiBaseUrl?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  emailFrom?: string;
  ownerEmail?: string;
  adminNotificationEmail?: string;
  /** Test-only override to allow localhost URLs in isolated integration tests */
  allowLocalTestEndpoints?: boolean;
  /** When true (forced in APP_ENV=staging), suppresses ALL external WhatsApp/Viber/Webhook/Email calls */
  sandboxMode?: boolean;
  metaApiBaseUrl?: string;
  callMeBotBaseUrl?: string;
  viberApiBaseUrl?: string;
}

export interface SmtpSender {
  sendMail(options: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ accepted?: unknown[]; messageId?: string }>;
}

export interface NotificationServiceOptions {
  env?: () => NotificationEnvConfig;
  fetchImpl?: typeof fetch;
  smtpSenderFactory?: (cfg: NotificationEnvConfig) => SmtpSender;
  timeoutMs?: number;
}

export function readNotificationEnvFromProcess(): NotificationEnvConfig {
  const portRaw = process.env.SMTP_PORT?.trim();
  const parsedPort = portRaw ? Number(portRaw) : undefined;
  const secureRaw = process.env.SMTP_SECURE?.trim().toLowerCase();
  const smtpSecure =
    secureRaw === 'true' || secureRaw === '1'
      ? true
      : secureRaw === 'false' || secureRaw === '0'
      ? false
      : parsedPort === 465;

  return {
    ownerWhatsAppTo: process.env.OWNER_WHATSAPP_TO?.trim() || DEFAULT_OWNER_PHONE,
    greenApiIdInstance: process.env.GREEN_API_ID_INSTANCE?.trim() || '',
    greenApiTokenInstance: process.env.GREEN_API_API_TOKEN_INSTANCE?.trim() || '',
    greenApiHost: process.env.GREEN_API_HOST?.trim() || '',
    whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN?.trim() || '',
    whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || '',
    callMeBotApiKey: process.env.CALLMEBOT_API_KEY?.trim() || '',
    viberBotAuthToken: process.env.VIBER_BOT_AUTH_TOKEN?.trim() || '',
    viberReceiverId: process.env.VIBER_RECEIVER_ID?.trim() || '',
    bookingWebhookUrl: process.env.BOOKING_WEBHOOK_URL?.trim() || '',
    resendApiKey: process.env.RESEND_API_KEY?.trim() || '',
    smtpHost: process.env.SMTP_HOST?.trim() || '',
    smtpPort: Number.isFinite(parsedPort) ? parsedPort : 465,
    smtpSecure,
    smtpUser: process.env.SMTP_USER?.trim() || '',
    smtpPass: process.env.SMTP_PASS?.trim() || '',
    emailFrom: process.env.EMAIL_FROM?.trim() || '',
    ownerEmail:
      process.env.ADMIN_NOTIFICATION_EMAIL?.trim() ||
      process.env.OWNER_EMAIL?.trim() ||
      '',
    adminNotificationEmail:
      process.env.ADMIN_NOTIFICATION_EMAIL?.trim() ||
      process.env.OWNER_EMAIL?.trim() ||
      '',
    sandboxMode:
      process.env.APP_ENV?.trim().toLowerCase() === 'staging' ||
      process.env.NOTIFICATION_MODE?.trim().toLowerCase() === 'sandbox',
  };
}

function resolveGreenApiHost(greenId: string, cfg: NotificationEnvConfig): string {
  const raw = cfg.greenApiHost?.trim();
  if (raw) {
    if (cfg.allowLocalTestEndpoints) {
      try {
        return new URL(raw).origin;
      } catch {
        // fall through
      }
    }
    const parsed = validatePublicHttpsUrl(raw);
    if (
      parsed &&
      (parsed.hostname === 'api.green-api.com' ||
        parsed.hostname.endsWith('.api.greenapi.com') ||
        parsed.hostname.endsWith('.api.green-api.com'))
    ) {
      return parsed.origin;
    }
  }
  if (/^\d{4,}/.test(greenId)) {
    return `https://${greenId.slice(0, 4)}.api.greenapi.com`;
  }
  return 'https://api.green-api.com';
}

function createDefaultSmtpSender(cfg: NotificationEnvConfig): SmtpSender {
  return nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort || 465,
    secure: Boolean(cfg.smtpSecure),
    auth: {
      user: cfg.smtpUser,
      pass: cfg.smtpPass,
    },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
  });
}

export class NotificationService {
  private readonly getEnv: () => NotificationEnvConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly smtpSenderFactory: (cfg: NotificationEnvConfig) => SmtpSender;
  private readonly timeoutMs: number;

  constructor(options: NotificationServiceOptions = {}) {
    this.getEnv = options.env ?? readNotificationEnvFromProcess;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.smtpSenderFactory = options.smtpSenderFactory ?? createDefaultSmtpSender;
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  getConfiguredChannelsSummary(): {
    whatsappConfigured: boolean;
    viberConfigured: boolean;
    webhookConfigured: boolean;
    emailConfigured: boolean;
  } {
    const cfg = this.getEnv();
    const ownerPhone = (cfg.ownerWhatsAppTo || DEFAULT_OWNER_PHONE).replace(/[^\d]/g, '');
    const greenOk = Boolean(
      cfg.greenApiIdInstance && cfg.greenApiTokenInstance && ownerPhone && /^\d+$/.test(cfg.greenApiIdInstance)
    );
    const metaOk = Boolean(cfg.whatsappAccessToken && cfg.whatsappPhoneNumberId && ownerPhone);
    const callMeOk = Boolean(cfg.callMeBotApiKey && ownerPhone);
    const viberOk = Boolean(cfg.viberBotAuthToken && cfg.viberReceiverId);
    const webhookOk = Boolean(
      cfg.bookingWebhookUrl &&
        (cfg.allowLocalTestEndpoints || validatePublicHttpsUrl(cfg.bookingWebhookUrl))
    );
    const emailOk = Boolean(
      cfg.resendApiKey || (cfg.smtpHost && cfg.smtpUser && cfg.smtpPass)
    );

    return {
      whatsappConfigured: greenOk || metaOk || callMeOk,
      viberConfigured: viberOk,
      webhookConfigured: webhookOk,
      emailConfigured: emailOk,
    };
  }

  resolveAdminNotificationEmail(cfg = this.getEnv()): string {
    const raw = (cfg.adminNotificationEmail || cfg.ownerEmail || '').trim();
    if (!raw || !isValidOptionalEmailInput(raw)) return '';
    return raw;
  }

  resolveOwnerPhone(cfg = this.getEnv()): string {
    return (cfg.ownerWhatsAppTo || DEFAULT_OWNER_PHONE).replace(/[^\d]/g, '');
  }

  private async deliverSingleEmail(
    cfg: NotificationEnvConfig,
    to: string,
    subject: string,
    text: string,
    html: string,
    channelPrefix: 'client_email' | 'admin_email' | 'email'
  ): Promise<NotificationDispatchResult> {
    const attemptedAt = new Date().toISOString();
    const attempts: ChannelAttemptResult[] = [];
    const resendChannel = (
      channelPrefix === 'email' ? 'email_resend' : `${channelPrefix}_resend`
    ) as ChannelAttemptResult['channel'];
    const smtpChannel = (
      channelPrefix === 'email' ? 'email_smtp' : `${channelPrefix}_smtp`
    ) as ChannelAttemptResult['channel'];

    if (!to || !isValidOptionalEmailInput(to)) {
      return {
        status: 'notification_failed',
        channel: '',
        channelsTried: [],
        attemptedAt,
        error: 'Nedostaje validna odredišna e-mail adresa.',
        errorKind: 'permanent',
        uncertainDelivery: false,
        attempts,
      };
    }

    if (cfg.sandboxMode) {
      console.info(
        `[Book&Go][STAGING-SANDBOX] Suppressed real outbound email (${channelPrefix}); zero external API/SMTP calls made.`
      );
      return {
        status: 'notification_sent',
        channel: 'sandbox_mock',
        channelsTried: ['sandbox_mock'],
        attemptedAt,
        error: '',
        attempts: [{ channel: 'sandbox_mock', ok: true }],
      };
    }

    // 1. Try Resend HTTPS API if configured
    if (cfg.resendApiKey) {
      try {
        const base = (cfg.resendApiBaseUrl || 'https://api.resend.com').replace(/\/+$/, '');
        const fromAddress = cfg.emailFrom || 'Book&Go Rezervacije <onboarding@resend.dev>';
        const res = await this.fetchImpl(`${base}/emails`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.resendApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromAddress,
            to: [to],
            subject,
            text,
            html,
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const json = (await res.json().catch(() => null)) as {
          id?: string;
          message?: string;
          name?: string;
        } | null;
        if (res.ok && typeof json?.id === 'string' && json.id.length > 0) {
          attempts.push({ channel: resendChannel, ok: true });
          return {
            status: 'notification_sent',
            channel: resendChannel,
            channelsTried: attempts.map((a) => a.channel),
            attemptedAt,
            error: '',
            attempts,
          };
        }
        const detail = json?.message || json?.name || `HTTP ${res.status}`;
        attempts.push({
          channel: resendChannel,
          ok: false,
          httpStatus: res.status,
          errorKind: classifyHttpFailure(res.status, detail),
          uncertainDelivery: false,
          error: sanitizeErrorMessage(`Email (Resend): ${detail}`, 110),
        });
      } catch (err) {
        const cls = classifyThrownProviderError(err);
        attempts.push({
          channel: resendChannel,
          ok: false,
          errorKind: cls.errorKind,
          uncertainDelivery: cls.uncertainDelivery,
          error: cls.uncertainDelivery
            ? 'Neizvestan ishod slanja e-maila (timeout provajdera — poruka je možda već isporučena).'
            : sanitizeErrorMessage(err, 110),
        });
      }
    }

    // 2. Try SMTP (nodemailer) if configured (skip if Resend already timed out with uncertain delivery)
    const alreadyUncertain = attempts.some((a) => a.uncertainDelivery);
    if (!alreadyUncertain && cfg.smtpHost && cfg.smtpUser && cfg.smtpPass) {
      try {
        const transporter = this.smtpSenderFactory(cfg);
        const fromAddress = cfg.emailFrom || `Book&Go Rezervacije <${cfg.smtpUser}>`;
        const info = await transporter.sendMail({
          from: fromAddress,
          to,
          subject,
          text,
          html,
        });
        const accepted = Array.isArray(info?.accepted) ? info.accepted : [];
        if (accepted.length > 0 && typeof info?.messageId === 'string' && info.messageId.length > 0) {
          attempts.push({ channel: smtpChannel, ok: true });
          return {
            status: 'notification_sent',
            channel: smtpChannel,
            channelsTried: attempts.map((a) => a.channel),
            attemptedAt,
            error: '',
            attempts,
          };
        }
        attempts.push({
          channel: smtpChannel,
          ok: false,
          errorKind: 'permanent',
          uncertainDelivery: false,
          error: 'SMTP server nije prihvatio primaoca.',
        });
      } catch (err) {
        const cls = classifyThrownProviderError(err);
        attempts.push({
          channel: smtpChannel,
          ok: false,
          errorKind: cls.errorKind,
          uncertainDelivery: cls.uncertainDelivery,
          error: cls.uncertainDelivery
            ? 'Neizvestan ishod SMTP slanja (timeout servera — poruka je možda već isporučena).'
            : sanitizeErrorMessage(err, 110),
        });
      }
    }

    const failureSummary = summarizeDispatchFailure(attempts);
    const errorSummary =
      attempts.length === 0
        ? 'E-mail servis (Resend ili SMTP) nije konfigurisan na serveru.'
        : sanitizeErrorMessage(
            attempts
              .filter((a) => !a.ok)
              .map((a) => a.error || `${a.channel}: greška`)
              .join(' | '),
            235
          );

    return {
      status: 'notification_failed',
      channel: '',
      channelsTried: attempts.map((a) => a.channel),
      attemptedAt,
      error: errorSummary,
      errorKind: attempts.length === 0 ? 'permanent' : failureSummary.errorKind,
      uncertainDelivery: failureSummary.uncertainDelivery,
      attempts,
    };
  }

  /**
   * Sends the branded Book&Go request-received confirmation email to the client (when customerEmail was provided).
   */
  async sendClientRequestReceivedEmail(
    bookingId: string,
    payload: BookingPayload
  ): Promise<NotificationDispatchResult> {
    const cfg = this.getEnv();
    const to = (payload.customerEmail || '').trim();
    const email = formatClientBookingReceivedEmail(bookingId, payload);
    return this.deliverSingleEmail(cfg, to, email.subject, email.text, email.html, 'client_email');
  }

  /**
   * Sends the new-booking notification email to the configured admin address (ADMIN_NOTIFICATION_EMAIL / OWNER_EMAIL).
   */
  async sendAdminNewBookingEmail(
    bookingId: string,
    payload: BookingPayload
  ): Promise<NotificationDispatchResult> {
    const cfg = this.getEnv();
    const adminEmail = this.resolveAdminNotificationEmail(cfg);
    if (!adminEmail) {
      return {
        status: 'notification_failed',
        channel: '',
        channelsTried: [],
        attemptedAt: new Date().toISOString(),
        error: 'Admin e-mail adresa (ADMIN_NOTIFICATION_EMAIL / OWNER_EMAIL) nije konfigurisana.',
        errorKind: 'permanent',
        uncertainDelivery: false,
        attempts: [],
      };
    }
    const text = formatOwnerEmailText(bookingId, payload);
    const html = formatOwnerEmailHtml(bookingId, payload);
    const subject = `Book&Go — Nova rezervacija #${bookingId} (${payload.date} ${payload.time})`;
    return this.deliverSingleEmail(cfg, adminEmail, subject, text, html, 'admin_email');
  }

  async dispatch(bookingId: string, payload: BookingPayload): Promise<NotificationDispatchResult> {
    const cfg = this.getEnv();
    const ownerPhone = (cfg.ownerWhatsAppTo || DEFAULT_OWNER_PHONE).replace(/[^\d]/g, '');
    const ownerEmail = this.resolveAdminNotificationEmail(cfg);
    const message = formatOwnerMessage(bookingId, payload);
    const emailText = formatOwnerEmailText(bookingId, payload);
    const attemptedAt = new Date().toISOString();

    if (cfg.sandboxMode) {
      console.info(
        `[Book&Go][STAGING-SANDBOX] Suppressed real outbound owner notification for ${bookingId} (${payload.channel}); zero external provider calls made.`
      );
      return {
        status: 'notification_sent',
        channel: 'sandbox_mock',
        channelsTried: ['sandbox_mock'],
        attemptedAt,
        error: '',
        attempts: [{ channel: 'sandbox_mock', ok: true }],
      };
    }

    const attempts: ChannelAttemptResult[] = [];

    const runStep = async (
      channel: ChannelAttemptResult['channel'],
      fn: () => Promise<{
        ok: boolean;
        error?: string;
        httpStatus?: number;
        errorKind?: NotificationErrorKind;
      }>
    ): Promise<boolean> => {
      try {
        const res = await fn();
        attempts.push({
          channel,
          ok: res.ok,
          error: res.error,
          httpStatus: res.httpStatus,
          errorKind: res.ok
            ? undefined
            : res.errorKind ?? (res.httpStatus ? classifyHttpFailure(res.httpStatus, res.error || '') : 'transient'),
          uncertainDelivery: false,
        });
        return res.ok;
      } catch (err) {
        const cls = classifyThrownProviderError(err);
        attempts.push({
          channel,
          ok: false,
          errorKind: cls.errorKind,
          uncertainDelivery: cls.uncertainDelivery,
          error: cls.uncertainDelivery
            ? 'Neizvestan ishod slanja (timeout provajdera — poruka je možda već isporučena; proverite pre ponovnog slanja).'
            : sanitizeErrorMessage(err, 120),
        });
        return false;
      }
    };

    const hasUncertainTimeout = () => attempts.some((a) => a.uncertainDelivery);

    // 1. Primary WhatsApp via GREEN-API (strictly verify idMessage in response body)
    if (
      cfg.greenApiIdInstance &&
      cfg.greenApiTokenInstance &&
      ownerPhone &&
      /^\d+$/.test(cfg.greenApiIdInstance)
    ) {
      const ok = await runStep('whatsapp_green_api', async () => {
        const host = resolveGreenApiHost(cfg.greenApiIdInstance!, cfg);
        const endpoint = `${host}/waInstance${encodeURIComponent(cfg.greenApiIdInstance!)}/sendMessage/${encodeURIComponent(cfg.greenApiTokenInstance!)}`;
        const res = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chatId: `${ownerPhone}@c.us`,
            message,
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await res.text().catch(() => '');
        let json: Record<string, unknown> | null = null;
        try {
          json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
        } catch {
          json = null;
        }
        if (res.ok && typeof json?.idMessage === 'string' && json.idMessage.trim().length > 0) {
          return { ok: true };
        }
        const detail =
          typeof json?.message === 'string'
            ? json.message
            : typeof json?.error === 'string'
            ? json.error
            : `HTTP ${res.status} (nedostaje idMessage)`;
        return {
          ok: false,
          httpStatus: res.status,
          errorKind: classifyHttpFailure(res.status, detail),
          error: sanitizeErrorMessage(`GREEN-API: ${detail}`, 110),
        };
      });
      if (ok) {
        return {
          status: 'notification_sent',
          channel: 'whatsapp_green_api',
          channelsTried: attempts.map((a) => a.channel),
          attemptedAt,
          error: '',
          attempts,
        };
      }
    }

    // 2. Backup WhatsApp via Meta WhatsApp Cloud API (strictly verify messages[0].id)
    if (!hasUncertainTimeout() && cfg.whatsappAccessToken && cfg.whatsappPhoneNumberId && ownerPhone) {
      const ok = await runStep('whatsapp_cloud_api', async () => {
        const base = (cfg.metaApiBaseUrl || 'https://graph.facebook.com').replace(/\/+$/, '');
        const endpoint = `${base}/v21.0/${encodeURIComponent(cfg.whatsappPhoneNumberId!)}/messages`;
        const res = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.whatsappAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: ownerPhone,
            type: 'text',
            text: { body: message },
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const json = (await res.json().catch(() => null)) as {
          messages?: Array<{ id?: string }>;
          error?: { message?: string };
        } | null;
        if (res.ok && Array.isArray(json?.messages) && typeof json.messages[0]?.id === 'string' && json.messages[0].id.length > 0) {
          return { ok: true };
        }
        const detail = json?.error?.message || `HTTP ${res.status} (nedostaje message id)`;
        return {
          ok: false,
          httpStatus: res.status,
          errorKind: classifyHttpFailure(res.status, detail),
          error: sanitizeErrorMessage(`Meta WA: ${detail}`, 110),
        };
      });
      if (ok) {
        return {
          status: 'notification_sent',
          channel: 'whatsapp_cloud_api',
          channelsTried: attempts.map((a) => a.channel),
          attemptedAt,
          error: '',
          attempts,
        };
      }
    }

    // 3. Backup WhatsApp via CallMeBot (strictly check non-error response text)
    if (!hasUncertainTimeout() && cfg.callMeBotApiKey && ownerPhone) {
      const ok = await runStep('whatsapp_callmebot', async () => {
        const base = (cfg.callMeBotBaseUrl || 'https://api.callmebot.com/whatsapp.php').trim();
        const url = new URL(base);
        url.searchParams.set('phone', ownerPhone);
        url.searchParams.set('text', message);
        url.searchParams.set('apikey', cfg.callMeBotApiKey!);
        const res = await this.fetchImpl(url.toString(), {
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const body = (await res.text().catch(() => '')).trim();
        const lower = body.toLowerCase();
        const looksLikeError =
          !body ||
          lower.includes('error') ||
          lower.includes('apikey is wrong') ||
          lower.includes('invalid') ||
          lower.includes('not activated') ||
          lower.includes('failed');
        if (res.ok && !looksLikeError) {
          return { ok: true };
        }
        return {
          ok: false,
          httpStatus: res.status,
          errorKind:
            lower.includes('apikey is wrong') || lower.includes('invalid') || lower.includes('not activated')
              ? 'permanent'
              : classifyHttpFailure(res.status, body),
          error: sanitizeErrorMessage(`CallMeBot: HTTP ${res.status} (odbijeno)`, 110),
        };
      });
      if (ok) {
        return {
          status: 'notification_sent',
          channel: 'whatsapp_callmebot',
          channelsTried: attempts.map((a) => a.channel),
          attemptedAt,
          error: '',
          attempts,
        };
      }
    }

    // 4. Backup Viber Bot API (strictly verify status === 0; Viber returns HTTP 200 on errors!)
    // Works for both client-WhatsApp and client-Viber bookings so the owner always receives
    // the notification with the single matching quick-reply link regardless of owner channel.
    if (!hasUncertainTimeout() && cfg.viberBotAuthToken && cfg.viberReceiverId) {
      const ok = await runStep('viber_bot_api', async () => {
        const base = (cfg.viberApiBaseUrl || 'https://chatapi.viber.com/pa/send_message').trim();
        const res = await this.fetchImpl(base, {
          method: 'POST',
          headers: {
            'X-Viber-Auth-Token': cfg.viberBotAuthToken!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            receiver: cfg.viberReceiverId,
            type: 'text',
            sender: { name: 'Book&Go Rezervacije' },
            text: message,
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const json = (await res.json().catch(() => null)) as {
          status?: number;
          status_message?: string;
        } | null;
        if (res.ok && json?.status === 0) {
          return { ok: true };
        }
        const detail = json?.status_message || `HTTP ${res.status}`;
        const viberPermanent =
          json?.status === 2 || // invalidAuthToken
          json?.status === 5 || // receiverNotRegistered
          json?.status === 6 || // receiverNotSubscribed
          classifyHttpFailure(res.status, detail) === 'permanent';
        return {
          ok: false,
          httpStatus: res.status,
          errorKind: viberPermanent ? 'permanent' : 'transient',
          error: sanitizeErrorMessage(`Viber: ${detail}`, 110),
        };
      });
      if (ok) {
        return {
          status: 'notification_sent',
          channel: 'viber_bot_api',
          channelsTried: attempts.map((a) => a.channel),
          attemptedAt,
          error: '',
          attempts,
        };
      }
    }

    // 5. Backup HTTPS Webhook (Make.com / Zapier / n8n) with DNS-aware SSRF & redirect protection
    if (!hasUncertainTimeout() && cfg.bookingWebhookUrl) {
      const safeUrl = cfg.allowLocalTestEndpoints
        ? (() => {
            try {
              return new URL(cfg.bookingWebhookUrl!);
            } catch {
              return null;
            }
          })()
        : await validatePublicHttpsUrlWithDns(cfg.bookingWebhookUrl);
      if (safeUrl) {
        const ok = await runStep('webhook', async () => {
          const res = await this.fetchImpl(safeUrl.toString(), {
            method: 'POST',
            redirect: 'error',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              bookingId,
              channel: payload.channel,
              createdAt: attemptedAt,
              message,
              booking: payload,
            }),
            signal: AbortSignal.timeout(this.timeoutMs),
          });
          if (res.ok) {
            return { ok: true };
          }
          return {
            ok: false,
            httpStatus: res.status,
            errorKind: classifyHttpFailure(res.status),
            error: `Webhook: HTTP ${res.status}`,
          };
        });
        if (ok) {
          return {
            status: 'notification_sent',
            channel: 'webhook',
            channelsTried: attempts.map((a) => a.channel),
            attemptedAt,
            error: '',
            attempts,
          };
        }
      } else {
        attempts.push({
          channel: 'webhook',
          ok: false,
          errorKind: 'permanent',
          uncertainDelivery: false,
          error: 'Webhook URL odbijen sigurnosnom SSRF proverom.',
        });
      }
    }

    // 6a. Email fallback via Resend HTTPS API (requires configured ADMIN_NOTIFICATION_EMAIL / OWNER_EMAIL)
    if (!hasUncertainTimeout() && cfg.resendApiKey && ownerEmail) {
      const ok = await runStep('email_resend', async () => {
        const base = (cfg.resendApiBaseUrl || 'https://api.resend.com').replace(/\/+$/, '');
        const fromAddress = cfg.emailFrom || 'Book&Go Rezervacije <onboarding@resend.dev>';
        const res = await this.fetchImpl(`${base}/emails`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.resendApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromAddress,
            to: [ownerEmail],
            subject: `Book&Go — Nova rezervacija #${bookingId} (${payload.date} ${payload.time})`,
            text: emailText,
            html: formatOwnerEmailHtml(bookingId, payload),
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const json = (await res.json().catch(() => null)) as {
          id?: string;
          message?: string;
          name?: string;
        } | null;
        if (res.ok && typeof json?.id === 'string' && json.id.length > 0) {
          return { ok: true };
        }
        const detail = json?.message || json?.name || `HTTP ${res.status}`;
        return {
          ok: false,
          httpStatus: res.status,
          errorKind: classifyHttpFailure(res.status, detail),
          error: sanitizeErrorMessage(`Email (Resend): ${detail}`, 110),
        };
      });
      if (ok) {
        return {
          status: 'notification_sent',
          channel: 'email_resend',
          channelsTried: attempts.map((a) => a.channel),
          attemptedAt,
          error: '',
          attempts,
        };
      }
    }

    // 6b. Email fallback via SMTP (nodemailer; requires configured ADMIN_NOTIFICATION_EMAIL / OWNER_EMAIL)
    if (!hasUncertainTimeout() && cfg.smtpHost && cfg.smtpUser && cfg.smtpPass && ownerEmail) {
      const ok = await runStep('email_smtp', async () => {
        const transporter = this.smtpSenderFactory(cfg);
        const fromAddress = cfg.emailFrom || `Book&Go Rezervacije <${cfg.smtpUser}>`;
        const info = await transporter.sendMail({
          from: fromAddress,
          to: ownerEmail,
          subject: `Book&Go — Nova rezervacija #${bookingId} (${payload.date} ${payload.time})`,
          text: emailText,
          html: formatOwnerEmailHtml(bookingId, payload),
        });
        const accepted = Array.isArray(info?.accepted) ? info.accepted : [];
        if (accepted.length > 0 && typeof info?.messageId === 'string' && info.messageId.length > 0) {
          return { ok: true };
        }
        return {
          ok: false,
          errorKind: 'permanent',
          error: 'SMTP server nije prihvatio primaoca.',
        };
      });
      if (ok) {
        return {
          status: 'notification_sent',
          channel: 'email_smtp',
          channelsTried: attempts.map((a) => a.channel),
          attemptedAt,
          error: '',
          attempts,
        };
      }
    }

    const failureSummary = summarizeDispatchFailure(attempts);
    const errorSummary =
      attempts.length === 0
        ? 'Nijedan kanal obaveštavanja (WhatsApp/Viber/Email) nije konfigurisan na serveru.'
        : sanitizeErrorMessage(
            attempts
              .filter((a) => !a.ok)
              .map((a) => a.error || `${a.channel}: greška`)
              .join(' | '),
            235
          );

    return {
      status: 'notification_failed',
      channel: '',
      channelsTried: attempts.map((a) => a.channel),
      attemptedAt,
      error: errorSummary,
      errorKind: attempts.length === 0 ? 'permanent' : failureSummary.errorKind,
      uncertainDelivery: failureSummary.uncertainDelivery,
      attempts,
    };
  }
}
