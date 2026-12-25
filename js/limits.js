// Tous les garde-fous, communs au navigateur et au serveur.
// Le quota gratuit de Cloudflare est partagé avec les autres projets du compte : rester prudent.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

// Quiz
export const LIMITS = {
	minAnswers: 2,
	maxAnswers: 6,
	minDuration: 5,
	maxDuration: 300,
	maxPoints: 10000,
	maxQuestions: 50,
	titleLength: 100,
	questionLength: 300,
	answerLength: 120,
	explanationLength: 400
};
export const MAX_QUIZ_BYTES = 200_000;
export const MAX_IMAGE_CHARS = 900_000;
export const MAX_ROOM_IMAGE_CHARS = 15_000_000;

// Salles
export const ROOMS_PER_DAY = 30;
export const MAX_PLAYERS = 60;
export const MAX_NAME_LENGTH = 20;
// Marge pour l'hôte et les reconnexions qui se chevauchent.
export const MAX_SOCKETS = MAX_PLAYERS + 20;
// Un repas au milieu du quiz ne doit pas tuer la partie ; une salle endormie ne coûte que son stockage.
export const ROOM_IDLE_MS = 6 * HOUR;
export const ROOM_LIFETIME_MS = 24 * HOUR;
// Une connexion qui ne se présente pas cède sa place quand la salle est pleine.
export const HELLO_TIMEOUT_MS = 10 * SECOND;

// Messages : réserve de messages par connexion, puis débit soutenu par seconde.
export const PLAYER_RATE = { burst: 15, perSecond: 1 };
export const HOST_RATE = { burst: 120, perSecond: 5 };
export const MAX_MESSAGE_CHARS = 1000;

// Les limites par adresse IP sont dans cloudflare.config.ts, qui ne peut pas importer ce fichier
// sans bloquer le serveur de développement.

// Session du propriétaire
export const SESSION_MS = 12 * HOUR;
export const REMEMBERED_SESSION_MS = 90 * 24 * HOUR;

// Client : un battement discret détecte les liaisons mortes sans réveiller la salle.
export const PING_MS = 30 * SECOND;
export const SILENCE_MS = 70 * SECOND;
// Sonde envoyée quand une réponse est attendue : sans nouvelles dans ce délai, la liaison est refaite.
export const PROBE_MS = 4 * SECOND;
// Une image peut occuper longtemps une mauvaise connexion : la sonde patiente tant qu'elle arrive.
export const PROBE_IMAGE_MS = 20 * SECOND;
export const CONNECT_MS = 10 * SECOND;
export const AVATAR_SEND_MS = 1200;
