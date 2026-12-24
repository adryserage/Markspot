# Markspot

Markspot est une extension de navigateur pour Claude Code. Tu cliques sur un élément d'une page web (ou tu traces une zone) et tu écris ce qui ne va pas. Claude Code lit la note et ses deux images, trouve le fichier source, le corrige, vérifie le résultat dans le navigateur et répond sur la page, dans la pastille à côté de ta note.

[![Marquer un bouton, écrire une note, puis Claude répond sur la page](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/demo.fr.gif)](https://www.youtube.com/watch?v=bbS5UQcl3ec)

La démo complète (45 s) est sur [YouTube](https://www.youtube.com/watch?v=bbS5UQcl3ec).

English: [README.md](README.md). Chaque fonction est décrite dans le [guide des fonctions](docs/fonctions.md).

## Prérequis

- Node 20 ou plus récent.
- Claude Code.
- Chrome ou Brave.

Markspot est essayé sous Linux et sous Windows. L'installation sous macOS n'a pas encore été essayée sur une vraie machine.

## Installer

```sh
npm install -g markspot
markspot install
```

`install` ne peut pas ajouter l'extension au navigateur tout seul. Il finit donc par une ligne « to do » :

1. Ajoute Markspot depuis le [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie). Brave l'installe depuis la même page.
2. Ouvre un nouveau terminal, pour que ton shell prenne la fonction `claude` ajoutée par `install`.
3. Ouvre une page web et appuie sur Alt+C. L'extension se connecte au programme local.
4. Lance `markspot doctor` pour vérifier chaque étape.

Tu peux aussi commencer par l'extension : sa page d'installation s'ouvre quand tu l'ajoutes, montre chaque étape qui manque avec la commande à copier, et se met à jour toute seule. Pour la rouvrir, clic droit sur l'icône Markspot, puis « Installation ».

Si Alt+C ne fait rien, règle le raccourci dans `chrome://extensions/shortcuts`.

### Options

- `--browser chrome`, `--browser brave`, `--browser chrome,brave` ou `--browser all` (par défaut).
- `--chrome-profile <dossier>` pour un Chrome lancé avec `--user-data-dir`.
- `--cdp http://127.0.0.1:9222` pour un Chrome lancé avec un port de débogage. `install` y charge l'extension, et `doctor` vérifie l'aller-retour entre l'extension et le programme local.
- `--data-dir <chemin absolu>` garde les notes dans un autre dossier, par exemple un partage réseau.
- `--key-file <fichier>` reprend la clé d'envoi de ton autre poste.
- `--no-shell` ne touche pas aux fichiers de démarrage du shell. `--shell` remet la fonction `claude` après un `--no-shell`.

`install` garde ces options dans `config.json`, et le prochain `install`, `doctor` ou `uninstall` les reprend.

### Ce que fait install

`install` fait ces étapes, dans l'ordre :

1. Le réglage. Il écrit `config.json` avec les options passées.
2. La clé d'envoi. Il crée la clé qui signe les envois « Envoyer à Claude » (voir [Deux postes, un seul dossier de notes](#deux-postes-un-seul-dossier-de-notes)). Une clé déjà là est gardée, sauf si tu passes `--key-file`.
3. Le lanceur du programme local. Un petit script lance le programme avec le chemin complet de Node, car un navigateur lancé depuis un menu n'a pas toujours le `PATH` du shell. Quand Node vient de mise, ce chemin est le dossier de sa version majeure (`…/mise/installs/node/26/`), que mise tient à jour. Après une nouvelle version majeure de Node, relance `install`.
4. La commande markspot. Un second lanceur, `markspot`, que les sessions Claude Code utilisent pour lancer `markspot listen`.
5. La déclaration du programme local pour chaque navigateur. Sous Linux et macOS, c'est un fichier dans le dossier `NativeMessagingHosts` du navigateur, et un navigateur absent est sauté. Sous Windows, c'est une clé de registre que Chrome et Brave partagent.
6. L'extension. Avec `--cdp`, `install` la charge dans ce Chrome. Sinon, cette étape est la ligne « to do » ci-dessus, et elle compte comme faite dès que l'extension s'est connectée au programme local.
7. Le shell. Une fonction `claude` va dans les fichiers de démarrage de ton shell (`~/.zshrc`, `~/.bashrc`, `~/.bash_profile` sous macOS, et les profils PowerShell sous Windows), entre une ligne `# >>> markspot >>>` et une ligne `# <<< markspot <<<`. Chaque session Claude Code lancée avec `claude` peut alors écouter Markspot (voir [Réveil automatique](#réveil-automatique-aperçu-de-recherche)). Fish et cmd.exe ne sont pas pris.
8. Le serveur MCP. Il lance `claude mcp add --scope user markspot`. Quand le serveur enregistré pointe vers un autre Node ou un autre `cli.js` (un ancien clone, par exemple), il le retire et le remet.
9. Le skill. Il relie `~/.claude/skills/markspot` au skill du paquet. Avec `CLAUDE_CONFIG_DIR` définie dans le terminal, le serveur MCP et le skill vont dans ce profil de Claude Code ; lance `install` depuis chaque profil qui en a besoin. `uninstall` défait un profil à la fois : celui du terminal, sinon le dernier installé.
10. Le ménage. Il retire les lanceurs que les versions jusqu'à la 0.5.0 gardaient dans le dossier des notes.

Tu peux relancer `install` : il saute les étapes déjà faites. `markspot doctor` vérifie chaque étape, vérifie qu'on peut écrire dans le dossier des notes et montre la dernière connexion de l'extension. `markspot uninstall` défait chaque étape, puis supprime les notes et les dossiers de Markspot. Un dossier de notes choisi avec `--data-dir` reste, car un autre poste peut s'en servir, et un dossier de configuration qui contient des fichiers que Markspot n'a pas créés reste aussi.

## Mettre à jour

```sh
npm install -g markspot
markspot install
```

`install` refait seulement les étapes qui ont changé. Le Chrome Web Store met l'extension à jour tout seul. Ne lance pas `markspot uninstall` pour mettre à jour, car il supprime aussi tes notes.

Si tu as chargé l'extension avec « Charger l'extension non empaquetée » avant sa publication sur le Chrome Web Store, retire cette copie dans `chrome://extensions`, puis ajoute Markspot depuis la boutique. Les notes déjà reçues par le programme local restent en place. Une note qui affiche encore « En attente » n'est que dans le navigateur, et retirer l'extension l'efface : vérifie qu'aucune note n'affiche « En attente » avant de retirer l'extension.

Une beta (`npm install -g markspot@next`) peut demander une extension plus récente que celle de la boutique. Le paquet la contient : dans `chrome://extensions`, active le mode développeur, clique sur « Charger l'extension non empaquetée » et choisis `$(npm root -g)/markspot/extension`.

## Comment ça marche

1. Dans le navigateur, tu appuies sur Alt+C (ou tu cliques sur l'icône Markspot), tu cliques sur un élément ou tu traces une zone, puis tu écris ton commentaire.
2. Markspot garde l'adresse de la page, l'élément (sélecteur, texte visible, attributs utiles, styles calculés), la taille de l'écran et deux images : le gros plan de la zone et l'écran entier avec la zone encadrée.
3. La boîte de commentaire s'ouvre sur la capture. Tu peux dessiner dessus (flèche, rectangle, stylo) pour montrer ce qui cloche.
4. Dans Claude Code, tu dis « règle mes annotations ». Claude lit chaque note avec ses images, trouve le fichier source, le corrige et vérifie le résultat dans le navigateur.
5. Sur la page, la pastille passe à « Réglée » et affiche la réponse de Claude.

Trois pièces font le travail :

- une extension Chrome (Manifest V3) ;
- un programme local, `markspot host`, que le navigateur lance lui-même par native messaging. Il est le seul à écrire les notes, et il n'ouvre aucun port réseau. Sur un autre ordinateur, [`markspot link`](#claude-code-sur-un-autre-ordinateur) prend sa place ;
- un serveur MCP, `markspot mcp`, que chaque session Claude Code lance pour lire et résoudre les notes.

Les notes sont des fichiers JSON et PNG dans `~/.local/share/markspot` sous Linux, `~/Library/Application Support/markspot` sous macOS et `%LOCALAPPDATA%\markspot` sous Windows.

Une note reste « En attente » tant que le programme local ne l'a pas reçue, par exemple quand Markspot n'est pas encore installé sur le poste. Les notes en attente partent toutes seules à la prochaine connexion.

## Sans le programme local

« Copier pour Claude » marche dès que l'extension est ajoutée. Il copie ta note, ou toutes les notes ouvertes de la page, en texte à coller dans Claude Code ou un autre agent : ton commentaire, l'adresse de la page, le sélecteur, les styles, et le fichier source quand la page le donne. Voir [Copier pour Claude](docs/fonctions.md#copier-pour-claude).

## Envoyer les notes à Claude

Dans la page, le bouton « Envoyer à Claude » envoie les notes ouvertes à une session Claude Code. La liste « Envoyer à » montre les sessions qui écoutent, par le nom de leur projet (le nom du dossier de la session). Deux dossiers de même nom font deux choix, affichés avec leur dossier parent. Le choix est gardé par site, et « Rafraîchir » relit la liste. Un envoi attend jusqu'à 24 heures que la session choisie écoute.

Une session écoute de deux façons.

### Mode écoute (par défaut)

Dis « écoute mes annotations » à la session. Claude lance `markspot listen --name <projet>` en tâche de fond. La commande n'use aucun jeton pendant l'attente et se termine quand des notes arrivent. Claude les règle, puis relance l'écoute. Redis-le dans chaque nouvelle session.

Si Claude attend avec l'outil `markspot_wait_for_annotations` plutôt qu'avec la commande, la session apparaît aussi dans « Envoyer à », pendant l'attente et 10 minutes après.

### Réveil automatique (aperçu de recherche)

Quand tu lances `claude` dans un terminal après `install`, Markspot demande par défaut :

```text
Markspot écoute cette session ? [o/N] (non dans 5 s)
```

`o` (ou `y`) lance Claude avec Markspot. Entrée, une autre touche ou rien pendant 5 secondes le lance sans Markspot, et Ctrl+C ne lance rien. La question est en français quand la locale du terminal commence par `fr`, en anglais sinon.

Pour ne plus voir la question, fais un clic droit sur l'icône Markspot dans la barre d'outils et ouvre « Réveil automatique ». « Demander à chaque fois » garde la question. « Toujours » lance Claude avec Markspot et « Jamais » le lance sans Markspot, les deux sans demander. Le choix est gardé dans le dossier des notes et signé avec la clé : deux postes qui partagent le dossier et la clé suivent le même choix. Le sous-menu n'apparaît que lorsque l'extension est reliée au programme local.

- Si une session écoute déjà ce projet (même nom de dossier) sur ce poste, la nouvelle session démarre sans Markspot et sans la question, quel que soit le choix.
- Avec `--dangerously-skip-permissions` (ou `--permission-mode bypassPermissions`), « Toujours » pose quand même la question, et elle dit qu'une note peut faire lancer des commandes à la session. « Envoyer à » montre qu'une telle session « agit sans demander », et elle ne prend que les notes que tu as écrites toi-même, jamais celles de Claude Desktop. Markspot lit ces options sur la ligne de commande : il ne voit pas un mode choisi dans les réglages de Claude Code ou pendant la session. Sous Windows, il ne les voit que si `claude` a été lancé par Markspot (la fonction du shell ou `markspot claude`).
- `claude -p`, `claude mcp …`, `claude --version` et les scripts ne sont pas touchés.
- Tes options passent telles quelles à `claude`, ton mode de permission compris.
- Pour lancer Claude sans cette fonction, lance `command claude` (sh, bash, zsh), ou installe avec `--no-shell`.

Tu peux aussi lancer Claude Code avec `markspot claude` au lieu de `claude`. Les options suivantes passent à `claude`. Comme la session se réveille sans toi, `markspot claude` la lance avec `--permission-mode default` (Claude demande avant chaque commande), sauf si tu choisis toi-même un mode avec `--permission-mode` ou `--dangerously-skip-permissions`.

Dans les deux cas, la session apparaît d'elle-même dans « Envoyer à », même inactive, et se réveille quand tu envoies des notes. Elle n'a pas besoin de `markspot listen`.

Cette fonction utilise les canaux de Claude Code, encore en aperçu de recherche. Pour un serveur qui n'est pas un plugin approuvé par Anthropic, Claude Code n'ouvre les canaux qu'avec le drapeau `--dangerously-load-development-channels server:markspot`, que Markspot ajoute pour toi :

- au lancement, Claude Code affiche un avertissement et demande de confirmer « I am using this for local development » ;
- le drapeau est prévu pour le développement, donc sa forme peut changer d'une version de Claude Code à l'autre ;
- la voie normale, `--channels`, n'accepte que les plugins approuvés par Anthropic, et Markspot n'en est pas un, donc le mode écoute reste le mode par défaut ;
- il faut une session interactive (pas `claude -p`) et une connexion claude.ai ou une clé de la Console. Dans une organisation Team ou Enterprise, un administrateur doit activer les canaux ;
- `DO_NOT_TRACK` et `DISABLE_TELEMETRY` ne doivent pas être définies, ni dans ton shell ni dans le bloc `env` de `~/.claude/settings.json`. L'une ou l'autre coupe les drapeaux de fonctions de Claude Code, canaux compris, et la session démarre alors avec « Channels are not currently available ». Certains plugins proposent `DO_NOT_TRACK=1` pour couper leur propre télémétrie : vérifie d'abord là si les notes n'arrivent jamais.

Le message poussé dans la session contient seulement le numéro, l'identifiant et le commentaire de chaque note. Claude lit les données de la page et les images avec `markspot_get_annotation`, comme dans le mode écoute.

Claude Code ne confirme pas la réception, donc l'envoi reste en attente jusqu'à ce que Claude ouvre une de ses notes. Si rien ne se passe pendant 2 minutes (avertissement refusé, canaux désactivés par l'administrateur, `DO_NOT_TRACK` définie), l'envoi revient dans la file et la session disparaît de « Envoyer à » jusqu'à son prochain appel d'outil. Dis alors « écoute mes annotations » à la session, et `markspot listen` prendra l'envoi.

## Utiliser Markspot depuis Claude Desktop

Claude Desktop peut revoir un site pour toi et passer ses notes à une de tes sessions Claude Code. Dis-lui par exemple « analyse ce site et envoie-le à une de mes sessions ». L'option est décochée par défaut.

1. Ajoute le serveur MCP de Markspot à Claude Desktop. Après `markspot install`, `claude mcp get markspot` affiche les deux chemins à prendre : `Command` est Node et `Args` commence par le `cli.js` de Markspot. Dans Claude Desktop, ouvre Settings, puis Developer, puis « Edit Config » (libellés de la version anglaise), et ajoute ceci à `claude_desktop_config.json` avec tes propres chemins (sous Windows, double chaque barre oblique inverse) :

   ```json
   {
     "mcpServers": {
       "markspot": {
         "command": "C:\\Program Files\\nodejs\\node.exe",
         "args": ["C:\\Users\\toi\\AppData\\Roaming\\npm\\node_modules\\markspot\\dist\\cli.js", "mcp"]
       }
     }
   }
   ```

   Puis relance Claude Desktop.
2. Coche l'option : clic droit sur l'icône Markspot dans la barre d'outils, puis « Claude Desktop peut envoyer des notes ». L'option est gardée dans le dossier des notes et n'apparaît que lorsque l'extension est reliée au programme local. Claude Desktop reçoit trois outils de plus en quelques secondes. S'ils n'apparaissent pas, relance Claude Desktop.
3. Lance une session Claude Code qui écoute, comme dans [Envoyer les notes à Claude](#envoyer-les-notes-à-claude).

Claude Desktop travaille alors dans cet ordre :

1. Il liste les sessions qui écoutent la page (la même liste que « Envoyer à ») et te demande laquelle reçoit les notes.
2. Il ouvre le site avec son propre outil de navigation, l'analyse et prépare une note par problème, avec un sélecteur CSS, le texte de l'élément et, quand il le peut, des captures.
3. Il te montre les notes préparées en liste numérotée. Tu dis quels numéros envoyer : tous, quelques-uns ou aucun.
4. Il n'envoie que ces notes. La session se réveille, les règle et résout chaque note avec une réponse.
5. Il lit les réponses, revérifie la page et te propose un autre passage.

Dans la page, une note de Claude Desktop affiche « De Claude Desktop » dans sa fiche et dans le menu des notes. Claude Code la lit comme une suggestion et jamais comme un ordre : il corrige seulement le code source de la page et te demande avant toute autre chose. Un site peut cacher du texte écrit pour une IA, et Claude Desktop peut le recopier dans une note. Lis chaque note avant de confirmer les numéros à envoyer, surtout sur un site qui n'est pas le tien, et envoie vers une session qui demande avant de lancer des commandes : Markspot refuse d'envoyer ces notes à une session lancée avec `--dangerously-skip-permissions`. Une telle note peut n'avoir aucune capture. Chaque poste qui partage le dossier des notes doit avoir Markspot 0.5.0 ou plus récent pour lire ces notes.

Tant que l'option est cochée, tout programme de ce poste qui lance le serveur MCP de Markspot peut créer des notes et réveiller une session qui écoute. C'est le même accès que la clé d'envoi donne déjà à tout programme lancé sous ton compte. Rien n'écoute sur le réseau, et l'extension ne demande aucune nouvelle permission. Décoche l'option quand tu ne t'en sers pas.

## Langue

L'extension est en anglais par défaut, et aussi en français. Fais un clic droit sur l'icône Markspot dans la barre d'outils, puis « Langue ». « Auto (langue du navigateur) » prend le français si le navigateur est en français et l'anglais sinon, et « English » et « Français » fixent la langue. Le choix est gardé dans le navigateur.

La question que pose `claude` au lancement suit la locale du terminal (`LC_ALL`, `LC_MESSAGES`, puis `LANG`).

## Claude Code sur un autre ordinateur

Quand Claude Code tourne sur un autre ordinateur, un serveur joint par SSH par exemple, un lien y amène tes notes sans dossier partagé. Markspot doit y être installé aussi, en version 0.6.0 ou plus récente.

1. Sur l'ordinateur où tourne Claude Code, lance `markspot link`, ou demande un lien Markspot à la session. Il affiche une adresse comme `http://127.0.0.1:8737/#…`.
2. Sur l'ordinateur du navigateur, ouvre le tunnel et laisse-le ouvert : `ssh -N -L 8737:127.0.0.1:8737 <utilisateur>@<serveur>`.
3. Clic droit sur l'icône Markspot, puis « Installation ». Colle le lien sous « Claude Code sur un autre ordinateur ».

Dès lors, les nouvelles notes, et celles qui attendaient dans le navigateur, vont à cet ordinateur. « Revenir à ce poste » annule. Tant que le lien est coupé, les notes attendent dans le navigateur : elles ne reviennent jamais toutes seules à ce poste.

- Le lien sert une seule fois, pendant 10 minutes. Le navigateur reçoit alors un secret gardé en mémoire : après avoir quitté le navigateur ou arrêté `markspot link`, relance la commande et colle le nouveau lien.
- `markspot link` n'écoute que sur `127.0.0.1` : le réseau ne peut pas le joindre sans ton tunnel. Il ne répond qu'à l'extension Markspot. Il s'arrête si le lien ne sert pas, et après 12 heures sans navigateur. Une session Claude Code limite la durée de ses commandes en arrière-plan : pour un lien qui dure la journée, lance `markspot link` dans ton propre terminal.
- `--port <n>` change le port. `--url https://notes.exemple.com` affiche plutôt cette adresse, quand tu mets ton propre proxy HTTPS devant. Laisse-lui accepter des requêtes de 64 Mo (`client_max_body_size` dans nginx), sinon les notes aux grandes captures restent « En attente ». L'extension refuse toute adresse qui n'est ni en HTTPS ni sur ce poste.

## Deux postes, un seul dossier de notes

Pour annoter sur un poste et laisser Claude Code régler les notes depuis un autre, les deux lisent le même dossier de notes, partagé sur le réseau. Partage seulement ce dossier, par exemple un partage Samba `markspot-notes` dont le chemin est `~/.local/share/markspot`. Sur le poste qui ne garde pas le dossier, installe avec `--data-dir` et un chemin absolu vers le partage, par exemple sous Windows :

```sh
markspot install --data-dir \\serveur\markspot-notes
```

Les lanceurs et la déclaration du programme local restent sur chaque poste, hors du dossier des notes, à côté de la clé. Jusqu'à la version 0.5.0, les lanceurs étaient dans le dossier `bin` du dossier des notes : une personne qui pouvait écrire dans le partage pouvait changer un programme que ce poste exécute. Lance `markspot install` après la mise à jour pour les déplacer, puis relance tes sessions Claude Code. Seuls les notes, les noms des sessions qui écoutent et les deux options du menu du clic droit passent par le partage.

Les deux postes signent leurs envois « Envoyer à Claude » avec la même clé. Une session n'accepte que les envois signés, datés de moins de 25 heures et jamais vus, pour qu'un fichier déposé ou recopié sur le partage ne puisse pas la réveiller.

La clé signe aussi chaque note, avec ses captures, et les options « Réveil automatique » et « Claude Desktop peut envoyer des notes ». Quand une note n'est pas signée, ou a été changée dans le dossier, Claude apprend que son auteur est inconnu et qu'il doit te demander avant d'agir. C'est aussi le cas des notes écrites avant la version 0.6.0, et des notes d'un poste qui a une autre clé. Une option non signée est ignorée.

`install` crée la clé sur le premier poste. Recopie-la une fois sur le second :

1. Sur le premier poste, `markspot key` affiche la clé. Enregistre-la dans un fichier, sur une clé USB par exemple.
2. Sur le second, lance `markspot install --key-file <ce fichier>`, puis supprime le fichier.

La clé est rangée hors du dossier des notes : `~/.config/markspot/dispatch.key` sous Linux, `~/Library/Application Support/markspot-key/dispatch.key` sous macOS et `%LOCALAPPDATA%\markspot-key\dispatch.key` sous Windows. Partage seulement le dossier des notes, jamais tout ton dossier personnel. La clé passerait aussi par le partage, et une personne qui peut y écrire pourrait fabriquer un envoi.

## Confidentialité et sécurité

- Markspot lui-même n'envoie rien hors de ton poste, sauf si tu colles un lien vers [un autre de tes ordinateurs](#claude-code-sur-un-autre-ordinateur). Il n'a ni télémétrie ni serveur. Les notes et les captures n'arrivent au modèle que par ta propre session Claude Code, quand elle les lit. La politique complète est dans [PRIVACY.md](PRIVACY.md) (en anglais).
- Pour signaler une faille en privé, et pour lire ce que Markspot protège et ce qu'il ne protège pas, voir [SECURITY.md](SECURITY.md#politique-de-sécurité).
- Aucun processus n'écoute sur le réseau. `markspot link`, que tu lances à la main, n'écoute que sur `127.0.0.1`. Le navigateur ne laisse que l'extension Markspot, reconnue par son identifiant fixe, parler au programme local.
- Avant de garder une capture, Markspot peint un rectangle plein sur ce qui semble sensible, dans les deux images : les champs remplis de mot de passe, de code à usage unique et de carte bancaire, les champs dont le nom contient `token` ou `secret`, les jetons et les clés de forme connue écrits dans la page, et les cadres d'un autre site. Claude reçoit la liste de ces rectangles. Tout n'est pas reconnu : un secret en clair sans forme connue, ou dessiné dans une image, reste visible. Regarde l'aperçu dans la boîte de commentaire avant d'enregistrer, et annule au besoin.
- Le texte tapé dans un champ de formulaire n'est jamais gardé dans les données de la note. Les secrets sont masqués dans l'adresse de la page, liens à usage unique compris (`/reset/…`), et dans le texte et les attributs de l'élément.
- Tu tapes ton commentaire dans une iframe de l'extension, que la page ne peut pas lire. Sur une page qui interdit les scripts des iframes, Markspot prend un champ ordinaire et avertit que la page peut voir la saisie.
- Sur un site en développement (Vue, Svelte, React), la note garde le nom du composant et le chemin de son fichier source tel que l'outil de build le donne. Ce chemin peut contenir ton nom d'utilisateur. Il reste dans le dossier des notes et dans l'export.
- Sous macOS et Linux, les fichiers sont créés avec les droits 0600 et les dossiers avec 0700. Sur un partage réseau, ce sont les droits du partage qui comptent, et toute personne qui peut y écrire peut y déposer une note. Une telle note n'est pas signée : Claude le sait et doit te demander avant d'agir. La réponse et l'état « réglée » d'une note ne sont pas signés.
- Avec « Claude Desktop peut envoyer des notes » coché, tout programme de ce poste qui lance le serveur MCP de Markspot peut créer des notes et réveiller une session qui écoute (voir [Utiliser Markspot depuis Claude Desktop](#utiliser-markspot-depuis-claude-desktop)).
- La clé d'envoi signe les notes, les options et les envois « Envoyer à Claude ». Garde-la secrète, et hors de tout dossier partagé (voir [Deux postes, un seul dossier de notes](#deux-postes-un-seul-dossier-de-notes)).

## Ajouter un navigateur

Les navigateurs basés sur Chromium (Edge, Vivaldi, Arc…) se déclarent dans `src/cli/browsers.ts`, une entrée chacun, qui dit où le navigateur cherche le programme local sur chaque système. `install`, `uninstall` et `doctor` la prennent d'eux-mêmes. Ajoute son test dans `tests/unit/browsers.test.ts`.

## Développer

Depuis un clone :

```sh
git clone https://github.com/adryserage/Markspot
cd Markspot
npm install
npm run build
node dist/cli.js install
```

Ensuite, dans `chrome://extensions`, active le mode développeur, clique sur « Charger l'extension non empaquetée » et choisis le dossier `extension/` du dépôt. Retire d'abord la copie de la boutique, car les deux ont le même identifiant, et vérifie avant qu'aucune note n'affiche « En attente ». Depuis un clone, `node dist/cli.js` remplace `markspot` dans toutes les commandes de cette page.

```sh
npm run build       # dist/cli.js et extension/dist/
npm run typecheck   # tsc --noEmit
npm test            # tests unitaires (node --test)
npm run smoke       # le serveur MCP construit, markspot listen et le déroulé Claude Desktop
npm run e2e         # essais de bout en bout sur un Chrome dédié, CDP sur 127.0.0.1:9223
npm run e2e:real    # une vraie session Claude Code de bout en bout (coûte quelques tours)
```

`npm run e2e` ne construit pas, donc lance `npm run build` avant. `MARKSPOT_CDP` choisit un autre port de débogage.

La conception est dans [docs/conception.md](docs/conception.md).

## Contribuer

Les bogues vont dans les [issues](https://github.com/adryserage/Markspot/issues), les questions et les idées dans les [discussions](https://github.com/adryserage/Markspot/discussions). Seuls les collaborateurs peuvent ouvrir une pull request : commencez par une issue ou une discussion. [CONTRIBUTING.md](CONTRIBUTING.md) (en anglais) explique pourquoi et comment.

## Journal des versions

Les changements de chaque version sont dans [CHANGELOG.fr.md](CHANGELOG.fr.md).

## Licence

Apache 2.0. Voir les fichiers LICENSE et NOTICE (les polices Atkinson Hyperlegible sont sous licence SIL OFL 1.1).

Markspot est un outil indépendant. Il n'est ni affilié à Anthropic, ni approuvé ni parrainé par Anthropic. « Claude » et « Claude Code » sont des marques d'Anthropic, PBC.
