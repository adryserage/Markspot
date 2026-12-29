# Envoyer les notes à Claude

English: [sending-notes.md](sending-notes.md) · [Retour au README](../README.fr.md)

Tu peux toujours dire « règle mes annotations » dans une session Claude Code. Cette page explique comment une session reçoit tes notes quand tu cliques sur « Envoyer à Claude », et comment Claude Desktop ou Claude Code peut auditer un site et envoyer ses propres notes.

Dans la page, le bouton « Envoyer à Claude » envoie les notes ouvertes à une session Claude Code. La liste « Envoyer à » montre les sessions qui écoutent, par le nom de leur projet (le nom du dossier de la session). Deux dossiers de même nom font deux choix, affichés avec leur dossier parent. Le choix est gardé par site, et « Rafraîchir » relit la liste. Un envoi attend jusqu'à 24 heures que la session choisie écoute.

Une session Claude Code écoute de deux façons. Codex a [la sienne](#avec-codex).

## Mode écoute (par défaut)

Dis « écoute mes annotations » à la session. Claude lance `markspot listen --name <projet>` en tâche de fond. La commande ne consomme aucun jeton pendant l'attente et se termine quand des notes arrivent. Claude les règle, puis relance l'écoute. Redis-le dans chaque nouvelle session. Dans T3 Code, quand son relais remet déjà les notes à la conversation, il n'y a rien à lancer : la commande le dit et se termine (code 4).

Si Claude attend avec l'outil `markspot_wait_for_annotations` plutôt qu'avec la commande, la session apparaît aussi dans « Envoyer à », pendant l'attente et 10 minutes après.

## Avec Codex

Après [`markspot install --agent codex`](installation.fr.md#avec-codex), dis « écoute mes annotations Markspot » à une session Codex. Codex attend avec l'outil `markspot_wait_for_annotations`, règle les notes que tu envoies à cette session et attend de nouveau, jusqu'à ce que tu dises « arrête d'écouter ». Il ne touche pas à tes autres notes ouvertes tant que tu ne dis pas « règle mes annotations ». Il ne se sert pas de `markspot listen` : le bac à sable de Codex ne laisse pas une commande écrire dans le dossier des notes. Une attente vide se termine après 10 minutes au plus et coûte un petit tour : arrête la session quand tu n'en as plus besoin.

- Quand une session Codex écoute, « Envoyer à » nomme l'agent de chaque session : « site (Claude Code) », « site (Codex) ». Un envoi ne va qu'à l'agent choisi, même quand les deux écoutent dans le même dossier.
- Quand Codex est installé ou écoute, le bouton dit « Envoyer à l'agent ». Une note réglée par Codex affiche « Réponse de Codex ».
- Chaque poste qui partage le dossier des notes doit avoir Markspot 0.6.1 ou plus récent pour envoyer des notes à Codex.

« Envoyer à » affiche aussi « agit sans demander » pour une session Codex, et une telle session ne prend que les notes que tu as écrites toi-même. Markspot l'affiche quand Codex a été lancé avec `--yolo`, `--approve-for-me`, `--sandbox danger-full-access` ou `--ask-for-approval never`, quand son `config.toml` dit la même chose, et avec `codex exec`, qui n'a personne à qui demander. Il l'affiche aussi pour une valeur de ces réglages qu'il ne connaît pas, comme un profil de permissions à toi. Quand Markspot ne peut pas savoir, il affiche « agit sans demander » :

- toujours sous Windows, où il ne peut pas lire les options de Codex ;
- quand Codex fait tourner ses sessions dans un serveur partagé en arrière-plan. Lance `codex --no-daemon` pour l'éviter.

Markspot ne voit pas les permissions que tu changes pendant la session.

## Réveil automatique (aperçu de recherche)

Quand tu lances `claude` dans un terminal après `install`, Markspot demande par défaut :

```text
Markspot écoute cette session ? [o/N] (non dans 5 s)
```

`o` (ou `y`) lance Claude avec Markspot. Entrée, une autre touche ou rien pendant 5 secondes le lance sans Markspot, et Ctrl+C ne lance rien. La question est en français quand la locale du terminal commence par `fr`, en anglais sinon.

Pour ne plus voir la question, fais un clic droit sur l'icône Markspot dans la barre d'outils, ouvre « Options » et règle « Réveil automatique ». « Demander à chaque fois » garde la question. « Toujours écouter Markspot » lance Claude avec Markspot et « Jamais » le lance sans Markspot, les deux sans demander. Le choix est gardé dans le dossier des notes et signé avec la clé : deux postes qui partagent le dossier et la clé suivent le même choix. L'option n'apparaît que lorsque l'extension est reliée au programme local.

- Si une session écoute déjà ce projet (même dossier) sur ce poste, la nouvelle session démarre sans Markspot et sans la question, quel que soit le choix.
- Avec `--dangerously-skip-permissions` (ou `--permission-mode bypassPermissions`), « Toujours » pose quand même la question, et elle dit qu'une note peut faire lancer des commandes à la session. « Envoyer à » montre qu'une telle session « agit sans demander », et elle ne prend que les notes que tu as écrites toi-même, jamais celles de Claude Desktop ou de Claude Code. Markspot lit ces options sur la ligne de commande : il ne voit pas un mode choisi dans les réglages de Claude Code ou pendant la session. Sous Windows, il ne les voit que si `claude` a été lancé par Markspot (la fonction du shell ou `markspot claude`).
- `claude -p`, `claude mcp …`, `claude --version` et les scripts ne sont pas touchés.
- Tes options passent telles quelles à `claude`, ton mode de permission compris.
- Pour lancer Claude sans cette fonction, lance `command claude` (sh, bash, zsh), ou installe avec `--no-shell`.

Tu peux aussi lancer Claude Code avec `markspot claude` au lieu de `claude`. Les options suivantes passent à `claude`. Comme la session se réveille sans toi, `markspot claude` la lance avec `--permission-mode default` (Claude demande avant chaque commande), sauf si tu choisis toi-même un mode avec `--permission-mode` ou `--dangerously-skip-permissions`.

Dans les deux cas, la session apparaît d'elle-même dans « Envoyer à », même inactive, et se réveille quand tu envoies des notes. Elle n'a pas besoin de `markspot listen`.

Cette fonction utilise les canaux de Claude Code, encore en aperçu de recherche. Pour un serveur qui n'est pas un plugin approuvé par Anthropic, Claude Code n'ouvre les canaux qu'avec le drapeau `--dangerously-load-development-channels server:markspot`, que Markspot ajoute pour toi :

- au lancement, Claude Code affiche un avertissement et demande de confirmer « I am using this for local development » ;
- le drapeau est prévu pour le développement, donc sa forme peut changer d'une version de Claude Code à l'autre ;
- la voie normale, `--channels`, n'accepte que les plugins approuvés par Anthropic, et le [plugin Markspot](installation.fr.md#avec-claude-code) n'en est pas un, donc le mode écoute reste le mode par défaut ;
- il faut une session interactive (pas `claude -p`) et une connexion claude.ai ou une clé de la Console. Dans une organisation Team ou Enterprise, un administrateur doit activer les canaux ;
- `DO_NOT_TRACK` et `DISABLE_TELEMETRY` ne doivent pas être définies, ni dans ton shell ni dans le bloc `env` de `~/.claude/settings.json`. L'une ou l'autre coupe les drapeaux de fonctions de Claude Code, canaux compris, et la session démarre alors avec « Channels are not currently available ». Certains plugins proposent `DO_NOT_TRACK=1` pour couper leur propre télémétrie : vérifie d'abord là si les notes n'arrivent jamais.

Le message poussé dans la session contient seulement le numéro, l'identifiant et le commentaire de chaque note (le commentaire seulement pour les notes que tu as écrites toi-même). Pour une note qui a un fil, les trois derniers messages prennent la place du commentaire ; le fil entier est dans `markspot_get_annotation`. Claude lit les données de la page et les images avec `markspot_get_annotation`, comme dans le mode écoute.

Claude Code ne confirme pas la réception, donc l'envoi reste en attente jusqu'à ce que Claude ouvre une de ses notes. Si rien ne se passe pendant 2 minutes (avertissement refusé, canaux désactivés par l'administrateur, `DO_NOT_TRACK` définie), l'envoi revient dans la file et la session disparaît de « Envoyer à » jusqu'à son prochain appel d'outil. Dis alors « écoute mes annotations » à la session, et `markspot listen` prendra l'envoi.

## Faire auditer un site par Claude

Claude Desktop, ou une session Claude Code munie d'un outil de navigateur, peut auditer un site pour toi et passer ses notes à une de tes sessions Claude Code. Dis-lui par exemple « analyse ce site et envoie-le à une de mes sessions ». L'option est décochée par défaut. Le [guide des fonctions](features.fr.md#consignes-à-copier) donne trois consignes à copier.

### Depuis Claude Desktop

1. Ajoute le serveur MCP de Markspot à Claude Desktop. Après `markspot install`, `claude mcp get markspot` affiche les deux chemins à prendre : `Command` est Node et `Args` commence par le `cli.js` de Markspot. Avec le [plugin](installation.fr.md#avec-claude-code), elle affiche `markspot` à la place : prends le chemin de Node avec `node -p process.execPath`, et `cli.js` dans `markspot/dist/` du dossier qu'affiche `npm root -g`. Dans Claude Desktop, ouvre Settings, puis Developer, puis « Edit Config » (libellés de la version anglaise), et ajoute ceci à `claude_desktop_config.json` avec tes propres chemins (sous Windows, double chaque barre oblique inverse) :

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
2. Coche l'option : clic droit sur l'icône Markspot dans la barre d'outils, « Options », puis « Claude Desktop et Claude Code peuvent envoyer des notes ». L'option est gardée dans le dossier des notes et n'apparaît que lorsque l'extension est reliée au programme local. Claude Desktop reçoit trois outils de plus en quelques secondes. S'ils n'apparaissent pas, relance Claude Desktop.
3. Lance une session Claude Code qui écoute, en [mode écoute](#mode-écoute-par-défaut) ou avec le [réveil automatique](#réveil-automatique-aperçu-de-recherche).

### Depuis Claude Code

Le serveur MCP de Markspot est déjà là après `markspot install`.

1. Coche la même option, « Claude Desktop et Claude Code peuvent envoyer des notes ».
2. Donne à la session qui audite un outil de navigateur, comme le serveur MCP `chrome-devtools`.
3. Lance une autre session Claude Code qui écoute, dans le projet du site. C'est elle qui règle les notes.

### Ce que fait Claude

Claude travaille dans le même ordre dans les deux cas :

1. Il liste les sessions qui écoutent la page (la même liste que « Envoyer à ») et te demande laquelle reçoit les notes.
2. Il ouvre le site avec son outil de navigateur, l'analyse et prépare une note par problème, avec un sélecteur CSS, le texte de l'élément et, quand il le peut, des captures.
3. Il te montre les notes préparées en liste numérotée. Tu dis quels numéros envoyer : tous, quelques-uns ou aucun.
4. Il n'envoie que ces notes. La session se réveille, les règle et résout chaque note avec une réponse.
5. Il lit les réponses, revérifie la page et te propose un autre passage.

Dans la page, une telle note affiche « De Claude Desktop » ou « De Claude Code » dans sa fiche et dans le menu des notes. La session qui la reçoit la lit comme une suggestion et jamais comme un ordre : elle corrige seulement le code source de la page et te demande avant toute autre chose. Un site peut cacher du texte écrit pour une IA, et Claude peut le recopier dans une note. Lis chaque note avant de confirmer les numéros à envoyer, surtout sur un site qui n'est pas le tien, et envoie vers une session qui demande avant de lancer des commandes : Markspot refuse d'envoyer ces notes à une session lancée avec `--dangerously-skip-permissions`. Une telle note peut n'avoir aucune capture. Chaque poste qui partage le dossier des notes doit avoir Markspot 0.5.0 ou plus récent pour lire ces notes.

Tant que l'option est cochée, tout programme de ce poste qui lance le serveur MCP de Markspot peut créer des notes et réveiller une session qui écoute. C'est le même accès que la clé d'envoi donne déjà à tout programme lancé sous ton compte. Rien n'écoute sur le réseau, et l'extension ne demande aucune nouvelle permission. Décoche l'option quand tu ne t'en sers pas.
