# FORMA — prețurile, runda a doua

Am citit răspunsurile. Aproape tot ce lipsea s-a rezolvat; au rămas patru lucruri, iar unul dintre ele se contrazice cu documentul inițial. Mai jos este ce am înțeles, ce prețuri ies din cifrele tale și ce ne mai trebuie.

## 1. Ce am înțeles din răspunsuri

| Ce ai scris | Cum l-am folosit |
| :---- | :---- |
| Cub de 20 × 20 × 20 mm în 8 minute 51 secunde | 66,4 secunde pe cm³ (531 secunde ÷ 8 cm³). Am presupus că măsurătoarea e la FDM — la rășină ne mai trebuie una. |
| Finisaje: vopsit, șlefuit, brut | Le-am pus pe toate cele șapte materiale, fiind un singur răspuns. Dacă vreun material nu are unul dintre ele, spune care. |
| ABS 1,04; TPU 1,20; PETG 1,25 | Am luat densitățile acestea (PETG s-a schimbat de la 1,27 la 1,25). |
| Strat 0,16 mm | L-am tratat ca stratul la care imprimi tu, nu ca o alegere a clientului: formularul nu îl întreabă. |
| Umplere | Fără răspuns, deci nu apare în formular. Dacă vrei să o aleagă clientul, îmi trebuie intervalul. |
| Munca se taxează după complexitate | Corect, și așa e construit: la o piesă complicată un om din atelier poate ajusta oferta înainte să plece la client. Motorul nu inventează un tarif de complexitate. |

## 2. Ce prețuri ies din cifrele tale

Cu 66,4 secunde/cm³, 2 RON/oră, adaos 100 % și taxa minimă de 50 RON, o singură piesă FDM:

| Volum | PLA | PETG | ABS | TPU |
| :---- | :---- | :---- | :---- | :---- |
| 8 cm³ (cubul tău) | 50,00 | 50,00 | 50,00 | 50,00 |
| 100 cm³ | 50,00 | 50,00 | 50,00 | 50,00 |
| 200 cm³ | 50,00 | 50,00 | 50,00 | 50,00 |
| 400 cm³ | 79,10 | 79,50 | 87,74 | 96,70 |
| 1.000 cm³ | 197,76 | 198,76 | 219,36 | 241,76 |

- Taxa minimă ține prețul la 50 RON până pe la **253 cm³** de PLA (o singură bucată). Sub asta, mărimea nu contează pentru client.
- Cubul tău de 20 mm costă 0,80 RON să-l faci și se vinde cu 50,00 RON — normal pentru o comandă minimă, dar înseamnă că primele ~250 cm³ le vinzi la preț fix.
- La cantități, pe o piesă de 100 cm³ de PLA: 1 bucată = 50,00 RON (minimul), 5 bucăți = 89,05 RON, 10 bucăți = 168,20 RON, 25 bucăți = 395,75 RON.

## 3. Un lucru se contrazice: post-procesarea

În document ai scris **FDM 1 RON, SLA 5 RON per piesă**. Acum ai scris **„la SLA 10 % din cost devine prețul de proces, iar FDM nu vine cu preț de proces”**. Sunt două reguli diferite, iar diferența se vede în preț:

- La o piesă de 100 cm³ din rășină standard, materialul costă 8,40 RON. 10 % din cost înseamnă sub 1 RON; 5 RON fix înseamnă de cinci ori mai mult.
- La FDM, 1 RON sau 0 RON schimbă puțin prețul final, dar schimbă formula, deci trebuie să știm care rămâne.

Trei întrebări, răspuns scurt:

1. Care regulă rămâne — cea din document (1 RON / 5 RON fix) sau cea de acum (FDM nimic, SLA 10 %)?
2. Dacă rămâne 10 %, din ce se calculează: din costul de producție (material + mașină) sau din prețul final arătat clientului?
3. FDM chiar nu are niciun cost de procesare, sau 1 RON era corect și acum ai vrut să spui altceva?

## 4. Ce mai lipsește — trei lucruri

Data este notată: prețurile se aplică **de azi, 10 decembrie 2026**. Au rămas trei:

1. **Timpul la rășină.** Același cub de 20 mm, în slicerul de rășină: cât timp estimează? Fără el, comenzile SLA nu pot primi preț automat și rămân la om.
2. **Denumirile prescurtate.** Ai scris „punem numai abreviere” — scrie-le efectiv, te rog: trei rășini (de exemplu „Standard”, „Tare”, „ABS-like”) și numele în engleză pentru FDM. Sunt textele pe care clientul le citește când alege materialul.
3. **Partea D și partea E** (prețurile de catalog și prețurile de portret) nu s-au întors nici acum. Dacă le lași deschise, spune-ne și rămân deschise.

FDM-ul este acum complet: cu răspunsul la întrebarea 3 din secțiunea anterioară (post-procesarea) și cu data de mai sus, comenzile FDM pot primi preț automat pe site.
