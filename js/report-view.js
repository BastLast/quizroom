// Bilan de fin de partie sur l'écran de l'animateur, pensé pour un ordinateur.

import { formatPercent, formatSeconds } from "./report.js";
import { avatar, badge, formatNumber, h, keyOf } from "./ui.js";

const STATES = {
	ok: ["✓", "juste"],
	ko: ["✗", "faux"],
	none: ["–", "sans réponse"],
	absent: ["·", "posée avant son arrivée"],
	void: ["∅", "question annulée"]
};
const HIGHLIGHTS = { easiest: "La plus facile", hardest: "La plus difficile" };

// Libellé, valeur affichée, valeur triée, et vrai si le plus petit est le meilleur.
const COLUMNS = [
	["Rang", player => player.rank, player => player.rank, true],
	["Joueur", null, player => player.name, true],
	["Score", player => formatNumber(player.score), player => player.score],
	["A répondu", player => `${player.answered} sur ${player.asked}`, player => player.answered],
	["Bonnes réponses", player => player.correct, player => player.correct],
	["Réussite", player => formatPercent(player.success), player => player.success],
	["Temps moyen", player => formatSeconds(player.averageMs), player => player.averageMs, true],
	["Meilleure série", player => player.bestStreak, player => player.bestStreak]
];

const section = (title, hint, ...content) => h("section", { class: "report-section" }, h("h2", {}, title), hint ? h("p", { class: "muted" }, hint) : null, content);
export const mark = state => h("span", { class: `mark mark-${state}`, role: "img", "aria-label": STATES[state][1], title: STATES[state][1] }, STATES[state][0]);

function keyFigures({ players, questions, total, participation, success, averageMs }) {
	const figures = [
		[formatNumber(players), players > 1 ? "joueurs" : "joueur"],
		[questions < total ? `${questions} sur ${total}` : String(questions), questions > 1 ? "questions jouées" : "question jouée"],
		[formatPercent(participation), "de participation"],
		[formatPercent(success), "de bonnes réponses"],
		[formatSeconds(averageMs), "pour répondre, en moyenne"]
	];
	return h("ul", { class: "figures" }, figures.map(([value, label]) => h("li", {}, h("strong", {}, value), h("span", {}, label))));
}

const names = winners => new Intl.ListFormat("fr").format(winners.map(({ name }) => name));

export const awardList = awards => h("ul", { class: "awards" }, awards.map(({ title, text, winners }) => h("li", { class: winners.some(({ isMe }) => isMe) ? "mine" : "" },
	h("div", { class: "award-faces" }, winners.map(({ avatar: code }) => avatar(code))),
	h("div", {},
		h("h3", {}, title),
		h("strong", {}, names(winners)),
		h("p", {}, text)))));

function playerDetail(player, questions) {
	return h("ol", { class: "player-detail" }, player.results.map(({ state, choices, elapsed, gained }, index) => h("li", {},
		mark(state),
		h("span", { class: "detail-question" }, `${index + 1}. ${questions[index].text || "Question en image"}`),
		h("span", { class: "detail-answer" }, elapsed === null ? STATES[state][1] : choices.map(choice => questions[index].answers[choice].text).join(" + ")),
		h("span", {}, elapsed === null ? "" : formatSeconds(elapsed)),
		h("strong", {}, `+${formatNumber(gained)}`))));
}

function playerTable({ players, questions }) {
	const body = h("tbody", {});
	const opened = new Set();
	let sorted = 0;
	let isReversed = false;
	const heads = COLUMNS.map(([label], index) => h("th", { scope: "col" }, h("button", { onclick: () => {
		isReversed = sorted === index && !isReversed;
		sorted = index;
		show();
	} }, label)));

	function show() {
		const [, , valueOf, isSmallFirst] = COLUMNS[sorted];
		const direction = Boolean(isSmallFirst) === isReversed ? -1 : 1;
		const compare = (a, b) => {
			const [x, y] = [valueOf(a), valueOf(b)];
			// Sans valeur, toujours en bas.
			if (x === null || y === null) {
				return (x === null) - (y === null);
			}
			return direction * (typeof x === "string" ? x.localeCompare(y, "fr") : x - y) || a.rank - b.rank;
		};
		heads.forEach((head, index) => {
			if (index === sorted) {
				head.setAttribute("aria-sort", direction === 1 ? "ascending" : "descending");
			}
			else {
				head.removeAttribute("aria-sort");
			}
		});
		body.replaceChildren(...[...players].sort(compare).flatMap(player => {
			const isOpen = opened.has(player.id);
			const toggle = () => {
				if (!opened.delete(player.id)) {
					opened.add(player.id);
				}
				show();
				body.querySelector(`[data-player="${player.id}"]`).focus({ preventScroll: true });
			};
			const row = h("tr", { class: "player-row", onclick: toggle }, COLUMNS.map(([label, display]) => (display
				? h("td", {}, display(player))
				: h("th", { scope: "row" }, h("button", { "data-player": player.id, "aria-expanded": String(isOpen) }, avatar(player.avatar), h("span", {}, player.name))))));
			return isOpen ? [row, h("tr", {}, h("td", { colspan: COLUMNS.length }, playerDetail(player, questions)))] : [row];
		}));
	}

	show();
	return h("div", { class: "table-scroll" }, h("table", { class: "player-table" }, h("thead", {}, h("tr", {}, heads)), body));
}

const questionCard = onFix => (question, index) => {
	const { success, correct, answered, averageMs, first, silent, highlight } = question;
	const votes = Math.max(1, answered);
	const fixButton = h("button", { class: "button quiet fix-button", "aria-label": `Corriger ou annuler la question ${index + 1}`, onclick: () => onFix(index) }, "Corriger ou annuler");
	if (question.isVoid) {
		return h("li", { class: "question-card" },
			h("div", { class: "question-title" },
				h("h3", {}, `${index + 1}. ${question.text || "Question en image"}`),
				h("span", { class: "highlight" }, "Annulée")),
			h("p", { class: "muted" }, "Elle ne compte pour personne."),
			fixButton);
	}
	return h("li", { class: "question-card" },
		h("div", { class: "question-title" },
			h("h3", {}, `${index + 1}. ${question.text || "Question en image"}`),
			highlight ? h("span", { class: `highlight ${highlight}` }, HIGHLIGHTS[highlight]) : null),
		h("p", {}, h("strong", {}, answered === 0 ? "Aucune réponse" : correct === 0 ? "Personne n'a trouvé" : `${correct} sur ${answered} ${correct > 1 ? "ont" : "a"} trouvé`), answered > 0 ? ` (${formatPercent(success)}), en ${formatSeconds(averageMs)} en moyenne` : ""),
		h("ul", { class: "vote-list" }, question.answers.map((answer, choice) => h("li", { class: answer.correct ? "is-correct" : "" },
			badge(keyOf(answer, choice)),
			h("span", { class: "vote-text" }, answer.text, answer.correct ? h("span", { class: "tick", role: "img", "aria-label": "Bonne réponse" }, " ✓") : null),
			h("span", { class: "vote-track" }, h("span", { class: "vote-share", style: { transform: `scaleX(${answer.votes / votes})` } })),
			h("strong", {}, String(answer.votes))))),
		first ? h("p", { class: "first" }, avatar(first.avatar), h("span", {}, h("strong", {}, first.name), ` a trouvé en premier, en ${formatSeconds(first.elapsed)}`)) : null,
		silent.length > 0 ? h("p", { class: "muted" }, `Sans réponse (${silent.length}) : ${silent.join(", ")}`) : null,
		fixButton);
};

const resultGrid = ({ players, questions }) => h("div", { class: "table-scroll" }, h("table", { class: "result-grid" },
	h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Joueur"), questions.map((question, index) => h("th", { scope: "col", title: question.text }, String(index + 1))))),
	h("tbody", {}, players.map(player => h("tr", {}, h("th", { scope: "row" }, player.name), player.results.map(({ state }) => h("td", {}, mark(state))))))));

export function renderReport(report, { onBack, onExport, onFix, onShare }) {
	const { summary, awards, players, questions, areAwardsShared } = report;
	const isSeen = wanted => players.some(player => player.results.some(({ state }) => state === wanted));
	const legend = Object.keys(STATES).filter(state => !["absent", "void"].includes(state) || isSeen(state));
	return h("div", { class: "report" },
		h("div", { class: "report-head" },
			h("h1", {}, "Bilan de la partie"),
			h("div", { class: "row" },
				h("button", { class: "button", onclick: onBack }, "Retour au podium"),
				h("button", { class: "button", onclick: onExport }, "Exporter (CSV)"))),
		players.length === 0 || questions.length === 0
			? h("p", {}, "Aucune question n'est allée jusqu'à la correction : il n'y a rien à raconter.")
			: [
				keyFigures(summary),
				awards.length > 0 ? section("Récompenses", areAwardsShared ? "Les joueurs les voient dans leur bilan." : "À annoncer à voix haute, avant de les montrer sur les téléphones.",
					awardList(awards),
					areAwardsShared ? null : h("button", { class: "button quiet fix-button", onclick: onShare }, "Montrer les récompenses aux joueurs")) : null,
				section("Joueurs", "Clique sur une colonne pour trier, sur un joueur pour voir ses réponses. La réussite porte sur les réponses données.", playerTable(report)),
				section("Questions", null, h("ol", { class: "question-cards" }, questions.map(questionCard(onFix)))),
				section("Vue d'ensemble", null, h("p", { class: "legend" }, legend.map(state => h("span", {}, mark(state), ` ${STATES[state][1]}`))), resultGrid(report))
			]);
}
