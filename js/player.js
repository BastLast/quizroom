// Écran du joueur : affiche la vue envoyée par l'hôte et lui renvoie les réponses.

import { avatarEditor, loadAvatar } from "./avatar-editor.js";
import { cleanName } from "./game.js";
import { AVATAR_SEND_MS, MAX_NAME_LENGTH, PROBE_IMAGE_MS, PROBE_MS } from "./limits.js";
import { Link } from "./net.js";
import { crowdList, formatPin, invitation, podium } from "./pieces.js";
import { isDirectImage } from "./quiz.js";
import { renderPlayerReport } from "./player-report.js";
import { loadSession, readItem, saveSession, writeItem } from "./store.js";
import { avatar, badge, countdown, formatNumber, h, keepAwake, ordinal, plural, shape } from "./ui.js";

const REFUSALS = {
	kicked: "L'animateur t'a retiré de la salle.",
	locked: "La salle est verrouillée : l'animateur n'accepte plus de nouveaux joueurs.",
	full: "La salle est pleine.",
	name: "Ce pseudo n'est pas utilisable.",
	replaced: "Tu as rejoint cette salle depuis un autre onglet.",
	closed: "L'animateur a fermé la salle.",
	"unknown-room": "Aucune salle ouverte avec ce code. Vérifie-le auprès de l'animateur.",
	gone: "Cette partie est terminée, la salle n'existe plus.",
	expired: "La salle est fermée : plus personne n'y jouait.",
	abuse: "Trop de messages envoyés, la salle a coupé la liaison.",
	unreachable: "Connexion impossible. Vérifie ton réseau et réessaie."
};
const FINAL = new Set(["kicked", "closed", "expired", "gone", "replaced", "abuse"]);
// Il n'y a plus rien à reprendre après ces refus.
const FORGET = new Set(["closed", "expired", "gone"]);
const NAME = "quizroom-name";
const REPORT = "quizroom-report";
// Une étape qui n'arrive pas après la fin du chrono trahit une liaison morte.
const LATE_MS = 1500;

/** Un jeton secret par salle, pour retrouver son score après une coupure. */
function tokenFor(pin) {
	const saved = loadSession();
	if (saved?.pin === pin) {
		return { token: saved.token, known: true };
	}
	const token = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, "0")).join("");
	return { token, known: false };
}

export function openPlayer(root, pin) {
	const { token, known } = tokenFor(pin);
	let link = null;
	let view = null;
	let image = { id: null, src: null };
	// Réponse donnée mais pas encore confirmée par la salle : elle repart après une coupure.
	let pending = null;
	let stopTimer = null;
	// Le classement déplié le reste si une correction arrive.
	let isBoardOpen = false;
	// Bilan ouvert, et questions dépliées : gardés quand l'animateur corrige une réponse.
	let isReportOpen = readReport();
	const openedQuestions = new Set();
	let avatarTimer = null;
	// Volet ouvert dans la salle d'attente ; il le reste après une reconnexion.
	let openPanel = null;
	let refreshCrowd = () => {};
	const releaseScreen = keepAwake();

	const show = (...content) => {
		stopTimer?.();
		stopTimer = null;
		root.replaceChildren(h("div", { class: `player stage ${view?.phonesOnly ? "phones" : ""}` }, ...content));
	};

	function stop() {
		clearTimeout(avatarTimer);
		link?.close();
		link = null;
	}

	const probe = () => link?.probe(view?.image && image.id !== view.image ? PROBE_IMAGE_MS : PROBE_MS);

	/** Chrono de l'étape ; vérifie la liaison si la suite tarde. */
	function startTimer(options) {
		let lateTimer = null;
		const stopCountdown = countdown({
			remaining: view.remaining,
			duration: view.duration,
			...options,
			onEnd: () => {
				options.onEnd?.();
				lateTimer = setTimeout(probe, LATE_MS);
			}
		});
		stopTimer = () => {
			stopCountdown();
			clearTimeout(lateTimer);
		};
	}

	/** Pendant l'attente, l'animateur voit l'avatar changer, sans un message par clic. */
	function sendAvatar() {
		root.querySelector(".player-bar .avatar")?.replaceWith(avatar(loadAvatar()));
		avatarTimer ??= setTimeout(() => {
			avatarTimer = null;
			if (view?.phase === "lobby") {
				link?.send({ t: "avatar", avatar: loadAvatar() });
			}
		}, AVATAR_SEND_MS);
	}

	function askName(problem = "") {
		stop();
		const name = h("input", { id: "name", value: readItem(NAME) ?? "", maxlength: MAX_NAME_LENGTH, autocomplete: "nickname", required: true });
		show(h("form", {
			class: "player-center join-form",
			onsubmit: event => {
				event.preventDefault();
				const cleaned = cleanName(name.value);
				if (cleaned) {
					writeItem(NAME, cleaned);
					connect(cleaned);
				}
			}
		},
			h("p", { class: "pin-tag" }, `Salle ${formatPin(pin)}`),
			h("label", { for: "name" }, "Ton pseudo"),
			name,
			h("p", { class: "form-error", role: "alert" }, problem),
			h("button", { class: "button primary big" }, "Entrer"),
			// L'atelier d'avatar attend dans la salle : personne ne doit retarder la partie pour le sien.
			h("p", { class: "muted" }, "Tu pourras changer de personnage une fois dans la salle."),
			h("a", { href: "#/" }, "Changer de salle")));
		if (!name.value) {
			name.focus();
		}
	}

	function showStopped(reason) {
		stop();
		show(h("div", { class: "player-center" },
			h("h1", {}, "Partie quittée"),
			h("p", { role: "alert" }, REFUSALS[reason]),
			h("a", { class: "button primary", href: "#/" }, "Retour à l'accueil")));
	}

	function refuse(refusal) {
		const reason = refusal === "unknown-room" && (known || view) ? "gone" : refusal;
		if (FORGET.has(reason)) {
			saveSession(null);
		}
		else if (reason === "kicked") {
			// Le jeton reste : recharger la page ne suffit pas pour revenir.
			saveSession({ pin, token, isKicked: true });
		}
		if (FINAL.has(reason)) {
			showStopped(reason);
		}
		else {
			askName(REFUSALS[reason] ?? "Connexion refusée.");
		}
	}

	function connect(name) {
		show(h("div", { class: "player-center", role: "status" }, h("div", { class: "spinner" }), h("p", { class: "connecting" }, "Connexion à la salle…"),
			h("a", { class: "button quiet", href: "#/" }, "Quitter")));
		link = new Link(pin, {
			hello: () => ({ t: "hello", token, name, avatar: loadAvatar(), image: image.id }),
			isKnown: known,
			onMessage: receive,
			onStatus: status => (status === "unreachable" ? refuse(status) : showReconnecting(status === "busy"))
		});
	}

	function showReconnecting(isBusy) {
		const connecting = root.querySelector(".connecting");
		if (connecting) {
			connecting.textContent = isBusy ? "Beaucoup de monde arrive en même temps, ton tour vient…" : "La connexion est difficile, je réessaie…";
		}
		else if (view && !root.querySelector(".reconnecting")) {
			root.firstElementChild.prepend(h("div", { class: "reconnecting", role: "status" }, "Connexion perdue, je réessaie… Ton score est gardé."));
		}
	}

	function receive(message) {
		if (message?.t === "view") {
			// L'animateur vient de partager le classement : il s'ouvre tout seul, et se replie si on veut.
			isBoardOpen = message.view.phase === "end" && (isBoardOpen || Boolean(message.view.isRankingShared && !view?.isRankingShared));
			view = message.view;
			saveSession({ pin, token });
			const isWaiting = view.phase === "question" && view.choices === null && pending?.index === view.index;
			if (!isWaiting) {
				pending = null;
			}
			if (view.phase !== "end" && isReportOpen) {
				setReportOpen(false);
			}
			if (isReportOpen) {
				askReport();
			}
			else {
				render();
			}
			if (isWaiting) {
				sendAnswer();
			}
		}
		else if (message?.t === "image" && isDirectImage(message.src)) {
			image = { id: message.id, src: message.src };
			root.querySelector(".player-image")?.replaceChildren(picture());
		}
		else if (message?.t === "crowd" && view?.phase === "lobby") {
			refreshCrowd(message.crowd);
		}
		else if (message?.t === "progress" && view?.phase === "question" && view.index === message.index && view.choices) {
			root.querySelector(".player-status").textContent = progressText(message);
		}
		else if (message?.t === "report" && view?.phase === "end" && isReportOpen) {
			showReport(message.report);
		}
		else if (message?.t === "refused") {
			refuse(message.reason);
		}
	}

	/** Repère de la forme et de la couleur ; « Aucune bonne réponse » est toujours la dernière. */
	const isNone = index => Boolean(view.offersNone) && index === view.answers.length - 1;
	const keyOf = index => (isNone(index) ? "none" : index);

	const picture = () => (image.id === view.image ? h("img", { src: image.src, alt: "" }) : "");

	const progressText = ({ answered, count }) => (answered < count ? `${answered} sur ${count} ${answered > 1 ? "ont" : "a"} répondu` : "Tout le monde a répondu");

	const step = () => h("p", { class: "player-step" }, `Question ${view.index + 1} sur ${view.total}`);

	const header = () => h("header", { class: "player-bar" },
		avatar(view.avatar),
		h("strong", {}, view.name),
		view.index >= 0 && view.phase !== "end" ? h("span", {}, `${view.index + 1} / ${view.total}`) : null,
		h("span", { class: "score" }, `${formatNumber(view.score)} pts`));

	/** Ce que l'animateur a changé au score depuis la dernière question. */
	const corrections = () => (view.fixes?.length > 0 ? h("div", { class: "corrections", role: "status" }, view.fixes.map(({ number, change, isVoid }) => h("p", {},
		`L'animateur a ${isVoid ? "annulé" : "corrigé"} la question ${number} : `, h("strong", {}, change > 0 ? `+${plural(change, "point")}` : `${plural(-change, "point")} en moins`)))) : null);

	const illustration = () => (view.image ? h("div", { class: "player-image" }, picture()) : null);

	const statement = () => [
		view.text ? h("h1", { class: "player-question" }, view.text) : null,
		illustration()
	];

	function render() {
		if (view.phonesOnly && ["lobby", "ready", "scores"].includes(view.phase)) {
			({ lobby: renderCrowd, ready: renderReady, scores: renderScores })[view.phase]();
		}
		else if (view.phase === "lobby") {
			show(header(), h("div", { class: "player-center" },
				h("h1", {}, "Tu es dans la salle !"),
				h("p", {}, `${view.title}. La partie commence dès que l'animateur la lance.`),
				avatarEditor({ onChange: sendAvatar }),
				h("p", { class: "muted" }, "Si ta connexion coupe, reviens sur le site : ta place est gardée.")));
			// Une retouche perdue dans une coupure ou au lancement de la partie précédente repart ici.
			if (view.avatar !== loadAvatar()) {
				sendAvatar();
			}
		}
		else if (view.phase === "ready") {
			const number = h("span", { class: "ready-number" });
			show(header(), h("div", { class: "player-center" }, statement(), number, view.text ? null : h("p", {}, "Regarde l'écran, la question arrive.")));
			startTimer({ number });
		}
		else if (view.phase === "question") {
			renderQuestion();
		}
		else if (view.phase === "end" && view.board) {
			renderPodium();
		}
		else if (view.phase === "end") {
			show(header(), h("div", { class: "player-center" },
				corrections(),
				h("p", {}, "Partie terminée"),
				h("div", { class: "avatar-final" }, avatar(view.avatar)),
				h("p", { class: `final-rank rank-${view.rank}` }, ordinal(view.rank)),
				h("p", {}, `sur ${plural(view.playerCount, "joueur")}, avec ${plural(view.score, "point")}`),
				reportButton(),
				h("button", { class: "button quiet", onclick: leave }, "Quitter la salle")));
		}
		else {
			renderResult();
		}
	}

	// --- Sans grand écran : une seule information forte par étape.

	function renderCrowd() {
		const count = h("h1", { role: "status" });
		const [list, refreshList] = crowdList();
		refreshCrowd = crowd => {
			count.textContent = `${plural(crowd.length, "joueur")} dans la salle`;
			refreshList(crowd);
		};
		refreshCrowd(view.crowd);
		const panel = h("div", { class: "panel" });
		const panels = {
			avatar: ["Mon avatar", () => avatarEditor({ onChange: sendAvatar })],
			invite: ["Inviter quelqu'un", () => invitation(pin)]
		};
		const buttons = Object.entries(panels).map(([key, [label]]) => h("button", { class: "button quiet", "data-panel": key, onclick: () => open(openPanel === key ? null : key) }, label));
		function open(key) {
			openPanel = key;
			buttons.forEach(button => button.setAttribute("aria-expanded", String(button.dataset.panel === key)));
			panel.replaceChildren(...(key ? [panels[key][1]()] : []));
		}
		open(openPanel);
		show(header(), h("div", { class: "player-crowd" },
			count,
			h("p", {}, "L'animateur va lancer la partie."),
			h("div", { class: "row" }, buttons),
			panel,
			list));
		if (view.avatar !== loadAvatar()) {
			sendAvatar();
		}
	}

	function renderReady() {
		const number = h("span", { class: "ready-number" });
		show(h("div", { class: "player-center" }, step(), statement(), number));
		startTimer({ number });
	}

	/** Les lignes du classement ; un trait marque les places sautées. */
	const board = rows => h("ol", { class: "ranking" }, rows.map((row, index) => h("li", {
		class: `${row.isMe ? "me" : ""} ${index > 0 && row.position > rows[index - 1].position + 1 ? "after-gap" : ""}`, "aria-current": row.isMe ? "true" : null
	},
		h("span", { class: "rank" }, String(row.rank)),
		avatar(row.avatar),
		h("span", { class: "live-name" }, row.name),
		h("strong", {}, formatNumber(row.score)))));

	function renderScores() {
		const { move } = view;
		show(h("div", { class: "player-center" },
			corrections(),
			h("h1", {}, `Tu es ${ordinal(view.rank)}`),
			move ? h("p", { class: move > 0 ? "move-up" : "" }, move > 0 ? `▲ ${plural(move, "place")} de mieux` : `▼ ${plural(-move, "place")} de moins`) : null,
			board(view.board)));
	}

	function renderPodium() {
		const isOnPodium = view.board.slice(0, 3).some(row => row.isMe);
		const all = h("div", { class: "panel" }, board(view.board));
		const toggle = h("button", { class: "button quiet", onclick: () => {
			isBoardOpen = !isBoardOpen;
			showBoard();
		} });
		const showBoard = () => {
			all.hidden = !isBoardOpen;
			toggle.setAttribute("aria-expanded", String(isBoardOpen));
			toggle.textContent = isBoardOpen ? "Replier le classement" : "Voir tout le classement";
		};
		showBoard();
		show(h("div", { class: "player-center" },
			corrections(),
			h("h1", {}, isOnPodium ? `Bravo, tu finis ${ordinal(view.rank)} !` : `Tu finis ${ordinal(view.rank)}`),
			isOnPodium ? null : h("p", {}, plural(view.score, "point")),
			podium(view.board),
			reportButton(),
			view.board.length > 3 ? [toggle, all] : null,
			h("button", { class: "link", onclick: leave }, "Quitter la salle")));
	}

	// --- Bilan, à la fin

	function setReportOpen(isOpen) {
		isReportOpen = isOpen;
		if (!isOpen) {
			openedQuestions.clear();
		}
		try {
			sessionStorage.setItem(REPORT, isOpen ? pin : "");
		}
		catch {
			// Stockage refusé : un rechargement ramène au podium.
		}
	}

	function readReport() {
		try {
			return sessionStorage.getItem(REPORT) === pin;
		}
		catch {
			return false;
		}
	}

	/** Hors connexion, la demande repart avec la vue reçue au retour. */
	function askReport() {
		link?.send({ t: "report" });
		probe();
	}

	const reportButton = () => {
		const button = h("button", { class: "button primary big", onclick: () => {
			button.disabled = true;
			button.textContent = "Chargement…";
			setReportOpen(true);
			askReport();
		} }, "Bilan de la partie");
		return button;
	};

	function showReport(report) {
		const isUpdate = Boolean(root.querySelector(".player-report"));
		show(h("div", { class: "player-report" }, corrections(), renderPlayerReport(report, {
			opened: openedQuestions,
			onBack: () => {
				setReportOpen(false);
				render();
				window.scrollTo(0, 0);
			}
		})));
		if (!isUpdate) {
			window.scrollTo(0, 0);
		}
	}

	// --- Étapes communes

	function renderQuestion() {
		const number = h("strong", { class: "timer-number" });
		const bar = h("div", { class: "timer-fill" });
		const picked = new Set(view.choices ?? pending?.choices ?? []);
		const done = view.choices !== null || pending !== null;
		const status = h("p", { class: "player-status", role: "status" }, view.choices ? (view.progress ? progressText(view.progress) : "Réponse envoyée. Attends les autres.") : pending ? "Envoi…" : view.multiple ? "Plusieurs réponses possibles." : "Choisis une réponse.");
		const buttons = view.answers.map((text, index) => h("button", {
			class: `answer answer-${keyOf(index)} ${text ? "" : "only-shape"}`, "aria-pressed": String(picked.has(index)), disabled: done, onclick: () => pick(index)
		}, shape(keyOf(index)), text ? h("span", {}, text) : null));
		const validate = view.multiple && !done ? h("button", { class: "button primary big", disabled: true, onclick: () => send() }, "Valider") : null;

		function pick(index) {
			if (!view.multiple) {
				picked.clear();
			}
			if (!picked.delete(index)) {
				[...picked].filter(other => isNone(index) || isNone(other)).forEach(other => picked.delete(other));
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
			pending = { index: view.index, choices: [...picked] };
			[...buttons, validate].forEach(button => button && (button.disabled = true));
			status.textContent = sendAnswer() ? "Envoi…" : "Réponse gardée, elle part dès le retour de la connexion.";
		}

		show(view.phonesOnly ? step() : header(),
			h("div", { class: "timer" }, h("div", { class: "timer-track" }, bar), number),
			h("div", { class: "player-statement" }, statement()),
			status,
			h("div", { class: `player-answers ${buttons.length > 4 ? "many" : ""}` }, buttons),
			validate);
		startTimer({
			number,
			bar,
			onEnd: () => {
				[...buttons, validate].forEach(button => button && (button.disabled = true));
				status.textContent = "Temps écoulé.";
			}
		});
	}

	/** Envoie la réponse en attente. La salle ignore un doublon. */
	function sendAnswer() {
		const isSent = Boolean(link?.send({ t: "answer", ...pending }));
		probe();
		return isSent;
	}

	function renderResult() {
		if (view.isVoid) {
			show(header(), corrections(), h("div", { class: `player-center result ${view.isRevealImage ? "with-photo" : ""}`, role: "status" },
				h("h1", {}, "Question annulée"),
				h("p", {}, "Elle ne compte pour personne."),
				view.isRevealImage ? illustration() : null,
				h("p", { class: "place" }, `${ordinal(view.rank)} sur ${view.playerCount}`)));
			return;
		}
		const answered = view.choices !== null;
		const verdict = view.ok ? "Bonne réponse" : answered ? "Mauvaise réponse" : "Pas de réponse";
		const right = view.correct.map(index => h("li", {}, badge(keyOf(index)), view.answers[index]));
		const hadNone = view.correct.some(isNone);
		show(header(), corrections(), h("div", { class: `player-center result ${view.ok ? "result-ok" : "result-ko"} ${view.isRevealImage ? "with-photo" : ""}`, role: "status" },
			h("h1", {}, verdict),
			h("p", { class: "gain" }, `+${formatNumber(view.gained)}`),
			view.isRevealImage ? illustration() : null,
			view.streak > 1 && !view.phonesOnly ? h("p", {}, `${view.streak} bonnes réponses d'affilée`) : null,
			hadNone ? h("p", {}, "Il n'y avait pas de bonne réponse.") : view.ok && !view.phonesOnly ? null : [view.ok ? null : h("p", { class: "muted" }, view.correct.length === 1 ? "La bonne réponse" : view.multiple ? "Il fallait choisir" : "Les réponses acceptées"), h("ul", { class: "right-answers" }, right)],
			view.explanation ? h("p", { class: "explanation" }, view.explanation) : null,
			view.phonesOnly ? h("p", { class: "place" }, foundText()) : h("p", { class: "place" }, `${ordinal(view.rank)} sur ${view.playerCount}`,
				view.ahead?.gap > 0 ? `, à ${plural(view.ahead.gap, "point")} de ${view.ahead.name}` : "")));
	}

	function foundText() {
		if (view.found === 0) {
			return "Personne n'a trouvé";
		}
		return view.found === view.present ? "Tout le monde a trouvé" : `${view.found} sur ${view.present} ${view.found > 1 ? "ont" : "a"} trouvé`;
	}

	function leave() {
		link?.send({ t: "leave" });
		// Proposé seulement à la fin : il n'y a plus rien à reprendre.
		saveSession(null);
		// Laisse le message partir avant de couper la liaison.
		const leaving = link;
		link = null;
		setTimeout(() => leaving?.close(), 300);
		location.hash = "#/";
	}

	if (known) {
		connect(readItem(NAME) ?? "Joueur");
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
