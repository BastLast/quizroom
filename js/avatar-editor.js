// Atelier d'avatar : un gros bouton « Au hasard », ou chaque pièce au choix, avec l'aperçu de chaque option.

import { PARTS, cleanAvatar, optionOf, randomAvatar, withOption } from "./avatar.js";
import { readItem, writeItem } from "./store.js";
import { avatar, h } from "./ui.js";

const KEY = "quizroom-avatar";

/** L'avatar de ce téléphone ; le premier est tiré au sort. */
export function loadAvatar() {
	const saved = cleanAvatar(readItem(KEY));
	if (saved) {
		return saved;
	}
	const drawn = randomAvatar();
	writeItem(KEY, drawn);
	return drawn;
}

export function avatarEditor({ onChange = () => {} } = {}) {
	let code = loadAvatar();
	let part = 1;
	const preview = h("div", { class: "avatar-preview" });
	const tabs = PARTS.map(({ label }, index) => h("button", { type: "button", class: "avatar-tab", onclick: () => {
		part = index;
		show();
	} }, label));
	const choices = h("div", { class: "avatar-choices", role: "group" });

	function change(next) {
		code = next;
		writeItem(KEY, code);
		show();
		onChange(code);
	}

	function show() {
		preview.replaceChildren(avatar(code, true));
		tabs.forEach((tab, index) => tab.setAttribute("aria-pressed", String(index === part)));
		choices.setAttribute("aria-label", PARTS[part].label);
		// Les boutons restent en place : le focus du clavier et le défilement ne sautent pas.
		if (choices.dataset.part !== String(part)) {
			choices.dataset.part = String(part);
			choices.replaceChildren(...PARTS[part].options.map(([name], option) => h("button", {
				type: "button", class: "avatar-choice", "aria-label": name, title: name, onclick: () => change(withOption(code, part, option))
			})));
		}
		[...choices.children].forEach((button, option) => {
			button.setAttribute("aria-pressed", String(option === optionOf(code, part)));
			button.replaceChildren(avatar(withOption(code, part, option)));
		});
	}

	show();
	return h("div", { class: "avatar-editor" },
		h("div", { class: "avatar-top" },
			preview,
			h("button", { type: "button", class: "button big avatar-random", onclick: () => change(randomAvatar()) }, "Au hasard !")),
		h("div", { class: "avatar-tabs", role: "group", "aria-label": "Partie à changer" }, tabs),
		choices);
}
