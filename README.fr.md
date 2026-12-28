# Markspot

[![Version npm](https://img.shields.io/npm/v/markspot)](https://www.npmjs.com/package/markspot) [![Licence : Apache 2.0](https://img.shields.io/npm/l/markspot)](https://github.com/adryserage/Markspot/blob/main/LICENSE)

Clique sur ce qui ne va pas dans une page web et écris une note. Claude Code, ou Codex, trouve le fichier source, le corrige et répond dans la page.

[![Marquer un bouton, écrire une note, puis Claude répond sur la page](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/demo.fr.gif)](https://www.youtube.com/watch?v=bbS5UQcl3ec)

[Voir la démo (45 s)](https://www.youtube.com/watch?v=bbS5UQcl3ec) · [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie) · [Site et guides](https://adryserage.github.io/Markspot/fr/) · [English](README.md)

## Pourquoi Markspot

Décrire un problème visuel dans un terminal prend plus de temps que de le montrer. Avec Markspot, tu montres :

- Claude voit ce que tu vois. Chaque note porte l'élément (sélecteur, texte, styles), un gros plan et l'écran entier. Sur un site Vue, Svelte ou React en développement, elle porte aussi le composant, et son fichier source quand la page le donne.
- La réponse revient dans la page. La pastille passe à « Réglée » et montre ce que Claude a changé.
- Tes notes restent chez toi. Ce sont des fichiers sur ton ordinateur. Ni compte, ni télémétrie. Les mots de passe, les champs de carte et les jetons connus sont couverts dans les captures que prend l'extension.

| Ce qui le distingue | Comment ça marche |
| --- | --- |
| Audit par une IA | Claude Desktop, ou Claude Code muni d'un outil de navigateur, prépare les notes et une session Claude Code règle celles que tu confirmes. Lis chaque note avant de l'envoyer, surtout sur un site qui n'est pas le tien. |
| Deux ordinateurs, un seul dossier de notes | Les notes et les envois sont signés avec une clé que seuls tes ordinateurs ont. |
| Dessin sur la capture | Une flèche, un rectangle ou un trait libre montre ce que les mots disent mal. |
| Aucun port réseau ouvert | Dans l'installation normale, rien n'écoute sur le réseau. Seul `markspot link`, que tu lances toi-même, ouvre un port, sur `127.0.0.1`. |

## Installer

Il faut Node 20 ou plus récent, Claude Code ou Codex, et Chrome ou Brave.

Colle ceci dans Claude Code. Il installe tout, et il te reste un clic : « Ajouter à Chrome ».

```text
Installe Markspot sur ce poste : lance `npm install -g markspot && markspot install`, puis `markspot doctor`.
Corrige chaque étape en échec, sans sudo et sans désactiver de permission de Claude Code.
Dis-moi ensuite ce qu'il me reste à faire dans le navigateur.
```

Ou installe le plugin Claude Code, puis lance `/markspot:install` :

```
/plugin marketplace add adryserage/Markspot
/plugin install markspot@markspot
```

Ou fais-le toi-même dans un terminal :

```sh
npm install -g markspot
markspot install
```

Avec Codex CLI, nomme les agents que tu utilises : `markspot install --agent codex`, ou `--agent claude,codex` pour les deux. Voir [Avec Codex](docs/installation.fr.md#avec-codex).

Ensuite :

1. `install` ouvre le [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie) : clique sur « Ajouter à Chrome ». Brave prend la même page.
2. Ouvre un nouveau terminal, pour que ton shell prenne ce que `install` a ajouté.
3. Ouvre une page web et appuie sur Alt+C.
4. Lance `markspot doctor` pour vérifier chaque étape.

Markspot est essayé sous Linux et sous Windows. L'installation sous macOS n'a pas encore été essayée sur une vraie machine.

Pour l'essayer d'abord, ajoute seulement l'extension : « Copier pour Claude » copie une note en texte, à coller dans Claude Code ou un autre agent.

Pour mettre à jour, relance les deux commandes du terminal. Ne lance pas `markspot uninstall` pour une mise à jour : il supprime tes notes. Les options, les détails et le [dépannage](docs/installation.fr.md#dépannage) sont dans le [guide d'installation](docs/installation.fr.md).

## Utiliser

1. Appuie sur Alt+C, ou clique sur l'icône Markspot.
2. Clique sur un élément, ou trace une zone.
3. Écris ce qui ne va pas, dessine sur la capture si ça aide, et appuie sur Entrée.
4. Dans Claude Code ou Codex, dis « règle mes annotations ».

Claude lit chaque note, corrige le code source, vérifie le résultat dans le navigateur (avec le serveur MCP `chrome-devtools`) et répond dans la pastille.

Chaque bouton est décrit dans le [guide des fonctions](docs/features.fr.md).

## Fonctions

### Toutes les notes du site au même endroit

Le menu en haut à droite montre les notes de la page et celles de tout le site. Envoie-les ensemble, et suis les réponses de là.

![Deux notes de deux pages d'un site, envoyées ensemble et réglées par Claude](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/whole-site.fr.gif)

### Envoyer les notes sans quitter la page

« Envoyer à Claude » passe tes notes ouvertes à une session Claude Code qui écoute :

- dis « écoute mes annotations » à une session. Elle ne consomme aucun jeton pendant l'attente ;
- ou réponds `o` quand `claude` démarre et demande « Markspot écoute cette session ? ». La session se réveille alors toute seule. Cette fonction utilise les canaux de Claude Code, un aperçu de recherche.

Dans Codex, dis « écoute mes annotations Markspot ». « Envoyer à » nomme alors l'agent de chaque session, par exemple « site (Codex) ». Voir [Envoyer les notes à Claude](docs/sending-notes.fr.md).

### Copier pour Claude, sans rien installer

L'extension marche seule : copie une note en texte et colle-la dans Claude Code ou un autre agent.

![Une note copiée depuis la page et collée dans un agent de code](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/copy.fr.gif)

### Les parties sensibles sont couvertes

Les champs remplis de mot de passe et de carte, les jetons connus et les cadres d'un autre site sont couverts avant que l'extension garde la capture. Les captures que Claude Desktop ou Claude Code joint à ses propres notes ne sont pas couvertes.

![Un formulaire de paiement : le mot de passe, le numéro de carte et le jeton sont couverts dans la capture](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/masks.fr.gif)

### Une page d'installation qui vérifie chaque étape

Elle s'ouvre à l'ajout de l'extension, donne la commande qui manque et se met à jour toute seule.

![La page d'installation passe au vert quand le programme local est installé et qu'une session écoute](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/setup.fr.gif)

### Audit : laisser Claude auditer un site

![Des notes préparées par Claude Desktop sur une page, les numéros à envoyer confirmés, puis les pastilles réglées](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/review.fr.gif)

Coche « Claude Desktop et Claude Code peuvent envoyer des notes » (clic droit sur l'icône Markspot, puis « Options » ; décoché par défaut). Puis demande à [Claude Desktop](docs/sending-notes.fr.md#depuis-claude-desktop), ou à une [session Claude Code munie d'un outil de navigateur](docs/sending-notes.fr.md#depuis-claude-code) :

```text
Analyse ce site et envoie-le à une de mes sessions.
```

Claude montre ses notes en liste numérotée et n'envoie que les numéros que tu confirmes. Lis chaque note avant de l'envoyer, surtout sur un site qui n'est pas le tien : une page peut cacher du texte écrit pour influencer une IA.

[Trois consignes à copier](docs/features.fr.md#consignes-à-copier) : accessibilité, mobile et textes.

### Claude Code sur un autre ordinateur

Quand Claude Code tourne sur un serveur, lances-y `markspot link` et colle le lien dans la page d'installation de l'extension. Tes notes passent par ton propre tunnel SSH. Voir [Utiliser Markspot avec un autre ordinateur](docs/other-computers.fr.md).

![Le lien d'un autre ordinateur collé dans la page d'installation, puis relié](https://raw.githubusercontent.com/adryserage/Markspot/main/docs/clips/link.fr.gif)

## Commandes

| Commande | Ce qu'elle fait |
| --- | --- |
| `markspot install` | Installe ou met à jour le programme local, le serveur MCP et le skill |
| `markspot doctor` | Vérifie chaque étape |
| `markspot listen` | Attend les notes envoyées avec « Envoyer à Claude » |
| `markspot claude` | Lance Claude Code avec Markspot à l'écoute |
| `markspot link` | Prend les notes d'un navigateur sur un autre ordinateur |
| `markspot uninstall` | Défait l'installation et supprime tes notes |

Les options sont dans le [guide des fonctions](docs/features.fr.md#les-commandes).

## Comment ça marche

- Une extension Chrome (Manifest V3) marque la page et prend les captures.
- Un programme local, `markspot host`, lancé par le navigateur par native messaging, écrit les notes en fichiers JSON et PNG sur ton ordinateur. Il n'ouvre aucun port réseau.
- Un serveur MCP, `markspot mcp`, lancé par Claude Code ou Codex, lit les notes et les règle.

## Confidentialité et sécurité

Les notes n'arrivent au modèle que lorsque ta propre session Claude Code ou Codex les lit, ou Claude Desktop si tu l'as relié, ou quand tu les colles toi-même quelque part. GitHub ou Linear ne reçoit le texte d'une note que lorsque tu ouvres un ticket avec elle. Markspot n'envoie rien à son développeur. L'extension ne fait aucune requête réseau, sauf si tu la relies à un autre de tes ordinateurs. Le programme local n'en fait pas non plus, sauf si tu actives pour un site la [synchronisation avec les tickets GitHub ou Linear](docs/features.fr.md#suivre-un-ticket-github-ou-linear).

Le masquage des captures ne reconnaît pas tout : un secret sans forme connue reste visible. Regarde l'aperçu avant d'enregistrer.

Lis [ce qui est gardé et ce qui n'est pas protégé](docs/privacy-and-security.fr.md), la [politique de confidentialité](PRIVACY.fr.md) et la [politique de sécurité](SECURITY.fr.md), qui dit comment signaler une faille en privé.

## Documentation

- [Installation, mises à jour et dépannage](docs/installation.fr.md)
- [Guide des fonctions](docs/features.fr.md)
- [Envoi des notes, réveil automatique et audit](docs/sending-notes.fr.md)
- [Utiliser Markspot avec un autre ordinateur](docs/other-computers.fr.md)
- [Confidentialité et sécurité](docs/privacy-and-security.fr.md)
- [Journal des versions](CHANGELOG.fr.md)

## Contribuer

Signale les bogues dans les [issues](https://github.com/adryserage/Markspot/issues). Pose tes questions et propose tes idées dans les [discussions](https://github.com/adryserage/Markspot/discussions). Seuls les collaborateurs peuvent ouvrir une pull request : commence par là. [CONTRIBUTING.fr.md](CONTRIBUTING.fr.md) explique pourquoi, et comment construire depuis un clone.

## Auteur

Markspot est créé et maintenu par [Adryan Serage](https://adryanserage.ca/).

## Licence

Apache 2.0. Voir les fichiers LICENSE et NOTICE (les polices Atkinson Hyperlegible sont sous licence SIL OFL 1.1).

Markspot est un outil indépendant. Il n'est ni affilié à Anthropic ou à OpenAI, ni approuvé ni parrainé par Anthropic ou OpenAI. « Claude » et « Claude Code » sont des marques d'Anthropic, PBC. « Codex » est un produit d'OpenAI.
