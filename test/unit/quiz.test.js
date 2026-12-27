import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { emptyQuestion, findProblems, isDirectImage, missingImages, parseQuiz, serializeQuiz, shuffled } from "../../js/quiz.js";

const simple = (extra = {}) => ({ questions: [{ question: "Q", answers: ["a", "b"], correct: 0, ...extra }] });

test("lit les formes courtes et longues des réponses", () => {
	const [short] = parseQuiz(simple({ correct: 1 })).questions;
	assert.deepEqual(short.answers, [{ text: "a", correct: false }, { text: "b", correct: true }]);
	assert.equal(short.multiple, false);
	const [long] = parseQuiz([{ text: "Q", answers: [{ text: "a", correct: true }, { text: "b", correct: true }, "c"] }]).questions;
	assert.equal(long.multiple, true);
	assert.equal(long.answers[2].correct, false);
	assert.equal(parseQuiz(simple({ multiple: false, correct: [0, 1] })).questions[0].multiple, true);
});

test("applique les valeurs par défaut du quiz et borne les nombres", () => {
	const quiz = parseQuiz({ duration: 45, questions: [{ answers: [] }, { duration: 1 }, { duration: 9999, points: -5 }, { duration: "abc" }] });
	assert.deepEqual(quiz.questions.map(question => question.duration), [45, 5, 300, 45]);
	assert.equal(quiz.questions[2].points, 0);
	assert.equal(quiz.title, "Quiz sans titre");
});

test("refuse un JSON sans questions", () => {
	for (const data of [null, 3, {}, { questions: [] }, []]) {
		assert.throws(() => parseQuiz(data), /questions/);
	}
});

test("supporte des questions malformées sans planter, et les signale", () => {
	const quiz = parseQuiz({ questions: [null, "x", { answers: [null, 4] }] });
	assert.equal(quiz.questions.length, 3);
	assert.ok(findProblems(quiz).length >= 3);
});

test("distingue images utilisables et fichiers attendus", () => {
	assert.ok(isDirectImage("data:image/png;base64,AA"));
	assert.ok(isDirectImage("https://exemple.fr/a.png"));
	assert.ok(!isDirectImage("http://exemple.fr/a.png"));
	assert.ok(!isDirectImage("javascript:alert(1)"));
	assert.ok(!isDirectImage("data:text/html,x"));
	assert.deepEqual(missingImages(parseQuiz(simple({ image: "img/chat.png" }))), ["img/chat.png"]);
});

test("l'export se réimporte à l'identique", () => {
	const quiz = parseQuiz({ title: "T", questions: [{ question: "Q", image: "https://a.fr/i.png", explanation: "E", points: 0, answers: ["a", "b", "c"], correct: [0, 2] }] });
	assert.deepEqual(parseQuiz(JSON.parse(JSON.stringify(serializeQuiz(quiz)))), quiz);
});

test("une question vide n'est pas jouable, l'exemple fourni l'est", () => {
	assert.ok(findProblems({ questions: [emptyQuestion()] }).length > 0);
	const example = parseQuiz(JSON.parse(readFileSync(new URL("../../public/examples/tour-du-monde.json", import.meta.url), "utf8")));
	assert.deepEqual(findProblems(example), []);
	assert.deepEqual(missingImages(example), ["drapeau.svg", "soleil-levant.svg", "pyramides.svg"]);
});

test("le mélange garde tous les éléments et l'original", () => {
	const list = [1, 2, 3, 4, 5];
	assert.deepEqual(shuffled(list).sort(), list);
	assert.deepEqual(shuffled(list, () => 0), [2, 3, 4, 5, 1]);
	assert.deepEqual(list, [1, 2, 3, 4, 5]);
});

test("tronque les textes trop longs et refuse trop de questions", () => {
	const [question] = parseQuiz(simple({ question: "x".repeat(1000), answers: ["y".repeat(1000), "b"] })).questions;
	assert.equal(question.text.length, 300);
	assert.equal(question.answers[0].text.length, 120);
	const many = parseQuiz({ questions: Array.from({ length: 51 }, () => simple().questions[0]) });
	assert.deepEqual(findProblems(many), ["50 questions au maximum."]);
});
