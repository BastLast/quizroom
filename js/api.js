// Appels au serveur réservés au propriétaire.

import { ROOMS_PER_DAY } from "./limits.js";

const MESSAGES = {
	password: "Mot de passe incorrect.",
	"too-many-attempts": "Trop d'essais. Attends une minute avant de recommencer.",
	busy: "Trop de demandes depuis ta connexion. Attends une minute.",
	"daily-limit": `Les ${ROOMS_PER_DAY} salles prévues par jour sont déjà ouvertes. Le compteur repart à minuit UTC.`,
	quiz: "Le serveur a refusé ce quiz : vérifie ses questions et sa longueur.",
	unconfigured: "Aucun mot de passe n'est configuré sur le serveur, l'accès reste donc fermé.",
	session: "Ta session a expiré, redonne le mot de passe."
};

async function call(method, path, body) {
	let response;
	try {
		response = await fetch(path, {
			method,
			...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
		});
	}
	catch {
		throw Object.assign(new Error("Serveur injoignable. Vérifie ta connexion."), { code: "network" });
	}
	if (!response.ok) {
		const { error } = await response.json().catch(() => ({}));
		throw Object.assign(new Error(MESSAGES[error] ?? "Le serveur ne répond pas correctement. Son quota du jour est peut-être atteint."), { code: error });
	}
	return response.status === 204 ? null : response.json();
}

export async function hasSession() {
	try {
		await call("GET", "/api/session");
		return true;
	}
	catch (error) {
		if (error.code === "session") {
			return false;
		}
		throw error;
	}
}

export const login = (password, remember) => call("POST", "/api/session", { password, remember });
export const createRoom = (quiz, options) => call("POST", "/api/rooms", { quiz, options });
