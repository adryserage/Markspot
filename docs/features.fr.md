# Fonctions de Markspot

English: [features.md](features.md) · [Retour au README](../README.fr.md)

Ce guide décrit chaque fonction, dans la page puis dans Claude Code. L'installation est dans [Installer Markspot](installation.fr.md).

## Page d'installation

La page d'installation s'ouvre une fois, à l'ajout de l'extension. Pour la rouvrir, clic droit sur l'icône Markspot, puis « Installation ». Elle montre ce qui est fait et ce qui manque : l'extension, le programme local, les versions compatibles, l'écriture dans le dossier des notes, le lien avec Claude Code, une session à l'écoute et le raccourci Alt+C. Une étape qui manque vient avec la commande ou la phrase à copier. La page se met à jour toute seule pendant l'installation et ne fait aucune requête réseau, sauf si tu relies un autre ordinateur. Appuie sur Alt+C dans cette page pour essayer le raccourci.

## Dans la page

### Ouvrir et fermer le mode annotation

Alt+C ou un clic sur l'icône Markspot ouvre le mode annotation sur l'onglet. Le même raccourci le ferme. Si Alt+C ne fait rien, règle-le dans `chrome://extensions/shortcuts` (ou `brave://extensions/shortcuts`).

Échap fait une chose à la fois :

- pendant la modification d'un commentaire dans le menu, elle annule la modification ;
- pendant l'écriture d'une note, elle jette la note et revient au choix d'un élément ;
- sinon, elle ferme le mode annotation et cache les pastilles. Alt+C les ramène.

Les pages du navigateur (`chrome://`, la boutique d'extensions) ne s'annotent pas : l'icône le dit au survol.

### Marquer un élément ou une zone

- Un clic marque un élément. Au survol, l'élément est encadré avec son nom.
- Un glisser trace une zone, de la taille que tu veux.

Markspot garde l'adresse de la page, l'élément (sélecteur, texte visible, attributs utiles, styles calculés avec la déclaration CSS d'origine, accessibilité, et sur un site en développement avec Vue, Svelte ou React, le composant et son fichier source), la taille de l'écran et deux images : le gros plan de la zone et l'écran entier avec la zone encadrée. Le texte tapé dans un champ n'est pas gardé dans la note, mais les images montrent les champs ordinaires tels qu'ils sont à l'écran (un nom, un courriel). Dans les deux images, des rectangles sombres couvrent les champs remplis de mot de passe, de code et de carte, les jetons et clés connus, et les cadres d'un autre site (voir [Confidentialité et sécurité](privacy-and-security.fr.md)).

La partie accessibilité donne le rôle de l'élément, son nom accessible et d'où vient ce nom (`aria-label`, `<label>`, texte, `alt`), s'il est désactivé, déplié ou coché, et les ancêtres et enfants directs les plus proches qui ont un rôle. Elle donne aussi le contraste du texte avec son fond, les deux couleurs et le ratio que demande WCAG AA (4,5:1, ou 3:1 pour un grand texte). Quand une image, un dégradé, un fond semi-transparent ou un filtre rend le ratio incertain, la note dit « not calculated » et pourquoi. Ces lignes sont en anglais. Par exemple, pour un bouton dans un menu :

```
role: button (implicit), name: none
contrast: 2.35:1 (#9aabbc on #ffffff), AA asks for 4.5:1, fails
inside: navigation "Principal" > list > listitem
```

Pour chaque style, la note donne aussi la déclaration telle qu'elle est écrite (`border-radius: var(--radius-md)`), sa chaîne de variables jusqu'à la valeur finale (`--radius-md → var(--radius-base) → 6px`), le sélecteur de la règle qui gagne, ou sa classe avec Tailwind, et le fichier quand la feuille de style le nomme. Claude peut alors changer le jeton au lieu d'écrire `10px` dans le code. Les feuilles d'une autre origine (un CDN) ne sont pas lisibles : les styles qu'elles donnent gardent leur valeur calculée seule. Sur une page qui en a une, une déclaration n'est donnée que si elle correspond à ce que la page affiche. Les styles posés sous `@container` ou `@scope` gardent aussi leur valeur calculée seule. C'est une piste que Claude vérifie, et elle ajoute 5 Ko au plus à une note.

### Écrire la note

La boîte « Nouvelle note » s'ouvre sur la capture de la zone. Écris ce qui ne va pas. Entrée ou « Enregistrer la note » enregistre, Maj+Entrée va à la ligne. « Annuler » jette la note.

La page ne voit pas ce que tu tapes : le champ appartient à l'extension. Si la page bloque ce champ, Markspot en montre un ordinaire avec un avertissement.

### Choisir une priorité

Sous le commentaire, « Priorité » dit quoi régler d'abord : « Bloquante », « Normale » (par défaut) ou « Finition ». Claude commence par les bloquantes et finit par les finitions. Change-la après coup avec « Modifier », dans le menu ou dans la fiche, tant que la note n'est pas réglée.

Un programme local plus ancien que l'extension ne connaît pas les priorités : la note est enregistrée sans la sienne, et le menu te dit de mettre Markspot à jour. Sur deux postes qui partagent un dossier de notes, un programme plus ancien lit une note qui a une priorité, mais la retire s'il change le commentaire.

### Joindre les erreurs de console et les requêtes échouées

Dès que le mode annotation a été activé dans une page, Markspot garde les 50 derniers événements de cette page : erreurs de console, exceptions non rattrapées, promesses rejetées et requêtes échouées (sans réponse, ou avec un statut 4xx ou 5xx). Il continue après Échap, jusqu'à ce que tu quittes ou recharges la page : appuie sur Alt+C, puis Échap, essaie le bouton qui ne fait rien, puis appuie de nouveau sur Alt+C et écris la note.

La boîte « Nouvelle note » montre le compte, par exemple « 2 erreurs, 1 requête échouée ». Clique dessus pour déplier la liste, et sur « Retirer » pour enlever une ligne. « Joindre à la note » est coché par défaut sur `localhost` et décoché ailleurs. Ce qui est arrivé avant l'activation de Markspot n'est pas dans la liste, et la boîte le dit.

« Joindre aussi les réponses en échec » est un choix à part, décoché à chaque ouverture de la boîte, même sur `localhost`. La case apparaît quand la liste contient une requête au statut 4xx ou 5xx. Coche-la : Markspot lit les réponses des 5 dernières requêtes de ce genre et montre chacune en entier sous sa requête. C'est souvent le message d'erreur du serveur lui-même. « Retirer l'extrait » en enlève un et laisse sa requête dans la note. Décochée, aucun texte de réponse n'est lu. Les secrets sont masqués d'abord, mais Markspot ne peut pas tous les reconnaître : lis les extraits avant d'enregistrer.

Certaines réponses n'ont pas d'extrait :

- tout type autre que le texte brut et le JSON. Les pages HTML sont exclues : elles sont surtout du balisage, et leurs champs cachés peuvent contenir des jetons ;
- une réponse de plus de 1 Mo, car masquer ses secrets bloquerait trop longtemps le navigateur, ou qui n'est pas finie ;
- une réponse à `fetch` de plus de 5 minutes, ou moins quand le navigateur ne dit pas à Markspot qu'elle est finie ;
- celles de `fetch` quand le site l'avait remplacé, ou avait remplacé une fonction du navigateur qu'il faut pour lire une réponse, avant l'activation de Markspot ;
- toutes, quand le site avait remplacé `Object.freeze` ou `Object.defineProperty`, par exemple, avant l'activation de Markspot : il s'en sert pour que la page ne puisse pas lancer la lecture elle-même ;
- un `XMLHttpRequest` dont le `responseType` n'est ni vide ni `text`.

Une requête garde sa méthode, son adresse, son statut et sa durée, et sa réponse si tu la demandes. Ce que la page envoie et les en-têtes ne sont jamais gardés. Un objet écrit dans la console ne garde que son type, et une erreur son nom, son message et le début de sa pile. Les requêtes que la page annule, les avertissements, les cadres, et les images ou scripts qui ne se chargent pas ne sont pas listés. Si le site avait remplacé `fetch` avant l'activation de Markspot (outil de suivi, simulation), une requête `no-cors` sans réponse vers un autre site, ou une requête sans réponse envoyée avec `redirect: "manual"`, n'est pas listée non plus, car le navigateur ne la distingue pas d'une réponse que la page n'a pas le droit de lire. Sur un tel site, des requêtes vers la même adresse lancées au même instant portent la méthode `UNKNOWN`, et une requête lancée avant l'activation de Markspot n'est pas listée. Les lignes de pile sont celles du code reçu par le navigateur : sans source map, elles peuvent différer de ton fichier source.

### Joindre d'autres tailles d'écran

Une note décrit l'élément à la taille de ta fenêtre. Coche « Joindre d'autres tailles d'écran » dans la boîte « Nouvelle note », et elle dit aussi ce qui change sur l'élément à 375, 768 et 1440 px. La case est décochée à chaque nouvelle note, et les largeurs se changent dans [les options](#choisir-les-tailles-décran). Claude reçoit ceci, pour une note prise à 1440 px :

```
375 px: display "flex" → "none"
768 px: font-size "18px" → "16px" · width "340px" → "100%"
1440 px: no change found
```

Markspot lit les feuilles de style de la page : il ne la redimensionne pas, ne la recharge pas et ne prend pas de capture à ces tailles. Les valeurs sont celles du CSS, une fois leurs variables remplacées. « not set » veut dire qu'aucune règle ne donne ce style à cette taille. Le skill demande à Claude d'ouvrir la page à chaque taille avant de régler la note.

Une taille qui n'a pas pu être lue le dit, par exemple quand l'élément a quitté la page avant l'enregistrement. « incomplete » veut dire qu'il manque quelque chose : une feuille de style d'une autre origine (un CDN), une règle sous `@container` ou `@scope`, un composant qui a ses propres styles (shadow DOM), une feuille de style encore en chargement ou introuvable, un sens du texte qui change avec la taille, une variable dont le navigateur refuse la valeur, ou une liste coupée car trop longue. En tout, les tailles ajoutent 5 Ko au plus à une note.

Certains changements ne sont pas vus, et la note ne peut pas le dire : une mise en page faite en JavaScript, un parent masqué à cette taille, une valeur en `em` ou en `%` dont la base change, et une page qui envoie un autre HTML aux téléphones.

### Enregistrer les étapes d'un bug

Quand un bug demande plusieurs gestes, ouvre le menu des notes et clique sur « Enregistrer les étapes ». Les panneaux s'effacent et une barre compte les étapes. Reproduis le bug, clique sur « Arrêter », puis marque ce qui ne va pas comme d'habitude. Alt+C arrête aussi l'enregistrement, par exemple quand une fenêtre de la page couvre la barre.

Markspot garde les clics, les champs remplis, les choix dans une liste, Entrée, Échap, les formulaires envoyés et les pages ouvertes, 30 étapes au plus. Il ne garde pas ce que tu tapes ou choisis : dans la note, on lit : remplit « Ville » (valeur non gardée). Quand une requête échoue après une étape, l'étape dit laquelle.

L'enregistrement continue quand une page du même site remplace celle-ci. Si l'onglet va sur un autre site, il s'arrête et l'icône Markspot le dit. Appuie sur Alt+C là, ou une fois revenu sur ton site : tes étapes sont gardées pour la prochaine note.

La boîte « Nouvelle note » liste les étapes. « Retirer » en enlève une, de la note et du test. Claude et « Copier pour Claude » reçoivent la liste et un test Playwright qui la rejoue, avec `TODO` là où tu as tapé quelque chose et une dernière ligne à compléter avec ce qui devrait arriver. Markspot n'installe pas Playwright : le test sert à un projet qui l'utilise.

Les cadres, l'intérieur des composants web, le survol, le glisser et le défilement ne sont pas enregistrés. Une requête échouée d'une page que tu as quittée pendant l'enregistrement n'est pas reliée à son étape. Après la 30e étape, une requête qui échoue plus d'une seconde plus tard n'est pas reliée.

Un ancien programme local accepte la note mais retire ses étapes : Markspot le signale. Mets markspot à jour, puis enregistre les étapes à nouveau.

### Dessiner sur la capture

Tu dessines à la souris sur la capture de la boîte. Les outils :

- « Stylo », « Flèche » et « Rectangle » ;
- deux couleurs, « Rouge » et « Jaune » ;
- « Annuler le trait » retire le dernier trait.

Le dessin est fondu dans le gros plan que Claude reçoit.

### Déplacer les panneaux

La boîte de commentaire et la fiche d'une note se déplacent par leur barre du haut. Un double-clic sur la barre les remet à leur place. Au clavier, une fois la barre sélectionnée, les flèches les déplacent de 10 pixels (40 avec Maj).

### Les pastilles et la fiche d'une note

Chaque note a une pastille numérotée sur la page, posée sur l'élément marqué. Un clic sur la pastille ouvre sa fiche : le commentaire, l'état et la réponse de Claude quand il l'a réglée. « Fermer » la referme.

Une note a un de ces états :

- « En attente » : le programme local ne l'a pas encore reçue (version d'essai, ou programme pas encore lancé). Elle part toute seule à la prochaine connexion ;
- « Copiée » : tu l'as copiée pour la coller ailleurs. Une modification lui rend son état d'avant ;
- « Ouverte » : à régler ;
- « Réglée » : la fiche montre « Réponse de Claude » avec sa réponse, ou « Réglée par toi ».

« Marquer réglée » et « Rouvrir », dans la fiche comme dans le menu, changent l'état à la main. Dans la fiche, « Modifier » change le commentaire et la priorité d'une note pas encore réglée (Échap annule), et « Supprimer » retire la note après un second clic sur « Confirmer la suppression ». Échap, « Modifier » ou 5 secondes sans clic annulent la confirmation.

Quand Claude a réglé la note, sa fiche peut aussi montrer :

- « Avant » et « Après » : la capture de la note et une capture du même élément après la correction, avec un curseur. Recharge la page, puis ouvre Markspot dessus : la capture est prise à ce moment, ou à l'ouverture de la fiche si l'élément était hors de la fenêtre. Elle reste dans ce navigateur ;
- « Comparer sur la page » : pose la capture « Avant » sur l'élément tel qu'il est maintenant, à sa place et à sa taille réelle. « Curseur » coupe la capture, « Transparence » l'estompe, et les flèches, Début et Fin déplacent le réglage. La capture suit l'élément quand tu fais défiler la page. Échap ou « Fermer » ramène la fiche. La capture contient ce que tu as dessiné dessus et les rectangles sombres qui cachent les parties sensibles. Si la barre prévient que la largeur de la fenêtre ou le zoom a changé depuis la note, la page peut être disposée autrement et la capture peut être décalée. Le bouton est désactivé quand l'élément a disparu ou est caché, ou quand la taille de la fenêtre n'est pas connue, comme dans une note préparée par un agent ;
- « Fichiers changés » : chaque fichier avec ses lignes ajoutées et retirées. Clique sur un fichier pour voir son diff, coupé après 200 lignes ;
- « Annuler ce changement » : envoie une nouvelle note au projet de la session qui a fait la correction. Markspot compare d'abord les fichiers. Si aucun n'a changé depuis, Claude applique l'inverse des diffs ; sinon il ne change rien et la fiche dit pourquoi. Une autre correction dans le même fichier compte comme un changement, tout comme un lien ou un dossier à la place du fichier. Le texte de cette demande ne se modifie pas : supprime la note pour y renoncer.

Une note plus ancienne, ou une session qui ne donne pas ses changements, ne montre que la réponse.

### Vérifier une correction

Recharge la page après une correction, puis ouvre Markspot dessus : chaque note réglée par Claude ou Codex est vérifiée, et l'est de nouveau quand tu ouvres sa fiche. La pastille prend un signe et la fiche un mot :

- « Changé » (≠) : l'élément est là, et ses styles, son texte ou ses attributs diffèrent de la note. La fiche liste chaque écart, avant et après, tel que le navigateur le donne (`rgb(…)` pour une couleur) ;
- « Rien n'a changé » (=) : l'élément montre les mêmes valeurs. Ce n'est pas un échec : la correction peut porter sur un survol, un script ou un autre élément ;
- « Introuvable » (?) : le sélecteur de la note ne trouve aucun élément, ou en trouve plusieurs.

« Répondre », à côté du résultat, renvoie la note. « Vérifier de nouveau » relit l'élément, pour une page qui n'était pas prête. Aucune note n'est rouverte toute seule, et rien de la vérification n'est enregistré ni envoyé.

Ce que la vérification ne dit pas :

- elle compare à la note telle que tu l'as écrite, même après plusieurs réponses, et dit que quelque chose a changé, pas que c'est le bon changement ;
- quand la fenêtre ou le zoom n'est plus le même, seuls comptent le texte, les attributs et l'apparence de l'élément : police et graisse, couleurs, bordure, ombre et opacité. La largeur et la hauteur de l'élément sont ignorées. Si un autre style diffère, comme la taille du texte ou la marge intérieure, il n'y a ni signe ni mot : la fenêtre seule peut l'expliquer. À un autre zoom, l'épaisseur d'une bordure ne compte pas non plus. Remets la fenêtre à sa taille, puis « Vérifier de nouveau ». Une couleur changée par une règle `@media` sur la largeur donne encore « Changé » ;
- elle ne vérifie pas une question (`?`), une note que tu as réglée à la main, une demande d'annulation, une correction annulée, une note préparée par Claude Desktop ou Claude Code (elle n'a aucun style à comparer), ni une note dont un message du fil est illisible.

### Répondre à Claude

Dans la fiche d'une note réglée, « Répondre » prend une nouvelle capture de l'élément, avec les mêmes masques que la première, et la montre au-dessus d'un champ. Écris ce qui ne va toujours pas, puis Entrée ou « Renvoyer à Claude » (« Renvoyer à l'agent » quand Codex est installé ou écoute) : la note est de nouveau ouverte avec tout son fil (ton commentaire, les réponses de Claude, les tiennes), et elle part à la session choisie dans « Envoyer à ». Si aucune session n'écoute, la réponse est gardée et le menu le dit : envoie la note plus tard avec « Envoyer à Claude ». « Annuler », Échap ou la fermeture de la fiche jettent la réponse et sa capture. Quand l'élément n'est pas à l'écran, la réponse part sans capture et la fiche le dit. Une demande d'annulation n'accepte pas de réponse : refais la demande depuis la fiche de la correction.

### Suivre un ticket GitHub ou Linear

Dans la fiche d'une note, « Lier un ticket » prend l'adresse d'un ticket qui existe déjà : `https://github.com/owner/repo/issues/42` ou `https://linear.app/…/issue/ABC-123`. La note garde ce lien. « Délier » le retire, sans rien changer au ticket.

Rien ne sort de ton ordinateur tant que tu n'as pas coché « Synchroniser les notes de ce site avec leurs tickets ». Le choix se fait pour chaque site, sur chaque ordinateur. Si tes ordinateurs partagent un dossier de notes, un lien fait sur l'un se voit sur les autres, qui ne le suivent qu'après un clic sur « Lier ici aussi ». Ensuite :

- quand une note liée est réglée, la réponse est ajoutée en commentaire au ticket, une seule fois, avec ton compte. Les secrets connus sont masqués, et le texte est dans un bloc de code : une mention ou un lien n'y a aucun effet ;
- la fiche montre si le ticket est ouvert ou fermé, et ses trois derniers commentaires. Le ticket est lu quand tu ouvres la fiche, au plus une fois par minute ;
- Markspot ne ferme jamais un ticket, et un ticket fermé ne règle pas la note. C'est à toi de le faire ;
- Claude ne reçoit ni le lien ni les commentaires du ticket. Ce ne sont pas des messages de toi.

Une note réglée avant la liaison, ou avant que tu actives la synchronisation, reste comme elle est : sa réponse ne part pas. C'est pareil pour une note réglée sur un ordinateur où tu ne l'as pas liée, par exemple quand Claude travaille sur un autre ordinateur d'un dossier de notes partagé. Si le réseau ou l'accès manque, la note marche comme d'habitude et la fiche dit ce qui ne va pas. La réponse part à la prochaine ouverture de la fiche, ou quand le navigateur relance le programme local. Si un essai a été coupé et que tu as changé de compte depuis, la fiche te demande de reconnecter le premier compte, pour que la réponse ne soit pas ajoutée deux fois.

Pour GitHub, Markspot passe par [GitHub CLI](https://cli.github.com) : installe-le et lance `gh auth login`. Pour Linear, crée une clé API personnelle dans Linear, puis lance `markspot linear login` dans un terminal et colle-la. La clé va dans le trousseau de ton système (sous Linux, il faut `secret-tool`). Avec `markspot link`, tout cela se passe sur l'ordinateur relié. GitHub Enterprise n'est pas pris en charge.

### Poser une question

Une note, ou une réponse, qui commence par `?` est une question : « ? pourquoi ce bloc a-t-il une marge de 37 px ? ». Claude a pour consigne de répondre sur la pastille et de ne changer aucun fichier. C'est une consigne donnée à Claude, pas un verrou sur tes fichiers.

### Le menu des notes

Si le programme local n'est pas installé sur ce poste, le menu commence par « Installer Markspot sur ce poste » et un bouton qui ouvre la [page d'installation](#page-dinstallation). D'ici là, tes notes restent dans le navigateur, « Envoyer à Claude » est désactivé et « Copier pour Claude » marche.

Le bouton en haut à droite de la page (« 1 note », « 3 notes ») compte les notes de la page et ouvre le menu. Le menu a deux vues, « Cette page » et « Tout le site ». Il s'ouvre sur « Tout le site » quand la page n'a aucune note et que le site en a.

Dans « Cette page » :

- un clic sur une note va à sa pastille ;
- « Modifier » change le commentaire et la priorité, « Enregistrer » les garde ;
- « Marquer réglée » ou « Rouvrir » change son état ;
- « Supprimer » retire cette note seule, après « Oui, supprimer » (« Non » ou Échap annule) ;
- « Envoyer à » choisit la session Claude Code qui reçoit les notes, et « Rafraîchir » relit la liste (voir plus bas) ;
- « Envoyer à Claude » envoie les notes ouvertes à cette session ;
- « Copier », sur une note, et « Copier toutes les notes ouvertes » copient pour un autre agent (voir [Copier pour Claude](#copier-pour-claude)) ;
- « Créer une issue GitHub », sur une note ouverte, ouvre un ticket déjà rempli (voir [plus bas](#créer-une-issue-github-ou-un-ticket-linear)) ;
- « Effacer les notes réglées » retire les notes réglées de la page ;
- « Tout effacer sur cette page » retire toutes les notes de la page, après « Oui, effacer » (« Non, garder » annule).

« Tout le site » montre toutes les notes de la même origine (ouvertes, en attente et réglées), groupées par page avec son titre et son adresse. C'est là qu'on retrouve une note laissée sur une page dont l'adresse n'existe plus, comme un brouillon. De là :

- « Envoyer », sur une note d'une autre page, envoie cette note seule ;
- « Envoyer 3 notes de tout le site » envoie toutes les notes ouvertes du site ;
- « Marquer réglée », « Modifier » et « Supprimer » marchent comme dans « Cette page » ;
- le titre d'une autre page l'ouvre dans un nouvel onglet.

« Grouper par », dans les deux vues, range les notes par page, par priorité ou par composant. Le composant est le fichier source que la page donne en développement, sinon le nom du composant : avec React 19, c'est souvent le nom seul. Les notes qui n'en ont pas sont sous « Autres ». « Envoyer ce groupe » envoie les notes ouvertes du groupe, et aucune autre. Le choix dure jusqu'à ce que tu quittes ou recharges la page.

Seules les notes de la page ouverte ont une pastille. Les notes d'un autre site n'apparaissent jamais. Un fichier local (`file://`) ne montre que ses propres notes.

### Revue de design

« Revue de design », en haut du menu des notes, cherche dans toute la page les valeurs écrites en dur alors qu'une variable CSS existe déjà. Elle regarde les couleurs (texte, fond, bordures), `font-size`, `padding`, `margin`, `gap` et `border-radius`, et les compare aux valeurs finales des variables de `:root` :

- `=` et un contour plein : la valeur est celle d'une variable, qui devrait la remplacer ;
- `≈` et un contour en tirets : la valeur est proche de celle d'une variable, sans doute par erreur. Proche veut dire 1 px au plus et un huitième de la variable au plus (15 px pour 16 px, mais pas 3 px pour 4 px), ou 4 sur 255 au plus sur chaque canal d'une couleur.

La liste groupe sur une ligne la même valeur d'une règle CSS, avec son nombre d'éléments :

```
.cta     12 éléments   color: #1d4ed8 = var(--brand-600)
.card     4 éléments   padding: 15px ≈ var(--space-4) (16px)
```

Un clic sur une ligne va à son premier élément et ouvre la boîte « Nouvelle note », déjà remplie. Change le texte si tu veux, puis enregistre : d'ici là, aucune note n'existe. Clique de nouveau sur « Revue de design », ou appuie sur Échap, pour quitter le mode. Le résultat est une photo de la page à ce moment : éteins et rallume le mode pour relire la page. Rien ne change dans la page, et rien ne tourne quand le mode est éteint.

Une valeur qui passe par `var()` n'est jamais listée, même à côté d'une valeur fixe (`padding: 15px var(--space-4)`). Le nom d'une variable dit à quoi elle sert : `--space-4` n'est pas proposée pour un `font-size`. Une variable dont le nom ne dit rien n'est proposée que si elle est égale. Une variable qui n'a pas la même valeur sur l'élément que dans `:root` n'y est pas proposée. La revue ignore :

- `0`, `auto`, `inherit`, `currentColor`, `transparent`, les pourcentages, et les longueurs en `em`, `vw` ou `vh` ;
- les valeurs qu'une animation en cours remplace ;
- les éléments cachés, les pseudo-éléments (`::before`), les cadres et le shadow DOM de la page ;
- les règles sous `@container` ou `@scope` ;
- les feuilles de style d'une autre origine, qui ne sont pas lisibles. Le menu dit combien il y en a. Une variable déclarée seulement là n'est pas connue.

Sur une page sans variable de couleur ou de taille dans `:root`, le menu le dit et n'encadre rien.

### Les boutons express

À côté du menu, des boutons font la même chose en un clic, pour la page ouverte seulement :

- « Envoyer à Claude », ou « Copier pour Claude » quand le programme local n'est pas installé ;
- « Tout régler » marque toutes les notes ouvertes réglées. « Annuler » les rouvre pendant 8 secondes ;
- « Exporter » ouvre l'export ;
- « Effacer réglées » ;
- « Tout effacer », avec la même confirmation que dans le menu.

### Envoyer les notes à Claude

« Envoyer à Claude » passe les notes ouvertes de la page à une session Claude Code.

La liste « Envoyer à » montre les sessions qui écoutent, par le nom de leur projet (le dossier de la session). Quand une session Codex écoute aussi, chaque choix nomme son agent, par exemple « site (Codex) », et le bouton dit « Envoyer à l'agent » (voir [Avec Codex](sending-notes.fr.md#avec-codex)). Le choix est gardé par site. S'il n'y a qu'une session, l'envoi part sans choisir ; s'il y en a plusieurs et aucun choix, la page demande de choisir. Un projet choisi qui n'écoute plus reste dans la liste avec « (n'écoute pas) » : l'envoi l'attend jusqu'à 24 heures.

« Rafraîchir » relit la liste et dit combien de sessions écoutent. Quand la liste dit « Aucune session n'écoute », lance-en une : voir [Dans Claude Code](#dans-claude-code).

Quand un même projet écoute sur deux postes (le même dossier sous Linux et sous Windows), la liste montre les deux avec le nom du poste, par exemple « site (PORTABLE) », et l'envoi ne va qu'au poste choisi.

### Copier pour Claude

« Copier pour Claude » met des notes dans le presse-papiers, prêtes à coller dans Claude Code, Codex ou un autre outil. Il marche sans le programme local : c'est ce que l'extension offre dès qu'on l'ajoute. Le bouton est dans la boîte « Nouvelle note » (il enregistre aussi la note), dans la fiche d'une note et dans le menu des notes, où « Copier toutes les notes ouvertes » fait un seul bloc numéroté.

- Le texte est en Markdown : ton commentaire, l'adresse de la page, le sélecteur, le texte visible, les attributs, les styles et l'endroit où ils sont écrits, l'accessibilité, la zone marquée, la taille de l'écran, le composant avec son fichier source quand la page les donne, et les erreurs et requêtes jointes. Les secrets de l'adresse sont masqués, et ce qui est tapé dans un champ n'est jamais copié.
- Quand une note a un fil, ses messages suivent ton commentaire, dans l'ordre.
- « JSON », dans le menu, copie les mêmes notes au format de l'export, sans les images.
- Une copie ou un export contient tout le fil, même très long. Si le programme local ne peut pas donner les messages les plus anciens, la copie dit combien il en manque.
- « Copier la capture », dans la boîte et dans la fiche, copie le gros plan avec ton dessin. Le navigateur ne le permet que sur une page en `https` ou sur `localhost`.

Une note copiée affiche « Copiée ». La marque reste dans ce navigateur.

### Copier un résumé pour une pull request

Quand la vue a des notes réglées, « Copier le résumé pour une PR » les met dans le presse-papiers en Markdown : un titre par composant, une ligne par note avec sa priorité, ton commentaire et la réponse de Claude, puis les fichiers changés.

```markdown
## Corrections visuelles (3 notes)

### PricingCard.tsx
- [blocker] Texte illisible : couleur passée à var(--ink-900). Contraste 9,1:1.
- [polish] Marge trop grande : 37 px → var(--space-4).

### Header.tsx
- Menu coupé sur mobile : débordement corrigé.

Fichiers : src/components/PricingCard.tsx, src/components/Header.tsx
```

Les notes ouvertes, les questions, les demandes d'annulation et les corrections annulées n'y sont pas. Une note réglée à la main n'a que son commentaire, et un commentaire est coupé après 90 caractères. Les adresses locales, les chemins absolus et les secrets connus sont remplacés : relis le texte avant de le publier, car un chemin avec des espaces et sans guillemets peut n'être caché qu'en partie, et un secret de forme inconnue passe.

### Créer une issue GitHub ou un ticket Linear

« Créer une issue GitHub », dans la fiche d'une note ouverte et sur sa ligne dans le menu des notes, fait de la note un ticket pour quelqu'un d'autre. Il marche sans le programme local et sans jeton.

1. Écris le dépôt sous la forme `propriétaire/nom`, ou colle son adresse. Pour Linear, colle l'adresse d'une équipe, comme `https://linear.app/acme/team/ENG/active`. Le choix est gardé pour le site (pour un fichier local, pour ce fichier seulement), et le bouton devient « Créer un ticket Linear » pour une équipe.
2. Clique sur « Ouvrir ». Markspot copie le gros plan, puis ouvre un onglet avec le titre et le texte déjà remplis. Dans le champ, Entrée mène à ce bouton.
3. Colle la capture dans le ticket, relis-le et valide-le toi-même.

Le texte part chez GitHub ou Linear dès l'ouverture de l'onglet, avant que tu valides. Dans un dépôt public, tout le monde peut ensuite lire le ticket.

- Le ticket contient ton commentaire, l'adresse de la page, le sélecteur, le composant avec son fichier source, les styles et l'endroit où ils sont écrits. Les secrets connus sont masqués, et ton dossier personnel devient `~/` dans un chemin.
- Les erreurs de la page, le texte et les attributs de l'élément, le titre de la page et le fil restent dans Markspot.
- Une adresse a une longueur maximale. Une note trop longue perd d'abord l'endroit où ses styles sont écrits, puis les styles, puis la fin du commentaire, et le ticket dit qu'il est raccourci.
- Si le commentaire a changé ailleurs depuis que tu as ouvert la note, rien ne s'ouvre : Markspot montre le nouveau, à lire d'abord.
- Seul le gros plan pris avec la note est copié, pas celui d'une réponse. Pour une note écrite par un agent, ou non signée, aucun n'est copié, ni avec un programme local plus ancien que l'extension : Markspot ne peut pas confirmer son masquage. Le navigateur ne copie une image que sur une page en `https` ou sur `localhost` ; sinon, le message dit que la capture n'est pas copiée.
- GitHub Enterprise n'est pas pris en charge.

### Exporter les notes

Clic droit sur l'icône Markspot, « Exporter les notes », ou le bouton « Exporter ». Une page de l'extension rassemble les notes que le programme local n'a pas encore reçues, chacune avec ses deux images et son état, dans un fichier JSON (format `markspot-export`), puis le télécharge. Les notes qui ont un fil y sont aussi, quel que soit leur site, avec tous leurs messages mais sans leurs captures, qui restent dans le dossier des notes. Les autres notes déjà reçues sont seulement dans ce dossier. Si le téléchargement est annulé, la page garde un lien pour le refaire.

### Changer la langue

L'interface est en anglais par défaut, et aussi en français. Clic droit sur l'icône Markspot, puis « Options » : sous « Langue », « Auto (langue du navigateur) » prend le français si le navigateur est en français et l'anglais sinon, « English » et « Français » fixent la langue. Le choix est gardé dans le navigateur. Les pages où le mode annotation est ouvert changent tout de suite : la barre, le menu des notes et la fiche ouverte. Une nouvelle note en cours d'écriture et une modification en cours gardent leur texte. Une note réglée à la main reçoit « Réglée à la main. » ou « Resolved by hand. » selon la langue du moment. La question de `markspot launch` suit la langue du terminal (`LC_ALL`, `LC_MESSAGES` puis `LANG`), ou celle du système si aucune n'est définie : en français si elle commence par `fr`, en anglais sinon.

### La page d'options

Clic droit sur l'icône Markspot, puis « Options ». La langue, « Écouter dès le chargement sur localhost » et les tailles d'écran sont gardées dans le navigateur. Les trois autres options, décrites plus bas, sont gardées dans le dossier des notes et signées : chaque poste qui utilise ce dossier avec la même clé les suit. Elles n'apparaissent que lorsque l'extension est reliée au programme local : la version d'essai ne les a pas.

### Écouter dès le chargement

« Écouter dès le chargement sur localhost » garde aussi les erreurs et les requêtes échouées qui arrivent pendant le chargement d'une page, sur `localhost`, `*.localhost`, `127.0.0.1` et `[::1]`. L'option est éteinte par défaut. Le navigateur ne le permet que dans un onglet où tu as déjà appuyé sur Alt+C : ça marche ensuite à chaque rechargement, tant que l'onglet reste sur le même site. La boîte dit alors « Liste depuis le chargement de la page. »

### Choisir les tailles d'écran

« Tailles d'écran » contient les largeurs qu'utilise « Joindre d'autres tailles d'écran » : 375, 768 et 1440 px au départ. Écris un à cinq nombres entiers de 200 à 4000, séparés par des virgules, des points-virgules ou des espaces. Une largeur écrite deux fois n'est gardée qu'une fois, et le champ montre alors la liste telle qu'elle est enregistrée. Si un des nombres n'est pas valide, ou s'il n'y en a aucun, rien n'est enregistré, et la page le dit.

### Écoute permanente

Avec « Écoute permanente », une session qui lance `markspot listen` reste disponible tant qu'elle est ouverte, et se réveille quand des notes sont envoyées. L'option est désactivée par défaut : la session cesse alors d'écouter après une heure sans note. Un changement s'applique aux sessions qui écoutent déjà. `--timeout` passe toujours avant l'option. Il faut le programme local 0.6.1 ou plus récent sur le poste qui écoute. Sous Windows, une session tuée peut laisser sa commande à l'écoute : arrête-la dans le Gestionnaire des tâches.

### Choisir le réveil automatique

« Réveil automatique », dans la page d'options, règle ce que fait `claude` quand il lance une session. « Demander à chaque fois » pose la question « Markspot écoute cette session ? » (le choix par défaut). « Toujours écouter Markspot » lance Claude avec Markspot, et « Jamais » le lance sans Markspot, les deux sans demander. « Toujours » pose quand même la question quand Claude démarre avec `--dangerously-skip-permissions`.

### Audit : laisser Claude envoyer des notes

Coche « Claude Desktop et Claude Code peuvent envoyer des notes » sous « Audit », dans la page d'options, pour laisser Claude Desktop, ou une session Claude Code munie d'un outil de navigateur, préparer des notes sur une page et les envoyer à une session Claude Code (voir [Faire auditer un site par Claude](#faire-auditer-un-site-par-claude)). L'option est décochée par défaut. Une telle note affiche « De Claude Desktop » ou « De Claude Code » dans sa fiche et sous son commentaire dans le menu des notes. Lis chaque note avant de l'envoyer, surtout sur un site qui n'est pas le tien.

### La version d'essai

`node build.mjs --trial <dossier>` construit une extension qui marche sans programme local ni Claude Code. Les notes restent dans le navigateur ; l'export permet de les donner à Claude. Le bouton « Envoyer à Claude » n'y est pas. Quand la version complète remplace l'essai dans le même dossier (`node build.mjs --out <dossier>` puis « Recharger » dans `chrome://extensions`), les notes de l'essai partent au programme local. Ne supprime pas l'extension d'essai : ses notes partiraient avec elle.

## Dans Claude Code

### Régler les notes

Dis « règle mes annotations ». Le skill `markspot` prend les bloquantes d'abord, puis les normales, puis les finitions, et lit ensemble les notes d'un même composant. Pour chaque note ouverte :

1. il lit la note, son élément et ses deux images ;
2. il trouve le fichier source dans le dépôt ;
3. il corrige ce que demande le commentaire, ou ta dernière réponse, et seulement ça ;
4. il vérifie dans le navigateur (MCP `chrome-devtools`) ;
5. il règle la note avec une réponse courte, que tu lis dans la fiche.

Une note qu'il ne peut pas régler reste ouverte, avec la raison.

### Recevoir les envois

Une session reçoit les envois de « Envoyer à Claude » de deux façons, décrites dans [Envoyer les notes à Claude](sending-notes.fr.md) :

- le mode écoute : dis « écoute mes annotations ». Claude lance `markspot listen` en tâche de fond, qui ne consomme aucun jeton pendant l'attente ;
- le réveil automatique : après `markspot install`, lance `claude` comme d'habitude et réponds `o` (sans réponse en 5 s, c'est non) à « Markspot écoute cette session ? », ou lance `markspot claude`. Pour ne plus voir la question, voir [Choisir le réveil automatique](#choisir-le-réveil-automatique). La session apparaît d'elle-même dans « Envoyer à » et se réveille à chaque envoi (canaux de Claude Code, aperçu de recherche). Un envoi que Claude n'ouvre pas en 2 minutes revient dans la file.

### Les outils MCP

Le serveur MCP `markspot` donne cinq outils à Claude, et trois de plus quand « Claude Desktop et Claude Code peuvent envoyer des notes » est coché (voir [Faire auditer un site par Claude](#faire-auditer-un-site-par-claude)) :

- `markspot_list_annotations` : les notes, avec leur numéro, leur état, leur priorité, l'origine du site, le composant et le commentaire. Il peut ne garder qu'une priorité. Le commentaire d'une note que tu n'as pas écrite (Claude Desktop ou Claude Code, ou une note sans signature valable) n'est que dans `markspot_get_annotation`, avec un avertissement ;
- `markspot_get_annotation` : une note complète, avec son auteur, tout son fil, la page, l'élément, les erreurs et requêtes jointes, avec les extraits de réponse que tu as laissés, les étapes enregistrées avec leur test Playwright, et ses images, celles de ta dernière réponse s'il y en a une (une note de Claude Desktop ou de Claude Code peut n'en avoir aucune) ;
- `markspot_resolve_annotation` : règle une note avec une réponse, qui rejoint le fil, et, si des fichiers ont changé, leurs diffs (`changes`). À chaque tour, la première réponse gagne, même si deux sessions répondent en même temps ;
- `markspot_clear_annotations` : efface les notes réglées, ouvertes ou toutes ;
- `markspot_wait_for_annotations` : attend une nouvelle note écrite par toi, pour un client qui ne lance pas de commande en tâche de fond. Codex écoute avec cet outil.

La liste donne le nom du composant, un seul mot qui vient de la page et que Claude vérifie. Les autres données de la page (adresse, titre, texte, attributs) arrivent dans un bloc à part, et les erreurs et requêtes jointes dans un autre : Claude les traite comme des données écrites par le site et n'obéit à aucune consigne qui s'y trouve.

## Faire auditer un site par Claude

Une fois « Claude Desktop et Claude Code peuvent envoyer des notes » coché, tu peux demander à Claude Desktop, ou à une session Claude Code munie d'un outil de navigateur, d'auditer un site et d'envoyer ses notes à une session Claude Code qui écoute. La mise en place est dans [Envoyer les notes à Claude](sending-notes.fr.md#faire-auditer-un-site-par-claude).

Celui qui audite reçoit trois outils :

- `markspot_list_sessions` : les sessions qui écoutent une page, la même liste que « Envoyer à », avec celles qui agissent sans demander : elles refusent les notes de Claude Desktop et de Claude Code. Claude te demande laquelle reçoit les notes ;
- `markspot_create_annotation` : une note sur un élément, avec un sélecteur CSS, le texte de l'élément, un commentaire et, s'il en a, des captures PNG. Créer une note n'envoie rien ;
- `markspot_send` : envoie les notes ouvertes que tu as choisies, toutes d'une même page, à la session choisie, par le même envoi signé que « Envoyer à Claude ».

Claude te montre les notes préparées en liste numérotée et n'envoie que les numéros que tu confirmes. Lis chaque note avant de confirmer les numéros à envoyer, surtout sur un site qui n'est pas le tien : une page peut cacher du texte écrit pour influencer une IA. Une fois les notes réglées par la session, Claude lit les réponses, revérifie la page et propose un autre passage.

Les outils apparaissent quelques secondes après que tu as coché l'option et disparaissent quand tu la décoches. Si Claude ne met pas sa liste à jour, relance-le. Un appel fait quand l'option est décochée est refusé.

### Consignes à copier

Remplace l'adresse et le nom de la session (« site »). Lis chaque note avant de l'envoyer, surtout sur un site qui n'est pas le tien.

Accessibilité :

```text
Audite l'accessibilité de https://staging.exemple.ca : contraste, textes alternatifs, étiquettes des champs,
ordre des titres, focus au clavier. Prépare une note Markspot par problème, avec la valeur mesurée
et le changement proposé. Montre-moi la liste numérotée, puis envoie celles que je choisis à ma session « site ».
```

Mobile :

```text
Audite https://staging.exemple.ca sur mobile, à 390 px de large : contenu qui déborde, texte trop petit,
boutons trop proches ou de moins de 44 px, menus qui cachent la page. Prépare une note Markspot par problème.
Montre-moi la liste numérotée, puis envoie celles que je choisis à ma session « site ».
```

Textes :

```text
Audite les textes de https://staging.exemple.ca : fautes, boutons peu clairs, information manquante, mots qui
changent d'une page à l'autre. Prépare une note Markspot par problème, avec le texte proposé.
Montre-moi la liste numérotée, puis envoie celles que je choisis à ma session « site ».
```

## Les commandes

Après `npm install -g markspot`, la commande `markspot` est dans le `PATH`. `install` écrit aussi un lanceur : `~/.config/markspot/bin/markspot` sous Linux, `~/Library/Application Support/markspot-key/bin/markspot` sous macOS et `%LOCALAPPDATA%\markspot-key\bin\markspot.bat` sous Windows. Depuis un clone du dépôt, `node dist/cli.js` fait la même chose.

- `markspot install` : installe le programme local pour Chrome et Brave, la fonction `claude` du shell, le serveur MCP dans Claude Code, le skill et la clé qui signe les envois. Options : `--agent` pour [Codex](installation.fr.md#avec-codex), `--browser`, `--chrome-profile`, `--cdp`, `--data-dir`, `--key-file` pour reprendre la clé de l'autre poste, `--no-shell` et `--shell` (voir les [options d'installation](installation.fr.md#options-dinstallation)). Relance-le après chaque mise à jour : il refait seulement les étapes qui ont changé ;
- `markspot key` : affiche la clé d'envoi de ce poste, à recopier une fois sur l'autre. Garde-la secrète ;
- `markspot doctor` : vérifie chaque étape de l'installation, l'accès en écriture au dossier des notes et, avec `--cdp`, l'aller-retour entre l'extension et le programme local ;
- `markspot uninstall` : défait chaque étape, puis supprime les notes et les dossiers de Markspot (un dossier de notes choisi avec `--data-dir` reste) ;
- `markspot listen [--name <projet>] [--url <adresse>] [--timeout <secondes>]` : attend un envoi. Code 0 quand des notes arrivent, 2 après le délai (une heure par défaut, sans limite avec l'[écoute permanente](#écoute-permanente)), 4 quand T3 Code remet déjà les notes à cette session ;
- `markspot link [--port <n>] [--url <adresse https>]` : prend les notes d'un navigateur sur un autre ordinateur. Affiche le lien à coller dans la page « Installation » ;
- `markspot linear login` et `markspot linear logout` : garde ta clé API Linear dans le trousseau de ton système, ou la retire (voir [Suivre un ticket GitHub ou Linear](#suivre-un-ticket-github-ou-linear)) ;
- `markspot launch [options de claude]` : ce que lance la fonction `claude` ajoutée par `install` (la question, puis claude avec ou sans Markspot) ;
- `markspot claude [options de claude]` : lance Claude Code avec le canal Markspot, en mode « demande avant chaque commande » sauf si tu choisis un autre mode ;
- `markspot mcp` et `markspot host` : lancés par Claude Code ou Codex et par le navigateur, jamais à la main.

## Deux postes

La page « Installation » a une partie « Claude Code sur un autre ordinateur » : colles-y le lien affiché par `markspot link`, et tes notes vont à cet ordinateur. Les étapes sont dans [Utiliser Markspot avec un autre ordinateur](other-computers.fr.md#claude-code-sur-un-autre-ordinateur).

Avec un dossier partagé : pour annoter sous Windows et laisser Claude Code régler les notes depuis Linux (ou l'inverse), les deux postes utilisent le même dossier de notes sur un partage réseau : installe avec `--data-dir <chemin du partage>` sur le poste qui ne garde pas le dossier. Le détail est dans [Deux postes, un seul dossier de notes](other-computers.fr.md#deux-postes-un-seul-dossier-de-notes).
