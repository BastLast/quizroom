// Entrée du serveur. Les pages sont servies sans passer ici : seul /api/ consomme le quota du Worker.

import { DEFAULT_OPTIONS } from "../js/game.js";
import { MAX_QUIZ_BYTES } from "../js/limits.js";
import { findProblems, IMAGE_FIELDS, parseQuiz } from "../js/quiz.js";
import { createSession, hasSession, isSame } from "./auth.js";

export { Quota } from "./quota.js";
export { Room } from "./room.js";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" };
const PIN_ATTEMPTS = 5;

const fail = (status, error) => Response.json({ error }, { status, headers: HEADERS });
const clientOf = request => request.headers.get("CF-Connecting-IP") ?? "local";

/** Un navigateur ne peut pas lire le code HTTP d'une liaison refusée : on l'ouvre pour dire pourquoi. */
function refuseSocket(reason) {
	const [client, server] = Object.values(new WebSocketPair());
	server.accept();
	server.send(JSON.stringify({ t: "refused", reason }));
	server.close(4001, reason);
	return new Response(null, { status: 101, webSocket: client });
}

async function readJson(request, maxBytes) {
	const length = Number(request.headers.get("Content-Length") ?? NaN);
	if (!(length <= maxBytes)) {
		return null;
	}
	try {
		return await request.json();
	}
	catch {
		return null;
	}
}

async function login(request, env, url) {
	const { success } = await env.LOGIN_LIMIT.limit({ key: clientOf(request) });
	if (!success) {
		return fail(429, "too-many-attempts");
	}
	const body = await readJson(request, 2000);
	if (typeof body?.password !== "string" || !await isSame(body.password, env.ROOM_PASSWORD)) {
		return fail(401, "password");
	}
	const cookie = await createSession(env.ROOM_PASSWORD, { remember: body.remember === true, isSecure: url.protocol === "https:" });
	return new Response(null, { status: 204, headers: { ...HEADERS, "Set-Cookie": cookie } });
}

function readRoomRequest(body) {
	try {
		const quiz = parseQuiz(body.quiz);
		// Les images suivent par la liaison de l'hôte ; ici on sait seulement lesquelles attendre.
		quiz.questions.forEach((question, index) => {
			for (const { key, missing, prefix } of IMAGE_FIELDS) {
				question[key] = question[key] || question[missing] ? `${prefix}${index}` : null;
				delete question[missing];
			}
		});
		if (findProblems(quiz).length > 0) {
			return null;
		}
		const options = Object.fromEntries(Object.entries(DEFAULT_OPTIONS).map(([key, fallback]) => [key, typeof body.options?.[key] === "boolean" ? body.options[key] : fallback]));
		return { quiz, options };
	}
	catch {
		return null;
	}
}

async function createRoom(request, env) {
	const room = readRoomRequest(await readJson(request, MAX_QUIZ_BYTES));
	if (!room) {
		return fail(400, "quiz");
	}
	if (!await env.QUOTA.getByName("global").take()) {
		return fail(429, "daily-limit");
	}
	for (let attempt = 0; attempt < PIN_ATTEMPTS; attempt++) {
		const pin = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
		const token = await env.ROOMS.getByName(pin).create(room);
		if (token) {
			return Response.json({ pin, token }, { status: 201, headers: HEADERS });
		}
	}
	return fail(503, "no-pin");
}

async function openSocket(request, env, pin) {
	const response = await env.ROOMS.getByName(pin).fetch(request);
	if (response.status === 101) {
		return response;
	}
	return refuseSocket(response.status === 404 ? "unknown-room" : "full");
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (!url.pathname.startsWith("/api/")) {
			return new Response("Page introuvable", { status: 404, headers: HEADERS });
		}
		const live = url.pathname.match(/^\/api\/rooms\/(\d{6})\/live$/);
		const isUpgrade = Boolean(live) && request.headers.get("Upgrade") === "websocket";
		// Un autre site ne peut ni ouvrir de salle ni se brancher à une partie avec le navigateur d'un visiteur.
		if ((isUpgrade || request.method !== "GET") && request.headers.get("Origin") !== url.origin) {
			return fail(403, "origin");
		}
		const { success } = await env.API_LIMIT.limit({ key: clientOf(request) });
		if (!success) {
			return isUpgrade ? refuseSocket("busy") : fail(429, "busy");
		}
		if (isUpgrade) {
			return openSocket(request, env, live[1]);
		}
		const route = `${request.method} ${url.pathname}`;
		if (!["GET /api/session", "POST /api/session", "POST /api/rooms"].includes(route)) {
			return fail(404, "not-found");
		}
		// Sans mot de passe configuré, personne n'entre.
		if (!env.ROOM_PASSWORD) {
			return fail(503, "unconfigured");
		}
		if (route === "POST /api/session") {
			return login(request, env, url);
		}
		if (!await hasSession(request, env.ROOM_PASSWORD)) {
			return fail(401, "session");
		}
		return route === "POST /api/rooms" ? createRoom(request, env) : new Response(null, { status: 204, headers: HEADERS });
	}
};
