import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [cloudflareTest({ config: true, miniflare: { bindings: { ROOM_PASSWORD: "mot-de-passe-de-test" } } })],
	test: { include: ["test/worker/**/*.test.js"] }
});
