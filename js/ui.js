// Petits outils d'affichage. Tout texte passe par des nœuds texte : un pseudo ne peut pas injecter de HTML.

import { avatarMarkup, describeAvatar } from "./avatar.js";

export function h(tag, props = {}, ...children) {
	const element = document.createElement(tag);
	for (const [key, value] of Object.entries(props ?? {})) {
		if (value === undefined || value === null || value === false) {
			continue;
		}
		if (key.startsWith("on")) {
			element.addEventListener(key.slice(2), value);
		}
		else if (key === "style") {
			Object.entries(value).forEach(([name, item]) => element.style.setProperty(name, item));
		}
		else if (key === "value" || key === "checked") {
			element[key] = value;
		}
		else {
			element.setAttribute(key, value === true ? "" : value);
		}
	}
	element.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
	return element;
}

const SHAPES = [
	["rond", "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z"],
	["étoile", "M12 1.5l3.2 7 7.6.8-5.7 5.1 1.6 7.5L12 18l-6.7 3.9 1.6-7.5L1.2 9.3l7.6-.8z"],
	["carré", "M3 3h18v18H3z"],
	["croix", "M9 2h6v7h7v6h-7v7H9v-7H2V9h7z"],
	["triangle", "M12 3 22 21H2z"],
	["losange", "M12 1.5 22.5 12 12 22.5 1.5 12z"]
];

// « Aucune bonne réponse » : un cercle barré, hors de la série des formes.
const NONE_SHAPE = ["cercle barré", "M12 1.5a10.5 10.5 0 1 0 0 21 10.5 10.5 0 0 0 0-21zM12 5a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM17.3 4.6 4.6 17.3l2.1 2.1L19.4 6.7z"];

/** Repère d'une réponse, pour sa forme et sa couleur : son numéro, ou « none ». */
export const keyOf = (answer, index) => (answer.isNone ? "none" : index);

export function shape(key) {
	const [label, drawing] = key === "none" ? NONE_SHAPE : SHAPES[key];
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("class", "shape");
	svg.setAttribute("role", "img");
	svg.setAttribute("aria-label", label);
	const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
	path.setAttribute("d", drawing);
	svg.append(path);
	return svg;
}

/** Le dessin vient de nos propres pièces ; `code` ne fait que les choisir. Décoratif sauf si `isDescribed`. */
export function avatar(code, isDescribed = false) {
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("viewBox", "0 0 120 120");
	svg.setAttribute("class", "avatar");
	if (isDescribed) {
		svg.setAttribute("role", "img");
		svg.setAttribute("aria-label", `Ton avatar, ${describeAvatar(code)}`);
	}
	else {
		svg.setAttribute("aria-hidden", "true");
	}
	svg.innerHTML = avatarMarkup(code);
	return svg;
}

export const badge = key => h("span", { class: `badge answer-${key}` }, shape(key));

export function toast(message, isError = false) {
	document.querySelector(".toast")?.remove();
	const element = h("div", { class: `toast ${isError ? "toast-error" : ""}`, role: "status" }, message);
	document.body.append(element);
	setTimeout(() => element.remove(), 5000);
}

export function download(name, content, type) {
	const url = URL.createObjectURL(new Blob([content], { type }));
	h("a", { href: url, download: name }).click();
	setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export const formatNumber = value => value.toLocaleString("fr-FR");
export const plural = (count, word) => `${formatNumber(count)} ${word}${count > 1 ? "s" : ""}`;
export const ordinal = rank => (rank === 1 ? "1er" : `${rank}e`);

/** Chrono : met à jour les secondes et la barre jusqu'à l'échéance. Renvoie la fonction d'arrêt. */
export function countdown({ remaining, duration, number, bar, onEnd }) {
	const deadline = Date.now() + remaining;
	const tick = () => {
		const left = Math.max(0, deadline - Date.now());
		number.textContent = String(Math.ceil(left / 1000));
		number.classList.toggle("urgent", left <= 5000);
		if (bar) {
			bar.style.transform = `scaleX(${left / duration})`;
		}
		if (left === 0) {
			clearInterval(timer);
			onEnd?.();
		}
	};
	const timer = setInterval(tick, 100);
	tick();
	return () => clearInterval(timer);
}

/** Empêche l'écran de s'éteindre pendant la partie, là où le navigateur le permet. Renvoie la fonction d'arrêt. */
export function keepAwake() {
	let lock = null;
	let stopped = false;
	const request = async () => {
		if (document.visibilityState !== "visible" || !navigator.wakeLock) {
			return;
		}
		try {
			lock = await navigator.wakeLock.request("screen");
			if (stopped) {
				lock.release();
			}
		}
		catch {
			// Refusé, par exemple en économie d'énergie.
		}
	};
	document.addEventListener("visibilitychange", request);
	request();
	return () => {
		stopped = true;
		document.removeEventListener("visibilitychange", request);
		lock?.release();
	};
}
