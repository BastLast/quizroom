// Point d'entrée : choisit l'écran d'après l'adresse (#/, #/join/<PIN>, #/host).

import { h } from "./ui.js";
import { openHost } from "./host.js";
import { openPlayer } from "./player.js";
import { loadHosted, loadSession } from "./store.js";

const app = document.querySelector("#app");
let screen = null;
let currentHash = null;

function openHome(root) {
	const saved = loadSession();
	const session = saved?.isKicked ? null : saved;
	const pin = h("input", {
		id: "pin", class: "pin-input", inputmode: "numeric", autocomplete: "off", placeholder: "000 000", maxlength: 9, required: true, "aria-describedby": "pin-error"
	});
	const error = h("p", { id: "pin-error", class: "form-error", role: "alert" });
	const submit = event => {
		event.preventDefault();
		const digits = pin.value.replace(/\D/g, "");
		if (digits.length !== 6) {
			error.textContent = "Le code de la salle comporte 6 chiffres.";
			pin.focus();
			return;
		}
		location.hash = `#/join/${digits}`;
	};
	root.replaceChildren(h("div", { class: "home stage" },
		h("div", { class: "home-brand" },
			h("img", { src: "icon.svg", alt: "", width: 72, height: 72 }),
			h("h1", {}, "Quizroom"),
			h("p", {}, "Le quiz en direct, chacun sur son téléphone.")),
		session ? h("a", { class: "button primary big", href: `#/join/${session.pin}` }, "Reprendre la partie") : null,
		h("form", { class: "home-join", onsubmit: submit },
			h("label", { for: "pin" }, "Code de la salle"),
			pin,
			error,
			h("button", { class: `button big ${session ? "" : "primary"}` }, "Rejoindre")),
		h("p", { class: "home-host" }, "Tu animes ? ", h("a", { href: "#/host" }, loadHosted() ? "Reprendre ta salle" : "Créer une salle"))));
	return {};
}

function route() {
	if (location.hash === currentHash) {
		return;
	}
	screen?.close?.();
	currentHash = location.hash;
	const [, name, pin] = currentHash.split("/");
	window.scrollTo(0, 0);
	if (name === "host") {
		screen = openHost(app);
	}
	else if (name === "join" && /^\d{6}$/.test(pin ?? "")) {
		screen = openPlayer(app, pin);
	}
	else {
		screen = openHome(app);
	}
}

window.addEventListener("hashchange", route);
route();
