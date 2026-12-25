// Avatars : des bestioles assemblées par pièces. Seul un code de six caractères circule, un par pièce ;
// le dessin vient toujours d'ici, jamais d'un joueur.

const INK = "#241a2e";
const EYES_Y = 64;

// Corps, ombre, fond.
const COLORS = [
	["vert pomme", "#8bd450", "#5fa52c", "#fff0b8"],
	["orange", "#ff9447", "#d96a1c", "#c9ecff"],
	["rose bonbon", "#ff8fbf", "#dd5f97", "#d8f5d0"],
	["bleu ciel", "#5cc0f5", "#2f93cb", "#ffe1c2"],
	["violet", "#ab86f0", "#7f58cd", "#fff3a8"],
	["jaune citron", "#ffd93b", "#dba70c", "#d5cdfb"],
	["rouge tomate", "#f4604f", "#c43b2c", "#cdf3ea"],
	["turquoise", "#3fd0bb", "#1c9f8c", "#ffd3dd"],
	["blanc fantôme", "#f7f3ea", "#cfc6b4", "#9fb8e8"],
	["chocolat", "#a9714b", "#7d4d2c", "#ffd9ec"]
];

/** Boule de piquants, calculée une fois. */
const spikes = Array.from({ length: 36 }, (_, index) => {
	const angle = index * Math.PI / 18;
	const radius = index % 2 ? 38 : 48;
	return `${(60 + radius * Math.sin(angle)).toFixed(1)} ${(82 - radius * Math.cos(angle)).toFixed(1)}`;
}).join(" ");

const SHAPES = [
	["patate", (body) => `<path d="M60 36c25 0 36 15 37 40 1 20-2 32-1 54H24c1-22-2-34-1-54 1-25 12-40 37-40z" fill="${body}"/>`],
	["cube", (body, shade) => `<rect x="22" y="38" width="76" height="100" rx="12" fill="${body}"/><path d="M88 42v78" stroke="${shade}" stroke-width="6"/>`],
	["poire", (body) => `<path d="M60 36c17 0 24 10 25 24 1 16 21 24 21 50v20H14v-20c0-26 20-34 21-50 1-14 8-24 25-24z" fill="${body}"/>`],
	["cornet", (body, shade) => `<path d="M60 32c9 0 14 6 17 14l28 84H15l28-84c3-8 8-14 17-14z" fill="${body}"/><path d="M27 112l9 8m48-4 9-8" stroke="${shade}"/>`],
	["fantôme", (body) => `<path d="M60 36c26 0 38 18 38 44v36l-13-8-12 8-13-8-13 8-12-8-13 8V80c0-26 12-44 38-44z" fill="${body}"/>`],
	["nuage", (body) => `<path d="M36 50a22 20 0 0 1 44-6 18 18 0 0 1 20 26 18 18 0 0 1 2 32 20 20 0 0 1-12 32H30a20 20 0 0 1-12-32 18 18 0 0 1 2-32 18 18 0 0 1 16-20z" fill="${body}"/>`],
	["ourson", (body, shade) => `<circle cx="27" cy="46" r="14" fill="${body}"/><circle cx="93" cy="46" r="14" fill="${body}"/><circle cx="27" cy="46" r="6" fill="${shade}" stroke="none"/><circle cx="93" cy="46" r="6" fill="${shade}" stroke="none"/><path d="M60 38c27 0 40 16 40 40 0 14-8 24-8 52H28c0-28-8-38-8-52 0-24 13-40 40-40z" fill="${body}"/>`],
	["cactus", (body, shade) => `<path d="M34 100H24q-11 0-11-11V78m73 14h10q11 0 11-11V70" fill="none" stroke-width="20"/><path d="M34 100H24q-11 0-11-11V78m73 14h10q11 0 11-11V70" fill="none" stroke="${body}" stroke-width="12"/><path d="M60 34c18 0 27 12 27 30v66H33V64c0-18 9-30 27-30z" fill="${body}"/><path d="M41 104v8m19 0v8m19-16v8M40 46v4m40-4v4" stroke="${shade}"/>`],
	["pieuvre", (body, shade) => `<path d="M60 34c27 0 39 18 39 40 0 14-7 20-3 28 3 7 13 3 13 10 0 9-17 11-24 2-3 10-18 10-21 0h-8c-3 10-18 10-21 0-7 9-24 7-24-2 0-7 10-3 13-10 4-8-3-14-3-28 0-22 12-40 39-40z" fill="${body}"/><circle cx="29" cy="76" r="3" fill="${shade}" stroke="none"/><circle cx="91" cy="78" r="3" fill="${shade}" stroke="none"/><circle cx="87" cy="88" r="2.5" fill="${shade}" stroke="none"/>`],
	["hérisson", (body) => `<polygon points="${spikes}" fill="${body}"/>`]
];

const pair = draw => draw(44) + draw(76);
const ball = (x, y, radius, pupilX, pupilY, pupil = radius * .45) => `<circle cx="${x}" cy="${y}" r="${radius}" fill="#fff"/><circle cx="${x + pupilX}" cy="${y + pupilY}" r="${pupil}" fill="${INK}" stroke="none"/>`;

const EYES = [
	["globuleux", () => ball(44, EYES_Y, 14, 3, 3) + ball(76, EYES_Y, 14, -3, 3)],
	["cyclope", () => `<circle cx="60" cy="61" r="19" fill="#fff"/><circle cx="60" cy="63" r="11" fill="#35a7e0" stroke="none"/><circle cx="60" cy="63" r="6" fill="${INK}" stroke="none"/><circle cx="64" cy="58" r="3.5" fill="#fff" stroke="none"/>`],
	["trois yeux", () => ball(37, 67, 10, 2, 1) + ball(60, 57, 11, 0, 2) + ball(83, 67, 10, -2, 1)],
	["endormis", (body, shade) => pair(x => `${ball(x, EYES_Y, 13, 0, 7, 5)}<path d="M${x - 13} ${EYES_Y + 2}a13 13 0 0 1 26 0z" fill="${shade}"/>`)],
	["étoiles", () => pair(x => `<path d="M${x} 48l4.7 10 11 1.4-8.1 7.5 2.1 10.900L${x} 72.500l-9.7 5.3 2.1-10.9-8.1-7.5 11-1.400z" fill="#ffe14d" stroke-width="3.5"/>`)],
	["amoureux", () => pair(x => `<path d="M${x} 78c-20-13-15-27-7-27 4 0 7 4 7 6 0-2 3-6 7-6 8 0 13 14-7 27z" fill="#f0324b" stroke-width="3.5"/>`)],
	["qui louchent", () => ball(42, 62, 17, 8, 3, 6) + ball(78, 66, 11, -5, 0, 4.5)],
	["dans les choux", () => pair(x => `<path d="M${x - 8} ${EYES_Y - 8}l16 16m0-16-16 16" stroke-width="6"/>`)],
	["charmeurs", () => pair(x => `<circle cx="${x}" cy="66" r="9" fill="${INK}"/><circle cx="${x + 3}" cy="62" r="3.5" fill="#fff" stroke="none"/>`) + `<path d="M34 58l-7-6m12 1-4-8m51 13 7-6m-12 1 4-8" stroke-width="3.5"/>`],
	["furieux", () => ball(44, 67, 12, 3, 1) + ball(76, 67, 12, -3, 1) + `<path d="M29 49l25 10m37-10L66 59" stroke-width="7"/>`]
];

const MOUTHS = [
	["grand rire", () => `<path d="M38 86h44c0 16-9 25-22 25s-22-9-22-25z" fill="#8c1f3f"/><path d="M42 88h36v5H42z" fill="#fff" stroke="none"/><path d="M50 106c5-6 15-6 20 0-6 4-14 4-20 0z" fill="#ff7d92" stroke="none"/>`],
	["langue tirée", () => `<path d="M58 92v13a9 9 0 0 0 18 0V89z" fill="#ff7d92"/><path d="M67 95v9" stroke="#c94a62" stroke-width="3"/><path d="M40 86q20 14 40 0" fill="none"/>`],
	["crocs", () => `<path d="M38 88q22 12 44 0" fill="none"/><path d="M45 92l5 12 5-10zm20 2 5 10 5-12z" fill="#fff" stroke-width="3"/>`],
	["surprise", () => `<ellipse cx="60" cy="95" rx="9" ry="12" fill="#8c1f3f"/>`],
	["bagues", () => `<rect x="40" y="86" width="40" height="17" rx="7" fill="#fff"/><path d="M40 94.500h40" stroke="#8593ad" stroke-width="3"/><path d="M48 94.500h1m10 0h1m10 0h1" stroke="#5d6b88" stroke-width="6"/>`],
	["vague", () => `<path d="M38 93q6-9 11 0t11 0 11 0 11 0" fill="none"/>`],
	["bec", () => `<path d="M34 92c10-13 42-13 52 0-7 14-45 14-52 0z" fill="#ffab2e"/><path d="M36 92q24 7 48 0" fill="none" stroke-width="3"/><path d="M55 87h1m8 0h1" stroke-width="3"/>`],
	["bisou", () => `<path d="M60 88c-4-5-13-2-13 4 0 7 8 11 13 11s13-4 13-11c0-6-9-9-13-4z" fill="#ec2f56"/><path d="M52 94q8 3 16 0" fill="none" stroke-width="2.5"/>`],
	["dent unique", () => `<path d="M60 92h11v10a3 3 0 0 1-3 3h-5a3 3 0 0 1-3-3z" fill="#fff" stroke-width="3"/><path d="M38 86q22 13 44 0" fill="none"/>`],
	["bave", () => `<path d="M40 90q20 9 40 0" fill="none"/><path d="M73 94c0 0-6 10-6 14a6 6 0 0 0 12 0c0-4-6-14-6-14z" fill="#7fdcff" stroke-width="3"/>`]
];

const curl = (x, y, radius) => `<circle cx="${x}" cy="${y}" r="${radius}" fill="#d9662c"/>`;

const HATS = [
	["tête nue", () => ""],
	["haut-de-forme", () => `<path d="M41 8h38l-3 32H44z" fill="#3b3350"/><path d="M43 27h34l-1 9H44z" fill="#f0324b" stroke-width="3"/><path d="M28 41h64" stroke-width="9"/>`],
	["couronne", () => `<path d="M34 42l-5-28 17 12L60 7l14 19 17-12-5 28z" fill="#ffc72e"/><circle cx="60" cy="32" r="4" fill="#f0324b" stroke-width="2.5"/><circle cx="43" cy="34" r="3" fill="#35a7e0" stroke-width="2.5"/><circle cx="77" cy="34" r="3" fill="#35a7e0" stroke-width="2.5"/>`],
	["chapeau de fête", () => `<path d="M60 7l21 35q-21 8-42 0z" fill="#ff5fa2"/><path d="M51 22l20 7m-26 3 33 9" stroke="#ffe14d" stroke-width="5"/><path d="M60 7l21 35q-21 8-42 0z" fill="none"/><circle cx="60" cy="9" r="7" fill="#ffe14d"/>`],
	["crête", () => `<path d="M38 46L31 24l13 6 1-20 13 13L66 4l7 18 13-9-1 20 12-3-13 18q-24-9-46-2z" fill="#f23ea0"/>`],
	["casquette à hélice", () => `<path d="M30 45c0-20 13-29 30-29s30 9 30 29q-30-8-60 0z" fill="#f0324b"/><path d="M60 16c-10 5-12 16-12 25 8-1 16-1 24 0 0-9-2-20-12-25z" fill="#ffe14d"/><path d="M60 16v-6"/><path d="M60 9c-8-8-22-7-24-1 6 5 17 5 24 1zm0 0c8-8 22-7 24-1-6 5-17 5-24 1z" fill="#35a7e0" stroke-width="3"/>`],
	["toque", () => `<path d="M40 44V31a13 13 0 0 1-4-23 14 12 0 0 1 24-1 14 12 0 0 1 24 1 13 13 0 0 1-4 23v13q-20-6-40 0z" fill="#fff"/><path d="M52 24v9m16-9v9" stroke="#b9b5c8" stroke-width="3"/>`],
	["casque viking", () => `<path d="M32 38C14 36 9 22 14 7c4 11 11 15 22 17zm56 0c18-2 23-16 18-31-4 11-11 15-22 17z" fill="#fff4d6"/><path d="M28 46c0-22 14-32 32-32s32 10 32 32q-32-9-64 0z" fill="#9aa6b8"/><path d="M55 15h10v25H55z" fill="#ffc72e" stroke-width="3"/>`],
	["fleur", () => `<path d="M60 42q-4-9 0-18" stroke="#2f8a3c" stroke-width="5"/>${[[60, 6], [72, 14], [68, 28], [52, 28], [48, 14]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="8" fill="#fff" stroke-width="3"/>`).join("")}<circle cx="60" cy="18" r="7" fill="#ffc72e" stroke-width="3"/>`],
	["bonnet de Noël", () => `<path d="M32 40C34 14 62 4 84 14c9 4 14 12 15 22-9-7-13-7-17-5l4 9z" fill="#e02d3c"/><circle cx="99" cy="39" r="8" fill="#fff"/><rect x="27" y="35" width="64" height="13" rx="6.5" fill="#fff"/>`],
	["nid", () => `<circle cx="66" cy="20" r="11" fill="#5cc0f5"/><path d="M76 18l11 3-10 5z" fill="#ffab2e" stroke-width="3"/><circle cx="68" cy="17" r="2.5" fill="${INK}" stroke="none"/><ellipse cx="46" cy="27" rx="7" ry="9" fill="#fff" stroke-width="3"/><path d="M28 30h64c0 11-12 17-32 17S28 41 28 30z" fill="#a9714b"/><path d="M35 36l12 5m-2-8 16 9m-2-9 16 7m-4-7 14 3" stroke="#5e3718" stroke-width="3"/>`],
	["pirate", () => `<path d="M22 42C22 22 40 9 60 9s38 13 38 33q-14-9-38-9t-38 9z" fill="#3b3350"/><circle cx="60" cy="20" r="6.5" fill="#fff" stroke="none"/><path d="M57 25h6v4h-6z" fill="#fff" stroke="none"/><path d="M58 20h.1m4 0h.1" stroke-width="3.5"/>`],
	["bouclettes", () => [[30, 48, 9], [90, 48, 9], [34, 33, 11], [86, 33, 11], [47, 22, 12], [73, 22, 12], [60, 32, 13], [60, 15, 11]].map(([x, y, radius]) => curl(x, y, radius)).join("")],
	["palmier", () => `<path d="M60 38C52 26 38 24 27 32c4-15 20-18 30-6C52 14 56 7 64 4c-3 8-2 14 1 21 7-11 23-10 28 5-11-7-23-5-29 8z" fill="#3bb54a"/><path d="M52 41h16" stroke="#f0324b" stroke-width="8"/>`],
	["œuf au plat", () => `<path d="M27 40c-5-9 4-15 13-15 3-11 17-15 26-9 10-4 20 2 19 11 11 1 13 12 4 16-6 3-8 13-13 12s-3-9-9-10-30 3-40-5z" fill="#fff"/><circle cx="58" cy="30" r="10" fill="#ffc72e" stroke-width="3"/><path d="M53 27q2-3 5-3" fill="none" stroke="#fff" stroke-width="3"/>`]
];

const EXTRAS = [
	["rien", () => ""],
	["lunettes rondes", () => `${pair(x => `<circle cx="${x}" cy="${EYES_Y}" r="16" fill="#fff" fill-opacity=".15"/>`)}<path d="M28 62l-8-4m72 4 8-4"/>`],
	["moustache", () => `<path d="M60 80c-6-7-19-6-24 1-3 4-8 4-11 1 1 10 25 14 35 5 10 9 34 5 35-5-3 3-8 3-11-1-5-7-18-8-24-1z" fill="#5e3718" stroke-width="3"/>`],
	["nœud papillon", () => `<path d="M60 113l-20-9v18zm0 0 20-9v18z" fill="#f0324b"/><circle cx="60" cy="113" r="5" fill="#f0324b"/>`],
	["écharpe", () => `<path d="M24 108q36 13 72 0v11q-36 13-72 0z" fill="#35a7e0"/><path d="M38 113v11m15-9v11m15-11v11m15-13v11" stroke="#fff" stroke-width="5"/>`],
	["nez de clown", () => `<circle cx="60" cy="78" r="9" fill="#f0324b"/><circle cx="57" cy="75" r="2.5" fill="#fff" stroke="none"/>`],
	["joues roses", () => `<g fill="#ff5f7e" fill-opacity=".75" stroke="none"><ellipse cx="33" cy="84" rx="8" ry="6"/><ellipse cx="87" cy="84" rx="8" ry="6"/></g>`],
	["monocle", () => `<circle cx="76" cy="${EYES_Y}" r="17" fill="#fff" fill-opacity=".15" stroke="#d99a00" stroke-width="5"/><path d="M92 70q8 18-2 40" fill="none" stroke="#d99a00" stroke-width="3"/>`],
	["casque audio", () => `<path d="M21 68V60a39 34 0 0 1 78 0v8" fill="none" stroke-width="10"/><path d="M21 68V60a39 34 0 0 1 78 0v8" fill="none" stroke="#f0324b" stroke-width="4"/><rect x="11" y="58" width="15" height="28" rx="7" fill="#f0324b"/><rect x="94" y="58" width="15" height="28" rx="7" fill="#f0324b"/>`],
	["lunettes noires", () => `<path d="M24 54h72v8c0 9-5 15-15 15S65 72 63 63h-6c-2 9-8 14-18 14S24 71 24 62z" fill="${INK}"/><path d="M33 60l7 9m32-9 7 9" stroke="#fff" stroke-width="4"/>`],
	["pansement", () => `<g transform="rotate(-24 88 88)"><rect x="75" y="82" width="26" height="12" rx="5" fill="#ffd9a8" stroke-width="3"/><path d="M85 86.500h.1m5 0h.1m-5 3h.1m5 0h.1" stroke-width="2"/></g>`]
];

export const PARTS = [
	{ label: "Couleur", options: COLORS },
	{ label: "Corps", options: SHAPES },
	{ label: "Yeux", options: EYES },
	{ label: "Bouche", options: MOUTHS },
	{ label: "Tête", options: HATS },
	{ label: "Accessoire", options: EXTRAS }
];

/** Renvoie le code s'il désigne bien une pièce existante pour chaque partie, sinon null. */
export function cleanAvatar(code) {
	const isValid = typeof code === "string" && code.length === PARTS.length && /^[0-9a-z]+$/.test(code)
		&& PARTS.every(({ options }, index) => parseInt(code[index], 36) < options.length);
	return isValid ? code : null;
}

export const randomAvatar = (random = Math.random) => PARTS.map(({ options }) => Math.floor(random() * options.length).toString(36)).join("");

export const optionOf = (code, part) => parseInt(code[part], 36);
export const withOption = (code, part, option) => code.slice(0, part) + option.toString(36) + code.slice(part + 1);

export const describeAvatar = code => PARTS.map(({ label, options }, index) => `${label.toLowerCase()} : ${options[optionOf(code, index)][0]}`).join(", ");

export function avatarMarkup(code) {
	const [color, body, eyes, mouth, hat, extra] = PARTS.map(({ options }, index) => options[optionOf(cleanAvatar(code) ?? "000000", index)]);
	const [, main, shade, backdrop] = color;
	return `<rect width="120" height="120" fill="${backdrop}"/><g transform="translate(6 5) scale(.9)" stroke="${INK}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">${[body, mouth, eyes, extra, hat].map(([, draw]) => draw(main, shade)).join("")}</g>`;
}
