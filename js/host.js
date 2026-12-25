// Écran de l'hôte : affiche la partie tenue par le serveur et lui envoie des commandes.

import { createRoom, hasSession, login } from "./api.js";
import { openEditor } from "./editor.js";
import { MAX_IMAGE_CHARS } from "./limits.js";
import { Link } from "./net.js";
import { serializeQuiz } from "./quiz.js";
import { loadDraft, loadHosted, saveHosted } from "./store.js";
import { avatar, badge, countdown, download, formatNumber, h, keepAwake, ordinal, plural, shape, toast } from "./ui.js";
import { qrcode } from "../vendor/qrcode.mjs";

const ENDINGS = {
	closed: "La salle est fermée.",
	expired: "La salle a expiré.",
	"unknown-room": "Ta salle précédente n'existe plus.",
	host: "Cette salle n'est plus la tienne.",
	abuse: "Trop de messages envoyés, la salle a coupé la liaison."
};

const formatPin = pin => `${pin.slice(0, 3)} ${pin.slice(3)}`;

function qrSvg(text) {
	const code = qrcode(0, "M");
	code.addData(text);
	code.make();
	const size = code.getModuleCount();
	let path = "";
	for (let row = 0; row < size; row++) {
		for (let column = 0; column < size; column++) {
			if (code.isDark(row, column)) {
				path += `M${column} ${row}h1v1h-1z`;
			}
		}
	}
	const namespace = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(namespace, "svg");
	svg.setAttribute("viewBox", `-3 -3 ${size + 6} ${size + 6}`);
	svg.setAttribute("class", "qr");
	svg.setAttribute("role", "img");
	svg.setAttribute("aria-label", "QR code pour rejoindre la salle");
	const drawing = document.createElementNS(namespace, "path");
	drawing.setAttribute("d", path);
	svg.append(drawing);
	return svg;
}

export function openHost(root) {
	let editor = null;
	let link = null;
	let pin = null;
	let view = null;
	let image = { id: null, src: null };
	let closed = false;
	let releaseScreen = null;
	let stopTimer = null;
	let uploading = false;
	// Images que ce navigateur n'a pas : la partie peut commencer sans elles.
	let unavailable = new Set();
	// Parties de l'écran mises à jour à chaque réponse, sans tout redessiner.
	let refreshLive = () => {};

	const wait = (text, ...more) => root.replaceChildren(h("div", { class: "stage player-center", role: "status" }, h("div", { class: "spinner" }), h("p", { class: "connecting" }, text), more));

	// --- Accès du propriétaire

	/** Le jeton gardé ici suffit pour reprendre une salle ; le mot de passe ne sert qu'à en préparer une autre. */
	async function enter(notice, isError) {
		const hosted = loadHosted();
		if (hosted) {
			connect(hosted);
			return;
		}
		wait("Chargement…");
		try {
			const isOpen = await hasSession();
			if (!closed) {
				await (isOpen ? prepare(notice, isError) : askPassword(notice));
			}
		}
		catch (error) {
			if (!closed) {
				askPassword(error.message);
			}
		}
	}

	function askPassword(problem = "") {
		const password = h("input", { id: "password", type: "password", autocomplete: "current-password", required: true });
		const remember = h("input", { type: "checkbox" });
		const error = h("p", { class: "form-error", role: "alert" }, problem);
		const submit = h("button", { class: "button primary big" }, "Entrer");
		root.replaceChildren(h("div", { class: "player stage" }, h("form", {
			class: "player-center join-form",
			onsubmit: async event => {
				event.preventDefault();
				submit.disabled = true;
				error.textContent = "";
				try {
					await login(password.value, remember.checked);
					if (!closed) {
						await prepare();
					}
				}
				catch (failure) {
					error.textContent = failure.message;
					password.select();
				}
				submit.disabled = false;
			}
		},
			h("h1", {}, "Espace animateur"),
			h("label", { for: "password" }, "Mot de passe"),
			password,
			h("label", { class: "check" }, remember, "Retenir sur cet appareil"),
			error,
			submit,
			h("a", { href: "#/" }, "Rejoindre une partie"))));
		password.focus();
	}

	async function prepare(message, isError = true) {
		const opened = await openEditor(root, { onStart: openRoom });
		if (closed) {
			opened.close();
			return;
		}
		editor = opened;
		if (message) {
			toast(message, isError);
		}
	}

	async function openRoom(quiz, options) {
		editor = null;
		const heavy = quiz.questions.findIndex(question => question.image?.length > MAX_IMAGE_CHARS);
		if (heavy >= 0) {
			await prepare(`L'image de la question ${heavy + 1} est trop lourde.`);
			return;
		}
		wait("Ouverture de la salle…");
		const light = serializeQuiz(quiz);
		light.questions.forEach((question, index) => {
			if (quiz.questions[index].image) {
				question.image = "à envoyer";
			}
			else {
				delete question.image;
			}
		});
		try {
			const hosted = await createRoom(light, options);
			saveHosted(hosted);
			if (!closed) {
				connect(hosted);
			}
		}
		catch (error) {
			if (closed) {
				return;
			}
			if (error.code === "session") {
				askPassword(error.message);
			}
			else {
				await prepare(error.message);
			}
		}
	}

	// --- Liaison avec la salle

	function connect(hosted) {
		pin = hosted.pin;
		view = null;
		unavailable = new Set();
		wait("Connexion à la salle…", h("a", { class: "button quiet", href: "#/" }, "Retour à l'accueil"));
		releaseScreen ??= keepAwake();
		link = new Link(pin, { hello: () => ({ t: "host", token: hosted.token, image: image.id }), isKnown: true, onMessage: receive, onStatus: showStatus });
	}

	function showStatus() {
		const connecting = root.querySelector(".connecting");
		if (connecting) {
			connecting.textContent = "La connexion est difficile, je réessaie… La partie est gardée sur le serveur.";
		}
		else if (view && !root.querySelector(".reconnecting")) {
			root.firstElementChild.prepend(h("div", { class: "reconnecting", role: "status" }, "Connexion perdue, je réessaie…"));
		}
	}

	function receive(message) {
		if (message.t === "view") {
			const isSameScreen = view?.phase === message.view.phase && view.index === message.view.index && !root.querySelector(".reconnecting");
			view = message.view;
			uploadImages();
			if (isSameScreen) {
				refreshLive();
			}
			else {
				render();
			}
		}
		else if (message.t === "image") {
			image = message;
			root.querySelector(".host-image")?.replaceChildren(picture());
		}
		else if (message.t === "csv") {
			download("quizroom-resultats.csv", message.text, "text/csv;charset=utf-8");
		}
		else if (message.t === "refused") {
			leaveRoom(message.reason);
		}
	}

	function leaveRoom(reason) {
		stopTimer?.();
		stopTimer = null;
		releaseScreen?.();
		releaseScreen = null;
		refreshLive = () => {};
		link = null;
		const notice = ENDINGS[reason] ?? "La salle a coupé la liaison.";
		// Coupée pour abus, la salle existe encore : on garde de quoi la reprendre.
		if (reason === "abuse") {
			root.replaceChildren(h("div", { class: "stage player-center" },
				h("h1", {}, "Liaison coupée"),
				h("p", {}, notice),
				h("button", { class: "button primary big", onclick: () => enter() }, "Reprendre")));
			return;
		}
		saveHosted(null);
		enter(notice, reason !== "closed");
	}

	/** Envoie au serveur les images qu'il attend, depuis le brouillon de ce navigateur. */
	async function uploadImages() {
		if (uploading || view.missingImages.every(id => unavailable.has(id))) {
			return;
		}
		uploading = true;
		const draft = await loadDraft();
		for (const id of view.missingImages) {
			const src = draft?.quiz.questions[Number(id.slice(3))]?.image;
			if (!src) {
				unavailable.add(id);
			}
			else {
				link?.send({ t: "image", id, src });
			}
		}
		uploading = false;
		refreshLive();
	}

	function send(message) {
		if (link?.send(message)) {
			link.probe();
		}
		else {
			toast("Pas encore reconnecté, réessaie dans un instant.", true);
		}
	}

	/** Chrono de l'étape ; vérifie la liaison si la suite tarde. */
	function startTimer(options) {
		let lateTimer = null;
		const stopCountdown = countdown({
			remaining: view.remaining,
			duration: view.duration,
			...options,
			onEnd: () => {
				lateTimer = setTimeout(() => link?.probe(), 1500);
			}
		});
		stopTimer = () => {
			stopCountdown();
			clearTimeout(lateTimer);
		};
	}

	const next = () => send({ t: "next", phase: view.phase, index: view.index });

	function kick(player) {
		if (confirm(`Retirer ${player.name} de la salle ?`)) {
			send({ t: "kick", id: player.id });
		}
	}

	// --- Affichage

	function render() {
		stopTimer?.();
		stopTimer = null;
		refreshLive = () => {};
		const screens = { lobby: renderLobby, ready: renderReady, question: renderQuestion, reveal: renderReveal, scores: renderScores, end: renderEnd };
		const [bar, refreshBar] = topBar();
		root.replaceChildren(h("div", { class: "stage host" }, bar, screens[view.phase]()));
		const refreshScreen = refreshLive;
		refreshLive = () => {
			refreshBar();
			refreshScreen();
		};
		refreshLive();
		root.querySelector("[data-next]")?.focus({ preventScroll: true });
	}

	/** Le texte du bouton dit l'état quand il est actif, l'action sinon. */
	function toggle(action, state, isOn, change) {
		const button = h("button", { class: "button quiet", onclick: () => change(!isOn()) });
		const show = () => {
			button.textContent = isOn() ? state : action;
			button.classList.toggle("active", isOn());
		};
		return [button, show];
	}

	function topBar() {
		const playing = !["lobby", "end"].includes(view.phase);
		const [lock, showLock] = toggle("Verrouiller l'entrée", "Entrée verrouillée", () => view.locked, value => send({ t: "lock", value }));
		const [hide, showHide] = toggle("Masquer les choix", "Choix masqués", () => view.options.hideChoices, value => send({ t: "hide", value }));
		return [h("header", { class: "host-bar" },
			h("strong", { class: "host-title" }, view.title),
			playing ? h("span", { class: "progress" }, `Question ${view.index + 1} / ${view.total}`) : null,
			h("span", { class: "host-pin" }, `Salle ${formatPin(pin)}`),
			h("div", { class: "row" },
				lock,
				playing ? hide : null,
				playing ? h("button", { class: "button quiet", onclick: () => confirm("Terminer la partie maintenant et afficher le podium ?") && send({ t: "finish" }) }, "Terminer") : null,
				h("button", { class: "button quiet", onclick: () => {
					if (confirm("Fermer la salle ? Tous les joueurs seront déconnectés.")) {
						send({ t: "close" });
					}
				} }, "Fermer la salle"))), () => {
			showLock();
			showHide();
		}];
	}

	function renderLobby() {
		const link = `${location.origin}${location.pathname}#/join/${pin}`;
		const count = h("h2", {});
		const players = h("ul", { class: "crowd" });
		// Seuls les joueurs qui changent sont redessinés : leur avatar saute sur place.
		const cards = new Map();
		const cardOf = player => {
			const state = `${player.name} ${player.avatar} ${player.online}`;
			if (cards.get(player.id)?.state !== state) {
				cards.set(player.id, { state, element: h("li", { class: `guest ${player.online ? "" : "offline"}` },
					avatar(player.avatar),
					h("span", { class: "guest-name" }, player.name),
					h("button", { class: "icon-button", "aria-label": `Retirer ${player.name}`, title: "Retirer", onclick: () => kick(player) }, "✕")) });
			}
			return cards.get(player.id).element;
		};
		const start = h("button", { class: "button primary big", "data-next": true, onclick: next }, "Commencer");
		refreshLive = () => {
			const all = view.players;
			const pending = view.missingImages.filter(id => !unavailable.has(id)).length;
			count.textContent = all.length === 0 ? "En attente des joueurs…" : plural(all.length, "joueur");
			start.disabled = pending > 0 || !all.some(player => player.online);
			start.textContent = pending > 0 ? `Envoi des images (${pending})…` : "Commencer";
			players.classList.toggle("dense", all.length > 12);
			const elements = all.map(cardOf);
			// Remettre en place un élément relancerait son animation : on ne touche que ce qui diffère.
			[...players.children].filter(child => !elements.includes(child)).forEach(child => child.remove());
			elements.forEach((element, index) => players.children[index] !== element && players.insertBefore(element, players.children[index] ?? null));
		};
		return h("div", { class: "lobby" },
			h("section", { class: "door" },
				h("p", {}, "Code de la salle"),
				h("p", { class: "door-pin" }, formatPin(pin)),
				qrSvg(link),
				h("p", { class: "door-link" }, link.replace(/^https?:\/\//, "")),
				h("button", { class: "button dark", onclick: async () => {
					try {
						await navigator.clipboard.writeText(link);
						toast("Lien copié.");
					}
					catch {
						toast("Copie refusée par le navigateur : sélectionne le lien à la main.", true);
					}
				} }, "Copier le lien")),
			h("section", { class: "waiting" },
				count,
				players,
				h("p", { class: "muted" }, "La partie vit sur le serveur : tu peux même fermer ton navigateur, puis revenir ici sans la perdre."),
				start));
	}

	const picture = () => (image.id === view.question.image ? h("img", { src: image.src, alt: "" }) : "");

	const statement = () => [
		view.question.text ? h("h1", { class: "host-question" }, view.question.text) : null,
		view.question.image ? h("div", { class: "host-image" }, picture()) : null
	];

	function renderReady() {
		const number = h("span", { class: "ready-number" });
		startTimer({ number });
		return h("div", { class: "host-ready" }, view.question.text ? h("h1", { class: "host-question" }, view.question.text) : null, number,
			h("p", {}, view.question.multiple ? "Plusieurs réponses possibles" : "Une seule bonne réponse"));
	}

	const answeredCount = () => view.players.filter(player => player.choices !== null).length;
	const ranking = () => [...view.players].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));

	/** Une ligne par joueur : son choix, ou seulement le fait qu'il a répondu. */
	function livePlayers(showResult) {
		const list = h("ul", { class: "live-list" });
		return [list, () => {
			const hidden = view.options.hideChoices && !showResult;
			list.replaceChildren(...view.players.map(player => {
				const hasAnswered = player.choices !== null;
				const state = !hasAnswered
					? h("span", { class: "muted" }, player.online ? (showResult ? "pas de réponse" : "réfléchit…") : "déconnecté")
					: hidden
						? h("span", { class: "answered" }, "a répondu")
						: h("span", { class: "live-choices" }, player.choices.map(badge));
				return h("li", { class: `${player.online ? "" : "offline"} ${showResult && hasAnswered ? (player.ok ? "ok" : "ko") : ""}` },
					avatar(player.avatar),
					h("span", { class: "live-name" }, player.name),
					state,
					showResult ? h("strong", {}, `+${formatNumber(player.gained)}`) : null,
					showResult ? null : h("button", { class: "icon-button", "aria-label": `Retirer ${player.name}`, title: "Retirer", onclick: () => kick(player) }, "✕"));
			}));
		}];
	}

	function answerGrid(showResult) {
		const bars = view.question.answers.map(() => h("div", { class: "vote-bar" }));
		const counts = view.question.answers.map(() => h("strong", { class: "vote-count" }));
		const grid = h("ul", { class: "host-answers" }, view.question.answers.map((answer, index) => h("li", {
			class: `answer answer-${index} ${showResult ? (answer.correct ? "correct" : "wrong") : ""}`
		}, bars[index], shape(index), h("span", {}, answer.text), showResult && answer.correct ? h("span", { class: "tick", role: "img", "aria-label": "Bonne réponse" }, "✓") : null, counts[index])));
		return [grid, () => {
			const visible = showResult || !view.options.hideChoices;
			const total = Math.max(1, answeredCount());
			bars.forEach((bar, index) => {
				const votes = view.players.filter(player => player.choices?.includes(index)).length;
				bar.style.transform = `scaleX(${visible ? votes / total : 0})`;
				counts[index].textContent = visible ? String(votes) : "";
			});
		}];
	}

	function renderQuestion() {
		const number = h("strong", { class: "timer-number" });
		const bar = h("div", { class: "timer-fill" });
		const count = h("h2", { role: "status" });
		const [list, refreshList] = livePlayers(false);
		const [grid, refreshGrid] = answerGrid(false);
		refreshLive = () => {
			count.textContent = `${answeredCount()} / ${plural(view.players.length, "réponse")}`;
			refreshList();
			refreshGrid();
		};
		startTimer({ number, bar });
		return h("div", { class: "host-play" },
			h("section", { class: "board" },
				h("div", { class: "timer" }, h("div", { class: "timer-track" }, bar), number),
				statement(), grid),
			h("aside", { class: "live" }, count, list,
				h("button", { class: "button", onclick: next }, "Arrêter le chrono")));
	}

	function renderReveal() {
		const [list, refreshList] = livePlayers(true);
		const [grid, refreshGrid] = answerGrid(true);
		refreshLive = () => {
			refreshList();
			refreshGrid();
		};
		const isLast = view.index === view.total - 1;
		const winners = view.players.filter(player => player.ok).length;
		return h("div", { class: "host-play" },
			h("section", { class: "board" }, statement(), grid,
				view.question.explanation ? h("p", { class: "explanation" }, view.question.explanation) : null),
			h("aside", { class: "live" },
				h("h2", {}, `${winners} / ${plural(view.players.length, "bonne réponse").replace(/bonne réponses/, "bonnes réponses")}`),
				list,
				h("button", { class: "button primary big", "data-next": true, onclick: next }, isLast ? "Voir le podium" : "Classement")));
	}

	function rankingTable(limit = Infinity) {
		return h("ol", { class: "ranking" }, ranking().slice(0, limit).map(player => h("li", { class: player.online ? "" : "offline" },
				h("span", { class: "rank" }, String(player.rank)),
				avatar(player.avatar),
				h("span", { class: "live-name" }, player.name),
				view.phase === "scores" && player.gained > 0 ? h("span", { class: "gained" }, `+${formatNumber(player.gained)}`) : null,
				h("strong", {}, formatNumber(player.score)))));
	}

	function renderScores() {
		const table = h("div", {});
		refreshLive = () => table.replaceChildren(rankingTable(10));
		return h("div", { class: "host-scores" },
			h("h1", {}, "Classement"),
			table,
			h("button", { class: "button primary big", "data-next": true, onclick: next }, "Question suivante"));
	}

	function renderEnd() {
		const podium = ranking().slice(0, 3);
		// Sur l'estrade : deuxième à gauche, premier au centre, troisième à droite.
		const steps = [podium[1], podium[0], podium[2]].filter(Boolean).map(player => h("li", { class: `step step-${player.rank}` },
			avatar(player.avatar),
			h("strong", { class: "step-name" }, player.name),
			h("span", {}, plural(player.score, "point")),
			h("div", { class: "step-block" }, ordinal(player.rank))));
		return h("div", { class: "host-end" },
			h("h1", {}, "Podium"),
			h("ol", { class: "podium" }, steps),
			view.players.length > 3 ? rankingTable() : null,
			h("div", { class: "row" },
				h("button", { class: "button primary big", "data-next": true, onclick: () => send({ t: "replay" }) }, "Rejouer avec les mêmes joueurs"),
				h("button", { class: "button big", onclick: () => send({ t: "csv" }) }, "Exporter les résultats (CSV)")));
	}

	enter();

	return {
		close() {
			closed = true;
			stopTimer?.();
			releaseScreen?.();
			link?.close();
			editor?.close();
		}
	};
}
