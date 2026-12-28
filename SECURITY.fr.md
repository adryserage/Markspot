# Politique de sécurité

English: [SECURITY.md](SECURITY.md)

## Signaler une faille

Passe par le [formulaire de signalement privé](https://github.com/adryserage/Markspot/security/advisories/new). Seul le mainteneur le voit. N'ouvre pas d'issue publique pour une faille.

Donne la version et le système, ce qu'un attaquant peut faire, et les étapes pour le reproduire. Ne joins pas de vraies notes, de vraies captures ni de clé.

## Versions suivies

Seule la dernière version, sur [npm](https://www.npmjs.com/package/markspot) et sur le [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie), reçoit les correctifs de sécurité.

## Modèle de confiance

- Une personne, un compte système, un dossier de notes. Markspot n'a pas de comptes et ne sépare pas plusieurs personnes qui utilisent le même dossier.
- Partager le dossier des notes, c'est partager les notes, leurs captures et les sessions qui écoutent (nom du projet, chemin du dossier, nom du poste). Partage-le seulement entre tes propres postes.
- La clé d'envoi réveille tes sessions Claude Code et Codex et signe tes notes. Une personne qui l'a peut écrire en ton nom. Elle reste hors du dossier des notes, et tout programme lancé sous ton compte peut la lire.
- Une personne qui peut écrire dans le dossier des notes sans avoir la clé ne peut ni réveiller une session, ni faire passer une note pour la tienne. Elle peut encore lire ou supprimer des notes, remettre un ancien fichier signé, retirer des messages d'un fil, et changer l'état « réglée », qui n'est pas signé, ou la réponse en cours telle que Claude et la fiche la montrent. Un message retiré après l'envoi de la note arrête cet envoi. Une réponse qu'elle a changée ne part pas vers un ticket GitHub ou Linear, et elle ne peut pas lier une note à un autre ticket : chaque ordinateur ne suit que les liens que tu as faits dessus. Une réponse part seulement vers le ticket que suivait, pour cette note et à ce moment-là, l'ordinateur qui l'a écrite, et un ordinateur dont le navigateur est ouvert cesse de suivre un lien dès qu'il le voit disparu. Un ordinateur se souvient aussi des réponses qu'il a vues ajoutées à un ticket, et de celles qu'il a vues quitter une note rouverte : remises en place, ou leurs traces effacées du dossier, elles ne repartent pas. Il reste un cas : si tu délies une note sur un ordinateur et qu'une personne remet l'ancien lien avant qu'un autre ordinateur qui la suit aussi ait vu le changement, parce qu'il est éteint ou entre deux de ses lectures, celui-ci continue de suivre le ticket, pour les réponses écrites sur cet ordinateur-là. De même, un ordinateur qui suit le ticket mais n'a pas vu la note rouverte peut envoyer son ancienne réponse si une personne la remet, et un ordinateur qui n'a pas vu une réponse ajoutée peut l'ajouter de nouveau si elle a été supprimée du ticket et ses traces effacées du dossier.
- `markspot link` laisse un navigateur agir en ton nom sur l'ordinateur où il tourne : lire et écrire des notes, et réveiller des sessions. Le lien sert une seule fois, pendant 10 minutes. Ne colle qu'un lien que tu as créé toi-même, car tes notes et tes captures vont à son adresse. Sur un ordinateur partagé avec d'autres comptes, un autre compte pourrait prendre le port du tunnel pendant que le tunnel est fermé.
- Les pages web ne sont pas fiables. Leur contenu arrive à Claude comme des données, séparées de ton commentaire. C'est aussi le cas du début d'une réponse en échec, quand tu choisis de le joindre : le site ou son serveur a écrit ce texte, qui peut chercher à influencer une IA. Les secrets y sont masqués, mais le masquage n'est qu'un filet : lis chaque extrait avant d'enregistrer.
- Une session lancée avec `--dangerously-skip-permissions` agit sans demander. Markspot la montre comme telle et ne lui envoie que les notes que tu as écrites. Il lit cette option sur la ligne de commande, avec les limites données dans [le guide](docs/sending-notes.fr.md#réveil-automatique-aperçu-de-recherche) : un mode choisi dans les réglages ou pendant la session n'est pas vu.
