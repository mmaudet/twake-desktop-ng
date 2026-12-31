# Twake Desktop NG

L'application qui montre tout le Twake Drive dans l'explorateur de fichiers de l'ordinateur, en ligne et hors ligne.

## Programmes

**Application** :
Ce que l'utilisateur ouvre et voit : panneau, préférences, éditeur, fenêtres Twake.
_À éviter_ : client, interface, UI

**Service** :
Le programme d'arrière-plan qui synchronise un compte, même quand l'application est fermée.
_À éviter_ : démon, agent, moteur

**Superviseur** :
Sur Mac seulement, le programme que macOS démarre avec la session et qui tient en marche le service de chaque compte.
_À éviter_ : lanceur (c'est la fenêtre de recherche rapide de l'application), agent

**Extension** :
Sur Mac seulement, l'intermédiaire entre le Finder et le service. macOS la lance et l'arrête à sa guise.
_À éviter_ : service, VFS

## Comptes et fichiers

**Compte** :
Un espace Twake branché sur cet ordinateur, reconnu à l'adresse de l'espace.
_À éviter_ : domaine, instance, profil

**Libellé** :
Le nom court qui distingue un compte des autres sur cet ordinateur, par exemple « Linagora ».
_À éviter_ : nom du compte, alias

**Dossier Twake Drive** :
Le dossier de l'explorateur qui contient tout le Drive d'un compte.
_À éviter_ : montage, racine, volume

**Drive partagé** :
Un dossier ou un fichier ouvert à plusieurs espaces Twake, qui reste chez son propriétaire.
_À éviter_ : partage, dossier partagé

**File d'envoi** :
Les modifications faites sur cet ordinateur que le serveur n'a pas encore reçues. Le service la garde.
_À éviter_ : queue, cache

## Corbeilles

**Corbeille Twake** :
Là où va tout fichier supprimé du Drive, commune à tous les appareils du compte. Un fichier de drive partagé va dans celle du propriétaire.
_À éviter_ : corbeille, sans préciser laquelle

**Corbeille du Mac** :
La corbeille du système. Elle montre la corbeille Twake de chaque compte et les fichiers de drives partagés supprimés depuis ce Mac.
_À éviter_ : corbeille locale

## Réunions

**Visio** :
L'application de réunion d'un espace Twake. Elle montre le site Meet de l'organisation dans une fenêtre.
_À éviter_ : visioconférence, Meet (c'est le site)

**Site Meet** :
Le site de réunions d'une organisation. Il connaît l'utilisateur par la page de connexion de l'organisation, pas par l'espace.
_À éviter_ : serveur Visio, instance

**Réunion** :
Ce à quoi on entre par un lien : une salle du site Meet, ou celle d'un autre service quand elle vient de l'agenda.
_À éviter_ : visio, appel, événement

**Connexion à Visio** :
Ce qui fait entrer l'utilisateur à son nom sur le site Meet et permet de lire son agenda. Le compte, lui, n'ouvre que l'espace.
_À éviter_ : compte Visio, session

**Rappel** :
La notification qui annonce une réunion de l'agenda, quelques minutes avant.
_À éviter_ : alerte, alarme
