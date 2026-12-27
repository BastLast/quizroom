import assert from "node:assert/strict";
import { test } from "node:test";
import { Game } from "../../js/game.js";
import { MAX_IMAGE_CHARS } from "../../js/limits.js";
import { emptyQuestion, findImageProblem, findProblems, imageById, missingImages, parseQuiz, serializeQuiz } from "../../js/quiz.js";

const DATA = "data:image/png;base64,AAAA";
const quizOf = (...extras) => parseQuiz({ title: "Test", questions: extras.map(extra => ({ question: "Q", duration: 10, answers: ["a", "b"], correct: 0, ...extra })) });

function start(quiz, options = {}, images = ["img0", "fin0"]) {
	const game = new Game(quiz, options, () => 1000);
	images.forEach(id => game.images.add(id));
	game.join("A", "Ana", "000000");
	return game;
}

const online = () => {
	const quiz = quizOf({}, {});
	Object.assign(quiz.questions[0], { image: "img0", revealImage: "fin0" });
	return quiz;
};

test("la photo d'après suit les mêmes formes que l'image, et l'aller-retour la garde", () => {
	const quiz = quizOf({ image: "bebe.jpg", revealImage: "photos/Adulte.JPG" }, { revealImage: "https://a.fr/i.png" }, { revealImage: DATA }, {});
	assert.deepEqual(quiz.questions.map(question => question.revealImage), [null, "https://a.fr/i.png", DATA, null]);
	assert.equal(quiz.questions[0].missingRevealImage, "photos/Adulte.JPG");
	assert.deepEqual(missingImages(quiz), ["bebe.jpg", "photos/Adulte.JPG"]);
	assert.deepEqual(missingImages(quizOf({ image: "a.png", revealImage: "a.png" }, { revealImage: "a.png" })), ["a.png"]);
	assert.deepEqual(parseQuiz(JSON.parse(JSON.stringify(serializeQuiz(quiz)))), quiz);
	assert.ok(!("revealImage" in serializeQuiz(quiz).questions[3]));
});

test("une photo d'après seule ne fait pas une question valide", () => {
	const quiz = quizOf({ question: "", revealImage: DATA });
	assert.deepEqual(findProblems(quiz), ["Question 1 : il manque l'énoncé."]);
	assert.equal(emptyQuestion().revealImage, null);
});

test("retrouve une image depuis son identifiant, sans confondre les deux sortes", () => {
	const quiz = quizOf({ image: DATA }, { image: "https://a.fr/1.png", revealImage: "https://a.fr/2.png" });
	assert.deepEqual(["img0", "fin0", "img1", "fin1", "img2", "autre0", "img"].map(id => imageById(quiz, id)), [DATA, null, "https://a.fr/1.png", "https://a.fr/2.png", null, null, null]);
});

test("les images trop lourdes sont signalées, seules ou toutes ensemble", () => {
	const heavy = `${DATA}${"A".repeat(MAX_IMAGE_CHARS)}`;
	const full = `${DATA}${"A".repeat(MAX_IMAGE_CHARS - DATA.length)}`;
	assert.equal(findImageProblem(quizOf({}, { image: DATA, revealImage: full })), null);
	assert.match(findImageProblem(quizOf({}, { image: heavy })), /image de la question 2/);
	assert.match(findImageProblem(quizOf({}, { revealImage: heavy })), /après la question 2/);
	const pair = { image: full, revealImage: full };
	assert.equal(findImageProblem(quizOf(...Array(8).fill(pair))), null);
	assert.match(findImageProblem(quizOf(...Array(9).fill(pair))), /16,2 Mo, pour 15 Mo/);
	// Un brouillon d'avant cette option n'a pas le champ.
	assert.equal(findImageProblem({ questions: [{ image: null }] }), null);
});

test("avant la correction, rien ne trahit la photo ; ensuite elle remplace l'image", () => {
	for (const phonesOnly of [true, false]) {
		const game = start(online(), { phonesOnly });
		const plain = quizOf({}, {});
		plain.questions[0].image = "img0";
		const witness = start(plain, { phonesOnly });
		const advance = () => [game, witness].forEach(one => one.advance());
		for (const phase of ["lobby", "ready", "question"]) {
			assert.equal(game.phase, phase);
			// Même vue qu'une question sans photo d'après.
			assert.deepEqual(game.viewFor("A"), witness.viewFor("A"));
			advance();
		}
		assert.equal(game.viewFor("A").image, "fin0");
		assert.equal(game.viewFor("A").isRevealImage, true);
		assert.equal(game.hostView().question.image, "fin0");
		assert.ok(!("isRevealImage" in witness.viewFor("A")));
		assert.equal(witness.viewFor("A").image, "img0");
	}
});

test("sans les questions sur les téléphones, la photo reste sur le grand écran", () => {
	const game = start(online(), { textOnPhones: false });
	game.nextQuestion();
	game.openAnswers();
	game.closeAnswers();
	assert.equal(game.viewFor("A").image, null);
	assert.ok(!("isRevealImage" in game.viewFor("A")));
	assert.equal(game.hostView().question.isRevealImage, true);
});

test("photo jamais reçue, ou salle d'avant cette option : l'image de la question reste", () => {
	const missing = start(online(), {}, ["img0"]);
	assert.deepEqual(missing.hostView().missingImages, ["fin0"]);
	const old = quizOf({}).questions.map(({ revealImage, missingRevealImage, ...question }) => ({ ...question, image: "img0" }));
	const before = start({ title: "T", questions: old }, {}, ["img0"]);
	const restored = Game.restore("T", old, JSON.parse(JSON.stringify(before.snapshot())), () => 1000);
	for (const game of [missing, restored]) {
		game.nextQuestion();
		game.openAnswers();
		game.closeAnswers();
		assert.equal(game.viewFor("A").image, "img0");
		assert.equal(game.hostView().question.image, "img0");
		assert.equal(game.hostView().question.isRevealImage, false);
	}
	assert.deepEqual(restored.hostView().missingImages, []);
});
