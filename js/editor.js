// Préparation du quiz : import, édition des questions, options, export.

import { DEFAULT_OPTIONS } from "./game.js";
import { attachFiles, embedImages, shrinkImage } from "./images.js";
import { LIMITS } from "./limits.js";
import { DEFAULT_DURATION, emptyQuestion, findProblems, IMAGE_FIELDS, missingImages, NONE_TEXT, parseQuiz, serializeQuiz } from "./quiz.js";
import { loadDraft, saveDraft } from "./store.js";
import { badge, download, h, plural, toast } from "./ui.js";

const EXAMPLE = "examples/tour-du-monde.json";

const OPTION_LABELS = {
	speedBonus: ["Bonus de rapidité", "Une réponse au dernier moment rapporte la moitié des points."],
	textOnPhones: ["Questions sur les téléphones", "Sans cette option, les téléphones n'affichent que les formes : il faut voir ton écran."],
	hideChoices: ["Masquer les choix en direct", "Utile si ton écran est projeté. Tu peux changer d'avis pendant la partie."],
	shuffleQuestions: ["Mélanger les questions", ""],
	shuffleAnswers: ["Mélanger les réponses", ""],
	autoAdvance: ["Enchaîner tout seul", "La correction, le classement et la question suivante défilent sans clic."]
};

// Réglages sans objet quand chacun suit sur son téléphone.
const SCREEN_ONLY = new Set(["textOnPhones", "hideChoices"]);
const DISPLAYS = [
	[false, "Sur un grand écran", "Télé ou projecteur : la question et le classement s'y affichent pour tout le monde."],
	[true, "Chacun son téléphone", "Sans télé : questions, résultats et podium arrivent sur chaque téléphone."]
];

const [statementImage, revealImage] = IMAGE_FIELDS;
const isEmpty = quiz => quiz.questions.every(question => !question.text && IMAGE_FIELDS.every(({ key }) => !question[key]) && question.answers.every(answer => !answer.text));
const newQuiz = () => ({ title: "", questions: [emptyQuestion()] });

export async function openEditor(root, { onStart }) {
	const draft = await loadDraft();
	let quiz = draft?.quiz?.questions?.length ? draft.quiz : newQuiz();
	const options = { ...DEFAULT_OPTIONS, ...draft?.options };
	let selected = 0;
	let saveTimer = null;
	let busy = false;
	// Images reçues avant leur JSON.
	let pool = [];

	const title = h("input", { id: "title", maxlength: 100, placeholder: "Quiz sans titre", oninput: () => {
		quiz.title = title.value;
		changed();
	} });
	const list = h("ol", { class: "question-list" });
	const panel = h("section", { class: "question-panel", "aria-label": "Question sélectionnée" });
	const problems = h("div", { class: "problems", role: "status" });
	const missing = h("div", { class: "missing" });
	const start = h("button", { class: "button primary big", onclick: launch }, "Ouvrir la salle");
	const filePicker = h("input", { type: "file", multiple: true, accept: ".json,application/json,image/*", class: "visually-hidden", id: "import", onchange: () => {
		importFiles([...filePicker.files]);
		filePicker.value = "";
	} });

	function changed() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(flush, 400);
		renderProblems();
		renderList();
	}

	function flush() {
		clearTimeout(saveTimer);
		return saveDraft({ quiz, options });
	}

	async function working(action) {
		if (busy) {
			return;
		}
		busy = true;
		page.setAttribute("aria-busy", "true");
		try {
			await action();
		}
		catch (error) {
			toast(error.message, true);
		}
		finally {
			busy = false;
			page.removeAttribute("aria-busy");
		}
	}

	function replaceQuiz(next) {
		quiz = next;
		selected = 0;
		renderAll();
	}

	const importFiles = files => working(async () => {
		const json = files.find(file => /\.json$/i.test(file.name) || file.type === "application/json");
		const images = files.filter(file => file.type.startsWith("image/"));
		if (!json && images.length === 0) {
			throw new Error("Choisis un fichier JSON, des images, ou les deux.");
		}
		pool = [...pool, ...images];
		let target = quiz;
		if (json) {
			target = parseQuiz(readJson(await json.text()));
			if (!isEmpty(quiz) && !confirm("Remplacer le quiz actuel par celui du fichier ?")) {
				return;
			}
		}
		const before = missingImages(target).length;
		const broken = await attachFiles(target, pool);
		await embedImages(target);
		const left = missingImages(target).length;
		if (left === 0) {
			pool = [];
		}
		replaceQuiz(target);
		if (broken.length > 0) {
			toast(`Image illisible : ${broken.join(", ")}`, true);
		}
		else if (json) {
			toast(`${plural(target.questions.length, "question")} importée${target.questions.length > 1 ? "s" : ""}.`);
		}
		else if (before === left) {
			toast("Aucune question n'attend une image portant ce nom.", true);
		}
	});

	function readJson(text) {
		try {
			return JSON.parse(text);
		}
		catch {
			throw new Error("Ce fichier n'est pas un JSON valide.");
		}
	}

	const loadExample = () => working(async () => {
		if (!isEmpty(quiz) && !confirm("Remplacer le quiz actuel par l'exemple ?")) {
			return;
		}
		const response = await fetch(EXAMPLE);
		if (!response.ok) {
			throw new Error("Exemple introuvable.");
		}
		const example = parseQuiz(await response.json());
		const files = await Promise.all(missingImages(example).map(async name => {
			const image = await fetch(`examples/${name}`);
			return new File([await image.blob()], name, { type: image.headers.get("content-type") ?? "image/svg+xml" });
		}));
		await attachFiles(example, files);
		replaceQuiz(example);
	});

	function exportQuiz() {
		const name = (quiz.title || "quiz").normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "quiz";
		download(`${name}.json`, JSON.stringify(serializeQuiz({ ...quiz, title: quiz.title || "Quiz sans titre" }), null, "\t"), "application/json");
	}

	async function launch() {
		if (busy || findProblems(quiz).length > 0) {
			return;
		}
		await flush();
		await onStart({ ...structuredClone(quiz), title: quiz.title.trim() || "Quiz sans titre" }, { ...options });
	}

	function renderAll() {
		title.value = quiz.title;
		offerNone.checked = Boolean(quiz.offerNone);
		renderPanel();
		changed();
	}

	function renderProblems() {
		const found = findProblems(quiz);
		start.disabled = found.length > 0;
		problems.replaceChildren(...(found.length === 0 ? [] : [
			h("strong", {}, "À compléter avant d'ouvrir la salle"),
			h("ul", {}, found.slice(0, 5).map(text => h("li", {}, text))),
			...(found.length > 5 ? [h("p", {}, `et ${found.length - 5} de plus`)] : [])
		]));
		const names = missingImages(quiz);
		missing.replaceChildren(...(names.length === 0 ? [] : [
			h("strong", {}, names.length > 1 ? "Images manquantes" : "Image manquante"),
			h("p", {}, names.join(", ")),
			h("p", {}, "Dépose ces fichiers ici, ou lance la partie sans eux.")
		]));
	}

	function renderList() {
		list.replaceChildren(...quiz.questions.map((question, index) => h("li", {},
			h("button", { class: "question-item", "aria-current": index === selected ? "true" : null, onclick: () => select(index) },
				h("span", { class: "question-number" }, String(index + 1)),
				h("span", { class: "question-label" }, question.text || "Sans énoncé"),
				IMAGE_FIELDS.some(({ missing }) => question[missing]) ? h("span", { class: "tag-warning" }, "image ?") : question.image ? h("img", { src: question.image, alt: "" }) : null))));
	}

	function select(index) {
		selected = index;
		renderPanel();
		renderList();
	}

	function numberField(label, key, min, max, step) {
		const question = quiz.questions[selected];
		const input = h("input", { type: "number", min, max, step, value: question[key], onchange: () => {
			const value = Math.round(Number(input.value));
			question[key] = input.value === "" || !Number.isFinite(value) ? question[key] : Math.min(max, Math.max(min, value));
			input.value = question[key];
			changed();
		} });
		return h("label", { class: "field" }, label, input);
	}

	/** Aperçu et boutons d'une des images de la question. */
	function imageField({ key, missing }, { title: heading, alt, add, change, remove }, restructure) {
		const question = quiz.questions[selected];
		const id = `question-${key}`;
		const picker = h("input", { type: "file", accept: "image/*", class: "visually-hidden", id, onchange: () => working(async () => {
			const [file] = picker.files;
			if (!file) {
				return;
			}
			try {
				question[key] = await shrinkImage(file);
				question[missing] = null;
			}
			catch {
				throw new Error("Cette image est illisible.");
			}
			restructure();
		}) });
		return h("div", { class: "image-field", role: heading ? "group" : null, "aria-label": heading },
			heading ? h("p", { class: "image-title" }, heading) : null,
			question[key] ? h("img", { src: question[key], alt }) : null,
			question[missing] ? h("p", { class: "tag-warning" }, `Fichier attendu : ${question[missing]}`) : null,
			h("div", { class: "row" },
				picker,
				h("label", { class: "button quiet", for: id }, question[key] ? change : add),
				question[key] || question[missing] ? h("button", { class: "button quiet danger", onclick: () => {
					question[key] = null;
					question[missing] = null;
					restructure();
				} }, remove) : null));
	}

	function renderPanel() {
		const question = quiz.questions[selected];
		const total = quiz.questions.length;
		const restructure = () => {
			renderPanel();
			changed();
		};
		const text = h("textarea", { rows: 2, maxlength: 300, value: question.text, oninput: () => {
			question.text = text.value.trim();
			changed();
		} });
		const explanation = h("textarea", { rows: 2, maxlength: 400, value: question.explanation, oninput: () => {
			question.explanation = explanation.value.trim();
			changed();
		} });
		// Une seule réponse à donner, mais plusieurs acceptées : c'est ce que laisse une correction en pleine partie.
		const isLenient = !question.multiple && question.answers.filter(answer => answer.correct).length > 1;
		const corrects = [];
		const hasNone = () => !question.answers.some(answer => answer.correct);
		// Se coche tout seul quand plus rien d'autre n'est coché, et inversement.
		const none = h("input", { type: question.multiple || isLenient ? "checkbox" : "radio", name: "correct", onchange: () => {
			question.answers.forEach((answer, index) => {
				answer.correct = false;
				corrects[index].checked = false;
			});
			showNone();
			changed();
		} });
		const noneHint = h("p", { class: "none-hint", role: "status" });
		const showNone = () => {
			none.checked = hasNone();
			noneHint.textContent = quiz.offerNone && hasNone() ? `Question sans bonne réponse : il faut choisir « ${NONE_TEXT} » pour marquer.` : "";
		};
		showNone();
		const answers = question.answers.map((answer, index) => {
			const input = h("input", { value: answer.text, maxlength: 120, placeholder: `Réponse ${index + 1}`, "aria-label": `Réponse ${index + 1}`, oninput: () => {
				answer.text = input.value.trim();
				changed();
			} });
			const correct = h("input", { type: question.multiple || isLenient ? "checkbox" : "radio", name: "correct", checked: answer.correct, onchange: () => {
				if (!question.multiple && !isLenient) {
					question.answers.forEach(item => {
						item.correct = false;
					});
				}
				answer.correct = correct.checked;
				showNone();
				changed();
			} });
			corrects.push(correct);
			return h("li", {},
				badge(index),
				input,
				h("label", { class: "correct" }, correct, "Bonne"),
				h("button", {
					class: "icon-button", "aria-label": `Supprimer la réponse ${index + 1}`, title: "Supprimer", disabled: question.answers.length <= LIMITS.minAnswers, onclick: () => {
						question.answers.splice(index, 1);
						restructure();
					}
				}, "✕"));
		});
		const multiple = h("input", { type: "checkbox", checked: question.multiple, onchange: () => {
			question.multiple = multiple.checked;
			if (!question.multiple) {
				const first = question.answers.findIndex(answer => answer.correct);
				question.answers.forEach((answer, index) => {
					answer.correct = index === first;
				});
			}
			restructure();
		} });
		const move = offset => {
			const [moved] = quiz.questions.splice(selected, 1);
			selected += offset;
			quiz.questions.splice(selected, 0, moved);
			restructure();
		};

		panel.replaceChildren(
			h("header", { class: "panel-head" },
				h("h2", {}, `Question ${selected + 1}`),
				h("div", { class: "row" },
					h("button", { class: "icon-button", "aria-label": "Monter la question", title: "Monter", disabled: selected === 0, onclick: () => move(-1) }, "↑"),
					h("button", { class: "icon-button", "aria-label": "Descendre la question", title: "Descendre", disabled: selected === total - 1, onclick: () => move(1) }, "↓"),
					h("button", { class: "button quiet", onclick: () => {
						quiz.questions.splice(selected + 1, 0, structuredClone(question));
						selected++;
						restructure();
					} }, "Dupliquer"),
					h("button", { class: "button quiet danger", disabled: total === 1, onclick: () => {
						quiz.questions.splice(selected, 1);
						selected = Math.min(selected, total - 2);
						restructure();
					} }, "Supprimer"))),
			h("label", { class: "field" }, "Énoncé", text),
			imageField(statementImage, { alt: "Image de la question", add: "Ajouter une image", change: "Changer l'image", remove: "Retirer l'image" }, restructure),
			h("fieldset", {},
				h("legend", {}, "Réponses"),
				h("ul", { class: "answer-fields" }, answers, quiz.offerNone ? h("li", { class: "none-field" }, badge("none"), h("span", {}, NONE_TEXT), h("label", { class: "correct" }, none, "Bonne")) : null),
				noneHint,
				h("div", { class: "row" },
					h("button", { class: "button quiet", disabled: question.answers.length >= LIMITS.maxAnswers, onclick: () => {
						question.answers.push({ text: "", correct: false });
						restructure();
						[...panel.querySelectorAll(".answer-fields li:not(.none-field) > input")].at(-1).focus();
					} }, "Ajouter une réponse"),
					h("label", { class: "check" }, multiple, "Plusieurs bonnes réponses")),
				isLenient ? h("p", { class: "muted" }, "Le joueur donne une seule réponse, et chacune des bonnes est acceptée.") : null),
			h("div", { class: "row fields" },
				numberField("Durée (secondes)", "duration", LIMITS.minDuration, LIMITS.maxDuration, 5),
				numberField("Points", "points", 0, LIMITS.maxPoints, 100),
				h("button", { class: "button quiet", onclick: () => {
					quiz.questions.forEach(item => {
						item.duration = question.duration;
					});
					changed();
					toast(`Toutes les questions durent ${question.duration} secondes.`);
				} }, "Même durée partout")),
			h("label", { class: "field" }, "Explication affichée après la réponse (facultatif)", explanation),
			imageField(revealImage, { title: "Photo affichée après la réponse (facultatif)", alt: "Photo affichée après la réponse", add: "Ajouter une photo", change: "Changer la photo", remove: "Retirer la photo" }, restructure));
	}

	// Fait partie du quiz, pas de la partie : l'option suit le JSON.
	const offerNone = h("input", { type: "checkbox", checked: Boolean(quiz.offerNone), onchange: () => {
		quiz.offerNone = offerNone.checked;
		renderPanel();
		changed();
	} });
	const noneField = h("label", { class: "option" }, offerNone, h("span", {}, `Toujours proposer « ${NONE_TEXT} »`,
		h("small", {}, "Ce choix s'ajoute à toutes les questions, et une question peut n'avoir aucune bonne réponse.")));

	const optionFields = Object.entries(OPTION_LABELS).map(([key, [label, hint]]) => {
		const input = h("input", { type: "checkbox", checked: options[key], onchange: () => {
			options[key] = input.checked;
			changed();
		} });
		return h("label", { class: "option", hidden: options.phonesOnly && SCREEN_ONLY.has(key), "data-option": key }, input, h("span", {}, label, hint ? h("small", {}, hint) : null));
	});

	const displayField = h("fieldset", { class: "display-field" },
		h("legend", {}, "Où suit-on la partie ?"),
		DISPLAYS.map(([value, label, hint]) => h("label", { class: "option" },
			h("input", { type: "radio", name: "display", checked: options.phonesOnly === value, onchange: () => {
				options.phonesOnly = value;
				optionFields.forEach(field => {
					field.hidden = value && SCREEN_ONLY.has(field.dataset.option);
				});
				changed();
			} }),
			h("span", {}, label, h("small", {}, hint)))));

	const page = h("div", { class: "editor" },
		h("header", { class: "editor-head" },
			h("a", { class: "brand", href: "#/" }, h("img", { src: "icon.svg", alt: "", width: 32, height: 32 }), "Quizroom"),
			h("label", { class: "title-field" }, h("span", { class: "visually-hidden" }, "Titre du quiz"), title),
			h("div", { class: "row" },
				filePicker,
				h("label", { class: "button quiet", for: "import" }, "Importer"),
				h("button", { class: "button quiet", onclick: exportQuiz }, "Exporter"),
				h("button", { class: "button quiet", onclick: () => {
					if (isEmpty(quiz) || confirm("Effacer ce quiz et repartir de zéro ?")) {
						replaceQuiz(newQuiz());
					}
				} }, "Nouveau"))),
		h("div", { class: "editor-body" },
			h("nav", { class: "questions", "aria-label": "Questions" },
				list,
				h("button", { class: "button quiet", onclick: () => {
					quiz.questions.push(emptyQuestion(quiz.questions.at(-1)?.duration ?? DEFAULT_DURATION));
					select(quiz.questions.length - 1);
					changed();
					panel.querySelector("textarea").focus();
				} }, "Ajouter une question"),
				h("p", { class: "drop-hint" }, "Dépose un JSON et ses images n'importe où sur cette page, ou ",
					h("button", { class: "link", onclick: loadExample }, "charge l'exemple"), ".")),
			panel,
			h("aside", { class: "launch" },
				h("h2", {}, "Quiz"),
				noneField,
				h("h2", {}, "Partie"),
				displayField,
				optionFields,
				missing,
				problems,
				start)));

	const drag = event => {
		event.preventDefault();
		page.classList.toggle("dropping", event.type === "dragover");
		if (event.type === "drop" && event.dataTransfer.files.length > 0) {
			importFiles([...event.dataTransfer.files]);
		}
	};
	for (const type of ["dragover", "dragleave", "drop"]) {
		page.addEventListener(type, drag);
	}

	title.value = quiz.title;
	renderPanel();
	renderProblems();
	renderList();
	root.replaceChildren(page);
	return { close: flush };
}
