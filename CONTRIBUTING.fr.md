# Contribuer à Markspot

English: [CONTRIBUTING.md](CONTRIBUTING.md)

Merci de ton aide. Les signalements de bogues, les idées et les correctifs sont tous bienvenus.

## Façons de contribuer

- Signaler un bogue : ouvre une [issue](https://github.com/adryserage/Markspot/issues/new) avec ton navigateur, ton système, la version de Markspot (première ligne affichée par `markspot` sans argument) et les étapes qui montrent le bogue.
- Poser une question ou proposer une idée dans les [discussions](https://github.com/adryserage/Markspot/discussions).
- Corriger quelque chose : lis d'abord la section suivante.

## Discuter avant de coder

Seuls les collaborateurs peuvent ouvrir une pull request dans ce dépôt. Pour proposer un changement, ouvre une issue ou une [discussion](https://github.com/adryserage/Markspot/discussions) qui dit ce que tu veux changer et pourquoi. Si le mainteneur est d'accord dans ce fil, il fait le changement ou t'invite comme collaborateur pour que tu envoies la pull request. Sans discussion ou issue acceptée, il n'y a ni invitation ni pull request.

Les outils d'IA sont bienvenus. Dis dans la pull request lesquels tu as utilisés et pour quoi, et assure-toi de comprendre et d'avoir exécuté chaque ligne que tu envoies.

## Installation pour le développement

Depuis un clone :

```sh
git clone https://github.com/adryserage/Markspot
cd Markspot
npm install
npm run build
node dist/cli.js install
```

Ensuite, dans `chrome://extensions`, active le mode développeur, clique sur « Charger l'extension non empaquetée » et choisis le dossier `extension/` du dépôt. Retire d'abord la copie de la boutique, car les deux ont le même identifiant, et vérifie avant qu'aucune note n'affiche « En attente ». Depuis un clone, `node dist/cli.js` remplace `markspot` dans toutes les commandes de la documentation. N'utilise pas le plugin Claude Code avec un clone : il lance le `markspot` de ton `PATH`, pas le clone.

```sh
npm run build       # dist/cli.js et extension/dist/
npm run typecheck   # tsc --noEmit
npm test            # essais unitaires (node --test)
npm run smoke       # le serveur MCP construit, markspot listen, le parcours d'audit et l'installation
npm run smoke:old   # markspot 0.5.0 de npm sur le même dossier de notes (demande une connexion réseau)
npm run e2e         # essais de bout en bout, chacun dans son Chrome et son dossier de notes
npm run e2e:real    # une vraie session Claude Code de bout en bout (coûte quelques tours)
npm run e2e:real:codex   # la même chose avec une vraie session Codex, sous Linux ou Windows (coûte quelques tours)
npm run e2e:store   # l'extension servie en ce moment par le Chrome Web Store, avec ce programme local
npm run site        # le site, dans site/dist/
```

`npm run e2e` ne construit rien : lance d'abord `npm run build`. Il faut `google-chrome` (ou `MARKSPOT_CHROME`). Ce Chrome ne joint que cet ordinateur, jamais Internet. Ajoute des noms pour ne lancer que certains essais : `npm run e2e copy masks`. `npm test` comprend des données aléatoires à graine fixe (`tests/unit/fuzz.test.ts`) ; `MARKSPOT_FUZZ_SEED=<nombre>` en essaie une autre.

npm sert une nouvelle version avant que Google ait examiné son extension : le programme local doit donc continuer à marcher avec l'extension servie par la boutique. `npm run e2e:store` le vérifie dans son propre Chrome et son propre dossier de notes, et `npm publish` s'arrête en cas d'échec. Il lui faut `google-chrome` (ou `MARKSPOT_CHROME`), `unzip` et une connexion réseau.

`npm run e2e:real` et `npm run e2e:real:codex` utilisent ton compte, ton Markspot installé et le Chrome de `MARKSPOT_CDP` (par défaut `http://127.0.0.1:9223`). Pour Codex, lance d'abord `codex login` et `node dist/cli.js install --agent claude,codex`.

Avant d'ouvrir une pull request, lance `npm run typecheck`, `npm test` et `npm run smoke`. Lance aussi `npm run e2e` quand tu changes l'extension ou l'overlay de la page.

Les notes de conception sont dans [docs/conception.fr.md](docs/conception.fr.md).

## Ajouter un navigateur

Les navigateurs basés sur Chromium (Edge, Vivaldi, Arc…) sont déclarés dans `src/cli/browsers.ts`, une entrée chacun, qui dit où le navigateur cherche le programme local sur chaque système. `install`, `uninstall` et `doctor` le prennent en compte tout seuls. Ajoute son essai à `tests/unit/browsers.test.ts`.

## Changer la version

La version est dans `package.json`, `package-lock.json`, `extension/manifest.json` et `.claude-plugin/plugin.json`. Change-les ensemble : `npm run build` s'arrête quand le manifeste de l'extension diffère de `package.json`, et `npm test` échoue quand le plugin ou `package-lock.json` en diffère.

## Publier une version

1. Change la version (ci-dessus), date sa section dans les deux journaux des changements, et fusionne dans `main`.
2. Pose le tag sur ce commit : `git tag v<version> <commit> && git push origin v<version>`.
3. [`release.yml`](.github/workflows/release.yml) refuse un tag qui diffère de `package.json` ou qui n'est pas sur `main`. Il lance ensuite les contrôles de `npm publish`, dont `npm run e2e:store`, puis attend.
4. Le mainteneur ouvre l'exécution dans [Actions](https://github.com/adryserage/Markspot/actions/workflows/release.yml) et l'approuve avec « Review deployments ». GitHub lui laisse 30 jours. Un agent d'IA n'approuve jamais, même connecté au compte du mainteneur.
5. npm reçoit le paquet, puis la release GitHub paraît avec le paquet npm, le ZIP du Chrome Web Store et la section anglaise du journal des changements.

Le Chrome Web Store reste une étape à part : voir [CHROMEWEBSTORE.fr.md](CHROMEWEBSTORE.fr.md). Si une étape échoue pour une raison passagère, utilise « Re-run failed jobs ». Si le code est en cause, corrige-le et publie le numéro de version suivant.

Pour essayer les contrôles sans rien publier, lance le workflow à la main (« Run workflow »).

npm accepte le paquet sans mot de passe ni jeton, parce qu'il fait confiance à ce workflow ([trusted publishing](https://docs.npmjs.com/trusted-publishers)). Le mainteneur règle cela une seule fois, dans les [réglages du paquet](https://www.npmjs.com/package/markspot/access), sous « Trusted publishing », avec GitHub Actions. Les majuscules comptent :

| Champ | Valeur |
| --- | --- |
| Organization or user | `adryserage` |
| Repository | `Markspot` |
| Workflow filename | `release.yml` |
| Environment name | `npm` |
| Allowed actions | coche `npm publish` ; laisse `npm dist-tag` décoché |

Fais-le juste avant de pousser un tag : npm abandonne le réglage si aucune version n'est publiée avec lui dans les deux jours. npm ne vérifie pas les valeurs à l'enregistrement : une erreur ne se voit qu'à la publication.

## Langue et documentation

L'anglais est la langue par défaut : commentaires du code, commits, pull requests et tous les documents. Chaque document a sa traduction française à côté, nommée `<nom>.fr.md` (`docs/features.md` et `docs/features.fr.md`). Change les deux dans la même pull request. `LICENSE`, `NOTICE`, `skill/SKILL.md` et les modèles GitHub n'existent qu'en anglais.

Les textes de l'interface sont en anglais et en français dans `src/core/i18n.ts` et `extension/_locales/`.

npm montre le README de la dernière version publiée.

Le [site](https://adryserage.github.io/Markspot/fr/) est construit à partir de ces mêmes documents et de `site/landing.ts`, où chaque texte a son anglais et son français côte à côte. Une fusion dans `main` le publie. Ce que l'extension du Chrome Web Store n'a pas encore y est marqué avec `since("<version>")` : la marque disparaît quand `CHROMEWEBSTORE.md` indique cette version, ou une plus récente, comme publiée. `npm test` vérifie chaque lien entre ses pages.

## Pull requests

1. Crée une branche depuis `main`.
2. Fais un seul changement par pull request.
3. Ajoute une ligne à [CHANGELOG.md](CHANGELOG.md) et à [CHANGELOG.fr.md](CHANGELOG.fr.md) quand les utilisateurs verront le changement. Git garde les deux lignes quand deux pull requests en ajoutent chacune une (`.gitattributes`) ; après une fusion, vérifie qu'aucun titre n'est répété et qu'aucune ligne reformulée ou retirée n'est revenue.
4. Ouvre la pull request vers `main` et remplis le modèle, avec l'issue ou la discussion liée.
