// Bilan d'un joueur sur son téléphone : ses chiffres, ses réponses, et les récompenses une fois annoncées.

import { formatPercent, formatSeconds } from "./report.js";
import { awardList, mark } from "./report-view.js";
import { formatNumber, h, ordinal } from "./ui.js";

const figure = (value, label) => h("li", {}, h("strong", {}, value), h("small", {}, label));

const myFigures = ({ rank, playerCount, score, answered, asked, correct, averageMs, roomAverageMs, bestStreak }) => h("ul", { class: "my-figures" },
	figure(ordinal(rank), `sur ${playerCount}`),
	figure(formatNumber(score), score > 1 ? "points" : "point"),
	figure(`${answered} sur ${asked}`, answered > 1 ? "réponses données" : "réponse donnée"),
	figure(String(correct), correct > 1 ? "bonnes réponses" : "bonne réponse"),
	averageMs === null ? null : figure(formatSeconds(averageMs), roomAverageMs === null ? "pour répondre" : `pour répondre (salle\u00A0:\u00A0${formatSeconds(roomAverageMs).replace(" ", "\u00A0")})`),
	bestStreak > 1 ? figure(`${bestStreak} d'affilée`, "meilleure série") : null);

const detail = (label, value, className) => h("div", {}, h("dt", {}, label), h("dd", { class: className }, value));

function myQuestion({ text, explanation, answers, found, state, choices, elapsed, gained }, index, opened) {
	if (state === "void") {
		return h("li", { class: "void-question" }, mark(state), h("span", { class: "my-question" }, `${index + 1}. ${text || "Question en image"}`), h("span", {}, "Annulée"));
	}
	const right = answers.filter(answer => answer.correct).map(answer => (answer.isNone ? "Il n'y en avait pas" : answer.text));
	const row = h("details", { open: opened.has(index), ontoggle: () => (row.open ? opened.add(index) : opened.delete(index)) },
		h("summary", {}, mark(state), h("span", { class: "my-question" }, `${index + 1}. ${text || "Question en image"}`), h("strong", {}, state === "absent" ? "" : `+${formatNumber(gained)}`)),
		h("dl", {},
			detail("Ta réponse", elapsed === null ? (state === "absent" ? "Posée avant ton arrivée" : "Pas de réponse") : `${choices.map(choice => answers[choice].text).join(" + ")} (${formatSeconds(elapsed)})`),
			state === "ok" && right.length === choices.length ? null : detail(right.length > 1 ? "Les bonnes réponses" : "La bonne réponse", right.join(" + ")),
			explanation ? detail("Explication", explanation, "explanation") : null,
			detail("Dans la salle", found === null ? "Personne n'a joué cette question" : found === 0 ? "Personne n'a trouvé" : `${formatPercent(found)} ont trouvé`)));
	return h("li", {}, row);
}

export function renderPlayerReport(report, { opened, onBack }) {
	const { questions, awards } = report;
	const mineFirst = awards && [...awards].sort((a, b) => b.winners.some(({ isMe }) => isMe) - a.winners.some(({ isMe }) => isMe));
	return [
		h("div", { class: "player-report-head" },
			h("h1", {}, "Ton bilan"),
			h("button", { class: "button quiet", onclick: onBack }, "Retour")),
		questions.length === 0
			? h("p", {}, "Aucune question n'est allée jusqu'à la correction.")
			: [
				questions.every(({ state }) => state === "absent") ? h("p", {}, "La dernière question était passée à ton arrivée. Voici ce que la salle a joué.") : myFigures(report),
				mineFirst?.length > 0 ? h("section", {}, h("h2", {}, "Récompenses"), awardList(mineFirst)) : null,
				h("section", {},
					h("h2", {}, "Questions"),
					h("ol", { class: "my-questions" }, questions.map((question, index) => myQuestion(question, index, opened))))
			]
	];
}
