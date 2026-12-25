// Liaison directe entre navigateurs (WebRTC). Le service public de PeerJS ne sert qu'à la mise en relation.

const ROOM_PREFIX = "quizroom-v1-";
const PING_MS = 4000;
const SILENCE_MS = 13000;
const CONNECT_TIMEOUT_MS = 15000;

const randomPin = () => String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));

function createPeer(id) {
	const { Peer } = window;
	return id ? new Peer(id, { debug: 0 }) : new Peer({ debug: 0 });
}

/** Côté hôte : ouvre une salle et reçoit les joueurs. */
export class Room {
	constructor({ onMessage, onLeave, onSignal }) {
		this.onMessage = onMessage;
		this.onLeave = onLeave;
		this.onSignal = onSignal;
		this.connections = new Map();
		this.closed = false;
	}

	/** Faux quand de nouveaux joueurs ne peuvent plus entrer ; les autres continuent de jouer. */
	get online() {
		return Boolean(this.peer) && !this.peer.disconnected;
	}

	async open() {
		for (let attempt = 0; attempt < 5; attempt++) {
			const pin = randomPin();
			try {
				await this.tryOpen(pin);
				this.pin = pin;
				this.watchdog = setInterval(() => this.dropSilent(), PING_MS);
				return pin;
			}
			catch (error) {
				if (error.type !== "unavailable-id") {
					throw error;
				}
			}
		}
		throw new Error("Aucun code de salle libre, réessaie.");
	}

	tryOpen(pin) {
		return new Promise((resolve, reject) => {
			const peer = createPeer(ROOM_PREFIX + pin);
			let opened = false;
			const fail = error => {
				peer.destroy();
				reject(error);
			};
			const timer = setTimeout(() => fail(new Error("Le service de mise en relation ne répond pas.")), CONNECT_TIMEOUT_MS);
			peer.on("open", () => {
				clearTimeout(timer);
				opened = true;
				this.peer = peer;
				this.onSignal(true);
				resolve();
			});
			peer.on("error", error => {
				if (!opened) {
					clearTimeout(timer);
					fail(error);
				}
			});
			peer.on("connection", connection => this.accept(connection));
			// Les joueurs déjà là restent connectés ; il faut revenir en ligne pour en accepter d'autres.
			peer.on("disconnected", () => {
				if (!opened || this.closed) {
					return;
				}
				this.onSignal(false);
				setTimeout(() => !this.closed && peer.disconnected && !peer.destroyed && peer.reconnect(), 2000);
			});
		});
	}

	accept(connection) {
		this.connections.set(connection, Date.now());
		connection.on("data", message => {
			if (!this.connections.has(connection)) {
				return;
			}
			this.connections.set(connection, Date.now());
			if (message?.t === "ping") {
				connection.send({ t: "pong" });
			}
			else if (message && typeof message === "object") {
				this.onMessage(connection, message);
			}
		});
		connection.on("close", () => this.drop(connection));
		connection.on("error", () => this.drop(connection));
	}

	drop(connection) {
		if (this.connections.delete(connection)) {
			connection.close();
			this.onLeave(connection);
		}
	}

	dropSilent() {
		for (const [connection, lastSeen] of this.connections) {
			if (Date.now() - lastSeen > SILENCE_MS) {
				this.drop(connection);
			}
		}
	}

	close() {
		this.closed = true;
		clearInterval(this.watchdog);
		this.peer?.destroy();
	}
}

/** Côté joueur : rejoint une salle et se reconnecte tout seul après une coupure. */
export class Link {
	constructor(pin, { hello, onMessage, onStatus }) {
		this.pin = pin;
		this.hello = hello;
		this.onMessage = onMessage;
		this.onStatus = onStatus;
		this.joined = false;
		this.closed = false;
		this.attempts = 0;
		this.connect();
	}

	connect() {
		this.attempts++;
		const peer = createPeer();
		this.peer = peer;
		this.lastSeen = Date.now();
		const isCurrent = () => this.peer === peer && !this.closed;
		const retry = reason => isCurrent() && this.retry(reason);
		this.heartbeat = setInterval(() => {
			if (Date.now() - this.lastSeen > (this.connection?.open ? SILENCE_MS : CONNECT_TIMEOUT_MS)) {
				retry("timeout");
			}
			else if (this.connection?.open) {
				this.connection.send({ t: "ping" });
			}
		}, PING_MS);
		peer.on("open", () => {
			if (!isCurrent()) {
				return;
			}
			const connection = peer.connect(ROOM_PREFIX + this.pin, { reliable: true });
			this.connection = connection;
			connection.on("open", () => {
				this.lastSeen = Date.now();
				connection.send({ t: "hello", ...this.hello });
			});
			connection.on("data", message => {
				if (!isCurrent()) {
					return;
				}
				this.lastSeen = Date.now();
				if (message?.t !== "pong") {
					this.joined = true;
					this.attempts = 0;
					this.onMessage(message);
				}
			});
			connection.on("close", () => retry("lost"));
		});
		peer.on("error", error => {
			// Perdre seulement la mise en relation ne coupe pas une partie en cours.
			if (!this.connection?.open) {
				retry(error.type);
			}
		});
	}

	retry(reason) {
		this.teardown();
		if (!this.joined && (reason === "peer-unavailable" || this.attempts >= 3)) {
			this.closed = true;
			this.onStatus(reason === "peer-unavailable" ? "unknown-room" : "unreachable");
			return;
		}
		this.onStatus("reconnecting");
		this.retryTimer = setTimeout(() => this.connect(), Math.min(5000, 700 * this.attempts));
	}

	send(message) {
		if (!this.connection?.open) {
			return false;
		}
		this.connection.send(message);
		return true;
	}

	teardown() {
		clearInterval(this.heartbeat);
		clearTimeout(this.retryTimer);
		const { peer } = this;
		this.peer = null;
		this.connection = null;
		peer?.destroy();
	}

	close() {
		this.closed = true;
		this.teardown();
	}
}
