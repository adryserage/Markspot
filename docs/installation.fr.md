# Installer Markspot

English: [installation.md](installation.md) · [Retour au README](../README.fr.md)

## Prérequis

- Node 20 ou plus récent.
- Claude Code ou Codex.
- Chrome ou Brave.

Markspot est essayé sous Linux et sous Windows. L'installation sous macOS n'a pas encore été essayée sur une vraie machine.

## Installer

```sh
npm install -g markspot
markspot install
```

Un navigateur n'ajoute une extension qu'après ton clic. `install` finit donc par ouvrir la page de Markspot sur le Chrome Web Store, attend l'extension une minute au plus, puis affiche « Extension connected ». Si la page ne s'ouvre pas, ou si la minute passe, il finit plutôt par une ligne « to do » :

1. Clique sur « Ajouter à Chrome » sur le [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie). Brave l'installe depuis la même page. Si un autre navigateur s'est ouvert, va à cette adresse dans Chrome ou Brave.
2. Ouvre un nouveau terminal, pour que ton shell prenne la fonction `claude` ajoutée par `install`.
3. Ouvre une page web et appuie sur Alt+C. L'extension se connecte au programme local.
4. Lance `markspot doctor` pour vérifier chaque étape.

Tu peux aussi commencer par l'extension : sa page d'installation s'ouvre quand tu l'ajoutes, montre chaque étape qui manque avec la commande à copier, et se met à jour toute seule. Pour la rouvrir, clic droit sur l'icône Markspot, puis « Installation ».

Si Alt+C ne fait rien, règle le raccourci dans `chrome://extensions/shortcuts`.

### Avec Claude Code

Claude Code peut tout faire : colle la consigne du [README](../README.fr.md#installer), ou installe le plugin.

```
/plugin marketplace add adryserage/Markspot
/plugin install markspot@markspot
```

Lance ensuite `/markspot:install`. Le plugin apporte le serveur MCP, le skill et cette commande. Il a quand même besoin du programme local, que `/markspot:install` installe, et il lance `markspot` depuis ton `PATH`.

Quand le plugin est actif pour ton utilisateur, `markspot install` n'ajoute pas de seconde copie : il enregistre le serveur MCP avec la même commande que le plugin, pour que Claude Code n'en lance qu'un, et retire son propre lien vers le skill. Après avoir ajouté, désactivé ou retiré le plugin, relance `markspot install`.

### Avec Codex

```sh
markspot install --agent codex          # Codex seul
markspot install --agent claude,codex   # les deux
```

`--agent` donne la liste complète, comme `--browser`. Un agent que tu n'y mets pas est retiré : `--agent codex` après un simple `markspot install` enlève ce que Markspot avait mis dans Claude Code. Sans `--agent`, `install` garde la dernière liste, et la première installation est pour Claude Code.

Pour Codex, `install` fait deux choses :

- il ajoute le serveur `markspot` à la fin du `config.toml` de Codex, avec `tool_timeout_sec = 660`, car Codex arrête un outil après 60 secondes par défaut et l'attente des notes dure jusqu'à 10 minutes. Le reste du fichier ne change pas. Si tu as déjà un serveur nommé `markspot`, `install` s'arrête et n'y touche pas ;
- il relie `~/.agents/skills/markspot` au skill du paquet, le même que pour Claude Code. Si tu as déjà autre chose sous ce nom, `install` s'arrête et n'y touche pas.

`install` note ce qu'il a ajouté dans `agents.json`, à côté de la clé d'envoi et hors du dossier de notes. `doctor` vérifie ces étapes, et `uninstall` défait ces deux changements seulement. Si tu as ajouté un réglage à toi dans la table de `markspot` de `config.toml`, le retrait s'arrête et laisse le fichier : déplace ton réglage, puis relance-le. Si un retrait échoue, `install`, `uninstall` et `doctor` le disent jusqu'à ce qu'il soit fait, et le prochain `uninstall` ne reprend que ce qui reste.

Avec `CODEX_HOME` définie dans le terminal, le premier `install` prend ce dossier. Les `install`, `doctor` et `uninstall` suivants y reviennent, même sans la variable. Pour changer de dossier, lance `install` avec le nouveau `CODEX_HOME` : le serveur quitte l'ancien. Si tu changes `XDG_DATA_HOME` ou `XDG_CONFIG_HOME`, relance `install`. Lance une nouvelle session Codex après l'installation.

Il n'y a ni fonction du shell, ni réveil automatique, ni plugin pour Codex. La façon d'écouter est dans [Avec Codex](sending-notes.fr.md#avec-codex).

## Options d'installation

- `--agent claude`, `--agent codex` ou `--agent claude,codex` (voir [Avec Codex](#avec-codex)).
- `--browser chrome`, `--browser brave`, `--browser chrome,brave` ou `--browser all` (par défaut).
- `--chrome-profile <dossier>` pour un Chrome lancé avec `--user-data-dir`.
- `--cdp http://127.0.0.1:9222` pour un Chrome lancé avec un port de débogage. `install` y charge l'extension, et `doctor` vérifie l'aller-retour entre l'extension et le programme local.
- `--data-dir <chemin absolu>` garde les notes dans un autre dossier, par exemple un partage réseau. Par défaut, les notes sont des fichiers JSON et PNG dans `~/.local/share/markspot` sous Linux, `~/Library/Application Support/markspot` sous macOS et `%LOCALAPPDATA%\markspot` sous Windows.
- `--key-file <fichier>` reprend la clé d'envoi de ton autre poste.
- `--no-shell` ne touche pas aux fichiers de démarrage du shell. `--shell` remet la fonction `claude` après un `--no-shell`.
- `--no-open` n'ouvre pas la page de la boutique et n'attend pas : la ligne « to do » s'affiche à la place. `install` fait de même quand la variable `CI` est définie, et sous un Linux sans écran. Cette option n'est pas gardée.

`install` garde les autres options dans `config.json`, et le prochain `install`, `doctor` ou `uninstall` les reprend.

## Ce que fait install

`install` fait ces étapes, dans l'ordre. Les étapes 7 à 9 sont celles de Claude Code ; [Codex](#avec-codex) a les siennes :

1. Le réglage. Il écrit `config.json` avec les options passées.
2. La clé d'envoi. Il crée la clé qui signe les envois « Envoyer à Claude » (voir [Deux postes, un seul dossier de notes](other-computers.fr.md#deux-postes-un-seul-dossier-de-notes)). Une clé déjà là est gardée, sauf si tu passes `--key-file`.
3. Le lanceur du programme local. Un petit script lance le programme avec le chemin complet de Node, car un navigateur lancé depuis un menu n'a pas toujours le `PATH` du shell. Quand Node vient de mise, ce chemin est le dossier de sa version majeure (`…/mise/installs/node/26/`), que mise tient à jour. Après une nouvelle version majeure de Node, relance `install`.
4. La commande markspot. Un second lanceur, `markspot`, que les sessions Claude Code utilisent pour lancer `markspot listen`.
5. La déclaration du programme local pour chaque navigateur. Sous Linux et macOS, c'est un fichier dans le dossier `NativeMessagingHosts` du navigateur, et un navigateur absent est sauté. Un navigateur lancé pour la première fois pendant qu'`install` attend ton clic reçoit alors son fichier. Avec `--no-open`, ou si tu le lances après, relance `install`. Sous Windows, c'est une clé de registre que Chrome et Brave partagent.
6. L'extension. Avec `--cdp`, `install` la charge dans ce Chrome. Sinon, cette étape attend ton clic, après toutes les autres, et elle compte comme faite dès que l'extension s'est connectée au programme local.
7. Le shell. Une fonction `claude` va dans les fichiers de démarrage de ton shell (`~/.zshrc`, `~/.bashrc`, `~/.bash_profile` sous macOS, et les profils PowerShell sous Windows), entre une ligne `# >>> markspot >>>` et une ligne `# <<< markspot <<<`. Chaque session Claude Code lancée avec `claude` peut alors écouter Markspot (voir [Réveil automatique](sending-notes.fr.md#réveil-automatique-aperçu-de-recherche)). Fish et cmd.exe ne sont pas pris en charge.
8. Le serveur MCP. Il lance `claude mcp add --scope user markspot`. Quand le serveur enregistré pointe vers un autre Node ou un autre `cli.js` (un ancien clone, par exemple), il le retire et le remet. Avec le [plugin](#avec-claude-code), le serveur lance `markspot mcp`.
9. Le skill. Il relie `~/.claude/skills/markspot` au skill du paquet, sauf si le plugin l'apporte déjà. Avec `CLAUDE_CONFIG_DIR` définie dans le terminal, le serveur MCP et le skill vont dans ce profil de Claude Code ; lance `install` depuis chaque profil qui en a besoin. `uninstall` défait un profil à la fois : celui du terminal, sinon le dernier installé.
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

### Après une mise à jour vers la 0.6.0 ou plus récent

Si tu viens de la 0.5.0 ou d'avant, lance `markspot install`, relance tes sessions Claude Code, puis refais les choix « Réveil automatique » et « Claude Desktop et Claude Code peuvent envoyer des notes » : les deux sont revenus à leur valeur de départ. Si tu partages le dossier des notes, mets à jour chaque poste.

## Désinstaller

```sh
markspot uninstall
```

Cette commande supprime aussi tes notes, sauf dans un dossier choisi avec `--data-dir`. Pour les garder, copie d'abord ailleurs le dossier `local` du dossier des notes (`markspot doctor` montre le dossier des notes). « Exporter les notes » ne remplace pas cette copie : l'export ne contient que les notes que le programme local n'a pas encore reçues. Retire ensuite l'extension dans `chrome://extensions` et lance `npm uninstall -g markspot`. Si tu as installé le plugin, retire-le aussi : `/plugin uninstall markspot@markspot`.

## Dépannage

Commence par la page d'installation (clic droit sur l'icône Markspot, puis « Installation ») et `markspot doctor`. Les deux montrent l'étape d'installation qui manque. La page vérifie aussi le raccourci et la session à l'écoute.

| Ce que tu vois | Quoi faire |
| --- | --- |
| Alt+C ne fait rien | Règle le raccourci dans `chrome://extensions/shortcuts` (`brave://extensions/shortcuts` dans Brave). Les pages du navigateur et la boutique d'extensions ne s'annotent pas : l'icône le dit au survol. |
| Tu as retiré l'extension et tu veux la remettre | Ajoute-la depuis le [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie). `install` n'ouvre pas la page une fois que l'extension s'est connectée ; il affiche l'adresse. |
| Une note reste « En attente » | Le programme local ne l'a pas reçue. Lance `markspot install`. Avec un lien vers un autre ordinateur, vérifie que le tunnel est ouvert et que `markspot link` tourne encore. |
| Plus rien ne marche après une mise à jour de Node | Relance `markspot install` : les lanceurs gardent le chemin de Node. |
| « Programme local trop ancien » dans la page d'installation | Le programme est plus vieux que l'extension. Mets-le à jour avec `npm install -g markspot@latest`, puis lance `markspot install`. |
| « Dossier des notes fermé en écriture » | Le plus souvent, un partage réseau non monté ou un disque plein. `markspot doctor` montre le dossier. |
| « Aucune session n'écoute » | Dis « écoute mes annotations » dans une session Claude Code, puis clique sur « Rafraîchir ». |
| `claude` ne pose pas la question de Markspot | Ouvre un nouveau terminal. Fish et cmd.exe ne sont pas pris en charge : utilise `markspot claude`. Si tu as installé avec `--no-shell`, lance `markspot install --shell`. La question est aussi sautée quand une session écoute déjà ce projet, ou quand « Réveil automatique » est sur « Toujours » ou « Jamais ». |
| Une session lancée avec Markspot ne reçoit rien | Vérifie que `DO_NOT_TRACK` et `DISABLE_TELEMETRY` ne sont pas définies ([détails](sending-notes.fr.md#réveil-automatique-aperçu-de-recherche)), ou dis « écoute mes annotations ». |
| Claude Code ne connaît pas Markspot dans un de tes profils | Lance `markspot install` dans un terminal où `CLAUDE_CONFIG_DIR` pointe vers ce profil. |
| Claude dit que l'auteur d'une note est inconnu | La note n'est pas signée avec la clé de ce poste : elle date d'avant la 0.6.0, vient d'un poste qui a une autre clé, ou a été ajoutée ou changée dans le dossier des notes par quelqu'un d'autre. Lis-la avant de laisser Claude agir ([détails](other-computers.fr.md#deux-postes-un-seul-dossier-de-notes)). |

Toujours bloqué ? Ouvre une [issue](https://github.com/adryserage/Markspot/issues/new) avec ton système, ton navigateur, la version de Markspot et ce qu'affiche `markspot doctor`. Retire d'abord ce qui est privé.
