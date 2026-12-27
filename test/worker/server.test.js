import { evictDurableObject, reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeEach, expect, test, vi } from "vitest";
import worker from "../../worker/index.js";
import { MAX_IMAGE_CHARS, MAX_PLAYERS, MAX_ROOM_IMAGE_CHARS, MAX_SOCKETS, PLAYER_RATE, ROOMS_PER_DAY, ROOM_IDLE_MS, ROOM_LIFETIME_MS } from "../../js/limits.js";

const ORIGIN = "https://quizroom.test";
const PASSWORD = "mot-de-passe-de-test";
const IMAGE = "data:image/png;base64,AAAA";
const QUIZ = {
	title: "Test",
	questions: [
		{ question: "Un", image: "à envoyer", duration: 20, answers: ["a", "b"], correct: 1 },
		{ question: "Deux", duration: 20, answers: ["a", "b"], correct: 0 }
	]
};
const PHOTO = "data:image/png;base64,BBBB";
const PHOTO_QUIZ = { title: "Test", questions: [{ ...QUIZ.questions[0], revealImage: "à envoyer" }, QUIZ.questions[1]] };
let client = 0;
let ip;

beforeEach(async () => {
	await reset();
	ip = `192.0.2.${++client}`;
});

const call = (path, { method = "GET", body, headers = {} } = {}) => {
	const text = body === undefined ? undefined : JSON.stringify(body);
	return exports.default.fetch(ORIGIN + path, {
		method,
		body: text,
		headers: { "CF-Connecting-IP": ip, ...(method === "GET" ? {} : { Origin: ORIGIN }), ...(text ? { "Content-Length": String(new TextEncoder().encode(text).length) } : {}), ...headers }
	});
};
const login = (password = PASSWORD, extra = {}) => call("/api/session", { method: "POST", body: { password, ...extra } });

async function openRoom(quiz = QUIZ, options = {}) {
	const cookie = (await login()).headers.get("Set-Cookie").split(";")[0];
	const response = await call("/api/rooms", { method: "POST", body: { quiz, options }, headers: { Cookie: cookie } });
	expect(response.status).toBe(201);
	const room = await response.json();
	return { ...room, cookie, stub: env.ROOMS.getByName(room.pin) };
}

/** Branche un client et garde tout ce qu'il reçoit. */
async function connect(pin, hello, headers = {}) {
	const response = await call(`/api/rooms/${pin}/live`, { headers: { Upgrade: "websocket", Origin: ORIGIN, ...headers } });
	expect(response.status).toBe(101);
	const socket = response.webSocket;
	const received = [];
	let code = null;
	socket.addEventListener("message", event => {
		received.push(event.data === "pong" ? "pong" : JSON.parse(event.data));
	});
	socket.addEventListener("close", event => {
		code = event.code;
	});
	socket.accept();
	const peer = {
		socket,
		received,
		get code() {
			return code;
		},
		get view() {
			return received.findLast(message => message.t === "view")?.view;
		},
		get refusal() {
			return received.find(message => message.t === "refused")?.reason;
		},
		send: message => socket.send(typeof message === "string" ? message : JSON.stringify(message)),
		until: check => vi.waitFor(() => expect(check(peer)).toBeTruthy())
	};
	if (hello) {
		peer.send(hello);
	}
	return peer;
}

const token = number => String(number).padStart(32, "0");
const join = (pin, number, name = `J${number}`) => connect(pin, { t: "hello", token: token(number), name });
const next = host => host.send({ t: "next", phase: host.view.phase, index: host.view.index });

async function startGame(playerCount = 2, options = {}) {
	const room = await openRoom(QUIZ, options);
	const host = await connect(room.pin, { t: "host", token: room.token });
	await host.until(peer => peer.view);
	host.send({ t: "image", id: "img0", src: IMAGE });
	const players = [];
	for (let number = 1; number <= playerCount; number++) {
		const player = await join(room.pin, number);
		await player.until(peer => peer.view);
		players.push(player);
	}
	await host.until(peer => peer.view.players.length === playerCount && peer.view.missingImages.length === 0);
	return { ...room, host, players };
}

async function openQuestion(game) {
	next(game.host);
	await game.host.until(peer => peer.view.phase === "ready");
	await runInDurableObject(game.stub, room => {
		room.game.deadline = Date.now();
	});
	expect(await runDurableObjectAlarm(game.stub)).toBe(true);
	await game.host.until(peer => peer.view.phase === "question");
}

test("accès : mot de passe, session signée, cookie protégé", async () => {
	expect((await call("/api/session")).status).toBe(401);
	expect((await login("faux")).status).toBe(401);
	const response = await login();
	expect(response.status).toBe(204);
	const cookie = response.headers.get("Set-Cookie");
	expect(cookie).toMatch(/HttpOnly/);
	expect(cookie).toMatch(/Secure/);
	expect(cookie).toMatch(/SameSite=Strict/);
	expect(cookie).not.toMatch(/Max-Age/);
	expect((await login(PASSWORD, { remember: true })).headers.get("Set-Cookie")).toMatch(/Max-Age=7776000/);
	const value = cookie.split(";")[0];
	expect((await call("/api/session", { headers: { Cookie: value } })).status).toBe(204);
	const tampered = value.replace(/=(\d)/, (_, digit) => `=${(Number(digit) % 9) + 1}`);
	expect((await call("/api/session", { headers: { Cookie: tampered } })).status).toBe(401);
});

test("création refusée sans session, sans origine valable, ou quiz invalide", async () => {
	expect((await call("/api/rooms", { method: "POST", body: { quiz: QUIZ } })).status).toBe(401);
	expect((await call("/api/rooms", { method: "POST", body: { quiz: QUIZ }, headers: { Origin: "https://ailleurs.test" } })).status).toBe(403);
	const { cookie } = await openRoom();
	for (const quiz of [null, { questions: [] }, { questions: [{ question: "x", answers: ["a"] }] }, { questions: Array(51).fill(QUIZ.questions[1]) }]) {
		expect((await call("/api/rooms", { method: "POST", body: { quiz }, headers: { Cookie: cookie } })).status).toBe(400);
	}
	const huge = { ...QUIZ, padding: "x".repeat(200_001) };
	expect((await call("/api/rooms", { method: "POST", body: { quiz: huge }, headers: { Cookie: cookie } })).status).toBe(400);
});

test("limite les essais de mot de passe par adresse, sans bloquer les autres", async () => {
	const statuses = [];
	for (let attempt = 0; attempt < 8; attempt++) {
		statuses.push((await login("faux")).status);
	}
	expect(statuses).toContain(429);
	expect((await login()).status).toBe(429);
	ip = "198.51.100.1";
	expect((await login()).status).toBe(204);
});

test("limite les requêtes par adresse", async () => {
	const statuses = await Promise.all(Array.from({ length: 320 }, () => call("/api/session").then(response => response.status)));
	expect(statuses).toContain(429);
});

test("plafond quotidien de salles, remis à zéro le lendemain", async () => {
	const { cookie } = await openRoom();
	const quota = env.QUOTA.getByName("global");
	const day = new Date().toISOString().slice(0, 10);
	await runInDurableObject(quota, (_, state) => state.storage.kv.put("rooms", { day, count: ROOMS_PER_DAY }));
	const response = await call("/api/rooms", { method: "POST", body: { quiz: QUIZ }, headers: { Cookie: cookie } });
	expect(response.status).toBe(429);
	expect(await response.json()).toEqual({ error: "daily-limit" });
	await runInDurableObject(quota, (_, state) => state.storage.kv.put("rooms", { day: "2000-01-01", count: ROOMS_PER_DAY }));
	expect((await call("/api/rooms", { method: "POST", body: { quiz: QUIZ }, headers: { Cookie: cookie } })).status).toBe(201);
});

test("un code inexistant est refusé sans rien écrire", async () => {
	const visitor = await join("123456", 1);
	await visitor.until(peer => peer.refusal === "unknown-room");
	await runInDurableObject(env.ROOMS.getByName("123456"), async (_, state) => {
		expect([...state.storage.kv.list()]).toEqual([]);
		expect(await state.storage.getAlarm()).toBe(null);
	});
});

test("liaison refusée depuis un autre site", async () => {
	const { pin } = await openRoom();
	const response = await call(`/api/rooms/${pin}/live`, { headers: { Upgrade: "websocket", Origin: "https://ailleurs.test" } });
	expect(response.status).toBe(403);
});

test("seul le jeton de l'hôte donne les commandes", async () => {
	const { pin } = await openRoom();
	const impostor = await connect(pin, { t: "host", token: token(9) });
	await impostor.until(peer => peer.refusal === "host");
	const { host, players: [player] } = await startGame(1);
	player.send({ t: "next", phase: "lobby", index: -1 });
	player.send({ t: "close" });
	player.send("ping");
	await player.until(peer => peer.received.includes("pong"));
	expect(host.view.phase).toBe("lobby");
});

test("partie complète, sommeil compris, sans perdre de réponse", async () => {
	const game = await startGame(2);
	const { host, players: [ana, bob], stub } = game;
	await openQuestion(game);
	expect(ana.received.find(message => message.t === "image").src).toBe(IMAGE);
	ana.send({ t: "answer", index: 0, choices: [1] });
	await host.until(peer => peer.view.players[0].choices);
	expect(JSON.stringify([host.received, bob.received])).not.toContain(token(1));

	// La réponse d'Ana n'est pas encore enregistrée : elle doit survivre au sommeil de la salle.
	await runInDurableObject(stub, (_, state) => expect(state.storage.kv.get("state").players[0].answers).toEqual([]));
	await evictDurableObject(stub);
	bob.send({ t: "answer", index: 0, choices: [0] });
	await host.until(peer => peer.view.phase === "reveal");
	expect(host.view.players.map(player => player.ok)).toEqual([true, false]);

	await evictDurableObject(stub);
	next(host);
	await host.until(peer => peer.view.phase === "scores");
	next(host);
	await host.until(peer => peer.view.phase === "ready");
	next(host);
	await host.until(peer => peer.view.phase === "question");
	// Un double clic porte l'ancienne étape : il est ignoré.
	host.send({ t: "next", phase: "ready", index: 1 });
	next(host);
	await host.until(peer => peer.view.phase === "reveal");
	next(host);
	await host.until(peer => peer.view.phase === "end");
	await ana.until(peer => peer.view.phase === "end");
	expect(ana.view.rank).toBe(1);
	host.send({ t: "csv" });
	await host.until(peer => peer.received.some(message => message.t === "csv" && message.text.includes("J1")));
	host.send({ t: "replay" });
	await ana.until(peer => peer.view.phase === "lobby" && peer.view.score === 0);
});

test("la partie avance sans l'hôte, qui la reprend ensuite", async () => {
	const game = await startGame(1);
	await openQuestion(game);
	game.host.socket.close(1000);
	await runInDurableObject(game.stub, room => {
		room.game.deadline = Date.now() - 1000;
	});
	await runDurableObjectAlarm(game.stub);
	await game.players[0].until(peer => peer.view.phase === "reveal");
	const host = await connect(game.pin, { t: "host", token: game.token });
	await host.until(peer => peer.view?.phase === "reveal");
	expect(host.received.some(message => message.t === "image")).toBe(true);
});

test("une réponse donnée juste avant une coupure compte, et le joueur retrouve sa place", async () => {
	const game = await startGame(2);
	await openQuestion(game);
	const [ana, bob] = game.players;
	ana.send({ t: "answer", index: 0, choices: [1] });
	await ana.until(peer => peer.view.choices);
	await evictDurableObject(game.stub);
	ana.socket.close(1000);
	await game.host.until(peer => !peer.view.players[0].online);
	const back = await join(game.pin, 1, "Autre nom");
	await back.until(peer => peer.view?.choices?.[0] === 1);
	expect(back.view.name).toBe("J1");
	// Une seconde liaison avec le même jeton remplace la première.
	const second = await join(game.pin, 1);
	await back.until(peer => peer.refusal === "replaced");
	bob.send({ t: "answer", index: 0, choices: [1] });
	await second.until(peer => peer.view?.phase === "reveal" && peer.view.ok);
});

test("l'avatar retouché survit au sommeil puis au départ du joueur, sans écriture à chaque clic", async () => {
	const { pin, host, players: [ana], stub } = await startGame(1);
	const before = await runInDurableObject(stub, (_, state) => state.storage.kv.get("state").players[0].avatar);
	const [first, second] = ["111111", "222222", "333333"].filter(code => code !== before);
	ana.send({ t: "avatar", avatar: "<svg onload=alert(1)>" });
	ana.send({ t: "avatar", avatar: first });
	await host.until(peer => peer.view.players[0].avatar === first);
	await runInDurableObject(stub, (_, state) => expect(state.storage.kv.get("state").players[0].avatar).toBe(before));
	await evictDurableObject(stub);
	ana.send({ t: "avatar", avatar: second });
	await host.until(peer => peer.view.players[0].avatar === second);
	ana.socket.close(1000);
	await host.until(peer => !peer.view.players[0].online);
	await evictDurableObject(stub);
	const back = await join(pin, 1);
	await back.until(peer => peer.view?.avatar === second);
});

test("une image déjà reçue n'est pas renvoyée à la reconnexion", async () => {
	const game = await startGame(1);
	await openQuestion(game);
	const [ana] = game.players;
	expect(ana.view.image).toBe("img0");
	const count = peer => peer.received.filter(message => message.t === "image").length;
	const back = await connect(game.pin, { t: "hello", token: token(1), name: "J1", image: "img0" });
	const empty = await connect(game.pin, { t: "host", token: game.token });
	await empty.until(peer => count(peer) === 1);
	back.send("ping");
	await back.until(peer => peer.received.includes("pong"));
	expect(back.view.phase).toBe("question");
	expect(count(back)).toBe(0);
});

test("sans grand écran : arrivées et décompte en direct, seulement pour qui a répondu", async () => {
	const game = await startGame(3, { phonesOnly: true });
	const [ana, bob, cid] = game.players;
	const messages = (player, type) => player.received.filter(message => message.t === type);
	await ana.until(() => messages(ana, "crowd").at(-1)?.crowd.length === 3);
	expect(cid.view.crowd).toHaveLength(3);
	await openQuestion(game);
	ana.send({ t: "answer", index: 0, choices: [1] });
	await ana.until(peer => peer.view.progress);
	expect(ana.view.progress).toEqual({ answered: 1, count: 3 });
	bob.send({ t: "answer", index: 0, choices: [0] });
	await ana.until(() => messages(ana, "progress").length > 0);
	expect(messages(ana, "progress").at(-1)).toEqual({ t: "progress", index: 0, answered: 2, count: 3 });
	expect(messages(cid, "progress")).toEqual([]);
	for (const player of game.players) {
		expect(JSON.stringify(player.received)).not.toMatch(/"correct"|"found"|0000000/);
	}
	cid.send({ t: "answer", index: 0, choices: [1] });
	await cid.until(peer => peer.view.phase === "reveal");
	expect(cid.view.found).toBe(2);
});

test("avec un grand écran, les joueurs ne reçoivent aucun message de suivi", async () => {
	const game = await startGame(2);
	await openQuestion(game);
	game.players[0].send({ t: "answer", index: 0, choices: [1] });
	await game.host.until(peer => peer.view.players.some(player => player.choices));
	for (const player of game.players) {
		expect(player.received.filter(message => ["crowd", "progress"].includes(message.t))).toEqual([]);
	}
});

test("bilan : à la fin, complet pour l'hôte, personnel pour un joueur, jusqu'à rejouer", async () => {
	const { pin, token: hostToken, host, players: [ana, bob], stub } = await startGame(2);
	const reports = peer => peer.received.filter(message => message.t === "report");
	host.send({ t: "report" });
	await openQuestion({ host, stub });
	ana.send({ t: "report" });
	ana.send({ t: "answer", index: 0, choices: [1] });
	bob.send({ t: "answer", index: 0, choices: [0] });
	await host.until(peer => peer.view.phase === "reveal");
	host.send({ t: "share-awards" });
	host.send({ t: "finish" });
	await host.until(peer => peer.view.phase === "end");
	await ana.until(peer => peer.view.phase === "end");
	expect(reports(host)).toEqual([]);
	expect(reports(ana)).toEqual([]);
	await evictDurableObject(stub);
	const back = await connect(pin, { t: "host", token: hostToken });
	await back.until(peer => peer.view?.phase === "end");
	ana.send({ t: "report" });
	back.send({ t: "report" });
	await back.until(peer => reports(peer).length > 0);
	const { report } = reports(back)[0];
	expect(report.summary).toMatchObject({ players: 2, questions: 1, total: 2, success: 0.5 });
	expect(report.areAwardsShared).toBe(false);
	expect(JSON.stringify(report)).not.toMatch(/token|0000000/);
	// Le joueur reçoit le sien, et rien des autres.
	await ana.until(peer => reports(peer).length === 1);
	expect(reports(ana)[0].report).toMatchObject({ rank: 1, answered: 1, asked: 1, correct: 1, awards: null, questions: [{ state: "ok", found: 0.5 }] });
	expect(JSON.stringify(reports(ana))).not.toMatch(/token|0000000|J1|J2|votes|silent/);
	bob.send({ t: "share-awards" });
	bob.send({ t: "report" });
	await bob.until(peer => reports(peer).length === 1);
	expect(reports(bob)[0].report.awards).toBe(null);
	const views = ana.received.filter(message => message.t === "view").length;
	back.send({ t: "share-awards" });
	await back.until(peer => reports(peer).at(-1).report.areAwardsShared);
	await ana.until(peer => peer.received.filter(message => message.t === "view").length === views + 1);
	ana.send({ t: "report" });
	await ana.until(peer => Array.isArray(reports(peer).at(-1).report.awards));
	back.send({ t: "replay" });
	await back.until(peer => peer.view.phase === "lobby");
	back.send({ t: "report" });
	back.send({ t: "lock", value: true });
	await back.until(peer => peer.view.locked);
	expect(reports(back)).toHaveLength(2);
});

test("correction après coup : par l'hôte seul, scores à jour partout, gardée au réveil et en rejouant", async () => {
	const { pin, token: hostToken, host, players: [ana, bob], stub } = await startGame(2, { speedBonus: false });
	await openQuestion({ host, stub });
	host.send({ t: "fix", index: 0, correct: [0] });
	host.send({ t: "review" });
	host.send({ t: "lock", value: true });
	await host.until(peer => peer.view.locked);
	ana.send({ t: "answer", index: 0, choices: [1] });
	bob.send({ t: "answer", index: 0, choices: [0] });
	await bob.until(peer => peer.view.phase === "reveal");
	expect(ana.view).toMatchObject({ ok: true, score: 1000 });
	expect(host.received.some(message => message.t === "review" || message.t === "fixed")).toBe(false);

	ana.send({ t: "fix", index: 0, correct: [0] });
	for (const bad of [{ index: 1, correct: [1] }, { index: 0, correct: [] }, { index: 0, correct: [2] }, { index: "0", correct: [0] }, { index: 0, correct: { length: 1 } }, {}]) {
		host.send({ t: "fix", ...bad });
		host.send({ t: "preview", ...bad });
	}
	host.send({ t: "review" });
	await host.until(peer => peer.received.some(message => message.t === "review"));
	// Rien sur la question à venir.
	expect(host.received.find(message => message.t === "review").questions).toEqual([
		{ text: "Un", multiple: false, isVoid: false, answers: [{ text: "a", correct: false, votes: 1 }, { text: "b", correct: true, votes: 1 }] }
	]);
	expect(ana.view.score).toBe(1000);
	expect(host.received.some(message => message.t === "preview")).toBe(false);

	host.send({ t: "preview", index: 0, correct: [0] });
	await host.until(peer => peer.received.some(message => message.t === "preview" && message.up === 1 && message.down === 1));
	host.send({ t: "fix", index: 0, correct: [0] });
	await bob.until(peer => peer.view.score === 1000);
	await ana.until(peer => peer.view.score === 0);
	expect(bob.view).toMatchObject({ phase: "reveal", ok: true, gained: 1000, rank: 1, correct: [0], fixes: [{ number: 1, change: 1000 }] });
	await host.until(peer => peer.received.some(message => message.t === "fixed"));
	expect(host.received.find(message => message.t === "fixed")).toMatchObject({ index: 0, up: 1, down: 1, question: { source: 0, text: "Un" } });
	expect(ana.received.some(message => ["review", "preview", "fixed"].includes(message.t))).toBe(false);

	await evictDurableObject(stub);
	const back = await connect(pin, { t: "host", token: hostToken });
	await back.until(peer => peer.view);
	expect(back.view.question.answers.map(answer => answer.correct)).toEqual([true, false]);
	const again = await join(pin, 1);
	await again.until(peer => peer.view);
	expect(again.view).toMatchObject({ score: 0, fixes: [{ number: 1, change: -1000 }] });
	back.send({ t: "finish" });
	await back.until(peer => peer.view.phase === "end");
	back.send({ t: "replay" });
	await back.until(peer => peer.view.phase === "lobby");
	await runInDurableObject(stub, room => {
		expect(room.game.questions[0].answers.map(answer => answer.correct)).toEqual([true, false]);
		expect(room.ctx.storage.kv.get("room").quiz.questions[0].answers.map(answer => answer.correct)).toEqual([true, false]);
	});
});

test("« Aucune bonne réponse » : ajoutée par le serveur, exclusive, corrigeable, gardée au réveil", async () => {
	const questions = [{ question: "Piège", duration: 20, multiple: true, answers: ["a", "b"] }];
	const { cookie } = await openRoom();
	const refused = await call("/api/rooms", { method: "POST", body: { quiz: { questions } }, headers: { Cookie: cookie } });
	expect(refused.status).toBe(400);

	const room = await openRoom({ offerNone: true, questions });
	const host = await connect(room.pin, { t: "host", token: room.token });
	const [ana, bob] = [await join(room.pin, 1), await join(room.pin, 2)];
	await host.until(peer => peer.view?.players.length === 2);
	await openQuestion({ ...room, host });
	await ana.until(peer => peer.view.phase === "question");
	expect(ana.view.answers).toEqual(["a", "b", "Aucune bonne réponse"]);
	expect(host.view.question.answers.some(answer => answer.correct)).toBe(false);
	ana.send({ t: "answer", index: 0, choices: [0, 2] });
	ana.send({ t: "answer", index: 0, choices: [2] });
	await ana.until(peer => peer.view.choices);
	expect(ana.view.choices).toEqual([2]);
	await evictDurableObject(room.stub);
	bob.send({ t: "answer", index: 0, choices: [0] });
	await bob.until(peer => peer.view.phase === "reveal");
	await ana.until(peer => peer.view.phase === "reveal");
	expect([ana.view.ok, bob.view.ok, bob.view.correct]).toEqual([true, false, [2]]);

	host.send({ t: "fix", index: 0, correct: [0, 2] });
	host.send({ t: "fix", index: 0, correct: [0] });
	await bob.until(peer => peer.view.ok);
	expect(ana.view.correct).toEqual([0]);
	host.send({ t: "fix", index: 0, correct: [2] });
	await ana.until(peer => peer.view.ok);
	expect(bob.view.score).toBe(0);
});

test("annuler une question puis partager le classement : par l'hôte seul, gardés au réveil, oubliés en rejouant", async () => {
	const { pin, token: hostToken, host, players: [ana, bob], stub } = await startGame(2, { speedBonus: false });
	await openQuestion({ host, stub });
	ana.send({ t: "answer", index: 0, choices: [1] });
	bob.send({ t: "answer", index: 0, choices: [0] });
	await ana.until(peer => peer.view.phase === "reveal" && peer.view.score === 1000);
	ana.send({ t: "fix", index: 0, isVoid: true });
	host.send({ t: "share-ranking" });
	host.send({ t: "preview", index: 0, correct: [1], isVoid: true });
	await host.until(peer => peer.received.some(message => message.t === "preview" && message.isVoid && message.up === 0 && message.down === 1));
	expect(ana.view.score).toBe(1000);
	host.send({ t: "fix", index: 0, isVoid: true });
	await ana.until(peer => peer.view.score === 0);
	expect(ana.view).toMatchObject({ isVoid: true, correct: [], fixes: [{ number: 1, change: -1000, isVoid: true }] });
	await host.until(peer => peer.view.question.isVoid);

	await evictDurableObject(stub);
	const back = await connect(pin, { t: "host", token: hostToken });
	await back.until(peer => peer.view);
	expect(back.view.question.isVoid).toBe(true);
	back.send({ t: "finish" });
	await ana.until(peer => peer.view.phase === "end");
	expect(ana.view.board).toBeUndefined();
	ana.send({ t: "share-ranking" });
	back.send({ t: "share-ranking" });
	await ana.until(peer => peer.view.isRankingShared);
	expect(ana.view.board.map(({ name, isMe }) => [name, isMe])).toEqual([["J1", true], ["J2", false]]);
	expect(JSON.stringify(ana.view)).not.toMatch(/token|0000000/);
	back.send({ t: "replay" });
	await back.until(peer => peer.view.phase === "lobby");
	expect(back.view.isRankingShared).toBe(false);
	await runInDurableObject(stub, room => {
		expect(room.game.questions.some(question => question.isVoid)).toBe(false);
	});
});

test("enchaînement automatique : la salle attend l'animateur qui corrige, pas indéfiniment", async () => {
	const { host, players: [ana], stub } = await startGame(1, { autoAdvance: true });
	await openQuestion({ host, stub });
	ana.send({ t: "answer", index: 0, choices: [1] });
	await host.until(peer => peer.view.phase === "reveal");
	const wait = () => runInDurableObject(stub, async room => await room.ctx.storage.getAlarm() - Date.now());
	expect(await wait()).toBeLessThan(10000);
	host.send({ t: "review" });
	await host.until(peer => peer.received.some(message => message.t === "review"));
	expect(await wait()).toBeGreaterThan(100000);
	// L'hôte disparaît sans refermer : l'attente a une fin.
	host.socket.close();
	await runInDurableObject(stub, room => {
		room.game.enteredAt = room.game.heldUntil = Date.now() - 60000;
	});
	expect(await runDurableObjectAlarm(stub)).toBe(true);
	await ana.until(peer => peer.view.phase === "scores");
});

test("exclusion, verrouillage et salle pleine", async () => {
	const { pin, host, players: [ana] } = await startGame(2);
	host.send({ t: "kick", id: host.view.players[0].id });
	await ana.until(peer => peer.refusal === "kicked");
	const back = await join(pin, 1);
	await back.until(peer => peer.refusal === "kicked");
	host.send({ t: "lock", value: true });
	await host.until(peer => peer.view.locked);
	await (await join(pin, 3)).until(peer => peer.refusal === "locked");
	host.send({ t: "lock", value: false });
	await host.until(peer => !peer.view.locked);
	await runInDurableObject(env.ROOMS.getByName(pin), room => {
		for (let number = room.game.players.size; number < MAX_PLAYERS; number++) {
			room.game.join(token(1000 + number), `r${number}`);
		}
	});
	await (await join(pin, 4)).until(peer => peer.refusal === "full");
});

test("les liaisons muettes ne bloquent pas la salle", async () => {
	const { pin, stub } = await openRoom();
	await runInDurableObject(stub, (_, state) => {
		for (let number = 0; number < MAX_SOCKETS; number++) {
			const [, server] = Object.values(new WebSocketPair());
			state.acceptWebSocket(server);
			server.serializeAttachment({ openedAt: Date.now() });
		}
	});
	await (await connect(pin)).until(peer => peer.refusal === "full");
	await runInDurableObject(stub, (_, state) => state.getWebSockets().forEach(socket => socket.serializeAttachment({ openedAt: 0 })));
	await (await join(pin, 1)).until(peer => peer.view?.phase === "lobby");
});

test("coupe les abus : rafale, message géant, message illisible toléré", async () => {
	const { pin, host, players: [ana, bob] } = await startGame(2);
	ana.send("{pas du json");
	ana.send(JSON.stringify({ t: "answer", index: 0, choices: [0] }));
	expect(ana.refusal).toBe(undefined);
	for (let count = 0; count < PLAYER_RATE.burst + 5; count++) {
		ana.send({ t: "rien" });
	}
	await ana.until(peer => peer.refusal === "abuse");
	bob.send({ t: "rien", bourrage: "x".repeat(2000) });
	await bob.until(peer => peer.refusal === "abuse");
	await host.until(peer => peer.view.players.every(player => !player.online));
	await (await join(pin, 1)).until(peer => peer.view);
});

test("images : seulement celles attendues, valides et assez légères", async () => {
	const room = await openRoom();
	const host = await connect(room.pin, { t: "host", token: room.token });
	await host.until(peer => peer.view);
	for (const image of [{ id: "img1", src: IMAGE }, { id: "img0", src: "javascript:alert(1)" }, { id: "img0", src: `${IMAGE}${"A".repeat(MAX_IMAGE_CHARS)}` }]) {
		host.send({ t: "image", ...image });
	}
	host.send({ t: "lock", value: true });
	await host.until(peer => peer.view.locked);
	expect(host.view.missingImages).toEqual(["img0"]);
	host.send({ t: "image", id: "img0", src: IMAGE });
	await host.until(peer => peer.view.missingImages.length === 0);
});

test("l'hôte envoie d'un coup les images d'un long quiz, deux par question", async () => {
	const questions = Array.from({ length: 50 }, (_, index) => ({ question: `Q${index}`, image: "à envoyer", revealImage: "à envoyer", answers: ["a", "b"], correct: 0 }));
	const { pin, token: hostToken } = await openRoom({ title: "Images", questions });
	const host = await connect(pin, { t: "host", token: hostToken });
	await host.until(peer => peer.view);
	expect(host.view.missingImages).toHaveLength(100);
	host.view.missingImages.forEach(id => host.send({ t: "image", id, src: IMAGE }));
	host.send({ t: "lock", value: true });
	await host.until(peer => peer.view.missingImages.length === 0 && peer.view.locked);
	expect(host.refusal).toBeUndefined();
});

test("total d'images dépassé : l'hôte sait laquelle est refusée, et la partie démarre sans elle", async () => {
	const { pin, token: hostToken, stub } = await openRoom(PHOTO_QUIZ);
	const host = await connect(pin, { t: "host", token: hostToken });
	const ana = await join(pin, 1);
	await host.until(peer => peer.view?.players.length === 1);
	host.send({ t: "image", id: "img0", src: IMAGE });
	await host.until(peer => peer.view.missingImages.length === 1);
	await runInDurableObject(stub, room => {
		room.imageChars = MAX_ROOM_IMAGE_CHARS - 1;
	});
	host.send({ t: "image", id: "fin0", src: IMAGE });
	await host.until(peer => peer.received.some(message => message.t === "image-refused"));
	expect(host.received.find(message => message.t === "image-refused")).toEqual({ t: "image-refused", id: "fin0" });
	expect(ana.received.every(message => message.t === "view")).toBe(true);
	await openQuestion({ host, stub });
	ana.send({ t: "answer", index: 0, choices: [1] });
	await ana.until(peer => peer.view.phase === "reveal");
	expect(ana.view.image).toBe("img0");
	expect(ana.received.filter(message => message.t === "image").map(message => message.id)).toEqual(["img0"]);
});

/** Partie dont la première question a une photo d'après, déjà reçue par la salle. */
async function startPhotoGame(options = {}) {
	const room = await openRoom(PHOTO_QUIZ, options);
	const host = await connect(room.pin, { t: "host", token: room.token });
	const players = [await join(room.pin, 1), await join(room.pin, 2)];
	await host.until(peer => peer.view?.players.length === 2);
	expect(host.view.missingImages).toEqual(["img0", "fin0"]);
	host.send({ t: "image", id: "img0", src: IMAGE });
	host.send({ t: "image", id: "fin0", src: PHOTO });
	await host.until(peer => peer.view.missingImages.length === 0);
	return { ...room, host, players };
}
const imagesOf = peer => peer.received.filter(message => message.t === "image").map(({ id, src }) => [id, src]);
// Un aller-retour garantit que tout ce qui était parti est arrivé.
async function settle(peer) {
	const pongs = peer.received.filter(message => message === "pong").length;
	peer.send("ping");
	await peer.until(({ received }) => received.filter(message => message === "pong").length > pongs);
}

test.each([[{ phonesOnly: true }], [{}]])("photo d'après : aucun joueur n'en reçoit la moindre trace avant la correction (%o)", async options => {
	const game = await startPhotoGame(options);
	const { pin, host, players: [ana, bob], stub } = game;
	await openQuestion(game);
	ana.send({ t: "answer", index: 0, choices: [1] });
	await ana.until(peer => peer.view.choices);
	// Reconnexion et réveil pendant la question : rien non plus.
	await evictDurableObject(stub);
	const back = await connect(pin, { t: "hello", token: token(1), name: "J1" });
	await back.until(peer => peer.view?.phase === "question" && imagesOf(peer).length === 1);
	await Promise.all([settle(back), settle(bob)]);
	for (const peer of [ana, bob, back]) {
		expect(imagesOf(peer)).toEqual([["img0", IMAGE]]);
		expect(JSON.stringify(peer.received)).not.toMatch(/fin0|BBBB|reveal/i);
	}
	bob.send({ t: "answer", index: 0, choices: [0] });
	for (const peer of [bob, back, host]) {
		await peer.until(({ view }) => view.phase === "reveal");
		await peer.until(() => imagesOf(peer).length === 2);
		expect(imagesOf(peer)).toEqual([["img0", IMAGE], ["fin0", PHOTO]]);
		// Le résultat d'abord, la photo ensuite.
		expect(peer.received.findIndex(message => message.view?.phase === "reveal")).toBeLessThan(peer.received.findIndex(message => message.id === "fin0"));
	}
	expect(bob.view).toMatchObject({ image: "fin0", isRevealImage: true });
	expect(host.view.question).toMatchObject({ image: "fin0", isRevealImage: true });
});

test("photo d'après : reconnexions, réveil, correction après coup et « Rejouer »", async () => {
	const game = await startPhotoGame({ phonesOnly: true });
	const { pin, token: hostToken, host, players: [ana, bob], stub } = game;
	await openQuestion(game);
	ana.send({ t: "answer", index: 0, choices: [1] });
	bob.send({ t: "answer", index: 0, choices: [0] });
	await bob.until(peer => peer.view.phase === "reveal" && imagesOf(peer).length === 2);

	await evictDurableObject(stub);
	const again = await connect(pin, { t: "hello", token: token(1), name: "J1" });
	const kept = await connect(pin, { t: "hello", token: token(2), name: "J2", image: "fin0" });
	const second = await connect(pin, { t: "host", token: hostToken });
	for (const peer of [again, second]) {
		await peer.until(() => imagesOf(peer).length === 1);
		expect(imagesOf(peer)).toEqual([["fin0", PHOTO]]);
	}
	await settle(kept);
	expect(kept.view).toMatchObject({ phase: "reveal", image: "fin0" });
	expect(imagesOf(kept)).toEqual([]);

	// Corriger la réponse garde la photo à l'écran, sans la renvoyer à toute la salle.
	second.send({ t: "fix", index: 0, correct: [0] });
	await again.until(peer => peer.view.score === 0);
	await settle(again);
	expect(again.view).toMatchObject({ image: "fin0", isRevealImage: true });
	expect(imagesOf(again)).toHaveLength(1);

	// La question suivante n'a pas de photo.
	next(second);
	await second.until(peer => peer.view.phase === "scores");
	await openQuestion({ host: second, stub });
	second.send({ t: "next", phase: "question", index: 1 });
	await again.until(peer => peer.view.phase === "reveal" && peer.view.index === 1);
	expect(again.view.image).toBe(null);
	expect(again.view.isRevealImage).toBeUndefined();
	next(second);
	await second.until(peer => peer.view.phase === "end");
	second.send({ t: "replay" });
	await second.until(peer => peer.view.phase === "lobby");
	expect(second.view.missingImages).toEqual([]);
	await openQuestion({ host: second, stub });
	await again.until(peer => peer.view.phase === "question");
	expect(again.view.image).toBe("img0");
	expect(again.view.isRevealImage).toBeUndefined();
	second.send({ t: "next", phase: "question", index: 0 });
	await again.until(peer => peer.view.phase === "reveal" && imagesOf(peer).at(-1)[0] === "fin0");
	expect(host.refusal).toBeUndefined();
});

test("photo d'après : sans les questions sur les téléphones, seul l'hôte la reçoit", async () => {
	const game = await startPhotoGame({ textOnPhones: false });
	const { host, players: [ana, bob] } = game;
	await openQuestion(game);
	ana.send({ t: "answer", index: 0, choices: [1] });
	bob.send({ t: "answer", index: 0, choices: [0] });
	await host.until(() => imagesOf(host).length === 2);
	await settle(ana);
	expect(ana.view.phase).toBe("reveal");
	expect(JSON.stringify(ana.received)).not.toMatch(/img0|fin0|isRevealImage|base64/);
});

test("une salle ouverte avant la photo d'après se réveille et continue", async () => {
	const game = await startGame(1);
	await runInDurableObject(game.stub, (_, { storage: { kv } }) => {
		const strip = ({ revealImage, ...question }) => question;
		const room = kv.get("room");
		kv.put("room", { ...room, quiz: { ...room.quiz, questions: room.quiz.questions.map(strip) } });
		kv.put("questions", kv.get("questions").map(strip));
	});
	await evictDurableObject(game.stub);
	await openQuestion(game);
	const { host, players: [ana] } = game;
	ana.send({ t: "answer", index: 0, choices: [1] });
	await ana.until(peer => peer.view.phase === "reveal");
	expect(ana.view.image).toBe("img0");
	expect(host.view.question).toMatchObject({ image: "img0", isRevealImage: false });
	host.send({ t: "finish" });
	await host.until(peer => peer.view.phase === "end");
	host.send({ t: "replay" });
	await host.until(peer => peer.view.phase === "lobby" && peer.view.missingImages.length === 0);
});

test("fermeture et expiration effacent tout le stockage", async () => {
	const isEmpty = stub => runInDurableObject(stub, async (_, state) => [...state.storage.kv.list()].length === 0 && await state.storage.getAlarm() === null);
	const closed = await startGame(1);
	closed.host.send({ t: "close" });
	await closed.players[0].until(peer => peer.refusal === "closed");
	await closed.host.until(peer => peer.refusal === "closed");
	expect(await isEmpty(closed.stub)).toBe(true);

	for (const age of [{ activeAt: Date.now() - ROOM_IDLE_MS }, { createdAt: Date.now() - ROOM_LIFETIME_MS }]) {
		const game = await startGame(1);
		await runInDurableObject(game.stub, room => {
			room.activeAt = age.activeAt ?? room.activeAt;
			room.room.createdAt = age.createdAt ?? room.room.createdAt;
		});
		expect(await runDurableObjectAlarm(game.stub)).toBe(true);
		await game.players[0].until(peer => peer.refusal === "expired");
		expect(await isEmpty(game.stub)).toBe(true);
	}
});

test("hors de l'API, le Worker ne fait rien", async () => {
	expect((await call("/inconnu")).status).toBe(404);
	expect((await call("/api/inconnu")).status).toBe(404);
});

test("sans mot de passe configuré, tout accès propriétaire est refusé", async () => {
	const body = JSON.stringify({ password: "" });
	const request = new Request(`${ORIGIN}/api/session`, { method: "POST", body, headers: { Origin: ORIGIN, "Content-Length": String(body.length) } });
	const response = await worker.fetch(request, { ...env, ROOM_PASSWORD: undefined });
	expect(response.status).toBe(503);
});

test("la consommation d'une partie ne dépend pas du nombre de réponses", async () => {
	const PLAYERS = 30;
	const questions = Array.from({ length: 10 }, (_, index) => ({ question: `Q${index}`, duration: 60, answers: ["a", "b"], correct: 0 }));
	const room = await openRoom({ title: "Mesure", questions });
	const used = { rows: 0, messages: 0, alarms: 0 };
	await runInDurableObject(room.stub, (_, { storage }) => {
		const put = storage.kv.put.bind(storage.kv);
		const setAlarm = storage.setAlarm.bind(storage);
		vi.spyOn(storage.kv, "put").mockImplementation((...parameters) => {
			used.rows++;
			return put(...parameters);
		});
		vi.spyOn(storage, "setAlarm").mockImplementation(at => {
			used.rows++;
			return setAlarm(at);
		});
	});
	const say = (peer, message) => {
		used.messages++;
		peer.send(message);
	};
	const host = await connect(room.pin, { t: "host", token: room.token });
	const players = [];
	for (let number = 1; number <= PLAYERS; number++) {
		players.push(await join(room.pin, number));
	}
	used.messages += PLAYERS + 1;
	await host.until(peer => peer.view?.players.length === PLAYERS);
	const joining = used.rows;
	const step = async phase => {
		say(host, { t: "next", phase: host.view.phase, index: host.view.index });
		await host.until(peer => peer.view.phase === phase);
	};
	for (let index = 0; index < questions.length; index++) {
		await step("ready");
		await runInDurableObject(room.stub, instance => {
			instance.game.deadline = Date.now();
		});
		await runDurableObjectAlarm(room.stub);
		used.alarms++;
		await host.until(peer => peer.view.phase === "question");
		players.forEach(player => say(player, { t: "answer", index, choices: [0] }));
		await host.until(peer => peer.view.phase === "reveal");
		await step(index === questions.length - 1 ? "end" : "scores");
	}
	const perQuestion = (used.rows - joining) / questions.length;
	const requests = PLAYERS + 1 + used.messages / 20 + used.alarms;
	console.log(JSON.stringify({ players: PLAYERS, questions: questions.length, rowsToJoin: joining, rowsPerQuestion: perQuestion, ...used, requests }));
	expect(joining).toBeLessThanOrEqual(PLAYERS + 2);
	expect(perQuestion).toBeLessThanOrEqual(8);
}, 30000);
