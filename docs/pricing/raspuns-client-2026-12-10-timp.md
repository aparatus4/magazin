# FORMA — cum am calculat timpul, și ce am corectat după aprobarea ta

## 1. Cum am calculat timpul

Am avut un singur punct: cubul de 20 × 20 × 20 mm tăiat de tine, în 8 minute 51 secunde. L-am împărțit la volumul lui:

**531 secunde ÷ 8 cm³ = 66,4 secunde pentru fiecare cm³.**

De aici, timpul oricărei piese este volumul ei × 66,4. Nu e o medie și nu e o estimare de la producător — este o regulă de trei dintr-o singură măsurătoare, iar asta e exact slăbiciunea ei.

## 2. De ce cifrele tale arată altfel

Cele trei măsurători ale tale, împărțite la volumele lor, dau trei viteze diferite:

| Piesa | Timp | Volum | Rezultă |
| :---- | :---- | :---- | :---- |
| cub 20 mm | 8 min 51 s | 8 cm³ | **66,4 s/cm³** (54 cm³/oră) |
| piesa de 250 cm³ | 1 h 38 min | 250 cm³ | **23,5 s/cm³** (153 cm³/oră) |
| cub 100 × 100 × 100 mm | 3 h | 1.000 cm³ | **10,8 s/cm³** (333 cm³/oră) |

Aceeași mașină nu devine de șase ori mai rapidă doar pentru că piesa e mai mare. Diferența are două explicații obișnuite, și amândouă se văd în slicer:

- **Setări diferite.** Un cub de 10 cm tăiat la 0,28 mm strat și 10 % umplere iese de câteva ori mai repede decât un cub de 2 cm tăiat la 0,16 mm cu pereți groși. Cubul mic are aproape numai pereți; cubul mare e în cea mai mare parte interior, iar interiorul se tipărește repede.
- **Raportul dintre suprafață și volum.** La 2 cm, suprafața e mare față de volum; la 10 cm, invers. Timpul nu crește exact proporțional cu volumul, iar modelul nostru presupune că o face.

## 3. Ce înseamnă asta pentru preț

Aceeași piesă de 400 cm³ din PLA, cu adaos 100 % și taxa minimă 50 RON, calculată cu fiecare dintre cele trei viteze:

| Folosind măsurătoarea de la | Timp de mașină | Cost | Preț |
| :---- | :---- | :---- | :---- |
| 8 cm³ (66,4 s/cm³) | 7,4 h — 14,75 RON | 39,55 RON | **79,10 RON** |
| 250 cm³ (23,5 s/cm³) | 2,6 h — 5,23 RON | 30,03 RON | **60,06 RON** |
| 1.000 cm³ (10,8 s/cm³) | 1,2 h — 2,40 RON | 27,20 RON | **54,40 RON** |

Tabelul pe care l-ai aprobat folosește **66,4**, adică cea mai scumpă dintre cele trei. Dacă profilul cu care prinzi comenzile seamănă cu cel de la cubul de 1.000 cm³, aceeași piesă ar trebui să coste 54,40 RON, nu 79,10 — o diferență de aproape 45 % pe piesele mari. De aceea întrebarea ta e importantă și de aceea nu vreau să ghicesc: un coeficient greșit nu se vede pe piesele mici (taxa minimă le acoperă), se vede exact pe cele mari, unde contează.

## 4. Ce-mi trebuie ca să aleg coeficientul corect — două răspunsuri

1. **La ce setări ai tăiat fiecare dintre cele trei piese?** Înălțimea stratului și umplerea — pentru fiecare în parte. Dacă una a fost la 0,28 mm și alta la 0,16, diferența e explicată și știu ce să folosesc.
2. **Care e profilul cu care prinzi o comandă obișnuită?** Strat și umplere. Coeficientul din listă va fi cel al profilului pe care îl folosești la comenzile reale, nu cel al unui cub de test.

Cu aceste două răspunsuri, coeficientul se poate potrivi și pe piesele mari, și pe cele mici.

## 5. Ce am corectat din aprobarea ta

- **Rășini și prețuri noi:** Standard 70 RON/kg, Tare 170, ABS-like 75, High Clear 170. High Clear e material nou, îl adaug.
- **Stratul la rășină:** 0,05 mm — notat ca referință pentru timpul de rășină.
- **Post-procesarea:** 5 RON fix o piesă, cum ai ales. La FDM rămâne cum ai spus: fără cost de procesare.
- **Umplerea la FDM:** 10–100 % e bună ca interval, dar o expun în formular **după** ce știu umplerea la care ai măsurat cubul. Motorul are nevoie de un punct de referință ca să poată calcula; fără el, orice ofertă în care clientul alege umplerea ar fi refuzată și ar ajunge la tine.
- **Denumirile:** folosesc numele tale — Standard, Tare, ABS-like, High Clear — și, unde ajută la căutare pe site, denumirea tehnică lângă ele.
- **Partea D și partea E:** rămân deschise, cum am spus. Nu blochează imprimarea la cerere.

## 6. Despre aprobarea de azi

Am notat aprobarea, dar lista nu e finală până la coeficientul de timp: el schimbă prețurile pieselor mari, adică exact rândurile pe care merită să le revezi. Restul listei — materiale, adaos, minim, reduceri, rășini — rămâne cum ai aprobat.

Aprobat: ____________________________________  Data: ____________________

Observații: ____________________________________________________________________
