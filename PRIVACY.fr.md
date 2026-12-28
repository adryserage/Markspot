# Politique de confidentialité de Markspot

English: [PRIVACY.md](PRIVACY.md)

Date d'entrée en vigueur : 27 décembre 2026.

Markspot est une extension Chrome et un programme local. Tu t'en sers pour laisser des notes sur des pages web, à l'intention de ta propre session Claude Code ou Codex. Cette politique couvre l'extension publiée sur le Chrome Web Store et le paquet npm `markspot`.

## Ce que Markspot traite

Quand tu annotes une page, Markspot enregistre :

- l'adresse et le titre de la page ;
- l'élément que tu as marqué : son sélecteur, son texte visible, ses attributs utiles, ses styles calculés et, pour ces styles, la déclaration CSS d'origine (avec ses variables, son sélecteur et le fichier de sa feuille de style, quand la page laisse l'extension la lire), son accessibilité : rôle, nom accessible, états (désactivé, déplié, coché) et contraste du texte, avec le rôle et le nom de cinq ancêtres et de cinq enfants directs au plus. Ce que tu tapes ou choisis dans un champ n'est jamais lu comme un nom ;
- la taille de la fenêtre du navigateur ;
- si tu coches « Joindre d'autres tailles d'écran », décoché par défaut, les valeurs CSS de cet élément qui changent aux largeurs choisies dans les options. Aucune capture n'est prise à ces tailles ;
- deux captures de l'onglet visible : un gros plan de la zone, et l'écran entier avec la zone encadrée ;
- ton commentaire, et le dessin que tu ajoutes à la capture s'il y en a un ;
- quand tu réponds à Claude : ta réponse et deux nouvelles captures du même genre, prises au clic sur « Répondre », si l'élément est à l'écran. Les réponses de Claude sont gardées avec la note ;
- sur un site en développement, le nom du composant et le chemin du fichier source que l'outil de build expose ;
- si tu laisses « Joindre à la note » coché, les erreurs de console et les requêtes échouées de la page, listées dans la boîte de commentaire ;
- si tu coches aussi « Joindre aussi les réponses en échec », les réponses qu'elle montre ;
- si tu cliques sur « Enregistrer les étapes », ce que tu fais dans la page jusqu'à l'arrêt de l'enregistrement, comme décrit plus bas.

Quand Claude règle une note, Markspot garde aussi :

- les diffs des fichiers que Claude a changés, avec leur chemin dans le projet, une empreinte de chaque fichier, et le nom du projet et de l'ordinateur, dans le dossier des notes. Les secrets de forme connue sont masqués dans les diffs ;
- une capture de plus de l'élément marqué, prise quand tu ouvres Markspot sur la page rechargée. Elle est couverte comme les autres et reste dans le stockage de l'extension, dans le navigateur, jusqu'à ce que la note soit supprimée ou rouverte.

Markspot n'enregistre pas dans la note le texte tapé dans les champs de formulaire, mais une capture montre les champs ordinaires tels qu'ils sont à l'écran (un nom, un courriel). Il ne lit pas les pages que tu n'as pas annotées, et il ne suit pas ta navigation.

Avant de garder une capture, Markspot couvre de rectangles pleins ce qui semble sensible : les champs remplis de mot de passe, de code à usage unique et de carte bancaire, les champs nommés comme un secret, les jetons et les clés de forme connue, et les cadres d'un autre site. L'image non couverte n'est jamais gardée. Markspot ne peut pas tout reconnaître : une capture peut encore montrer quelque chose de sensible. La boîte de commentaire, ou le formulaire de réponse, montre le gros plan avant l'enregistrement, pour que tu puisses annuler. Les captures que Claude Desktop ou Claude Code joint aux notes qu'il écrit ne sont pas couvertes.

### Erreurs de console et requêtes échouées

À partir du moment où tu actives le mode annotation dans une page, et jusqu'à ce que tu la quittes ou la recharges, même après Échap, Markspot garde les 50 derniers de ces événements dans la mémoire de la page elle-même : messages `console.error`, exceptions non rattrapées, promesses rejetées, et requêtes en échec ou avec un statut 4xx ou 5xx. D'une requête, il garde la méthode, l'adresse, le statut et la durée. Il ne lit jamais le corps ni les en-têtes de ce que la page envoie. D'un objet écrit dans la console, il ne garde que le type, car l'objet pourrait en contenir ; d'une erreur, il garde le nom, le message et les cinq premières lignes de la pile. Un message que le site écrit lui-même en texte est gardé comme texte, quoi que le site y ait mis.

Les réponses des 5 dernières requêtes au statut 4xx ou 5xx restent aussi dans la mémoire de la page, sans que leur texte soit lu. Pour savoir lesquelles il peut montrer, Markspot lit leur type et leur taille annoncée dans les en-têtes de la réponse, et ne garde ni l'un ni l'autre. Il ne lit le texte de ces réponses que si tu coches « Joindre aussi les réponses en échec » dans la boîte de commentaire. Cette case est décochée à chaque fois, même sur `localhost`. Seules les réponses en texte brut ou en JSON de 1 Mo au plus donnent un extrait : la réponse entière, avec ses secrets connus masqués. La boîte montre chaque extrait avant l'enregistrement, et tu peux le retirer. Ceux que tu laisses sont gardés avec la note, sur ton ordinateur, et ta propre session les lit avec le reste de la note.

Rien n'est gardé avant que tu actives le mode annotation, sauf si tu le choisis : l'option « Écouter dès le chargement sur localhost » est éteinte par défaut. Allumée, elle écoute dès le début les pages de `localhost` et de l'adresse propre à cet ordinateur, dans les onglets où tu as déjà activé le mode annotation.

Ces événements ne sortent de la page que lorsque tu ouvres la boîte de commentaire, qui les liste. Tu peux retirer chacun d'eux. « Joindre à la note » est coché par défaut sur `localhost` et décoché partout ailleurs ; décoché, aucun ne va dans la note. Les valeurs des paramètres d'adresse nommés comme un secret (`token`, `key`, `password`, `code`…) et les jetons de forme connue sont masqués, tout comme, dans un extrait, les valeurs JSON nommées comme un secret. Markspot ne peut pas reconnaître tous les secrets, et une réponse peut contenir des données personnelles, comme un nom ou un courriel : lis la liste et les extraits avant d'enregistrer.

### Étapes enregistrées

Markspot n'enregistre tes étapes qu'après un clic sur « Enregistrer les étapes » dans son menu. Une barre avec un point rouge reste dans la page pendant l'enregistrement. Il s'arrête quand tu cliques sur « Arrêter » ou appuies sur Alt+C, après 30 étapes, quand l'onglet va sur un autre site, ou quand tu fermes l'onglet ou le navigateur.

Une étape est un clic, un champ rempli, un choix dans une liste, la touche Entrée ou Échap, un formulaire envoyé, ou une page qui s'ouvre. Markspot garde le genre d'étape, le nom de l'élément (son étiquette ou son texte), un moyen de le retrouver dans la page, et l'adresse de chaque page. Seule la première adresse garde ses paramètres, masqués comme plus haut. Si une requête a échoué après une étape, l'étape porte aussi la méthode, l'adresse sans ses paramètres et le statut de la première.

Markspot n'enregistre jamais ce que tu tapes, l'option que tu choisis dans une liste, ni aucune autre touche. Mais un nom vient de la page : si la page répète ce que tu as tapé, sur un bouton « Supprimer Paris » ou dans le chemin d'une adresse, ce texte est dans l'étape.

Les étapes restent dans la mémoire du navigateur, pour cet onglet, afin de te suivre de page en page sur le même site. La boîte de commentaire les liste, et tu peux retirer chacune d'elles : une étape retirée n'est ni dans la note, ni dans le test qui en est tiré. Celles qui restent sont enregistrées dans la note. La copie du navigateur est supprimée quand tu enregistres la note, fermes le mode annotation, ou fermes l'onglet ou le navigateur.

## Où vont les données

- L'extension garde une note dans le stockage local du navigateur jusqu'à ce que le programme local la reçoive.
- Le programme local, lancé par le navigateur par native messaging, écrit les notes en fichiers JSON et PNG dans un dossier de ton ordinateur : `~/.local/share/markspot` sous Linux, `~/Library/Application Support/markspot` sous macOS, `%LOCALAPPDATA%\markspot` sous Windows, ou le dossier choisi avec `--data-dir`.
- Ta session Claude Code lit les notes quand tu le lui demandes. Ce que Claude Code envoie ensuite à Anthropic dépend de ton compte Claude Code et des conditions d'Anthropic, pas de Markspot. Si tu relies Claude Desktop, il peut lire les notes aussi, dans les mêmes conditions. Si tu as installé Markspot pour Codex, ta session Codex les lit de la même façon, et ce que Codex envoie à OpenAI dépend de ton compte Codex et des conditions d'OpenAI.

- Si tu colles un lien de `markspot link` dans la page « Installation », l'extension envoie plutôt tes notes et tes captures à ton autre ordinateur, à l'adresse du lien. Elle n'accepte que les adresses HTTPS et les adresses de cet ordinateur, comme l'entrée d'un tunnel SSH. Tu peux l'annuler sur la même page.
- Si tu cliques sur « Créer une issue GitHub » (ou « Créer un ticket Linear ») sur une note, puis sur « Ouvrir », Markspot ouvre un nouvel onglet de ton navigateur chez GitHub ou Linear. L'adresse de cet onglet contient le texte du ticket : ton commentaire, l'adresse de la page, et le sélecteur, le composant, le fichier source et les styles de l'élément. GitHub ou Linear reçoit ce texte dès l'ouverture de l'onglet, avant que tu valides le ticket, et ton navigateur peut garder l'adresse dans son historique. Ce qu'ils en font dépend de leurs conditions et de ton compte chez eux. Dans un dépôt public, tout le monde peut lire le ticket une fois validé. Les secrets de forme connue sont masqués. Un dossier personnel au début d'un chemin, qui contient ton nom d'utilisateur, devient `~/` dans l'adresse de la page, les données de l'élément et le commentaire d'un agent. Là, après un nom d'utilisateur sans dossier derrière (`/home/jeanne dupont est cassé`), les mots qui suivent sont retirés avec lui, jusqu'à une virgule, un point ou la fin de la ligne. Ton propre commentaire part comme tu l'as écrit, sauf les secrets masqués. Les erreurs de console et les requêtes échouées de la page, son titre, le texte et les attributs de l'élément, et le fil de la note n'y sont pas. Le gros plan masqué va seulement dans ton presse-papiers : il part quand tu le colles. Le dépôt ou l'équipe que tu as choisi est gardé pour chaque site dans le stockage de l'extension, dans le navigateur.

- Si tu lies une note à un ticket GitHub ou Linear et que tu coches « Synchroniser les notes de ce site avec leurs tickets », le programme local parle à GitHub ou à Linear pour les notes de ce site, avec ton propre compte :
  - quand une note liée est réglée, il ajoute au ticket un commentaire avec la réponse et le nom de l'agent qui l'a écrite. Les secrets connus sont masqués avant. Ton commentaire, tes captures, l'adresse de la page et les diffs ne partent pas ;
  - quand tu ouvres la fiche d'une note liée, ou avant d'ajouter une réponse, il lit le ticket : s'il est fermé, et ses commentaires. La fiche montre les trois derniers. Ils ne sont pas écrits sur le disque et n'arrivent pas à Claude.

  C'est éteint par défaut, pour chaque site et sur chaque ordinateur. Tout le monde peut lire les tickets d'un dépôt public. Ce que GitHub ou Linear fait de ces données dépend de ton compte chez eux et de leurs conditions. Pour GitHub, Markspot passe par GitHub CLI (`gh`) et ne lit jamais son jeton. Pour Linear, ta clé reste dans le trousseau de ton système et ne va qu'à Linear.

En dehors de ces choix de ta part, Markspot n'envoie rien à un autre serveur, et il n'envoie jamais rien au développeur. Il n'a ni télémétrie, ni mesure d'audience, ni publicité, ni compte. Sans lien vers un autre ordinateur, l'extension ne fait aucune requête réseau : pour ouvrir un ticket, c'est ton navigateur qui ouvre l'onglet. Le programme local n'ouvre aucun port réseau ; `markspot link`, que tu lances toi-même, n'écoute que sur l'adresse propre à cet ordinateur (127.0.0.1).

## Partage et vente

Le développeur ne recueille pas tes données : il n'y a donc rien à vendre ni à partager. Markspot n'utilise tes données que pour remettre tes notes à ta propre session Claude Code ou Codex, à Claude Desktop si tu le relies, et à GitHub ou Linear quand tu y ouvres un ticket ou, si tu actives la synchronisation, dans les tickets que tu lies. Ces données ne vont jamais au développeur.

## Garder et supprimer les données

Les notes restent sur ton ordinateur jusqu'à ce que tu les supprimes. Tu peux les supprimer dans l'extension (« Supprimer », « Effacer réglées », « Tout effacer ») ou en supprimant le dossier des notes. `markspot uninstall` supprime aussi les notes, sauf un dossier choisi avec `--data-dir`, qu'un autre ordinateur peut partager. Il retire aussi la clé Linear du trousseau, et le dit s'il n'a pas pu. Un commentaire ajouté à un ticket GitHub ou Linear y reste : supprime-le chez eux. Retirer l'extension de Chrome supprime ce qu'elle gardait dans le stockage du navigateur.

## Changements

Les changements de cette politique sont publiés dans ce fichier, avec une nouvelle date d'entrée en vigueur. L'historique est dans le journal des commits du dépôt.

## Contact

Pour une question sur cette politique, ouvre une issue sur https://github.com/adryserage/Markspot/issues.
