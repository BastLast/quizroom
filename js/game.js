// Règles de la partie, sans réseau ni stockage. Le serveur est la seule autorité : il chronomètre, corrige et compte les points.

import { cleanAvatar, randomAvatar } from "./avatar.js";
import { MAX_NAME_LENGTH, MAX_PLAYERS } from "./limits.js";
import { IMAGE_FIELDS, NONE_TEXT, shuffled } from "./quiz.js";

export const READY_MS = 4000;
// Un joueur coupé a ce délai pour revenir avant que la question se ferme sans lui.
export const RETURN_MS = 15000;

const AUTO_REVEAL_MS = 8000;
const AUTO_SCORES_MS = 6000;
// L'enchaînement automatique attend l'animateur qui corrige, mais pas indéfiniment s'il disparaît.
export const HOLD_MS = 120000;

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

/**
 * Dit si un choix est bon. À réponses multiples, il faut l'ensemble exact ;
 * sinon, chacune des bonnes réponses compte juste.
 */
function rightChoices({ multiple, answers }) {
	const right = answers.flatMap((answer, index) => (answer.correct ? [index] : []));
	return multiple ? choices => choices.join() === right.join() : ([choice]) => right.includes(choice);
}

/** « Aucune bonne réponse » contredit toutes les autres : ce choix ne se mélange pas. */
const isContradictory = ({ answers }, choices) => choices.length > 1 && choices.some(choice => answers[choice].isNone);

/** Signale au navigateur le choix « Aucune bonne réponse », à dessiner à part. */
const markNone = answer => (answer.isNone ? { isNone: true } : {});

/** Une ligne du classement, telle que `me` la voit. */
const rankingRow = me => ({ player, rank }, position) => ({ position, rank, name: player.name, avatar: player.avatar, score: player.score, isMe: player === me });

export class Game {
	constructor(quiz, options = {}, now = Date.now) {
		this.options = { ...DEFAULT_OPTIONS, ...options };
		if (this.options.phonesOnly) {
			this.options.textOnPhones = true;
			this.options.hideChoices = false;
		}
		this.now = now;
		this.title = quiz.title;
		// La place d'origine permet de reporter une correction dans le quiz, même mélangé.
		const questions = quiz.questions.map((question, source) => {
			const answers = question.answers.map((answer, place) => ({ ...answer, source: place }));
			const ordered = this.options.shuffleAnswers ? shuffled(answers) : answers;
			// Présent partout et toujours en dernier : sa présence ne dit rien de la solution.
			const none = quiz.offerNone ? [{ text: NONE_TEXT, correct: !answers.some(answer => answer.correct), isNone: true }] : [];
			return { ...question, source, answers: [...ordered, ...none] };
		});
		this.questions = this.options.shuffleQuestions ? shuffled(questions) : questions;
		this.phase = "lobby";
		this.index = -1;
		this.deadline = 0;
		this.startedAt = 0;
		this.enteredAt = 0;
		this.heldUntil = 0;
		// Change à chaque correction après coup, pour redessiner une étape déjà affichée.
		this.revision = 0;
		this.nextId = 1;
		// Images déjà reçues : une image absente n'est pas annoncée aux joueurs.
		this.images = new Set();
		this.locked = false;
		// Partie arrêtée avant la correction : la question en cours ne compte pas.
		this.cutShort = false;
		// Les joueurs découvrent les récompenses quand l'animateur les a annoncées.
		this.areAwardsShared = false;
		// Avec un grand écran, chaque téléphone ne montre que sa place tant que l'animateur n'a pas partagé le classement.
		this.isRankingShared = false;
		this.players = new Map();
		this.banned = new Set();
	}

	get question() {
		return this.questions[this.index];
	}

	/** Photo d'après, une fois la correction donnée et si la salle l'a reçue. Avant, aucun joueur ne doit savoir qu'elle existe. */
	get revealImage() {
		const id = ["reveal", "scores"].includes(this.phase) ? this.question.revealImage : null;
		return this.images.has(id) ? id : null;
	}

	/** Image de l'étape en cours, ou null. */
	get shownImage() {
		return this.revealImage ?? (this.images.has(this.question.image) ? this.question.image : null);
	}

	/** Identifiants de toutes les images du quiz. */
	get imageIds() {
		return this.questions.flatMap(question => IMAGE_FIELDS.map(({ key }) => question[key])).filter(Boolean);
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
		const player = { id: this.nextId++, token, name: this.uniqueName(name), avatar: cleanAvatar(avatar) ?? randomAvatar(), score: 0, streak: 0, online: true, lostAt: 0, since: this.firstQuestion(), answers: [] };
		this.players.set(token, player);
		return { player };
	}

	/** Première question à laquelle un joueur qui arrive maintenant peut répondre. */
	firstQuestion() {
		return ["ready", "question"].includes(this.phase) ? this.index : this.index + 1;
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
		this.heldUntil = 0;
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
			return Math.max(this.enteredAt + AUTO_REVEAL_MS, this.heldUntil);
		}
		if (this.options.autoAdvance && this.phase === "scores") {
			return Math.max(this.enteredAt + AUTO_SCORES_MS, this.heldUntil);
		}
		return null;
	}

	/** État à enregistrer, sans les questions qui ne changent pas pendant la partie. */
	snapshot() {
		const { phase, index, deadline, startedAt, enteredAt, heldUntil, revision, nextId, locked, cutShort, areAwardsShared, isRankingShared, options } = this;
		return {
			phase, index, deadline, startedAt, enteredAt, heldUntil, revision, nextId, locked, cutShort, areAwardsShared, isRankingShared, options,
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
		// Un joueur absent verra encore à son retour ce qui a changé son score.
		for (const player of this.players.values()) {
			if (player.online) {
				delete player.fixes;
			}
		}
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
		if (unique.some(choice => !Number.isInteger(choice) || choice < 0 || choice >= count) || (!this.question.multiple && unique.length > 1) || isContradictory(this.question, unique)) {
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
		this.enter("reveal");
		this.grade();
	}

	/** Recompte toute la partie depuis les réponses enregistrées. */
	grade() {
		const questions = this.questions.slice(0, this.playedCount).map(question => ({ ...question, isRight: rightChoices(question) }));
		for (const player of this.players.values()) {
			player.score = 0;
			player.streak = 0;
			questions.forEach(({ isRight, isVoid, points, duration }, index) => {
				const answer = player.answers[index];
				if (isVoid) {
					// Comme si elle n'avait pas été posée : la série en cours continue.
					Object.assign(answer ?? {}, { ok: false, gained: 0 });
					return;
				}
				const ok = Boolean(answer) && isRight(answer.choices);
				player.streak = ok ? player.streak + 1 : 0;
				if (answer) {
					answer.ok = ok;
					answer.gained = ok ? computePoints(points, answer.elapsed, duration * 1000, this.options.speedBonus) : 0;
					player.score += answer.gained;
				}
			});
		}
	}

	// --- Correction après coup

	/** Jamais pendant une question : personne n'est dérangé en pleine réponse. */
	get canFix() {
		return ["reveal", "scores", "end"].includes(this.phase);
	}

	/** Une question annulée garde ses réponses : seules celles d'une correction sont vérifiées. */
	isFixable(index, correct, isVoid) {
		if (!this.canFix || !Number.isInteger(index) || index < 0 || index >= this.playedCount) {
			return false;
		}
		const count = this.questions[index].answers.length;
		return isVoid || (Array.isArray(correct) && correct.length > 0 && correct.length <= count && new Set(correct).size === correct.length
			&& correct.every(choice => Number.isInteger(choice) && choice >= 0 && choice < count)
			&& !isContradictory(this.questions[index], correct));
	}

	/** Combien de joueurs gagneraient ou perdraient des points, ou null si la demande n'est pas valable. */
	previewFix(index, correct, isVoid = false) {
		if (!this.isFixable(index, correct, isVoid)) {
			return null;
		}
		const question = this.questions[index];
		const isRight = isVoid ? () => false : rightChoices({ ...question, answers: question.answers.map((_, choice) => ({ correct: correct.includes(choice) })) });
		const answers = [...this.players.values()].map(player => player.answers[index]).filter(answer => answer && question.points > 0);
		return {
			up: answers.filter(answer => !answer.ok && isRight(answer.choices)).length,
			down: answers.filter(answer => answer.ok && !isRight(answer.choices)).length
		};
	}

	/** Change les bonnes réponses d'une question jouée, l'annule ou la rétablit, puis recompte tout. Renvoie false si rien ne change. */
	fix(index, correct, isVoid = false) {
		if (!this.isFixable(index, correct, isVoid)) {
			return false;
		}
		const question = this.questions[index];
		if (isVoid === Boolean(question.isVoid) && (isVoid || question.answers.every((answer, choice) => answer.correct === correct.includes(choice)))) {
			return false;
		}
		const before = new Map([...this.players.values()].map(player => [player, player.score]));
		if (isVoid) {
			question.isVoid = true;
		}
		else {
			delete question.isVoid;
			question.answers.forEach((answer, choice) => {
				answer.correct = correct.includes(choice);
			});
		}
		this.grade();
		this.revision++;
		for (const [player, score] of before) {
			const change = player.score - score;
			if (change !== 0) {
				const { [index]: earlier = 0, ...others } = player.fixes ?? {};
				// Un absent n'a pas vu la correction précédente : on lui dira le total.
				const told = change + (player.online ? 0 : earlier);
				player.fixes = told === 0 ? others : { ...others, [index]: told };
			}
		}
		return true;
	}

	/** Questions que l'animateur peut corriger, avec le nombre de votes de chaque réponse. */
	fixable() {
		return this.canFix ? this.questions.slice(0, this.playedCount).map(({ text, multiple, answers, isVoid }, index) => ({
			text,
			multiple,
			isVoid: Boolean(isVoid),
			answers: answers.map((answer, choice) => ({ text: answer.text, correct: answer.correct, votes: this.tally(index)[choice], ...markNone(answer) }))
		})) : [];
	}

	/** Une question telle qu'elle était écrite dans le quiz, pour y reporter sa correction. */
	original(index) {
		const { source = this.options.shuffleQuestions ? undefined : index, text, answers } = this.questions[index];
		return {
			source,
			text,
			answers: answers.filter(answer => !answer.isNone).toSorted((a, b) => (a.source ?? 0) - (b.source ?? 0)).map(answer => ({ text: answer.text, correct: answer.correct }))
		};
	}

	/** Suspend l'enchaînement automatique, ou le relance avec un délai entier. */
	hold(isHeld) {
		if (!this.options.autoAdvance || !["reveal", "scores"].includes(this.phase) || (!isHeld && this.heldUntil === 0)) {
			return false;
		}
		this.heldUntil = isHeld ? this.now() + HOLD_MS : 0;
		if (!isHeld) {
			this.enteredAt = this.now();
		}
		return true;
	}

	showScores() {
		this.enter("scores");
	}

	/** Questions menées jusqu'à la correction. */
	get playedCount() {
		return this.index + (this.cutShort ? 0 : 1);
	}

	finish() {
		this.cutShort = ["ready", "question"].includes(this.phase);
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
			next.players.set(token, { id, token, name, avatar, score: 0, streak: 0, online, lostAt: 0, since: 0, answers: [] });
		}
		return next;
	}

	correctChoices() {
		return this.question.answers.flatMap((answer, index) => (answer.correct ? [index] : []));
	}

	/** Nombre de votes pour chaque réponse d'une question. */
	tally(index = this.index) {
		const counts = this.questions[index].answers.map(() => 0);
		for (const player of this.players.values()) {
			player.answers[index]?.choices.forEach(choice => counts[choice]++);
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
		if (this.phase === "end" && (this.options.phonesOnly || this.isRankingShared)) {
			view.board = ranking.map(rankingRow(player));
			view.isRankingShared = this.isRankingShared;
		}
		const fixes = Object.entries(player.fixes ?? {});
		if (this.canFix && fixes.length > 0) {
			view.fixes = fixes.map(([index, change]) => ({ number: Number(index) + 1, change, ...(this.questions[index].isVoid ? { isVoid: true } : {}) }));
		}
		if (this.phase === "lobby" || this.phase === "end") {
			return view;
		}
		const { question } = this;
		const showText = this.options.textOnPhones;
		view.text = showText ? question.text : "";
		view.image = showText ? this.shownImage : null;
		if (showText && this.revealImage) {
			view.isRevealImage = true;
		}
		view.remaining = Math.max(0, this.deadline - this.now());
		if (this.phase === "ready") {
			view.duration = READY_MS;
			return view;
		}
		const answer = player.answers[this.index];
		view.duration = question.duration * 1000;
		view.multiple = question.multiple;
		view.answers = question.answers.map(item => (showText || item.isNone ? item.text : ""));
		if (question.answers.at(-1).isNone) {
			view.offersNone = true;
		}
		view.choices = answer?.choices ?? null;
		if (this.phase !== "question") {
			view.isVoid = Boolean(question.isVoid);
			view.correct = question.isVoid ? [] : this.correctChoices();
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
			view.board = ranking.map(rankingRow(player)).filter(({ position }) => position < 3 || Math.abs(position - place) <= 1);
			view.move = this.index > 0 ? this.moveOf(player, ranking[place].rank) : 0;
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
			revision: this.revision,
			isRankingShared: this.isRankingShared,
			options: this.options,
			missingImages: this.imageIds.filter(id => !this.images.has(id)),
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
				isVoid: Boolean(question.isVoid),
				image: this.shownImage,
				isRevealImage: this.revealImage !== null,
				explanation: isOver ? question.explanation : "",
				answers: question.answers.map(answer => ({ text: answer.text, correct: isOver && answer.correct, ...markNone(answer) }))
			};
		}
		return view;
	}
}
