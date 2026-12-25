// Écran de l'hôte : ouvre la salle, mène la partie et affiche les réponses en direct.

import { openEditor } from "./editor.js";
import { Game, RETURN_MS } from "./game.js";
import { Room } from "./net.js";
import { badge, countdown, download, formatNumber, h, keepAwake, ordinal, plural, shape, toast } from "./ui.js";
import { qrcode } from "../vendor/qrcode.mjs";

// Laisse arriver une réponse partie à la dernière seconde, ou un dernier message avant de couper.
const SETTLE_MS = 450;
const AUTO_REVEAL_MS = 8000;
const AUTO_SCORES_MS = 6000;

const isToken = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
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
	let game = null;
	let room = null;
	let closed = false;
	let releaseScreen = null;
	let stopTimer = null;
	let nextStep = null;
	// Parties de l'écran mises à jour à chaque réponse, sans tout redessiner.
	let refreshLive = () => {};
	const byToken = new Map();
	const tokens = new Map();

	const isBusy = () => Boolean(room);

	async function prepare() {
		const opened = await openEditor(root, { onStart: openRoom });
		if (closed) {
			opened.close();
			return;
		}
		editor = opened;
	}

	async function openRoom(quiz, options) {
		editor = null;
		root.replaceChildren(h("div", { class: "stage player-center", role: "status" }, h("div", { class: "spinner" }), h("p", {}, "Ouverture de la salle…")));
		const opening = new Room({
			onMessage: receive,
			onLeave: lose,
			onSignal: online => {
				root.querySelector(".signal")?.toggleAttribute("hidden", online);
			}
		});
		game = new Game(quiz, options);
		game.quiz = quiz;
		room = opening;
		try {
			await opening.open();
		}
		catch {
			opening.close();
			if (!closed) {
				room = null;
				await prepare();
				toast("Impossible d'ouvrir la salle : le service de mise en relation ne répond pas. Vérifie ta connexion et réessaie.", true);
			}
			return;
		}
		if (closed) {
			opening.close();
			return;
		}
		releaseScreen = keepAwake();
		render();
	}

	// --- Messages des joueurs. Tout ce qui arrive ici est vérifié avant usage.

	function receive(connection, message) {
		if (!room) {
			return;
		}
		const token = tokens.get(connection);
		if (message.t === "hello" && !token) {
			welcome(connection, message);
		}
		else if (message.t === "answer" && token && message.index === game.index && game.submit(token, message.choices)) {
			sendView(token);
			refreshLive();
			closeIfComplete();
		}
		else if (message.t === "leave" && token) {
			forget(token);
			game.disconnect(token, true);
			if (game.phase === "lobby") {
				game.players.delete(token);
			}
			room.drop(connection);
			refreshLive();
			closeIfComplete();
		}
	}

	function welcome(connection, message) {
		const { player, error } = isToken(message.token) ? game.join(message.token, message.name) : { error: "name" };
		if (error) {
			refuse(connection, error);
			return;
		}
		const previous = byToken.get(player.token);
		if (previous) {
			tokens.delete(previous);
			refuse(previous, "replaced");
		}
		byToken.set(player.token, connection);
		tokens.set(connection, player.token);
		sendView(player.token);
		sendImage(player.token);
		refreshLive();
	}

	function lose(connection) {
		const token = tokens.get(connection);
		tokens.delete(connection);
		if (!token || byToken.get(token) !== connection) {
			return;
		}
		byToken.delete(token);
		game.disconnect(token);
		refreshLive();
		setTimeout(closeIfComplete, RETURN_MS + 100);
	}

	function forget(token) {
		const connection = byToken.get(token);
		byToken.delete(token);
		tokens.delete(connection);
		return connection;
	}

	function refuse(connection, reason) {
		connection.send({ t: "refused", reason });
		const current = room;
		setTimeout(() => current.drop(connection), SETTLE_MS);
	}

	function kick(player) {
		if (!confirm(`Retirer ${player.name} de la salle ?`)) {
			return;
		}
		const connection = forget(player.token);
		game.kick(player.token);
		if (connection) {
			refuse(connection, "kicked");
		}
		refreshLive();
		closeIfComplete();
	}

	const sendView = (token, ranking) => byToken.get(token)?.send({ t: "view", view: game.viewFor(token, ranking) });

	function sendImage(token) {
		if (["ready", "question", "reveal", "scores"].includes(game.phase) && game.options.textOnPhones && game.question.image) {
			byToken.get(token)?.send({ t: "image", index: game.index, src: game.question.image });
		}
	}

	function broadcast() {
		const ranking = game.ranking();
		for (const token of byToken.keys()) {
			sendView(token, ranking);
		}
		if (game.phase === "ready") {
			[...byToken.keys()].forEach(sendImage);
		}
	}

	// --- Déroulement

	/** Une seule étape programmée à la fois ; tout changement de phase l'annule. */
	function schedule(action, delay) {
		clearTimeout(nextStep);
		nextStep = setTimeout(action, delay);
	}

	function enter(change) {
		clearTimeout(nextStep);
		nextStep = null;
		change();
		broadcast();
		render();
	}

	const openQuestion = () => enter(() => game.nextQuestion());
	const openAnswers = () => enter(() => game.openAnswers());
	const reveal = () => enter(() => game.closeAnswers());
	const showScores = () => enter(() => game.showScores());
	const finish = () => enter(() => game.finish());
	const advance = () => (game.isLast ? finish() : openQuestion());

	function closeIfComplete() {
		if (room && game.phase === "question" && game.everyoneAnswered) {
			schedule(reveal, SETTLE_MS);
		}
	}

	function replay() {
		const { quiz } = game;
		enter(() => {
			game = game.restart(quiz);
			game.quiz = quiz;
		});
	}

	function shutDown() {
		clearTimeout(nextStep);
		stopTimer?.();
		stopTimer = null;
		releaseScreen?.();
		releaseScreen = null;
		if (room) {
			const leaving = room;
			room = null;
			for (const connection of byToken.values()) {
				connection.send({ t: "refused", reason: "closed" });
			}
			setTimeout(() => leaving.close(), SETTLE_MS);
		}
		byToken.clear();
		tokens.clear();
		refreshLive = () => {};
	}

	// --- Affichage

	function render() {
		stopTimer?.();
		stopTimer = null;
		refreshLive = () => {};
		const screens = { lobby: renderLobby, ready: renderReady, question: renderQuestion, reveal: renderReveal, scores: renderScores, end: renderEnd };
		root.replaceChildren(h("div", { class: `stage host` }, topBar(), screens[game.phase]()));
		refreshLive();
		root.querySelector("[data-next]")?.focus({ preventScroll: true });
	}

	/** Le texte du bouton dit l'état quand il est actif, l'action sinon. */
	function toggle(action, state, isOn, change) {
		const button = h("button", { class: "button quiet", onclick: () => {
			change(!isOn());
			show();
			refreshLive();
		} });
		const show = () => {
			button.textContent = isOn() ? state : action;
			button.classList.toggle("active", isOn());
		};
		show();
		return button;
	}

	function topBar() {
		const playing = !["lobby", "end"].includes(game.phase);
		return h("header", { class: "host-bar" },
			h("strong", { class: "host-title" }, game.title),
			playing ? h("span", { class: "progress" }, `Question ${game.index + 1} / ${game.questions.length}`) : null,
			h("span", { class: "host-pin" }, `Salle ${formatPin(room.pin)}`),
			h("p", { class: "signal", hidden: room.online, role: "status" }, "Hors ligne : les nouveaux joueurs ne peuvent pas entrer."),
			h("div", { class: "row" },
				toggle("Verrouiller l'entrée", "Entrée verrouillée", () => game.locked, value => {
					game.locked = value;
				}),
				playing ? toggle("Masquer les choix", "Choix masqués", () => game.options.hideChoices, value => {
					game.options.hideChoices = value;
				}) : null,
				playing ? h("button", { class: "button quiet", onclick: () => confirm("Terminer la partie maintenant et afficher le podium ?") && finish() }, "Terminer") : null,
				h("button", { class: "button quiet", onclick: () => {
					if (confirm("Fermer la salle ? Tous les joueurs seront déconnectés.")) {
						shutDown();
						prepare();
					}
				} }, "Fermer la salle")));
	}

	function renderLobby() {
		const link = `${location.origin}${location.pathname}#/join/${room.pin}`;
		const count = h("h2", {});
		const players = h("ul", { class: "chips" });
		const start = h("button", { class: "button primary big", "data-next": true, onclick: openQuestion }, "Commencer");
		refreshLive = () => {
			const all = [...game.players.values()];
			count.textContent = all.length === 0 ? "En attente des joueurs…" : plural(all.length, "joueur");
			start.disabled = !all.some(player => player.online);
			players.replaceChildren(...all.map(player => h("li", { class: `chip ${player.online ? "" : "offline"}` },
				player.name,
				h("button", { class: "icon-button", "aria-label": `Retirer ${player.name}`, title: "Retirer", onclick: () => kick(player) }, "✕"))));
		};
		return h("div", { class: "lobby" },
			h("section", { class: "door" },
				h("p", {}, "Code de la salle"),
				h("p", { class: "door-pin" }, formatPin(room.pin)),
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
				h("p", { class: "muted" }, "Garde cet onglet ouvert : c'est lui qui fait tourner la partie."),
				start));
	}

	const statement = () => [
		game.question.text ? h("h1", { class: "host-question" }, game.question.text) : null,
		game.question.image ? h("div", { class: "host-image" }, h("img", { src: game.question.image, alt: "" })) : null
	];

	function renderReady() {
		const number = h("span", { class: "ready-number" });
		stopTimer = countdown({ remaining: Math.max(0, game.deadline - Date.now()), duration: 4000, number, onEnd: openAnswers });
		return h("div", { class: "host-ready" }, game.question.text ? h("h1", { class: "host-question" }, game.question.text) : null, number,
			h("p", {}, game.question.multiple ? "Plusieurs réponses possibles" : "Une seule bonne réponse"));
	}

	/** Une ligne par joueur : son choix, ou seulement le fait qu'il a répondu. */
	function livePlayers(showResult) {
		const list = h("ul", { class: "live-list" });
		return [list, () => {
			const hidden = game.options.hideChoices && !showResult;
			list.replaceChildren(...[...game.players.values()].map(player => {
				const answer = player.answers[game.index];
				const state = !answer
					? h("span", { class: "muted" }, player.online ? (showResult ? "pas de réponse" : "réfléchit…") : "déconnecté")
					: hidden
						? h("span", { class: "answered" }, "a répondu")
						: h("span", { class: "live-choices" }, answer.choices.map(badge));
				return h("li", { class: `${player.online ? "" : "offline"} ${showResult && answer ? (answer.ok ? "ok" : "ko") : ""}` },
					h("span", { class: "live-name" }, player.name),
					state,
					showResult ? h("strong", {}, `+${formatNumber(answer?.gained ?? 0)}`) : null,
					showResult ? null : h("button", { class: "icon-button", "aria-label": `Retirer ${player.name}`, title: "Retirer", onclick: () => kick(player) }, "✕"));
			}));
		}];
	}

	function answerGrid(showResult) {
		const bars = game.question.answers.map(() => h("div", { class: "vote-bar" }));
		const counts = game.question.answers.map(() => h("strong", { class: "vote-count" }));
		const grid = h("ul", { class: "host-answers" }, game.question.answers.map((answer, index) => h("li", {
			class: `answer answer-${index} ${showResult ? (answer.correct ? "correct" : "wrong") : ""}`
		}, bars[index], shape(index), h("span", {}, answer.text), showResult && answer.correct ? h("span", { class: "tick", role: "img", "aria-label": "Bonne réponse" }, "✓") : null, counts[index])));
		return [grid, () => {
			const visible = showResult || !game.options.hideChoices;
			const tally = game.tally();
			const total = Math.max(1, game.answeredCount);
			tally.forEach((votes, index) => {
				bars[index].style.transform = `scaleX(${visible ? votes / total : 0})`;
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
			count.textContent = `${game.answeredCount} / ${plural(game.players.size, "réponse")}`;
			refreshList();
			refreshGrid();
		};
		stopTimer = countdown({
			remaining: Math.max(0, game.deadline - Date.now()),
			duration: game.question.duration * 1000,
			number,
			bar,
			onEnd: () => schedule(reveal, SETTLE_MS)
		});
		return h("div", { class: "host-play" },
			h("section", { class: "board" },
				h("div", { class: "timer" }, h("div", { class: "timer-track" }, bar), number),
				statement(), grid),
			h("aside", { class: "live" }, count, list,
				h("button", { class: "button", onclick: reveal }, "Arrêter le chrono")));
	}

	function renderReveal() {
		const [list, refreshList] = livePlayers(true);
		const [grid, refreshGrid] = answerGrid(true);
		refreshLive = () => {
			refreshList();
			refreshGrid();
		};
		if (game.options.autoAdvance) {
			schedule(game.isLast ? finish : showScores, AUTO_REVEAL_MS);
		}
		const winners = [...game.players.values()].filter(player => player.answers[game.index]?.ok).length;
		return h("div", { class: "host-play" },
			h("section", { class: "board" }, statement(), grid,
				game.question.explanation ? h("p", { class: "explanation" }, game.question.explanation) : null),
			h("aside", { class: "live" },
				h("h2", {}, `${winners} / ${plural(game.players.size, "bonne réponse").replace(/bonne réponses/, "bonnes réponses")}`),
				list,
				h("button", { class: "button primary big", "data-next": true, onclick: game.isLast ? finish : showScores }, game.isLast ? "Voir le podium" : "Classement")));
	}

	function rankingTable(limit = Infinity) {
		return h("ol", { class: "ranking" }, game.ranking().slice(0, limit).map(({ player, rank }) => {
			const gained = player.answers[game.index]?.gained ?? 0;
			return h("li", { class: player.online ? "" : "offline" },
				h("span", { class: "rank" }, String(rank)),
				h("span", { class: "live-name" }, player.name),
				game.phase === "scores" && gained > 0 ? h("span", { class: "gained" }, `+${formatNumber(gained)}`) : null,
				h("strong", {}, formatNumber(player.score)));
		}));
	}

	function renderScores() {
		const table = h("div", {});
		refreshLive = () => table.replaceChildren(rankingTable(10));
		if (game.options.autoAdvance) {
			schedule(advance, AUTO_SCORES_MS);
		}
		return h("div", { class: "host-scores" },
			h("h1", {}, "Classement"),
			table,
			h("button", { class: "button primary big", "data-next": true, onclick: advance }, "Question suivante"));
	}

	function renderEnd() {
		const podium = game.ranking().slice(0, 3);
		// Sur l'estrade : deuxième à gauche, premier au centre, troisième à droite.
		const steps = [podium[1], podium[0], podium[2]].filter(Boolean).map(({ player, rank }) => h("li", { class: `step step-${rank}` },
			h("strong", { class: "step-name" }, player.name),
			h("span", {}, plural(player.score, "point")),
			h("div", { class: "step-block" }, ordinal(rank))));
		return h("div", { class: "host-end" },
			h("h1", {}, "Podium"),
			h("ol", { class: "podium" }, steps),
			game.players.size > 3 ? rankingTable() : null,
			h("div", { class: "row" },
				h("button", { class: "button primary big", "data-next": true, onclick: replay }, "Rejouer avec les mêmes joueurs"),
				h("button", { class: "button big", onclick: () => download("quizroom-resultats.csv", game.toCsv(), "text/csv;charset=utf-8") }, "Exporter les résultats (CSV)")));
	}

	prepare();

	return {
		isBusy,
		canLeave: () => !isBusy() || confirm("Quitter ferme la salle et perd la partie. Continuer ?"),
		close() {
			closed = true;
			shutDown();
			editor?.close();
		}
	};
}
