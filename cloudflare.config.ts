import { bindings, defineConfig, exports } from "cf/config";

// L'adresse du site reste hors du dépôt, qui est public.
const domain = process.env.QUIZROOM_DOMAIN;

export default defineConfig({
	worker: {
		name: "quizroom",
		compatibilityDate: "2026-12-17",
		entrypoint: "./worker/index.js",
		// Les pages sont servies gratuitement ; seul /api/ réveille le Worker.
		assets: { runWorkerFirst: ["/api/*"], notFoundHandling: "404-page" },
		// Une adresse workers.dev contournerait la limitation posée sur le domaine.
		workersDev: false,
		domains: domain ? [domain] : [],
		previewUrls: false,
		env: {
			ROOMS: bindings.durableObject({ worker: "quizroom", exportName: "Room" }),
			QUOTA: bindings.durableObject({ worker: "quizroom", exportName: "Quota" }),
			// Par adresse IP et par minute. Une classe entière peut partager la même adresse.
			API_LIMIT: bindings.rateLimit({ namespace: "81001", simple: { limit: 100, period: 60 } }),
			LOGIN_LIMIT: bindings.rateLimit({ namespace: "81002", simple: { limit: 5, period: 60 } }),
			ROOM_PASSWORD: bindings.secret()
		},
		exports: {
			Room: exports.durableObject({ storage: "sqlite" }),
			Quota: exports.durableObject({ storage: "sqlite" })
		},
		observability: {
			enabled: true,
			// Les journaux d'appels contiendraient l'adresse des joueurs : seules les erreurs sont gardées.
			logs: { enabled: true, invocationLogs: false },
			traces: { enabled: true, headSamplingRate: 0.05 }
		}
	}
});
