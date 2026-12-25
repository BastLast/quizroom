// Brouillon du quiz gardé dans le navigateur (IndexedDB, car les images dépassent vite localStorage).

function run(mode, action) {
	return new Promise((resolve, reject) => {
		const opening = indexedDB.open("quizroom", 1);
		opening.onupgradeneeded = () => opening.result.createObjectStore("data");
		opening.onerror = () => reject(opening.error);
		opening.onsuccess = () => {
			const database = opening.result;
			const transaction = database.transaction("data", mode);
			const request = action(transaction.objectStore("data"));
			transaction.oncomplete = () => {
				database.close();
				resolve(request.result);
			};
			transaction.onerror = () => {
				database.close();
				reject(transaction.error);
			};
		};
	});
}

const HOSTED = "quizroom-hosted";
const SESSION = "quizroom-session";

/** Petites valeurs. Sans stockage (navigation privée stricte), on joue sans reprise possible. */
export function readItem(key) {
	try {
		return localStorage.getItem(key);
	}
	catch {
		return null;
	}
}

export function writeItem(key, value) {
	try {
		if (value === null) {
			localStorage.removeItem(key);
		}
		else {
			localStorage.setItem(key, value);
		}
	}
	catch {
		// Stockage refusé.
	}
}

/** Partie rejointe depuis ce téléphone : le jeton secret y retrouve le score, même après fermeture du navigateur. */
export function loadSession() {
	const [pin, token, state] = readItem(SESSION)?.split(":") ?? [];
	return /^\d{6}$/.test(pin ?? "") && /^[0-9a-f]{32}$/.test(token ?? "") ? { pin, token, isKicked: state === "kicked" } : null;
}

export const saveSession = session => writeItem(SESSION, session && `${session.pin}:${session.token}${session.isKicked ? ":kicked" : ""}`);

/** Salle ouverte depuis ce navigateur : son jeton permet de reprendre l'animation après un rechargement. */
export function loadHosted() {
	try {
		return JSON.parse(readItem(HOSTED));
	}
	catch {
		return null;
	}
}

export const saveHosted = hosted => writeItem(HOSTED, hosted && JSON.stringify(hosted));

export const loadDraft = () => run("readonly", store => store.get("draft")).catch(() => null);
export const saveDraft = draft => run("readwrite", store => store.put(draft, "draft")).catch(() => null);
