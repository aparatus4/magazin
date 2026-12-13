# FORMA — Chestionar de prețuri pentru imprimarea la cerere

Acest document este lista de prețuri pentru motorul de oferte automate al site-ului. Motorul prețuiește pe loc fișierele STL, OBJ și 3MF trimise de clienți pentru imprimarea la cerere. Până când lista nu este completă, fiecare fișier valid ajunge la o persoană din atelier, iar pe site nu se afișează niciun preț.

Totul se completează în lei (RON). Prețurile arătate clienților includ întotdeauna TVA; euro este doar orientativ.

**Cum se completează:**

- Unde vezi o linie — __________ — scrie cifra ta.
- Unde vezi [ ], bifează căsuța.
- Fiecare rând are o scurtă explicație: de ce îl cerem.
- Dacă nu cunoști un număr, scrie „?”.

Necesare pentru pornire: părțile A și B. Opționale: A.1, D și E. Partea C este doar informativă; nu se completează nimic în ea.

## Partea A — Reguli generale

| Câmp | Răspunsul tău | De ce îl cerem |
| --- | --- | --- |
| Data de la care se aplică prețurile | __________ | Fixăm ziua de la care lista devine valabilă pe site. |
| Versiunea listei de prețuri | `v1` (o stabilim noi) | Precompletat de echipa care se ocupă de site. Nu îl schimba. |
| Adaos comercial dorit, peste costul de producție | ______ % | Cât adaugi peste costuri. Scrie doar adaosul, nu coeficientul: 30 înseamnă cost + 30 %. Se acceptă valori între 0 % (vinzi la cost) și 900 %. Formula exactă este în Partea C. |
| Taxa minimă per comandă | ______ RON | Prețul unei comenzi nu coboară sub această valoare. |
| Taxa de pregătire (setup), o dată per comandă | ______ RON | Se adaugă o singură dată, indiferent de câte piese are comanda. |
| Cost de post-procesare / finisare, per piesă | ______ RON | Curățarea și finisarea fiecărei piese, incluse în prețul afișat. |
| Prețurile afișate includ TVA | [ ] Confirm | Clientul vede mereu prețul final, cu TVA inclus. Nu afișăm prețuri fără TVA. |

## Partea A.1 — Reduceri pe cantități (opțional)

Completează doar dacă vrei să încurajezi comenzile mai mari. Clientul care comandă mai multe piese plătește mai puțin pe piesă.

| Cantitate comandată | Reducere |
| --- | --- |
| 2–9 piese | ______ % |
| 10–24 piese | ______ % |
| 25–49 piese | ______ % |
| 50–100 piese | ______ % |

[ ] Nu aplicăm reduceri pe cantități.

## Partea B — Procese de imprimare

Completează doar procesele pe care le oferi în atelier; pe celelalte lasă-le goale. Fiecare proces are două tabele: datele procesului și materialele lui.

### B.1 — FDM: depunere de fir topit (cheie: `fdm`)

| Câmp | Răspunsul tău | De ce îl cerem |
| --- | --- | --- |
| Cheia procesului | `fdm` (precompletat) | Numele tehnic scurt, după care recunoaște sistemul procesul. Nu îl schimba. |
| Denumire afișată (RO) | __________ | Numele care apare în formularul de ofertă, în română. |
| Denumire afișată (EN) | __________ | Același nume, pentru varianta de site în limba engleză. |
| Formate acceptate | [ ] STL [ ] OBJ [ ] 3MF | Bifează doar formatele pe care le accepți la acest proces. |
| Volumul de construcție (mm) | X ______ × Y ______ × Z ______ | Dimensiunea maximă, în milimetri, a piesei care încape pe mașină, pe fiecare axă. |
| Termen de livrare | ______ zile lucrătoare | Cât așteaptă clientul, în zile lucrătoare. |
| Tariful mașinii | ______ RON/oră | Costul unei ore de funcționare a mașinii. Sistemul îl transformă singur în tarif pe secundă. |
| Durata mașinii, la setările de referință | ______ secunde pentru 1 cm³ | Cât durează, în medie, un centimetru cub de piesă. Sistemul o înmulțește cu volumul măsurat din fișier. Dacă nu o știi exact, dă o valoare aproximativă și o verificăm împreună. |
| Umplere de referință | ______ % sau „nu se aplică” | Umplerea la care ai măsurat durata de mai sus. Fără ea, o piesă cu umplere aleasă de client nu poate fi prețuită automat. |
| Înălțime de strat de referință | ______ mm sau „nu se aplică” | Grosimea stratului la care ai măsurat durata de mai sus. La fel: fără ea, o piesă cu alt strat merge la un om. |
| Expunem umplerea (infill)? | [ ] nu [ ] da → între ______ și ______ % | Dacă bifezi „da”, clientul își alege singur umplerea piesei, în intervalul dat. |
| Expunem înălțimea stratului? | [ ] nu [ ] da → între ______ și ______ mm | La fel, pentru grosimea unui strat: un strat mai fin dă detalii mai bune, dar se imprimă mai lent. |

Materiale FDM:

| Cheie | Denumire afișată | Preț material (RON/kg) | Densitate (g/cm³) | Finisaje (separate prin virgulă) |
| --- | --- | --- | --- | --- |
| `pla` | __________ | ______ | ______ | __________ |
| `petg` | __________ | ______ | ______ | __________ |
| `abs` | __________ | ______ | ______ | __________ |
| `tpu` | __________ | ______ | ______ | __________ |
| ______ | __________ | ______ | ______ | __________ |

- Prețul materialului este cel de pe factura furnizorului, pe kilogram. Densitatea ne ajută să transformăm prețul pe kilogram în preț pe centimetru cub; tu nu transformi nimic.
- Finisajele se scriu la fiecare material în parte, separate prin virgulă. Un finisaj aparține materialului: „lucios” pentru PLA nu este același lucru cu „lucios” pentru rășină.
- Pe ultimul rând poți adăuga un material al tău: scrie-i un nume scurt, doar cu litere mici, cifre sau cratimă.

### B.2 — SLA: rășină fotopolimerizată (cheie: `sla`)

| Câmp | Răspunsul tău | De ce îl cerem |
| --- | --- | --- |
| Cheia procesului | `sla` (precompletat) | Numele tehnic scurt, după care recunoaște sistemul procesul. Nu îl schimba. |
| Denumire afișată (RO) | __________ | Numele care apare în formularul de ofertă, în română. |
| Denumire afișată (EN) | __________ | Același nume, pentru varianta de site în limba engleză. |
| Formate acceptate | [ ] STL [ ] OBJ [ ] 3MF | Bifează doar formatele pe care le accepți la acest proces. |
| Volumul de construcție (mm) | X ______ × Y ______ × Z ______ | Dimensiunea maximă, în milimetri, a piesei care încape pe mașină, pe fiecare axă. |
| Termen de livrare | ______ zile lucrătoare | Cât așteaptă clientul, în zile lucrătoare. |
| Tariful mașinii | ______ RON/oră | Costul unei ore de funcționare a mașinii. Sistemul îl transformă singur în tarif pe secundă. |
| Durata mașinii, la setările de referință | ______ secunde pentru 1 cm³ | Cât durează, în medie, un centimetru cub de piesă. Sistemul o înmulțește cu volumul măsurat din fișier. Dacă nu o știi exact, dă o valoare aproximativă și o verificăm împreună. |
| Umplere de referință | ______ % sau „nu se aplică” | Umplerea la care ai măsurat durata de mai sus. Fără ea, o piesă cu umplere aleasă de client nu poate fi prețuită automat. |
| Înălțime de strat de referință | ______ mm sau „nu se aplică” | Grosimea stratului la care ai măsurat durata de mai sus. La fel: fără ea, o piesă cu alt strat merge la un om. |
| Expunem umplerea (infill)? | [ ] nu [ ] da → între ______ și ______ % | Dacă bifezi „da”, clientul își alege singur umplerea piesei, în intervalul dat. |
| Expunem înălțimea stratului? | [ ] nu [ ] da → între ______ și ______ mm | La fel, pentru grosimea unui strat: un strat mai fin dă detalii mai bune, dar se imprimă mai lent. |

Materiale SLA:

| Cheie | Denumire afișată | Preț material (RON/kg) | Densitate (g/cm³) | Finisaje (separate prin virgulă) |
| --- | --- | --- | --- | --- |
| `rasina-standard` | __________ | ______ | ______ | __________ |
| `rasina-tare` | __________ | ______ | ______ | __________ |
| `rasina-elastic` | __________ | ______ | ______ | __________ |
| `rasina-turnata` | __________ | ______ | ______ | __________ |
| ______ | __________ | ______ | ______ | __________ |

- Prețul materialului este cel de pe factura furnizorului, pe kilogram. Densitatea ne ajută să transformăm prețul pe kilogram în preț pe centimetru cub; tu nu transformi nimic.
- Finisajele se scriu la fiecare material în parte, separate prin virgulă. Un finisaj aparține materialului: „lucios” pentru PLA nu este același lucru cu „lucios” pentru rășină.
- Pe ultimul rând poți adăuga un material al tău: scrie-i un nume scurt, doar cu litere mici, cifre sau cratimă.

### B.3 — SLS: sinterizare selectivă cu laser (cheie: `sls`)

| Câmp | Răspunsul tău | De ce îl cerem |
| --- | --- | --- |
| Cheia procesului | `sls` (precompletat) | Numele tehnic scurt, după care recunoaște sistemul procesul. Nu îl schimba. |
| Denumire afișată (RO) | __________ | Numele care apare în formularul de ofertă, în română. |
| Denumire afișată (EN) | __________ | Același nume, pentru varianta de site în limba engleză. |
| Formate acceptate | [ ] STL [ ] OBJ [ ] 3MF | Bifează doar formatele pe care le accepți la acest proces. |
| Volumul de construcție (mm) | X ______ × Y ______ × Z ______ | Dimensiunea maximă, în milimetri, a piesei care încape pe mașină, pe fiecare axă. |
| Termen de livrare | ______ zile lucrătoare | Cât așteaptă clientul, în zile lucrătoare. |
| Tariful mașinii | ______ RON/oră | Costul unei ore de funcționare a mașinii. Sistemul îl transformă singur în tarif pe secundă. |
| Durata mașinii, la setările de referință | ______ secunde pentru 1 cm³ | Cât durează, în medie, un centimetru cub de piesă. Sistemul o înmulțește cu volumul măsurat din fișier. Dacă nu o știi exact, dă o valoare aproximativă și o verificăm împreună. |
| Umplere de referință | ______ % sau „nu se aplică” | Umplerea la care ai măsurat durata de mai sus. Fără ea, o piesă cu umplere aleasă de client nu poate fi prețuită automat. |
| Înălțime de strat de referință | ______ mm sau „nu se aplică” | Grosimea stratului la care ai măsurat durata de mai sus. La fel: fără ea, o piesă cu alt strat merge la un om. |
| Expunem umplerea (infill)? | [ ] nu [ ] da → între ______ și ______ % | Dacă bifezi „da”, clientul își alege singur umplerea piesei, în intervalul dat. |
| Expunem înălțimea stratului? | [ ] nu [ ] da → între ______ și ______ mm | La fel, pentru grosimea unui strat: un strat mai fin dă detalii mai bune, dar se imprimă mai lent. |

Materiale SLS:

| Cheie | Denumire afișată | Preț material (RON/kg) | Densitate (g/cm³) | Finisaje (separate prin virgulă) |
| --- | --- | --- | --- | --- |
| `pa12` | __________ | ______ | ______ | __________ |
| `tpu-sls` | __________ | ______ | ______ | __________ |
| `pa11` | __________ | ______ | ______ | __________ |
| `pa6` | __________ | ______ | ______ | __________ |
| ______ | __________ | ______ | ______ | __________ |

- Prețul materialului este cel de pe factura furnizorului, pe kilogram. Densitatea ne ajută să transformăm prețul pe kilogram în preț pe centimetru cub; tu nu transformi nimic.
- Finisajele se scriu la fiecare material în parte, separate prin virgulă. Un finisaj aparține materialului: „lucios” pentru PLA nu este același lucru cu „lucios” pentru rășină.
- Pe ultimul rând poți adăuga un material al tău: scrie-i un nume scurt, doar cu litere mici, cifre sau cratimă.

## Partea C — Cum se calculează prețul (informativ)

Nu completezi nimic aici. Vrem doar să știi cum sunt folosite cifrele tale.

- Volumul piesei se măsoară din fișier și se transformă în centimetri cubi: volumul în cm³ = volumul în mm³ ÷ 1000.
- Timpul mașinii, în secunde, este estimat de sistem pe baza duratei de referință pe care ai scris-o mai sus: volumul piesei × durata pentru 1 cm³. Dacă expui umplerea sau înălțimea stratului și clientul alege altă valoare, timpul se ajustează proporțional. Nu este calculat niciodată în browserul clientului.
- Materiale, per piesă = rotunjit în sus (volumul în cm³ × prețul materialului pe cm³).
- Mașină, per piesă = rotunjit în sus (timpul mașinii în secunde × tariful mașinii pe secundă).
- Costul piesei = materiale + mașină + post-procesare.
- Prețul piesei = rotunjit în sus (costul piesei × (100 + adaos) ÷ 100). Cu un adaos de 30 %, prețul piesei este costul piesei înmulțit cu 1,3.
- Prețul total = setup + prețul piesei × cantitate. Setup-ul se adaugă o singură dată per comandă.
- Dacă prețul total iese sub taxa minimă, se folosește taxa minimă.

„Rotunjit în sus” înseamnă: prima valoare întreagă, mai mare sau egală cu rezultatul.

Nu trebuie să transformi nimic. Sistemul transformă singur tariful mașinii din RON/oră în RON/secundă și prețul materialului din RON/kg în RON/cm³ (folosind densitatea). Tu completezi doar cele două cifre pe care le știi: tariful pe oră și prețul pe kilogram.

**Un exemplu, cu locuri goale pentru cifrele tale:**

1. Piesa are volumul de ______ cm³, iar materialul costă ______ RON/cm³.
   Materiale = ______ cm³ × ______ RON/cm³ = ______ RON.
2. Mașina rulează ______ secunde, la tarif de ______ RON/secundă.
   Mașină = ______ secunde × ______ RON/secundă = ______ RON.
3. Costul piesei = materiale + mașină + post-procesare de ______ RON = ______ RON.
4. Prețul piesei = costul piesei × (100 + adaos de ______ %) ÷ 100 = ______ RON.
5. Prețul total = setup de ______ RON + prețul piesei × ______ piese = ______ RON, dar nu mai puțin de taxa minimă de ______ RON.

## Partea D — Prețuri de catalog (opțional)

Completează doar dacă vrei prețuri fixe pe produsele din vitrină. Dacă lași un preț gol, produsul rămâne „Preț la cerere”.

| Produs | Cheie | Preț RON (cu TVA) |
| --- | --- | --- |
| Portretul | `the-portrait` | ______ |
| Vaza Mobius | `mobius-vase` | ______ |
| Lampa Halo | `halo-lamp` | ______ |
| Ghiveciul Terra | `terra-planter` | ______ |
| Sistemul de birou Orbit | `orbit-desk-system` | ______ |
| Inelul Aster | `aster-ring` | ______ |
| Setul de joc de masă Kite | `kite-tabletop-set` | ______ |
| Modelul arhitectural Echo | `echo-architectural-model` | ______ |
| Cadrul de dronă Pulse | `pulse-drone-frame` | ______ |
| Companion Nr. 4 | `companion-no-4` | ______ |
| Suportul de telefon Atelier | `atelier-phone-dock` | ______ |
| Butonul de schimbător Marlowe | `marlowe-shift-knob` | ______ |
| Ornamentul de tort Arc | `arc-topper` | ______ |
| Modelul de studiu dental Arch | `arch-dental-study` | ______ |

Cheia este numele tehnic al produsului pe site. O păstrăm exact așa, ca prețul să ajungă la produsul potrivit.

## Partea E — Prețuri de portret (opțional)

Prețurile pentru portretul sculptat din fotografii. „Prețul de bază” este prețul afișat pentru dimensiunea respectivă, cu TVA inclus.

| Dimensiune | Preț de bază (RON) | Finisaje disponibile | Plintă / soclu (RON) | Termen de livrare (zile lucrătoare) |
| --- | --- | --- | --- | --- |
| 18 cm | ______ | __________ | ______ | ______ |
| 24 cm | ______ | __________ | ______ | ______ |
| 32 cm | ______ | __________ | ______ | ______ |

- Finisajele disponibile se scriu separate prin virgulă.
- La plintă: dacă este inclusă în prețul de bază, scrie „inclus”.

**Avans la comandă:** propunem 30 % din preț.

[ ] Confirm 30 % — [ ] Alt procent: ______ %

Avansul este partea din preț pe care o plătește clientul când confirmă comanda. Pe site, avansul se cere abia după ce clientul a ales dimensiunea și finisajul.

## Cum trimitem documentul înapoi

Completează-l cu mâna, pe hârtie, sau în orice editor de text și trimite-ne fișierul înapoi pe ce cale îți este la îndemână. Poți să îl trimiți și parțial completat: restul îl stabilim împreună. Unde nu cunoști un număr, scrie „?” — revenim noi asupra lui, cu o discuție scurtă.
