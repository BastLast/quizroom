import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Game, cleanName, computePoints } from "../../js/game.js";
import { MAX_PLAYERS } from "../../js/limits.js";
import { parseQuiz } from "../../js/quiz.js";

const quiz = parseQuiz({
	title: "Test",
	questions: [
		{ question: "Un", image: "https://a.fr/i.png", duration: 10, answers: ["a", "b", "c"], correct: 1, explanation: "Parce que." },
		{ question: "Deux", duration: 10, answers: ["a", "b", "c"], correct: [0, 2] }
	]
});
let clock;
let game;

const create = options => new Game(quiz, options, () => clock);
const ask = () => {
	game.nextQuestion();
	game.openAnswers();
};

beforeEach(() => {
	clock = 1000;
	game = create();
	game.join("A", "Ana");
	game.join("B", "Bob");
});

test("nettoie les pseudos", () => {
	assert.equal(cleanName("  Jean \u0000 \u202E Paul  "), "Jean Paul");
	assert.equal(cleanName("x".repeat(50)).length, 20);
	assert.equal(cleanName({}), "");
});

test("les points baissent avec le temps, sauf sans bonus", () => {
	assert.equal(computePoints(1000, 0, 10000, true), 1000);
	assert.equal(computePoints(1000, 5000, 10000, true), 750);
	assert.equal(computePoints(1000, 99999, 10000, true), 500);
	assert.equal(computePoints(1000, 9000, 10000, false), 1000);
});

test("entrée : doublons, verrou, exclusion et reprise", () => {
	assert.equal(game.join("C", "ana").player.name, "ana 2");
	assert.equal(game.join("D", "  ").error, "name");
	game.locked = true;
	assert.equal(game.join("D", "Dan").error, "locked");
	game.players.get("A").online = false;
	assert.equal(game.join("A", "Autre").player.name, "Ana");
	assert.equal(game.players.get("A").online, true);
	game.kick("B");
	assert.equal(game.join("B", "Bob").error, "kicked");
});

test("la salle a une taille maximale", () => {
	for (let i = game.players.size; i < MAX_PLAYERS; i++) {
		game.join(`t${i}`, `j${i}`);
	}
	assert.equal(game.join("trop", "Trop").error, "full");
});

test("refuse les réponses invalides, doublées, trop tôt ou trop tard", () => {
	assert.equal(game.submit("A", [1]), false);
	ask();
	for (const choices of [null, "1", [], [3], [-1], [0.5], ["1"], [0, 1], [0, 0, 0, 0]]) {
		assert.equal(game.submit("A", choices), false, JSON.stringify(choices));
	}
	assert.equal(game.submit("inconnu", [1]), false);
	assert.equal(game.submit("A", [1]), true);
	assert.equal(game.submit("A", [0]), false);
	clock += 10_401;
	assert.equal(game.submit("B", [1]), false);
});

test("corrige, compte les points et les séries", () => {
	ask();
	clock += 5000;
	game.submit("A", [1]);
	game.submit("B", [0]);
	assert.equal(game.everyoneAnswered, true);
	assert.deepEqual(game.tally(), [1, 1, 0]);
	game.closeAnswers();
	assert.equal(game.players.get("A").score, 750);
	assert.equal(game.players.get("B").score, 0);
	ask();
	game.submit("A", [2, 0]);
	game.submit("B", [0]);
	game.closeAnswers();
	assert.equal(game.players.get("A").score, 1750);
	assert.equal(game.players.get("A").streak, 2);
	assert.equal(game.players.get("B").score, 0);
	assert.equal(game.isLast, true);
});

test("un joueur déconnecté ne bloque pas la question", () => {
	ask();
	game.submit("A", [1]);
	assert.equal(game.everyoneAnswered, false);
	game.disconnect("B");
	assert.equal(game.everyoneAnswered, false, "il a le temps de revenir");
	clock += 15_000;
	assert.equal(game.everyoneAnswered, true);
	game.join("B");
	assert.equal(game.everyoneAnswered, false);
	game.disconnect("B", true);
	assert.equal(game.everyoneAnswered, true, "un départ volontaire n'est pas attendu");
});

test("les ex æquo partagent leur rang", () => {
	game.join("C", "Cid");
	game.players.get("C").score = 10;
	assert.deepEqual(game.ranking().map(({ player, rank }) => [player.name, rank]), [["Cid", 1], ["Ana", 2], ["Bob", 2]]);
});

test("la vue d'un joueur ne révèle ni correction ni jeton avant la fin", () => {
	game.nextQuestion();
	assert.equal(game.viewFor("A").answers, undefined);
	game.openAnswers();
	game.submit("B", [1]);
	const view = game.viewFor("A");
	for (const key of ["correct", "ok", "explanation", "gained", "ahead"]) {
		assert.ok(!(key in view), key);
	}
	assert.equal(view.choices, null);
	assert.deepEqual(view.answers, ["a", "b", "c"]);
	game.closeAnswers();
	assert.deepEqual(game.viewFor("A").correct, [1]);
	assert.equal(game.viewFor("A").ahead.name, "Bob");
	assert.ok(!JSON.stringify(game.viewFor("A")).includes("token"));
});

test("sans texte sur les téléphones, rien ne fuite", () => {
	game = create({ textOnPhones: false });
	game.join("A", "Ana");
	ask();
	const view = game.viewFor("A");
	assert.equal(view.text, "");
	assert.equal(view.image, null);
	assert.deepEqual(view.answers, ["", "", ""]);
});

test("rejouer garde les joueurs, remet les scores à zéro et garde les exclus", () => {
	ask();
	game.submit("A", [1]);
	game.closeAnswers();
	game.join("C", "Cid");
	game.kick("C");
	game.finish();
	const next = game.restart(quiz);
	assert.equal(next.phase, "lobby");
	assert.deepEqual([...next.players.values()].map(player => [player.name, player.score]), [["Ana", 0], ["Bob", 0]]);
	assert.equal(next.join("C", "Cid").error, "kicked");
});

test("le CSV échappe guillemets et formules", () => {
	game.join("C", "=1+1");
	game.join("D", 'a"b');
	ask();
	game.submit("A", [1]);
	game.closeAnswers();
	const csv = game.toCsv();
	assert.ok(csv.startsWith("\uFEFF\"Rang\";"));
	assert.ok(csv.includes("\"'=1+1\""));
	assert.ok(csv.includes('"a""b"'));
	assert.ok(csv.includes('"✓ b (0,0 s)"'));
});

test("l'état enregistré suffit à reprendre la partie", () => {
	game.images.add("img0");
	ask();
	clock += 1000;
	game.submit("A", [1]);
	game.kick("B");
	const saved = JSON.parse(JSON.stringify(game.snapshot()));
	const back = Game.restore("Test", game.questions, saved, () => clock);
	assert.equal(back.phase, "question");
	assert.equal(back.join("B", "Bob").error, "kicked");
	assert.equal(back.players.get("A").online, false);
	back.join("A");
	back.closeAnswers();
	assert.equal(back.players.get("A").score, 950);
	assert.deepEqual(back.snapshot().images, ["img0"]);
});

test("prochaine étape automatique : chrono, attente d'un joueur coupé, enchaînement", () => {
	assert.equal(game.nextEventAt(), null);
	game.advance();
	assert.equal(game.nextEventAt(), clock + 4000);
	game.advance();
	const end = game.deadline + 400;
	assert.equal(game.nextEventAt(), end);
	game.disconnect("B");
	assert.equal(game.nextEventAt(), end, "Ana n'a pas encore répondu");
	game.deadline += 60_000;
	game.submit("A", [1]);
	assert.equal(game.nextEventAt(), clock + 15_000, "Bob a quinze secondes pour revenir");
	game.advance();
	assert.equal(game.phase, "reveal");
	assert.equal(game.nextEventAt(), null);
	game.options.autoAdvance = true;
	assert.equal(game.nextEventAt(), clock + 8000);
	for (const phase of ["scores", "ready", "question", "reveal", "end"]) {
		game.advance();
		assert.equal(game.phase, phase);
	}
	assert.equal(game.nextEventAt(), null);
});

test("la vue de l'hôte cache les jetons, et la correction jusqu'à la fin", () => {
	game = create();
	game.join("jeton-secret", "Ana");
	ask();
	game.submit("jeton-secret", [1]);
	const view = game.hostView();
	assert.deepEqual(view.players[0].choices, [1]);
	assert.ok(view.question.answers.every(answer => answer.correct === false));
	assert.equal(view.question.explanation, "");
	game.closeAnswers();
	assert.equal(game.hostView().question.answers[1].correct, true);
	assert.ok(!JSON.stringify([view, game.hostView()]).includes("jeton-secret"));
});

const startPhones = names => {
	game = create({ phonesOnly: true, textOnPhones: false, hideChoices: true, speedBonus: false });
	names.forEach(name => game.join(name, name));
};

test("sans grand écran, les questions s'affichent toujours sur les téléphones", () => {
	startPhones(["A"]);
	assert.equal(game.options.textOnPhones, true);
	assert.equal(game.options.hideChoices, false);
	assert.deepEqual(game.viewFor("A").crowd, [{ id: 1, name: "A", avatar: game.players.get("A").avatar, online: true }]);
});

test("sans grand écran, ni correction, ni jeton, ni choix des autres avant la fin", () => {
	startPhones(["jeton-a", "jeton-b", "jeton-c"]);
	game.nextQuestion();
	assert.equal("progress" in game.viewFor("jeton-a"), false);
	game.openAnswers();
	game.submit("jeton-b", [1]);
	assert.equal("progress" in game.viewFor("jeton-a"), false);
	assert.deepEqual(game.viewFor("jeton-b").progress, { answered: 1, count: 3 });
	for (const token of game.players.keys()) {
		const { text, answers, choices, ...view } = game.viewFor(token);
		assert.doesNotMatch(JSON.stringify(view), /"token"|"correct"|"found"|"board"|Parce que|"ok"/);
		assert.deepEqual(choices, token === "jeton-b" ? [1] : null);
	}
	game.closeAnswers();
	assert.equal(game.viewFor("jeton-a").found, 1);
	assert.equal(game.viewFor("jeton-a").present, 3);
	assert.equal("board" in game.viewFor("jeton-a"), false);
});

test("un joueur parti ne fausse pas le décompte", () => {
	startPhones(["A", "B", "C"]);
	ask();
	game.submit("A", [1]);
	game.disconnect("C", true);
	assert.deepEqual(game.progress(), { answered: 1, count: 2 });
	game.disconnect("A", true);
	assert.deepEqual(game.progress(), { answered: 1, count: 2 });
});

test("classement réduit : le haut, puis le joueur entre ses voisins, sans doublon", () => {
	startPhones([..."ABCDEFGH"]);
	ask();
	game.closeAnswers();
	[..."ABCDEFGH"].forEach((token, index) => {
		game.players.get(token).score = 800 - index * 100;
	});
	game.showScores();
	const places = token => game.viewFor(token).board.map(row => row.position + 1);
	assert.deepEqual(places("A"), [1, 2, 3]);
	assert.deepEqual(places("C"), [1, 2, 3, 4]);
	assert.deepEqual(places("F"), [1, 2, 3, 5, 6, 7]);
	assert.deepEqual(places("H"), [1, 2, 3, 7, 8]);
	assert.deepEqual(game.viewFor("F").board.filter(row => row.isMe).map(row => row.name), ["F"]);
	assert.doesNotMatch(JSON.stringify(game.viewFor("F")), /token/);
	game.finish();
	assert.equal(game.viewFor("F").board.length, 8);
});

test("évolution de place, à partir de la deuxième question", () => {
	startPhones(["A", "B", "C"]);
	ask();
	game.submit("A", [1]);
	game.closeAnswers();
	game.showScores();
	assert.equal(game.viewFor("B").move, 0);
	ask();
	game.submit("B", [0, 2]);
	game.submit("C", [0, 2]);
	game.closeAnswers();
	game.showScores();
	// Trois ex æquo : personne ne recule, les deux derniers rejoignent la tête.
	assert.deepEqual(["A", "B", "C"].map(token => game.viewFor(token).move), [0, 1, 1]);
});

test("avec un grand écran, la vue des joueurs ne contient rien de plus", () => {
	for (const step of ["nextQuestion", "openAnswers", "closeAnswers", "showScores", "finish"]) {
		game[step]();
		const keys = Object.keys(game.viewFor("A"));
		assert.deepEqual(keys.filter(key => ["phonesOnly", "crowd", "progress", "found", "present", "board", "move"].includes(key)), []);
	}
});
