# FORMA — măsurători de timp pe Bambu Lab P2S

Cinci piese mici, imprimate separat, ca să scoatem coeficientul de timp din
măsurători reale în loc de regula de trei dintr-un singur cub.

## 1. De ce nu un G-code gata făcut

Ai cerut un G-code. Nu îl dau, și motivul e tehnic, nu comoditate: timpul de
imprimare nu vine din G-code, ci din **felie** — același model, alt profil de
filament (flow, presiune, viteză volumetrică) dă alt timp, cu zeci de procente
diferență. Un G-code făcut de mine ar măsura mașina cu setările mele, nu cu
calibrarea ta de filament, iar coeficientul care intră în listă trebuie să fie al
comenzilor tale. Deci îți dau geometria (STL) + un profil pe care **nu trebuie să
modifici nimic** + o filă de măsurători. Dacă vrei totuși varianta „nu ating nimic,
dă-mi fișierul": îți fac un proiect `.3mf` feliat dinainte, dar atunci timpii sunt
ai profilului implicit Bambu, nu ai filamentului tău calibrat — spune-mi și îl fac.

## 2. Setările: nu schimbi nimic

- **Proces:** `0.16 mm Standard @BBL P2S`. Ce înseamnă, ca să știi ce măsurăm:
  strat **0,16 mm**, **2 pereți**, **15 % umplere grid**, 6 straturi plin sus /
  4 jos, fără suport, fără brim, fără ironing, perete exterior 200 mm/s, interior
  300 mm/s, accelerație 10.000 mm/s².
- **Filament:** PLA, profilul pe care îl folosești la comenzi, **neatins**.
- **Placă:** PEI texturat, cum o ai.
- **Același filament de la prima la ultima piesă.** Calibrarea de flow a
  filamentului intră în timp; două role diferite = două măsurători care nu se pot
  pune în aceeași ecuație.

Dacă profilul cu care prinzi comenzile reale **nu** e acesta (de exemplu 0,20 mm
sau 0,28 mm), spune-mi care e: refacem seria pe el. Coeficientul e valabil doar
în interiorul unui profil.

## 3. Piesele, și ce izolează fiecare

| fișier | ce măsoară | volum | suprafață | muchii |
| :---- | :---- | ---: | ---: | ---: |
| `stl/bench-1-cub-20mm.stl` | cub plin 20 mm — punctul de referință, aceeași piesă ca măsurătoarea ta de 8 min 51 s | 8,00 cm³ | 24,0 cm² | 20 mm |
| `stl/bench-2-cub-50mm.stl` | cub plin 50 mm — regimul mijlociu | 125,00 cm³ | 150,0 cm² | 50 mm |
| `stl/bench-3-cub-80mm.stl` | cub plin 80 mm — regimul pieselor mari, cel care a ieșit 10,8 s/cm³ la tine | 512,00 cm³ | 384,0 cm² | 80 mm |
| `stl/bench-4-detaliu-40x40x70.stl` | coloană curbă și răsucită 70 mm — suprafață dominantă, ca la figurine și obiecte mici | 19,15 cm³ | 51,1 cm² | 26 × 26 × 70 mm |
| `stl/bench-5-gol-50mm-perete-1.5mm.stl` | cub gol 50 mm cu perete de 1,5 mm — regimul ușor: vaze, litofanii, carcase | 21,18 cm³ | 282,5 cm² | 50 mm |

Cele trei cuburi fac diferența: un cub are volumul `s³` și suprafața `6s²`, deci
timpul lui pe cm³ **scade** pe măsură ce cubul crește. Exact asta a produs
66,4 / 23,5 / 10,8 s/cm³ din aceeași mașină. Cu trei cuburi de mărimi diferite,
cele două constante se despart; piesa 4 și piesa 5 verifică deducerea pe forme
care nu sunt cuburi — una aproape numai suprafață, una aproape numai pereți.

Toate cele cinci STL-uri sunt generate din ecuații
(`scripts/print-benchmark/generate_benchmark.py`), sunt închise, au orientarea
corectă a fețelor și volumul verificat față de formula lor — nu sunt descărcate
și nu sunt desenate de mână.

## 4. Ce notezi, pentru fiecare piesă

1. **timpul estimat de Bambu Studio** după felie (minute);
2. **timpul real** de la imprimantă — ecranul de la final, sau Bambu Handy, sau
   Studio; de la start până scoate piesa;
3. **filamentul**, în grame, dacă îl arată.

Le scrii în `fisa-masuratori.csv` (are deja volumul și suprafața completate) sau
mi le dai în chat, în ordinea pieselor. Nu trebuie să fie toate cinci: cu trei
măsurători se poate face ajustarea, cu cinci se poate și verifica.

## 5. Ordinea de imprimare

Întâi cele mici — dacă aderența sau primele straturi fac probleme, le prinzi pe o
piesă de câteva minute, nu pe cea lungă. Cubul de 80 mm e singurul care trece de
câteva ore: îl lași peste noapte, e și cel care apără cel mai bine prețul pieselor
mari. Fără suport, fără brim, fără lipici dacă nu folosești de obicei.

## 6. Ce fac cu numerele

Timpul are doi termeni, nu unul:

```
T = a · V + b · A
    │       └ suprafața (pereți + piele sus/jos), în cm²
    └ volumul (interiorul), în cm³
```

`scripts/print-benchmark/fit.py` potrivește `a` și `b` pe măsurătorile tale,
spune cât de departe e fiecare piesă de model, și compară cu coeficientul din
lista aprobată (66,375 s/cm³) ca să se vadă în minute și în procente unde greșește
azi. Rezultatul scrie `estimator-fit.json`, iar eu îl traduc în lista de prețuri.

O consecință pe care trebuie să o știi dinainte: motorul de preț are acum un
singur coeficient și primește doar volumul. Ca să folosească `a` și `b` are
nevoie de suprafață în snapshot — o schimbare de contract, nu doar de număr. Dacă
datele arată că termenul de suprafață nu merită (adică `b` iese aproape zero),
rămâne un singur coeficient și nu schimbăm nimic în cod.

## 7. Ce nu poate spune acest set

- **Un singur profil.** La 0,20 mm sau 0,28 mm timpii sunt alți; seria se reface
  sau se scalează, dar scalarea e o presupunere până o măsori.
- **Un singur filament.** PETG, ABS și TPU au altă viteză volumetrică.
- **Rășina nu are legătură cu asta** — acolo timpul ține de înălțime, nu de volum.
- **Nu măsoară finisajul.** Post-procesarea rămâne 5 RON fix, cum ai aprobat.
