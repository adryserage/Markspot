# Confidentialité et sécurité

English: [privacy-and-security.md](privacy-and-security.md) · [Retour au README](../README.fr.md)

Ce que Markspot garde, ce qu'il cache et ce qu'il ne protège pas.

- Markspot lui-même n'envoie rien hors de ton poste, sauf si tu colles un lien vers [un autre de tes ordinateurs](other-computers.fr.md#claude-code-sur-un-autre-ordinateur). Il n'a ni télémétrie ni serveur. Les notes et les captures n'arrivent au modèle que par ta propre session Claude Code, ou par Claude Desktop si tu l'as relié, au moment où il les lit. La politique complète est dans [PRIVACY.md](../PRIVACY.md) (en anglais).
- Pour signaler une faille en privé, et pour lire ce que Markspot protège et ce qu'il ne protège pas, voir [SECURITY.md](../SECURITY.md#politique-de-sécurité).
- Aucun processus n'écoute sur le réseau. `markspot link`, que tu lances à la main, n'écoute que sur `127.0.0.1`. Le navigateur ne laisse que l'extension Markspot, reconnue par son identifiant fixe, parler au programme local.
- Avant de garder une capture, Markspot peint un rectangle plein sur ce qui semble sensible, dans les deux images : les champs remplis de mot de passe, de code à usage unique et de carte bancaire, les champs dont le nom contient `token` ou `secret`, les jetons et les clés de forme connue écrits dans la page, et les cadres d'un autre site. Claude reçoit la liste de ces rectangles. Tout n'est pas reconnu : un secret en clair sans forme connue, ou dessiné dans une image, reste visible. Regarde l'aperçu dans la boîte de commentaire avant d'enregistrer, et annule au besoin.
- Le texte tapé dans un champ de formulaire n'est jamais gardé dans les données de la note. Les secrets sont masqués dans l'adresse de la page, liens à usage unique compris (`/reset/…`), et dans le texte et les attributs de l'élément.
- Tu tapes ton commentaire dans une iframe de l'extension, que la page ne peut pas lire. Sur une page qui interdit les scripts des iframes, Markspot prend un champ ordinaire et avertit que la page peut voir la saisie.
- Sur un site en développement (Vue, Svelte, React), la note garde le nom du composant et le chemin de son fichier source tel que l'outil de build le donne. Ce chemin peut contenir ton nom d'utilisateur. Il reste dans le dossier des notes et dans l'export.
- Sous macOS et Linux, les fichiers sont créés avec les droits 0600 et les dossiers avec 0700. Sur un partage réseau, ce sont les droits du partage qui comptent, et toute personne qui peut y écrire peut y déposer une note. Une telle note n'est pas signée : Claude le sait et doit te demander avant d'agir. La réponse et l'état « réglée » d'une note ne sont pas signés.
- Avec « Claude Desktop peut envoyer des notes » coché, tout programme de ce poste qui lance le serveur MCP de Markspot peut créer des notes et réveiller une session qui écoute (voir [Utiliser Markspot depuis Claude Desktop](sending-notes.fr.md#utiliser-markspot-depuis-claude-desktop)).
- La clé d'envoi signe les notes, les options et les envois « Envoyer à Claude ». Garde-la secrète, et hors de tout dossier partagé (voir [Deux postes, un seul dossier de notes](other-computers.fr.md#deux-postes-un-seul-dossier-de-notes)).
