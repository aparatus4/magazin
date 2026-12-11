# Ce cumperi, cât costă și ce alegi la comandă

Ghid scurt pentru lansarea magazinului. Fără termeni tehnici.

Site-ul este construit și funcționează pe un mediu de test. Ca să devină magazinul real, mai trebuie plătite patru servicii și deschise trei conturi gratuite. Toate se fac cu **o singură adresă Google**, pe care ți-o dăm noi.

## 1. Cât costă, pe serviciu, pentru un an

| Serviciu | De unde | Pe an | La ce folosește |
| --- | --- | --- | --- |
| Domeniul `forma.ro` | rotld.ro sau un registrar (NAV.RO, Hostico) | ~78 lei (12 € + TVA) | Adresa site-ului și a emailului |
| Server principal, CloudV 2 | pidginhost.ro | 96 € (~514 lei) | Magazinul, baza de date, panoul de administrare |
| Server mic, CloudV 1 | pidginhost.ro | 48 € (~257 lei) | Verificarea fișierelor încărcate de clienți |
| Adresă IP publică | pidginhost.ro | 36 € (~193 lei) | Ca site-ul să fie accesibil pe internet |
| Cloudflare | cloudflare.com | 0 lei | Direcționarea domeniului, protecție, spațiu pentru poze |
| Stripe | stripe.com | 0 lei abonament | Încasarea banilor cu cardul; comision doar la vânzare |
| Resend | resend.com | 0 lei | Emailurile de comandă, până la 3.000 pe lună |
| Adresa Google | Gmail | 0 lei | Un singur login pentru toate conturile |

**Total: ~1.040 lei pe an**, adică ~195 €. Pe lună înseamnă ~87 lei.

Plătești o dată pe an, la fiecare furnizor în parte. La PidginHost poți alimenta contul cu suma pentru un an, iar serverele consumă din ea.

Prețurile PidginHost sunt fără TVA. Dacă firma nu este plătitoare de TVA, adaugă 21% la servere și la domeniu: **~1.260 lei pe an**.

Stripe nu are abonament. Iei comision **1,5% + 1 leu** din fiecare vânzare cu card standard (minim 2 lei) — banii aceștia se opresc din încasare, nu se plătesc separat.

## 2. Ce alegi la comandă

| Serviciu | Ce alegi | Ce **nu** alegi |
| --- | --- | --- |
| Domeniul | `.ro`, un an, reînnoire automată, datele firmei la titular | Găzduire, email, certificat, „pachete de protecție” |
| CloudV 2 | 4 procesoare / 8 GB / 80 GB, Ubuntu 24.04, București | cPanel, Plesk, backup gestionat, snapshots |
| CloudV 1 | 2 procesoare / 4 GB / 40 GB, Ubuntu 24.04, București | Aceleași suplimente |
| Adresa IP | O adresă IPv4 publică, pe serverul principal | IPv6 — se activează gratuit, nu se cumpără |
| Cloudflare | Planul **Free**, apoi adaugi domeniul | Pro, Business, add-on-uri |
| Stripe | Cont standard, țara România, monedă RON | Stripe Billing, Invoicing, Atlas |
| Resend | Planul **Free** | Pro, Scale |

Dacă un ecran nu arată ca aici, oprește-te și trimite-ne o poză. Nu bifa „extra”, nu alege planul plătit, nu cumpăra pachete.

## 3. Cum intri în conturi

1. Îți dăm **adresa Google și parola**. Cu ea intri pe Cloudflare, PidginHost și Stripe — butonul „Sign in with Google”.
2. Nu completezi formulare tehnice. Ne spui doar când ai intrat, iar noi configurăm restul.
3. Plata se face cu cardul firmei, direct în contul furnizorului.
4. Poți schimba parola oricând. Dacă o schimbi, anunță-ne, ca să nu pierdem accesul la configurări.

## 4. Ce facem noi

- Instalăm și întreținem site-ul, magazinul și panoul de administrare.
- Configurăm domeniul, emailurile și legătura cu Stripe.
- Emailurile de comandă pleacă de pe `comenzi@domeniul-tău.ro`, iar răspunsurile clienților ajung în adresa Google.
- Verificăm fișierele încărcate de clienți (antivirus și analiză 3D).
- Facem copie de siguranță în fiecare noapte și monitorizăm site-ul.

## 5. Ce ne trebuie de la tine

Aproape toate le vrem înainte de lansare. Textele și fotografiile pot veni în una-două săptămâni, dar fără ele site-ul arată neterminat.

| Ce | De ce |
| --- | --- |
| Datele firmei: denumire, CUI, adresă, IBAN, plătitor de TVA sau nu | Apar pe facturi, pe site și în verificarea Stripe |
| Prețurile finale pentru cele 14 produse | Acum sunt provizorii, doar pentru test |
| Chestionarul de prețuri (document separat) | Din el se calculează automat oferta pentru fișiere 3D |
| Curierul, tarifele și termenul de livrare | Clientul vede transportul înainte să plătească |
| Ramburs: da sau nu, taxă, valoare maximă | Este o decizie comercială, nu tehnică |
| Textele: despre atelier, cele 14 produse, întrebări frecvente | Fără ele, paginile apar goale |
| Fotografii cu atelierul, produsele și lucrările de portret | Randările nu înlocuiesc pozele reale |
| Linkul către recenziile Google | Dovada socială, cu nume reale |
| Cine primește comenzile și ce program are atelierul | Ca termenele promise să fie reale |
| Programul de facturare pe care îl folosești | Magazinul încasează, dar nu emite facturi fiscale |

## 6. Cât durează

- În aceeași zi: plătești, ne trimiți accesul, pornim serverele.
- În 2–3 zile: site-ul răspunde pe domeniul tău, cu plățile în modul de test. Poți intra și butona tot.
- Restul depinde de tine: 2–3 ore pentru conturi și plăți, 1–2 săptămâni pentru texte și fotografii.
- După ce le avem: câteva zile pentru paginile legale, verificări pe telefon și lansare.

## Cuvinte care apar

| Termen | Ce înseamnă |
| --- | --- |
| Domeniu | Adresa site-ului: `forma.ro`. Se închiriază pe an. |
| Server | Un calculator închiriat, în România, pe care rulează magazinul. |
| DNS | Harta care spune unde stă fiecare lucru al domeniului. |
| Mod de test | Plățile sunt simulate; nu se mișcă bani. |
| Stripe | Firma care procesează plățile cu cardul și virează banii în cont. |

---

*Document pregătit pentru atelier. Versiunea 3.0 — 5 decembrie 2026. Prețurile serviciilor externe sunt cele afișate public la data redactării și se pot schimba. Sumele în lei folosesc cursul de 5,35 lei/euro.*
