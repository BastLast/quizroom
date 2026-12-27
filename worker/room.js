import { DurableObject } from "cloudflare:workers";
import { Game } from "../js/game.js";
import {
	HELLO_TIMEOUT_MS, HOST_RATE, MAX_IMAGE_CHARS, MAX_MESSAGE_CHARS, MAX_ROOM_IMAGE_CHARS, MAX_SOCKETS, PLAYER_RATE, ROOM_IDLE_MS, ROOM_LIFETIME_MS
} from "../js/limits.js";
import { applyCorrection, isDirectImage } from "../js/quiz.js";
import { buildPlayerReport, buildReport, reportToCsv } from "../js/report.js";
import { isSame } from "./auth.js";

const isToken = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
const imageKey = id => `image:${id}`;

/**
 * Une salle. Elle s'endort entre deux messages : tout ce qui doit durer est enregistré,
 * et le chrono passe par une alarme, jamais par setTimeout.
 *
 * Pour économiser les écritures, une réponse ou un avatar retouché reste attaché à la liaison
 * du joueur (l'attache survit au sommeil) et n'est enregistré qu'à l'étape suivante.
 */
export class Room extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		this.players = new Map();
		this.hosts = new Set();
		this.budgets = new WeakMap();
		this.alarmAt = undefined;
		// Lecture seule : interroger un code inexistant n'écrit rien.
		this.room = ctx.storage.kv.get("room") ?? null;
		if (this.room) {
			this.wakeUp();
		}
	}

	wakeUp() {
		const { kv } = this.ctx.storage;
		const { activeAt, imageChars, ...state } = kv.get("state");
		this.activeAt = activeAt;
		this.imageChars = imageChars;
		this.game = Game.restore(this.room.quiz.title, kv.get("questions"), state);
		for (const socket of this.ctx.getWebSockets()) {
			const { role, token, ...kept } = socket.deserializeAttachment() ?? {};
			const player = this.game.players.get(token);
			if (role === "host") {
				this.hosts.add(socket);
			}
			else if (role === "player" && player) {
				this.players.set(token, socket);
				player.online = true;
				this.recall(token, kept);
			}
		}
	}

	/** Reprend la réponse et l'avatar gardés avec la liaison mais pas encore enregistrés. */
	recall(token, { answer, avatar }) {
		this.game.setAvatar(token, avatar);
		const player = this.game.players.get(token);
		if (player && answer && answer.index === this.game.index && this.game.phase === "question") {
			player.answers[answer.index] ??= answer.value;
		}
	}

	/** Renvoie le jeton de l'hôte, ou null si ce code est déjà pris. */
	async create({ quiz, options }) {
		if (this.room) {
			return null;
		}
		const hostToken = crypto.getRandomValues(new Uint8Array(16)).toHex();
		this.room = { quiz, hostToken, createdAt: Date.now() };
		this.imageChars = 0;
		this.game = new Game(quiz, options);
		this.ctx.storage.kv.put("room", this.room);
		this.ctx.storage.kv.put("questions", this.game.questions);
		await this.save();
		return hostToken;
	}

	async fetch() {
		if (!this.room) {
			return new Response(null, { status: 404 });
		}
		if (this.ctx.getWebSockets().length >= MAX_SOCKETS && !this.dropStrangers()) {
			return new Response(null, { status: 429 });
		}
		const [client, server] = Object.values(new WebSocketPair());
		this.ctx.acceptWebSocket(server);
		this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
		server.serializeAttachment({ openedAt: Date.now() });
		return new Response(null, { status: 101, webSocket: client });
	}

	/** Libère les places prises par des liaisons qui ne se sont jamais présentées. */
	dropStrangers() {
		const strangers = this.ctx.getWebSockets().filter(socket => {
			const { role, openedAt } = socket.deserializeAttachment() ?? {};
			return !role && Date.now() - openedAt > HELLO_TIMEOUT_MS;
		});
		strangers.forEach(socket => socket.close(4001, "hello"));
		return strangers.length > 0;
	}

	// --- Messages. Tout ce qui arrive ici est vérifié avant usage.

	async webSocketMessage(socket, data) {
		if (!this.room) {
			socket.close(4001, "closed");
			return;
		}
		const { role, token } = socket.deserializeAttachment() ?? {};
		const maxChars = role === "host" ? MAX_IMAGE_CHARS + MAX_MESSAGE_CHARS : MAX_MESSAGE_CHARS;
		if (typeof data !== "string" || data.length > maxChars || !this.spend(socket, role === "host" ? HOST_RATE : PLAYER_RATE)) {
			this.refuse(socket, "abuse");
			await this.lose(socket);
			return;
		}
		let message;
		try {
			message = JSON.parse(data);
		}
		catch {
			message = null;
		}
		if (message === null || typeof message !== "object") {
			return;
		}
		if (role === "host") {
			await this.command(message);
		}
		else if (role === "player") {
			await this.play(socket, token, message);
		}
		else if (message.t === "host") {
			await this.welcomeHost(socket, message);
		}
		else if (message.t === "hello") {
			await this.welcomePlayer(socket, message);
		}
	}

	/** Réserve de messages qui se remplit avec le temps. */
	spend(socket, { burst, perSecond }) {
		const now = Date.now();
		const budget = this.budgets.get(socket) ?? { left: burst, at: now };
		budget.left = Math.min(burst, budget.left + (now - budget.at) / 1000 * perSecond) - 1;
		budget.at = now;
		this.budgets.set(socket, budget);
		return budget.left >= 0;
	}

	async welcomeHost(socket, { token, image }) {
		if (!isToken(token) || !await isSame(token, this.room.hostToken)) {
			this.refuse(socket, "host");
			return;
		}
		socket.serializeAttachment({ role: "host" });
		// Il s'est présenté avec la réserve d'un inconnu, trop courte pour envoyer les images d'un long quiz.
		this.budgets.delete(socket);
		this.hosts.add(socket);
		this.send(socket, { t: "view", view: this.game.hostView() });
		this.sendImage([socket], image);
	}

	async welcomePlayer(socket, { token, name, avatar, image }) {
		const isKnown = this.game.players.has(token);
		const { player, error } = isToken(token) ? this.game.join(token, name, avatar) : { error: "name" };
		if (error) {
			this.refuse(socket, error);
			return;
		}
		const previous = this.players.get(token);
		if (previous) {
			this.refuse(previous, "replaced");
		}
		this.players.set(token, socket);
		this.attach(socket, player);
		if (!isKnown) {
			await this.save(true);
		}
		this.send(socket, { t: "view", view: this.game.viewFor(token) });
		if (this.game.options.textOnPhones) {
			this.sendImage([socket], image);
		}
		this.refreshHosts();
		this.refreshPhones(socket);
	}

	/** Garde avec la liaison ce qu'il faut pour se réveiller, réponse non enregistrée comprise. */
	attach(socket, player) {
		const { index } = this.game;
		const value = this.game.phase === "question" ? player.answers[index] : null;
		socket.serializeAttachment({ role: "player", token: player.token, avatar: player.avatar, answer: value ? { index, value } : null });
	}

	async play(socket, token, message) {
		const { game } = this;
		if (message.t === "answer" && message.index === game.index && game.submit(token, message.choices)) {
			if (game.everyoneAnswered) {
				await this.change(() => game.advance());
				return;
			}
			this.attach(socket, game.players.get(token));
			this.send(socket, { t: "view", view: game.viewFor(token) });
			this.refreshHosts();
			this.refreshPhones(socket);
			await this.schedule();
		}
		else if (message.t === "avatar") {
			if (game.setAvatar(token, message.avatar)) {
				this.attach(socket, game.players.get(token));
				this.refreshHosts();
				this.refreshPhones();
			}
		}
		else if (message.t === "report" && game.phase === "end") {
			this.send(socket, { t: "report", report: buildPlayerReport(game, token) });
		}
		else if (message.t === "leave") {
			if (game.phase === "lobby") {
				game.players.delete(token);
				await this.save();
			}
			this.players.delete(token);
			game.disconnect(token, true);
			socket.close(1000, "leave");
			await this.afterDeparture();
		}
	}

	async command(message) {
		const { game } = this;
		if (message.t === "next") {
			// L'étape affichée est jointe : un double clic ne saute pas une question.
			if (message.phase === game.phase && message.index === game.index && (game.phase !== "lobby" || this.players.size > 0)) {
				await this.change(() => game.advance());
			}
		}
		else if (message.t === "finish" && !["lobby", "end"].includes(game.phase)) {
			await this.change(() => game.finish());
		}
		else if (message.t === "replay" && game.phase === "end") {
			await this.change(() => {
				this.game = game.restart(this.room.quiz);
				this.ctx.storage.kv.put("questions", this.game.questions);
			});
		}
		else if (message.t === "lock" || message.t === "hide") {
			if (message.t === "lock") {
				game.locked = message.value === true;
			}
			else {
				game.options.hideChoices = message.value === true;
			}
			await this.save(true);
			this.refreshHosts();
		}
		else if (message.t === "kick") {
			await this.kick(message.id);
		}
		else if (message.t === "image") {
			await this.storeImage(message);
		}
		else if (message.t === "csv" && game.phase === "end") {
			this.tellHosts({ t: "csv", text: reportToCsv(buildReport(game)) });
		}
		else if (message.t === "report" && game.phase === "end") {
			this.sendReport();
		}
		else if (message.t === "share-awards" && game.phase === "end" && !game.areAwardsShared) {
			// La nouvelle vue invite les bilans ouverts à se mettre à jour.
			await this.change(() => {
				game.areAwardsShared = true;
			});
			this.sendReport();
		}
		else if (message.t === "share-ranking" && game.phase === "end" && !game.isRankingShared) {
			await this.change(() => {
				game.isRankingShared = true;
			});
		}
		else if (message.t === "review" || message.t === "review-end") {
			await this.review(message.t === "review");
		}
		else if (message.t === "preview") {
			const isVoid = message.isVoid === true;
			const effect = game.previewFix(message.index, message.correct, isVoid);
			if (effect) {
				this.tellHosts({ t: "preview", index: message.index, correct: message.correct, isVoid, ...effect });
			}
		}
		else if (message.t === "fix") {
			await this.fix(message);
		}
		else if (message.t === "close") {
			await this.destroy("closed");
		}
	}

	sendReport() {
		this.tellHosts({ t: "report", report: { ...buildReport(this.game), areAwardsShared: this.game.areAwardsShared } });
	}

	/** L'animateur ouvre ou ferme la correction ; l'enchaînement automatique l'attend, dans une limite de temps. */
	async review(isOpen) {
		if (this.game.hold(isOpen)) {
			await this.save(true);
		}
		if (isOpen && this.game.canFix) {
			this.tellHosts({ t: "review", questions: this.game.fixable() });
		}
	}

	/** Corrige une question déjà jouée, pour cette partie et pour « Rejouer ». Une annulation ne vaut que pour cette partie. */
	async fix({ index, correct, isVoid: mustVoid }) {
		const { game } = this;
		const isVoid = mustVoid === true;
		const effect = game.previewFix(index, correct, isVoid);
		const wasVoid = Boolean(game.questions[index]?.isVoid);
		if (!effect || !game.fix(index, correct, isVoid)) {
			return;
		}
		const question = game.original(index);
		applyCorrection(this.room.quiz, question);
		this.ctx.storage.kv.put("room", this.room);
		this.ctx.storage.kv.put("questions", game.questions);
		await this.change(() => game.hold(false));
		this.tellHosts({ t: "fixed", index, isVoid, wasVoid, ...effect, question });
	}

	async kick(id) {
		const player = [...this.game.players.values()].find(candidate => candidate.id === id);
		if (!player) {
			return;
		}
		const socket = this.players.get(player.token);
		this.players.delete(player.token);
		this.game.kick(player.token);
		if (socket) {
			this.refuse(socket, "kicked");
		}
		await this.save(true);
		await this.afterDeparture();
	}

	async storeImage({ id, src }) {
		if (!this.game.imageIds.includes(id) || this.game.images.has(id)) {
			return;
		}
		if (!isDirectImage(src) || src.length > MAX_IMAGE_CHARS || this.imageChars + src.length > MAX_ROOM_IMAGE_CHARS) {
			// L'hôte cesse de l'attendre : la partie se joue sans elle.
			this.tellHosts({ t: "image-refused", id });
			return;
		}
		this.imageChars += src.length;
		this.game.images.add(id);
		this.ctx.storage.kv.put(imageKey(id), src);
		await this.save(true);
		this.refreshHosts();
	}

	// --- Départs

	async webSocketClose(socket) {
		socket.close();
		await this.lose(socket);
	}

	async webSocketError(socket) {
		await this.lose(socket);
	}

	async lose(socket) {
		if (this.hosts.delete(socket) || !this.room) {
			return;
		}
		const { token, ...kept } = socket.deserializeAttachment() ?? {};
		const current = this.players.get(token);
		if (!token || (current && current !== socket)) {
			return;
		}
		this.recall(token, kept);
		this.players.delete(token);
		this.game.disconnect(token);
		if (["lobby", "question"].includes(this.game.phase)) {
			// L'attache disparaît avec la liaison : ce qu'elle gardait doit être enregistré maintenant.
			await this.save();
		}
		await this.afterDeparture();
	}

	async afterDeparture() {
		if (this.game.phase === "question" && this.game.everyoneAnswered) {
			await this.change(() => this.game.advance());
			return;
		}
		this.refreshHosts();
		this.refreshPhones();
	}

	// --- Changements d'étape

	async change(action) {
		const { phase } = this.game;
		action();
		await this.save(true);
		const { game } = this;
		const ranking = game.ranking();
		for (const [token, socket] of this.players) {
			this.send(socket, { t: "view", view: game.viewFor(token, ranking) });
		}
		this.refreshHosts();
		// La photo d'après part avec la correction, jamais avant ; corriger une réponse ne la renvoie pas.
		if (game.phase !== phase && (game.phase === "ready" || (game.phase === "reveal" && game.revealImage))) {
			this.sendImage([...this.hosts, ...(game.options.textOnPhones ? this.players.values() : [])]);
		}
	}

	async alarm() {
		this.alarmAt = null;
		if (!this.room) {
			return;
		}
		if (Date.now() >= this.expiresAt) {
			await this.destroy("expired");
		}
		else if (this.game.nextEventAt() !== null && this.game.nextEventAt() <= Date.now()) {
			await this.change(() => this.game.advance());
		}
		else {
			await this.schedule();
		}
	}

	get expiresAt() {
		return Math.min(this.activeAt + ROOM_IDLE_MS, this.room.createdAt + ROOM_LIFETIME_MS);
	}

	async save(isActivity = false) {
		if (isActivity || !this.activeAt) {
			this.activeAt = Date.now();
		}
		this.ctx.storage.kv.put("state", { ...this.game.snapshot(), activeAt: this.activeAt, imageChars: this.imageChars });
		await this.schedule();
	}

	/** Une alarme à la fois : prochaine étape de la partie, sinon expiration de la salle. */
	async schedule() {
		this.alarmAt = this.alarmAt === undefined ? await this.ctx.storage.getAlarm() : this.alarmAt;
		const event = this.game.nextEventAt();
		const target = Math.min(event ?? Infinity, this.expiresAt);
		// Pour l'expiration, une alarme déjà posée plus tôt suffit : elle se reprogrammera. C'est une écriture de moins.
		const isCovered = this.alarmAt !== null && (this.alarmAt === target || (target === this.expiresAt && this.alarmAt > Date.now() && this.alarmAt < target));
		if (!isCovered) {
			this.alarmAt = target;
			await this.ctx.storage.setAlarm(target);
		}
	}

	async destroy(reason) {
		this.room = null;
		for (const socket of this.ctx.getWebSockets()) {
			this.refuse(socket, reason);
		}
		this.players.clear();
		this.hosts.clear();
		await this.ctx.storage.deleteAlarm();
		await this.ctx.storage.deleteAll();
		this.game = null;
		this.activeAt = undefined;
		this.alarmAt = undefined;
	}

	// --- Envois

	send(socket, message) {
		try {
			socket.send(JSON.stringify(message));
		}
		catch {
			// Liaison déjà coupée : sa fermeture est traitée à part.
		}
	}

	tellHosts(message) {
		this.hosts.forEach(socket => this.send(socket, message));
	}

	refuse(socket, reason) {
		this.send(socket, { t: "refused", reason });
		try {
			socket.close(4001, reason);
		}
		catch {
			// Déjà fermée.
		}
	}

	refreshHosts() {
		if (this.hosts.size > 0) {
			const view = this.game.hostView();
			this.tellHosts({ t: "view", view });
		}
	}

	/**
	 * Sans grand écran, les téléphones suivent eux-mêmes l'arrivée des joueurs et des réponses.
	 * Seuls ceux qui ont répondu reçoivent le décompte : les autres cherchent encore.
	 */
	refreshPhones(upToDate = null) {
		const { game } = this;
		if (!game.options.phonesOnly || !["lobby", "question"].includes(game.phase)) {
			return;
		}
		const isLobby = game.phase === "lobby";
		const message = isLobby ? { t: "crowd", crowd: game.crowd() } : { t: "progress", index: game.index, ...game.progress() };
		for (const [token, socket] of this.players) {
			if (socket !== upToDate && (isLobby || game.players.get(token)?.answers[game.index])) {
				this.send(socket, message);
			}
		}
	}

	/** `owned` : image déjà reçue avant une coupure, inutile de la renvoyer sur une mauvaise connexion. */
	sendImage(sockets, owned = null) {
		const { game } = this;
		if (["lobby", "end"].includes(game.phase)) {
			return;
		}
		const id = game.shownImage;
		if (id === null || id === owned) {
			return;
		}
		const message = { t: "image", id, src: this.ctx.storage.kv.get(imageKey(id)) };
		sockets.forEach(socket => this.send(socket, message));
	}
}
