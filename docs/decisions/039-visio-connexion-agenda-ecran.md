# 039 — Visio : l'application connecte l'utilisateur au site Meet, lit son agenda et partage son écran

_Date : 2026-12-31 — Statut : **proposé** (Michel-Marie Maudet). Questions à Ben : `docs/points/visio.md`. Spécification :
`docs/specs/visio.md`._

## Contexte
L'application Visio d'un espace (`cozy-lasuite-visio`) affiche dans un cadre le **site Meet** de l'organisation, dont
l'adresse est un drapeau de l'espace (`visio.embedded-app-url`). Elle s'ouvre déjà dans une de nos fenêtres (ADR 018),
comme une page quelconque. Il y manque :
- **le partage d'écran** : Electron le refuse tant que l'application n'y répond pas elle-même ;
- **la connexion** : le jeton de l'appareil (ADR 015, 025) ouvre l'espace, pas le site Meet, qui a sa propre session ;
- **ce qu'on attend d'une application de bureau** : les liens de réunion qui s'ouvrent chez elle, le micro qu'on coupe
  depuis une autre application, les réunions de l'agenda annoncées même fenêtre fermée.

Le site Meet et Twake Calendar acceptent le même jeton, celui de la page de connexion de l'organisation (OpenID
Connect). Les applications Twake Visio pour téléphone s'en servent déjà, avec le client public `twake-visio`. Vérifié
le 2026-12-31 sur meet.linagora.com et son agenda, avec un compte d'essai.

## Décision
- **Un second jeton, celui de l'organisation**, demandé par l'application (code d'autorisation et PKCE, client
  `twake-visio`, retour `twakevisio://callback` que l'application intercepte). D'abord sans rien montrer
  (`prompt=none`) : l'utilisateur vient d'ouvrir son espace, la page de connexion le connaît en général. Sinon, au
  premier « Se connecter », la page de l'organisation s'affiche dans une fenêtre dont le titre dit à qui elle est.
- **Les requêtes du site portent ce jeton**, ajouté par l'interception qui existe déjà (`protocol.handle`, ADR 018). La
  page ne le voit pas. Quand le site envoie l'utilisateur à sa page de connexion, l'application répond à sa place.
- **Le même jeton lit l'agenda** (CalDAV), toutes les cinq minutes. Rien de l'agenda n'est écrit sur le disque.
- **Un site qui ne dit pas comment on s'y connecte, ou qui refuse le jeton, reste comme aujourd'hui** : il connecte
  lui-même, dans sa fenêtre. Seul l'agenda manque.
- **Écran** : macOS 15 et suivants montrent leur propre choix. Sous Linux et Windows, une fenêtre de l'application
  propose les écrans et les fenêtres. Sous Wayland, c'est le bureau qui demande : l'application ne s'en remet à lui que
  là où Chromium le fait aussi, sinon elle partagerait un écran que personne n'a choisi. Seul le site Meet peut demander
  l'écran. Le son de l'ordinateur l'accompagne sous Windows, et sur Mac à partir d'Electron 46.
- **Micro** : un raccourci global, pris seulement pendant une réunion, appuie sur le raccourci du site (Ctrl D) dans sa
  page. Le site reste seul à décider : un organisateur peut avoir fermé les micros.

## Options écartées
- **Laisser le site connecter l'utilisateur** : rien à écrire, mais l'agenda reste illisible, donc ni prochaines
  réunions ni rappels, et l'utilisateur se connecte une seconde fois.
- **Le code de transit de Meet** (code à usage unique dans l'adresse du cadre, échangé contre un jeton de deux heures) :
  c'est le mécanisme prévu pour un site affiché dans un cadre, mais seule une application enregistrée sur le site avec un
  secret peut en demander un. Un programme installé chez l'utilisateur ne peut pas garder ce secret. Si l'espace Twake
  demandait ce code lui-même, l'interception des requêtes du site deviendrait inutile. L'agenda demanderait toujours un
  jeton.
- **Une application Visio à part** : connexion, icône, mises à jour et signature à refaire, une application de plus à
  installer. La partie propre à Visio tient dans un dossier (`app/src/visio/`), sans dépendance nouvelle.
- **Contourner Electron 45 sur Mac** : il répond à notre place au choix d'écran de macOS, avec l'image seule, et ne dit
  rien d'une annulation. On pourrait l'imiter avec son numéro interne (`window:-4:…`) et deviner l'annulation, mais la
  version 46 refuse ce numéro et règle les deux d'elle-même (electron/electron#51243).

## Sécurité
- Le jeton n'est ajouté qu'aux requêtes que **le site lui-même** envoie à ses propres adresses (`initiatorOrigin`, donné
  par Electron, pas par la page) : un message affiché dans Mail ou un cadre étranger ne peut pas agir au nom de
  l'utilisateur.
- Il n'est jamais donné à une page ni journalisé. Le jeton d'accès reste en mémoire. Celui qui le renouvelle est dans un
  fichier du compte, chiffré par le coffre du système (`safeStorage`). Sous Linux sans trousseau, rien n'est écrit :
  l'utilisateur reste connecté jusqu'à ce que l'application s'arrête.
- **Il va aussi au serveur d'agenda, dont l'adresse est déduite de celle du site** (`meet.example.org` →
  `tcalendar-side-service.example.org`, comme sur le téléphone). Si d'autres que l'organisation peuvent créer des noms
  sous le même domaine, l'un d'eux pourrait prendre celui-là et recevoir le jeton. Le site devrait publier cette adresse,
  comme il publie la connexion (question Q2). Un site à la racine de son domaine (`https://example.org`) n'a pas
  d'agenda : l'adresse déduite serait à n'importe qui (`tcalendar-side-service.org`).
- **Une invitation peut venir de n'importe qui.** Une réunion qui n'est pas sur le site de l'organisation dit où elle
  mène (`zoom.us`) avant qu'on y entre, dans le rappel, le menu de l'icône et les fenêtres. Elle s'ouvre dans le
  navigateur.
- **Retirer le compte** efface ce fichier et révoque le jeton sur le serveur, y compris celui qu'un renouvellement en
  cours allait rapporter. Personne n'est reconnecté ensuite, même si la fenêtre Visio le demande avant de se fermer.
  Vérifié le 2026-12-31 : le jeton de renouvellement est refusé aussitôt, et Meet refuse le dernier jeton d'accès.
  L'agenda l'accepte encore quelques minutes, le temps qu'il garde la réponse de la page de connexion (cinq par défaut).
- **Contrepartie** : un second secret sur le poste, qui ouvre le site Meet et l'agenda de l'utilisateur. Il est protégé
  comme celui de l'espace, qui donne déjà plus (ADR 025). Il ne dépend pas de la session de la page de connexion
  (`offline_access`) : la fermer ne déconnecte pas l'application. Vérifié le même jour.

## Conséquences
- `app/src/visio/` (connexion, agenda, micro, écran) et `app/src/main/visio.ts` (ce qui l'attache à l'application). Les
  fenêtres (`app/src/apps/windows.ts`) y font appel en quatre points, par une dépendance facultative, et rechargent la
  page de Visio pour changer de réunion.
- Le client `twake-visio` doit être connu de la page de connexion de chaque organisation. Le site devrait dire lui-même
  comment on s'y connecte (`oidc` dans `/api/v1.0/config/`, déjà lu) ; en attendant, l'application connaît
  meet.linagora.com et visio.twake.app.
- Un second jeton écrit par l'application, hors du compte partagé avec le service : écart avec l'ADR 015 (question Q3).
- Mac : le paquet demande les droits « caméra » et « micro », et dit à quoi ils servent.
- **Mac : il faut Electron 46** (question Q9). Avec la 45, annuler le choix d'écran bloque les partages suivants. Essayé
  avec la bêta 8, sans rien changer à notre code : l'annulation est comprise, et le son part avec l'image.
