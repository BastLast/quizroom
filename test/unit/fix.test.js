import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Game, HOLD_MS } from "../../js/game.js";
import { applyCorrection, parseQuiz } from "../../js/quiz.js";
import { buildReport, reportToCsv } from "../../js/report.js";

const source = {
	title: "Correction",
	questions: [
		{ question: "Un", duration: 10, answers: ["a", "b", "c"], correct: 0 },
		{ question: "Deux", duration: 10, answers: ["a", "b", "c"], correct: [0, 2] },
		{ question: "Trois", duration: 10, answers: ["a", "b", "c"], correct: 1 },
		{ question: "Quatre", duration: 10, answers: ["a", "b"], correct: 0 }
	]
};
const ANSWERS = [
	{ A: [[0], 1000], B: [[1], 2000], C: [[1], 5000] },
	{ A: [[0, 2], 3000], B: [[0], 1000] },
	{ A: [[1], 500], B: [[1], 9000], C: [[2], 700] }
];
let clock;
let game;

function start(quiz = parseQuiz(source), options = {}) {
	clock = 1000;
	game = new Game(quiz, options, () => clock);
	["A", "B", "C"].forEach(token => game.join(token, `Joueur ${token}`, "000000"));
}

function play(answers) {
	game.nextQuestion();
	game.openAnswers();
	const begin = clock;
	for (const [token, [choices, elapsed]] of Object.entries(answers)) {
		clock = begin + elapsed;
		assert.ok(game.submit(token, choices));
	}
	clock = begin + 10000;
	game.closeAnswers();
}
const scores = () => [...game.players.values()].map(player => player.score);
const state = () => {
	const { revision, ...kept } = game.snapshot();
	return structuredClone({ ...kept, questions: game.questions, players: kept.players.map(({ fixes, ...player }) => player) });
};

beforeEach(() => {
	start();
	ANSWERS.forEach(play);
});

test("corriger donne la même partie que si le quiz avait été juste dès le départ", () => {
	assert.ok(game.fix(0, [1]));
	assert.ok(game.fix(1, [0]));
	const corrected = { state: state(), csv: reportToCsv(buildReport(game)), report: buildReport(game) };
	const right = parseQuiz(source);
	right.questions[0].answers.forEach((answer, index) => {
		answer.correct = index === 1;
	});
	right.questions[1].answers.forEach((answer, index) => {
		answer.correct = index === 0;
	});
	start(right);
	ANSWERS.forEach(play);
	assert.deepEqual(corrected, { state: state(), csv: reportToCsv(buildReport(game)), report: buildReport(game) });
	assert.equal(game.players.get("B").streak, 3);
});

test("corriger puis revenir en arrière redonne exactement l'état initial", () => {
	const before = state();
	assert.ok(game.fix(0, [1, 2]));
	assert.notDeepEqual(state(), before);
	assert.ok(game.fix(0, [0]));
	assert.deepEqual(state(), before);
});

test("réponse unique : chaque bonne réponse compte ; réponses multiples : l'ensemble exact", () => {
	game.fix(0, [1, 0]);
	assert.deepEqual([...game.players.values()].map(player => player.answers[0].ok), [true, true, true]);
	game.fix(1, [0]);
	assert.deepEqual([...game.players.values()].map(player => Boolean(player.answers[1]?.ok)), [false, true, false]);
});

test("l'aperçu annonce exactement l'effet de la correction, sans rien changer", () => {
	const before = state();
	assert.deepEqual(game.previewFix(0, [1]), { up: 2, down: 1 });
	assert.deepEqual(state(), before);
	const initial = scores();
	game.fix(0, [1]);
	const changes = scores().map((score, index) => Math.sign(score - initial[index]));
	assert.deepEqual(changes, [-1, 1, 1]);
});

test("refuse une correction invalide, inutile, ou hors des étapes prévues", () => {
	for (const [index, correct] of [[0, []], [0, [3]], [0, [-1]], [0, [0.5]], [0, ["1"]], [0, [1, 1]], [0, "1"], [0, null], [3, [1]], [-1, [0]], ["0", [1]], [undefined, [1]], [99, [0]]]) {
		assert.equal(game.fix(index, correct), false, JSON.stringify([index, correct]));
		assert.equal(game.previewFix(index, correct), null);
	}
	assert.equal(game.fix(0, [0]), false);
	assert.equal(game.fixable().length, 3);
	game.showScores();
	assert.ok(game.fix(0, [1]));
	game.nextQuestion();
	assert.equal(game.fix(0, [0]), false);
	assert.deepEqual(game.fixable(), []);
	game.openAnswers();
	assert.equal(game.fix(0, [0]), false);
	game.submit("A", [0]);
	// Arrêtée en pleine question : elle ne compte pas et ne se corrige pas.
	game.finish();
	assert.equal(game.fix(3, [1]), false);
	assert.ok(game.fix(0, [0]));
	assert.equal(game.players.get("A").answers[3].gained, 0);
});

test("les joueurs concernés, et eux seuls, apprennent ce qui change", () => {
	game.fix(2, [2]);
	const change = token => game.viewFor(token).fixes;
	assert.deepEqual(change("A"), [{ number: 3, change: -975 }]);
	assert.deepEqual(change("C"), [{ number: 3, change: 965 }]);
	game.fix(1, [0]);
	assert.deepEqual(change("C"), [{ number: 3, change: 965 }]);
	assert.deepEqual(change("B").map(({ number }) => number), [2, 3]);
	game.nextQuestion();
	assert.equal(change("A"), undefined);
	game.openAnswers();
	game.closeAnswers();
	assert.equal(change("A"), undefined);
});

test("un absent apprend à son retour le total, même après la question suivante", () => {
	game.disconnect("A");
	game.fix(2, [2]);
	game.fix(2, [0]);
	assert.deepEqual(game.players.get("A").fixes, { 2: -975 });
	game.nextQuestion();
	game.join("A");
	assert.equal(game.viewFor("A").fixes, undefined);
	game.openAnswers();
	game.closeAnswers();
	assert.deepEqual(game.viewFor("A").fixes, [{ number: 3, change: -975 }]);
	game.disconnect("C");
	game.fix(2, [2]);
	game.fix(2, [0]);
	assert.deepEqual(game.players.get("C").fixes, {});
	assert.equal(game.viewFor("C").fixes, undefined);
});

test("la correction atteint le quiz d'origine, même mélangé, et « Rejouer » la garde", () => {
	for (let round = 0; round < 20; round++) {
		const quiz = parseQuiz(source);
		start(quiz, { shuffleQuestions: true, shuffleAnswers: true });
		play({ A: [[0], 1000] });
		const { text } = game.question;
		const choice = game.question.answers.findIndex(answer => !answer.correct);
		const expected = game.question.answers[choice].text;
		game.fix(0, [choice]);
		assert.ok(applyCorrection(quiz, game.original(0)));
		const right = game.restart(quiz).questions.find(question => question.text === text).answers.filter(answer => answer.correct);
		assert.deepEqual(right.map(answer => answer.text), [expected]);
	}
});

test("report dans un brouillon : retrouvé s'il a bougé, jamais en cas de doute", () => {
	const fix = { source: 0, text: "Un", answers: [{ text: "a", correct: false }, { text: "b", correct: true }, { text: "c", correct: false }] };
	const right = question => question.answers.flatMap(answer => (answer.correct ? [answer.text] : []));
	const moved = parseQuiz(source);
	moved.questions.reverse();
	moved.questions.at(-1).answers.reverse();
	assert.ok(applyCorrection(moved, fix));
	assert.deepEqual(right(moved.questions.at(-1)), ["b"]);
	const twins = parseQuiz({ questions: [source.questions[1], source.questions[0], source.questions[0]] });
	const before = structuredClone(twins);
	assert.equal(applyCorrection(twins, fix), false);
	assert.equal(applyCorrection(twins, { ...fix, text: "Autre" }), false);
	assert.equal(applyCorrection(twins, { ...fix, answers: fix.answers.slice(1) }), false);
	assert.deepEqual(twins, before);
});

test("l'enchaînement automatique attend la correction, puis repart avec un délai entier", () => {
	start(parseQuiz(source), { autoAdvance: true });
	play(ANSWERS[0]);
	const normal = game.nextEventAt() - clock;
	assert.ok(game.hold(true));
	assert.equal(game.nextEventAt(), clock + HOLD_MS);
	clock += 60000;
	assert.ok(game.hold(false));
	assert.equal(game.nextEventAt(), clock + normal);
	assert.equal(game.hold(false), false);
	game.hold(true);
	game.nextQuestion();
	assert.equal(game.heldUntil, 0);
	assert.equal(game.hold(true), false);
});

test("une salle ouverte avant cette version se corrige aussi", () => {
	const { heldUntil, revision, ...old } = structuredClone(game.snapshot());
	const questions = structuredClone(game.questions).map(({ source: _, answers, ...question }) => ({ ...question, answers: answers.map(({ text, correct }) => ({ text, correct })) }));
	const restored = Game.restore("Correction", questions, old, () => clock);
	assert.equal(restored.nextEventAt(), null);
	assert.ok(restored.fix(0, [1]));
	assert.equal(restored.revision, 1);
	const quiz = parseQuiz(source);
	assert.ok(applyCorrection(quiz, restored.original(0)));
	assert.ok(quiz.questions[0].answers[1].correct);
});

test("annuler donne les mêmes scores et le même bilan que si la question n'avait pas existé", () => {
	assert.deepEqual(game.previewFix(1, null, true), { up: 0, down: 1 });
	assert.ok(game.fix(1, null, true));
	assert.equal(game.fix(1, null, true), false);
	const voided = { scores: scores(), streaks: [...game.players.values()].map(player => player.streak), report: buildReport(game) };
	const without = parseQuiz(source);
	without.questions.splice(1, 1);
	start(without);
	[ANSWERS[0], ANSWERS[2]].forEach(play);
	const expected = buildReport(game);
	assert.deepEqual(voided.scores, scores());
	assert.deepEqual(voided.streaks, [...game.players.values()].map(player => player.streak));
	assert.deepEqual(voided.report.summary, expected.summary);
	const figures = ({ results, ...player }) => player;
	assert.deepEqual(voided.report.players.map(figures), expected.players.map(figures));
	assert.deepEqual(voided.report.awards.map(({ title, winners }) => [title, winners]), expected.awards.map(({ title, winners }) => [title, winners]));
	assert.deepEqual(voided.report.players.map(player => player.results[1].state), ["void", "void", "void"]);
});

test("rétablir une question annulée redonne exactement les scores d'avant, et peut la corriger au passage", () => {
	const before = scores();
	game.fix(1, null, true);
	assert.match(reportToCsv(buildReport(game)), /Deux \(annulée\)/);
	assert.ok(game.fix(1, [0, 2]));
	assert.deepEqual(scores(), before);
	game.fix(1, null, true);
	const { up, down } = game.previewFix(1, [0]);
	assert.deepEqual({ up, down }, { up: 1, down: 0 });
	assert.ok(game.fix(1, [0]));
});

test("toutes les questions annulées : le bilan reste ouvert pour les rétablir", () => {
	[0, 1, 2].forEach(index => assert.ok(game.fix(index, null, true)));
	assert.deepEqual(scores(), [0, 0, 0]);
	const report = buildReport(game);
	assert.equal(report.players.length, 3);
	assert.deepEqual([report.summary.questions, report.summary.participation, report.awards.length], [0, null, 0]);
	assert.equal(game.fix(3, null, true), false);
});
