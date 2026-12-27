// Format des quiz : lecture, vérification et écriture du JSON. Aucun accès au DOM ici.

import { LIMITS, MAX_IMAGE_CHARS, MAX_ROOM_IMAGE_CHARS } from "./limits.js";

export const DEFAULT_DURATION = 20;
export const DEFAULT_POINTS = 1000;
// Choix ajouté par la salle à toutes les questions quand le quiz le demande (`offerNone`).
export const NONE_TEXT = "Aucune bonne réponse";
// Les images d'une question : celle de l'énoncé et celle montrée à la correction.
// `missing` garde le nom du fichier attendu, `prefix` commence l'identifiant de l'image dans la salle.
export const IMAGE_FIELDS = [
	{ key: "image", missing: "missingImage", prefix: "img" },
	{ key: "revealImage", missing: "missingRevealImage", prefix: "fin" }
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function readNumber(value, fallback, min, max) {
	if (value === undefined || value === null || value === "") {
		return fallback;
	}
	const number = Number(value);
	return Number.isFinite(number) ? clamp(Math.round(number), min, max) : fallback;
}

const readText = (value, maxLength) => (typeof value === "string" || typeof value === "number" ? String(value).trim().slice(0, maxLength) : "");

/** Une image utilisable telle quelle : intégrée au JSON ou servie en HTTPS. */
export function isDirectImage(src) {
	return typeof src === "string" && (/^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(src) || /^https:\/\//i.test(src));
}

/** Retrouve une image du quiz depuis son identifiant dans la salle, formé du préfixe et du numéro de la question. */
export function imageById(quiz, id) {
	const [, prefix, index] = id.match(/^([a-z]+)(\d+)$/) ?? [];
	const field = IMAGE_FIELDS.find(candidate => candidate.prefix === prefix);
	return (field && quiz.questions[index]?.[field.key]) || null;
}

function readImages(raw) {
	return Object.fromEntries(IMAGE_FIELDS.flatMap(({ key, missing }) => {
		const image = readText(raw[key]);
		const isDirect = isDirectImage(image);
		return [[key, isDirect ? image : null], [missing, image && !isDirect ? image : null]];
	}));
}

export function emptyQuestion(duration = DEFAULT_DURATION) {
	return {
		text: "",
		...readImages({}),
		duration,
		points: DEFAULT_POINTS,
		explanation: "",
		multiple: false,
		answers: [
			{ text: "", correct: true },
			{ text: "", correct: false },
			{ text: "", correct: false },
			{ text: "", correct: false }
		]
	};
}

function readAnswers(raw) {
	const list = raw.answers ?? raw.choices ?? raw.reponses;
	if (!Array.isArray(list)) {
		return [];
	}
	// « correct » accepte un numéro de réponse (à partir de 0) ou une liste de numéros.
	const marked = new Set([raw.correct ?? []].flat().map(Number));
	return list.map((answer, index) => (answer !== null && typeof answer === "object"
		? { text: readText(answer.text, LIMITS.answerLength), correct: answer.correct === true || marked.has(index) }
		: { text: readText(answer, LIMITS.answerLength), correct: marked.has(index) }));
}

/**
 * Transforme un JSON importé en quiz complet.
 * Une image désignée par un nom de fichier est rangée à part (`missingImage`, `missingRevealImage`) en attendant le fichier.
 */
export function parseQuiz(data) {
	const source = Array.isArray(data) ? { questions: data } : data;
	if (!source || !Array.isArray(source.questions) || source.questions.length === 0) {
		throw new Error("Le JSON doit contenir une liste « questions » non vide.");
	}
	const duration = readNumber(source.duration ?? source.defaults?.duration, DEFAULT_DURATION, LIMITS.minDuration, LIMITS.maxDuration);
	const points = readNumber(source.points ?? source.defaults?.points, DEFAULT_POINTS, 0, LIMITS.maxPoints);
	const questions = source.questions.map(entry => {
		const raw = entry !== null && typeof entry === "object" ? entry : {};
		const answers = readAnswers(raw);
		return {
			text: readText(raw.question ?? raw.text, LIMITS.questionLength),
			...readImages(raw),
			duration: readNumber(raw.duration ?? raw.time, duration, LIMITS.minDuration, LIMITS.maxDuration),
			points: readNumber(raw.points, points, 0, LIMITS.maxPoints),
			explanation: readText(raw.explanation, LIMITS.explanationLength),
			// Plusieurs bonnes réponses à choix unique rendraient la question ingagnable.
			multiple: raw.multiple === true || answers.filter(answer => answer.correct).length > 1,
			answers
		};
	});
	return { title: readText(source.title, LIMITS.titleLength) || "Quiz sans titre", offerNone: source.offerNone === true, questions };
}

/** Liste les problèmes qui empêchent de lancer la partie, en clair. */
export function findProblems(quiz) {
	const problems = [];
	if (quiz.questions.length === 0) {
		problems.push("Ajoute au moins une question.");
	}
	if (quiz.questions.length > LIMITS.maxQuestions) {
		problems.push(`${LIMITS.maxQuestions} questions au maximum.`);
	}
	quiz.questions.forEach((question, index) => {
		const label = `Question ${index + 1}`;
		if (!question.text && !question.image) {
			problems.push(`${label} : il manque l'énoncé.`);
		}
		if (question.answers.length < LIMITS.minAnswers || question.answers.length > LIMITS.maxAnswers) {
			problems.push(`${label} : il faut entre ${LIMITS.minAnswers} et ${LIMITS.maxAnswers} réponses.`);
		}
		if (question.answers.some(answer => !answer.text)) {
			problems.push(`${label} : une réponse est vide.`);
		}
		if (!quiz.offerNone && !question.answers.some(answer => answer.correct)) {
			problems.push(`${label} : aucune bonne réponse n'est cochée. Si c'est voulu, coche « Toujours proposer “${NONE_TEXT}” » dans les réglages.`);
		}
	});
	return problems;
}

export const missingImages = quiz => [...new Set(quiz.questions.flatMap(question => IMAGE_FIELDS.map(({ missing }) => question[missing])).filter(Boolean))];

const megabytes = chars => (Math.ceil(chars / 100_000) / 10).toLocaleString("fr-FR");

/** Dit pourquoi la salle refuserait les images de ce quiz, ou null si elles passent toutes. */
export function findImageProblem(quiz) {
	const images = quiz.questions.flatMap((question, index) => IMAGE_FIELDS.map(({ key }) => ({ key, number: index + 1, size: question[key]?.length ?? 0 })));
	const heavy = images.find(({ size }) => size > MAX_IMAGE_CHARS);
	if (heavy) {
		return heavy.key === "image" ? `L'image de la question ${heavy.number} est trop lourde.` : `La photo affichée après la question ${heavy.number} est trop lourde.`;
	}
	const total = images.reduce((sum, { size }) => sum + size, 0);
	return total > MAX_ROOM_IMAGE_CHARS
		? `Les images du quiz sont trop lourdes ensemble : ${megabytes(total)} Mo, pour ${megabytes(MAX_ROOM_IMAGE_CHARS)} Mo au maximum. Retires-en quelques-unes, ou prends des fichiers plus légers.`
		: null;
}

export const baseName = path => path.split(/[\\/]/).pop().toLowerCase();

/** Écrit le quiz dans le format importable, images comprises. */
export function serializeQuiz(quiz) {
	return {
		title: quiz.title,
		...(quiz.offerNone ? { offerNone: true } : {}),
		questions: quiz.questions.map(question => ({
			question: question.text,
			...Object.fromEntries(IMAGE_FIELDS.map(({ key, missing }) => [key, question[key] ?? question[missing]]).filter(([, image]) => image)),
			duration: question.duration,
			points: question.points,
			multiple: question.multiple,
			...(question.explanation ? { explanation: question.explanation } : {}),
			answers: question.answers.map(answer => ({ text: answer.text, correct: answer.correct }))
		}))
	};
}

const isDistinct = list => new Set(list).size === list.length;

/**
 * Reporte dans un quiz les bonnes réponses corrigées pendant une partie.
 * `source` est la place d'origine de la question ; si elle a bougé, on la cherche par son contenu.
 * Renvoie false sans rien toucher si on ne la reconnaît pas à coup sûr.
 */
export function applyCorrection(quiz, { source, text, answers }) {
	const texts = answers.map(answer => answer.text);
	const isSameOrder = question => question.answers.every((answer, index) => answer.text === texts[index]);
	const fits = question => question.text === text && question.answers.length === texts.length
		&& (isSameOrder(question) || (isDistinct(texts) && question.answers.every(answer => texts.includes(answer.text))));
	const inPlace = quiz.questions[source];
	const matches = inPlace && fits(inPlace) ? [inPlace] : quiz.questions.filter(fits);
	if (matches.length !== 1) {
		return false;
	}
	const [question] = matches;
	const inOrder = isSameOrder(question);
	question.answers.forEach((answer, index) => {
		answer.correct = answers[inOrder ? index : texts.indexOf(answer.text)].correct;
	});
	return true;
}

export function shuffled(list, random = Math.random) {
	const copy = [...list];
	for (let i = copy.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[copy[i], copy[j]] = [copy[j], copy[i]];
	}
	return copy;
}
