// Accès du propriétaire : un mot de passe unique, puis une session signée dans un cookie illisible par la page.

import { REMEMBERED_SESSION_MS, SESSION_MS } from "../js/limits.js";

const COOKIE = "quizroom_session";
const encoder = new TextEncoder();

const digest = value => crypto.subtle.digest("SHA-256", encoder.encode(value));

/** Compare sans que la durée renseigne sur la partie commune. */
export async function isSame(given, expected) {
	const [a, b] = await Promise.all([digest(given), digest(expected)]);
	return crypto.subtle.timingSafeEqual(a, b);
}

// La clé dérive du mot de passe : le changer ferme toutes les sessions ouvertes.
const signingKey = password => crypto.subtle.importKey("raw", encoder.encode(`quizroom-session:${password}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

export async function createSession(password, { remember, isSecure }) {
	const lifetime = remember ? REMEMBERED_SESSION_MS : SESSION_MS;
	const expiry = String(Date.now() + lifetime);
	const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(password), encoder.encode(expiry)));
	const attributes = ["Path=/api", "HttpOnly", "SameSite=Strict"];
	if (isSecure) {
		attributes.push("Secure");
	}
	// Sans durée, le navigateur oublie le cookie à sa fermeture.
	if (remember) {
		attributes.push(`Max-Age=${lifetime / 1000}`);
	}
	return `${COOKIE}=${expiry}.${signature.toHex()}; ${attributes.join("; ")}`;
}

export async function hasSession(request, password) {
	const match = request.headers.get("Cookie")?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d{13})\\.([0-9a-f]{64})(?:;|$)`));
	if (!match || Number(match[1]) < Date.now()) {
		return false;
	}
	return crypto.subtle.verify("HMAC", await signingKey(password), Uint8Array.fromHex(match[2]), encoder.encode(match[1]));
}
