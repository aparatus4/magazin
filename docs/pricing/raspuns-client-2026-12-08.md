# FORMA — ce am primit și ce mai lipsește

Documentul de prețuri s-a întors completat parțial. Nu s-a pierdut nimic din ce ai scris: mai jos este tot ce am citit, ca să poți verifica, apoi lista scurtă a ceea ce ne mai trebuie ca site-ul să calculeze singur prețul. Unde nu ai răspuns, am lăsat gol — nu am presupus nimic.

## 1. Ce am înregistrat

| Regulă | Valoarea ta |
| :---- | :---- |
| Adaos comercial peste cost | 100 % |
| Taxa minimă per comandă | 50 RON |
| Taxa de pregătire (setup), o dată per comandă | 0 RON |
| Post-procesare, per piesă | FDM 1 RON, SLA 5 RON |
| Prețurile afișate includ TVA | confirmat |
| Reduceri pe cantități | 2–9 piese 10 %, 10–24 piese 15 %, 25–49 piese 20 %, 50–100 piese 25 % |

| Proces | Ce ai scris |
| :---- | :---- |
| FDM — depunere de fir topit | formate STL, OBJ, 3MF; 340 × 340 × 340 mm; 7 zile lucrătoare; 2 RON/oră |
| FDM — materiale | PLA 50 RON/kg (1,24 g/cm³), PETG 50 (1,27), ABS 70 (1,04–1,07), TPU 70 (1,20–1,22) |
| SLA — Printare cu Rasina (Fara dungi) | formate STL, OBJ, 3MF; 300 × 300 × 180 mm; 10 zile lucrătoare; 3 RON/oră; umplerea și înălțimea stratului nu se expun |
| SLA — materiale | rășină standard 70 RON/kg (1,20), rășină tare 150 (1,20), rășină ABS-like v2 80 (1,20) |
| SLS | nu este oferit — partea B.3 nu s-a întors, o citim ca „nu oferim” |

Nu am presupus nimic despre prețurile de catalog (partea D) și nici despre prețurile de portret (partea E): ambele părți lipsesc din documentul primit. Dacă le-ai sărit intenționat, spune-ne și rămân deschise; dacă s-au pierdut la salvare, le trimitem din nou.

## 2. Ce mai lipsește — șase lucruri

1. **Data de la care se aplică prețurile.** Cea mai simplă variantă: ziua în care site-ul devine public. Fără ea, lista nu poate intra în vigoare.
2. **Cât durează o piesă, pe centimetru cub.** Rândul acesta lipsește din documentul primit (la ambele procese), iar fără el site-ul nu poate estima timpul de mașină — deci nici prețul. Nu cere un calcul: îl scoți din slicer.
   - Taie un cub de 20 × 20 × 20 mm (= 8 cm³) la setările tale obișnuite, în slicerul pe care îl folosești.
   - Citește timpul estimat de imprimare (nu timpul real, cel afișat de slicer).
   - Împarte minutele la 8 și înmulțește cu 60 → secunde pentru 1 cm³. Exemplu: cubul iese în 12 minute → 12 ÷ 8 = 1,5 min/cm³ → 90 secunde/cm³.
   - La fel pentru rășină, în slicerul ei. Dacă nu ai un cub, merge orice piesă de care știi volumul și timpul estimat.
3. **Finisaje, pe fiecare material.** Coloana „Finisaje” a rămas goală la toate cele șapte materiale. Fie scrii ce finisaje oferi (separate prin virgulă: de exemplu „brut, șlefuit, vopsit”), fie scrii „nu oferim finisaje” și atunci clientul nu alege niciun finisaj.
4. **O singură densitate pentru ABS și TPU.** Ai scris intervale (1,04–1,07 și 1,20–1,22); sistemul are nevoie de un singur număr. Ia-l de pe fișa rolei pe care o cumperi de obicei.
5. **Denumirile care lipsesc.** Numele în engleză pentru FDM, și denumirile afișate pentru cele trei rășini (toate trei sunt goale). Numele apare pe formularul de ofertă, în pagina în care clientul alege materialul.
6. **FDM: expui umplerea și înălțimea stratului?** La FDM nu ai bifat nici „nu”, nici „da” (la SLA ai bifat „nu” la amândouă, am înțeles). Dacă le expui, îmi trebuie și intervalul (de exemplu 10–100 % umplere, 0,12–0,28 mm strat).

## 3. Două lucruri pe care cifrele tale le cer, iar sistemul nu le are încă

Le facem noi, nu ne trebuie răspuns de la tine — le spunem ca să știi de ce nimic nu e încă live:

- **Post-procesarea depinde de proces** (1 RON la FDM, 5 RON la SLA), dar motorul are azi o singură valoare pentru toate procesele. Trebuie extins.
- **Reducerile pe cantități** pe care le-ai confirmat nu există deloc în motor. Trebuie adăugate.

## 4. Ce iese din cifrele tale, ca verificare

- PLA costă 6,2 bani/cm³ (50 RON/kg × 1,24). Cu adaos 100 %, prețul materialului este 12,4 bani/cm³.
- Taxa minimă de 50 RON prinde aproape toate piesele mici. Cu un timp de imprimare de 90 secunde/cm³ (cubul de 20 mm în 12 minute, adică ce am presupus mai sus ca exemplu), o singură piesă de PLA costă 50 RON până pe la ~210 cm³; abia peste asta prețul urcă: 400 cm³ → cost ~45,80 RON, preț ~91,60 RON; 1.000 cm³ → cost ~113 RON, preț ~226 RON.
- Cifra aceea de 90 secunde/cm³ este **exemplul nostru**, nu a ta. Ea mută mult prețul: la 30 secunde/cm³, o piesă de 400 cm³ ajunge la ~65 RON; la 150 secunde/cm³, la ~118 RON. De asta întrebarea 2 contează cel mai mult.
- Întrebarea care urmează: dacă în cei 2 RON/oră intră doar mașina (curent, uzură) și nu și munca ta, atunci adaosul de 100 % se aplică doar pe material și curent. Merită confirmat, pentru că de el depinde dacă prețurile afișate îți lasă marjă.

Răspunde pe scurt, chiar și parțial, cum ai făcut și acum: unde nu știi, scrie „?” și revenim.
