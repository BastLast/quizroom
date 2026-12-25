import { DurableObject } from "cloudflare:workers";
import { ROOMS_PER_DAY } from "../js/limits.js";

/** Compteur unique : plafonne le nombre de salles ouvertes par jour (UTC, comme les quotas Cloudflare). */
export class Quota extends DurableObject {
	take() {
		const day = new Date().toISOString().slice(0, 10);
		const saved = this.ctx.storage.kv.get("rooms");
		const count = saved?.day === day ? saved.count : 0;
		if (count >= ROOMS_PER_DAY) {
			return false;
		}
		this.ctx.storage.kv.put("rooms", { day, count: count + 1 });
		return true;
	}
}
