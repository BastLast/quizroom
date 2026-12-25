// Les images sont réduites à l'import pour arriver vite sur les téléphones.

import { MAX_IMAGE_CHARS } from "./limits.js";
import { baseName, isDirectImage } from "./quiz.js";

// Du plus net au plus léger : on s'arrête à la première taille acceptée par le serveur.
const SIDES = [1280, 960, 640, 400];

function readAsDataUrl(blob) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

export async function shrinkImage(blob) {
	// Redessiner un GIF supprimerait l'animation.
	if (blob.type === "image/gif" && blob.size * 1.4 < MAX_IMAGE_CHARS) {
		return readAsDataUrl(blob);
	}
	const url = URL.createObjectURL(blob);
	try {
		return await redraw(url);
	}
	finally {
		URL.revokeObjectURL(url);
	}
}

/** Redessine l'image depuis son adresse ; échoue si son site interdit la copie. */
async function redraw(url) {
	const image = new Image();
	image.crossOrigin = "anonymous";
	image.src = url;
	await image.decode();
	for (const side of SIDES) {
		const src = encode(image, side);
		if (src.length <= MAX_IMAGE_CHARS) {
			return src;
		}
	}
	throw new Error("Image trop lourde.");
}

function encode(image, maxSide) {
	const width = image.naturalWidth || 800;
	const height = image.naturalHeight || 600;
	const scale = Math.min(1, maxSide / Math.max(width, height));
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(width * scale));
	canvas.height = Math.max(1, Math.round(height * scale));
	const context = canvas.getContext("2d");
	const draw = () => context.drawImage(image, 0, 0, canvas.width, canvas.height);
	draw();
	const webp = canvas.toDataURL("image/webp", 0.82);
	if (webp.startsWith("data:image/webp")) {
		return webp;
	}
	// Safari ne sait pas écrire de WebP : JPEG sur fond blanc.
	context.fillStyle = "#fff";
	context.fillRect(0, 0, canvas.width, canvas.height);
	draw();
	return canvas.toDataURL("image/jpeg", 0.85);
}

/** Relie les noms de fichiers du JSON aux images fournies. Renvoie les fichiers illisibles. */
export async function attachFiles(quiz, files) {
	const byName = new Map(files.map(file => [baseName(file.name), file]));
	const broken = [];
	for (const question of quiz.questions) {
		const file = question.missingImage && byName.get(baseName(question.missingImage));
		if (!file) {
			continue;
		}
		try {
			question.image = await shrinkImage(file);
			question.missingImage = null;
		}
		catch {
			broken.push(file.name);
		}
	}
	return broken;
}

/** Intègre les images en ligne quand leur site l'autorise ; sinon le lien reste tel quel. */
export async function embedImages(quiz) {
	await Promise.all(quiz.questions.map(async question => {
		if (!isDirectImage(question.image) || /^data:image\/(webp|gif)|\.gif$/i.test(question.image)) {
			return;
		}
		try {
			question.image = await redraw(question.image);
		}
		catch {
			// Site qui refuse la copie : le navigateur affichera l'image depuis son adresse.
		}
	}));
}
