// Liaison avec la salle, côté hôte comme côté joueur. Se rétablit toute seule après une coupure.

import { PING_MS, SILENCE_MS } from "./limits.js";

const MAX_DELAY_MS = 30000;
const FIRST_ATTEMPTS = 3;

export class Link {
	/** `hello` présente le navigateur à la salle à chaque connexion. */
	constructor(pin, { hello, onMessage, onStatus }) {
		this.url = `${location.origin.replace(/^http/, "ws")}/api/rooms/${pin}/live`;
		this.hello = hello;
		this.onMessage = onMessage;
		this.onStatus = onStatus;
		this.joined = false;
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
		socket.onopen = () => {
			this.lastSeen = Date.now();
			socket.send(JSON.stringify(this.hello));
		};
		socket.onmessage = event => {
			this.lastSeen = Date.now();
			if (this.socket !== socket || event.data === "pong") {
				return;
			}
			const message = JSON.parse(event.data);
			if (message.t === "refused") {
				this.close();
			}
			else {
				this.joined = true;
				this.attempts = 0;
			}
			this.onMessage(message);
		};
		socket.onclose = () => this.socket === socket && this.retry();
		clearInterval(this.heartbeat);
		this.heartbeat = setInterval(() => this.beat(), PING_MS);
	}

	beat() {
		if (Date.now() - this.lastSeen > SILENCE_MS) {
			this.retry();
		}
		else if (this.socket?.readyState === WebSocket.OPEN) {
			this.socket.send("ping");
		}
	}

	/** Au réveil du téléphone, ne pas attendre le prochain battement. */
	checkNow() {
		if (this.retryTimer) {
			this.connect();
		}
		else {
			this.beat();
		}
	}

	retry() {
		this.drop();
		if (this.closed) {
			return;
		}
		if (!this.joined && this.attempts >= FIRST_ATTEMPTS) {
			this.close();
			this.onStatus("unreachable");
			return;
		}
		this.onStatus("reconnecting");
		// Un délai en partie aléatoire évite que toute une salle revienne au même instant.
		const delay = Math.min(MAX_DELAY_MS, 500 * 2 ** this.attempts);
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
