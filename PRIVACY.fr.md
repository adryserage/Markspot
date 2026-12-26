# Politique de confidentialité de Markspot

English: [PRIVACY.md](PRIVACY.md)

Date d'entrée en vigueur : 25 décembre 2026.

Markspot est une extension Chrome et un programme local. Tu t'en sers pour laisser des notes sur des pages web, à l'intention de ta propre session Claude Code ou Codex. Cette politique couvre l'extension publiée sur le Chrome Web Store et le paquet npm `markspot`.

## Ce que Markspot traite

Quand tu annotes une page, Markspot enregistre :

- l'adresse et le titre de la page ;
- l'élément que tu as marqué : son sélecteur, son texte visible, ses attributs utiles, ses styles calculés et, pour ces styles, la déclaration CSS d'origine (avec ses variables, son sélecteur et le fichier de sa feuille de style, quand la page laisse l'extension la lire) ;
- la taille de la fenêtre du navigateur ;
- deux captures de l'onglet visible : un gros plan de la zone, et l'écran entier avec la zone encadrée ;
- ton commentaire, et le dessin que tu ajoutes à la capture s'il y en a un ;
- sur un site en développement, le nom du composant et le chemin du fichier source que l'outil de build expose.

Quand Claude règle une note, Markspot garde aussi :

- les diffs des fichiers que Claude a changés, avec leur chemin dans le projet, une empreinte de chaque fichier, et le nom du projet et de l'ordinateur, dans le dossier des notes. Les secrets de forme connue sont masqués dans les diffs ;
- une capture de plus de l'élément marqué, prise quand tu ouvres Markspot sur la page rechargée. Elle est couverte comme les autres et reste dans le stockage de l'extension, dans le navigateur, jusqu'à ce que la note soit supprimée ou rouverte.

Markspot n'enregistre pas dans la note le texte tapé dans les champs de formulaire, mais une capture montre les champs ordinaires tels qu'ils sont à l'écran (un nom, un courriel). Il ne lit pas les pages que tu n'as pas annotées, et il ne suit pas ta navigation.

Avant de garder une capture, Markspot couvre de rectangles pleins ce qui semble sensible : les champs remplis de mot de passe, de code à usage unique et de carte bancaire, les champs nommés comme un secret, les jetons et les clés de forme connue, et les cadres d'un autre site. L'image non couverte n'est jamais gardée. Markspot ne peut pas tout reconnaître : une capture peut encore montrer quelque chose de sensible. La boîte de commentaire montre le gros plan avant l'enregistrement, pour que tu puisses annuler. Les captures que Claude Desktop ou Claude Code joint aux notes qu'il écrit ne sont pas couvertes.

## Où vont les données

- L'extension garde une note dans le stockage local du navigateur jusqu'à ce que le programme local la reçoive.
- Le programme local, lancé par le navigateur par native messaging, écrit les notes en fichiers JSON et PNG dans un dossier de ton ordinateur : `~/.local/share/markspot` sous Linux, `~/Library/Application Support/markspot` sous macOS, `%LOCALAPPDATA%\markspot` sous Windows, ou le dossier choisi avec `--data-dir`.
- Ta session Claude Code lit les notes quand tu le lui demandes. Ce que Claude Code envoie ensuite à Anthropic dépend de ton compte Claude Code et des conditions d'Anthropic, pas de Markspot. Si tu relies Claude Desktop, il peut lire les notes aussi, dans les mêmes conditions. Si tu as installé Markspot pour Codex, ta session Codex les lit de la même façon, et ce que Codex envoie à OpenAI dépend de ton compte Codex et des conditions d'OpenAI.

- Si tu colles un lien de `markspot link` dans la page « Installation », l'extension envoie plutôt tes notes et tes captures à ton autre ordinateur, à l'adresse du lien. Elle n'accepte que les adresses HTTPS et les adresses de cet ordinateur, comme l'entrée d'un tunnel SSH. Tu peux l'annuler sur la même page.

Markspot n'envoie rien au développeur ni à aucun autre serveur. Il n'a ni télémétrie, ni mesure d'audience, ni publicité, ni compte. Sans un tel lien, l'extension ne fait aucune requête réseau. Le programme local n'ouvre aucun port réseau ; `markspot link`, que tu lances toi-même, n'écoute que sur l'adresse propre à cet ordinateur (127.0.0.1).

## Partage et vente

Le développeur ne recueille pas tes données : il n'y a donc rien à vendre ni à partager. Markspot n'utilise tes données que pour remettre tes notes à ta propre session Claude Code ou Codex, et à Claude Desktop si tu le relies.

## Garder et supprimer les données

Les notes restent sur ton ordinateur jusqu'à ce que tu les supprimes. Tu peux les supprimer dans l'extension (« Supprimer », « Effacer réglées », « Tout effacer ») ou en supprimant le dossier des notes. `markspot uninstall` supprime aussi les notes, sauf un dossier choisi avec `--data-dir`, qu'un autre ordinateur peut partager. Retirer l'extension de Chrome supprime ce qu'elle gardait dans le stockage du navigateur.

## Changements

Les changements de cette politique sont publiés dans ce fichier, avec une nouvelle date d'entrée en vigueur. L'historique est dans le journal des commits du dépôt.

## Contact

Pour une question sur cette politique, ouvre une issue sur https://github.com/adryserage/Markspot/issues.
