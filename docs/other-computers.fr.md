# Utiliser Markspot avec un autre ordinateur

English: [other-computers.md](other-computers.md) · [Retour au README](../README.fr.md)

Ton navigateur et Claude Code peuvent tourner sur deux ordinateurs. Il y a deux façons :

- un lien, le plus simple : rien à partager, mais il faut le refaire quand tu relances le navigateur ;
- un dossier de notes partagé, qui reste en place, pour deux postes du même réseau.

## Claude Code sur un autre ordinateur

Quand Claude Code tourne sur un autre ordinateur, un serveur joint par SSH par exemple, un lien y amène tes notes sans dossier partagé. Markspot doit y être installé aussi, en version 0.6.0 ou plus récente.

1. Sur l'ordinateur où tourne Claude Code, lance `markspot link`, ou demande un lien Markspot à la session. Il affiche une adresse comme `http://127.0.0.1:8737/#…`.
2. Sur l'ordinateur du navigateur, ouvre le tunnel et laisse-le ouvert : `ssh -N -L 8737:127.0.0.1:8737 <utilisateur>@<serveur>`.
3. Clic droit sur l'icône Markspot, puis « Installation ». Colle le lien sous « Claude Code sur un autre ordinateur ».

Dès lors, les nouvelles notes, et celles qui attendaient dans le navigateur, vont à cet ordinateur. « Revenir à ce poste » annule. Tant que le lien est coupé, les notes attendent dans le navigateur : elles ne reviennent jamais toutes seules à ce poste.

- Le lien sert une seule fois, pendant 10 minutes. Le navigateur reçoit alors un secret gardé en mémoire : après avoir quitté le navigateur ou arrêté `markspot link`, relance la commande et colle le nouveau lien.
- `markspot link` prend la place de `markspot host`, le programme que le navigateur lance. Il n'écoute que sur `127.0.0.1` : le réseau ne peut pas le joindre sans ton tunnel. Il ne répond qu'à l'extension Markspot. Il s'arrête si le lien ne sert pas, et après 12 heures sans navigateur. Une session Claude Code limite la durée de ses commandes en arrière-plan : pour un lien qui dure la journée, lance `markspot link` dans ton propre terminal.
- `--port <n>` change le port. `--url https://notes.exemple.com` affiche plutôt cette adresse, quand tu mets ton propre proxy HTTPS devant. Configure-le pour accepter des requêtes de 64 Mo (`client_max_body_size` dans nginx), sinon les notes aux grandes captures restent « En attente ». L'extension refuse toute adresse qui n'est ni en HTTPS ni sur ce poste.

## Deux postes, un seul dossier de notes

Pour annoter sur un poste et laisser Claude Code régler les notes depuis un autre, les deux lisent le même dossier de notes, partagé sur le réseau. Partage seulement ce dossier, par exemple un partage Samba `markspot-notes` dont le chemin est `~/.local/share/markspot`. Sur le poste qui ne garde pas le dossier, installe avec `--data-dir` et un chemin absolu vers le partage, par exemple sous Windows :

```sh
markspot install --data-dir \\serveur\markspot-notes
```

Les lanceurs et la déclaration du programme local restent sur chaque poste, hors du dossier des notes, à côté de la clé. Jusqu'à la version 0.5.0, les lanceurs étaient dans le dossier `bin` du dossier des notes : une personne qui pouvait écrire dans le partage pouvait changer un programme que ce poste exécute. Lance `markspot install` après la mise à jour pour les déplacer, puis relance tes sessions Claude Code. Seuls les notes, les envois, les sessions qui écoutent (nom du projet, chemin du dossier, nom du poste) et les trois options gardées dans le dossier des notes passent par le partage.

Les deux postes signent leurs envois « Envoyer à Claude » avec la même clé. Une session n'accepte que les envois signés, datés de moins de 25 heures et jamais vus, pour qu'un fichier déposé ou recopié sur le partage ne puisse pas la réveiller. Un envoi garde aussi le commentaire et le fil de chaque note tels qu'ils étaient à l'envoi : si un message est changé ou retiré avant que la session le prenne, la note ne part pas.

La clé signe aussi chaque note, avec ses captures, et les options « Réveil automatique » et « Claude Desktop et Claude Code peuvent envoyer des notes ». Quand une note n'est pas signée, ou a été changée dans le dossier, Claude apprend que son auteur est inconnu et qu'il doit te demander avant d'agir. C'est aussi le cas des notes écrites avant la version 0.6.0, et des notes d'un poste qui a une autre clé. Une option non signée est ignorée.

Chaque message du fil d'une note est un fichier à part, signé de la même façon : les deux postes lisent donc le même fil. Un poste avec une version plus ancienne lit, règle et rouvre encore la note sans toucher au fil, mais il ne le voit pas : pour lire un fil et le continuer, il faut la version 0.6.1 ou plus récente sur les deux. Une réponse écrite par une version plus ancienne rejoint le fil sans signature. Une session qui agit sans demander refuse alors la note. Elle refuse aussi une note avec un fil envoyée depuis une version plus ancienne, qui ne dit pas ce qu'était le fil.

`install` crée la clé sur le premier poste. Recopie-la une fois sur le second :

1. Sur le premier poste, `markspot key` affiche la clé. Enregistre-la dans un fichier, sur une clé USB par exemple.
2. Sur le second, lance `markspot install --key-file <ce fichier>`, puis supprime le fichier.

La clé est rangée hors du dossier des notes : `~/.config/markspot/dispatch.key` sous Linux, `~/Library/Application Support/markspot-key/dispatch.key` sous macOS et `%LOCALAPPDATA%\markspot-key\dispatch.key` sous Windows. Partage seulement le dossier des notes, jamais tout ton dossier personnel. La clé passerait aussi par le partage, et une personne qui peut y écrire pourrait fabriquer un envoi.
