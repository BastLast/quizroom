// Morceaux d'écran communs à l'hôte et aux joueurs : invitation, salle d'attente, podium.

import { avatar, h, ordinal, plural, toast } from "./ui.js";
import { qrcode } from "../vendor/qrcode.mjs";

export const formatPin = pin => `${pin.slice(0, 3)} ${pin.slice(3)}`;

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

/** De quoi faire entrer quelqu'un : code, QR code, lien à partager ou à copier. */
export function invitation(pin) {
	const link = `${location.origin}${location.pathname}#/join/${pin}`;
	const copy = h("button", { class: "button dark", onclick: async () => {
		try {
			await navigator.clipboard.writeText(link);
			toast("Lien copié.");
		}
		catch {
			toast("Copie refusée par le navigateur : sélectionne le lien à la main.", true);
		}
	} }, "Copier le lien");
	const share = h("button", { class: "button dark", onclick: () => navigator.share({ title: "Quizroom", url: link }).catch(() => {
		// Partage annulé.
	}) }, "Partager le lien");
	return h("section", { class: "door" },
		h("p", {}, "Code de la salle"),
		h("p", { class: "door-pin" }, formatPin(pin)),
		qrSvg(link),
		h("p", { class: "door-link" }, link.replace(/^https?:\/\//, "")),
		h("div", { class: "row" }, navigator.share ? share : null, copy));
}

/** Les avatars présents. Seuls ceux qui changent sont redessinés : ils sautent sur place. */
export function crowdList(onKick = null) {
	const list = h("ul", { class: "crowd" });
	const cards = new Map();
	const cardOf = player => {
		const state = `${player.name} ${player.avatar} ${player.online}`;
		if (cards.get(player.id)?.state !== state) {
			cards.set(player.id, { state, element: h("li", { class: `guest ${player.online ? "" : "offline"}` },
				avatar(player.avatar),
				h("span", { class: "guest-name" }, player.name),
				onKick ? h("button", { class: "icon-button", "aria-label": `Retirer ${player.name}`, title: "Retirer", onclick: () => onKick(player) }, "✕") : null) });
		}
		return cards.get(player.id).element;
	};
	return [list, players => {
		list.classList.toggle("dense", players.length > 12);
		const elements = players.map(cardOf);
		// Remettre en place un élément relancerait son animation : on ne touche que ce qui diffère.
		[...list.children].filter(child => !elements.includes(child)).forEach(child => child.remove());
		elements.forEach((element, index) => list.children[index] !== element && list.insertBefore(element, list.children[index] ?? null));
	}];
}

/** Sur l'estrade : deuxième à gauche, premier au centre, troisième à droite. */
export function podium(rows) {
	return h("ol", { class: "podium" }, [rows[1], rows[0], rows[2]].filter(Boolean).map(player => h("li", { class: `step step-${player.rank}` },
		avatar(player.avatar),
		h("strong", { class: "step-name" }, player.name),
		h("span", {}, plural(player.score, "point")),
		h("div", { class: "step-block" }, ordinal(player.rank)))));
}
