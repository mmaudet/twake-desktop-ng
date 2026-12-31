# Spécification — Visio dans Twake Desktop NG

_Version 0.1 — 2026-12-31 — Statut : **à valider par Ben** (questions : `docs/points/visio.md`). Décision structurante : ADR 039 (proposé). Demandée par Michel-Marie Maudet : le Mac d'abord, Windows et Linux ensuite._

## 1. But

- Aujourd'hui, une réunion Visio s'ouvre dans une fenêtre comme n'importe quelle page. On n'y montre pas son écran, on y entre en invité tant qu'on ne se connecte pas une seconde fois, un lien de réunion part dans le navigateur, et rien n'annonce une réunion.
- Demain, l'utilisateur d'un espace Twake n'a plus besoin du navigateur pour ses réunions : il est averti, il entre d'un clic à son nom, il montre son écran avec le son, et il coupe son micro sans quitter le document qu'il présente.
- Visio reste une application de l'espace parmi d'autres. Les invités, et les organisations qui n'ont que Visio, restent dans le navigateur.

## 2. Ce que l'utilisateur obtient

1. Je suis connecté à Visio dès que je suis connecté à mon espace, sans page ni mot de passe de plus, quand la page de connexion de mon organisation me connaît déjà.
2. Sinon, la fenêtre principale me propose « Se connecter », et la fenêtre qui s'ouvre dit à qui appartient la page.
3. J'entre dans les réunions à mon nom, et je peux en créer.
4. Un lien de réunion cliqué dans Drive, Mail, Chat ou Agenda ouvre la réunion dans la fenêtre Visio.
5. Si je suis déjà dans une réunion, l'application me demande avant de m'en faire sortir.
6. Je montre un écran ou une fenêtre. Sous Windows, je peux y ajouter le son de l'ordinateur ; sur Mac, il part avec l'image (à partir d'Electron 46).
7. Je coupe et je rends mon micro au clavier depuis n'importe quelle application. Un signe discret me dit ce qu'il est devenu.
8. Je choisis ce raccourci, ou aucun. En dehors des réunions, il reste aux autres applications.
9. Je vois mes trois prochaines réunions, y compris celles en cours, dans le panneau et la fenêtre principale, avec « Rejoindre », et dans le menu de l'icône, où je clique sur la réunion. La prochaine est aussi dans l'info-bulle de l'icône.
10. Une notification m'avertit cinq minutes avant une réunion, toutes fenêtres fermées, sauf si j'y suis déjà. Je choisis ce délai, ou aucun rappel. Un clic me fait entrer.
11. Une réunion annulée, ou que j'ai refusée, n'est ni montrée ni annoncée. Une réunion déplacée est annoncée à sa nouvelle heure.
12. Une réunion d'un autre service (Zoom, Teams…) est annoncée aussi, avec le nom du serveur où elle mène, et s'ouvre dans le navigateur.
13. Avec plusieurs comptes, les réunions de tous se suivent, avec le libellé de chacun.
14. Si je retire le compte de cet ordinateur, plus rien n'y permet d'entrer dans mes réunions.

## 3. Conception

### 3.1 Site Meet

- L'espace a Visio quand l'application `visio` y est installée et que le drapeau `visio.embedded-app-url` donne une adresse https. Les deux sont lus avec la liste des applications, déjà demandée pour le lanceur, puis relus toutes les heures.
- Un espace sans Visio ne voit rien changer. La liste des applications est relue une fois par heure pour savoir s'il l'a reçue depuis.

### 3.2 Connexion

- Voir l'ADR 039. États : *connectée*, *hors connexion*, *gérée par le site* (il ne dit pas comment on s'y connecte), *inconnue* (il ne répond pas).
- Le jeton est renouvelé cinq minutes avant sa fin : une réunion rejointe avec un jeton périmé l'est en invité. Refusé avant sa fin, il est remplacé une fois ; refusé encore, l'utilisateur est hors connexion.
- Une page de connexion qui ne répond pas en quinze secondes n'est plus attendue : la fenêtre Visio s'ouvre, l'utilisateur y est en invité.
- Une session que le site aurait ouverte lui-même l'emporterait sur le jeton : ses cookies sont retirés de la partition à la connexion. Ceux de la page de connexion restent, ils appartiennent à l'organisation.
- Une fois le compte retiré, personne n'est reconnecté : la fenêtre Visio, encore ouverte un instant, le demande en vain.

### 3.3 Fenêtre et liens

- Une adresse du site qui mène à une réunion (`abc-defg-hij`) s'ouvre dans la fenêtre Visio, par la route `#/bridge/<code>` de l'application. Toute autre adresse du site va au navigateur.
- L'application Visio ne donne son adresse au cadre qu'au chargement : pour changer de réunion, la fenêtre est rechargée.
- Avant de changer de réunion, l'application regarde si la page est en réunion. Une page qui ne répond pas en deux secondes est tenue pour l'être : elle peut être occupée longtemps quand elle démarre le son.

### 3.4 Caméra, micro, écran

- Seul le site Meet obtient l'écran. Une autre application de l'espace qui le demande est refusée sans que l'utilisateur soit dérangé.
- Mac : macOS demande la caméra et le micro une fois pour toutes. S'ils ont été refusés, l'application dit où changer d'avis.

| | Mac (15 et suivants) | Windows | Linux |
|---|---|---|---|
| Choix de l'écran | fenêtre de macOS | fenêtre de l'application | fenêtre de l'application ; sous Wayland, celle du bureau |
| Son de l'ordinateur | toujours, à partir d'Electron 46 | case à cocher, décochée : il contient aussi la voix des participants | non |
| Raccourci du micro | ⌃ ⌥ M, sinon ⇧ ⌘ D | Ctrl Maj M, sinon Ctrl Maj D | Super Maj M, sinon Ctrl Alt M (GNOME : Ctrl Alt M, sinon Ctrl Maj M) ; aucun sous Wayland |
| Bouton « Rejoindre » du rappel (un clic sur la notification suffit partout) | non, question Q7 | oui | selon le bureau |

- Le raccourci du micro est le même pour tous les comptes. Dans deux réunions à la fois, il agit dans la dernière où l'utilisateur est entré.
- **Mac : Electron 46** (question Q9). Avec la 45, une annulation dans la fenêtre de macOS n'est jamais signalée au site, et plus aucun partage ne part ensuite ; le son ne part pas non plus. Avec la 46, le son part avec l'image, même pour une seule fenêtre : c'est celui de tout l'ordinateur, donc aussi la voix des participants tant que le site ne demande pas `restrictOwnAudio`. À obtenir du site avant de publier sur Mac.
- **Mac : accord pour le son.** macOS demande une fois si l'application peut enregistrer le son de l'ordinateur. Tant que l'utilisateur n'a pas répondu, le partage est muet.

### 3.5 Prochaines réunions et rappels

- L'agenda est celui de l'organisation du site (Twake Calendar), lu en CalDAV, sur les vingt-quatre heures qui viennent, toutes les cinq minutes. Une série arrive dépliée par le serveur.
- Son adresse se déduit de celle du site, comme sur le téléphone : `meet.example.org` → `tcalendar-side-service.example.org` (ADR 039, « Sécurité »). Un site à la racine de son domaine n'en a pas.
- Une réunion finie n'est plus montrée : elle prendrait l'une des trois lignes à une réunion à venir. (Twake Visio sur téléphone la garde une heure.)
- Est une réunion : un rendez-vous qui a un lien, d'abord celui que l'agenda y a mis pour elle, puis celui du lieu ou de la description. D'une journée entière, il est montré, sans rappel.
- Les rappels se décident sur l'heure et non sur des minuteries : un ordinateur qui a dormi dit au réveil ce qu'il a manqué, jusqu'à dix minutes après le début.
- **Mac : mode de concentration.** macOS range alors le rappel dans le centre de notifications sans l'afficher, sauf si l'utilisateur autorise l'application dans ce mode. Electron ne propose pas les notifications « urgentes » de macOS, qui passeraient outre.
- Un agenda illisible garde ce qu'on en savait, même quand les autres agendas de l'utilisateur se lisent. Rien n'en est écrit sur le disque ni dans les journaux.

### 3.6 Réglages

- Préférences › Visio : connexion du compte montré ; délai du rappel (jamais, à l'heure, 5, 10, 15 minutes) et raccourci du micro, communs à tous les comptes.

## 4. Essais

- **Unitaires** (Vitest) : la connexion contre un serveur simulé, l'agenda sur une réponse réelle rendue anonyme, les rappels avec une horloge, l'ensemble avec une fenêtre simulée.
- **De bout en bout** (`ONLY=visio bin/e2e app`) : la vraie application contre une organisation simulée (espace, application Visio, site Meet, page de connexion, agenda), en https, sans rien d'extérieur. Tourne dans la CI.
- **À la main, sur le vrai site** : ce qu'une organisation simulée ne prouve pas (réponses du vrai agenda, image et son reçus par un autre participant).

## 5. Hors périmètre

- Une application Visio à part, les invités sans espace Twake, les réunions hors ligne.
- Les liens cliqués hors de Twake Desktop NG (un e-mail lu dans le navigateur) : question Q8.
- Un raccourci du micro sous Wayland (portail `GlobalShortcuts`) : question Q6.
- Créer un rendez-vous, répondre à une invitation, choisir les co-organisateurs : dans Agenda.
