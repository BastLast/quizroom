// Règles de la partie, sans réseau ni stockage. Le serveur est la seule autorité : il chronomètre, corrige et compte les points.

import { cleanAvatar, randomAvatar } from "./avatar.js";
import { MAX_NAME_LENGTH, MAX_PLAYERS } from "./limits.js";
import { shuffled } from "./quiz.js";

export const READY_MS = 4000;
// Un joueur coupé a ce délai pour revenir avant que la question se ferme sans lui.
export const RETURN_MS = 15000;

const AUTO_REVEAL_MS = 8000;
const AUTO_SCORES_MS = 6000;

// Une réponse partie juste avant la fin a le temps d'arriver.
const GRACE_MS = 400;

export const DEFAULT_OPTIONS = {
	// Sans télé ni projecteur : chaque téléphone affiche tout ce qu'il faut pour suivre.
	phonesOnly: false,
	shuffleQuestions: false,
	shuffleAnswers: false,
	speedBonus: true,
	textOnPhones: true,
	hideChoices: false,
	autoAdvance: false
};

export function cleanName(value) {
	return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH) : "";
}

/** Une réponse instantanée rapporte tous les points, une réponse au dernier moment la moitié. */
export function computePoints(points, elapsedMs, durationMs, speedBonus) {
	if (!speedBonus) {
		return points;
	}
	const ratio = Math.min(1, Math.max(0, elapsedMs / durationMs));
	return Math.round(points * (1 - ratio / 2));
}

export class Game {
	constructor(quiz, options = {}, now = Date.now) {
		this.options = { ...DEFAULT_OPTIONS, ...options };
		if (this.options.phonesOnly) {
			this.options.textOnPhones = true;
			this.options.hideChoices = false;
		}
		this.now = now;
		this.title = quiz.title;
		const questions = this.options.shuffleQuestions ? shuffled(quiz.questions) : quiz.questions;
		this.questions = questions.map(question => ({
			...question,
			answers: this.options.shuffleAnswers ? shuffled(question.answers) : question.answers
		}));
		this.phase = "lobby";
		this.index = -1;
		this.deadline = 0;
		this.startedAt = 0;
		this.enteredAt = 0;
		this.nextId = 1;
		// Images déjà reçues : une image absente n'est pas annoncée aux joueurs.
		this.images = new Set();
		this.locked = false;
		this.players = new Map();
		this.banned = new Set();
	}

	get question() {
		return this.questions[this.index];
	}

	get isLast() {
		return this.index >= this.questions.length - 1;
	}

	/** Le jeton, gardé par le téléphone, permet de reprendre son score après une coupure. */
	join(token, rawName, avatar) {
		if (this.banned.has(token)) {
			return { error: "kicked" };
		}
		const known = this.players.get(token);
		if (known) {
			known.online = true;
			this.setAvatar(token, avatar);
			return { player: known };
		}
		const name = cleanName(rawName);
		if (!name) {
			return { error: "name" };
		}
		if (this.locked) {
			return { error: "locked" };
		}
		if (this.players.size >= MAX_PLAYERS) {
			return { error: "full" };
		}
		const player = { id: this.nextId++, token, name: this.uniqueName(name), avatar: cleanAvatar(avatar) ?? randomAvatar(), score: 0, streak: 0, online: true, lostAt: 0, answers: [] };
		this.players.set(token, player);
		return { player };
	}

	/** Change l'avatar, seulement avant le début de la partie. */
	setAvatar(token, code) {
		const player = this.players.get(token);
		const avatar = cleanAvatar(code);
		if (this.phase !== "lobby" || !player || !avatar || player.avatar === avatar) {
			return false;
		}
		player.avatar = avatar;
		return true;
	}

	uniqueName(name) {
		const taken = new Set([...this.players.values()].map(player => player.name.toLowerCase()));
		let candidate = name;
		for (let suffix = 2; taken.has(candidate.toLowerCase()); suffix++) {
			candidate = `${name} ${suffix}`;
		}
		return candidate;
	}

	/** Un départ volontaire n'est pas attendu, une coupure l'est un moment. */
	disconnect(token, isDeliberate = false) {
		const player = this.players.get(token);
		if (player) {
			player.online = false;
			player.lostAt = isDeliberate ? 0 : this.now();
		}
	}

	kick(token) {
		this.banned.add(token);
		this.players.delete(token);
	}

	enter(phase) {
		this.phase = phase;
		this.enteredAt = this.now();
	}

	/** Étape suivante, demandée par l'hôte ou par l'enchaînement automatique. */
	advance() {
		if (this.phase === "ready") {
			this.openAnswers();
		}
		else if (this.phase === "question") {
			this.closeAnswers();
		}
		else if (this.phase === "reveal" && !this.isLast) {
			this.showScores();
		}
		else if (this.phase === "reveal" || (this.phase === "scores" && this.isLast)) {
			this.finish();
		}
		else if (this.phase !== "end") {
			this.nextQuestion();
		}
	}

	/** Heure de la prochaine étape automatique, ou null si la partie attend quelqu'un. */
	nextEventAt() {
		if (this.phase === "ready") {
			return this.deadline;
		}
		if (this.phase === "question") {
			const missing = [...this.players.values()].filter(player => !player.answers[this.index]);
			const end = this.deadline + GRACE_MS;
			const isWaitingForReturns = missing.length > 0 && missing.length < this.players.size && missing.every(player => !player.online);
			return isWaitingForReturns ? Math.min(end, Math.max(...missing.map(player => player.lostAt + RETURN_MS), this.now())) : end;
		}
		if (this.options.autoAdvance && this.phase === "reveal") {
			return this.enteredAt + AUTO_REVEAL_MS;
		}
		if (this.options.autoAdvance && this.phase === "scores") {
			return this.enteredAt + AUTO_SCORES_MS;
		}
		return null;
	}

	/** État à enregistrer, sans les questions qui ne changent pas pendant la partie. */
	snapshot() {
		const { phase, index, deadline, startedAt, enteredAt, nextId, locked, options } = this;
		return {
			phase, index, deadline, startedAt, enteredAt, nextId, locked, options,
			images: [...this.images],
			banned: [...this.banned],
			players: [...this.players.values()].map(({ online, ...player }) => player)
		};
	}

	static restore(title, questions, { players, banned, images, ...state }, now = Date.now) {
		const game = Object.assign(new Game({ title, questions }, {}, now), state);
		game.questions = questions;
		game.images = new Set(images);
		game.banned = new Set(banned);
		game.players = new Map(players.map(player => [player.token, { ...player, online: false }]));
		return game;
	}

	nextQuestion() {
		this.index++;
		this.enter("ready");
		this.deadline = this.now() + READY_MS;
	}

	openAnswers() {
		this.enter("question");
		this.startedAt = this.enteredAt;
		this.deadline = this.startedAt + this.question.duration * 1000;
	}

	submit(token, choices) {
		const player = this.players.get(token);
		if (!player || this.phase !== "question" || player.answers[this.index] || this.now() > this.deadline + GRACE_MS) {
			return false;
		}
		const count = this.question.answers.length;
		if (!Array.isArray(choices) || choices.length === 0 || choices.length > count) {
			return false;
		}
		const unique = [...new Set(choices)].sort((a, b) => a - b);
		if (unique.some(choice => !Number.isInteger(choice) || choice < 0 || choice >= count) || (!this.question.multiple && unique.length > 1)) {
			return false;
		}
		player.answers[this.index] = { choices: unique, elapsed: this.now() - this.startedAt, ok: false, gained: 0 };
		return true;
	}

	get everyoneAnswered() {
		const expected = [...this.players.values()].filter(player => player.online || this.now() - player.lostAt < RETURN_MS);
		return expected.length > 0 && expected.every(player => player.answers[this.index]);
	}

	closeAnswers() {
		const { question } = this;
		const correct = this.correctChoices().join();
		this.enter("reveal");
		for (const player of this.players.values()) {
			const answer = player.answers[this.index];
			if (answer && answer.choices.join() === correct) {
				answer.ok = true;
				answer.gained = computePoints(question.points, answer.elapsed, question.duration * 1000, this.options.speedBonus);
				player.score += answer.gained;
				player.streak++;
			}
			else {
				player.streak = 0;
			}
		}
	}

	showScores() {
		this.enter("scores");
	}

	finish() {
		this.enter("end");
	}

	/** Nouvelle partie avec les mêmes joueurs, remis à zéro. */
	restart(quiz) {
		const next = new Game(quiz, this.options, this.now);
		next.locked = this.locked;
		next.banned = this.banned;
		next.images = this.images;
		next.nextId = this.nextId;
		for (const { id, token, name, avatar, online } of this.players.values()) {
			next.players.set(token, { id, token, name, avatar, score: 0, streak: 0, online, lostAt: 0, answers: [] });
		}
		return next;
	}

	correctChoices() {
		return this.question.answers.flatMap((answer, index) => (answer.correct ? [index] : []));
	}

	/** Nombre de votes pour chaque réponse de la question en cours. */
	tally() {
		const counts = this.question.answers.map(() => 0);
		for (const player of this.players.values()) {
			player.answers[this.index]?.choices.forEach(choice => counts[choice]++);
		}
		return counts;
	}

	/** Combien ont répondu, parmi ceux qui jouent encore cette question. */
	progress() {
		const players = [...this.players.values()];
		return {
			answered: players.filter(player => player.answers[this.index]).length,
			count: players.filter(player => player.online || player.answers[this.index]).length
		};
	}

	/** Joueurs de la salle d'attente, tels que les autres les voient. */
	crowd() {
		return [...this.players.values()].map(({ id, name, avatar, online }) => ({ id, name, avatar, online }));
	}

	/** Places gagnées ou perdues avec la dernière question. */
	moveOf(player, rank) {
		const before = other => other.score - (other.answers[this.index]?.gained ?? 0);
		return 1 + [...this.players.values()].filter(other => before(other) > before(player)).length - rank;
	}

	/** Classement ; les ex æquo partagent le même rang. */
	ranking() {
		const sorted = [...this.players.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
		let rank = 0;
		return sorted.map((player, position) => {
			if (position === 0 || player.score !== sorted[position - 1].score) {
				rank = position + 1;
			}
			return { player, rank };
		});
	}

	/** Ce qu'un joueur a le droit de voir : jamais la correction avant la fin du temps. */
	viewFor(token, ranking = this.ranking()) {
		const player = this.players.get(token);
		const place = ranking.findIndex(entry => entry.player === player);
		const view = {
			phase: this.phase,
			title: this.title,
			name: player.name,
			avatar: player.avatar,
			score: player.score,
			rank: ranking[place].rank,
			playerCount: ranking.length,
			index: this.index,
			total: this.questions.length
		};
		if (this.options.phonesOnly) {
			Object.assign(view, this.phoneView(player, ranking, place));
		}
		if (this.phase === "lobby" || this.phase === "end") {
			return view;
		}
		const { question } = this;
		const showText = this.options.textOnPhones;
		view.text = showText ? question.text : "";
		view.image = showText && this.images.has(question.image) ? question.image : null;
		view.remaining = Math.max(0, this.deadline - this.now());
		if (this.phase === "ready") {
			view.duration = READY_MS;
			return view;
		}
		const answer = player.answers[this.index];
		view.duration = question.duration * 1000;
		view.multiple = question.multiple;
		view.answers = question.answers.map(item => (showText ? item.text : ""));
		view.choices = answer?.choices ?? null;
		if (this.phase !== "question") {
			view.correct = this.correctChoices();
			view.ok = Boolean(answer?.ok);
			view.gained = answer?.gained ?? 0;
			view.streak = player.streak;
			view.explanation = question.explanation;
			view.ahead = place > 0 ? { name: ranking[place - 1].player.name, gap: ranking[place - 1].player.score - player.score } : null;
		}
		return view;
	}

	/** Ce que le grand écran montrerait, réduit à l'utile pour un téléphone. */
	phoneView(player, ranking, place) {
		const row = ({ player: other, rank }, position) => ({ position, rank, name: other.name, avatar: other.avatar, score: other.score, isMe: other === player });
		const view = { phonesOnly: true };
		if (this.phase === "lobby") {
			view.crowd = this.crowd();
		}
		else if (this.phase === "question" && player.answers[this.index]) {
			view.progress = this.progress();
		}
		else if (this.phase === "reveal") {
			view.found = [...this.players.values()].filter(other => other.answers[this.index]?.ok).length;
			view.present = this.progress().count;
		}
		else if (this.phase === "scores") {
			// Le haut du classement, puis le joueur entre ses deux voisins.
			view.board = ranking.map(row).filter(({ position }) => position < 3 || Math.abs(position - place) <= 1);
			view.move = this.index > 0 ? this.moveOf(player, ranking[place].rank) : 0;
		}
		else if (this.phase === "end") {
			view.board = ranking.map(row);
		}
		return view;
	}

	/** Ce que l'hôte affiche. Les joueurs y sont désignés par un numéro, jamais par leur jeton. */
	hostView() {
		const isPlaying = !["lobby", "end"].includes(this.phase);
		const isOver = !["ready", "question"].includes(this.phase);
		const ranks = new Map(this.ranking().map(({ player, rank }) => [player, rank]));
		const view = {
			phase: this.phase,
			title: this.title,
			index: this.index,
			total: this.questions.length,
			locked: this.locked,
			options: this.options,
			missingImages: this.questions.map(question => question.image).filter(image => image && !this.images.has(image)),
			players: [...this.players.values()].map(player => {
				const answer = isPlaying ? player.answers[this.index] : null;
				return {
					id: player.id,
					name: player.name,
					avatar: player.avatar,
					online: player.online,
					score: player.score,
					rank: ranks.get(player),
					choices: answer?.choices ?? null,
					ok: Boolean(answer?.ok),
					gained: answer?.gained ?? 0
				};
			})
		};
		if (isPlaying) {
			const { question } = this;
			view.remaining = Math.max(0, this.deadline - this.now());
			view.duration = this.phase === "ready" ? READY_MS : question.duration * 1000;
			view.question = {
				text: question.text,
				multiple: question.multiple,
				image: this.images.has(question.image) ? question.image : null,
				explanation: isOver ? question.explanation : "",
				answers: question.answers.map(answer => ({ text: answer.text, correct: isOver && answer.correct }))
			};
		}
		return view;
	}

	/** Résultats au format CSV, lisibles dans un tableur français. */
	toCsv() {
		const cell = value => {
			const text = String(value);
			// Un pseudo commençant par « = » ne doit pas devenir une formule.
			return `"${(/^[=+\-@\t]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
		};
		const header = ["Rang", "Joueur", "Score", ...this.questions.map((question, index) => `Q${index + 1} : ${question.text}`)];
		const rows = this.ranking().map(({ player, rank }) => [
			rank,
			player.name,
			player.score,
			...this.questions.map((question, index) => {
				const answer = player.answers[index];
				return answer ? `${answer.ok ? "✓" : "✗"} ${answer.choices.map(choice => question.answers[choice].text).join(" + ")} (${(answer.elapsed / 1000).toFixed(1).replace(".", ",")} s)` : "";
			})
		]);
		return `\uFEFF${[header, ...rows].map(row => row.map(cell).join(";")).join("\r\n")}`;
	}
}
