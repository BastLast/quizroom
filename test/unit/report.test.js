import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Game } from "../../js/game.js";
import { parseQuiz } from "../../js/quiz.js";
import { buildPlayerReport, buildReport, reportToCsv } from "../../js/report.js";

const quiz = parseQuiz({
	title: "Bilan",
	questions: Array.from({ length: 4 }, (_, index) => ({ question: `Q${index + 1}`, duration: 10, answers: ["a", "b", "c"], correct: 0 }))
});
let clock;
let game;

beforeEach(() => {
	clock = 1000;
	game = new Game(quiz, { speedBonus: false }, () => clock);
	["Ana", "Bob", "Cid", "Dan"].forEach(name => game.join(`jeton-${name}`, name));
});

/** Joue une question : { nom: [choix, millisecondes] }. */
function play(answers, isClosed = true) {
	game.nextQuestion();
	game.openAnswers();
	const start = clock;
	for (const [name, [choice, elapsed]] of Object.entries(answers).sort(([, a], [, b]) => a[1] - b[1])) {
		clock = start + elapsed;
		assert.ok(game.submit(`jeton-${name}`, [choice]));
	}
	clock = start + 10000;
	if (isClosed) {
		game.closeAnswers();
	}
}
const report = () => {
	game.finish();
	return buildReport(game);
};
const playerOf = (result, name) => result.players.find(player => player.name === name);
const award = (result, title) => result.awards.find(item => item.title === title);

test("chiffres clés et chiffres de chaque joueur", () => {
	play({ Ana: [0, 1000], Bob: [1, 2000], Cid: [0, 3000] });
	play({ Ana: [0, 1000], Bob: [0, 4000] });
	const result = report();
	assert.deepEqual(result.summary, { players: 4, questions: 2, total: 4, participation: 5 / 8, success: 4 / 5, averageMs: 2200 });
	const { answered, asked, correct, success, averageMs, bestStreak, rank } = playerOf(result, "Bob");
	assert.deepEqual({ answered, asked, correct, success, averageMs, bestStreak, rank }, { answered: 2, asked: 2, correct: 1, success: 0.5, averageMs: 3000, bestStreak: 1, rank: 2 });
	assert.equal(playerOf(result, "Cid").rank, 2);
});

test("un joueur sans aucune réponse n'a ni moyenne ni réussite, ni récompense", () => {
	play({ Ana: [0, 1000], Bob: [0, 2000], Cid: [1, 3000] });
	const result = report();
	const { answered, success, averageMs, bestStreak } = playerOf(result, "Dan");
	assert.deepEqual({ answered, success, averageMs, bestStreak }, { answered: 0, success: null, averageMs: null, bestStreak: 0 });
	assert.ok(result.awards.every(({ winners }) => winners.every(({ name }) => name !== "Dan")));
	assert.deepEqual(result.questions[0].silent, ["Dan"]);
});

test("questions : votes, premier à trouver, la plus facile et la plus difficile", () => {
	play({ Ana: [0, 2000], Bob: [0, 1500], Cid: [0, 3000], Dan: [0, 3000] });
	play({ Ana: [1, 2000], Bob: [0, 1500], Cid: [1, 3000], Dan: [2, 3000] });
	const { questions } = report();
	assert.deepEqual(questions.map(question => question.highlight), ["easiest", "hardest"]);
	assert.equal(questions[0].first.name, "Bob");
	assert.deepEqual(questions[1].answers.map(answer => answer.votes), [1, 2, 1]);
	assert.equal(questions[1].success, 0.25);
});

test("partie arrêtée en pleine question : elle ne compte pas", () => {
	play({ Ana: [0, 1000] });
	play({ Ana: [0, 1000], Bob: [0, 1000] }, false);
	const result = report();
	assert.equal(result.summary.questions, 1);
	assert.equal(playerOf(result, "Bob").answered, 0);
	assert.equal(buildReport(Game.restore("Bilan", game.questions, structuredClone(game.snapshot()), () => clock)).summary.questions, 1);
});

test("partie arrêtée avant la première correction : bilan vide, sans erreur", () => {
	game.nextQuestion();
	const result = report();
	assert.deepEqual([result.players, result.questions, result.awards], [[], [], []]);
	assert.equal(result.summary.participation, null);
	assert.ok(reportToCsv(result));
});

test("joueur arrivé en cours : les questions d'avant ne lui sont pas comptées", () => {
	play({ Ana: [0, 1000] });
	game.join("jeton-Eve", "Eve");
	game.showScores();
	play({ Eve: [0, 1000] });
	game.join("jeton-Zoé", "Zoé");
	const result = report();
	assert.deepEqual(playerOf(result, "Eve").results.map(({ state }) => state), ["absent", "ok"]);
	assert.equal(playerOf(result, "Eve").asked, 1);
	assert.equal(result.questions[0].asked, 4);
	assert.equal(result.questions[0].silent.includes("Eve"), false);
	assert.equal(playerOf(result, "Zoé"), undefined);
});

test("récompenses tirées des vraies données", () => {
	play({ Ana: [0, 5000], Bob: [0, 900], Cid: [1, 1000], Dan: [1, 9000] });
	play({ Ana: [0, 5000], Bob: [0, 5000], Cid: [1, 1000], Dan: [0, 9500] });
	play({ Ana: [0, 5000], Bob: [1, 500], Cid: [1, 1000], Dan: [0, 9000] });
	play({ Ana: [1, 5000], Bob: [1, 3000], Cid: [2, 1000], Dan: [0, 9000] });
	const result = report();
	const winners = title => award(result, title)?.winners.map(({ name }) => name);
	assert.deepEqual(winners("L'éclair"), ["Cid"]);
	assert.deepEqual(winners("En feu"), ["Ana", "Dan"]);
	assert.deepEqual(winners("La remontée"), ["Dan"]);
	assert.match(award(result, "La remontée").text, /De la 3e à la 1re place/);
	assert.deepEqual(winners("Le métronome"), ["Ana", "Cid"]);
	assert.deepEqual(winners("Plus vite que son ombre"), ["Cid"]);
	assert.deepEqual(winners("En solo"), ["Dan"]);
	assert.match(award(result, "Sur le fil").text, /à 0,5 s de la fin, question 2/);
	assert.equal(award(result, "Photo-finish"), undefined);
});

test("aucune récompense quand elle n'aurait pas de sens", () => {
	const same = Object.fromEntries(["Ana", "Bob", "Cid", "Dan"].map(name => [name, [0, 3000]]));
	play(same);
	play(same);
	play(same);
	assert.deepEqual(report().awards, []);
});

test("le bilan ne contient aucun jeton", () => {
	play({ Ana: [0, 1000] });
	assert.doesNotMatch(JSON.stringify(report()), /jeton|token/);
});

test("le CSV reprend les chiffres, échappe guillemets et formules", () => {
	game.join("jeton-Eve", "=1+1");
	game.join("jeton-Zoé", 'a"b');
	play({ Ana: [0, 1500] });
	const csv = reportToCsv(report());
	assert.ok(csv.startsWith("\uFEFF\"Rang\";"));
	assert.ok(csv.includes("\"'=1+1\""));
	assert.ok(csv.includes('"a""b"'));
	assert.ok(csv.includes('"1";"Ana";"1000";"1";"1";"1";"100 %";"1,5 s";"1";"✓ a (1,5 s)"'));
	assert.ok(csv.includes('"1";"Q1";"1";"6";"1"'));
});

test("bilan d'un joueur : ses résultats et ceux de la salle, rien sur les autres", () => {
	play({ Ana: [0, 1000], Bob: [1, 2000] });
	play({ Ana: [2, 3000], Bob: [0, 4000], Cid: [0, 5000] });
	game.join("jeton-Eve", "Eve");
	play({ Bob: [0, 1000], Eve: [1, 1000] });
	game.finish();
	const mine = buildPlayerReport(game, "jeton-Ana");
	assert.deepEqual({ ...mine, questions: null }, { rank: 2, playerCount: 5, score: 1000, asked: 3, answered: 2, correct: 1, averageMs: 2000, bestStreak: 1, roomAverageMs: 17000 / 7, questions: null, awards: null });
	assert.deepEqual(mine.questions.map(({ state, choices, found }) => ({ state, choices, found })), [
		{ state: "ok", choices: [0], found: 1 / 4 },
		{ state: "ko", choices: [2], found: 2 / 4 },
		{ state: "none", choices: [], found: 1 / 5 }
	]);
	assert.deepEqual(Object.keys(mine.questions[0]).sort(), ["answers", "choices", "elapsed", "explanation", "found", "gained", "state", "text"]);
	assert.deepEqual(Object.keys(mine.questions[0].answers[0]), ["text", "correct"]);
	assert.doesNotMatch(JSON.stringify(mine), /jeton|Ana|Bob|Cid|Dan|Eve|votes|silent|first/);
	// Dan n'a jamais répondu, Eve est arrivée en cours, Fay après la fin.
	assert.deepEqual([buildPlayerReport(game, "jeton-Dan")].map(({ answered, asked, averageMs }) => ({ answered, asked, averageMs })), [{ answered: 0, asked: 3, averageMs: null }]);
	assert.deepEqual(buildPlayerReport(game, "jeton-Eve").questions.map(({ state }) => state), ["absent", "absent", "ko"]);
	game.join("jeton-Fay", "Fay");
	assert.equal(buildPlayerReport(game, "jeton-Fay").asked, 0);
});

test("les récompenses n'arrivent chez les joueurs qu'une fois montrées, et repartent à zéro en rejouant", () => {
	for (let round = 0; round < 3; round++) {
		play({ Ana: [0, 1000], Bob: [1, 5000], Cid: [1, 6000] });
	}
	game.finish();
	assert.equal(buildPlayerReport(game, "jeton-Ana").awards, null);
	game.areAwardsShared = true;
	const { awards } = buildPlayerReport(game, "jeton-Ana");
	assert.deepEqual(awards.find(({ title }) => title === "En feu").winners.map(({ name, isMe }) => ({ name, isMe })), [{ name: "Ana", isMe: true }]);
	assert.ok(buildPlayerReport(game, "jeton-Bob").awards.find(({ title }) => title === "En feu").winners.every(({ isMe }) => !isMe));
	assert.doesNotMatch(JSON.stringify(awards), /jeton|"id"/);
	assert.equal(Game.restore("Bilan", game.questions, structuredClone(game.snapshot())).areAwardsShared, true);
	assert.equal(game.restart(quiz).areAwardsShared, false);
});
