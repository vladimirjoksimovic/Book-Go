# Book&Go — Vodič za pripremu Google Cloud Run produkcije i staging okruženja

Ovaj dokument sadrži korake koje vlasnik izvršava ručno kada bude spreman za postavljanje **staging** i **production** okruženja na Google Cloud Run. Tokom Zadatka 7 nijedan cloud resurs nije kreiran, nijedan deploy nije pokrenut i DNS zapisi za `bookandgo.rs` nisu menjani.

---

## 1. Dva zasebna Firebase / GCP projekta (obavezno razdvajanje)

Staging i Production moraju koristiti potpuno odvojene Firebase projekte i Firestore baze:

| Okruženje | Preporučeni naziv projekta (primer) | Firestore baza | Domen | Notifikacije | SEO indeksiranje |
| --- | --- | --- | --- | --- | --- |
| **Staging** | npr. `bookandgo-staging` (vlasnik kreira ručno) | `(default)` u staging projektu | Cloud Run URL ili `staging.bookandgo.rs` | `NOTIFICATION_MODE=sandbox` (blokirano stvarno slanje) | Uvek `noindex, nofollow` + `Disallow: /` |
| **Production** | npr. `bookandgo-prod` (vlasnik kreira ručno) | `(default)` u prod projektu | `https://bookandgo.rs` | `NOTIFICATION_MODE=live` | `index, follow` + `sitemap.xml` + canonical |

**Ručni koraci vlasnika:**
1. Kreirati poseban Firebase/GCP projekat za **Staging** (uključiti Firestore Database + Firebase Authentication sa Google provider-om).
2. Kreirati poseban Firebase/GCP projekat za **Production** (uključiti Firestore Database + Firebase Authentication sa Google provider-om + autorizovane domene `bookandgo.rs` i `www.bookandgo.rs`).
3. Postaviti iste `firestore.rules` u oba projekta (u Zadatku 8 sledi zatvaranje javnih upisa i prelazak na potpuno server-side upis).
4. Ne koristiti AI Studio test projekat za produkciju — server automatski odbija pokretanje u `APP_ENV=production` ako prepozna AI Studio sandbox projekat/bazu ili `staging`/`test`/`dev` oznake.

---

## 2. Google Secret Manager (upravljanje tajnama)

Sve serverske tajne čuvati u **Google Secret Manager-u** (zasebne tajne u Staging projektu i zasebne u Production projektu) i povezati ih na Cloud Run servis pomoću `--set-secrets`:

- `QUOTE_SIGNING_SECRET` (min. 32 karaktera; generisati sa `openssl rand -hex 32`)
- `QUEUE_ENCRYPTION_KEY` (min. 32 karaktera; zasebna vrednost različita od `QUOTE_SIGNING_SECRET`)
- `RATE_LIMIT_HASH_SALT` (min. 32 karaktera; zasebna nasumična vrednost)
- `GOOGLE_MAPS_SERVER_API_KEY` (zaseban od `VITE_GOOGLE_MAPS_API_KEY`, ograničen na **Routes API**)
- `TURNSTILE_SECRET_KEY` (min. 20 karaktera, ako je `REQUIRE_TURNSTILE=true`)
- `RESEND_API_KEY` ili `SMTP_PASS` (samo u produkciji)
- `GREEN_API_API_TOKEN_INSTANCE` / `WHATSAPP_ACCESS_TOKEN` / `VIBER_BOT_AUTH_TOKEN` (samo u produkciji)

Nikada ne prosleđivati ove tajne kao Docker `ARG` ili `VITE_*` promenljive.

---

## 3. Namenski Cloud Run Service Account i IAM dozvole

Za svako okruženje kreirati namenski Service Account (npr. `bookandgo-run-sa@<PROJECT_ID>.iam.gserviceaccount.com`) i dodeliti samo minimalne potrebne IAM uloge:

- `roles/datastore.user` — pristup Firestore bazi (uključujući serverske kolekcije `/rate_limits` i `/notification_queue` preko OAuth2 tokena sa metadata servera kada je `ENABLE_GCP_METADATA_AUTH=true`).
- `roles/secretmanager.secretAccessor` — čitanje isključivo dodeljenih tajni iz Google Secret Manager-a.
- `roles/logging.logWriter` — upis standardnih aplikativnih logova u Cloud Logging.

Ne koristiti podrazumevani Compute Engine default service account sa `Editor` ulogom.

---

## 4. Konfiguracija produkcionog domena `https://bookandgo.rs` (Loopia DNS)

Aplikacija u produkciji (`APP_ENV=production`, `PUBLIC_SITE_URL=https://bookandgo.rs`):
- Automatski vraća `301` preusmeravanje za `http://bookandgo.rs/*` -> `https://bookandgo.rs/*` (kada load balancer/Cloud Run šalje `X-Forwarded-Proto: http`).
- Automatski vraća `301` preusmeravanje za `https://www.bookandgo.rs/*` -> `https://bookandgo.rs/*` (kanonski non-www domen).
- Nikada ne preusmerava `/api/health` i `/healthz` health probe rute.
- Generiše apsolutne canonical, `hreflang` (`sr-Latn-RS`, `en`, `ru`, `x-default`), `robots.txt` i `sitemap.xml` isključivo za `https://bookandgo.rs`.

**Ručni koraci vlasnika u Google Cloud Run + Loopia DNS panelu (kada dođe trenutak za objavu):**
1. U Google Cloud Console -> Cloud Run -> **Manage Custom Domains** (ili External HTTPS Load Balancer sa managed SSL sertifikatom) mapirati oba domena: `bookandgo.rs` i `www.bookandgo.rs`.
2. U Loopia DNS panelu uneti `A` / `AAAA` zapise za apex domen `bookandgo.rs` i `CNAME` (`ghs.googlehosted.com.`) za `www.bookandgo.rs` prema tačnim vrednostima koje prikaže Google Cloud.
3. Sačekati automatsko izdavanje Google-managed TLS/SSL sertifikata i aktivaciju HTTPS-a.
4. U Google Cloud Console -> APIs & Services -> Credentials ograničiti javni `VITE_GOOGLE_MAPS_API_KEY` po HTTP refereru na `https://bookandgo.rs/*` i `https://www.bookandgo.rs/*`.
5. U Firebase Console -> Authentication -> Settings -> Authorized domains dodati `bookandgo.rs` i `www.bookandgo.rs`.

---

## 5. Kontrolisano postavljanje Firestore pravila (ZADATAK 8)

Svi javni upisi u `/bookings`, `/booking_notifications`, `/analytics_events` i `/booking_idempotency` su zatvoreni (`allow create: if false;`), pa backend server **mora** imati aktivan Google Cloud IAM identitet (`ENABLE_GCP_METADATA_AUTH=true` + uloga `roles/datastore.user`) pre aktiviranja pravila.

**Redosled postavljanja (uvek prvo Staging, pa tek posle potvrde Production):**

1. **Provera pravila lokalno pre deploy-a:**
   ```bash
   npx eslint firestore.rules
   npx tsx scripts/test-firestore-security-rules.ts
   ```
2. **Provera IAM uloge na Cloud Run servisnom nalogu:**
   - Potvrditi da `bookandgo-run-sa@<PROJECT_ID>.iam.gserviceaccount.com` ima dodeljenu ulogu `roles/datastore.user` u odgovarajućem GCP projektu.
   - Potvrditi da Cloud Run servis ima podešeno `ENABLE_GCP_METADATA_AUTH=true`.
3. **Postavljanje na Staging Firebase projekat (OBAVEZNO eksplicitno navođenje `--project bookandgo-staging`):**
   - Repozitorijum namerno **NE sadrži `.firebaserc`** niti podrazumevani projekat kako bi se sprečilo slučajno pokretanje deploy-a ka produkciji.
   - Minimalni `firebase.json` referencira isključivo `firestore.rules` (bez Hosting, Functions, Storage ili drugih Firebase servisa).
   - Komanda za budući ručni staging deploy (izvršava vlasnik tek kada bude spreman):
   ```bash
   firebase login
   firebase deploy --only firestore:rules --project bookandgo-staging
   ```
   - Nikada ne pokretati `firebase deploy --only firestore:rules` bez eksplicitnog `--project` parametra i nikada ne dodavati podrazumevani produkcioni projekat u `.firebaserc`.
   - Proveriti na Staging okruženju (`bookandgo-staging`, project number `596570814601`, baza `(default)` u `eur3`):
     - Javna rezervacija preko `/api/bookings` prolazi i čuva se u Firestore bazi.
     - Direktan anonimni REST `POST` na `/bookings`, `/booking_notifications`, `/analytics_events`, `/booking_idempotency` vraća `403 PERMISSION_DENIED`.
     - Admin panel (Google prijava + `/api/admin/*`) čita rezervacije (uključujući e-mail klijenta), menja status i beleži `booking_history`.
4. **Postavljanje na Production Firebase projekat (tek nakon potpune verifikacije na `bookandgo-staging`, uz zasebno eksplicitno `--project`):**
   ```bash
   firebase deploy --only firestore:rules --project <PRODUCTION_FIREBASE_PROJECT_ID>
   ```
   - Ponoviti proveru da anonimni `GET`/`POST` na Firestore REST API vraća `403 PERMISSION_DENIED`, a da javna rezervacija i Admin panel na `https://bookandgo.rs` rade bez greške.

