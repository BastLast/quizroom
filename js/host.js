// Écran de l'hôte : affiche la partie tenue par le serveur et lui envoie des commandes.

import { createRoom, hasSession, login } from "./api.js";
import { openEditor } from "./editor.js";
import { Link } from "./net.js";
import { applyCorrection, findImageProblem, IMAGE_FIELDS, imageById, serializeQuiz } from "./quiz.js";
import { describeEffect, openFix } from "./fix-view.js";
import { crowdList, formatPin, invitation, podium } from "./pieces.js";
import { renderReport } from "./report-view.js";
import { loadDraft, loadHosted, saveDraft, saveHosted } from "./store.js";
import { avatar, badge, countdown, download, formatNumber, h, keepAwake, keyOf, plural, shape, toast } from "./ui.js";

const ENDINGS = {
	closed: "La salle est fermée.",
	expired: "La salle a expiré.",
	"unknown-room": "Ta salle précédente n'existe plus.",
	host: "Cette salle n'est plus la tienne.",
	abuse: "Trop de messages envoyés, la salle a coupé la liaison."
};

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
	// Images déjà parties sur cette liaison : les renvoyer épuiserait la réserve de messages.
	const sent = new Set();
	// Le bilan ouvert le reste après une reconnexion ; le podium revient à la partie suivante.
	let isReportOpen = false;
	// Fenêtre « Corriger la réponse », quand elle est ouverte.
	let fixing = null;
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
		const problem = findImageProblem(quiz);
		if (problem) {
			await prepare(problem);
			return;
		}
		wait("Ouverture de la salle…");
		const light = serializeQuiz(quiz);
		light.questions.forEach((question, index) => {
			for (const { key } of IMAGE_FIELDS) {
				if (quiz.questions[index][key]) {
					question[key] = "à envoyer";
				}
				else {
					delete question[key];
				}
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
		link = new Link(pin, { hello: () => {
			sent.clear();
			return { t: "host", token: hosted.token, image: image.id };
		}, isKnown: true, onMessage: receive, onStatus: showStatus });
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
			const isSameStep = view?.phase === message.view.phase && view.index === message.view.index;
			const isSameScreen = isSameStep && view.revision === message.view.revision && !root.querySelector(".reconnecting");
			view = message.view;
			uploadImages();
			if (!isSameStep && fixing) {
				fixing.close();
				toast("La partie a repris, la correction est fermée.", true);
			}
			else if (fixing && root.querySelector(".reconnecting")) {
				// La demande en cours a pu se perdre : on repart de ce que dit la salle.
				fixing.close(true);
				toast("Connexion revenue. Vérifie la correction, et recommence si besoin.", true);
			}
			if (isSameScreen) {
				refreshLive();
			}
			else if (isSameStep && isReportOpen && root.querySelector(".report") && !root.querySelector(".reconnecting")) {
				// Une correction change les chiffres, pas l'écran.
				send({ t: "report" });
			}
			else {
				render();
			}
		}
		else if (message.t === "image") {
			image = message;
			root.querySelector(".host-image")?.replaceChildren(picture());
		}
		else if (message.t === "image-refused") {
			unavailable.add(message.id);
			refreshLive();
		}
		else if (message.t === "report" && view?.phase === "end" && isReportOpen) {
			showReport(message.report);
		}
		else if (message.t === "review") {
			fixing?.fill(message.questions);
		}
		else if (message.t === "preview") {
			fixing?.preview(message);
		}
		else if (message.t === "fixed") {
			finishFix(message);
		}
		else if (message.t === "csv") {
			download("quizroom-resultats.csv", message.text, "text/csv;charset=utf-8");
		}
		else if (message.t === "refused") {
			leaveRoom(message.reason);
		}
	}

	/** Ouvre la correction d'une question jouée ; la salle suspend l'enchaînement automatique tant qu'elle est ouverte. */
	function startFix(index) {
		fixing = openFix({
			index,
			keepsWaiting: view.options.autoAdvance && view.phase !== "end",
			onReview: () => send({ t: "review" }),
			onPreview: (question, correct, isVoid) => send({ t: "preview", index: question, correct, isVoid }),
			onApply: (question, correct, isVoid) => send({ t: "fix", index: question, correct, isVoid }),
			onClose: isCancelled => {
				fixing = null;
				if (isCancelled) {
					send({ t: "review-end" });
				}
			}
		});
	}

	async function finishFix({ index, up, down, question, isVoid, wasVoid }) {
		fixing?.close();
		const effect = describeEffect({ up, down });
		if (isVoid) {
			toast(`Question ${index + 1} annulée : ${effect} Ton quiz garde la question.`);
			return;
		}
		const draft = await loadDraft();
		const isInDraft = Boolean(draft) && applyCorrection(draft.quiz, question);
		if (isInDraft) {
			await saveDraft(draft);
		}
		toast(`Question ${index + 1} ${wasVoid ? "rétablie" : "corrigée"} : ${effect} ${isInDraft ? "Ton quiz est corrigé aussi." : "Dans l'éditeur, le quiz n'a pas changé : cette question n'y a pas été reconnue."}`);
	}

	const fixButton = () => h("button", { class: "button quiet fix-button", onclick: () => startFix(view.index) }, "Corriger ou annuler");

	function leaveRoom(reason) {
		fixing?.close();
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
		if (uploading || view.missingImages.every(id => unavailable.has(id) || sent.has(id))) {
			return;
		}
		uploading = true;
		const draft = await loadDraft();
		for (const id of view.missingImages) {
			const src = draft && imageById(draft.quiz, id);
			if (!src) {
				unavailable.add(id);
			}
			else if (!sent.has(id) && link?.send({ t: "image", id, src })) {
				sent.add(id);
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
		isReportOpen &&= view.phase === "end";
		if (isReportOpen) {
			send({ t: "report" });
		}
	}

	function showReport(report) {
		const isUpdate = Boolean(root.querySelector(".report"));
		root.querySelector(".host-end, .report").replaceWith(renderReport(report, {
			onBack: () => {
				isReportOpen = false;
				render();
			},
			onExport: () => send({ t: "csv" }),
			onFix: startFix,
			onShare: () => send({ t: "share-awards" })
		}));
		if (!isUpdate) {
			window.scrollTo(0, 0);
		}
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
				playing && !view.options.phonesOnly ? hide : null,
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
		const count = h("h2", {});
		const [players, refreshCrowd] = crowdList(kick);
		const start = h("button", { class: "button primary big", "data-next": true, onclick: next }, "Commencer");
		const without = h("p", { role: "status" });
		refreshLive = () => {
			const all = view.players;
			const pending = view.missingImages.filter(id => !unavailable.has(id)).length;
			const lost = view.missingImages.length - pending;
			without.textContent = lost > 0 ? `${plural(lost, "image")} ${lost > 1 ? "n'ont" : "n'a"} pas pu être ${lost > 1 ? "envoyées" : "envoyée"} : la partie se jouera sans.` : "";
			count.textContent = all.length === 0 ? "En attente des joueurs…" : plural(all.length, "joueur");
			start.disabled = pending > 0 || !all.some(player => player.online);
			start.textContent = pending > 0 ? `Envoi des images (${pending})…` : "Commencer";
			refreshCrowd(all);
		};
		return h("div", { class: "lobby" },
			invitation(pin),
			h("section", { class: "waiting" },
				count,
				players,
				h("p", { class: "muted" }, "La partie vit sur le serveur : tu peux même fermer ton navigateur, puis revenir ici sans la perdre."),
				without,
				h("div", { class: "host-next" }, start)));
	}

	const picture = () => (image.id === view.question.image ? h("img", { src: image.src, alt: "" }) : "");

	const title = () => (view.question.text ? h("h1", { class: "host-question" }, view.question.text) : null);
	const illustration = () => (view.question.image ? h("div", { class: "host-image" }, picture()) : null);
	const statement = () => [title(), illustration()];

	function renderReady() {
		const number = h("span", { class: "ready-number" });
		startTimer({ number });
		return h("div", { class: "host-ready" }, title(), number,
			h("p", {}, view.question.multiple ? "Plusieurs réponses possibles" : view.question.answers.at(-1).isNone ? "Une seule réponse à donner" : "Une seule bonne réponse"));
	}

	const answeredCount = () => view.players.filter(player => player.choices !== null).length;
	const ranking = () => [...view.players].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));

	/** Une ligne par joueur : son choix, ou seulement le fait qu'il a répondu. */
	function livePlayers(showResult) {
		const { isVoid } = view.question;
		const list = h("ul", { class: "live-list" });
		return [list, () => {
			const hidden = view.options.hideChoices && !showResult;
			list.replaceChildren(...view.players.map(player => {
				const hasAnswered = player.choices !== null;
				const state = !hasAnswered
					? h("span", { class: "muted" }, player.online ? (showResult ? "pas de réponse" : "réfléchit…") : "déconnecté")
					: hidden
						? h("span", { class: "answered" }, "a répondu")
						: h("span", { class: "live-choices" }, player.choices.map(choice => badge(keyOf(view.question.answers[choice], choice))));
				return h("li", { class: `${player.online ? "" : "offline"} ${showResult && hasAnswered && !isVoid ? (player.ok ? "ok" : "ko") : ""}` },
					avatar(player.avatar),
					h("span", { class: "live-name" }, player.name),
					state,
					showResult && !isVoid ? h("strong", {}, `+${formatNumber(player.gained)}`) : null,
					showResult ? null : h("button", { class: "icon-button", "aria-label": `Retirer ${player.name}`, title: "Retirer", onclick: () => kick(player) }, "✕"));
			}));
		}];
	}

	function answerGrid(showResult) {
		const isGraded = showResult && !view.question.isVoid;
		const bars = view.question.answers.map(() => h("div", { class: "vote-bar" }));
		const counts = view.question.answers.map(() => h("strong", { class: "vote-count" }));
		const grid = h("ul", { class: "host-answers" }, view.question.answers.map((answer, index) => h("li", {
			class: `answer answer-${keyOf(answer, index)} ${isGraded ? (answer.correct ? "correct" : "wrong") : ""}`
		}, bars[index], shape(keyOf(answer, index)), h("span", {}, answer.text), isGraded && answer.correct ? h("span", { class: "tick", role: "img", "aria-label": "Bonne réponse" }, "✓") : null, counts[index])));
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
				h("div", { class: "host-next" }, h("button", { class: "button", onclick: next }, "Arrêter le chrono"))));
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
		const explanation = view.question.explanation ? h("p", { class: "explanation" }, view.question.explanation) : null;
		return h("div", { class: "host-play" },
			// La photo d'après prend toute la place que le texte et les réponses laissent.
			view.question.isRevealImage
				? h("section", { class: "board board-photo" }, title(), h("div", { class: "photo-row" }, illustration(), h("div", { class: "photo-side" }, explanation, fixButton())), grid)
				: h("section", { class: "board" }, statement(), grid, explanation, fixButton()),
			h("aside", { class: "live" },
				h("h2", {}, view.question.isVoid ? "Question annulée" : `${winners} / ${plural(view.players.length, "bonne réponse").replace(/bonne réponses/, "bonnes réponses")}`),
				list,
				h("div", { class: "host-next" }, h("button", { class: "button primary big", "data-next": true, onclick: next }, isLast ? "Voir le podium" : "Classement"))));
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
			fixButton(),
			h("div", { class: "host-next" }, h("button", { class: "button primary big", "data-next": true, onclick: next }, "Question suivante")));
	}

	function renderEnd() {
		const share = h("button", { class: "button big", onclick: () => send({ t: "share-ranking" }) });
		refreshLive = () => {
			share.disabled = view.isRankingShared;
			share.textContent = view.isRankingShared ? "Classement partagé" : "Partager le classement aux joueurs";
		};
		return h("div", { class: "host-end" },
			h("h1", {}, "Podium"),
			podium(ranking()),
			h("div", { class: "row" },
				h("button", { class: "button primary big", "data-next": true, onclick: () => {
					isReportOpen = true;
					send({ t: "report" });
				} }, "Bilan de la partie"),
				// Sans grand écran, le podium des téléphones suffit jusqu'à trois joueurs.
				view.options.phonesOnly && view.players.length <= 3 ? null : share,
				h("button", { class: "button big", onclick: () => {
					if (confirm("Rejouer avec les mêmes joueurs ? Les scores et le bilan de cette partie seront effacés.")) {
						send({ t: "replay" });
					}
				} }, "Rejouer"),
				h("button", { class: "button big", onclick: () => send({ t: "csv" }) }, "Exporter (CSV)")),
			view.players.length > 3 ? rankingTable() : null);
	}

	enter();

	return {
		close() {
			closed = true;
			fixing?.close();
			stopTimer?.();
			releaseScreen?.();
			link?.close();
			editor?.close();
		}
	};
}
