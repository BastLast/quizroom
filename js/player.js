// Écran du joueur : affiche la vue envoyée par l'hôte et lui renvoie les réponses.

import { cleanName } from "./game.js";
import { MAX_NAME_LENGTH } from "./limits.js";
import { Link } from "./net.js";
import { isDirectImage } from "./quiz.js";
import { countdown, formatNumber, h, keepAwake, ordinal, plural, shape, toast } from "./ui.js";

const REFUSALS = {
	kicked: "L'animateur t'a retiré de la salle.",
	locked: "La salle est verrouillée : l'animateur n'accepte plus de nouveaux joueurs.",
	full: "La salle est pleine.",
	name: "Ce pseudo n'est pas utilisable.",
	replaced: "Tu as rejoint cette salle depuis un autre onglet.",
	closed: "L'animateur a fermé la salle.",
	"unknown-room": "Aucune salle ouverte avec ce code. Vérifie-le auprès de l'animateur.",
	expired: "La salle est fermée : plus personne n'y jouait.",
	busy: "Trop de connexions depuis ton réseau. Réessaie dans une minute.",
	abuse: "Trop de messages envoyés, la salle a coupé la liaison.",
	unreachable: "Connexion impossible. Vérifie ton réseau et réessaie."
};
const FINAL = new Set(["kicked", "closed", "expired", "replaced", "abuse"]);

const read = key => {
	try {
		return localStorage.getItem(key);
	}
	catch {
		return null;
	}
};
const write = (key, value) => {
	try {
		localStorage.setItem(key, value);
	}
	catch {
		// Navigation privée stricte : on joue sans reprise après rechargement.
	}
};

/** Un jeton secret par salle, pour retrouver son score après une coupure. */
function tokenFor(pin) {
	const saved = read("quizroom-session")?.split(":");
	if (saved?.[0] === pin) {
		return { token: saved[1], known: true };
	}
	const token = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, "0")).join("");
	return { token, known: false };
}

export function openPlayer(root, pin) {
	const { token, known } = tokenFor(pin);
	let link = null;
	let view = null;
	let image = { index: -1, src: null };
	let stopTimer = null;
	const releaseScreen = keepAwake();

	const show = (...content) => {
		stopTimer?.();
		stopTimer = null;
		root.replaceChildren(h("div", { class: "player stage" }, ...content));
	};

	function stop() {
		link?.close();
		link = null;
	}

	function askName(problem = "") {
		stop();
		const name = h("input", { id: "name", value: read("quizroom-name") ?? "", maxlength: MAX_NAME_LENGTH, autocomplete: "nickname", required: true });
		show(h("form", {
			class: "player-center join-form",
			onsubmit: event => {
				event.preventDefault();
				const cleaned = cleanName(name.value);
				if (cleaned) {
					write("quizroom-name", cleaned);
					connect(cleaned);
				}
			}
		},
			h("p", { class: "pin-tag" }, `Salle ${pin.slice(0, 3)} ${pin.slice(3)}`),
			h("label", { for: "name" }, "Ton pseudo"),
			name,
			h("p", { class: "form-error", role: "alert" }, problem),
			h("button", { class: "button primary big" }, "Entrer"),
			h("a", { href: "#/" }, "Changer de salle")));
		name.focus();
	}

	function showStopped(reason) {
		stop();
		show(h("div", { class: "player-center" },
			h("h1", {}, "Partie quittée"),
			h("p", { role: "alert" }, REFUSALS[reason]),
			h("a", { class: "button primary", href: "#/" }, "Retour à l'accueil")));
	}

	function refuse(reason) {
		if (FINAL.has(reason)) {
			showStopped(reason);
		}
		else {
			askName(REFUSALS[reason] ?? "Connexion refusée.");
		}
	}

	function connect(name) {
		show(h("div", { class: "player-center", role: "status" }, h("div", { class: "spinner" }), h("p", {}, "Connexion à la salle…")));
		link = new Link(pin, {
			hello: { t: "hello", token, name },
			onMessage: receive,
			onStatus: status => (status === "reconnecting" ? showReconnecting() : refuse(status))
		});
	}

	function showReconnecting() {
		if (view && !root.querySelector(".reconnecting")) {
			root.firstElementChild.prepend(h("div", { class: "reconnecting", role: "status" }, "Connexion perdue, je réessaie…"));
		}
	}

	function receive(message) {
		if (message?.t === "view") {
			view = message.view;
			write("quizroom-session", `${pin}:${token}`);
			render();
		}
		else if (message?.t === "image" && isDirectImage(message.src)) {
			image = { index: message.index, src: message.src };
			root.querySelector(".player-image")?.replaceChildren(picture());
		}
		else if (message?.t === "refused") {
			refuse(message.reason);
		}
	}

	const picture = () => (image.index === view.index && image.src ? h("img", { src: image.src, alt: "" }) : "");

	const header = () => h("header", { class: "player-bar" },
		h("strong", {}, view.name),
		view.index >= 0 && view.phase !== "end" ? h("span", {}, `${view.index + 1} / ${view.total}`) : null,
		h("span", { class: "score" }, `${formatNumber(view.score)} pts`));

	const statement = () => [
		view.text ? h("h1", { class: "player-question" }, view.text) : null,
		view.hasImage ? h("div", { class: "player-image" }, picture()) : null
	];

	function render() {
		if (view.phase === "lobby") {
			show(header(), h("div", { class: "player-center" },
				h("h1", {}, "Tu es dans la salle !"),
				h("p", {}, `${view.title}. La partie commence dès que l'animateur la lance.`),
				h("p", { class: "muted" }, "Garde cette page ouverte."),
				h("button", { class: "button quiet", onclick: leave }, "Quitter la salle")));
		}
		else if (view.phase === "ready") {
			const number = h("span", { class: "ready-number" });
			show(header(), h("div", { class: "player-center" }, statement(), number, view.text ? null : h("p", {}, "Regarde l'écran, la question arrive.")));
			stopTimer = countdown({ remaining: view.remaining, duration: view.duration, number });
		}
		else if (view.phase === "question") {
			renderQuestion();
		}
		else if (view.phase === "end") {
			show(header(), h("div", { class: "player-center" },
				h("p", {}, "Partie terminée"),
				h("p", { class: `final-rank rank-${view.rank}` }, ordinal(view.rank)),
				h("p", {}, `sur ${plural(view.playerCount, "joueur")}, avec ${plural(view.score, "point")}`),
				h("button", { class: "button quiet", onclick: leave }, "Quitter la salle")));
		}
		else {
			renderResult();
		}
	}

	function renderQuestion() {
		const number = h("strong", { class: "timer-number" });
		const bar = h("div", { class: "timer-fill" });
		const picked = new Set(view.choices ?? []);
		const done = view.choices !== null;
		const status = h("p", { class: "player-status", role: "status" }, done ? "Réponse envoyée. Attends les autres." : view.multiple ? "Plusieurs réponses possibles." : "Choisis une réponse.");
		const buttons = view.answers.map((text, index) => h("button", {
			class: `answer answer-${index} ${text ? "" : "only-shape"}`, "aria-pressed": String(picked.has(index)), disabled: done, onclick: () => pick(index)
		}, shape(index), text ? h("span", {}, text) : null));
		const validate = view.multiple && !done ? h("button", { class: "button primary big", disabled: true, onclick: () => send() }, "Valider") : null;

		function pick(index) {
			if (!view.multiple) {
				picked.clear();
			}
			if (!picked.delete(index)) {
				picked.add(index);
			}
			buttons.forEach((button, position) => button.setAttribute("aria-pressed", String(picked.has(position))));
			if (validate) {
				validate.disabled = picked.size === 0;
			}
			else {
				send();
			}
		}

		function send() {
			if (!link?.send({ t: "answer", index: view.index, choices: [...picked] })) {
				toast("Pas encore reconnecté, réessaie dans un instant.", true);
				return;
			}
			[...buttons, validate].forEach(button => button && (button.disabled = true));
			status.textContent = "Envoi…";
		}

		show(header(),
			h("div", { class: "timer" }, h("div", { class: "timer-track" }, bar), number),
			h("div", { class: "player-statement" }, statement()),
			status,
			h("div", { class: "player-answers" }, buttons),
			validate);
		stopTimer = countdown({
			remaining: view.remaining,
			duration: view.duration,
			number,
			bar,
			onEnd: () => {
				[...buttons, validate].forEach(button => button && (button.disabled = true));
				status.textContent = "Temps écoulé.";
			}
		});
	}

	function renderResult() {
		const answered = view.choices !== null;
		const verdict = view.ok ? "Bonne réponse" : answered ? "Mauvaise réponse" : "Pas de réponse";
		const right = view.correct.map(index => h("li", {}, h("span", { class: `badge answer-${index}` }, shape(index)), view.answers[index]));
		show(header(), h("div", { class: `player-center result ${view.ok ? "result-ok" : "result-ko"}`, role: "status" },
			h("h1", {}, verdict),
			h("p", { class: "gain" }, `+${formatNumber(view.gained)}`),
			view.streak > 1 ? h("p", {}, `${view.streak} bonnes réponses d'affilée`) : null,
			view.ok ? null : [h("p", { class: "muted" }, view.correct.length > 1 ? "Il fallait choisir" : "La bonne réponse"), h("ul", { class: "right-answers" }, right)],
			view.explanation ? h("p", { class: "explanation" }, view.explanation) : null,
			h("p", { class: "place" }, `${ordinal(view.rank)} sur ${view.playerCount}`,
				view.ahead?.gap > 0 ? `, à ${plural(view.ahead.gap, "point")} de ${view.ahead.name}` : "")));
	}

	function leave() {
		link?.send({ t: "leave" });
		// Laisse le message partir avant de couper la liaison.
		const leaving = link;
		link = null;
		setTimeout(() => leaving?.close(), 300);
		location.hash = "#/";
	}

	if (known && read("quizroom-name")) {
		connect(read("quizroom-name"));
	}
	else {
		askName();
	}

	return {
		close() {
			stopTimer?.();
			releaseScreen();
			stop();
		}
	};
}
