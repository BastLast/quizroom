// Liaison avec la salle, côté hôte comme côté joueur. Se rétablit toute seule après une coupure.

import { CONNECT_MS, PING_MS, PROBE_MS, SILENCE_MS } from "./limits.js";

const MAX_DELAY_MS = 8000;
// Réseau saturé de demandes : on laisse la limite par minute se vider.
const BUSY_DELAY_MS = 20000;
const FIRST_ATTEMPTS = 3;

export class Link {
	/**
	 * `hello` renvoie le message qui présente le navigateur à la salle, à chaque connexion.
	 * `isKnown` : la salle nous connaît déjà, on insiste sans fin au lieu d'abandonner.
	 */
	constructor(pin, { hello, isKnown = false, onMessage, onStatus }) {
		this.url = `${location.origin.replace(/^http/, "ws")}/api/rooms/${pin}/live`;
		this.hello = hello;
		this.onMessage = onMessage;
		this.onStatus = onStatus;
		this.isStubborn = isKnown;
		this.isBusy = false;
		this.closed = false;
		this.attempts = 0;
		this.wake = () => document.visibilityState === "visible" && this.checkNow();
		document.addEventListener("visibilitychange", this.wake);
		window.addEventListener("online", this.wake);
		this.connect();
	}

	connect() {
		this.attempts++;
		clearTimeout(this.retryTimer);
		this.retryTimer = null;
		const socket = new WebSocket(this.url);
		this.socket = socket;
		this.lastSeen = Date.now();
		this.openTimer = setTimeout(() => this.retry(), CONNECT_MS);
		socket.onopen = () => {
			if (this.socket !== socket) {
				return;
			}
			clearTimeout(this.openTimer);
			this.lastSeen = Date.now();
			socket.send(JSON.stringify(this.hello()));
		};
		socket.onmessage = event => {
			if (this.socket !== socket) {
				return;
			}
			this.lastSeen = Date.now();
			if (event.data !== "pong") {
				this.receive(JSON.parse(event.data));
			}
		};
		socket.onclose = () => this.socket === socket && this.retry();
		clearInterval(this.heartbeat);
		this.heartbeat = setInterval(() => this.beat(), PING_MS);
	}

	receive(message) {
		if (message.t === "refused") {
			// Trop de liaisons à la fois : c'est passager, la place revient.
			if (message.reason === "busy" || (message.reason === "full" && this.isStubborn)) {
				this.isBusy = true;
				this.isStubborn = true;
				this.retry();
				return;
			}
			this.close();
		}
		else {
			this.isStubborn = true;
			this.attempts = 0;
		}
		this.onMessage(message);
	}

	beat() {
		if (Date.now() - this.lastSeen > SILENCE_MS) {
			this.retry();
		}
		else if (this.socket?.readyState === WebSocket.OPEN) {
			this.socket.send("ping");
		}
	}

	/** Vérifie tout de suite que la salle répond ; sinon refait la liaison. */
	probe(patience = PROBE_MS) {
		const { socket } = this;
		if (socket?.readyState !== WebSocket.OPEN) {
			return;
		}
		const askedAt = Date.now();
		socket.send("ping");
		clearTimeout(this.probeTimer);
		this.probeTimer = setTimeout(() => {
			if (this.socket === socket && this.lastSeen < askedAt) {
				this.retry();
			}
		}, patience);
	}

	/** Au réveil du téléphone ou au retour du réseau, ne pas attendre le prochain battement. */
	checkNow() {
		if (this.retryTimer) {
			this.connect();
		}
		else {
			this.probe();
		}
	}

	retry() {
		this.drop();
		if (this.closed) {
			return;
		}
		if (!this.isStubborn && this.attempts >= FIRST_ATTEMPTS) {
			this.close();
			this.onStatus("unreachable");
			return;
		}
		this.onStatus(this.isBusy ? "busy" : "reconnecting");
		// Un délai en partie aléatoire évite que toute une salle revienne au même instant.
		const delay = this.isBusy ? BUSY_DELAY_MS : Math.min(MAX_DELAY_MS, 500 * 2 ** this.attempts);
		this.isBusy = false;
		this.retryTimer = setTimeout(() => this.connect(), delay * (0.5 + Math.random() / 2));
	}

	send(message) {
		if (this.socket?.readyState !== WebSocket.OPEN) {
			return false;
		}
		this.socket.send(JSON.stringify(message));
		return true;
	}

	drop() {
		clearInterval(this.heartbeat);
		clearTimeout(this.retryTimer);
		clearTimeout(this.openTimer);
		clearTimeout(this.probeTimer);
		this.retryTimer = null;
		const { socket } = this;
		this.socket = null;
		socket?.close();
	}

	close() {
		this.closed = true;
		document.removeEventListener("visibilitychange", this.wake);
		window.removeEventListener("online", this.wake);
		this.drop();
	}
}
