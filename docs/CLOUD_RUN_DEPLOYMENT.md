# Book&Go — Vodič za pripremu Google Cloud Run produkcije i staging okruženja

Ovaj dokument sadrži potpune ručne korake koje ovlašćeni vlasnik izvršava kada bude spreman za postavljanje **staging** (`bookandgo-staging`) i kasnije **production** (`https://bookandgo.rs`) okruženja na Google Cloud Run. Nijedan cloud resurs, deploy, billing ili DNS zapis ne aktivira se automatski iz AI Studio okruženja.

---

## 1. Dva zasebna Firebase / GCP projekta (obavezno razdvajanje)

Staging i Production moraju koristiti potpuno odvojene Firebase projekte, Firestore baze, API ključeve i Secret Manager tajne:

| Okruženje | Projekat | Firestore baza | Domen | Notifikacije | SEO indeksiranje |
| --- | --- | --- | --- | --- | --- |
| **Staging** | `bookandgo-staging` (`596570814601`) | `(default)` (`eur3`) | Cloud Run URL ili `staging.bookandgo.rs` | `NOTIFICATION_MODE=sandbox` (blokirano stvarno slanje) | Uvek `noindex, nofollow` + `Disallow: /` + `/sitemap.xml` `404` |
| **Production** | Zaseban prod projekat (vlasnik kreira ručno, bez oznaka `staging`/`test`/`dev`) | `(default)` (`eur3`) | `https://bookandgo.rs` | `NOTIFICATION_MODE=live` | `index, follow` + `sitemap.xml` + canonical + `hreflang` |

**Pravila izolacije (ugrađena fail-fast u `server/runtimeConfig.ts` i `server/frontendFirebaseConfig.ts`):**
1. Staging i Production **nikada** ne koriste AI Studio sandbox projekat (`unified-ripple-3g33w`), sandbox bazu niti `firebase-applet-config.json`.
2. U `APP_ENV=production` server odbija pokretanje ako `FIREBASE_PROJECT_ID` sadrži `staging`/`test`/`dev`/`sandbox`, ako je `NOTIFICATION_MODE=sandbox`, ako `PUBLIC_SITE_URL` nije javni HTTPS domen, ako je `REQUIRE_SERVER_ROUTE_VERIFICATION` različit od `true`, ili ako je `GOOGLE_MAPS_SERVER_API_KEY` identičan klijentskom `VITE_GOOGLE_MAPS_API_KEY`.
3. Svi javni upisi u Firestore kolekcije su zatvoreni u `firestore.rules` (Zadatak 8); server koristi isključivo Cloud Run IAM (`ENABLE_GCP_METADATA_AUTH=true`).

---

## 2. Google Secret Manager (upravljanje tajnama)

Sve serverske tajne čuvati isključivo u **Google Secret Manager-u** (potpuno odvojene vrednosti za Staging i Production) i prosleđivati Cloud Run servisu preko `--set-secrets`:

- **Obavezne za Staging i Production (svaka min. 32 nasumična karaktera, međusobno različite):**
  - `QUOTE_SIGNING_SECRET` (`openssl rand -hex 32`)
  - `QUEUE_ENCRYPTION_KEY` (`openssl rand -hex 32`)
  - `RATE_LIMIT_HASH_SALT` (`openssl rand -hex 32`)
  - `GOOGLE_MAPS_SERVER_API_KEY` (zaseban od `VITE_GOOGLE_MAPS_API_KEY`, ograničen isključivo na **Routes API**)
- **Opcione bezbednosne tajne (obavezne kada su uključene zastavice):**
  - `TURNSTILE_SECRET_KEY` (min. 20 karaktera, obavezno kada je `REQUIRE_TURNSTILE=true`)
- **Produkcijske tajne za stvarna obaveštenja (ISKLJUČIVO u Production projektu, NIKADA na Staging-u):**
  - E-mail: `RESEND_API_KEY` **ili** `SMTP_PASS` (uz `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER` i obavezan `EMAIL_FROM` + `ADMIN_NOTIFICATION_EMAIL`)
  - WhatsApp / Viber (po izboru provajdera): `GREEN_API_API_TOKEN_INSTANCE` / `WHATSAPP_ACCESS_TOKEN` / `VIBER_BOT_AUTH_TOKEN`

Nikada ne prosleđivati ove tajne kao Docker `ARG`, `VITE_*` promenljive ili fajlove u repozitorijumu.

---

## 3. Namenski Cloud Run Service Account i IAM dozvole

Za svako okruženje kreirati namenski Service Account (npr. `bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com` za staging i `bookandgo-prod-runtime@<PROD_PROJECT_ID>.iam.gserviceaccount.com` za produkciju) sa samo 3 minimalne IAM uloge:

- `roles/datastore.user` — pristup Firestore bazi (uključujući `/bookings`, `/rate_limits`, `/notification_queue`, `/booking_idempotency` preko keyless metadata OAuth2 tokena kada je `ENABLE_GCP_METADATA_AUTH=true`).
- `roles/secretmanager.secretAccessor` — čitanje dodeljenih tajni iz Secret Manager-a.
- `roles/logging.logWriter` — upis standardnih aplikativnih logova u Cloud Logging.

Ne koristiti Compute Engine default service account niti `Editor`/`Owner` uloge.

---

## 4. Konfiguracija produkcionog domena `https://bookandgo.rs` (Loopia DNS i SSL)

Aplikacija u produkciji (`APP_ENV=production`, `PUBLIC_SITE_URL=https://bookandgo.rs`):
- Automatski vraća `301` preusmeravanje za `http://bookandgo.rs/*` -> `https://bookandgo.rs/*` (na osnovu `X-Forwarded-Proto: http`).
- Automatski vraća `301` preusmeravanje za `https://www.bookandgo.rs/*` -> `https://bookandgo.rs/*` (kanonski non-www domen).
- Nikada ne preusmerava `/api/health` i `/healthz` health probe rute.
- Generiše apsolutne canonical, `hreflang` (`sr-Latn-RS`, `en`, `ru`, `x-default`), `robots.txt` i `sitemap.xml` isključivo za `https://bookandgo.rs`.

**Ručni koraci vlasnika u Google Cloud + Loopia DNS panelu (tek nakon odobrenog Staging E2E testa):**
1. U Google Cloud Console -> Cloud Run -> **Manage Custom Domains** (ili External HTTPS Load Balancer sa Google-managed SSL sertifikatom) mapirati oba domena: `bookandgo.rs` i `www.bookandgo.rs`.
2. U Loopia DNS panelu uneti `A` / `AAAA` zapise za apex domen `bookandgo.rs` i `CNAME` (`ghs.googlehosted.com.`) za `www.bookandgo.rs` prema tačnim vrednostima koje prikaže Google Cloud.
3. Sačekati automatsko izdavanje Google-managed TLS/SSL sertifikata i proveriti HTTPS na oba domena.
4. U Google Cloud Console -> APIs & Services -> Credentials ograničiti produkcioni `VITE_GOOGLE_MAPS_API_KEY` po HTTP refereru isključivo na `https://bookandgo.rs/*` i `https://www.bookandgo.rs/*`.
5. U produkcionom Firebase projektu -> Authentication -> Settings -> Authorized domains dodati `bookandgo.rs` i `www.bookandgo.rs` (i uključiti Firebase App Check reCAPTCHA v3 ako se aktivira `REQUIRE_FIREBASE_APP_CHECK=true`).
6. U Google Analytics 4 i Google Search Console dodati `https://bookandgo.rs` i proslediti `GA_MEASUREMENT_ID` (`G-...`) i `GOOGLE_SITE_VERIFICATION` kao ne-tajne Cloud Run env promenljive.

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
   - Potvrditi da servisni nalog ima dodeljenu ulogu `roles/datastore.user` u odgovarajućem GCP projektu.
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

---

## 6. Pripremljena produkciona procedura (IZVRŠAVA SE TEK NAKON USPEŠNOG STAGING E2E I ODOBRENJA VLASNIKA)

1. **Docker Build (isključivo produkcioni `VITE_FIREBASE_*` i produkcioni browser Maps/Turnstile/App Check ključevi):**
   ```bash
   docker build \
     --build-arg APP_ENV=production \
     --build-arg VITE_FIREBASE_API_KEY="<PROD_WEB_API_KEY>" \
     --build-arg VITE_FIREBASE_AUTH_DOMAIN="<PROD_PROJECT_ID>.firebaseapp.com" \
     --build-arg VITE_FIREBASE_PROJECT_ID="<PROD_PROJECT_ID>" \
     --build-arg VITE_FIREBASE_STORAGE_BUCKET="<PROD_PROJECT_ID>.firebasestorage.app" \
     --build-arg VITE_FIREBASE_MESSAGING_SENDER_ID="<PROD_PROJECT_NUMBER>" \
     --build-arg VITE_FIREBASE_APP_ID="<PROD_WEB_APP_ID>" \
     --build-arg VITE_FIREBASE_DATABASE_ID="(default)" \
     --build-arg VITE_GOOGLE_MAPS_API_KEY="<PROD_BROWSER_MAPS_KEY>" \
     --build-arg VITE_TURNSTILE_SITE_KEY="<PROD_TURNSTILE_SITE_KEY>" \
     --build-arg VITE_FIREBASE_APP_CHECK_SITE_KEY="<PROD_RECAPTCHA_V3_SITE_KEY>" \
     -t europe-west1-docker.pkg.dev/<PROD_PROJECT_ID>/bookandgo/web:prod-v1 .

   docker push europe-west1-docker.pkg.dev/<PROD_PROJECT_ID>/bookandgo/web:prod-v1
   ```
2. **Cloud Run Production Deploy (`APP_ENV=production`, `PUBLIC_SITE_URL=https://bookandgo.rs`, `NOTIFICATION_MODE=live`):**
   ```bash
   gcloud run deploy bookandgo-prod \
     --project=<PROD_PROJECT_ID> \
     --region=europe-west1 \
     --image=europe-west1-docker.pkg.dev/<PROD_PROJECT_ID>/bookandgo/web:prod-v1 \
     --service-account=bookandgo-prod-runtime@<PROD_PROJECT_ID>.iam.gserviceaccount.com \
     --allow-unauthenticated \
     --set-env-vars="NODE_ENV=production,APP_ENV=production,PUBLIC_SITE_URL=https://bookandgo.rs,APP_URL=https://bookandgo.rs,ALLOWED_ORIGINS=https://bookandgo.rs\,https://www.bookandgo.rs,NOTIFICATION_MODE=live,ENABLE_GCP_METADATA_AUTH=true,FIREBASE_PROJECT_ID=<PROD_PROJECT_ID>,FIREBASE_PROJECT_NUMBER=<PROD_PROJECT_NUMBER>,FIREBASE_DATABASE_ID=(default),STAGING_FIREBASE_PROJECT_ID=bookandgo-staging,OWNER_ADMIN_EMAIL=vladimirjoksimovic986@gmail.com,REQUIRE_SERVER_ROUTE_VERIFICATION=true,REQUIRE_TURNSTILE=true,TURNSTILE_EXPECTED_HOSTNAME=bookandgo.rs,REQUIRE_FIREBASE_APP_CHECK=true,EMAIL_FROM=<VERIFIED_SENDER>,ADMIN_NOTIFICATION_EMAIL=<ADMIN_EMAIL>,OWNER_WHATSAPP_TO=381614068182,GA_MEASUREMENT_ID=<G-XXXXXXXXXX>,GOOGLE_SITE_VERIFICATION=<GSC_TOKEN>" \
     --set-secrets="QUOTE_SIGNING_SECRET=QUOTE_SIGNING_SECRET:latest,QUEUE_ENCRYPTION_KEY=QUEUE_ENCRYPTION_KEY:latest,RATE_LIMIT_HASH_SALT=RATE_LIMIT_HASH_SALT:latest,GOOGLE_MAPS_SERVER_API_KEY=GOOGLE_MAPS_SERVER_API_KEY:latest,TURNSTILE_SECRET_KEY=TURNSTILE_SECRET_KEY:latest,RESEND_API_KEY=RESEND_API_KEY:latest"
   ```
   *(Napomena: po potrebi umesto `RESEND_API_KEY` koristiti SMTP tajnu `SMTP_PASS` + `SMTP_HOST`/`SMTP_PORT`/`SMTP_SECURE`/`SMTP_USER`, i po izboru dodati WhatsApp/Viber serverske tajne. Ako se Turnstile ili App Check aktiviraju u drugoj fazi, postaviti odgovarajuću `REQUIRE_*` zastavicu na `false` dok ključevi ne budu verifikovani.)*
