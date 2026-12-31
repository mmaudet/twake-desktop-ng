# Point d'étape — chantier « visio »

_Fichier de décisions entre Ben et la session du chantier « visio » (créé le 2026-12-31). Ben répond directement dans ce fichier, sur les lignes « Réponse » (« ok » valide la recommandation). Format : skill `points` de Ben (questions rangées par thème et tenues à jour, identifiants jamais renumérotés, statuts, listes à puces, pas de tableaux, aucun retour à la ligne dans une puce). Session Paseo : aucune, le chantier est mené par Michel-Marie Maudet._

## Objet du chantier

- Faire de Visio une application de bureau complète dans Twake Desktop NG : entrer en réunion à son nom, montrer son écran avec le son, ouvrir les liens de réunion, couper son micro au clavier, être averti de ses prochaines réunions. Le Mac d'abord, Windows et Linux ensuite.
- Spécification : `specs/visio.md`. Conception : `decisions/039-visio-connexion-agenda-ecran.md` (proposée).

## État

- **Où en est le chantier** (2026-12-31) : tout ce que décrit la spécification est écrit, dans `app/src/visio/`, et se branche en quatre points sur les fenêtres des applications (`architecture/applications-pwa.md`, § 9 septies). Une branche existe sur `main`, une autre sur le portage macOS, pas encore fusionné. Rien n'est proposé avant tes réponses à Q1, Q2 et Q3.
- **Vérifié contre une organisation simulée** (espace, application Visio, site Meet, page de connexion, agenda) : 30 vérifications sous Linux, 26 sur un Mac, dans la vraie application. La suite tourne dans la CI (`ONLY=visio bin/e2e app`).
- **Vérifié sur meet.linagora.com, avec un compte d'essai** : connexion sans rien montrer (1,4 s), réunion créée et rejointe à son nom, jeton renouvelé, agenda lu, rappel, « Rejoindre » ; une fenêtre d'essai partagée, sans le choix de macOS, reçue par un second participant (1800 × 1080), qui a vu aussi la fin du partage. Sous Linux, en invité : micro coupé et rendu par le raccourci, écran choisi dans la fenêtre de l'application et montré par le site (1920 × 1080), raccourci rendu à la sortie de la réunion.
- **Essayé par Michel-Marie sur son Mac, avec son propre compte** (2026-12-31) : connexion, ses vraies réunions, réunion à son nom avec caméra et micro, fenêtre choisie dans celle de macOS et reçue en mouvement par un second participant (1840 × 1078), micro coupé et rendu au clavier depuis une autre application, question posée avant de passer d'une réunion à l'autre. Le rappel est parti à l'heure ; un mode de concentration du Mac l'a rangé sans l'afficher (`specs/visio.md`, § 3.5), et un clic dessus, dans le centre de notifications, a mené à la réunion.
- **Le partage sur Mac demande Electron 46** (Q9). Avec la 45, annuler le choix d'écran de macOS bloque les partages suivants, et le son ne part pas. Le même essai refait avec la 46 (bêta 8) : après une annulation, deux partages reçus de suite, puis une fenêtre reçue avec le son du Mac.
- **Pas vérifié** : Windows : la CI en construit l'installeur, personne n'y a encore lancé Visio ; Linux sous Wayland ; le paquet Mac du projet, avec la caméra et le micro ; un autre site que meet.linagora.com.

## Place dans l'application

- **Q1** `🟠 à répondre` — **Visio dans Twake Desktop NG.** Jusqu'ici, Visio est une « coquille » comme Mail ou Chat, dans une fenêtre ordinaire (`points/apps-hors-ligne.md`, Q8). Elle a besoin de plus : l'écran, le micro, les rappels. D'accord pour que Twake Desktop NG le fasse, dans un module à part, plutôt que dans une application Visio séparée ?
  - *Recommandation* : oui (choix de Michel-Marie, le 2026-12-30). La connexion, l'icône, les mises à jour et les paquets existent déjà ici, et l'utilisateur n'installe qu'une application. Un espace sans Visio ne voit aucun changement.
  - <u>**Réponse**</u> :

## Connexion et sécurité

- **Q2** `🟠 à répondre` — **Le client de connexion.** Le site Meet et l'agenda ne connaissent pas le jeton de l'appareil : il faut celui de la page de connexion de l'organisation. Je reprends le client public des applications Twake Visio pour téléphone (`twake-visio`, retour `twakevisio://callback`), déjà enregistré chez LINAGORA. On garde ce client, ou on en demande un propre à Twake Desktop NG ? Et l'adresse du serveur d'agenda, qui reçoit ce jeton, est déduite de celle du site, comme sur le téléphone (ADR 039, « Sécurité ») : on s'en contente ?
  - *Recommandation* : garder `twake-visio`. Rien à demander aux organisations qui ont déjà l'application de téléphone, et l'adresse de retour ne sort jamais de l'application. Un client à part permettrait de couper l'un sans l'autre ; il se changerait plus tard à un seul endroit. Pour l'agenda, s'en contenter tant que le domaine n'appartient qu'à l'organisation, et demander que le site Meet publie son adresse.
  - <u>**Réponse**</u> :
- **Q3** `🟠 à répondre` — **Où ranger ce second jeton.** L'ADR 015 veut un seul compte dans le coffre du système, écrit par `twake-sync`, et écarte `safeStorage`. Ce jeton ne sert qu'à l'application : je l'ai mis dans un fichier du compte, chiffré par `safeStorage`, sans toucher au Rust ni au schéma commun. D'accord pour cet écart ?
  - *Recommandation* : oui. La raison d'écarter `safeStorage` était que le service devait lire le jeton ; il n'a pas besoin de celui-ci. Sous Linux sans trousseau, rien n'est écrit : la connexion est refaite au démarrage suivant.
  - <u>**Réponse**</u> :
- **Q4** `🟠 à répondre` — **Caméra et micro des autres applications.** Aujourd'hui, n'importe quelle page de nos fenêtres peut les ouvrir sans question : c'est le comportement d'Electron. L'écran, lui, est réservé au site Meet. Sur Mac, une fois l'accord donné à Twake Desktop NG pour Visio, il vaut pour toutes les pages. On les réserve aussi au site Meet ?
  - *Recommandation* : pas dans ce chantier. Chat peut en avoir besoin, je ne l'ai pas vérifié. À faire dans une PR à part, avec la liste des applications qui s'en servent.
  - <u>**Réponse**</u> :

## Partage d'écran sur Mac

- **Q9** `🟠 à répondre` — **Electron 46.** Le projet est en 45. Sur Mac, le partage d'écran a besoin de la 46, dont la version finale est attendue vers le 5 janvier 2027 (calendrier de Chromium 160). On y passe pour les trois systèmes ?
  - *Recommandation* : oui, dans une PR à part, dès la version finale et avant de publier la version Mac. Rien à changer dans notre code : la suite « visio » passe sur un Mac avec la bêta 8 (26 vérifications). Linux et Windows restent à essayer avec la 46.
  - <u>**Réponse**</u> :

## Réunions

- **Q5** `🟠 à répondre` — **Rappel par défaut.** Une notification cinq minutes avant chaque réunion de l'agenda qui a un lien, même toutes fenêtres fermées. Activé d'office, ou à activer dans les Préférences ?
  - *Recommandation* : activé, avec « Jamais » dans Préférences › Visio.
  - <u>**Réponse**</u> :
- **Q6** `🟠 à répondre` — **Raccourci du micro.** Il n'est pris que pendant une réunion : Ctrl Alt M sur Mac, Ctrl Maj M sous Windows, Super Maj M sous Linux (Ctrl Alt M sous GNOME). Sous Wayland, une application ne peut pas le prendre : les Préférences le disent. Ces touches te conviennent ? On ajoute le portail de Wayland (`GlobalShortcuts`) maintenant ?
  - *Recommandation* : garder ces touches, et le portail plus tard, avec celui du lanceur.
  - <u>**Réponse**</u> :
- **Q7** `🟠 à répondre` — **Bouton « Rejoindre » sur Mac.** macOS ne montre un bouton dans une notification que si l'application demande des alertes qui restent à l'écran (`NSUserNotificationAlertStyle`), pour toutes ses notifications.
  - *Recommandation* : non. Un clic sur la notification fait déjà entrer dans la réunion.
  - <u>**Réponse**</u> :
- **Q8** `🟠 à répondre` — **Liens cliqués ailleurs.** Un lien de réunion ouvert depuis une fenêtre de Twake Desktop NG s'ouvre dans Visio. Depuis un e-mail lu dans le navigateur, il s'ouvre dans le navigateur. Pour l'attraper, le site Meet devrait proposer « Ouvrir dans Twake Desktop NG », avec une adresse à nous.
  - *Recommandation* : après la première version. Cela demande un changement du site Meet.
  - <u>**Réponse**</u> :
