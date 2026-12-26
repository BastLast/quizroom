import assert from "node:assert/strict";
import { test } from "node:test";
import { Game } from "../../js/game.js";
import { applyCorrection, findProblems, NONE_TEXT, parseQuiz, serializeQuiz } from "../../js/quiz.js";
import { buildPlayerReport, buildReport, reportToCsv } from "../../js/report.js";

const question = (extra = {}) => ({ question: "Un", duration: 10, answers: ["a", "b", "c"], ...extra });
const quizOf = (questions, offerNone = true) => parseQuiz({ title: "Test", offerNone, questions });

function start(quiz, options = {}) {
	const clock = { now: 1000 };
	const game = new Game(quiz, { speedBonus: false, ...options }, () => clock.now);
	["A", "B", "C"].forEach(token => game.join(token, `J${token}`, "000000"));
	return game;
}

function play(game, answers) {
	game.nextQuestion();
	game.openAnswers();
	for (const [token, choices] of Object.entries(answers)) {
		assert.ok(game.submit(token, choices), `${token} répond`);
	}
	game.closeAnswers();
}

const scores = game => ["A", "B", "C"].map(token => game.players.get(token).score);

test("sans l'option, une question sans bonne réponse est refusée et l'option est citée", () => {
	const problems = findProblems(quizOf([question()], false));
	assert.equal(problems.length, 1);
	assert.match(problems[0], /Question 1 .*Toujours proposer/);
	assert.deepEqual(findProblems(quizOf([question()])), []);
});

test("l'option voyage dans le JSON, et n'y apparaît que si elle est active", () => {
	const quiz = quizOf([question()]);
	assert.deepEqual(parseQuiz(serializeQuiz(quiz)), quiz);
	assert.ok(!("offerNone" in serializeQuiz(quizOf([question({ correct: 0 })], false))));
	assert.equal(parseQuiz({ offerNone: "oui", questions: [question()] }).offerNone, false);
	assert.equal(parseQuiz([question()]).offerNone, false);
});

test("sans l'option, rien n'est ajouté aux réponses ni aux vues", () => {
	const game = start(quizOf([question({ correct: 0 })], false));
	play(game, { A: [0] });
	assert.equal(game.question.answers.length, 3);
	assert.ok(!/isNone|offersNone/.test(JSON.stringify([game.viewFor("A"), game.hostView(), game.fixable(), buildReport(game)])));
});

test("le choix est ajouté partout, en dernier même mélangé, et son texte reste visible", () => {
	for (let round = 0; round < 20; round++) {
		const game = start(quizOf([question(), question({ correct: 1 })]), { shuffleAnswers: true, shuffleQuestions: true, textOnPhones: false });
		game.nextQuestion();
		game.openAnswers();
		assert.deepEqual(game.viewFor("A").answers, ["", "", "", NONE_TEXT]);
		assert.ok(game.questions.every(({ answers }) => answers.at(-1).isNone && answers.filter(answer => answer.isNone).length === 1));
	}
});

test("avant la correction, aucune vue ne trahit une question sans bonne réponse", () => {
	const views = [[], 1].map(correct => {
		const game = start(quizOf([question({ correct })]), { phonesOnly: true });
		const seen = [];
		const look = () => seen.push(game.viewFor("A"), game.viewFor("B"), game.hostView(), game.fixable());
		game.nextQuestion();
		look();
		game.openAnswers();
		game.submit("A", [3]);
		look();
		return JSON.stringify(seen);
	});
	assert.equal(views[0], views[1]);
});

test("choisir « Aucune » marque quand il n'y a pas de bonne réponse, et seulement alors", () => {
	const game = start(quizOf([question(), question({ correct: 1 })]));
	play(game, { A: [3], B: [0] });
	assert.deepEqual(scores(game), [1000, 0, 0]);
	assert.deepEqual(game.viewFor("B").correct, [3]);
	game.showScores();
	play(game, { A: [3], B: [1] });
	assert.deepEqual(scores(game), [1000, 1000, 0]);
});

test("à réponses multiples, « Aucune » ne se mélange pas aux autres", () => {
	const game = start(quizOf([question({ multiple: true })]));
	game.nextQuestion();
	game.openAnswers();
	assert.equal(game.submit("A", [0, 3]), false);
	assert.equal(game.submit("A", [3]), true);
	assert.equal(game.submit("B", [0, 1]), true);
	game.closeAnswers();
	assert.deepEqual(scores(game), [1000, 0, 0]);
});

test("corriger vers « Aucune » et en revenir, y compris dans le quiz et en rejouant", () => {
	const quiz = quizOf([question({ correct: 0 })]);
	const game = start(quiz, { shuffleAnswers: true });
	const right = game.questions[0].answers.findIndex(answer => answer.correct);
	play(game, { A: [right], B: [3] });
	const initial = JSON.stringify(buildReport(game));
	assert.equal(game.previewFix(0, [right, 3]), null);
	assert.deepEqual(game.previewFix(0, [3]), { up: 1, down: 1 });
	assert.ok(game.fix(0, [3]));
	assert.deepEqual(scores(game), [0, 1000, 0]);
	assert.equal(game.original(0).answers.length, 3);
	assert.ok(applyCorrection(quiz, game.original(0)));
	assert.ok(quiz.questions[0].answers.every(answer => !answer.correct));
	assert.deepEqual(findProblems(quiz), []);
	const again = game.restart(quiz);
	assert.deepEqual(again.questions[0].answers.map(answer => answer.correct), [false, false, false, true]);
	assert.ok(game.fix(0, [right]));
	assert.equal(JSON.stringify(buildReport(game)), initial);
	assert.ok(applyCorrection(quiz, game.original(0)));
	assert.deepEqual(quiz.questions[0].answers.map(answer => answer.correct), [true, false, false]);
});

test("bilans et CSV comptent « Aucune » comme une réponse", () => {
	const game = start(quizOf([question()]));
	play(game, { A: [3], B: [1] });
	game.showScores();
	game.advance();
	const [asked] = buildReport(game).questions;
	assert.deepEqual(asked.answers.at(-1), { text: NONE_TEXT, correct: true, isNone: true, votes: 1 });
	assert.equal(asked.correct, 1);
	const mine = buildPlayerReport(game, "B").questions[0];
	assert.deepEqual(mine.answers.at(-1), { text: NONE_TEXT, correct: true, isNone: true });
	assert.match(reportToCsv(buildReport(game)), /✓ Aucune bonne réponse/);
});
