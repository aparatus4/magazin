# FORMA — Chestionar de prețuri pentru imprimarea la cerere

Acest document este lista de prețuri pentru motorul de oferte automate al site-ului. Motorul prețuiește pe loc fișierele STL, OBJ și 3MF trimise de clienți pentru imprimarea la cerere. Până când lista nu este completă, fiecare fișier valid ajunge la o persoană din atelier, iar pe site nu se afișează niciun preț.

Totul se completează în lei (RON). Prețurile arătate clienților includ întotdeauna TVA; euro este doar orientativ.

**Cum se completează:**

- Unde vezi o linie — \_\_\_\_\_\_\_\_\_\_ — scrie cifra ta.  
- Unde vezi \[ \], bifează căsuța.  
- Fiecare rând are o scurtă explicație: de ce îl cerem.  
- Dacă nu cunoști un număr, scrie „?”.

Necesare pentru pornire: părțile A și B. Opționale: A.1, D și E. Partea C este doar informativă; nu se completează nimic în ea.

## Partea A — Reguli generale

| Câmp | Răspunsul tău | De ce îl cerem |
| :---- | :---- | :---- |
| Data de la care se aplică prețurile | \_\_\_\_\_\_\_\_\_\_ | Fixăm ziua de la care lista devine valabilă pe site. |
| Versiunea listei de prețuri | `v1` (o stabilim noi) | Precompletat de echipa care se ocupă de site. Nu îl schimba. |
| Adaos comercial dorit, peste costul de producție | 100% | Cât adaugi peste costuri. Scrie doar adaosul, nu coeficientul: 30 înseamnă cost \+ 30 %. Se acceptă valori între 0 % (vinzi la cost) și 900 %. Formula exactă este în Partea C. |
| Taxa minimă per comandă | 50 RON | Prețul unei comenzi nu coboară sub această valoare. |
| Taxa de pregătire (setup), o dată per comandă | 0 RON | Se adaugă o singură dată, indiferent de câte piese are comanda. |
| Cost de post-procesare / finisare, per piesă | pentru FDM 1 RON  pentru SLA 5 RON&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Curățarea și finisarea fiecărei piese, incluse în prețul afișat. |
| Prețurile afișate includ TVA | \[x\] Confirm | Clientul vede mereu prețul final, cu TVA inclus. Nu afișăm prețuri fără TVA. |

Partea A.1 — Reduceri pe cantități (opțional)

Completează doar dacă vrei să încurajezi comenzile mai mari. Clientul care comandă mai multe piese plătește mai puțin pe piesă.

| Cantitate comandată | Reducere |
| :---- | :---- |
| 2–9 piese | 10 % |
| 10–24 piese | 15 % |
| 25–49 piese | 20 % |
| 50–100 piese | 25 % |

\[ \] Nu aplicăm reduceri pe cantități.

## Partea B — Procese de imprimare

Completează doar procesele pe care le oferi în atelier; pe celelalte lasă-le goale. Fiecare proces are două tabele: datele procesului și materialele lui.

### B.1 — FDM: depunere de fir topit (cheie: `fdm`)

| Câmp | Răspunsul tău | De ce îl cerem |
| :---- | :---- | :---- |
| Cheia procesului | `fdm` (precompletat) | Numele tehnic scurt, după care recunoaște sistemul procesul. Nu îl schimba. |
| Denumire afișată (RO) | depunere de fir topit | Numele care apare în formularul de ofertă, în română. |
| Denumire afișată (EN) | \_\_\_\_\_\_\_\_\_\_ | Același nume, pentru varianta de site în limba engleză. |
| Formate acceptate | \[x\] STL \[x\] OBJ \[x\] 3MF | Bifează doar formatele pe care le accepți la acest proces. |
| Volumul de construcție (mm) | X340× Y 340 × Z 340 | Dimensiunea maximă, în milimetri, a piesei care încape pe mașină, pe fiecare axă. |
| Termen de livrare | 7 zile lucrătoare | Cât așteaptă clientul, în zile lucrătoare. |
| Tariful mașinii | 2 RON/oră | Costul unei ore de funcționare a mașinii. Sistemul îl transformă singur în tarif pe secundă. |
| Expunem umplerea (infill)? | \[ \] nu \[ \] da → între \_\_\_\_\_\_ și \_\_\_\_\_\_ % | Dacă bifezi „da”, clientul își alege singur umplerea piesei, în intervalul dat. |
| Expunem înălțimea stratului? | \[ \] nu \[ \] da → între \_\_\_\_\_\_ și \_\_\_\_\_\_ mm | La fel, pentru grosimea unui strat: un strat mai fin dă detalii mai bune, dar se imprimă mai lent. |

Materiale FDM:

| Cheie | Denumire afișată | Preț material (RON/kg) | Densitate (g/cm³) | Finisaje (separate prin virgulă) |
| :---- | :---- | :---- | :---- | :---- |
| `pla` | Polylactic Acid (Printare prin filament) | 50 | &nbsp;&nbsp;1,24 g/cm³ | \_\_\_\_\_\_\_\_\_\_ |
| `petg` | Polyethylene Terephthalate Glycol (Printare prin Filament) | 50 | 1,27 g/cm³&nbsp; | \_\_\_\_\_\_\_\_\_\_ |
| `abs` | Acrylonitrile Butadiene Styrene   (Printare prin Filament) | 70 | 1,04 – 1,07 g/cm³&nbsp; | \_\_\_\_\_\_\_\_\_\_ |
| `tpu` | Thermoplastic Polyurethane (Printare prin Filament) | 70 | 1,20 – 1,22 g/cm³&nbsp; | \_\_\_\_\_\_\_\_\_\_ |
| \_\_\_\_\_\_ | \_\_\_\_\_\_\_\_\_\_ | \_\_\_\_\_\_ | \_\_\_\_\_\_ | \_\_\_\_\_\_\_\_\_\_ |

Prețul materialului este cel de pe factura furnizorului, pe kilogram. Densitatea ne ajută să transformăm prețul pe kilogram în preț pe centimetru cub; tu nu transformi nimic.

- Finisajele se scriu la fiecare material în parte, separate prin virgulă. Un finisaj aparține materialului: „lucios” pentru PLA nu este același lucru cu „lucios” pentru rășină.  
- Pe ultimul rând poți adăuga un material al tău: scrie-i un nume scurt, doar cu litere mici, cifre sau cratimă.

### B.2 — SLA: rășină fotopolimerizată (cheie: `sla`)

| Câmp | Răspunsul tău | De ce îl cerem |
| :---- | :---- | :---- |
| Cheia procesului | `sla` (precompletat) | Numele tehnic scurt, după care recunoaște sistemul procesul. Nu îl schimba. |
| Denumire afișată (RO) | Printare cu Rasina (Fara dungi) | Numele care apare în formularul de ofertă, în română. |
| Denumire afișată (EN) | Printing with resin without visible lanes | Același nume, pentru varianta de site în limba engleză. |
| Formate acceptate | \[x\] STL \[x\] OBJ \[x\] 3MF | Bifează doar formatele pe care le accepți la acest proces. |
| Volumul de construcție (mm) | X 300× Y 300× Z 180&nbsp; | Dimensiunea maximă, în milimetri, a piesei care încape pe mașină, pe fiecare axă. |
| Termen de livrare | 10 zile lucrătoare | Cât așteaptă clientul, în zile lucrătoare. |
| Tariful mașinii | 3 RON/oră | Costul unei ore de funcționare a mașinii. Sistemul îl transformă singur în tarif pe secundă. |
| Expunem umplerea (infill)? | \[x\] nu \[ \] da → între \_\_\_\_\_\_ și \_\_\_\_\_\_ % | Dacă bifezi „da”, clientul își alege singur umplerea piesei, în intervalul dat. |
| Expunem înălțimea stratului? | \[x\] nu \[ \] da → între \_\_\_\_\_\_ și \_\_\_\_\_\_ mm | La fel, pentru grosimea unui strat: un strat mai fin dă detalii mai bune, dar se imprimă mai lent. |

Materiale SLA:

| Cheie | Denumire afișată | Preț material (RON/kg) | Densitate (g/cm³) | Finisaje (separate prin virgulă) |
| :---- | :---- | :---- | :---- | :---- |
| `rasina-standard` | \_\_\_\_\_\_\_\_\_\_ | 70 | 1,20 g/cm³&nbsp; | \_\_\_\_\_\_\_\_\_\_ |
| `rasina-tare` | \_\_\_\_\_\_\_\_\_\_ | 150&nbsp; | 1,20 g/cm³ | \_\_\_\_\_\_\_\_\_\_ |
| rasina-abs-like v2 | \_\_\_\_\_\_\_\_\_\_ | 80 | 1,20 g/cm³&nbsp; | \_\_\_\_\_\_\_\_\_\_ |
|  | \_\_\_\_\_\_\_\_\_\_ | \_\_\_\_\_\_ | \_\_\_\_\_\_ | \_\_\_\_\_\_\_\_\_\_ |
| \_\_\_\_\_\_ | \_\_\_\_\_\_\_\_\_\_ | \_\_\_\_\_\_ | \_\_\_\_\_\_ | \_\_\_\_\_\_\_\_\_\_ |

Prețul materialului este cel de pe factura furnizorului, pe kilogram. Densitatea ne ajută să transformăm prețul pe kilogram în preț pe centimetru cub; tu nu transformi nimic.

- Finisajele se scriu la fiecare material în parte, separate prin virgulă. Un finisaj aparține materialului: „lucios” pentru PLA nu este același lucru cu „lucios” pentru rășină.  
- Pe ultimul rând poți adăuga un material al tău: scrie-i un nume scurt, doar cu litere mici, cifre sau Partea C — Cum se calculează prețul (informativ)

Nu completezi nimic aici. Vrem doar să știi cum sunt folosite cifrele tale.

- Volumul piesei se măsoară din fișier și se transformă în centimetri cubi: volumul în cm³ \= volumul în mm³ ÷ 1000\.  
- Timpul mașinii, în secunde, este estimat de sistem pe baza cheii procesului. Nu este calculat niciodată în browserul clientului.  
- Materiale, per piesă \= rotunjit în sus (volumul în cm³ × prețul materialului pe cm³).  
- Mașină, per piesă \= rotunjit în sus (timpul mașinii în secunde × tariful mașinii pe secundă).  
- Costul piesei \= materiale \+ mașină \+ post-procesare.  
- Prețul piesei \= rotunjit în sus (costul piesei × (100 \+ adaos) ÷ 100). Cu un adaos de 30 %, prețul piesei este costul piesei înmulțit cu 1,3.  
- Prețul total \= setup \+ prețul piesei × cantitate. Setup-ul se adaugă o singură dată per comandă.  
- Dacă prețul total iese sub taxa minimă, se folosește taxa minimă.

„Rotunjit în sus” înseamnă: prima valoare întreagă, mai mare sau egală cu rezultatul.

Nu trebuie să transformi nimic. Sistemul transformă singur tariful mașinii din RON/oră în RON/secundă și prețul materialului din RON/kg în RON/cm³ (folosind densitatea). Tu completezi doar cele două cifre pe care le știi: tariful pe oră și prețul pe kilogram.

**Un exemplu, cu locuri goale pentru cifrele tale:**

1. Piesa are volumul de \_\_\_\_\_\_ cm³, iar materialul costă \_\_\_\_\_\_ RON/cm³. Materiale \= \_\_\_\_\_\_ cm³ × \_\_\_\_\_\_ RON/cm³ \= \_\_\_\_\_\_ RON.  
2. Mașina rulează \_\_\_\_\_\_ secunde, la tarif de \_\_\_\_\_\_ RON/secundă. Mașină \= \_\_\_\_\_\_ secunde × \_\_\_\_\_\_ RON/secundă \= \_\_\_\_\_\_ RON.  
3. Costul piesei \= materiale \+ mașină \+ post-procesare de \_\_\_\_\_\_ RON \= \_\_\_\_\_\_ RON.  
4. Prețul piesei \= costul piesei × (100 \+ adaos de \_\_\_\_\_\_ %) ÷ 100 \= \_\_\_\_\_\_ RON.  
5. Prețul total \= setup de \_\_\_\_\_\_ RON \+ prețul piesei × \_\_\_\_\_\_ piese \= \_\_\_\_\_\_ RON, dar nu mai puțin de taxa minimă de \_\_\_\_\_\_ RON.

Cheia este numele tehnic al produsului pe site. O păstrăm exact așa, ca prețul să ajungă la produsul potrivit.

## Cum trimitem documentul înapoi

Completează-l cu mâna, pe hârtie, sau în orice editor de text și trimite-ne fișierul înapoi pe ce cale îți este la îndemână. Poți să îl trimiți și parțial completat: restul îl stabilim împreună. Unde nu cunoști un număr, scrie „?” — revenim noi asupra lui, cu o discuție scurtă.