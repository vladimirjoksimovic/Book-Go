import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const DEFAULT_OWNER_PHONE = '381614068182';

interface BookingPayload {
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
}

// Simple per-IP in-memory rate limiter (max 10 bookings per 10 minutes)
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_REQUESTS = 10;
const ipHits = new Map<string, number[]>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (ipHits.get(ip) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_REQUESTS) {
    ipHits.set(ip, recent);
    return true;
  }
  recent.push(now);
  ipHits.set(ip, recent);
  return false;
}

function cleanText(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function validatePublicHttpsUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host === '169.254.169.254' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function validateBookingPayload(body: unknown): { data?: BookingPayload; error?: string } {
  if (!body || typeof body !== 'object') {
    return { error: 'Neispravan format zahteva.' };
  }
  const b = body as Record<string, unknown>;

  const channel = b.channel === 'viber' ? 'viber' : b.channel === 'whatsapp' ? 'whatsapp' : null;
  if (!channel) return { error: 'Izaberite WhatsApp ili Viber.' };

  const lang = b.lang === 'en' ? 'en' : b.lang === 'ru' ? 'ru' : 'sr';
  const direction =
    b.direction === 'from_airport'
      ? 'from_airport'
      : b.direction === 'to_airport'
      ? 'to_airport'
      : null;
  if (!direction) return { error: 'Neispravan smer transfera.' };

  const pickupAddress = cleanText(b.pickupAddress, 220);
  const dropoffAddress = cleanText(b.dropoffAddress, 220);
  const zoneLabel = cleanText(b.zoneLabel, 40);
  const date = cleanText(b.date, 20);
  const time = cleanText(b.time, 10);
  const firstName = cleanText(b.firstName, 60);
  const lastName = cleanText(b.lastName, 60);
  const phone = cleanText(b.phone, 35);
  const flight = cleanText(b.flight, 30);

  if (!pickupAddress || !dropoffAddress || !date || !time) {
    return { error: 'Nedostaju podaci o ruti ili terminu.' };
  }
  if (!firstName || !lastName || !phone || phone.length < 6) {
    return { error: 'Unesite ispravno ime, prezime i broj telefona.' };
  }

  const distanceKm = Number(b.distanceKm);
  const totalRsd = Number(b.totalRsd);
  const approxEur = Number(b.approxEur);
  const passengers = Number(b.passengers);
  const bags = Number(b.bags);
  const extraStopsCount = Number(b.extraStopsCount);

  if (
    !Number.isFinite(distanceKm) ||
    distanceKm <= 0 ||
    distanceKm > 1000 ||
    !Number.isFinite(totalRsd) ||
    totalRsd < 1000 ||
    totalRsd > 200000 ||
    !Number.isFinite(approxEur) ||
    !Number.isInteger(passengers) ||
    passengers < 1 ||
    passengers > 4 ||
    !Number.isInteger(bags) ||
    bags < 0 ||
    bags > 10 ||
    !Number.isInteger(extraStopsCount) ||
    extraStopsCount < 0 ||
    extraStopsCount > 3
  ) {
    return { error: 'Neispravne vrednosti za putnike, prtljag ili cenu.' };
  }

  const extraAddresses = Array.isArray(b.extraAddresses)
    ? b.extraAddresses
        .slice(0, extraStopsCount)
        .map((item) => cleanText(item, 180))
        .filter(Boolean)
    : [];

  return {
    data: {
      channel,
      lang,
      direction,
      pickupAddress,
      dropoffAddress,
      zoneLabel: zoneLabel || 'Zona',
      distanceKm: Math.round(distanceKm * 10) / 10,
      totalRsd: Math.round(totalRsd),
      approxEur: Math.round(approxEur),
      date,
      time,
      passengers,
      bags,
      extraStopsCount,
      extraAddresses,
      childSeat: Boolean(b.childSeat),
      flight,
      firstName,
      lastName,
      phone,
    },
  };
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

function formatOwnerMessage(bookingId: string, d: BookingPayload): string {
  const replyLine =
    d.channel === 'whatsapp'
      ? '🟢 KLIJENT ČEKA ODGOVOR NA: WHATSAPP'
      : '🟣 KLIJENT ČEKA ODGOVOR NA: VIBER';
  const dirLabel =
    d.direction === 'to_airport'
      ? 'Do aerodroma (Terminal 2 - Odlasci)'
      : 'Od aerodroma (Terminal 2)';

  const clientDigits = normalizeClientPhone(d.phone);
  const prefilledConfirm = `Poštovani ${d.firstName}, potvrđujemo Vašu Book&Go rezervaciju #${bookingId} za ${d.date} u ${d.time} (${d.pickupAddress} → ${d.dropoffAddress}). Fiksna cena: ${d.totalRsd.toLocaleString('sr-RS')} RSD (plaćanje po završetku vožnje: gotovina, kartica, IPS QR ili eFaktura / SEF). Javićemo Vam se 30–45 min pre polaska radi završne potvrde.`;
  const replyLink = clientDigits
    ? d.channel === 'whatsapp'
      ? `Odgovori klijentu (WhatsApp): https://wa.me/${clientDigits}?text=${encodeURIComponent(prefilledConfirm)}`
      : `Odgovori klijentu (Viber): viber://chat?number=%2B${clientDigits}`
    : '';

  const lines = [
    `BOOK&GO — NOVA REZERVACIJA #${bookingId}`,
    replyLine,
    `────────────────────`,
    `Smer: ${dirLabel}`,
    `Polazak: ${d.pickupAddress}`,
    `Odredište: ${d.dropoffAddress}`,
    `Zona: ${d.zoneLabel} (${d.distanceKm.toFixed(1)} km)`,
    `Fiksna cena: ${d.totalRsd.toLocaleString('sr-RS')} RSD (≈ ${d.approxEur} EUR)`,
    `Datum i vreme: ${d.date} u ${d.time}`,
    `Putnici: ${d.passengers} | Prtljag: ${d.bags}`,
    `Dodatne adrese: ${d.extraStopsCount}${
      d.extraAddresses.length > 0 ? ` (${d.extraAddresses.join('; ')})` : ''
    }`,
    `Dečije sedište: ${d.childSeat ? 'Da (besplatno)' : 'Ne'}`,
    `Broj leta: ${d.flight || 'Nije naveden'}`,
    `Putnik: ${d.firstName} ${d.lastName}`,
    `Telefon klijenta: ${d.phone}`,
    `Plaćanje: Po završetku vožnje (gotovina / kartica / IPS QR / SEF)`,
    ...(replyLink ? [`────────────────────`, replyLink] : []),
  ];

  return lines.join('\n');
}

function resolveGreenApiHost(greenId: string): string {
  const raw = process.env.GREEN_API_HOST?.trim();
  if (raw) {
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

async function dispatchNotifications(bookingId: string, payload: BookingPayload, message: string) {
  const deliveredVia: string[] = [];
  const ownerPhone = (process.env.OWNER_WHATSAPP_TO || DEFAULT_OWNER_PHONE).replace(/[^\d]/g, '');

  const tasks: Array<Promise<void>> = [];

  // Send ALL bookings (both WhatsApp and Viber) to owner's WhatsApp with clear channel tag
  // 1. WhatsApp via GREEN-API (free Developer tier supports up to 3 chats — ideal for owner alerts)
  const greenId = process.env.GREEN_API_ID_INSTANCE?.trim();
  const greenToken = process.env.GREEN_API_API_TOKEN_INSTANCE?.trim();
  if (greenId && greenToken && ownerPhone && /^\d+$/.test(greenId)) {
    tasks.push(
      (async () => {
        const host = resolveGreenApiHost(greenId);
        const endpoint = `${host}/waInstance${encodeURIComponent(greenId)}/sendMessage/${encodeURIComponent(greenToken)}`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chatId: `${ownerPhone}@c.us`,
            message,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          deliveredVia.push('whatsapp_green_api');
        } else {
          console.error('GREEN-API WhatsApp dispatch failed with status:', res.status);
        }
      })().catch((err) => console.error('GREEN-API WhatsApp error:', err?.message || err))
    );
  }

  // 2. WhatsApp via Official Meta WhatsApp Cloud API
  const waToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (waToken && waPhoneId && ownerPhone) {
    tasks.push(
      (async () => {
        const endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(waPhoneId)}/messages`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${waToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: ownerPhone,
            type: 'text',
            text: { body: message },
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          deliveredVia.push('whatsapp_cloud_api');
        } else {
          console.error('WhatsApp Cloud API dispatch failed with status:', res.status);
        }
      })().catch((err) => console.error('WhatsApp Cloud API error:', err?.message || err))
    );
  }

  // 3. WhatsApp via CallMeBot (optional fallback)
  const callMeBotKey = process.env.CALLMEBOT_API_KEY?.trim();
  if (callMeBotKey && ownerPhone) {
    tasks.push(
      (async () => {
        const url = new URL('https://api.callmebot.com/whatsapp.php');
        url.searchParams.set('phone', ownerPhone);
        url.searchParams.set('text', message);
        url.searchParams.set('apikey', callMeBotKey);
        const res = await fetch(url.toString(), { signal: AbortSignal.timeout(8000) });
        if (res.ok) {
          deliveredVia.push('whatsapp_callmebot');
        } else {
          console.error('CallMeBot WhatsApp dispatch failed with status:', res.status);
        }
      })().catch((err) => console.error('CallMeBot WhatsApp dispatch error:', err?.message || err))
    );
  }

  // 4. Optional Viber Bot API (used in addition if configured and customer chose Viber)
  if (payload.channel === 'viber') {
    const viberToken = process.env.VIBER_BOT_AUTH_TOKEN?.trim();
    const viberReceiver = process.env.VIBER_RECEIVER_ID?.trim();
    if (viberToken && viberReceiver) {
      tasks.push(
        (async () => {
          const res = await fetch('https://chatapi.viber.com/pa/send_message', {
            method: 'POST',
            headers: {
              'X-Viber-Auth-Token': viberToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              receiver: viberReceiver,
              type: 'text',
              sender: { name: 'Book&Go Rezervacije' },
              text: message,
            }),
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            deliveredVia.push('viber_bot_api');
          } else {
            console.error('Viber Bot API dispatch failed with status:', res.status);
          }
        })().catch((err) => console.error('Viber Bot API error:', err?.message || err))
      );
    }
  }

  // 5. Optional HTTPS Webhook (Make.com / Zapier / n8n)
  const rawWebhook = process.env.BOOKING_WEBHOOK_URL?.trim();
  if (rawWebhook) {
    const safeUrl = validatePublicHttpsUrl(rawWebhook);
    if (safeUrl) {
      tasks.push(
        (async () => {
          const res = await fetch(safeUrl.toString(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              bookingId,
              channel: payload.channel,
              createdAt: new Date().toISOString(),
              message,
              booking: payload,
            }),
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            deliveredVia.push('webhook');
          } else {
            console.error('Booking webhook failed with status:', res.status);
          }
        })().catch((err) => console.error('Booking webhook error:', err?.message || err))
      );
    }
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }

  return deliveredVia;
}

function resolveSiteOrigin(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Fall through to request host
    }
  }
  const host = req.get('host');
  if (host && /^[a-zA-Z0-9.-]+(:\d+)?$/.test(host)) {
    return `${req.protocol}://${host}`;
  }
  return `http://localhost:${PORT}`;
}

function resolveGaMeasurementId(): string | null {
  const raw = (process.env.GA_MEASUREMENT_ID || process.env.VITE_GA_MEASUREMENT_ID || '')
    .trim()
    .toUpperCase();
  return /^G-[A-Z0-9]{6,15}$/.test(raw) ? raw : null;
}

function resolveSearchConsoleToken(): string | null {
  let raw = (
    process.env.GOOGLE_SITE_VERIFICATION ||
    process.env.VITE_GOOGLE_SITE_VERIFICATION ||
    ''
  ).trim();
  if (!raw) return null;
  // Allow user to paste either the raw token or the entire <meta ... content="TOKEN"> snippet
  const metaMatch = raw.match(/content\s*=\s*["']([^"']+)["']/i);
  if (metaMatch?.[1]) {
    raw = metaMatch[1].trim();
  }
  return /^[A-Za-z0-9._-]{10,128}$/.test(raw) ? raw : null;
}

function injectHeadTags(html: string, origin: string): string {
  const snippets: string[] = [];

  snippets.push(`<link rel="canonical" href="${origin}/" />`);

  const gscToken = resolveSearchConsoleToken();
  if (gscToken) {
    snippets.push(`<meta name="google-site-verification" content="${gscToken}" />`);
  }

  const gaId = resolveGaMeasurementId();
  if (gaId) {
    snippets.push(
      `<script async src="https://www.googletagmanager.com/gtag/js?id=${gaId}"></script>`,
      `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${gaId}',{anonymize_ip:true});</script>`
    );
  }

  const injection = snippets.join('\n    ');
  let output = html.includes('<!-- BOOKANDGO_HEAD_INJECT -->')
    ? html.replace('<!-- BOOKANDGO_HEAD_INJECT -->', injection)
    : html.replace('</head>', `    ${injection}\n  </head>`);

  // Resolve relative OG/Twitter image paths to absolute URLs for social crawlers & Googlebot
  output = output
    .replace(
      'content="/images/og-bookandgo.jpg"',
      `content="${origin}/images/og-bookandgo.jpg"`
    )
    .replace(
      'content="/images/og-bookandgo.jpg"',
      `content="${origin}/images/og-bookandgo.jpg"`
    )
    .replace(
      '"image": "/images/og-bookandgo.jpg"',
      `"image": "${origin}/images/og-bookandgo.jpg"`
    );

  return output;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));

  // Baseline security & static asset caching headers
  app.use((req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (
      req.path.startsWith('/images/') ||
      req.path.startsWith('/assets/') ||
      req.path === '/favicon.svg'
    ) {
      res.setHeader(
        'Cache-Control',
        IS_PROD ? 'public, max-age=2592000, immutable' : 'public, max-age=3600'
      );
    }
    next();
  });

  app.get('/robots.txt', (req: Request, res: Response) => {
    const origin = resolveSiteOrigin(req);
    res.type('text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`);
  });

  app.get('/sitemap.xml', (req: Request, res: Response) => {
    const origin = resolveSiteOrigin(req);
    const today = new Date().toISOString().slice(0, 10);
    res.type('application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        `  <url>\n` +
        `    <loc>${origin}/</loc>\n` +
        `    <lastmod>${today}</lastmod>\n` +
        `    <changefreq>weekly</changefreq>\n` +
        `    <priority>1.0</priority>\n` +
        `  </url>\n` +
        `</urlset>\n`
    );
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/bookings', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    if (isRateLimited(clientIp)) {
      res.status(429).json({
        ok: false,
        error: 'Previše zahteva u kratkom vremenu. Pokušajte ponovo za nekoliko minuta.',
      });
      return;
    }

    const validation = validateBookingPayload(req.body);
    if (!validation.data) {
      res.status(400).json({ ok: false, error: validation.error || 'Neispravni podaci.' });
      return;
    }

    const bookingId = `BG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const ownerMessage = formatOwnerMessage(bookingId, validation.data);

    try {
      const deliveredVia = await dispatchNotifications(bookingId, validation.data, ownerMessage);
      console.info(`[Book&Go] Booking ${bookingId} accepted (${validation.data.channel})`, {
        zone: validation.data.zoneLabel,
        totalRsd: validation.data.totalRsd,
        deliveredVia,
      });

      res.status(200).json({
        ok: true,
        bookingId,
        channel: validation.data.channel,
      });
    } catch (err) {
      console.error('Unexpected booking dispatch error:', err);
      res.status(500).json({
        ok: false,
        error: 'Došlo je do greške pri slanju zahteva. Pokušajte ponovo.',
      });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.get(['/', '/index.html', '/admin'], async (req: Request, res: Response, next) => {
      try {
        const indexPath = path.resolve(__dirname, 'index.html');
        const rawHtml = fs.readFileSync(indexPath, 'utf-8');
        const injected = injectHeadTags(rawHtml, resolveSiteOrigin(req));
        const transformed = await vite.transformIndexHtml(req.originalUrl, injected);
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').end(transformed);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        index: false,
        etag: true,
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (
            filePath.includes(`${path.sep}assets${path.sep}`) ||
            filePath.includes(`${path.sep}images${path.sep}`)
          ) {
            res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
          }
        },
      })
    );
    app.get('*', (req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        const rawHtml = fs.readFileSync(indexFile, 'utf-8');
        const injected = injectHeadTags(rawHtml, resolveSiteOrigin(req));
        res
          .status(200)
          .setHeader('Cache-Control', 'no-cache')
          .setHeader('Content-Type', 'text/html; charset=utf-8')
          .send(injected);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Book&Go server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
