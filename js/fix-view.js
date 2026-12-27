// Fenêtre de l'animateur pour changer la bonne réponse d'une question déjà jouée, ou l'annuler.

import { badge, h, keyOf, plural } from "./ui.js";

// La salle attend deux minutes un animateur silencieux : on se signale avant.
const RENEW_MS = 45000;

/** Effet d'une correction sur les scores, en une phrase. */
export function describeEffect({ up, down }) {
	if (up === 0 && down === 0) {
		return "Aucun score ne change.";
	}
	const gains = `${plural(up, "joueur")} ${up > 1 ? "gagnent" : "gagne"} des points`;
	if (down === 0) {
		return `${gains}.`;
	}
	const verb = down > 1 ? "perdent" : "perd";
	return up === 0 ? `${plural(down, "joueur")} ${verb} des points.` : `${gains}, ${down} en ${verb}.`;
}

/** Ouvre la fenêtre sur une question. Le contenu et l'aperçu viennent de la salle, seule à connaître les réponses de chacun. */
export function openFix({ index, keepsWaiting, onReview, onPreview, onApply, onClose }) {
	let questions = null;
	let boxes = [];
	let isCancelled = true;

	const picker = h("select", { "aria-label": "Question à corriger", onchange: () => {
		index = Number(picker.value);
		showQuestion();
	} });
	const body = h("div", { class: "fix-answers" }, h("p", { role: "status" }, "Chargement…"));
	const statement = h("p", { class: "fix-question" });
	const hint = h("p", { class: "muted" });
	const voidBox = h("input", { type: "checkbox", disabled: true, onchange: () => {
		// Annuler remplace la correction : les cases reviennent à ce que dit la salle.
		boxes.forEach((box, choice) => {
			box.checked = questions[index].answers[choice].correct;
		});
		check();
	} });
	const effect = h("p", { class: "fix-effect", role: "status" });
	const apply = h("button", { class: "button primary", disabled: true }, "Appliquer");
	const dialog = h("dialog", { class: "fix", "aria-labelledby": "fix-title", onclose: () => {
		clearInterval(renewal);
		dialog.remove();
		onClose(isCancelled);
	} }, h("form", { onsubmit: event => {
		event.preventDefault();
		apply.disabled = true;
		effect.textContent = "Correction en cours…";
		onApply(index, picked(), voidBox.checked);
	} },
		h("h2", { id: "fix-title" }, "Corriger ou annuler"),
		picker,
		statement,
		hint,
		body,
		h("label", { class: "fix-void" }, voidBox, h("span", {}, "Annuler cette question", h("small", {}, "Comme si elle n'avait jamais été posée : elle ne compte pour personne."))),
		effect,
		h("div", { class: "row" },
			h("button", { class: "button", type: "button", onclick: () => dialog.close() }, "Fermer"),
			apply)));

	const picked = () => boxes.flatMap((box, choice) => (box.checked ? [choice] : []));
	const isUnchanged = () => voidBox.checked === questions[index].isVoid && boxes.every((box, choice) => box.checked === questions[index].answers[choice].correct);

	function check() {
		apply.disabled = true;
		boxes.forEach(box => {
			box.disabled = voidBox.checked;
		});
		if (picked().length === 0) {
			effect.textContent = "Coche au moins une bonne réponse.";
		}
		else if (isUnchanged()) {
			effect.textContent = "";
		}
		else {
			effect.textContent = "Calcul…";
			onPreview(index, picked(), voidBox.checked);
		}
	}

	function showQuestion() {
		const { text, multiple, answers, isVoid } = questions[index];
		voidBox.disabled = false;
		voidBox.checked = isVoid;
		statement.textContent = text || "Question en image";
		hint.textContent = multiple
			? "Question à plusieurs réponses : il faut les avoir toutes trouvées pour marquer."
			: "Si tu en coches plusieurs, chacune compte comme juste.";
		boxes = answers.map((answer, choice) => h("input", { type: "checkbox", checked: answer.correct, onchange: () => {
			// « Aucune bonne réponse » exclut toutes les autres.
			boxes.forEach((box, other) => {
				if (boxes[choice].checked && other !== choice && (answer.isNone || answers[other].isNone)) {
					box.checked = false;
				}
			});
			check();
		} }));
		body.replaceChildren(...answers.map((answer, choice) => h("label", {}, boxes[choice], badge(keyOf(answer, choice)), h("span", {}, answer.text), h("small", {}, plural(answer.votes, "vote")))));
		check();
	}

	const renewal = keepsWaiting ? setInterval(onReview, RENEW_MS) : null;
	document.body.append(dialog);
	dialog.showModal();
	onReview();

	return {
		fill(list) {
			// Renouvellement de l'attente : ne pas défaire les cases déjà cochées.
			if (questions) {
				return;
			}
			questions = list;
			picker.replaceChildren(...list.map((question, position) => h("option", { value: position, selected: position === index }, `Question ${position + 1} : ${question.text || "en image"}`)));
			picker.hidden = list.length < 2;
			showQuestion();
		},
		preview(message) {
			if (questions && message.index === index && message.isVoid === voidBox.checked && message.correct.join() === picked().join()) {
				effect.textContent = describeEffect(message);
				apply.disabled = false;
			}
		},
		/** Fermée par la partie elle-même : rien à annuler, sauf mention contraire. */
		close(mustCancel = false) {
			isCancelled = mustCancel;
			dialog.close();
		}
	};
}
