# FORMA — Ghidul cumpărăturilor și al informațiilor pentru lansare

Ce trebuie să cumperi, cât costă, cum se face pas cu pas — și ce ne trebuie de la tine ca site-ul să poată fi publicat.

**Versiunea 1.0 · 5 decembrie 2026 · document pentru atelier**

Acest document are două părți care se citesc împreună. Prima spune **ce cumperi tu** (conturi, domeniu, servere) și cât costă. A doua spune **ce ne trimiți nouă** (date, prețuri, texte, fotografii) ca site-ul să treacă din stadiul de test în magazinul real, cu bani reali.

Nu trebuie să înțelegi termenii tehnici. Fiecare lucru are o explicație scurtă, iar la finalul documentului găsești un glosar.

[[PAGE]]

## Cuprins

1. Pe scurt: cât plătești, pentru ce și cât durează
2. Cine face ce
3. Ce cumperi, pas cu pas
4. Cât costă, în total
5. Ce **nu** trebuie să cumperi
6. Tutorial: cum deschizi fiecare cont
7. Ce ne trebuie de la tine pentru forma finală
8. Anexă: checklist de returnat
9. Anexă: glosar
10. Întrebări frecvente

## 1. Pe scurt: cât plătești, pentru ce și cât durează

Site-ul este construit și funcționează pe un mediu de test: catalogul, coșul, comanda, plata cu cardul (în modul de test), contul de client, cererea de ofertă pentru imprimare la cerere, fluxul de portret, panoul de administrare și emailurile către client. Ca să devină magazinul real, mai lipsesc lucruri pe care **numai firma ta le poate deține**: domeniul, serverele, contul de încasări și datele firmei.

**Ce cumperi tu, în total: cinci conturi, un domeniu și două servere mici.**

| Ce | Pentru ce | Cost |
| --- | --- | --- |
| Domeniul (ex. `forma.ro`) | Adresa site-ului și a emailului | ~45–80 lei pe an |
| Două servere mici (PidginHost) | Aici rulează magazinul, baza de date și panoul | ~80 lei pe lună |
| Cloudflare | DNS, protecție, spațiu de stocare pentru poze | gratuit |
| Stripe | Încasarea banilor cu cardul | 1,5% + 1 leu pe tranzacție |
| Resend | Emailurile către clienți (confirmări, oferte) | gratuit până la 3.000/lună |
| Cutie poștală pe domeniu | `comenzi@forma.ro` și restul adreselor | ~5–36 lei pe lună, dacă nu ai deja |

**Pe lună, toate la un loc: ~92 lei** — detaliile în partea 4. La asta se adaugă comisionul Stripe, care se ia din fiecare încasare, nu lunar.

**Azi ai o singură plată de făcut:**

| Varianta | Ce cuprinde | Sumă |
| --- | --- | --- |
| **Un an întreg** (recomandat) | domeniul + servere + email, pentru 12 luni | **~1.100 lei** |
| Lunar | domeniul + primele trei luni de servere și email | **~350 lei** |

Gratuit la deschidere: Cloudflare (DNS, protecție, spațiu de poze până la 10 GB) și Resend (până la 3.000 de emailuri pe lună). Stripe nu are abonament — ia comision doar când încasezi.

**De ce un an întreg, nu lună cu lună:** o plată refuzată sau un card expirat oprește serverul, iar magazinul cade fără să afle nimeni din email. Cu plata anuală ai un singur moment de administrare pe an. Nu economisești bani — furnizorul facturează oricum la oră, plafonat lunar — ci timp și risc. Suma rămâne în contul tău ca sold din care se consumă serviciile. Domeniul și cutia poștală se reînnoiesc separat, la datele lor: trei memento-uri în calendar, nu unul.

**Pentru contabil:** plata pe un an se facturează la data plății, de obicei ca avans, și se repartizează pe douăsprezece luni.

**Cât durează:** în aceeași zi pornim serverele. În 2–3 zile site-ul răspunde pe domeniul tău, cu plățile în modul de test. Restul depinde de tine: 2–3 ore pentru conturi, 1–2 săptămâni pentru datele firmei, prețuri, texte și fotografii. După ce le avem, câteva zile pentru paginile legale, verificări pe telefon și lansare. O dată fixă nu se poate promite înainte să avem textele și fotografiile.

**Ce ne trimiți nouă nu costă nimic, dar fără ele nu putem lansa:** datele firmei, prețurile reale și textele cu fotografiile. Sunt în partea 7. Fără ele, site-ul poate fi privit, dar nu poate vinde.

**Regula de aur:** toate conturile rămân ale tale, pe numele firmei. Noi primim acces ca să le configurăm, nu parole. Nu trimitem și nu primim parole prin WhatsApp sau email.

---

## 2. Cine face ce

Ca să nu pierdem timp cu lucruri făcute de două ori, împărțirea este simplă.

| Tu | Noi | Împreună |
| --- | --- | --- |
| Creezi conturile și faci verificarea de identitate (Stripe) | Configurăm serverele, domeniul, emailul, spațiul de poze | Alegem domeniul și numele adreselor de email |
| Plătești abonamentele și domeniul | Instalăm site-ul, magazinul și panoul de administrare | Verificăm împreună prima comandă reală |
| Completezi datele firmei și prețurile | Conectăm plățile, emailurile, curierul | Confirmăm textele legale |
| Trimiți textele și fotografiile | Le publicăm și le traducem | Decidem ce se publică la lansare |
| Aprobi ce apare public | Menținem și reparăm site-ul | Stabilim data lansării |

Un singur lucru important: **tu ești proprietarul conturilor, noi suntem administratorii lor.** Dacă mâine vrei să lucrezi cu altcineva, conturile rămân la tine și se pot transfera. De aceea nu cumpărăm noi nimic „pe numele nostru”.

---

## 3. Ce cumperi, pas cu pas

Ordinea de mai jos nu este întâmplătoare: fiecare pas are nevoie de cel dinainte. Poți face pașii 1–4 într-o singură oră.

### Pasul 1 — Domeniul

Domeniul este adresa site-ului: `forma.ro` sau ce variantă alegem împreună. Se cumpără pe an și se reînnoiește automat.

- Se verifică dacă e liber pe `rotld.ro` (registrul oficial al domeniilor `.ro`).
- Se cumpără de la un registrar acreditat (firmă care vinde domenii): de exemplu NAV.RO, Hostico, Hosterion, Romarg.
- Cost: între ~45 și ~80 lei pe an, în funcție de registrar. Prețul oficial RoTLD este 12 € + TVA pe an; unii registrari vând sub acest preț.
- **Nu cumpăra „pachet de hosting” de la registrar.** Avem deja serverele noastre.

### Pasul 2 — Cloudflare (gratuit)

Cloudflare este „recepția” prin care trece tot traficul: DNS-ul (adică harta care spune unde stă site-ul), protecția la atacuri, certificatul de securitate și spațiul unde stăm pozele.

- Cont gratuit, fără card obligatoriu.
- Adăugăm domeniul în Cloudflare și schimbăm la registrar cele două „nameservere” — niște adrese pe care ți le dă Cloudflare. Acesta este singurul pas tehnic; îl facem împreună, cu tine la calculator.
- Se activează în câteva ore, maximum o zi.

### Pasul 3 — PidginHost: cele două servere

Serverele sunt calculatoarele de la distanță pe care rulează magazinul. Sunt în România, lângă București, iar datele rămân în Uniunea Europeană.

| Ce închiriezi | Ce rulează pe el | Preț |
| --- | --- | --- |
| CloudV 2 (4 procesoare, 8 GB memorie) | Site-ul, magazinul, baza de date, căutarea, statisticile | 8 € pe lună |
| CloudV 1 (2 procesoare, 4 GB memorie) | Verificarea fișierelor încărcate de clienți (antivirus, analiza modelelor 3D) | 4 € pe lună |
| O adresă IPv4 publică | Adresa de internet a site-ului | 3 € pe lună |

- Total: **15 € pe lună**, facturat la oră și plafonat la prețul lunar.
- Al doilea server nu are nicio poartă deschisă spre internet. Este izolat intenționat: acolo ajung fișierele necunoscute trimise de clienți, iar restul magazinului nu are ce căuta în el.
- Prețurile afișate sunt fără TVA; pe factură apare TVA 21%, pe care îl deduci dacă firma este plătitoare de TVA.

### Pasul 4 — Stripe: încasarea banilor

Stripe este firma care procesează plățile cu cardul și virează banii în contul firmei tale. Nu are abonament; plătești doar un comision din fiecare vânzare.

- Contul se deschide pe firmă, cu CUI, IBAN și actul de identitate al administratorului.
- Verificarea („KYC”) durează de obicei între câteva minute și 2–3 zile lucrătoare.
- Comision: **1,5% + 1 leu** pentru cardurile standard emise în SEE (majoritatea clienților din România), **2,8% + 1 leu** pentru cardurile premium, până la **3,15% + 1 leu** pentru carduri din afara SEE. Comisionul minim este 2 lei pe tranzacție.
- Banii ajung în cont în câteva zile lucrătoare (de obicei 3, până la 7 la un cont nou).
- Până la lansare lucrăm în **modul de test**: plăți simulate, niciun ban real. Nu activa modul real până nu confirmăm împreună prima comandă.

### Pasul 5 — Resend: emailurile către clienți

Când cineva comandă, primește un email de confirmare. Când o ofertă e gata, primește un email. Aceste emailuri nu pleacă de pe serverul nostru (multe servere sunt blocate de furnizorii de email), ci prin Resend.

- Gratuit până la 3.000 de emailuri pe lună, maximum 100 pe zi.
- Cere verificarea domeniului: trei înregistrări tehnice puse în Cloudflare. Le punem noi, tu doar confirmi.
- Adresa expeditorului va fi ceva de forma `comenzi@domeniul-tău.ro`; trebuie să existe ca adresă reală.

### Pasul 6 — Cloudflare R2: spațiul pentru poze și fișiere

Pozele produselor și fișierele încărcate de clienți (modele 3D, fotografii pentru portret) stau într-un spațiu de stocare separat, nu pe serverul site-ului.

- Gratuit până la 10 GB. Peste, 0,015 $ pe GB pe lună — practic neglijabil.
- Cloudflare cere un card pe cont ca să activeze R2, dar în limita gratuită nu se facturează nimic.
- Fișierele clienților stau în spații **private**, cu acces semnat și care expiră. Nu pot fi găsite pe internet.

### Pasul 7 — Cutia poștală pe domeniu (dacă nu ai deja)

Ai nevoie de o adresă reală care primește emailuri: `comenzi@`, `atelier@`, `contact@`. Clienții răspund la ele, iar facturile și notificările Stripe ajung acolo.

- Dacă ai deja email pe domeniul firmei, sari peste acest pas.
- Varianta ieftină: Zoho Mail, ~0,90 € pe utilizator pe lună.
- Varianta standard: Google Workspace, ~6,80 € pe utilizator pe lună.
- Se pot face și adrese gratuite de tip „redirecționare”, dar nu le recomandăm pentru comenzi: se pierd emailuri.

---

## 4. Cât costă, în total

### 4.1 Costul lunar

Lunar: serverele 15 €, domeniul ~1,2 € (plătit anual, împărțit la 12), cutia poștală 0,90 € sau 6,80 €. **Total: ~92 lei pe lună cu Zoho**, ~87 lei dacă ai deja email pe domeniu, ~123 lei cu Google.

Cifrele sunt în euro, fără TVA, la cursul de 5,35 lei/euro (curs BNR din 4 decembrie 2026). Cursul se schimbă; sumele în lei sunt aproximative.

La acestea se adaugă **comisionul Stripe**, care nu este o cheltuială fixă: se oprește din fiecare încasare.

Dacă firma **nu** este plătitoare de TVA, adaugă 21% la abonamentele PidginHost și la domeniu: totalul lunar urcă la ~110 lei, adică ~1.320 lei pe an. Spune-ne care este situația, ca să nu greșim prețurile de pe site.

### 4.2 Cât te costă o vânzare

| Comandă | Comision Stripe | Rămâne în mână |
| --- | --- | --- |
| 200 lei | 4,00 lei (1,5% + 1 leu) | 196,00 lei |
| 500 lei | 8,50 lei | 491,50 lei |
| 50 lei | 2,00 lei (comisionul minim) | 48,00 lei |

Ultimul rând arată de ce nu merită să vinzi produse foarte ieftine cu cardul: pe 50 de lei comisionul este 4%, nu 1,5%.

### 4.3 Când cresc costurile

Nu cresc singure. Cresc doar dacă apar evenimentele de mai jos, iar fiecare are un prag clar:

- **Peste 10 GB de poze și fișiere** → R2 costă 0,015 $ pe GB pe lună. La 25 GB, aproximativ 0,20 $ pe lună.
- **Peste 3.000 de emailuri pe lună sau 100 pe zi** → Resend Pro, 20 $ pe lună.
- **Analiza automată a modelelor 3D devine publică** → al doilea server se mărește, aproximativ +13 € pe lună.
- **Trafic mare sau mai multe persoane în panou** → primul server se poate mări; nu este cazul în primul an.

---

## 5. Ce **nu** trebuie să cumperi

Această listă există pentru că, atunci când începi un magazin online, aproape toată lumea încearcă să îți vândă ceva de care nu ai nevoie.

| Nu cumperi | De ce nu |
| --- | --- |
| Găzduire la Vercel, Netlify, Railway | Serverele PidginHost fac același lucru, mai ieftin și în România |
| Bază de date la Neon sau Supabase (variantă plătită) | Baza de date rulează pe serverul nostru, inclusă în preț |
| Redis/Upstash, Meilisearch Cloud | Rulează tot pe server, fără abonament |
| Certificat SSL | Este gratuit și se reînnoiește singur |
| „Modul SEO”, „temă premium”, plugin-uri WordPress | Site-ul este scris de la zero, nu are nevoie de ele |
| CDN plătit | Cloudflare, inclus în planul gratuit |
| Analytics plătit (Hotjar, Mixpanel) | Avem statistici proprii, fără cookie-uri |
| Antivirus pentru server | Scanarea fișierelor este deja construită |
| Agenție de „mentenanță” | Mentenanța o facem noi, iar serverul se actualizează singur |
| Copii de siguranță plătite separat | Backup-ul zilnic merge în R2, gratuit |

**Dacă cineva îți cere bani pentru ceva din lista de mai sus, întreabă-ne înainte.** Cel mai probabil e o cheltuială inutilă sau o ofertă care nu se potrivește cu ce am construit.

---

## 6. Tutorial: cum deschizi fiecare cont

### 6.0 Înainte de orice: trei obiceiuri

1. **O parolă lungă, diferită, pentru fiecare cont.** Folosește un manager de parole (Bitwarden este gratuit) sau măcar lasă browserul să genereze și să salveze parolele. Nu folosi aceeași parolă ca la emailul personal.
2. **Activează verificarea în doi pași** (un cod pe telefon, lângă parolă) oriunde apare opțiunea. La Stripe, Cloudflare și PidginHost este obligatorie în practică.
3. **Nu trimite niciodată parole, coduri sau poze cu cardul** prin WhatsApp, email sau chat. Noi nu ți le cerem. Accesul ni-l dai prin funcția „invită o persoană în cont”, cu drept de administrator.

Ține într-un folder (sau în managerul de parole) următoarele: denumirea firmei, CUI-ul, adresa, IBAN-ul, o poză cu buletinul administratorului. La Stripe le vei încărca direct acolo — nouă nu ne trebuie.

### 6.1 Domeniul

1. Intră pe `rotld.ro` și caută numele dorit. Îți spune dacă este liber.
2. Alege un registrar acreditat și cumpără domeniul pe un an, cu reînnoire automată.
3. La plată, completează datele firmei, nu ale persoanei fizice. Domeniul trebuie să fie al firmei.
4. Nu accepta „extra”: găzduire, email, certificat, pachete de securitate. Le avem pe toate.
5. **Trimite-ne:** numele domeniului și la ce registrar l-ai cumpărat. Atât.

### 6.2 Cloudflare

1. Intră pe `cloudflare.com` și creează un cont gratuit, cu emailul firmei.
2. „Adaugă un site” → scrie domeniul → alege planul **Free**.
3. Cloudflare îți arată două adrese de forma `xxx.ns.cloudflare.com`. Acestea trebuie puse la registrar, în locul celor vechi (secțiunea „Nameservers”).
4. Așteaptă confirmarea, de obicei sub o oră.
5. **Trimite-ne:** că ai făcut contul și că domeniul apare „Active” în Cloudflare. Restul îl configurăm noi.

Acesta este singurul pas la care recomand să fim împreună la calculator, în apel video. Durează 10 minute.

### 6.3 PidginHost

1. Intră pe `pidginhost.ro` și creează contul firmei.
2. Comandă **CloudV 2** (4 procesoare, 8 GB) și **CloudV 1** (2 procesoare, 4 GB). La primul server, adaugă și **o adresă IPv4 publică**.
3. Alege sistemul **Ubuntu 24.04** dacă îți cere; nu instala panouri de administrare (cPanel, Plesk). Nu ne trebuie.
4. Nu îți bate capul cu chei SSH în prima zi. Ne dai acces prin panoul lor (funcția de utilizator suplimentar), iar noi punem cheile noastre.
5. **Trimite-ne:** adresele IP ale celor două servere și un utilizator cu drepturi de administrator.

### 6.4 Stripe

1. Intră pe `stripe.com` și creează contul cu datele firmei: denumire, CUI, adresă, IBAN, site (poți pune domeniul chiar dacă nu e încă public).
2. Încarcă actul de identitate al administratorului. Se încarcă **direct în Stripe**, nu ni-l trimiți nouă.
3. Adaugă descrierea care apare pe extrasul clientului (ex. „FORMA ATELIER”). Clientul trebuie să recunoască plata pe extras.
4. Așteaptă „Cont activ”. Dacă Stripe cere lămuriri, răspunde în cont; nu ignora emailurile.
5. **Nu activa plățile reale** până nu facem împreună o comandă de test și una de 1 leu în modul real.
6. **Trimite-ne:** confirmarea că contul e activ și că ai acces la secțiunea de dezvoltatori. Cheile le luăm împreună, în apel, ca să nu circule prin chat.

### 6.5 Resend

1. Creează cont pe `resend.com` cu emailul firmei.
2. Cere adăugarea domeniului. Îți dă trei înregistrări (SPF, DKIM, DMARC) pe care le punem în Cloudflare.
3. Cheile de acces le facem noi, cu drepturi separate: una care doar trimite emailuri de comandă, una pentru liste de abonați. Nu se folosește aceeași cheie peste tot.
4. **Trimite-ne:** doar confirmarea contului. Restul îl facem noi, în contul tău.

### 6.6 Cloudflare R2

1. În contul Cloudflare: „R2 Object Storage” → activează. Cere un card; în limita de 10 GB nu se ia nimic.
2. Nu crea buckets (spații) singur. Le facem noi, cu drepturi separate: unul public pentru pozele produselor, două private pentru fișierele clienților.
3. **Trimite-ne:** confirmarea că R2 este activat pe cont.

### 6.7 Cutia poștală: ce ai deja și ce adăugăm

Nu cumpăra nimic până nu ne spui ce folosești acum. Sunt trei situații, cu costuri diferite.

| Ce folosești acum | Ce facem | Cost |
| --- | --- | --- |
| Gmail, Yahoo sau Outlook personal | Facem o cutie separată pe domeniul magazinului | 0,90–6,80 € pe lună |
| Google Workspace sau Microsoft 365, pe alt domeniu al firmei | Adăugăm domeniul magazinului în același cont: `comenzi@` devine o adresă suplimentară sau o cutie partajată | 0 lei, dacă ai locuri libere |
| Cutie de la un serviciu de găzduire (cPanel, Plesk) | Verificăm dacă domeniul se poate adăuga acolo; altfel, cutie separată | 0–6,80 € pe lună |

**Patru întrebări la care avem nevoie de răspuns.** Nu trebuie să știi termenii; dacă nu ești sigur, ne uităm împreună în cont.

1. Pe ce adresă primești acum emailurile de la clienți? (de exemplu `nume@gmail.com` sau `office@altdomeniu.ro`)
2. Cine administrează contul de email — tu, un coleg, un furnizor? Cine are parola de administrator?
3. Ai deja un domeniu al firmei cumpărat? Care este?
4. Vrei ca adresele magazinului să intre în același cont cu emailul firmei, sau să fie separate?

De ce contează: dacă adresele stau în contul pe care îl ai deja, nu plătești nimic în plus și vezi totul într-o singură aplicație. Dacă sunt separate, un coleg poate primi comenzile fără să aibă acces la restul corespondenței — util când cineva pleacă din echipă.

După ce ne răspungi, creăm împreună adresele `comenzi@`, `contact@` și `atelier@` și ni le trimiți.

#### 6.7.1 De ce nu ținem emailul pe serverele noastre

Serverele noastre pot trimite email, dar nu o facem, din trei motive:

- Furnizorul de servere blochează implicit trimiterea de email de pe orice server nou și o deblochează doar la cerere. Un server nou are „reputație” zero, iar Gmail și Outlook pun primele emailuri în spam sau le resping.
- Emailul de comandă trebuie să ajungă, nu doar să fie corect. Dacă clientul nu primește confirmarea, comanda pare pierdută.
- Un server de email complet (cutii poștale, filtrare de spam, antivirus, webmail) are nevoie de minimum 6 GB de memorie. Serverul principal are 8 GB și găzduiește deja magazinul, baza de date și căutarea. Un al treilea server ar costa 8–17 € pe lună, de nouă până la nouăsprezece ori mai mult decât o cutie poștală la Zoho.

De aceea: emailurile către clienți pleacă prin Resend (gratuit la volumul nostru), iar cutiile poștale stau la un furnizor specializat. Este singurul loc din acest proiect unde un serviciu extern este mai ieftin decât propria infrastructură.

### 6.8 Ce ne trimiți după fiecare pas

| Cont | Ce ne trebuie | Ce **nu** ne trimiți |
| --- | --- | --- |
| Domeniu | Numele și registrarul | Parola |
| Cloudflare | Invitație de administrator pe cont | Parola, codurile 2FA |
| PidginHost | IP-urile și un utilizator admin | Parola de root |
| Stripe | Confirmare cont activ + invitație în echipă | Poza buletinului, numărul cardului |
| Resend | Invitație în echipă | Parola |
| R2 | Confirmare activare | Cheile |
| Email | Adresele create | Parola |

---

## 7. Ce ne trebuie de la tine pentru forma finală

Aici este partea care contează cel mai mult și care nu costă bani. Fiecare cifră și fiecare propoziție de pe site este a ta. Noi putem construi magazinul, dar nu putem inventa ce vinzi, cu cât vinzi, ce scrie pe factură sau ce se vede în poze. Dacă inventăm, primul care află este clientul tău.

Am împărțit lista în trei: ce **blochează lansarea**, ce este **necesar la lansare** și ce **poate veni după**. La fiecare rând scrie de ce îl cerem și unde se vede.

### 7.1 Datele firmei — blochează lansarea

| Ce ne trebuie | De ce | Unde se vede |
| --- | --- | --- |
| Denumirea legală exactă și forma juridică (SRL, PFA, II) | Trebuie să fie identică pe site, pe facturi și în Stripe | Subsolul site-ului, termeni, facturi |
| CUI / CIF și numărul din Registrul Comerțului | Verificarea Stripe și mențiunile legale obligatorii | Termeni și condiții, facturi |
| Adresa sediului social și adresa de retur, dacă diferă | Clientul trebuie să știe unde trimite un retur | Pagina de contact, termeni, politica de retur |
| Ești plătitor de TVA? Din ce dată? | Prețurile de pe site includ TVA. Dacă nu ești plătitor, nu avem ce TVA să afișăm | Toate prețurile, factura |
| IBAN și banca | Pentru încasări și pentru facturi | Facturi, termeni |
| Telefon și email public | Contact real, nu o adresă inventată | Contact, subsol, Google |
| Persoana care răspunde la reclamații | ANPC cere un contact pentru reclamații | Termeni, pagina de contact |
| Linkurile ANPC și SOL/ODR | Sunt obligatorii pentru magazinele online din România | Subsol, termeni |
| Politica de retur: 14 zile pentru produsele standard, ce nu se returnează | Legea europeană; produsele personalizate au excepții, dar trebuie scrise | Termeni, pagina de retur |
| Cât timp păstrezi fotografiile clienților (ex. 30 sau 90 de zile după livrare) | GDPR. Ștergerea automată este deja construită, dar oprită până la decizia ta | Politica de confidențialitate |
| Cine este operatorul de date și unde scrie lumea pentru GDPR | Obligație legală; adresa trebuie să fie reală | Politica de confidențialitate |
| Termenii și condițiile: cine îi verifică (contabil sau jurist) | Noi pregătim structura din răspunsurile tale, dar răspunderea e a firmei | Pagina de termeni |

### 7.2 Prețuri și reguli comerciale — blochează lansarea

| Ce ne trebuie | De ce | Unde se vede |
| --- | --- | --- |
| Chestionarul de prețuri completat (document separat) | Din el se calculează automat oferta pentru un fișier 3D. Fără el, fiecare fișier ajunge la un om și nu apare niciun preț pe loc | Pagina de imprimare la cerere |
| Prețurile finale în lei pentru cele 14 produse | Acum sunt provizorii, doar pentru test. Nu publicăm prețuri inventate | Tot catalogul |
| Prețurile pentru portret: dimensiuni, finisaje, soclu, termen | Configuratorul are nevoie de ele ca să afișeze un preț corect | Pagina Portret |
| Avansul pentru portret (procent) și pentru comandă personalizată | Stabilim ce se plătește la început și ce la livrare | Checkout, termeni |
| Costurile tale reale: material pe kg, tarif mașină pe oră, timp pe cm³ | Sunt baza calculului; nu le putem ghici | Motorul de oferte |
| Adaosul comercial, comanda minimă, taxa de pregătire, finisajele | Acestea patru decid prețul final al unei oferte | Motorul de oferte |
| Reducerile pe cantitate, dacă le vrei | Se aplică automat la comenzi mari | Pagina de ofertă |
| Cine aprobă o ofertă trimisă manual | Pentru fișierele care nu pot fi prețuite automat | Panoul de administrare |

### 7.3 Livrare și plată — blochează lansarea

| Ce ne trebuie | De ce | Unde se vede |
| --- | --- | --- |
| Curierul sau curierii cu care lucrezi și contractul lor | Aplicația are nevoie de tarife reale ca să calculeze transportul | Checkout |
| Tarifele pe greutate sau pe dimensiune, în lei | Clientul vede transportul înainte să plătească | Checkout |
| Termenul de livrare pe categorii (zile lucrătoare) | Promisiunea pe care o facem clientului | Pagina produsului, checkout |
| Pragul pentru transport gratuit, dacă îl vrei | Este o decizie comercială, nu tehnică | Checkout, pagina de livrare |
| Ramburs: da sau nu; taxă; valoare maximă; cine confirmă; în cât timp | Rambursul creează risc de neplată. Regulile trebuie scrise, nu presupuse | Checkout, termeni |
| Ridicare personală din atelier: adresă și program | Unii clienți vor să ridice personal | Checkout, contact |
| Cine ambalează și cum arată pachetul | Contează pentru reclamații și retururi | Operațional |

### 7.4 Texte — necesare la lansare

| Ce ne trebuie | De ce | Unde se vede |
| --- | --- | --- |
| Povestea atelierului: cine ești, de când, unde, cu ce lucrezi, ce te diferențiază (400–700 de cuvinte) | Este prima pagină pe care o citește un client nou | Despre atelier, homepage |
| Descrieri pentru cele 14 produse: titlu, 80–150 de cuvinte, dimensiuni, material, termen, îngrijire | Fără ele, produsele apar goale | Pagina fiecărui produs |
| Descrieri pentru materiale (5–10): la ce e bun fiecare, la ce nu | Clientul trebuie să aleagă corect, altfel primești retururi | Pagina de materiale |
| 10–15 întrebări frecvente, cu răspunsurile tale | Sunt întrebările pe care le primești deja la telefon | Pagina de ajutor |
| Textul fluxului de portret: ce trimite clientul, ce primește, ce aprobă | Explică un proces nou, care altfel sperie | Pagina Portret |
| 2–4 articole pentru jurnal (opțional la lansare) | Conținut pentru Google și pentru încredere | Jurnal |
| Confirmarea traducerii în engleză | Traducem noi, dar termenii tehnici îi confirmi tu | Versiunea `/en` |

### 7.5 Fotografii și materiale vizuale — necesare la lansare

| Ce ne trebuie | De ce | Unde se vede |
| --- | --- | --- |
| 6–10 fotografii cu atelierul, oamenii și procesul (minim 2000 px pe latura lungă) | Randările arată bine, dar oamenii au încredere în poze reale | Homepage, Despre |
| Fotografii cu produsele, pe fundal neutru, 3–4 unghiuri | Randările actuale pot rămâne până la lansare, dar nu le înlocuiesc pe cele reale | Catalog |
| 8–12 lucrări de portret finalizate, plus acordul scris al clienților pentru afișare | Galeria convinge; fără acord, nu putem publica chipul nimănui | Galeria Portret |
| Logo vectorial (SVG, AI sau EPS) și fonturile folosite, cu licență | Ca să nu folosim o versiune aproximativă | Tot site-ul |
| Codurile de culoare ale brandului, dacă există | Păstrăm aceeași identitate vizuală | Tot site-ul |
| Confirmarea că pozele sunt ale tale sau ai dreptul să le folosești | Altfel site-ul poate fi reclamat de fotograful original | Toate paginile |

### 7.6 Recenzii și încredere — necesare la lansare

| Ce ne trebuie | De ce | Unde se vede |
| --- | --- | --- |
| Linkul către profilul Google Business al atelierului | Recenziile reale se pot afișa doar cu atribuire, nu ca note de produs | Homepage, pagina de recenzii |
| Acordul să afișăm recenziile cu numele clientului | Recenziile anonime par inventate | Pagina de recenzii |
| 5–10 recenzii reale, dacă nu sunt deja pe Google | Dovada socială este primul lucru pe care îl caută un client nou | Pagina de recenzii |

Ce nu facem: recenzii inventate, număr de clienți inventat, stocuri false. Sunt interzise prin lege în UE și se văd imediat.

### 7.7 Operațional — necesar la lansare

| Ce ne trebuie | De ce | Unde se vede |
| --- | --- | --- |
| Ce folosești acum pentru email: furnizor, domeniu, cine are accesul de administrator | Decidem dacă adăugăm domeniul magazinului la contul existent sau facem o cutie separată; altfel cumpărăm degeaba | Emailul de comenzi, răspunsurile către clienți |
| Adresa de email care primește comenzile | Toate notificările de comandă ajung acolo | Emailuri, panoul de administrare |
| 2–4 persoane din echipă: nume, email, rol (artist, operațional, financiar, administrator) | Panoul are drepturi diferite; fiecare vede doar ce trebuie | Panoul de administrare |
| Programul atelierului și zilele libere | Termenele promise clienților trebuie să fie reale | Pagina de contact, checkout |
| Cine sună clientul pentru probe și cine aprobă o ofertă | Fluxul de portret are nevoie de un nume, nu de „cineva” | Operațional |
| Numărul de WhatsApp Business și pagina de Messenger, plus cine răspunde | Butoanele de chat trebuie să ducă undeva real și monitorizat | Pagina produsului |
| Cine răspunde la telefon în timpul programului | Contactul afișat trebuie să răspundă | Contact |

### 7.8 Facturare — necesar la lansare

| Ce ne trebuie | De ce | Unde se vede |
| --- | --- | --- |
| Ce program de facturare folosești (SmartBill, Oblio, FGO sau altul) | Magazinul încasează, dar nu emite facturi fiscale singur | După fiecare comandă |
| Cine emite factura și când | Trebuie să se întâmple în aceeași zi cu comanda | Operațional |
| Cum trimiți facturile acum (e-Factura, email, ambele) | Ca să nu promitem o automatizare care nu se potrivește | Operațional |

Dacă nu ai încă un program de facturare, spune-ne: îl alegem împreună și îl adăugăm la costuri. Nu l-am inclus în tabelul de la partea 4 pentru că multe ateliere au deja unul.

### 7.9 Decizii care ne blochează

| Decizia | De ce nu o putem lua noi |
| --- | --- |
| Numele domeniului (două variante, în ordinea preferinței) | Este identitatea firmei; se cumpără pe numele tău |
| Ești sau nu plătitor de TVA | Schimbă toate prețurile afișate |
| Ramburs: da sau nu, și în ce condiții | Este risc comercial, nu tehnic |
| Data de la care vrei să fie public site-ul | Trebuie să coincidă cu stocul, curierul și facturarea |
| Cine este persoana de contact pentru proiect | Un singur interlocutor ne scutește de versiuni contradictorii |
| Bugetul lunar aprobat (tabelul de la partea 4) | Este banul firmei |

### 7.10 Cum ne trimiți

- Un singur email cu subiectul „FORMA — informații pentru lansare”, cu răspunsurile numerotate ca în acest document.
- Textele și listele: direct în email sau într-un document Word.
- Fotografiile: un link către un folder (Google Drive, WeTransfer), nu atașate câte una.
- Datele sensibile (buletin, IBAN): IBAN-ul este în regulă pe email; buletinul se încarcă **doar în Stripe**, niciodată la noi.
- Dacă un răspuns nu îl știi acum, scrie „?”. Nu inventăm împreună o cifră ca să terminăm repede.

---

## 8. Anexă: checklist de returnat

Copiază lista de mai jos într-un email și bifează pe măsură ce răspunzi.

**Conturi**

- [ ] Domeniul cumpărat — nume: __________, registrar: __________
- [ ] Cont Cloudflare creat, domeniul adăugat
- [ ] CloudV 2 + CloudV 1 + IPv4 comandate — IP-uri: __________
- [ ] Plata pe an făcută (sau: rămân pe plata lunară)
- [ ] Cont Stripe creat și activ
- [ ] Cont Resend creat
- [ ] R2 activat în Cloudflare
- [ ] Email actual: furnizor __________, domeniu __________, administrator __________
- [ ] Adrese noi pe domeniul magazinului: comenzi@ / contact@ / atelier@ / __________
- [ ] Am confirmat dacă domeniul magazinului intră în contul existent (da / nu / nu știu)

**Datele firmei**

- [ ] Denumire legală: __________
- [ ] CUI / Reg. Com.: __________
- [ ] Sediu social: __________
- [ ] Adresă de retur (dacă diferă): __________
- [ ] Plătitor de TVA: da / nu, din __________
- [ ] IBAN și bancă: __________
- [ ] Telefon public: __________
- [ ] Email public: __________
- [ ] Persoană pentru reclamații: __________
- [ ] Perioada de păstrare a fotografiilor: ______ zile
- [ ] Operator de date / contact GDPR: __________

**Prețuri**

- [ ] Chestionarul de prețuri completat (document separat)
- [ ] Prețurile finale pentru cele 14 produse
- [ ] Prețurile pentru portret
- [ ] Avansul pentru portret și pentru comenzi personalizate

**Livrare**

- [ ] Curier și contract: __________
- [ ] Tarife de livrare: __________
- [ ] Termen de livrare: ______ zile lucrătoare
- [ ] Transport gratuit de la: ______ lei (sau „nu”)
- [ ] Ramburs: da / nu; taxă: ______; maxim: ______ lei

**Texte și imagini**

- [ ] Povestea atelierului
- [ ] Descrierile celor 14 produse
- [ ] Descrierile materialelor
- [ ] Întrebările frecvente
- [ ] Textul fluxului de portret
- [ ] Fotografii atelier și produse (link): __________
- [ ] Galerie portret + acorduri: __________
- [ ] Logo vectorial și fonturi
- [ ] Recenzii Google + acord de afișare

**Operațional**

- [ ] Email pentru comenzi: __________
- [ ] Persoane și roluri: __________
- [ ] Program și zile libere: __________
- [ ] WhatsApp Business: __________
- [ ] Messenger: __________
- [ ] Program de facturare: __________

---

## 9. Anexă: glosar

| Termen | Ce înseamnă, pe scurt |
| --- | --- |
| **Domeniu** | Adresa site-ului: `forma.ro`. Se închiriază pe an. |
| **DNS** | „Cartea de telefoane” a internetului: spune unde stă fiecare lucru al domeniului. |
| **Nameserver** | Cele două adrese care indică unde este ținut DNS-ul. Se schimbă o singură dată, la început. |
| **Server / VPS** | Un calculator de la distanță, închiriat, pe care rulează site-ul. |
| **SSL / HTTPS** | Lăcătușul din browser. Gratuit și automat. |
| **Bucket** | Un „dosar” în spațiul de stocare, cu reguli proprii de acces. |
| **Cheie API** | O parolă tehnică prin care un program vorbește cu altul. Nu se trimite prin chat. |
| **Webhook** | Un anunț automat: „s-a întâmplat ceva”. Stripe anunță magazinul când s-a plătit. |
| **Mod de test / mod real** | În test, plățile sunt simulate. În real, se mișcă bani. |
| **KYC** | Verificarea identității firmei, cerută de bănci și de Stripe. |
| **CDN** | O rețea care servește pozele mai repede, din locuri mai apropiate de client. |
| **Backup** | O copie de siguranță a bazei de date, făcută automat în fiecare noapte. |
| **2FA** | Al doilea pas la autentificare: un cod pe telefon, lângă parolă. |
| **Ramburs** | Plata la curier, la primire. Creează risc de neplată. |
| **e-Factura** | Sistemul ANAF prin care se trimit facturile electronic. |
| **ANPC / SOL / ODR** | Autoritatea de protecția consumatorului și platformele de reclamații; linkurile sunt obligatorii pe site. |
| **GDPR** | Regulile europene pentru datele personale, inclusiv fotografiile clienților. |

---

## 10. Întrebări frecvente

**Trebuie să fac eu toate conturile?**
Nu. Doar cele care trebuie să fie pe numele firmei: domeniul, serverele, Stripe, Cloudflare. Restul le configurăm noi, cu accesul pe care ni-l dai.

**De ce nu poți plăti tu și să îți dau banii?**
Pentru că banii dintr-un magazin online trebuie să intre în contul firmei care vinde, iar contul Stripe, domeniul și serverul trebuie să fie ale aceleiași firme. Altfel, la prima verificare sau la primul retur apar blocaje, iar tu nu ai controlul conturilor.

**Ce se întâmplă dacă nu fac nimic o lună?**
Site-ul rămâne pe mediul de test. Poate fi privit, dar nu poate fi publicat și nu poate încasa bani. Nu se pierde nimic din ce am construit.

**Pot păstra emailul pe care îl am deja?**
Da, dacă folosești Google Workspace sau Microsoft 365: adăugăm domeniul magazinului în același cont, iar `comenzi@` devine o adresă în plus, fără cost nou. Dacă folosești o adresă personală, facem o cutie separată pe domeniul magazinului, ca să nu amesteci comenzile cu emailul personal.

**De ce să plătesc un an întreg în loc de lună cu lună?**
Pentru că o plată refuzată oprește serverul, iar magazinul cade fără să afle nimeni la timp. Cu plata anuală ai un singur moment de administrare pe an. Nu economisești bani — furnizorul facturează oricum la oră, plafonat lunar — ci timp și risc.

**Cât durează partea mea?**
Conturile: 2–3 ore, împărțite în două ședințe. Textele și fotografiile: 1–2 săptămâni, în funcție de cât de repede le aduni.

**Primesc emailuri de la Stripe, Cloudflare sau PidginHost. Ce fac?**
Citește-le, dar nu da click pe linkuri din emailuri care cer parole sau date de card. Intră direct pe site-ul lor, în cont. Dacă ceva pare suspect, trimite-ne emailul.

**Cine vede fotografiile clienților?**
Doar atelierul. Stau într-un spațiu privat, se accesează cu linkuri semnate care expiră, iar ștergerea automată este deja construită. Perioada de păstrare o decizi tu.

**Pot folosi contul meu personal de Google sau emailul personal?**
Tehnic da, practic nu. Conturile firmei trebuie să rămână ale firmei, ca să nu se piardă accesul când se schimbă o persoană.

**Ce se întâmplă dacă vreau să lucrez cu altcineva la site?**
Conturile rămân la tine, iar accesul nostru se poate retrage în două minute. Codul site-ului este în depozitul firmei tale, nu la noi.

---

*Document pregătit pentru atelier. Versiunea 1.0 — 5 decembrie 2026. Prețurile serviciilor externe sunt cele afișate public la data redactării și se pot schimba; sumele în lei folosesc cursul BNR de 5,35 lei/euro din 4 decembrie 2026.*