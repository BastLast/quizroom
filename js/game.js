// Règles de la partie. L'hôte est la seule autorité : il chronomètre, corrige et compte les points.

import { shuffled } from "./quiz.js";

export const READY_MS = 4000;
export const MAX_NAME_LENGTH = 20;
export const MAX_PLAYERS = 100;
// Un joueur coupé a ce délai pour revenir avant que la question se ferme sans lui.
export const RETURN_MS = 10000;

// Une réponse partie juste avant la fin a le temps d'arriver.
const GRACE_MS = 400;

export const DEFAULT_OPTIONS = {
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
	join(token, rawName) {
		if (this.banned.has(token)) {
			return { error: "kicked" };
		}
		const known = this.players.get(token);
		if (known) {
			known.online = true;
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
		const player = { token, name: this.uniqueName(name), score: 0, streak: 0, online: true, lostAt: 0, answers: [] };
		this.players.set(token, player);
		return { player };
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

	nextQuestion() {
		this.index++;
		this.phase = "ready";
		this.deadline = this.now() + READY_MS;
	}

	openAnswers() {
		this.phase = "question";
		this.startedAt = this.now();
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
		this.phase = "reveal";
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
		this.phase = "scores";
	}

	finish() {
		this.phase = "end";
	}

	/** Nouvelle partie avec les mêmes joueurs, remis à zéro. */
	restart(quiz) {
		const next = new Game(quiz, this.options, this.now);
		next.locked = this.locked;
		next.banned = this.banned;
		for (const { token, name, online } of this.players.values()) {
			next.players.set(token, { token, name, score: 0, streak: 0, online, lostAt: 0, answers: [] });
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

	get answeredCount() {
		return [...this.players.values()].filter(player => player.answers[this.index]).length;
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
			score: player.score,
			rank: ranking[place].rank,
			playerCount: ranking.length,
			index: this.index,
			total: this.questions.length
		};
		if (this.phase === "lobby" || this.phase === "end") {
			return view;
		}
		const { question } = this;
		const showText = this.options.textOnPhones;
		view.text = showText ? question.text : "";
		view.hasImage = showText && Boolean(question.image);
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
