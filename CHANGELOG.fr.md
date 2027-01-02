# Journal des versions

English: [CHANGELOG.md](CHANGELOG.md)

## Non publié

### Changements

- Le programme local prend environ un quart de temps de processeur en moins pour surveiller un dossier de notes aux longs fils. ([#236](https://github.com/adryserage/Markspot/issues/236))

### Corrections

- Une page dont l'adresse dépasse 2 000 caractères ne pouvait ni envoyer ses notes, ni montrer les sessions à l'écoute. ([#236](https://github.com/adryserage/Markspot/issues/236))
- Effacer un site de plus de 500 notes était refusé. ([#236](https://github.com/adryserage/Markspot/issues/236))
- Un envoi vers un dossier au nom de plus de 80 caractères pouvait attendre sans fin, quand le nom était coupé sur un espace. ([#236](https://github.com/adryserage/Markspot/issues/236))
- Sur un ordinateur dont l'horloge retarde de plus d'une heure, un envoi pouvait disparaître pendant qu'une session le traitait. ([#236](https://github.com/adryserage/Markspot/issues/236))
- La réponse d'une note déjà réglée arrive à Claude présentée comme une trace, pas comme des consignes, quand il essaie de la régler de nouveau. ([#236](https://github.com/adryserage/Markspot/issues/236))
- Un long texte pouvait être coupé au milieu d'un emoji dans les listes, les envois, les styles et les tickets. ([#236](https://github.com/adryserage/Markspot/issues/236))
- Le programme local répétait le même avertissement sur un message illisible toutes les 5 secondes. Il le dit maintenant une fois. ([#236](https://github.com/adryserage/Markspot/issues/236))
- La liste des notes et les envois donnaient à Claude une réponse passée sans dire que c'est une trace, pas des consignes. ([#238](https://github.com/adryserage/Markspot/issues/238))

## 0.9.1 (2027-01-01)

Après la mise à jour, lance `markspot install` : un ancien programme local accepte une note avec des étapes, mais les retire. Markspot t'avertit maintenant quand cela arrive.

### Changements

- Les secrets connus sont masqués plus vite : une réponse en échec de 1 Mo prend moins d'une seconde au lieu de plusieurs. ([#202](https://github.com/adryserage/Markspot/issues/202))
- Le programme local prend environ deux fois moins de temps de processeur pour surveiller le dossier des notes. ([#207](https://github.com/adryserage/Markspot/issues/207))

### Corrections

- « Envoyer à Claude » pouvait perdre ses notes quand le dossier partagé était coupé un instant, juste au moment où une session les prenait. La session les relit maintenant environ une minute plus tard. ([#228](https://github.com/adryserage/Markspot/issues/228))
- `markspot listen` s'arrêtait sur une erreur quand le dossier des notes disparaissait un instant. Il attend maintenant son retour. ([#228](https://github.com/adryserage/Markspot/issues/228))
- La réponse d'une note réglée arrive maintenant à Claude signalée comme une trace, sans valeur de consigne : dans un dossier partagé, quelqu'un d'autre peut écrire ce texte. ([#228](https://github.com/adryserage/Markspot/issues/228))
- Quand la capture expirait avant l'enregistrement de la note, le message s'affichait en anglais, même en français. Il te dit maintenant de copier d'abord ton commentaire. ([#228](https://github.com/adryserage/Markspot/issues/228))
- `claude "corrige le bouton"`, dans une session qui écoute Markspot, ne démarrait pas : Claude Code prenait la phrase pour un canal. Pareil pour `markspot claude "…"`. ([#221](https://github.com/adryserage/Markspot/issues/221))
- `claude logs`, `claude rm`, `claude agents` et d'autres sous-commandes récentes demandaient si Markspot devait écouter, et ouvraient une session si tu disais oui. ([#221](https://github.com/adryserage/Markspot/issues/221))
- Une seule ligne avec une fin de ligne Windows dans `.bashrc` ou `.zshrc` cassait la fonction `claude` ajoutée par `markspot install`. Relance `markspot install` pour la réparer. ([#221](https://github.com/adryserage/Markspot/issues/221))
- Une note sur un élément comme `<o:p>`, dans une page faite avec Word, perdait son élément : la pastille ne le suivait pas, et Claude recevait un sélecteur inutilisable. ([#221](https://github.com/adryserage/Markspot/issues/221))
- Une seule note illisible dans le dossier des notes (un fichier à la place d'un dossier, une note créée par un autre compte) cachait toutes les autres et, sous Linux, pouvait arrêter le programme local. Elle est maintenant ignorée. ([#219](https://github.com/adryserage/Markspot/issues/219))
- Un fichier au numéro démesuré dans le dossier des notes empêchait d'en créer de nouvelles. ([#219](https://github.com/adryserage/Markspot/issues/219))
- « Copier pour Claude », pendant que le programme local était absent, pouvait retirer toutes les pastilles de la page ouverte. Elles restent maintenant. ([#211](https://github.com/adryserage/Markspot/issues/211))
- Après une coupure de plus d'une minute, ou quand la liste des notes tardait à venir, la page ouverte gardait la pastille d'une note supprimée et ne montrait pas une note réglée entre-temps. Elle se met maintenant à jour toute seule. ([#208](https://github.com/adryserage/Markspot/issues/208))
- Une note supprimée pendant que la connexion au programme local ou à un autre ordinateur était coupée gardait sa pastille sur les pages ouvertes. ([#207](https://github.com/adryserage/Markspot/issues/207))
- Une adresse avec une très longue suite de barres obliques pouvait bloquer la page et l'extension. ([#207](https://github.com/adryserage/Markspot/issues/207))
- « Copier le résumé pour une PR » pouvait figer la page plusieurs secondes sur une note avec une très longue suite d'espaces ou d'accents graves. ([#202](https://github.com/adryserage/Markspot/issues/202))
- Un programme local lent à démarrer, sur un ordinateur chargé, restait marqué absent. Markspot redemande maintenant tant que la connexion est ouverte. ([#202](https://github.com/adryserage/Markspot/issues/202))
- Une réponse enregistrée pendant le réveil de l'extension pouvait attendre 3 secondes pour rien, et un changement d'ordinateur en pleine synchronisation pouvait montrer une liste de notes vide. ([#202](https://github.com/adryserage/Markspot/issues/202))
- Une note réglée juste après son enregistrement, ou corrigée de nouveau juste après ta réponse, pouvait rester ouverte sur la page jusqu'à la connexion suivante. ([#199](https://github.com/adryserage/Markspot/issues/199))
- Quand une page apprenait une correction seulement après son chargement, la pastille ne disait pas si la correction se voit sur la page. ([#199](https://github.com/adryserage/Markspot/issues/199))
- Dans T3 Code, quand son relais remet déjà les notes à la conversation, `markspot listen` le dit et se termine avec le code 4 au lieu d'écouter une deuxième fois, et Claude a pour consigne de ne pas le relancer. ([#200](https://github.com/adryserage/Markspot/issues/200))
- Une note envoyée pouvait revenir une deuxième fois, ou faire échouer l'attente, si le délai au bout duquel une session en attente quitte la page expirait pendant sa prise ou sa lecture. ([#190](https://github.com/adryserage/Markspot/issues/190))
- Un jeton partagé entre deux liens autour d'un `<textarea>` rempli est masqué des deux côtés. Dans un ticket, `/home/<nom>` ou `/Users/<nom>` dans le commentaire d'un agent devient `~/`. Un long texte écrit sans espaces, en chinois ou en japonais par exemple, garde son début au lieu d'un « … » seul. ([#175](https://github.com/adryserage/Markspot/issues/175))
- Les pastilles des notes suivent maintenant leur élément quand la page bouge sans défilement ni changement de taille de la fenêtre : un panneau qui s'ouvre, une image qui charge, un élément qui part. ([#183](https://github.com/adryserage/Markspot/issues/183))

## 0.9.0 (2027-01-01)

Après la mise à jour, lance `markspot install` : un ancien programme local accepte une note avec des étapes, mais les retire.

### Ajouts

- « Enregistrer les étapes », dans le menu des notes, enregistre ce qui mène à un bug : clics, champs remplis, choix, Entrée, Échap, formulaires envoyés et pages ouvertes, 30 étapes au plus, d'une page à l'autre du même site. Ce que tu tapes ou choisis n'est jamais gardé. La boîte « Nouvelle note » liste les étapes, et tu peux retirer chacune d'elles. Claude et « Copier pour Claude » reçoivent la liste et un test Playwright à compléter. ([#148](https://github.com/adryserage/Markspot/issues/148))
- Lie une note à un ticket GitHub ou Linear depuis sa fiche. Si tu actives la synchronisation pour le site, la réponse est ajoutée une fois au ticket quand la note est réglée, et la fiche montre si le ticket est fermé et ses derniers commentaires. Éteint par défaut. GitHub passe par `gh` ; pour Linear, lance `markspot linear login`. ([#149](https://github.com/adryserage/Markspot/issues/149))
- « Revue de design », dans le menu des notes, encadre les éléments de la page dont une couleur, une taille de texte, un `padding`, une `margin`, un `gap` ou un arrondi est écrit en dur alors qu'une variable de `:root` a la même valeur, ou une valeur proche. Les écarts sont groupés par règle CSS, et un clic ouvre une note déjà remplie, à relire avant de l'enregistrer. Rien ne change dans la page. ([#147](https://github.com/adryserage/Markspot/issues/147))
- Une note peut porter les 5 dernières réponses en échec, souvent le message d'erreur du serveur lui-même : coche « Joindre aussi les réponses en échec » dans la boîte de commentaire. La case est décochée par défaut partout, et sans elle aucun texte de réponse n'est lu. Chaque extrait s'affiche avant l'enregistrement, entier, avec ses secrets connus masqués, et peut être retiré. Texte brut et JSON seulement, 1 Mo chacun au plus. ([#141](https://github.com/adryserage/Markspot/issues/141))

### Changements

- Plus aucune limite de longueur pour un commentaire, une réponse ou un message, pour toi comme pour Claude : ils s'arrêtaient à 4 000 caractères, parfois sans le dire. Une très longue note arrive à Claude en plusieurs parties, et un long fil s'affiche entier dans sa fiche. Mets Markspot à jour sur chaque ordinateur qui partage ton dossier de notes : une ancienne version ne montre pas une note dont le commentaire dépasse 4 000 caractères. ([#181](https://github.com/adryserage/Markspot/issues/181))

### Corrections

- « Copier le résumé pour une PR » et les réponses en échec masquent plus de secrets : un cookie, le mot de passe de `curl -u`, un mot de passe cité dans une phrase, dans une balise XML ou dans un affichage PHP, un numéro de carte, un IBAN, une variable comme `STRIPE_KEY`. Le résumé cache aussi la machine de `ssh root@serveur`, un dossier personnel avec un espace et un chemin collé à une option, et ne cache plus `config.local` ni `self.internal`. Un secret de forme inconnue passe encore : relis le texte avant de le partager. ([#177](https://github.com/adryserage/Markspot/issues/177))

## 0.8.0 (2027-01-01)

Après la mise à jour, lance `markspot install`.

### Ajouts

- Une note peut avoir une priorité : « Bloquante », « Normale » (par défaut) ou « Finition », dans la boîte « Nouvelle note » ou après coup avec « Modifier ». Claude règle les bloquantes d'abord. ([#143](https://github.com/adryserage/Markspot/issues/143))
- « Grouper par », dans le menu des notes, range les notes par page, priorité ou composant, et « Envoyer ce groupe » n'envoie que les notes ouvertes d'un groupe. ([#143](https://github.com/adryserage/Markspot/issues/143))
- « Copier le résumé pour une PR » copie les notes réglées en Markdown, par composant, sans adresse locale, chemin absolu ni secret connu. ([#143](https://github.com/adryserage/Markspot/issues/143))
- `markspot_list_annotations` donne la priorité et le composant de chaque note, et peut ne garder qu'une priorité. ([#143](https://github.com/adryserage/Markspot/issues/143))
- « Créer une issue GitHub », dans la fiche d'une note ouverte et dans le menu, ouvre un onglet avec l'issue déjà remplie : ton commentaire, l'adresse de la page, l'élément, son composant et ses styles. Tu la relis là-bas et tu la valides toi-même. Le gros plan masqué va dans le presse-papiers, prêt à coller. Linear marche aussi : colle l'adresse d'une équipe. Le choix est gardé pour chaque site. Le texte part chez GitHub ou Linear dès l'ouverture de l'onglet, et le formulaire le dit. Aucune permission nouvelle, aucun jeton. ([#145](https://github.com/adryserage/Markspot/issues/145))
- Une fois la page rechargée, Markspot vérifie chaque note réglée par Claude ou Codex : la pastille et la fiche disent « Changé », « Rien n'a changé » ou « Introuvable ». La fiche liste les écarts, à côté de « Répondre », et « Vérifier de nouveau » relit l'élément. Aucune note n'est rouverte toute seule. ([#144](https://github.com/adryserage/Markspot/issues/144))
- « Comparer sur la page », dans la fiche d'une note réglée, pose la capture « Avant » sur l'élément à sa taille réelle, avec un curseur ou une transparence réglable. ([#142](https://github.com/adryserage/Markspot/issues/142))
- « Joindre d'autres tailles d'écran », dans la boîte « Nouvelle note », décochée par défaut : la note dit quels styles déclarés de l'élément changent à 375, 768 et 1440 px, ou aux largeurs choisies dans les options. Claude a pour consigne de vérifier chaque taille avant de régler la note. La page n'est ni redimensionnée ni rechargée, et aucune capture n'est ajoutée : les feuilles de style sont lues. Une taille qui n'a pas pu être lue, ou pas en entier, est signalée. ([#140](https://github.com/adryserage/Markspot/issues/140))
- Une note donne l'accessibilité de l'élément : son rôle, son nom accessible et d'où il vient, ses états, le contraste de son texte avec le ratio que demande WCAG AA, et les éléments les plus proches qui ont un rôle. Quand le ratio n'est pas sûr (image, dégradé, fond semi-transparent), la note le dit au lieu de donner un chiffre. ([#139](https://github.com/adryserage/Markspot/issues/139))

### Corrections

- Les fichiers locaux (`file://`) ne partagent plus un seul choix « Envoyer à » : chaque page garde le sien. Choisis de nouveau la session, une fois, pour ces pages. ([#145](https://github.com/adryserage/Markspot/issues/145))
- Une note ne garde plus, dans le texte visible de l'élément, le texte d'une zone modifiable ni le choix fait dans une liste construite par la page. La moitié d'un jeton coupé entre deux éléments est masquée aussi. ([#139](https://github.com/adryserage/Markspot/issues/139))

## 0.6.1 (2027-01-01)

Après la mise à jour, lance `markspot install`.

### Ajouts

- Codex CLI marche avec Markspot : `markspot install --agent codex`, ou `--agent claude,codex` pour les deux. Dis « écoute mes annotations Markspot » à Codex, puis choisis « site (Codex) » dans « Envoyer à ». Sans `--agent`, rien ne change. ([#71](https://github.com/adryserage/Markspot/issues/71))
- Les options ont leur page : clic droit sur l'icône Markspot, puis « Options ». La langue, le réveil automatique et « Claude Desktop peut envoyer des notes » y passent. Le menu du clic droit garde « Installation » et « Exporter les notes ». ([#113](https://github.com/adryserage/Markspot/issues/113))
- Nouvelle option « Écoute permanente » : une session à l'écoute reste disponible tant qu'elle est ouverte, au lieu de s'arrêter après une heure sans note. Désactivée par défaut. ([#113](https://github.com/adryserage/Markspot/issues/113))
- Une note peut porter les erreurs de console et les requêtes échouées de la page depuis l'activation de Markspot. La boîte de commentaire les compte et les liste, permet de retirer chacune, et ne les joint par défaut que sur `localhost`. Les en-têtes et les corps ne sont jamais gardés, et les secrets des adresses sont masqués. ([#68](https://github.com/adryserage/Markspot/issues/68))
- Nouvelle option « Écouter dès le chargement sur localhost », éteinte par défaut : elle capte aussi ce qui échoue pendant le chargement, une fois Alt+C pressé dans l'onglet. ([#68](https://github.com/adryserage/Markspot/issues/68))
- La fiche d'une note réglée par Claude montre l'élément avant et après la correction, avec un curseur, et les fichiers changés avec leur diff. La capture « après » est prise quand tu ouvres Markspot sur la page rechargée. ([#67](https://github.com/adryserage/Markspot/issues/67))
- « Annuler ce changement », dans cette fiche, demande à la session qui a fait la correction de l'annuler. Si un fichier a changé depuis, rien n'est annulé et la fiche dit pourquoi. ([#67](https://github.com/adryserage/Markspot/issues/67))
- Audit : une session Claude Code munie d'un outil de navigateur peut auditer un site et envoyer ses notes à une autre session, avec les mêmes règles que Claude Desktop. Ses notes affichent « De Claude Code ». L'option, maintenant sous « Audit », s'appelle « Claude Desktop et Claude Code peuvent envoyer des notes » : si tu l'avais cochée, elle le reste. Lis chaque note avant de l'envoyer, surtout sur un site qui n'est pas le tien. Le guide des fonctions donne trois consignes à copier. ([#70](https://github.com/adryserage/Markspot/issues/70))
- Une consigne collée dans Claude Code installe Markspot, et il reste un clic dans le navigateur. Elle est dans le README. ([#65](https://github.com/adryserage/Markspot/issues/65))
- Un plugin Claude Code apporte le serveur MCP, le skill et la commande `/markspot:install`. ([#65](https://github.com/adryserage/Markspot/issues/65))
- `markspot install` ouvre la page de l'extension sur le Chrome Web Store et dit quand l'extension se connecte. `--no-open` garde la ligne « to do ». ([#65](https://github.com/adryserage/Markspot/issues/65))
- Une note dit où chaque style est écrit : la déclaration CSS, sa chaîne `var()` jusqu'à la valeur finale, le sélecteur ou la classe Tailwind, et le fichier quand la page le donne. Claude change le jeton au lieu d'écrire une valeur en dur. Les feuilles d'une autre origine ne sont pas lisibles : la note garde alors la valeur calculée seule. ([#69](https://github.com/adryserage/Markspot/issues/69), [#127](https://github.com/adryserage/Markspot/issues/127))
- Réponds sur la pastille. Dans la fiche d'une note réglée, « Répondre » prend une nouvelle capture et « Renvoyer à Claude » rouvre la note avec tout son fil, que Claude lit avant de corriger. Le fil est dans la fiche, les copies et l'export JSON. ([#66](https://github.com/adryserage/Markspot/issues/66))
- Une note ou une réponse qui commence par `?` est une question : Claude a pour consigne de répondre sur la pastille et de ne changer aucun fichier. ([#66](https://github.com/adryserage/Markspot/issues/66))

### Changements

- Markspot a un [site](https://adryserage.github.io/Markspot/fr/), en anglais et en français, avec tous les guides. ([#137](https://github.com/adryserage/Markspot/issues/137))
- Le README est plus court, commence par ce que fait Markspot et montre ses fonctions en courtes animations. Les détails sont dans des guides du dossier `docs/`, en anglais et en français : installation et dépannage, envoi des notes, autre ordinateur, confidentialité et sécurité. ([#99](https://github.com/adryserage/Markspot/issues/99))
- L'anglais est la langue par défaut de la documentation, et chaque document a sa version française à côté, nommée `.fr.md` : la politique de confidentialité, la politique de sécurité, le guide de contribution et les notes de conception existent maintenant dans les deux langues. ([#105](https://github.com/adryserage/Markspot/issues/105))
- Le programme local fait un tiers de sa taille d'avant, et le code de l'extension est presque deux fois plus petit. ([#115](https://github.com/adryserage/Markspot/issues/115), [#130](https://github.com/adryserage/Markspot/issues/130))

### Corrections

- Sans le programme local, le premier Alt+C n'attend plus 3 secondes, pendant lesquelles les clics partaient dans la page. ([#103](https://github.com/adryserage/Markspot/issues/103))
- La page d'installation ne signale plus l'étape « extension in the browser » comme manquante quand les notes vont à un autre ordinateur par `markspot link`. ([#102](https://github.com/adryserage/Markspot/issues/102))
- Les textes pour Claude, l'aide de `markspot listen` et le bloc ajouté aux fichiers de démarrage du shell ne mêlent plus de français à l'anglais. Lance `markspot install` après la mise à jour : `markspot doctor` signale la fonction `claude` comme manquante jusque-là. ([#106](https://github.com/adryserage/Markspot/issues/106))
- Une seule note abîmée ne cache plus toutes les autres et n'arrête plus le programme local. ([#115](https://github.com/adryserage/Markspot/issues/115))
- Un jeton ou un mot de passe dans une adresse contenue dans une autre est masqué même quand cette adresse est mal écrite. ([#115](https://github.com/adryserage/Markspot/issues/115))
- La valeur d'un paramètre d'adresse nommé `pin` ou `credential`, ou placé après un `;`, est masquée aussi dans l'adresse de la page, même quand son nom est encodé (`%63ode`) ou qu'elle contient un `&` encodé. ([#68](https://github.com/adryserage/Markspot/issues/68))
- Une page au texte inhabituel ne peut plus figer Markspot plusieurs secondes pendant la recherche des secrets, et une note avec de grandes captures arrive plus vite au programme local. ([#115](https://github.com/adryserage/Markspot/issues/115))
- `markspot install` déclare le programme local à un navigateur lancé pour la première fois pendant qu'il attend l'extension. ([#119](https://github.com/adryserage/Markspot/issues/119))
- Relancé après le retrait de l'extension, `markspot install` affiche l'adresse de la boutique. ([#119](https://github.com/adryserage/Markspot/issues/119))
- `markspot doctor` ne s'arrête plus sur un `host-status.json` abîmé. ([#119](https://github.com/adryserage/Markspot/issues/119))

## 0.6.0 (2026-12-24)

Après la mise à jour, lance `markspot install`, relance tes sessions Claude Code, et refais les choix « Réveil automatique » et « Claude Desktop peut envoyer des notes » : les deux sont revenus à leur valeur de départ.

### Ajouts

- Le menu des notes a deux vues, « Cette page » et « Tout le site ». « Tout le site » montre toutes les notes de la même origine, groupées par page. Une note laissée sur une page dont l'adresse n'existe plus s'envoie, se règle, se modifie ou se supprime depuis une autre page du site. Le menu s'ouvre maintenant sur une page sans note. ([#78](https://github.com/adryserage/Markspot/issues/78))
- « Copier pour Claude » marche sans le programme local. Il copie une note, ou toutes les notes ouvertes, en Markdown à coller dans Claude Code ou un autre agent. Le menu les copie aussi en JSON, et « Copier la capture » copie le gros plan. Une note copiée affiche « Copiée ». Quand le programme local manque, « Envoyer à Claude » est désactivé et le menu dit pourquoi. ([#63](https://github.com/adryserage/Markspot/issues/63))
- Une page d'installation s'ouvre à l'ajout de l'extension. Elle montre chaque étape (programme local, versions, dossier des notes, Claude Code, session à l'écoute, raccourci Alt+C), donne la commande à copier pour celle qui manque et se met à jour toute seule. Clic droit sur l'icône de la barre d'outils, puis « Installation », pour la rouvrir. Node 20 suffit maintenant pour lancer Markspot. ([#64](https://github.com/adryserage/Markspot/issues/64))
- L'extension s'appelle maintenant « Markspot : annote les pages web pour ton agent de code » dans le Chrome Web Store. Le navigateur montre toujours « Markspot ». Quand Claude a réglé trois de tes notes, la fiche que tu ouvres montre un lien « Donner un avis sur Markspot », une seule fois. ([#62](https://github.com/adryserage/Markspot/issues/62))
- Claude Code peut tourner sur un autre ordinateur sans dossier partagé. `markspot link` affiche un lien qui sert une seule fois, pendant 10 minutes. Colle-le dans la page d'installation : tes notes vont là-bas, par un tunnel SSH ou ta propre adresse HTTPS. ([#50](https://github.com/adryserage/Markspot/issues/50))

### Corrections

- La barre d'aide en haut de la page (« Note 1 enregistrée. Clique ailleurs pour en ajouter une. ») passait sous les boutons du menu des notes dans une fenêtre de moins d'environ 1600 px de large en anglais et 1800 px en français. Elle glisse maintenant vers la gauche, puis passe à la ligne, pour laisser les boutons libres. ([#40](https://github.com/adryserage/Markspot/issues/40))

- Sur une page qui prend la saisie pour elle, comme une conversation ouverte dans T3 Code, le texte d'une note partait dans la page au lieu de la note. Pendant une nouvelle note ou une modification, Markspot dit maintenant à la page qu'une boîte de dialogue est ouverte (`role="dialog"` et `aria-modal="true"`). ([#58](https://github.com/adryserage/Markspot/issues/58))

- Claude Code peut se relancer lui-même juste après son démarrage et perdre l'option qui active le canal de Markspot. La session restait dans « Envoyer à », mais les notes ne lui arrivaient jamais. Markspot voit maintenant que l'option a disparu et ne montre plus cette session comme à l'écoute. Dis-lui « écoute mes annotations » pour recevoir de nouveau les notes. Cette vérification n'existe pas encore sous Windows.

- La surbrillance restait sur le dernier élément, ou couvrait tout un conteneur comme `<main>`, quand le pointeur passait sur un vide de la page. Elle disparaît maintenant à cet endroit, et quand le pointeur sort de la page ou passe sur le menu des notes ou une pastille. Un clic dans un vide n'ouvre plus de note : trace une zone pour en marquer une partie. ([#41](https://github.com/adryserage/Markspot/issues/41))

- `markspot install` suit `CLAUDE_CONFIG_DIR` : le skill va dans le même profil de Claude Code que le serveur MCP, et la page d'installation vérifie ce profil. ([#89](https://github.com/adryserage/Markspot/issues/89))

### Sécurité

- Chaque note est maintenant signée en entier, captures comprises, avec la clé qui reste hors du dossier des notes. Avant, une personne qui pouvait écrire dans un dossier de notes partagé pouvait ajouter une note en ton nom, ou changer l'auteur, l'adresse ou une capture d'une note envoyée. Claude apprend maintenant que l'auteur d'une note non signée est inconnu, et doit te demander avant d'agir. La page affiche « De source inconnue (note non signée) ». C'est aussi le cas des notes écrites avant cette version. Une session qui attend avec `markspot_wait_for_annotations` ne reçoit comme nouvelles notes que celles que tu as écrites. Si tu partages le dossier des notes, mets à jour chaque poste et vérifie qu'ils ont la même clé (`markspot key`). ([#82](https://github.com/adryserage/Markspot/issues/82))
- « Réveil automatique » et « Claude Desktop peut envoyer des notes » sont signés aussi : un fichier changé dans le dossier ne peut plus les activer. Après la mise à jour, les deux reviennent à leur valeur de départ (« Demander à chaque fois » et décoché) : refais ton choix. ([#82](https://github.com/adryserage/Markspot/issues/82))
- Le message qui réveille une session ne contient plus le commentaire d'une note de Claude Desktop, qui peut recopier un texte écrit par un site pour influencer une IA. Claude le lit avec `markspot_get_annotation`, à côté de son avertissement. ([#83](https://github.com/adryserage/Markspot/issues/83))
- Avec `--dangerously-skip-permissions`, `claude` n'écoute plus Markspot sans demander, même quand « Réveil automatique » est sur « Toujours ». « Envoyer à » montre qu'une telle session agit sans demander, et elle ne prend que les notes que tu as écrites. ([#83](https://github.com/adryserage/Markspot/issues/83))
- Les deux captures couvrent maintenant ce qui semble sensible avec des rectangles pleins : les champs remplis de mot de passe, de code à usage unique et de carte bancaire, les champs au nom de secret, les jetons et les clés de forme connue, et les cadres d'un autre site. Claude reçoit la liste des rectangles. ([#22](https://github.com/adryserage/Markspot/issues/22))
- Les secrets de forme connue sont masqués dans l'adresse, le titre, le texte et les attributs d'une note, comme les jetons des liens à usage unique (`/reset/…`). ([#22](https://github.com/adryserage/Markspot/issues/22))
- Deux projets dont les dossiers portent le même nom font maintenant deux choix dans « Envoyer à », distingués par leur dossier parent, et l'envoi ne va qu'à celui choisi. Avant, ils n'en faisaient qu'un et les notes allaient à la session démarrée en premier. ([#84](https://github.com/adryserage/Markspot/issues/84))
- Un filtre d'adresse (`markspot listen --url`, et `url` dans les outils MCP, suppression comprise) s'arrête maintenant à la fin du nom du site ou du dossier : `https://site.test` n'accepte plus `https://site.test.autre.example` ni un autre port, et `/app` n'accepte plus `/application`. ([#84](https://github.com/adryserage/Markspot/issues/84))
- Les deux lanceurs que le navigateur, le shell et les sessions Claude Code exécutent ne sont plus dans le dossier des notes, qui peut être partagé sur le réseau. Une personne qui pouvait écrire dans ce partage pouvait les changer. Lance `markspot install` après la mise à jour pour les déplacer, puis relance tes sessions Claude Code. Si tu partages le dossier des notes, fais-le sur chaque poste. ([#81](https://github.com/adryserage/Markspot/issues/81))
- Un commentaire se tape maintenant dans une iframe de l'extension. La page ne voit aucune touche, aucun collage ni aucun texte, même avec un écouteur en capture sur `window`. Sur une page qui interdit les scripts des iframes (`Content-Security-Policy: sandbox`), Markspot revient à un champ ordinaire et avertit que la page peut voir la saisie. Le champ grandit avec le texte. ([#39](https://github.com/adryserage/Markspot/issues/39))
- « Envoyer à Claude » écrivait l'adresse de la page telle quelle dans le dossier des notes, avec un éventuel jeton. Les paramètres sensibles y sont maintenant masqués, comme ils l'étaient déjà dans la note. Un nom d'utilisateur et un mot de passe dans une adresse sont retirés.
- Les attributs de l'élément marqué dont le nom annonce un secret (`data-csrf-token`, `data-api-key`) sont masqués dans la note.
- L'extension vérifie maintenant qu'une page ne lit et ne change que les notes de son site, et ne capture que si son onglet est visible.
- Sous Windows, `markspot install`, `uninstall` et `doctor` ne cherchent plus les commandes du système dans le dossier courant.

## 0.5.0 (2026-11-18)

### Ajouts

- Claude Desktop peut auditer un site et envoyer ses notes à une de tes sessions Claude Code. Coche « Claude Desktop peut envoyer des notes » dans le menu du clic droit sur l'icône de la barre d'outils (décoché par défaut), puis ajoute le serveur MCP de Markspot à Claude Desktop. Claude Desktop reçoit trois outils : `markspot_list_sessions`, `markspot_create_annotation` et `markspot_send`. Il demande quelle session reçoit les notes, montre les notes préparées en liste numérotée, n'envoie que les numéros que tu confirmes, puis lit les réponses et revérifie la page. L'option est gardée dans le dossier des notes, dans `features.json`.
- Une note de Claude Desktop affiche « De Claude Desktop » dans sa fiche et dans le menu des notes, et Claude Code la lit comme une suggestion de Claude Desktop. Une telle note peut n'avoir aucune capture. Chaque poste qui partage le dossier des notes doit avoir Markspot 0.5.0 ou plus récent pour lire ces notes.

### Corrections

- Juste après un réveil de l'extension par Chrome, « Envoyer à Claude » pouvait répondre « Non envoyé : aucune note ouverte reçue par le programme local », et la page montrer moins de pastilles : l'extension n'avait pas encore rechargé ses notes depuis le programme local. Elle attend maintenant ce rechargement, 3 secondes au plus.
- `markspot install` gardait le serveur MCP enregistré dans Claude Code avec un ancien chemin, par exemple après un passage d'un clone git au paquet npm. Supprimer le clone cassait alors Claude Code (« Couldn't reconnect to markspot »). `install` compare maintenant le Node et le `cli.js` enregistrés avec ceux de l'installation et réenregistre le serveur s'ils diffèrent, et `markspot doctor` montre l'étape comme manquante.

## 0.4.0 (2026-11-17)

### Ajouts

- Un sous-menu « Réveil automatique » dans le menu du clic droit sur l'icône de la barre d'outils, avec « Demander à chaque fois », « Toujours » et « Jamais ». Il choisit si `claude` demande « Markspot écoute cette session ? », démarre avec Markspot ou démarre sans. Le choix est gardé dans le dossier des notes : deux postes qui partagent ce dossier suivent le même choix. Le sous-menu n'apparaît que lorsque l'extension est reliée au programme local. ([#29](https://github.com/adryserage/Markspot/pull/29))
- L'extension est sur le [Chrome Web Store](https://chromewebstore.google.com/detail/okaabbekcogbhighojhlcbmdohahonie). La ligne « to do » de `markspot install` y renvoie, et donne toujours le dossier de l'extension du paquet pour les betas. ([#31](https://github.com/adryserage/Markspot/pull/31))
- Un aperçu animé en haut des deux README. ([#31](https://github.com/adryserage/Markspot/pull/31))
- Pour les mainteneurs, des scripts qui font les captures du Chrome Web Store et la vidéo de démo, en anglais et en français. ([#30](https://github.com/adryserage/Markspot/pull/30))

### Changements

- Les README installent l'extension depuis le Chrome Web Store, qui la tient à jour, et expliquent comment remplacer une copie chargée avec « Charger l'extension non empaquetée ». ([#31](https://github.com/adryserage/Markspot/pull/31))

### Corrections

- Quand Node vient de mise, les lanceurs gardaient la version exacte de Node et y restaient après une mise à jour de Node par mise. Ils prennent maintenant le dossier de la version majeure de Node, que mise tient à jour. Après une nouvelle version majeure de Node, relance `markspot install`. ([#32](https://github.com/adryserage/Markspot/pull/32))

## 0.3.0 (2026-11-16)

### Changements

- L'extension prend l'identifiant qu'elle a sur le Chrome Web Store. L'ancienne extension ne parle plus au programme local, il faut donc la recharger une fois : lance `markspot install`, retire l'ancienne extension dans `chrome://extensions`, puis charge `$(npm root -g)/markspot/extension` avec « Charger l'extension non empaquetée ». Tes notes restent en place. ([#27](https://github.com/adryserage/Markspot/pull/27))
- `markspot uninstall` supprime aussi les notes, les envois consommés et les dossiers de Markspot. Un dossier de notes choisi avec `--data-dir` reste, car un autre poste peut s'en servir. N'utilise pas `uninstall` pour mettre à jour. ([#26](https://github.com/adryserage/Markspot/pull/26))

### Ajouts

- Des icônes dans la barre d'outils et dans `chrome://extensions`. ([#26](https://github.com/adryserage/Markspot/pull/26))
- Une politique de confidentialité, [PRIVACY.fr.md](PRIVACY.fr.md). ([#26](https://github.com/adryserage/Markspot/pull/26))
- Une section du README sur la mise à jour d'un poste. ([#28](https://github.com/adryserage/Markspot/pull/28))

## 0.2.0 (2026-11-14)

### Changements

- La question que pose `claude` au lancement répond maintenant non par défaut : « Markspot écoute cette session ? [o/N] (non dans 5 s) ». Tape `o` (ou `y`) pour que Markspot écoute la session. Entrée, une autre touche ou 5 secondes sans réponse lance Claude sans Markspot. ([#25](https://github.com/adryserage/Markspot/pull/25))

## 0.1.0 (2026-11-13)

Première version publique.

### Ajouts

- Le mode annotation dans Chrome et Brave. Appuie sur Alt+C, clique sur un élément ou trace une zone, écris un commentaire et dessine sur la capture (flèche, rectangle, stylo).
- Chaque note garde l'adresse de la page, l'élément (sélecteur, texte visible, attributs, styles calculés) et deux images. Sur un site en développement avec Vue, Svelte ou React, elle garde aussi le composant et son fichier source. ([#15](https://github.com/adryserage/Markspot/pull/15))
- Un menu des notes dans la page pour aller à une note, la modifier ou la supprimer, la marquer réglée ou la rouvrir, exporter les notes en JSON et les effacer. Des boutons express à côté font la même chose en un clic. ([#6](https://github.com/adryserage/Markspot/pull/6), [#20](https://github.com/adryserage/Markspot/pull/20))
- La boîte de commentaire et la fiche d'une note se déplacent par leur barre du haut. ([#5](https://github.com/adryserage/Markspot/pull/5))
- Un serveur MCP local et un skill. Dis « règle mes annotations » et Claude lit, corrige et règle les notes, et sa réponse s'affiche sur la page.
- « Envoyer à Claude » envoie les notes ouvertes à la session choisie dans « Envoyer à ». Quand un projet écoute sur deux postes, la liste montre le nom du poste. ([#8](https://github.com/adryserage/Markspot/pull/8), [#9](https://github.com/adryserage/Markspot/pull/9), [#13](https://github.com/adryserage/Markspot/pull/13))
- Le mode écoute. « écoute mes annotations » fait attendre la session avec `markspot listen`, qui ne consomme aucun jeton pendant l'attente. ([#7](https://github.com/adryserage/Markspot/pull/7), [#18](https://github.com/adryserage/Markspot/pull/18))
- Le réveil automatique. Une session lancée avec `claude` après `markspot install`, ou avec `markspot claude`, se réveille à « Envoyer à Claude » par les canaux de Claude Code, en aperçu de recherche. ([#10](https://github.com/adryserage/Markspot/pull/10), [#17](https://github.com/adryserage/Markspot/pull/17))
- Deux postes peuvent partager un seul dossier de notes (`--data-dir`). Les envois sont signés avec une clé gardée hors de ce dossier (`markspot key`, `--key-file`). ([#7](https://github.com/adryserage/Markspot/pull/7), [#16](https://github.com/adryserage/Markspot/pull/16))
- L'anglais et le français, au choix dans le menu du clic droit sur l'icône de la barre d'outils. ([#21](https://github.com/adryserage/Markspot/pull/21))
- `markspot install`, `doctor` et `uninstall` pour Chrome et Brave. Essayés sous Linux et Windows, pas encore sous macOS. ([#12](https://github.com/adryserage/Markspot/pull/12), [#17](https://github.com/adryserage/Markspot/pull/17))
- Un guide des fonctions en anglais et en français. ([#11](https://github.com/adryserage/Markspot/pull/11), [#24](https://github.com/adryserage/Markspot/pull/24))
