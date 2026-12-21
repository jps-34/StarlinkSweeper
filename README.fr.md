```text
  .-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.

            .
       _.-"d8b"-._           .o8888888bo,        .od888888boo    ood88888
    .'    d888b    `.       d88888888888b      .d888888888888b   88888888
   /     d8888b      \     d8888""""""Y8b     .88888P""""""88b   8"""8888
  /     d888888b      \    8888b             .88888`        '`       8888
 |     d88888888b      |   88888o            d8888`                  8888
 |    d8888888888b     |   '88888888boo      88888                   8888
 |    888888888888     |    'Y8888888888b    88888     8888888       8888
 |   d888888888888b    |       """8888888b   88888     8888888       8888
  \ d8888888P"""888   /             '88888   d8888,      d8888       8888
   \d8888"       '8b /     o,        d8888   '88888,     d8888       8888
   d888"`-.    .-' Yb      888boooood8888b    '88888booood8888   .ooo8888oooo
   d8"     """"     Y      8888888888888P      'Y8888888888888   888888888888
  dP'                '      ""Y8888888"`         '"Y888888""`    888888888888
  '

            S t a r l i n k S w e e p e r   +   C l a r k e M a s k
  .-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.-=.
```

# StarlinkSweeper

[![DOI](https://img.shields.io/badge/DOI-10.5281%2Fzenodo.25494581-blue)](https://doi.org/10.5281/zenodo.25494581) [![First published](https://img.shields.io/badge/first%20published-2026--10--18-blue)](https://doi.org/10.5281/zenodo.25494582)

**Un script PixInsight qui trouve les brutes traversées par des traînées de satellites, pour les
écarter de l'intégration.** Tu le pointes sur le dossier de tes brutes, tu lances le scan, tu
vérifies chaque brute suspecte sur un aperçu avec la traînée tracée en rouge, puis tu la mets en
quarantaine ou tu l'effaces. **Avec WBPP, tu peux aussi garder ces brutes** : un pipeline builder
masque seulement les pixels de leurs traînées (voir *Masquage dans WBPP*).

*Balaie les traînées que la constellation d'un certain milliardaire laisse sur tes brutes.*

*English version: [README.md](README.md)*

## Version 2 : projet SG1

**Je suis très heureux d'annoncer cette version 2 : elle réunit StarlinkSweeper et
[ClarkeMask](https://github.com/jps-34/ClarkeMask) (traînées géostationnaires).** Dans WBPP, un seul
pipeline builder masque maintenant les traînées de n'importe quel champ, sur la ceinture
géostationnaire ou loin d'elle, sans rien avoir à choisir.

Elle a été validée sur des jeux de brutes hétérogènes : champs sur la ceinture géostationnaire,
longues focales, longues poses, télescopes de Newton et leurs aigrettes. Les premiers résultats sont
très prometteurs. ClarkeMask reste disponible comme outil à part, pour une liste de brutes alignées
hors de WBPP.

![Un satellite géosynchrone sur une brute entière, et son masque](docs/example_geosynchronous_masked.png)

*Un satellite géosynchrone sur une pose de 300 s. En haut, la brute entière : la traînée est le petit
trait dans le cadre rouge, en bas à droite. Elle commence et finit dans le champ, aussi longue que le
déplacement du satellite pendant la pose. En bas, la même traînée de près (*Zoom*), et son masque en rouge (*Mask*).*

![La carte de rejet bas d'un master intégré avec cette version](docs/example_rejection_low_map.png)

*La carte de rejet bas d'un master hydrogène alpha intégré avec cette version (vue PixInsight au 1:8).
Les pixels masqués valent zéro et l'intégration les rejette comme valeurs basses : la carte montre donc
exactement ce qui a été masqué. Dans une seule campagne : les traînées courtes et parallèles de
satellites géostationnaires, un train Starlink et d'autres satellites en orbite basse.*

## Masquage qui préserve le SNR

> **Tes brutes traversées par une traînée n'ont plus à partir à la poubelle.** Avec WBPP, un
> pipeline builder garde les brutes traversées par une traînée de satellite et masque
> seulement les pixels de la traînée, ailes comprises. Le reste de la brute entre toujours dans
> l'intégration, donc le rapport signal sur bruit du master est presque intact, alors que la
> quarantaine perd la brute en entier. C'est une grosse amélioration par rapport à la quarantaine,
> accessible pour l'instant uniquement via une intégration WBPP : voir
> [Masquage dans WBPP](#masquage-dans-wbpp-garder-les-brutes).

![Train Starlink détecté sur une brute bande étroite](docs/example_starlink_train.png)

*Un train Starlink sur une vraie brute bande étroite. Binnée, fond soustrait, étirée ; les traînées
détectées sont tracées en rouge.*

## Pourquoi

Le rejet par sigma-clipping (Astro Pixel Processor, ImageIntegration de PixInsight, Siril...)
supprime le **cœur** d'une traînée de satellite, mais pas ses **ailes** : à quelques pixels du
centre, la traînée n'est que légèrement au-dessus du bruit de la brute, sous n'importe quel kappa
raisonnable. Quand il n'y a pas assez de brutes pour les noyer, ces ailes subsistent dans le master
sous la forme d'une bande rectiligne faible, invisible sur les données linéaires, flagrante dès
qu'on étire fort. Le score qualité du logiciel de prétraitement ne la voit pas non plus : une
traînée ne change ni le nombre d'étoiles, ni la FWHM, ni la rondeur, donc la brute est gardée.

Quand on n'a pas assez de brutes, la meilleure solution est de virer la brute contaminée de
l'intégration. StarlinkSweeper la trouve ; avec WBPP, il masque la traînée à la place, et la brute
est gardée.

## Ce qu'il fait

1. **Scan.** Chaque brute (light) FITS / XISF du dossier choisi (sous-dossiers compris) est
   binnée, son fond soustrait, puis parcourue à la recherche de lignes droites dans toutes les
   directions. Les flats, darks et bias présents dans l'arborescence sont reconnus à leur en-tête
   et ignorés : le dossier d'une nuit entière se scanne tel quel. Compter quelques secondes par
   brute de 60 Mpx et par processeur ; les brutes sont analysées en parallèle (voir *Scan
   parallèle*).
2. **Liste.** Les brutes dont la meilleure traînée atteint un score de 20 sont listées, la plus
   forte en premier, avec l'angle de la traînée et la fraction du champ qu'elle couvre ; à partir du
   niveau réglable *Red above*, elles passent en rouge. Un train Starlink apparaît comme plusieurs
   lignes parallèles au même angle.
3. **Vérification.** Un clic sur une brute l'affiche dans l'aperçu, les traînées détectées tracées
   en rouge sur leur étendue détectée ; un double-clic ouvre la brute en pleine résolution dans
   PixInsight.
4. **Action.** **Quarantine** sort la brute du dossier scanné, vers un dossier `<dossier>_trails`
   créé à côté de lui avec les mêmes sous-dossiers (scanner `.../Target/S1` les range sous
   `.../Target/S1_trails/...`), pour qu'un logiciel d'empilement qui importe le dossier scanné en
   récursif ne les revoie jamais ; réversible à la main. **Erase** supprime la brute
   définitivement, après une confirmation à chaque fois. **Quarantine red** déplace toutes les
   brutes affichées en rouge (score au niveau *Red above* ou au-dessus), **Quarantine all listed**
   toute la liste. **Export CSV** écrit le score de toutes les brutes scannées.

Le curseur *Red above* recolore la liste sans relancer le scan. Les brutes elles-mêmes ne sont
jamais modifiées ; les dossiers de quarantaine (noms finissant par `_trails`) ne sont jamais
scannés.

## Prérequis

| Fichier | PixInsight |
|---|---|
| `scripts/StarlinkSweeper.js` + `scripts/StarlinkSweeperCore.js` (boîte : scan, quarantaine) | 1.9.6 et suivants |
| `scripts/StarlinkSweeper-PipelineBuilder.js`, un seul fichier autonome (masquage dans WBPP) | 1.9.6 et suivants ; testé avec WBPP 3.2.0 et 3.2.2 |

Entrée : brutes FITS ou XISF, mono ou CFA (lues brutes), calibrées ou non.

**Recommandé pour le masquage : des en-têtes complets.** Chaque brute doit porter dans son en-tête FITS
le temps de pose (`EXPTIME` ou `EXPOSURE`), la focale (`FOCALLEN`) et la taille des pixels (`XPIXSZ`,
avec `XBINNING` en binning), ainsi que la déclinaison du champ (`DEC` ou `OBJCTDEC`) et la latitude du
site (`SITELAT`). Les logiciels d'acquisition comme N.I.N.A. les écrivent. Le masquage s'en sert pour
calculer la longueur qu'une traînée de satellite doit avoir sur la brute, et donc pour écarter les
fausses détections, et pour savoir si le champ peut contenir la ceinture des géostationnaires. L'angle de
rotation de la caméra (`OBJCTROT`, ou `ROTATANG`) aide aussi : sur la ceinture, il peut donner la direction
de la ceinture quand rien d'autre ne la donne. Sans les premiers,
ces vérifications sont sautées (le journal le dit) et une fausse détection peut être masquée. Si vos brutes ne les ont pas, ajoutez-les d'abord, par exemple avec le
processus FITSHeader.

## Installation

### Depuis le dépôt de mises à jour PixInsight (recommandé)

1. *Resources > Updates > Manage Repositories*, ajouter
   `https://jps-34.github.io/StarlinkSweeper/`
2. *Resources > Updates > Check for Updates*, puis redémarrer PixInsight.
3. Le script apparaît dans *Script > JPS > StarlinkSweeper*.

Le dépôt et le script sont signés avec mon identité de développeur certifié PixInsight, `jps-34`.
Si PixInsight signale une **identité de signature inconnue** (*unknown code signing identity*) à
l'ajout du dépôt, installer d'abord la mise à jour de PixInsight (*Resources > Updates > Check for
Updates*, puis redémarrer PixInsight) : elle apporte la base des développeurs certifiés qui contient
`jps-34`. Puis relancer la recherche de mises à jour.

### Manuelle

Télécharger `StarlinkSweeper.js` avec sa signature `StarlinkSweeper.xsgn`, `StarlinkSweeperCore.js` (inclus par la boîte) et
`StarlinkSweeper-PipelineBuilder.js` (à choisir dans WBPP, il n'a besoin de rien d'autre) depuis
`scripts/` dans le même dossier, puis soit exécuter `StarlinkSweeper.js` avec *Script > Execute Script
File*, soit ajouter son dossier avec *Script > Feature Scripts > Add* pour qu'il apparaisse dans le
menu *Script > JPS*.

## Prise en main

**Avec WBPP (recommandé) : les brutes sont gardées, les traînées sont masquées.**

1. Dans WBPP, onglet *Pipeline*, cocher **Pipeline builder** et choisir
   `StarlinkSweeper-PipelineBuilder.js`.
2. Lancer WBPP comme d'habitude, sur toutes les brutes. Détails dans *Masquage dans WBPP*.

**Avec tout autre logiciel d'empilement : les brutes traversées sont mises de côté.**

1. **Lights folder** : choisir le dossier racine des brutes (un filtre, une cible ou toute la
   nuit, peu importe). *Include sub-folders* est coché par défaut. La quarantaine sera créée à
   côté de ce dossier.
2. **Scan**. La progression s'affiche dans la boîte et dans la console ; **Stop** interrompt
   proprement.
3. Parcourir la liste : cliquer sur une brute, regarder l'aperçu, puis **Quarantine** ou
   **Erase**.
4. Relancer l'intégration sans les brutes en quarantaine.

À lancer avant l'intégration, sur les brutes calibrées ou non. Si un master montre déjà une bande
rectiligne faible après étirement, scanner les brutes qui l'ont produit : la brute contaminée
ressort loin au-dessus des autres.

## Langue

L'interface est en français ou en anglais : liste **Langue / Language**, à côté du bouton
*Analyser*. Le choix est mémorisé ; par défaut, la langue du système. La fenêtre se rouvre dans la
langue choisie et garde les résultats de l'analyse. La console et le rapport CSV restent en anglais.

Ce README cite les libellés de l'interface anglaise. En français : *Lights folder* = *Dossier des
brutes*, *Include sub-folders* = *Sous-dossiers compris*, *Lights only* = *Lumières seulement*, *Red
above* = *Rouge dès*, *Scan* = *Analyser*, *Stop* = *Arrêter*, *Scanner* = *Analyse*, *Quarantine* =
*Quarantaine*, *Quarantine all listed* = *Quarantaine de toute la liste*, *Quarantine red* =
*Quarantaine rouges*, *Erase* = *Effacer*, *Open* = *Ouvrir*, *Export CSV* = *Exporter CSV*, *Masking
in WBPP* = *Masquage dans WBPP*, *Also search along the geostationary belt* = *Chercher aussi le long de la
ceinture géostationnaire*.

## Scan parallèle

Les brutes sont analysées en parallèle dans PixInsight, une par
thread, et les résultats arrivent dans la liste au fil de l'eau ; les scores sont les mêmes qu'une
brute à la fois. **Threads**, dans le cadre *Scanner* : **Auto** (par défaut) utilise autant de
threads que de processeurs permis dans les préférences de PixInsight, moins si la mémoire disponible
manque (chaque thread garde une brute en mémoire) ; **1** analyse une brute à la fois. Rien à
installer.

## Masquage dans WBPP (garder les brutes)

Au lieu d'écarter une brute, WBPP peut la garder et n'écarter que les pixels de ses traînées.
**C'est la méthode recommandée quand on empile avec WBPP** : une brute en quarantaine est perdue en
entier et le rapport signal sur bruit du master baisse d'autant, alors qu'une brute masquée garde tout
sauf ses traînées (en général une petite partie de la brute) : le rapport signal sur bruit est presque
intact. Pour l'instant, cela demande une intégration WBPP ; la quarantaine reste pour tout autre
logiciel d'empilement.

1. Dans WBPP, onglet *Pipeline*, cocher **Pipeline builder** et choisir
   `StarlinkSweeper-PipelineBuilder.js` dans le dossier de StarlinkSweeper (le cadre *Masking in
   WBPP* de la boîte affiche son chemin). Le panneau Pipeline montre alors une étape *StarlinkSweeper
   masking* après chaque enregistrement.
2. Lancer WBPP comme d'habitude, sur toutes les brutes : **ne pas** mettre en quarantaine les
   brutes empilées de cette façon.

Le builder met en file le pipeline standard des lumières de WBPP et lui ajoute cette étape. Juste
après l'alignement, chaque brute de lumière alignée est scannée dans toutes les directions. Chaque
traînée trouvée est masquée, ailes comprises, chaque satellite d'un train Starlink à part. Une copie
masquée de la brute, avec les pixels masqués à 0, est écrite dans
`<sortie WBPP>/StarlinkSweeper/copies/`, et la suite du pipeline de WBPP (normalisation locale,
intégration, drizzle) utilise cette copie. L'intégration de WBPP rejette ces pixels (rejet par plage
à 0, réglage par défaut des lumières) : chaque pixel est intégré à partir des brutes propres à cet
endroit, et la brute garde tout le reste. Les données drizzle de la copie marquent les pixels masqués
comme rejetés. **Ni les brutes d'origine ni les fichiers de WBPP ne sont modifiés.** Une dernière
étape supprime les copies d'images.

Dans `<sortie WBPP>/StarlinkSweeper/` : le journal `StarlinkSweeper.log`, et pour chaque groupe de
brutes un `<brute>_mask.xisf` compressé par brute masquée, `coverage.xisf` (part des brutes gardée
en chaque pixel), `coverage.csv`, `frames.csv` (score, traînées et part masquée de chaque brute) et
`trails.csv` (angle, longueur et largeur de chaque traînée masquée). `copies/` garde les fichiers
`.xdrz` et `.xnml` des brutes masquées.

**Espace disque.** Pendant le passage, une copie complète par brute masquée, supprimée à la fin.
Après le passage, quelques dizaines de Mo au plus : masques compressés, cartes de couverture,
rapports et fichiers `.xdrz` et `.xnml`.

**Contrôles de sécurité.** En plus de l'interface documentée du pipeline builder de WBPP, le builder
s'appuie sur des parties de WBPP qui peuvent changer dans une future version : il les vérifie avant de
mettre quoi que ce soit en file, et vérifie les brutes avant de leur passer les copies. Si quelque
chose n'est pas comme prévu, ou si une brute ne peut pas être traitée, il arrête le passage avec un
message dans la console, plutôt que de laisser WBPP intégrer des brutes non masquées. Son journal
indique la version de WBPP ; une version autre que celle testée est signalée.

**Fast integration.** La fast integration n'a pas d'étape d'enregistrement : les brutes d'un groupe
intégré ainsi ne peuvent pas être masquées. Le mode *Automatic integration mode* de WBPP, actif par
défaut, passe en fast integration tout groupe de lumières de 200 brutes ou plus : le builder arrête
alors le passage avant toute calibration et nomme les groupes. Décoche l'option, ou règle toi-même le
mode d'intégration du groupe dans le panneau de post-calibration. La fast integration réglée à la main
est acceptée : un avertissement indique que les brutes de ce groupe ne sont pas masquées, les autres
groupes le sont.

**Un seul pipeline builder par passage de WBPP.** À un deuxième passage avec les mêmes brutes,
l'enregistrement vient du cache de WBPP, mais la normalisation locale est recalculée.

## Réglages

| Réglage | Signification |
|---|---|
| **Lights folder** | Dossier racine à scanner. Fichiers FITS (`.fit`, `.fits`, `.fts`) et XISF, quelle que soit la casse. |
| **Include sub-folders** | Scan récursif (coché par défaut). Les dossiers de quarantaine (noms finissant par `_trails`) sont ignorés. |
| **Lights only** | Coché par défaut : les fichiers dont l'en-tête `IMAGETYP` (ou `FRAME`, `FRAMETYP`) indique flat, dark ou bias sont ignorés et notés comme tels dans le rapport CSV. Les fichiers sans ce mot-clé sont scannés. Décocher pour tout scanner. |
| **Red above** | Les brutes dont la meilleure traînée atteint ce score sont affichées en rouge : une traînée aussi forte n'est jamais une fausse alerte, **Quarantine red** les déplace toutes d'un coup. Les brutes entre le niveau de liste et cette valeur méritent un coup d'œil à l'aperçu. Le changer recolore la liste sans relancer le scan. |
| **Threads** | Brutes analysées en même temps ; voir *Scan parallèle*. |
| **Also search along the geostationary belt** | Pour le masquage dans WBPP seulement, coché par défaut : quand le champ peut contenir la ceinture géostationnaire, chaque brute est cherchée une deuxième fois le long de la direction de la ceinture (voir *Des satellites qui se suivent*). Décocher pour ne masquer que ce que trouve le scan dans toutes les directions. Hors de la ceinture, cette recherche n'est pas faite, coché ou non. |

Brutes et lignes sont listées à partir d'un score fixe de 20. Le score est une significativité en
unités du bruit de la brute elle-même (voir *Comment ça marche*), donc ce niveau ne dépend ni du
temps de pose, ni du gain, ni de la caméra : une brute propre reste loin dessous, une traînée
visible arrive plusieurs fois au-dessus. Niveau rouge, options, threads, recherche le long de la
ceinture et dernier dossier sont mémorisés d'une session à l'autre ; le bouton **Reset** (en bas à gauche, à la manière
de PixInsight) les oublie tous et rétablit les valeurs par défaut.

Quel que soit le niveau, regarder l'aperçu avant d'effacer.

## Comment ça marche, en bref

1. La brute est binnée 8×8 (moyenne). Un fond à grande échelle (médiane sur une grille plus
   grossière, deux passes) est soustrait ; le résultat est exprimé en σ robuste et écrêté à ±3 σ
   pour que les étoiles et les pixels chauds pèsent peu.
2. Une projection de lignes de type Radon est calculée tous les 0,25° au bin 16. Le long de chaque
   direction, les structures larges (nébuleuses, gradients, nuages) sont retirées par un percentile
   bas glissant, seules les lignes fines subsistent. La carte est normalisée par son propre σ
   robuste.
3. Chaque ligne candidate est affinée au bin 8 par pas de 0,05°.
4. Test de continuité : la ligne est découpée en 24 segments, chacun comparé à sa propre ligne de
   base locale (bandes parallèles de part et d'autre). Une traînée doit être présente sur au moins
   6 segments consécutifs ; le score vaut √run × médiane(significativité des segments), si bien que
   quelques croisements brillants (corde de nébuleuse, étoile) ne peuvent pas porter une ligne à
   eux seuls. Une ligne courte passant par une étoile saturée est une aigrette de diffraction et
   est rejetée.
5. Test de profil : en travers de la ligne, le long de sa partie retenue, on prend la médiane des
   pixels non écrêtés à chaque distance jusqu'à 9 pixels binnés. Une traînée est une crête fine :
   son pic doit dépasser nettement **chaque** côté pris séparément, ce qui écarte les bords de
   nébuleuses, de nuages et de halos (une marche ne dépasse qu'un côté), et ses épaules, à 2 et 3
   pixels binnés, ne doivent pas rester proches du pic, ce qui écarte les structures larges
   (filaments, bandes de lumière). Une deuxième traînée fine à côté de la ligne (train de
   satellites, feux d'avion) ne relève qu'une épaule et reste acceptée. L'idée vient de la mesure
   des traînées du process ImageAnalysis de PixInsight.
6. Jusqu'à 5 lignes sont rapportées par brute. Le score de la brute est celui de sa meilleure
   ligne.

Validé sur un jeu synthétique plein format (ciel propre, nuage, fort gradient, filaments
brillants, aigrettes, traînées de très faibles à saturées, train de satellites, avion, traînée ne
couvrant qu'une partie du champ ; `tests/make_synthetic_subs.py`) et sur de vraies brutes : toutes
les traînées sont détectées et les brutes propres restent largement sous le niveau de liste ; seul
le cas limite des filaments brillants s'en approche.

**Masquage (pipeline builder de WBPP).** Sur chaque brute alignée :

1. Le scan ci-dessus cherche des lignes dans toutes les directions, un peu plus sensible que la liste
   de la boîte : masquer quelques pixels coûte peu, une traînée oubliée coûte une bande dans le master.
2. Le long de chaque direction trouvée, le détecteur de traînées de ClarkeMask trouve chaque traînée
   fine (chaque satellite d'un train à part), mesure sa largeur, ailes comprises, et l'endroit où elle
   finit, puis trace le masque en pleine résolution avec une petite marge.
3. Une traînée faible est suivie au-delà des bouts trouvés d'abord, tant qu'elle reste visible, et
   masquée sans trous.
4. Une ligne qui commence et finit dans le champ n'est masquée que si elle est assez longue pour être
   une traînée de satellite pendant cette pose (pose et échantillonnage lus dans l'en-tête).
5. Chaque ligne gardée est comparée aux autres brutes du groupe : un satellite ne passe qu'une fois à
   un endroit du ciel, donc une ligne retrouvée au même endroit sur les autres brutes fait partie du
   ciel et n'est pas masquée. Il faut au moins 5 brutes dans le groupe.
6. Sur la ceinture géostationnaire, une seconde recherche s'ajoute : voir plus bas.

Les valeurs (seuils, marges, nombres de brutes) sont dans [MAINTENANCE.md](MAINTENANCE.md), en anglais.

### Des satellites qui se suivent : trains Starlink et géostationnaires

Les satellites arrivent souvent à la file, de deux façons qui demandent deux stratégies différentes.

* **Les trains en orbite basse (Starlink).** Des satellites lancés ensemble traversent le champ côte à
  côte, à quelques minutes d'écart : sur une brute, un faisceau de traînées parallèles. Chaque traînée
  du faisceau est masquée à part (une seconde traînée à côté d'une ligne ne la cache pas). Ces satellites
  vont vite et ne repassent jamais au même endroit du ciel sur les brutes suivantes : la comparaison avec
  les autres brutes s'applique, et une ligne qu'on y retrouve est du ciel.
* **Les géostationnaires.** Ils sont tous alignés sur une même ligne du ciel, la ceinture des
  géostationnaires (ceinture de Clarke), et y glissent tous à la même vitesse, la vitesse sidérale : sur
  chaque brute, une traînée aussi longue que ce mouvement pendant la pose, et sur la brute suivante, le
  tronçon suivant de la même ligne. Certains partagent un même créneau orbital, à une fraction de degré
  l'un de l'autre, et se suivent le long de la ceinture : sur la brute suivante, le second se trouve
  exactement là où était le premier. Une comparaison avec les autres brutes y trouve alors « quelque
  chose au même endroit » sur quelques brutes : elle ne doit pas prendre une vraie traînée pour du ciel.

La stratégie dépend donc de l'endroit où se trouve le champ, que disent la déclinaison de la brute et
la latitude du site :

* **Loin de la ceinture**, les lignes gardées sont comparées aux autres brutes.
* **Sur la ceinture**, le scan travaille comme partout ailleurs : une ligne qu'il retrouve au même
  endroit sur les autres brutes n'est pas masquée par lui. Puis chaque brute est cherchée une seconde
  fois le long de la direction de la ceinture, et quelques degrés de part et d'autre pour les
  géosynchrones inclinés, avec le détecteur de ClarkeMask. Cette seconde recherche ne dépend pas du
  scan, et elle est plus sensible : la direction est connue, et les géostationnaires sont peu
  lumineux. Elle trouve les traînées qui commencent ou finissent dans le champ, que le scan peut
  manquer, et les traînées faibles. Elle ramasse aussi des lignes qui ne sont pas des traînées, les
  aigrettes des étoiles brillantes par exemple : une ligne qu'elle trouve n'est gardée que si elle
  ressort comme une traînée fine sur sa propre brute et qu'elle est absente des autres brutes. Ce
  qui fait partie du ciel est là sur presque toutes les brutes, un autre satellite de la ceinture sur
  quelques brutes au plus : une ligne n'est prise pour du ciel que si la plupart des autres brutes
  la montrent.
* **Durée.** Sur la ceinture, cette seconde recherche rend le masquage plusieurs fois plus long qu'en
  dehors : c'est normal, c'est elle qui trouve les géostationnaires peu lumineux. Loin de la ceinture,
  elle n'est pas faite, et le masquage reste rapide.
* **Une traînée entière.** Une ligne de la seconde recherche qui ne ressort que sur une partie de sa
  longueur est découpée en ses morceaux qui ressortent ; chaque morceau est comparé seul aux autres
  brutes, et le trou entre deux morceaux gardés est masqué. Une traînée gardée est ensuite suivie
  au-delà des bouts trouvés d'abord, tant qu'elle reste visible.
* **La direction de la ceinture** vient de la solution astrométrique du groupe quand une brute en a
  une, sinon des traînées trouvées par le scan, sinon de l'angle de rotation de la caméra dans
  l'en-tête. L'en-tête ne dit pas si l'image est en miroir : les deux directions possibles sont alors
  cherchées.
* **Quand l'en-tête ne dit pas où se trouve le champ** (pas de déclinaison ou pas d'échantillonnage),
  les lignes trouvées par le scan sont masquées sans comparaison, et le journal demande les mots-clés
  manquants.
* **Quand l'outil n'est pas sûr** (une ligne dont aucun morceau ne ressort assez nettement, une
  direction qu'aucune traînée ne confirme, une ligne qui n'a pas pu être comparée), il ne masque pas,
  et le journal le signale par `**`.

La seconde recherche peut être coupée dans la boîte (voir *Réglages*). Hors de la ceinture, elle n'est
jamais faite.

### Limites

* Les traînées très faibles ne sont pas détectées : sous environ 1 σ par pixel dans la brute pour une
  traînée fine, et davantage dans un champ chargé en structures brillantes. La seconde recherche le
  long de la ceinture géostationnaire descend environ deux fois plus bas. Dans un master de N brutes,
  une telle traînée est encore N fois plus faible.
* Des filaments de nébuleuse longs, brillants et très rectilignes peuvent s'approcher du niveau de
  liste. L'aperçu sert à ça.
* Le scan de la boîte ignore, par construction, les traînées plus courtes qu'un quart du champ.
* Masquage : une traînée doit couvrir environ un quart de la ligne qui la porte pour être trouvée (comme pour le
  scan) : une traînée courte est donc trouvée dans un coin, à partir d'environ un dixième du petit côté de
  l'image, mais pas en plein champ, sauf sur la ceinture géostationnaire, où la deuxième recherche trouve
  les traînées qui commencent et finissent dans l'image. Au-delà du dernier morceau trouvé, une traînée qui s'éteint n'est
  masquée que tant qu'elle reste visible. La référence de normalisation locale construite par WBPP
  à partir des brutes masquées n'a pas été vérifiée à part (les masters, si).
* Masquage : avec moins de 5 brutes dans un groupe, les lignes ne sont pas comparées aux autres brutes,
  et seule la vérification de longueur écarte les fausses détections.
* Masquage : une ligne dont les deux bouts sont dans le champ, plus courte que ne l'exige la vérification
  de longueur, n'est pas masquée. Un météore ou un flash qui traverse le champ jusqu'au bord est masqué ;
  celui qui s'allume et s'éteint à l'intérieur du champ ne l'est pas.
* ImageAnalysis (PixInsight 1.9.6) : avec le masquage, ne rejetez pas de brutes sur sa propriété `Trails`
  (par exemple `Trails < 1`) : elles seraient perdues au lieu d'être masquées. WBPP n'utilise pas cette
  propriété ; les autres mesures d'ImageAnalysis ne sont pas concernées.
* Masquage avec 6 brutes ou moins : WBPP intègre alors avec le percentile clipping, dont les seuils
  par défaut sont plus sévères en haut (0,10) qu'en bas (0,20). Là où une traînée a été masquée, le
  pixel compte une brute de moins, et sur une si petite pile l'écrêtage écarte plus souvent la plus
  haute des valeurs restantes : les traînées masquées ressortent en lignes légèrement sombres dans
  le master. C'est un effet de bord du rejet de WBPP pour les petites piles, pas des masques (les
  pixels masqués sont bien rejetés). À partir de 15 brutes (rejet ESD), cet effet n'existe pas ;
  entre 7 et 14 brutes (Winsorized sigma clipping), il n'a pas été testé. Pour 6 brutes ou moins,
  lancer WBPP sans le pipeline builder.

## Licence

Copyright (c) 2026 Jacques Pouyaud. Publié sous
[licence publique générale GNU, version 3 ou ultérieure](LICENSE) (GPL-3.0-or-later) : il peut être
utilisé, étudié, partagé et modifié ; toute œuvre distribuée qui intègre ce code doit être publiée
sous la même licence, avec son code source. Les versions jusqu'à 1.2.0 ont été publiées sous licence
MIT, qui reste valable pour les copies de ces versions.

**Demande de crédit.** En cas de reprise de la méthode ou du code de StarlinkSweeper, dans un
script, une application ou un tutoriel, merci de le citer par son nom avec un lien vers ce dépôt.
C'est une demande, pas une condition de la licence ; quand le code lui-même est repris, la GPL
impose déjà de conserver la mention de copyright.

## Retours et jeux d'images

Rapports de bugs et suggestions bienvenus via les issues GitHub. Et si un résultat te paraît faux sur
tes brutes (une traînée restée dans le master, quelque chose de masqué à tort), n'hésite pas à partager
le jeu de brutes : c'est sur des jeux variés que l'outil progresse.

## Crédits

*Code écrit par Claude (Anthropic), sous la direction de Jacques Pouyaud, qui a défini le besoin,
l'a testé sur ses propres données et validé les résultats.*

*Les améliorations du masquage de cette version viennent d'essais sur des jeux de brutes variés (champs
sur la ceinture géostationnaire, longues focales, longues poses, télescopes de Newton) ; une partie de ces
brutes a été mise à disposition de ses adhérents par AIP.*
