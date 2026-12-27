# Quizroom

Des quiz en direct : l'animateur ouvre une salle, chacun répond depuis son téléphone, le classement tombe après chaque question.

- **Animer** : ouvrir le site, « Créer une salle », donner le mot de passe, préparer ou importer un quiz, ouvrir la salle.
- **Jouer** : entrer le code à 6 chiffres, ou scanner le QR code. Aucun compte, aucun mot de passe.

## Format d'un quiz

Importe le JSON et ses images ensemble, par sélection multiple ou glisser-déposer. L'export produit un seul fichier, images comprises.

```json
{
	"title": "Petit tour du monde",
	"duration": 20,
	"points": 1000,
	"questions": [
		{
			"question": "Quel pays a ce drapeau ?",
			"image": "drapeau.svg",
			"answers": ["Le Japon", "Le Bangladesh", "Les Palaos"],
			"correct": 0,
			"explanation": "Le disque rouge représente le soleil.",
			"revealImage": "soleil-levant.svg"
		},
		{
			"question": "Lesquels touchent la France ?",
			"duration": 30,
			"answers": [
				{ "text": "L'Espagne", "correct": true },
				{ "text": "Le Portugal" },
				{ "text": "La Suisse", "correct": true }
			]
		}
	]
}
```

- `duration` (5 à 300 secondes) et `points` se règlent pour tout le quiz ou par question.
- `correct` : numéro de la bonne réponse **à partir de 0**, ou liste de numéros. Avec plusieurs bonnes réponses, il faut toutes les cocher.
- `image` : nom d'un fichier importé en même temps, adresse `https://` ou image intégrée en `data:`.
- `revealImage` : photo facultative montrée **après** la question, avec la bonne réponse et l'explication (« Qui est ce bébé ? », puis la personne aujourd'hui). Mêmes formes que `image`, et un même fichier peut servir aux deux.
- `offerNone` : à `true`, le choix « Aucune bonne réponse » s'ajoute en dernier à **toutes** les questions du quiz. Une question peut alors n'avoir aucune bonne réponse : il suffit de ne rien mettre dans `correct`. Sans cette ligne, chaque question doit en avoir une.
- De 2 à 6 réponses par question, sans compter « Aucune bonne réponse », 50 questions au maximum.

Un exemple complet se trouve dans [`public/examples`](public/examples).

## Avec ou sans grand écran

Le réglage « Où suit-on la partie ? » se choisit avant d'ouvrir la salle :

- **Sur un grand écran** : la télé ou le projecteur affiche l'écran de l'animateur, les téléphones servent surtout à répondre.
- **Chacun son téléphone** : sans télé, chaque téléphone affiche les joueurs présents, la question et son image, le nombre de réponses reçues, la correction, le classement autour du joueur, puis le podium.

## Photo après la réponse

Quand une question a une `revealImage`, elle remplace l'image de l'énoncé sur l'écran de l'animateur pendant la correction. Les téléphones la montrent aussi en mode « Chacun son téléphone », ou sur grand écran si « Questions sur les téléphones » est coché. Avant la correction, aucun joueur ne la reçoit ni ne sait qu'elle existe. Si elle manque, la partie se joue sans elle.

## Corriger ou annuler une question

L'animateur s'est trompé en écrivant le quiz ? « Corriger ou annuler » est proposé pendant la correction, au classement et sur chaque question du bilan. La fenêtre annonce combien de joueurs gagnent ou perdent des points avant de valider.

Toute la partie est alors recomptée depuis les réponses enregistrées : points, séries, rangs, bilan et CSV. Les joueurs dont le score change le lisent aussitôt, ou à leur retour s'ils étaient déconnectés. Si une question à réponse unique reçoit plusieurs bonnes réponses, chacune compte juste ; une question à réponses multiples exige toujours l'ensemble exact.

La correction vaut aussi pour « Rejouer » et pour le quiz gardé dans l'éditeur, si la question y est reconnue. Une question ratée peut aussi être annulée, comme si elle n'avait jamais été posée : plus de points pour personne, les séries continuent et le bilan ne la compte pas. L'annulation se défait au même endroit. Elle ne vaut que pour la partie en cours : le quiz et « Rejouer » gardent la question.

L'enchaînement automatique attend la fin de la correction, deux minutes au plus si l'animateur disparaît.

## Bilan de la partie

Après le podium, l'animateur ouvre « Bilan de la partie » : chiffres clés, récompenses à annoncer, tableau des joueurs avec le détail de leurs réponses, résultats de chaque question et vue d'ensemble. L'export CSV reprend ces chiffres.

Seules les questions menées jusqu'à la correction comptent, et un joueur arrivé en cours n'est pas pénalisé pour les précédentes. Le bilan reste disponible, même après un rechargement, jusqu'à « Rejouer » ou la fermeture de la salle.

Chaque joueur a aussi le sien à la fin, avec le même bouton : ses chiffres, ses réponses question par question et le pourcentage de la salle qui a trouvé. Rien n'y dit ce que les autres ont répondu. Les récompenses n'y apparaissent que lorsque l'animateur clique sur « Montrer les récompenses aux joueurs », pour qu'il puisse les annoncer d'abord.

Sur grand écran, chaque téléphone ne montre à la fin que la place du joueur. « Partager le classement aux joueurs », sur le podium de l'animateur, y affiche le podium et le classement complet.

## Fonctionnement

Tout tourne sur Cloudflare, dans l'offre gratuite :

- les pages sont des fichiers statiques, servis sans consommer le quota du Worker ;
- [`worker/index.js`](worker/index.js) répond sous `/api/` : mot de passe, création d'une salle, connexion ;
- [`worker/room.js`](worker/room.js) est un Durable Object par salle. Il chronomètre, corrige et compte les points. La partie continue si l'animateur s'en va ;
- [`js/game.js`](js/game.js) contient les règles et [`js/report.js`](js/report.js) les calculs du bilan, sans réseau ni stockage.

Les scores et les pseudos sont effacés avec la salle : à sa fermeture, après six heures sans activité, ou vingt-quatre heures après son ouverture.

## Mauvaise connexion

Chaque navigateur garde un jeton secret pour sa salle. Joueur ou animateur, on peut perdre le réseau, recharger ou fermer complètement le navigateur, puis revenir sur le site : l'accueil propose de reprendre, avec le même score. L'animateur n'a pas besoin de redonner le mot de passe pour retrouver une salle ouverte.

Une réponse donnée pendant une coupure part au retour du réseau, si la question est encore ouverte. Quand il ne manque que des joueurs déconnectés, la salle les attend 15 secondes, sans dépasser le chrono. La reprise demande le même navigateur, hors navigation privée.

## Avatars

Chacun entre avec une bestiole tirée au sort, puis la retouche dans la salle d'attente s'il le veut. Un avatar est un code de six caractères, un par pièce ; tous les dessins sont dans [`js/avatar.js`](js/avatar.js), rien n'est envoyé par les joueurs.

## Garde-fous

Le quota gratuit est commun à tous les projets du compte Cloudflare. Les plafonds sont dans [`js/limits.js`](js/limits.js) : 30 salles par jour, 60 joueurs par salle, taille du quiz et des images (15 millions de caractères par salle, photos d'après comprises), débit de messages par connexion. Les limites par adresse IP (300 requêtes et 5 essais de mot de passe par minute) sont dans [`cloudflare.config.ts`](cloudflare.config.ts).

Une partie de 30 joueurs et 10 questions, mesurée par les tests, consomme environ 60 requêtes et 90 lignes écrites pour les Durable Objects, hors création, images et battements de connexion. L'offre gratuite en permet 100 000 de chaque par jour.

Ces limites freinent les abus sans les rendre impossibles. Elles sont approximatives, comptées par centre de données, et une requête refusée compte quand même dans les 100 000 requêtes quotidiennes du Worker. Une attaque massive pourrait donc épuiser le quota jusqu'à minuit UTC. Une règle de limitation posée sur le domaine, côté Cloudflare, bloque les rafales avant qu'elles n'atteignent le Worker.

## Développement

```bash
npm ci
cp .dev.vars.example .dev.vars
npm run dev
```

Le mot de passe local est celui de `.dev.vars`, ignoré par git. `npm test` lance les tests des règles, puis ceux du serveur dans le runtime Workers.

## Déploiement

GitHub Actions teste chaque pull request, et déploie `main` quand les tests passent. Le dépôt a besoin de trois secrets : `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` et `QUIZROOM_DOMAIN`, l'adresse du site sans `https://`.

Le mot de passe de l'animateur est un secret du Worker. Tant qu'il manque, personne ne peut ouvrir de salle. Pour le définir ou le changer, la commande suivante le demande sans l'afficher :

```bash
npx cf workers secrets update ROOM_PASSWORD --worker quizroom
```

Choisis-le long. Le changer ferme toutes les sessions d'animateur, y compris celles retenues sur un appareil ; les parties en cours continuent.

## Licences

Le générateur de QR code dans `vendor/` est de Kazuhiko Arase, sous licence MIT.
