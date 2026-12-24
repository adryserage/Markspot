# Security policy

[En français](#politique-de-sécurité)

## Report a vulnerability

Use the [private report form](https://github.com/adryserage/Markspot/security/advisories/new). Only the maintainer sees it. Do not open a public issue for a vulnerability.

Say which version and system you use, what an attacker can do, and the steps to reproduce it. Leave out real notes, screenshots and keys.

## Supported versions

Only the latest version, on [npm](https://www.npmjs.com/package/markspot) and on the [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie), gets security fixes.

## Trust model

- One person, one system account, one notes folder. Markspot has no user accounts and does not separate several people who use the same folder.
- Sharing the notes folder means sharing the notes, their screenshots and the names of the sessions that listen. Share it only between your own computers.
- The dispatch key wakes your Claude Code sessions and signs your notes. Anyone who has it can write in your name. It stays outside the notes folder, and any program that runs under your account can read it.
- Someone who can write to the notes folder without the key cannot wake a session or pass a note off as yours. They can still read or delete notes, bring back an older signed file, and change a reply or the "resolved" state, which are not signed.
- `markspot link` lets one browser act as you on the computer where it runs: read and write notes, and wake sessions. The link works once, for 10 minutes. Paste only a link you made yourself, because your notes and screenshots go to its address. On a computer shared with other accounts, another account could take the tunnel's port while the tunnel is closed.
- Web pages are not trusted. What a page contains reaches Claude as data, apart from your comment.
- A session started with `--dangerously-skip-permissions` acts without asking. Markspot shows it as such and sends it only the notes you wrote. It reads this option on the command line, with the limits given in [the guide](docs/sending-notes.md#automatic-wake-up-research-preview): a mode chosen in the settings or during the session is not seen.

---

# Politique de sécurité

## Signaler une faille

Passe par le [formulaire de signalement privé](https://github.com/adryserage/Markspot/security/advisories/new). Seul le mainteneur le voit. N'ouvre pas d'issue publique pour une faille.

Donne la version et le système, ce qu'un attaquant peut faire, et les étapes pour le reproduire. Ne joins pas de vraies notes, de vraies captures ni de clé.

## Versions suivies

Seule la dernière version, sur [npm](https://www.npmjs.com/package/markspot) et sur le [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie), reçoit les correctifs de sécurité.

## Modèle de confiance

- Une personne, un compte système, un dossier de notes. Markspot n'a pas de comptes et ne sépare pas plusieurs personnes qui utilisent le même dossier.
- Partager le dossier des notes, c'est partager les notes, leurs captures et les noms des sessions qui écoutent. Partage-le seulement entre tes propres postes.
- La clé d'envoi réveille tes sessions Claude Code et signe tes notes. Une personne qui l'a peut écrire en ton nom. Elle reste hors du dossier des notes, et tout programme lancé sous ton compte peut la lire.
- Une personne qui peut écrire dans le dossier des notes sans avoir la clé ne peut ni réveiller une session, ni faire passer une note pour la tienne. Elle peut encore lire ou supprimer des notes, remettre un ancien fichier signé, et changer une réponse ou l'état « réglée », qui ne sont pas signés.
- `markspot link` laisse un navigateur agir en ton nom sur l'ordinateur où il tourne : lire et écrire des notes, et réveiller des sessions. Le lien sert une seule fois, pendant 10 minutes. Ne colle qu'un lien que tu as créé toi-même, car tes notes et tes captures vont à son adresse. Sur un ordinateur partagé avec d'autres comptes, un autre compte pourrait prendre le port du tunnel pendant que le tunnel est fermé.
- Les pages web ne sont pas fiables. Leur contenu arrive à Claude comme des données, à part de ton commentaire.
- Une session lancée avec `--dangerously-skip-permissions` agit sans demander. Markspot la montre comme telle et ne lui envoie que les notes que tu as écrites. Il lit cette option sur la ligne de commande, avec les limites données dans [le guide](docs/sending-notes.fr.md#réveil-automatique-aperçu-de-recherche) : un mode choisi dans les réglages ou pendant la session n'est pas vu.
