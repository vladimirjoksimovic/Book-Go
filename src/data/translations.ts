export type Lang = 'sr' | 'en' | 'ru';

export const PHONE_E164 = '381614068182';
export const PHONE_DISPLAY = '+381 61 406 8182';
export const EMAIL_ADDRESS = 'bookandgoservicenow@gmail.com';
export const GOOGLE_REVIEWS_URL = 'https://share.google/A9c8PlfxRLxGcYTO7';
export const FACEBOOK_URL = 'https://www.facebook.com/profile.php?id=61582466402301';
export const INSTAGRAM_URL = 'https://www.instagram.com/aerodromtransferibeograd?bqrl=aG1ua2o3NXR1ZXo4';

export const AIRPORT_NAME_SR = 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)';
export const AIRPORT_NAME_EN = 'Belgrade Nikola Tesla Airport — Terminal 2 (Departures)';
export const AIRPORT_NAME_RU = 'Аэропорт Никола Тесла — Терминал 2 (Вылет)';

export const TRANSLATIONS: Record<Lang, {
  pageTitle: string;
  pageDesc: string;
  topAvail: string;
  topCity: string;
  navBooking: string;
  navPrices: string;
  navHow: string;
  navReviews: string;
  navFaq: string;
  navCta: string;
  eyebrow: string;
  heroTitleStart: string;
  heroTitleEm: string;
  heroCopy: string;
  heroBtnBook: string;
  hp1: string;
  hp2: string;
  hp3: string;
  calcTitle: string;
  calcSub: string;
  dirToAirport: string;
  dirFromAirport: string;
  swapTitle: string;
  lblPickup: string;
  lblDropoff: string;
  airportLocked: string;
  phAddress: string;
  lblDate: string;
  lblTime: string;
  lblPassengers: string;
  lblBags: string;
  extraToggleOpen: string;
  extraToggleClose: string;
  lblExtraStops: string;
  stop0: string;
  stop1: string;
  stop2: string;
  stop3: string;
  extraAddressPlaceholder: string;
  childSeat: string;
  cashOnlyNote: string;
  calcBtn: string;
  calculatingBtn: string;
  errPickAddress: string;
  errRouteNotFound: string;
  errFillStep1: string;
  errFillStep2: string;
  resultHeading: string;
  oneWayLabel: string;
  zoneBadgePrefix: string;
  kmLabel: string;
  durationLabel: string;
  zoneExplainZ1: string;
  zoneExplainZ2: string;
  zoneExplainZ3: string;
  zoneExplainZ4: string;
  extraStopsExplain: string;
  contactStepTitle: string;
  lblFirstName: string;
  phFirstName: string;
  lblLastName: string;
  phLastName: string;
  lblPhone: string;
  phPhone: string;
  lblFlight: string;
  phFlight: string;
  waPrimaryBtn: string;
  viberAltHint: string;
  viberSecondaryBtn: string;
  disclaimer: string;
  confirmTitle: string;
  confirmChannelNote: string;
  confirmNextHeading: string;
  next1Title: string;
  next1Desc: string;
  next2Title: string;
  next2Desc: string;
  next3Title: string;
  next3Desc: string;
  confirmSummaryRoute: string;
  confirmSummaryDateTime: string;
  confirmSummaryPrice: string;
  openWaAgainBtn: string;
  openViberAgainBtn: string;
  viberDesktopHint: string;
  copyMsgBtn: string;
  copiedMsgBtn: string;
  toggleMsgPreview: string;
  editDetailsBtn: string;
  newBookingBtn: string;
  submittingBtn: string;
  errSubmitFailed: string;
  bookingRefLabel: string;
  quickWaMsg: string;
  msgHeader: string;
  msgDirTo: string;
  msgDirFrom: string;
  msgCashOnly: string;
  msgChildSeatYes: string;
  msgChildSeatNo: string;
  msgNotProvided: string;
  msgFooterAsk: string;
  trustRating: string;
  trustReviewsLabel: string;
  trustNoPay: string;
  priceKicker: string;
  priceTitle: string;
  priceIntro: string;
  badgePop: string;
  z1Label: string;
  z1Title: string;
  z2Label: string;
  z2Title: string;
  z3Label: string;
  z3Title: string;
  z4Label: string;
  z4Title: string;
  pOneWay: string;
  pExtraKm: string;
  clickZoneHint: string;
  inc1: string;
  inc2: string;
  inc3: string;
  inc4: string;
  stepsKicker: string;
  stepsTitle: string;
  stepsIntro: string;
  s1t: string;
  s1p: string;
  s2t: string;
  s2p: string;
  s3t: string;
  s3p: string;
  pickupKicker: string;
  pickupTitle: string;
  pickupIntro: string;
  pk1t: string;
  pk1p: string;
  pk2t: string;
  pk2p: string;
  pk3t: string;
  pk3p: string;
  pk4t: string;
  pk4p: string;
  pk5t: string;
  pk5p: string;
  whyKicker: string;
  whyTitle: string;
  whyIntro: string;
  f1t: string;
  f1p: string;
  f2t: string;
  f2p: string;
  f3t: string;
  f3p: string;
  f4t: string;
  f4p: string;
  f5t: string;
  f5p: string;
  vehKicker: string;
  vehTitle: string;
  vehCopy: string;
  vb1: string;
  vb2: string;
  vb3: string;
  revKicker: string;
  revTitle: string;
  revIntro: string;
  revBtn: string;
  faqKicker: string;
  faqTitle: string;
  faqIntro: string;
  faqs: Array<{ q: string; a: string }>;
  ctaTitle: string;
  ctaCopy: string;
  ctaBtn: string;
  footBrand: string;
  footLinks: string;
  footContact: string;
  footSocial: string;
  footAvail: string;
  rights: string;
  footSub: string;
}> = {
  sr: {
    pageTitle: 'Book&Go | Prevoz do/od aerodroma Beograd',
    pageDesc: 'Book&Go — privatni aerodromski transferi putničkim vozilima u Beogradu. Fiksne cene po zonama, od vrata do vrata 0–24 i fleksibilno plaćanje po završetku vožnje.',
    topAvail: 'Vožnje 0–24',
    topCity: 'Beograd, Srbija',
    navBooking: 'Rezervacija',
    navPrices: 'Cenovnik',
    navHow: 'Kako radi',
    navReviews: 'Recenzije',
    navFaq: 'Pitanja',
    navCta: 'Izračunaj cenu',
    eyebrow: 'Beograd · Aerodrom Nikola Tesla · 0–24',
    heroTitleStart: 'Prevoz do/od ',
    heroTitleEm: 'aerodroma Beograd',
    heroCopy: 'Privatni transfer putničkim vozilom do i od Terminala 2 aerodroma Nikola Tesla. Jasne fiksne cene po zonama, bez plaćanja unapred — plaćanje po završetku vožnje gotovinom, karticom, IPS QR kodom ili preko eFakture (SEF).',
    heroBtnBook: 'Izračunaj cenu',
    hp1: 'Fiksne cene po zonama',
    hp2: 'Dostupnost 24/7',
    hp3: 'Gotovina, kartice, IPS QR i SEF',
    calcTitle: 'Rezervacija transfera',
    calcSub: 'Putničko vozilo · do 4 putnika',
    dirToAirport: 'Do aerodroma',
    dirFromAirport: 'Od aerodroma',
    swapTitle: 'Zameni smer',
    lblPickup: 'Polazna adresa',
    lblDropoff: 'Odredišna adresa',
    airportLocked: AIRPORT_NAME_SR,
    phAddress: 'Upišite ulicu i broj (npr. Bulevar Mihajla Pupina 10)',
    lblDate: 'Datum',
    lblTime: 'Vreme',
    lblPassengers: 'Broj putnika (maks. 4)',
    lblBags: 'Komada prtljaga',
    extraToggleOpen: 'Opciono: dodatna adresa (+300 RSD), dečije sedište',
    extraToggleClose: 'Sakrij opcione stavke',
    lblExtraStops: 'Dodatne adrese usput (+300 RSD po adresi)',
    stop0: 'Bez dodatne adrese',
    stop1: '1 dodatna adresa (+300 RSD)',
    stop2: '2 dodatne adrese (+600 RSD)',
    stop3: '3 dodatne adrese (+900 RSD)',
    extraAddressPlaceholder: 'Unesite dodatnu adresu #',
    childSeat: 'Potrebno dečije sedište (besplatno)',
    cashOnlyNote: 'Plaćanje po završetku vožnje: gotovina, kartice, IPS QR ili eFaktura (SEF).',
    calcBtn: 'Izračunaj cenu',
    calculatingBtn: 'Određujem zonu i cenu...',
    errPickAddress: 'Izaberite tačnu adresu iz ponuđene liste ili upišite ulicu i grad.',
    errRouteNotFound: 'Nismo uspeli da pronađemo rutu do Terminala 2 za unetu adresu. Proverite ulicu i broj.',
    errFillStep1: 'Molimo unesite adresu, datum i vreme vožnje.',
    errFillStep2: 'Molimo unesite ime, prezime i broj telefona za potvrdu.',
    resultHeading: 'Fiksna cena za vašu zonu',
    oneWayLabel: 'u jednom smeru · do 4 putnika',
    zoneBadgePrefix: 'Vaša zona:',
    kmLabel: 'Ruta do Terminala 2',
    durationLabel: 'Procenjeno vreme',
    zoneExplainZ1: 'Adresa pripada Zoni 1 (do 25 km, udaljenost {km} km) — važi fiksna cena od 2.500 RSD.',
    zoneExplainZ2: 'Adresa pripada Zoni 2 (preko 25 km do 30 km, udaljenost {km} km) — važi fiksna cena od 2.800 RSD.',
    zoneExplainZ3: 'Adresa pripada Zoni 3 (preko 30 km do 35 km, udaljenost {km} km) — važi fiksna cena od 3.300 RSD.',
    zoneExplainZ4: 'Adresa pripada Zoni 4+ (preko 35 km, udaljenost {km} km): osnovica 3.500 RSD + {extraKm} započetih km × 75 RSD ({extraKmRsd} RSD).',
    extraStopsExplain: 'Uračunato +{count} dodatna adresa/e (+{rsd} RSD).',
    contactStepTitle: 'Unesite podatke i završite rezervaciju',
    lblFirstName: 'Ime',
    phFirstName: 'Vaše ime',
    lblLastName: 'Prezime',
    phLastName: 'Vaše prezime',
    lblPhone: 'Broj telefona',
    phPhone: '+381 6...',
    lblFlight: 'Broj leta (opciono)',
    phFlight: 'Npr. JU 123',
    waPrimaryBtn: 'Zakaži preko WhatsApp-a',
    viberAltHint: 'Nemate WhatsApp? Izaberite Viber potvrdu:',
    viberSecondaryBtn: 'Zakaži preko Vibera',
    disclaimer: 'Cena je fiksna i plaća se po završetku vožnje (gotovina, kartica, IPS QR ili eFaktura / SEF).',
    confirmTitle: 'Zahtev za rezervaciju je uspešno poslat',
    confirmChannelNote: 'Izabrani kanal za potvrdu:',
    confirmNextHeading: 'Šta dalje?',
    next1Title: 'Očekujte potvrdu porukom do sat vremena',
    next1Desc: 'Na vaš {channel} broj ({phone}) stiže poruka sa svim detaljima rezervacije (zona, ruta, fiksna cena i vreme polaska).',
    next2Title: 'Završna potvrda 30 do 45 min pre vožnje',
    next2Desc: 'Javićemo vam se 30 do 45 minuta pre zakazane rezervacije da nam još jednom potvrdite polazak.',
    next3Title: 'Plaćanje po završetku vožnje',
    next3Desc: 'Cena od {price} RSD je fiksna — plaćate gotovinom, karticom, IPS QR kodom ili preko eFakture (SEF), bez plaćanja unapred.',
    confirmSummaryRoute: 'Relacija',
    confirmSummaryDateTime: 'Termin',
    confirmSummaryPrice: 'Fiksna cena',
    openWaAgainBtn: 'Otvori WhatsApp i pošalji poruku',
    openViberAgainBtn: 'Otvori Viber i pošalji poruku',
    viberDesktopHint: 'Tekst rezervacije je automatski kopiran — ako Viber ne popuni poruku sam, samo nalepite (Paste).',
    copyMsgBtn: 'Kopiraj poruku',
    copiedMsgBtn: 'Poruka kopirana ✓',
    toggleMsgPreview: 'Prikaži tekst poruke',
    editDetailsBtn: 'Izmeni podatke',
    newBookingBtn: 'Nova rezervacija',
    submittingBtn: 'Šaljem rezervaciju...',
    errSubmitFailed: 'Slanje rezervacije nije uspelo. Pokušajte ponovo za trenutak.',
    bookingRefLabel: 'Broj zahteva',
    quickWaMsg: 'Pozdrav Book&Go, zanima me aerodromski transfer u Beogradu.',
    msgHeader: 'BOOK&GO — REZERVACIJA TRANSFERA',
    msgDirTo: 'Do aerodroma Nikola Tesla (Terminal 2 - Odlasci)',
    msgDirFrom: 'Od aerodroma Nikola Tesla (Terminal 2)',
    msgCashOnly: 'Po završetku vožnje (gotovina / kartica / IPS QR / SEF)',
    msgChildSeatYes: 'Da (besplatno)',
    msgChildSeatNo: 'Ne',
    msgNotProvided: 'Nije naveden',
    msgFooterAsk: 'Molim vas za potvrdu rezervacije.',
    trustRating: '5,0',
    trustReviewsLabel: 'Google recenzije',
    trustNoPay: 'Fiksne cene po zonama · Gotovina, kartice, IPS QR i eFaktura (SEF)',
    priceKicker: 'Bez skrivenih troškova',
    priceTitle: 'Fiksne cene prevoza po zonama, poznate unapred',
    priceIntro: 'Cena zavisi isključivo od zone u kojoj se vaša adresa nalazi — u jednom smeru, bez taksimetra i bez doplate za prtljag.',
    badgePop: 'Najčešće',
    z1Label: 'Zona 1',
    z1Title: 'Beograd do 25 km od aerodroma',
    z2Label: 'Zona 2',
    z2Title: 'Preko 25 km do 30 km',
    z3Label: 'Zona 3',
    z3Title: 'Preko 30 km do 35 km',
    z4Label: 'Zona 4+',
    z4Title: 'Preko 35 km od aerodroma',
    pOneWay: 'u jednom smeru · do 4 putnika',
    pExtraKm: '+ 75 RSD po započetom km',
    clickZoneHint: 'Proveri zonu za adresu',
    inc1: 'Standardni prtljag besplatno',
    inc2: 'Dečije sedište bez doplate',
    inc3: 'Dodatna adresa usput: +300 RSD',
    inc4: 'Plaćanje na kraju vožnje: gotovina, kartice, IPS QR, SEF',
    stepsKicker: 'Tri jednostavna koraka',
    stepsTitle: 'Kako izgleda rezervacija transfera?',
    stepsIntro: 'Od unosa adrese do potvrđene vožnje u tri jasna koraka — bez registracije i bez plaćanja unapred.',
    s1t: 'Unesite adresu i izračunajte fiksnu zonu',
    s1p: 'Izaberite smer do ili od Terminala 2, upišite adresu, datum, vreme, putnike i prtljag (uz opcione dodatne adrese ili dečije sedište) i kliknite „Izračunaj cenu“ da odmah vidite zonu i fiksnu cenu.',
    s2t: 'Popunite kontakt i izaberite kanal potvrde',
    s2p: 'Upišite ime, prezime, broj telefona i broj leta, pa kliknite da li želite potvrdu preko WhatsApp-a ili Vibera — bez napuštanja sajta.',
    s3t: 'Potvrda stiže na WhatsApp ili Viber sa detaljima',
    s3p: 'Na izabrani kanal (WhatsApp ili Viber) u roku od sat vremena stiže vam poruka sa potvrdom i svim informacijama vezanim za transfer.',
    pickupKicker: 'Na aerodromu Nikola Tesla',
    pickupTitle: 'Kako izgleda doček po sletanju?',
    pickupIntro: 'Bez žurbe i lutanja po parkingu. Pratimo vaš broj leta i usklađujemo dolazak vozača sa stvarnim vremenom sletanja na Terminal 2.',
    pk1t: 'Avion sleće',
    pk1p: 'Pratimo vaš let uživo i u skladu sa stvarnim vremenom sletanja organizujemo dolazak vozila.',
    pk2t: 'Uključujete telefon',
    pk2p: 'Po sletanju dobijate poruku sa podacima o vozilu i uputstvom za susret.',
    pk3t: 'Prtljag i pasoška kontrola',
    pk3p: 'Bez stresa i žurbe — razumno vreme za preuzimanje prtljaga uračunato je u dogovor.',
    pk4t: 'Susret na Terminalu 2',
    pk4p: 'Nalazimo se na gornjem, odlaznom Terminalu 2 (ulazi 2, 3, 4 i 5).',
    pk5t: 'Direktna vožnja do adrese',
    pk5p: 'Pomoć oko kofera i direktna privatna vožnja od vrata do vrata putničkim vozilom.',
    whyKicker: 'Vaše vreme je važno',
    whyTitle: 'Transfer osmišljen oko putnika',
    whyIntro: 'Od prvog dogovora do dolaska na željenu adresu, organizacija prevoza je jasna, tačna i bez komplikacija.',
    f1t: 'Od vrata do vrata',
    f1p: 'Preuzimanje tačno na vašoj adresi i direktna vožnja do Terminala 2 (Odlasci) ili kućnog praga, bez presedanja.',
    f2t: 'Dostupnost 0–24',
    f2p: 'Rani jutarnji letovi u 4 ujutru ili kasna sletanja posle ponoći — vozimo non-stop uz prethodnu potvrdu termina.',
    f3t: 'Fiksne zone unapred',
    f3p: 'Zona i fiksna cena se znaju pre polaska. Nema taksimetra i nema doplata zbog gradske gužve.',
    f4t: 'Besplatno dečije sedište',
    f4p: 'Porodična putovanja bez brige — označite sedište za dete u opcionim stavkama bez dodatne naplate.',
    f5t: 'Fleksibilno plaćanje',
    f5p: 'Plaćanje je moguće gotovinom, platnim karticama, IPS QR kodom, kao i preko računa (eFaktura / SEF) za pravna lica — po završetku vožnje.',
    vehKicker: 'Putnička vozila',
    vehTitle: 'Udobno putovanje putničkim vozilom',
    vehCopy: 'Book&Go organizuje privatni transfer isključivo urednim, klimatizovanim putničkim vozilima za najviše četiri putnika. Ukoliko nosite više ili kabast prtljag, navedite tačan broj komada prtljaga.',
    vb1: 'Putnička vozila (do 4 putnika)',
    vb2: 'Klima uređaj',
    vb3: 'Dečije sedište na zahtev',
    revKicker: 'Google recenzije',
    revTitle: 'Šta kažu naši putnici',
    revIntro: 'Iskustva putnika koji su koristili Book&Go aerodromski transfer u Beogradu.',
    revBtn: 'Pogledaj sve Google recenzije',
    faqKicker: 'Korisne informacije',
    faqTitle: 'Česta pitanja',
    faqIntro: 'Odgovori na najvažnije nedoumice pre rezervacije.',
    faqs: [
      {
        q: 'Kako funkcionišu zone i fiksne cene?',
        a: 'Na osnovu vaše adrese određujemo kojoj zoni pripada do Terminala 2 aerodroma Nikola Tesla: Zona 1 (do 25 km) je 2.500 RSD, Zona 2 (25–30 km) 2.800 RSD, Zona 3 (30–35 km) 3.300 RSD, a Zona 4+ (preko 35 km) ima osnovicu 3.500 RSD + 75 RSD po započetom km.',
      },
      {
        q: 'Šta se dešava nakon što kliknem na WhatsApp ili Viber zakazivanje?',
        a: 'Vaša prijava je završena odmah na sajtu. Potvrdu sa svim detaljima rezervacije šaljemo vam na izabranu aplikaciju (WhatsApp ili Viber) do sat vremena, a 30–45 min pre polaska javljamo se za završnu potvrdu.',
      },
      {
        q: 'Kako se plaća transfer?',
        a: 'Plaćanje se vrši po završetku vožnje — gotovinom, platnim karticama, IPS QR kodom, kao i preko računa (eFaktura / SEF) za pravna lica. Cena je fiksna i nema plaćanja unapred.',
      },
      {
        q: 'Koliko košta dodatna adresa usput?',
        a: 'Svaka dodatna adresa (stajanje) na ruti doplaćuje se po 300 RSD. Tu opciju možete uključiti pre računanja cene.',
      },
      {
        q: 'Da li raspolažete kombi vozilima za veće grupe?',
        a: 'Ne, raspolažemo isključivo putničkim vozilima kapaciteta do 4 putnika.',
      },
      {
        q: 'Da li se prtljag ili dečije sedište doplaćuju?',
        a: 'Standardni prtljag i dečije sedište su potpuno besplatni.',
      },
    ],
    ctaTitle: 'Spremni za polazak? Proverite svoju zonu i fiksnu cenu.',
    ctaCopy: 'Unesite adresu, izaberite WhatsApp ili Viber potvrdu i platite po završetku vožnje — gotovinom, karticom, IPS QR kodom ili preko eFakture (SEF).',
    ctaBtn: 'Izračunaj cenu',
    footBrand: 'Privatni aerodromski transferi putničkim vozilima u Beogradu. Fiksne cene po zonama, od vrata do vrata.',
    footLinks: 'Brzi linkovi',
    footContact: 'Kontakt i rezervacije',
    footSocial: 'Pratite nas i recenzije',
    footAvail: 'Dostupnost 0–24 uz prethodni dogovor',
    rights: 'Sva prava zadržana.',
    footSub: 'Aerodromski transferi Beograd',
  },
  en: {
    pageTitle: 'Book&Go | Belgrade Airport Transfers',
    pageDesc: 'Book&Go — private passenger-car airport transfers in Belgrade. Fixed zone pricing, door-to-door 24/7, and flexible payment upon arrival.',
    topAvail: 'Rides 24/7',
    topCity: 'Belgrade, Serbia',
    navBooking: 'Booking',
    navPrices: 'Pricing',
    navHow: 'How it works',
    navReviews: 'Reviews',
    navFaq: 'FAQ',
    navCta: 'Calculate fare',
    eyebrow: 'Belgrade · Nikola Tesla Airport · 24/7',
    heroTitleStart: 'Belgrade ',
    heroTitleEm: 'Airport Transfers',
    heroCopy: 'Private passenger-car transfer to and from Nikola Tesla Airport Terminal 2. Fixed zone pricing with no prepayment — pay at the end of the ride by cash, card, IPS QR code, or corporate e-invoice (SEF).',
    heroBtnBook: 'Calculate fare',
    hp1: 'Fixed zone pricing',
    hp2: '24/7 availability',
    hp3: 'Cash, card, IPS QR & SEF',
    calcTitle: 'Book your transfer',
    calcSub: 'Passenger car · up to 4 guests',
    dirToAirport: 'To the airport',
    dirFromAirport: 'From the airport',
    swapTitle: 'Swap direction',
    lblPickup: 'Pickup address',
    lblDropoff: 'Drop-off address',
    airportLocked: AIRPORT_NAME_EN,
    phAddress: 'Enter street and number (e.g. Kneza Miloša 10, Belgrade)',
    lblDate: 'Date',
    lblTime: 'Time',
    lblPassengers: 'Passengers (max 4)',
    lblBags: 'Luggage pieces',
    extraToggleOpen: 'Optional: extra address (+300 RSD), child seat',
    extraToggleClose: 'Hide optional extras',
    lblExtraStops: 'Extra addresses along the way (+300 RSD each)',
    stop0: 'No extra address',
    stop1: '1 extra address (+300 RSD)',
    stop2: '2 extra addresses (+600 RSD)',
    stop3: '3 extra addresses (+900 RSD)',
    extraAddressPlaceholder: 'Enter extra address #',
    childSeat: 'Child seat required (free)',
    cashOnlyNote: 'Pay at the end of the ride: cash, card, IPS QR code, or corporate e-invoice (SEF).',
    calcBtn: 'Calculate fare',
    calculatingBtn: 'Checking zone and fare...',
    errPickAddress: 'Please pick a valid address from suggestions or enter street & city.',
    errRouteNotFound: 'Could not calculate route to Terminal 2 for this address. Please check the street name.',
    errFillStep1: 'Please enter your address, date, and time.',
    errFillStep2: 'Please enter your first name, last name, and phone number.',
    resultHeading: 'Fixed fare for your zone',
    oneWayLabel: 'one way · up to 4 guests',
    zoneBadgePrefix: 'Your zone:',
    kmLabel: 'Route to Terminal 2',
    durationLabel: 'Estimated time',
    zoneExplainZ1: 'Address belongs to Zone 1 (up to 25 km, distance {km} km) — fixed fare 2,500 RSD.',
    zoneExplainZ2: 'Address belongs to Zone 2 (25 to 30 km, distance {km} km) — fixed fare 2,800 RSD.',
    zoneExplainZ3: 'Address belongs to Zone 3 (30 to 35 km, distance {km} km) — fixed fare 3,300 RSD.',
    zoneExplainZ4: 'Address belongs to Zone 4+ (over 35 km, distance {km} km): base 3,500 RSD + {extraKm} started km × 75 RSD ({extraKmRsd} RSD).',
    extraStopsExplain: 'Includes +{count} extra address(es) (+{rsd} RSD).',
    contactStepTitle: 'Enter your details and finish booking',
    lblFirstName: 'First name',
    phFirstName: 'First name',
    lblLastName: 'Last name',
    phLastName: 'Last name',
    lblPhone: 'Phone number',
    phPhone: '+381 6...',
    lblFlight: 'Flight number (optional)',
    phFlight: 'E.g. JU 123',
    waPrimaryBtn: 'Book via WhatsApp',
    viberAltHint: 'No WhatsApp? Choose Viber confirmation:',
    viberSecondaryBtn: 'Book via Viber',
    disclaimer: 'Price is fixed and paid at the end of the ride (cash, card, IPS QR, or SEF e-invoice).',
    confirmTitle: 'Booking request received',
    confirmChannelNote: 'Selected confirmation channel:',
    confirmNextHeading: 'What happens next?',
    next1Title: 'Expect confirmation within 1 hour',
    next1Desc: 'We will send a {channel} message to {phone} with your full reservation details (zone, route, fixed fare, and pickup time).',
    next2Title: 'Final check-in 30 to 45 min before pickup',
    next2Desc: 'We will contact you 30 to 45 minutes before the scheduled pickup to reconfirm your departure.',
    next3Title: 'Payment after the ride',
    next3Desc: 'Your fare of {price} RSD is fixed — pay by cash, card, IPS QR code, or corporate e-invoice (SEF) with no advance prepayment.',
    confirmSummaryRoute: 'Route',
    confirmSummaryDateTime: 'Schedule',
    confirmSummaryPrice: 'Fixed fare',
    openWaAgainBtn: 'Open WhatsApp & send message',
    openViberAgainBtn: 'Open Viber & send message',
    viberDesktopHint: 'Your booking text was copied automatically — if Viber does not pre-fill it, just paste.',
    copyMsgBtn: 'Copy message',
    copiedMsgBtn: 'Message copied ✓',
    toggleMsgPreview: 'Show message text',
    editDetailsBtn: 'Edit details',
    newBookingBtn: 'New booking',
    submittingBtn: 'Sending booking...',
    errSubmitFailed: 'Could not send booking request. Please try again shortly.',
    bookingRefLabel: 'Reference',
    quickWaMsg: 'Hello Book&Go, I would like to inquire about a Belgrade airport transfer.',
    msgHeader: 'BOOK&GO — TRANSFER BOOKING',
    msgDirTo: 'To Nikola Tesla Airport (Terminal 2 - Departures)',
    msgDirFrom: 'From Nikola Tesla Airport (Terminal 2)',
    msgCashOnly: 'At the end of the ride (cash / card / IPS QR / SEF)',
    msgChildSeatYes: 'Yes (free)',
    msgChildSeatNo: 'No',
    msgNotProvided: 'Not provided',
    msgFooterAsk: 'Please confirm my booking.',
    trustRating: '5.0',
    trustReviewsLabel: 'Google Reviews',
    trustNoPay: 'Fixed zone pricing · Cash, card, IPS QR & e-invoice (SEF)',
    priceKicker: 'No hidden fees',
    priceTitle: 'Fixed airport transfer fares by zone, known upfront',
    priceIntro: 'The fare depends solely on the zone your address belongs to — one way, no taximeter, and free standard luggage.',
    badgePop: 'Popular',
    z1Label: 'Zone 1',
    z1Title: 'Up to 25 km from airport',
    z2Label: 'Zone 2',
    z2Title: 'Over 25 km to 30 km',
    z3Label: 'Zone 3',
    z3Title: 'Over 30 km to 35 km',
    z4Label: 'Zone 4+',
    z4Title: 'Over 35 km from airport',
    pOneWay: 'one way · up to 4 guests',
    pExtraKm: '+ 75 RSD per started km',
    clickZoneHint: 'Check zone for your address',
    inc1: 'Standard luggage free',
    inc2: 'Free child seat',
    inc3: 'Extra address stop: +300 RSD',
    inc4: 'Pay after ride: cash, card, IPS QR, SEF e-invoice',
    stepsKicker: 'Three simple steps',
    stepsTitle: 'How does booking a transfer work?',
    stepsIntro: 'From entering your address to confirmed pickup in three clear steps — no account and no prepayment.',
    s1t: 'Enter address and check your fixed zone',
    s1p: 'Choose direction to or from Terminal 2, enter your address, date, time, passengers, and bags (plus optional extra stops or child seat), and click Calculate fare to see your zone and fixed price.',
    s2t: 'Add contact details & pick confirmation app',
    s2p: 'Enter your name, phone number, and flight number, then choose whether you prefer WhatsApp or Viber confirmation right on the page.',
    s3t: 'Confirmation arrives on WhatsApp or Viber with details',
    s3p: 'Within 1 hour, you will receive a confirmation message on your chosen app (WhatsApp or Viber) with all information related to your transfer.',
    pickupKicker: 'At Nikola Tesla Airport',
    pickupTitle: 'What does airport pickup look like?',
    pickupIntro: 'No rushing or searching through parking lots. We track your flight live and align vehicle arrival with your actual Terminal 2 landing time.',
    pk1t: 'The plane lands',
    pk1p: 'We track your flight live and schedule the vehicle arrival according to the actual landing time.',
    pk2t: 'Switch on your phone',
    pk2p: 'Upon landing, you receive a message with the vehicle details and meeting instructions.',
    pk3t: 'Baggage & passport control',
    pk3p: 'No rush — reasonable time for luggage collection is included.',
    pk4t: 'Meet at Terminal 2',
    pk4p: 'We meet at the upper Departures level of Terminal 2 (entrances 2, 3, 4, and 5).',
    pk5t: 'Direct door-to-door ride',
    pk5p: 'Help with bags and a private non-stop ride straight to your address.',
    whyKicker: 'Your time matters',
    whyTitle: 'Transfers built around passengers',
    whyIntro: 'Fixed zone pricing, punctual pickups, and direct confirmation.',
    f1t: 'Door-to-door service',
    f1p: 'Pickup at your address and direct ride to Terminal 2 (Departures) or your door, never shared.',
    f2t: '24/7 availability',
    f2p: 'Early 4 AM departures or midnight arrivals — available round the clock.',
    f3t: 'Fixed zones upfront',
    f3p: 'Your zone and fixed fare are known before departure, unaffected by traffic.',
    f4t: 'Free child seat',
    f4p: 'Add a child seat under optional extras at zero extra cost.',
    f5t: 'Flexible payment options',
    f5p: 'Pay by cash, debit/credit card, IPS QR code, or corporate e-invoice (SEF) for companies — conveniently at the end of the ride.',
    vehKicker: 'Passenger cars',
    vehTitle: 'Comfortable travel by passenger car',
    vehCopy: 'Book&Go operates private transfers exclusively with clean, air-conditioned passenger cars for up to 4 guests.',
    vb1: 'Passenger cars (up to 4 guests)',
    vb2: 'Air conditioning',
    vb3: 'Child seat on request',
    revKicker: 'Google Reviews',
    revTitle: 'What our passengers say',
    revIntro: 'Feedback from travelers who rode with Book&Go in Belgrade.',
    revBtn: 'View all Google reviews',
    faqKicker: 'Helpful info',
    faqTitle: 'Frequently asked questions',
    faqIntro: 'Answers to common questions before booking.',
    faqs: [
      {
        q: 'How do zones and fixed fares work?',
        a: 'Based on your address distance to Nikola Tesla Airport Terminal 2: Zone 1 (up to 25 km) is 2,500 RSD, Zone 2 (25–30 km) is 2,800 RSD, Zone 3 (30–35 km) is 3,300 RSD, and Zone 4+ (over 35 km) starts at 3,500 RSD + 75 RSD per started km.',
      },
      {
        q: 'What happens after I click WhatsApp or Viber booking?',
        a: 'Your booking request is completed right on the website. We send full confirmation details to your chosen app (WhatsApp or Viber) within 1 hour, and contact you 30–45 minutes before pickup to reconfirm.',
      },
      {
        q: 'How do I pay for the ride?',
        a: 'You pay at the end of the ride — by cash, debit/credit card, IPS QR code, or corporate e-invoice (SEF) for companies. The fare is fixed with no advance prepayment.',
      },
      {
        q: 'How much does an extra address cost?',
        a: 'Each additional stop along the way adds 300 RSD.',
      },
      {
        q: 'Do you have vans for larger groups?',
        a: 'No, we operate strictly with passenger cars for up to 4 passengers.',
      },
      {
        q: 'Is luggage or a child seat charged extra?',
        a: 'Standard luggage and a child seat are both completely free.',
      },
    ],
    ctaTitle: 'Ready to go? Check your zone and fixed fare.',
    ctaCopy: 'Enter your address, choose WhatsApp or Viber confirmation, and pay after the ride by cash, card, IPS QR, or SEF e-invoice.',
    ctaBtn: 'Calculate fare',
    footBrand: 'Private passenger-car airport transfers in Belgrade. Fixed zone pricing, door-to-door.',
    footLinks: 'Quick links',
    footContact: 'Contact & booking',
    footSocial: 'Social & reviews',
    footAvail: '24/7 by prior arrangement',
    rights: 'All rights reserved.',
    footSub: 'Belgrade Airport Transfers',
  },
  ru: {
    pageTitle: 'Book&Go | Трансфер в/из аэропорта Белграда',
    pageDesc: 'Book&Go — частные трансферы на легковых авто в Белграде. Фиксированные цены по зонам, от двери до двери 0–24, удобная оплата после поездки.',
    topAvail: 'Поездки 0–24',
    topCity: 'Белград, Сербия',
    navBooking: 'Бронирование',
    navPrices: 'Цены',
    navHow: 'Как это работает',
    navReviews: 'Отзывы',
    navFaq: 'Вопросы',
    navCta: 'Рассчитать цену',
    eyebrow: 'Белград · Аэропорт Никола Тесла · 0–24',
    heroTitleStart: 'Трансфер в/из ',
    heroTitleEm: 'аэропорта Белграда',
    heroCopy: 'Индивидуальный трансфер на легковом автомобиле в Терминал 2 аэропорта Никола Тесла и обратно. Фиксированные цены по зонам, без предоплаты — оплата после поездки наличными, картой, IPS QR-кодом или по eFaktura (SEF).',
    heroBtnBook: 'Рассчитать цену',
    hp1: 'Фиксированные цены по зонам',
    hp2: 'Доступно 24/7',
    hp3: 'Наличные, карта, IPS QR и SEF',
    calcTitle: 'Заказ трансфера',
    calcSub: 'Легковое авто · до 4 чел.',
    dirToAirport: 'В аэропорт',
    dirFromAirport: 'Из аэропорта',
    swapTitle: 'Поменять направление',
    lblPickup: 'Адрес подачи',
    lblDropoff: 'Адрес назначения',
    airportLocked: AIRPORT_NAME_RU,
    phAddress: 'Введите улицу и дом (напр. Kneza Miloša 10, Beograd)',
    lblDate: 'Дата',
    lblTime: 'Время',
    lblPassengers: 'Пассажиры (макс. 4)',
    lblBags: 'Места багажа',
    extraToggleOpen: 'Дополнительно: доп. адрес (+300 RSD), детское кресло',
    extraToggleClose: 'Скрыть доп. опции',
    lblExtraStops: 'Дополнительные адреса по пути (+300 RSD каждый)',
    stop0: 'Без доп. адреса',
    stop1: '1 доп. адрес (+300 RSD)',
    stop2: '2 доп. адреса (+600 RSD)',
    stop3: '3 доп. адреса (+900 RSD)',
    extraAddressPlaceholder: 'Дополнительный адрес #',
    childSeat: 'Нужно детское кресло (бесплатно)',
    cashOnlyNote: 'Оплата после поездки: наличные, карта, IPS QR-код или eFaktura (SEF).',
    calcBtn: 'Рассчитать цену',
    calculatingBtn: 'Определяем зону и цену...',
    errPickAddress: 'Выберите точный адрес из списка подсказок или уточните улицу и город.',
    errRouteNotFound: 'Не удалось построить маршрут до Терминала 2. Проверьте адрес.',
    errFillStep1: 'Пожалуйста, укажите адрес, дату и время поездки.',
    errFillStep2: 'Пожалуйста, укажите имя, фамилию и номер телефона.',
    resultHeading: 'Фиксированная цена для вашей зоны',
    oneWayLabel: 'в одну сторону · до 4 чел.',
    zoneBadgePrefix: 'Ваша зона:',
    kmLabel: 'Маршрут до Терминала 2',
    durationLabel: 'Время в пути',
    zoneExplainZ1: 'Адрес относится к Зоне 1 (до 25 км, расстояние {km} км) — фиксированная цена 2.500 RSD.',
    zoneExplainZ2: 'Адрес относится к Зоне 2 (от 25 до 30 км, расстояние {km} км) — фиксированная цена 2.800 RSD.',
    zoneExplainZ3: 'Адрес относится к Зоне 3 (от 30 до 35 км, расстояние {km} км) — фиксированная цена 3.300 RSD.',
    zoneExplainZ4: 'Адрес относится к Зоне 4+ (свыше 35 км, расстояние {km} км): база 3.500 RSD + {extraKm} нач. км × 75 RSD ({extraKmRsd} RSD).',
    extraStopsExplain: 'Включено +{count} доп. адрес(а) (+{rsd} RSD).',
    contactStepTitle: 'Введите данные и завершите заказ',
    lblFirstName: 'Имя',
    phFirstName: 'Ваше имя',
    lblLastName: 'Фамилия',
    phLastName: 'Ваша фамилия',
    lblPhone: 'Номер телефона',
    phPhone: '+381 6...',
    lblFlight: 'Номер рейса (необязательно)',
    phFlight: 'Напр. JU 123',
    waPrimaryBtn: 'Заказать через WhatsApp',
    viberAltHint: 'Нет WhatsApp? Выберите подтверждение в Viber:',
    viberSecondaryBtn: 'Заказать через Viber',
    disclaimer: 'Цена фиксирована и оплачивается по завершении поездки (наличные, карта, IPS QR или eFaktura / SEF).',
    confirmTitle: 'Заявка на трансфер успешно принята',
    confirmChannelNote: 'Выбранный канал подтверждения:',
    confirmNextHeading: 'Что дальше?',
    next1Title: 'Ожидайте подтверждение в течение 1 часа',
    next1Desc: 'На ваш {channel} ({phone}) придёт сообщение со всеми деталями бронирования (зона, маршрут, фиксированная цена и время подачи).',
    next2Title: 'Повторное подтверждение за 30–45 мин до выезда',
    next2Desc: 'Мы свяжемся с вами за 30–45 минут до назначенного времени, чтобы ещё раз подтвердить поездку.',
    next3Title: 'Оплата по завершении поездки',
    next3Desc: 'Цена {price} RSD фиксирована — оплата наличными, картой, IPS QR-кодом или по eFaktura (SEF), без предоплаты.',
    confirmSummaryRoute: 'Маршрут',
    confirmSummaryDateTime: 'Время',
    confirmSummaryPrice: 'Фиксированная цена',
    openWaAgainBtn: 'Открыть WhatsApp и отправить',
    openViberAgainBtn: 'Открыть Viber и отправить',
    viberDesktopHint: 'Текст заявки скопирован — если Viber не подставит его автоматически, просто вставьте (Paste).',
    copyMsgBtn: 'Скопировать текст',
    copiedMsgBtn: 'Скопировано ✓',
    toggleMsgPreview: 'Показать текст сообщения',
    editDetailsBtn: 'Изменить данные',
    newBookingBtn: 'Новый заказ',
    submittingBtn: 'Отправляем заявку...',
    errSubmitFailed: 'Не удалось отправить заявку. Попробуйте снова через минуту.',
    bookingRefLabel: 'Номер заявки',
    quickWaMsg: 'Здравствуйте, Book&Go! Интересует трансфер в/из аэропорта Белграда.',
    msgHeader: 'BOOK&GO — ЗАЯВКА НА ТРАНСФЕР',
    msgDirTo: 'В аэропорт Никола Тесла (Терминал 2 - Вылет)',
    msgDirFrom: 'Из аэропорта Никола Тесла (Терминал 2)',
    msgCashOnly: 'После поездки (наличные / карта / IPS QR / SEF)',
    msgChildSeatYes: 'Да (бесплатно)',
    msgChildSeatNo: 'Нет',
    msgNotProvided: 'Не указан',
    msgFooterAsk: 'Пожалуйста, подтвердите бронирование.',
    trustRating: '5,0',
    trustReviewsLabel: 'Отзывы Google',
    trustNoPay: 'Фиксированные цены по зонам · Наличные, карта, IPS QR и eFaktura (SEF)',
    priceKicker: 'Без скрытых доплат',
    priceTitle: 'Фиксированные цены по зонам, известные заранее',
    priceIntro: 'Стоимость зависит только от зоны, в которой находится ваш адрес — в одну сторону, без счётчика и доплаты за багаж.',
    badgePop: 'Популярно',
    z1Label: 'Зона 1',
    z1Title: 'До 25 км от аэропорта',
    z2Label: 'Зона 2',
    z2Title: 'От 25 км до 30 км',
    z3Label: 'Зона 3',
    z3Title: 'От 30 км до 35 км',
    z4Label: 'Зона 4+',
    z4Title: 'Свыше 35 км от аэропорта',
    pOneWay: 'в одну сторону · до 4 чел.',
    pExtraKm: '+ 75 RSD за начатый км',
    clickZoneHint: 'Проверить зону для адреса',
    inc1: 'Стандартный багаж бесплатно',
    inc2: 'Детское кресло бесплатно',
    inc3: 'Доп. адрес по пути: +300 RSD',
    inc4: 'Оплата после поездки: наличные, карта, IPS QR, SEF',
    stepsKicker: 'Три простых шага',
    stepsTitle: 'Как проходит бронирование трансфера?',
    stepsIntro: 'От ввода адреса до подтверждённой поездки в три понятных шага — без регистрации и предоплаты.',
    s1t: 'Укажите адрес и узнайте фиксированную зону',
    s1p: 'Выберите направление в/из Терминала 2, введите адрес, дату, время, пассажиров и багаж и нажмите «Рассчитать цену», чтобы увидеть зону и фиксированную стоимость.',
    s2t: 'Укажите контакты и выберите мессенджер',
    s2p: 'Введите имя, фамилию, телефон и номер рейса и нажмите WhatsApp или Viber — прямо на сайте, без перехода в другие окна.',
    s3t: 'Подтверждение придёт в WhatsApp или Viber с деталями',
    s3p: 'В течение часа в выбранный мессенджер (WhatsApp или Viber) придёт подтверждение со всей информацией по трансферу.',
    pickupKicker: 'В аэропорту Никола Тесла',
    pickupTitle: 'Как проходит встреча после прилёта?',
    pickupIntro: 'Без спешки и поиска машины. Мы отслеживаем ваш рейс в реальном времени и подстраиваем подачу автомобиля к Терминалу 2 под фактическое время посадки.',
    pk1t: 'Самолёт приземляется',
    pk1p: 'Мы отслеживаем ваш рейс в реальном времени и организуем подачу автомобиля по фактическому времени посадки.',
    pk2t: 'Включаете телефон',
    pk2p: 'После прилёта вы получаете сообщение с данными автомобиля и инструкцией по встрече.',
    pk3t: 'Багаж и паспортный контроль',
    pk3p: 'Без спешки — время на получение багажа учтено.',
    pk4t: 'Встреча у Терминала 2',
    pk4p: 'Встречаемся на верхнем уровне вылета Терминала 2 (входы 2, 3, 4 и 5).',
    pk5t: 'Прямая поездка до адреса',
    pk5p: 'Помощь с чемоданами и индивидуальная поездка от двери до двери.',
    whyKicker: 'Ваше время важно',
    whyTitle: 'Трансфер с заботой о пассажирах',
    whyIntro: 'Фиксированные зоны, пунктуальность и простое подтверждение.',
    f1t: 'От двери до двери',
    f1p: 'Подача точно по адресу и прямая поездка до Терминала 2 (Вылет) без пересадок.',
    f2t: 'Круглосуточно 0–24',
    f2p: 'Ранние вылеты и ночные прилёты — работаем без выходных.',
    f3t: 'Фиксированные зоны заранее',
    f3p: 'Зона и цена известны до выезда и не зависят от пробок.',
    f4t: 'Бесплатное детское кресло',
    f4p: 'Отметьте детское кресло в дополнительных опциях без доплат.',
    f5t: 'Удобные способы оплаты',
    f5p: 'Оплата возможна наличными, банковской картой, через IPS QR-код, а также по безналичному расчёту (eFaktura / SEF) для компаний — по завершении поездки.',
    vehKicker: 'Легковые автомобили',
    vehTitle: 'Комфортная поездка на легковом авто',
    vehCopy: 'Book&Go выполняет индивидуальные трансферы на ухоженных легковых автомобилях с кондиционером до 4 пассажиров.',
    vb1: 'Легковые авто (до 4 чел.)',
    vb2: 'Кондиционер',
    vb3: 'Детское кресло по запросу',
    revKicker: 'Отзывы Google',
    revTitle: 'Что говорят наши пассажиры',
    revIntro: 'Отзывы пассажиров о поездках с Book&Go в Белграде.',
    revBtn: 'Смотреть все отзывы Google',
    faqKicker: 'Полезная информация',
    faqTitle: 'Частые вопросы',
    faqIntro: 'Ответы на частые вопросы перед заказом.',
    faqs: [
      {
        q: 'Как работают зоны и фиксированные цены?',
        a: 'По расстоянию от вашего адреса до Терминала 2 аэропорта Никола Тесла: Зона 1 (до 25 км) — 2.500 RSD, Зона 2 (25–30 км) — 2.800 RSD, Зона 3 (30–35 км) — 3.300 RSD, Зона 4+ (свыше 35 км) — 3.500 RSD + 75 RSD за каждый начатый км.',
      },
      {
        q: 'Что происходит после нажатия кнопки WhatsApp или Viber?',
        a: 'Заявка сразу оформляется на сайте. В течение часа вы получите подтверждение со всеми деталями на выбранный мессенджер (WhatsApp или Viber), а за 30–45 минут до выезда мы свяжемся для финального подтверждения.',
      },
      {
        q: 'Как оплачивается поездка?',
        a: 'Оплата производится по завершении поездки — наличными, банковской картой, через IPS QR-код или по безналичному расчёту (eFaktura / SEF) для компаний. Цена фиксирована, предоплата не требуется.',
      },
      {
        q: 'Сколько стоит дополнительный адрес по пути?',
        a: 'Каждый дополнительный адрес (остановка) добавляет 300 RSD.',
      },
      {
        q: 'Есть ли микроавтобусы?',
        a: 'Нет, мы работаем только на легковых автомобилях до 4 пассажиров.',
      },
      {
        q: 'Есть ли доплата за багаж или детское кресло?',
        a: 'Стандартный багаж и детское кресло полностью бесплатны.',
      },
    ],
    ctaTitle: 'Готовы к поездке? Проверьте свою зону и цену.',
    ctaCopy: 'Введите адрес, выберите подтверждение в WhatsApp или Viber и оплатите после поездки — наличными, картой, IPS QR или по eFaktura (SEF).',
    ctaBtn: 'Рассчитать цену',
    footBrand: 'Частные трансферы в аэропорт Белграда на легковых авто. Фиксированные цены по зонам, от двери до двери.',
    footLinks: 'Быстрые ссылки',
    footContact: 'Контакты и бронь',
    footSocial: 'Соцсети и отзывы',
    footAvail: '0–24 по договорённости',
    rights: 'Все права защищены.',
    footSub: 'Трансферы в аэропорт Белграда',
  },
};
