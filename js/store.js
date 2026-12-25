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

/** Salle ouverte depuis ce navigateur : son jeton permet de reprendre l'animation après un rechargement. */
export function loadHosted() {
	try {
		return JSON.parse(localStorage.getItem(HOSTED));
	}
	catch {
		return null;
	}
}

export function saveHosted(hosted) {
	try {
		if (hosted) {
			localStorage.setItem(HOSTED, JSON.stringify(hosted));
		}
		else {
			localStorage.removeItem(HOSTED);
		}
	}
	catch {
		// Stockage refusé : la salle marche, sans reprise possible.
	}
}

export const loadDraft = () => run("readonly", store => store.get("draft")).catch(() => null);
export const saveDraft = draft => run("readwrite", store => store.put(draft, "draft")).catch(() => null);
