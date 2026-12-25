import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
	// Une image intégrée au CSS ou au JavaScript n'apporterait rien ici.
	build: { assetsInlineLimit: 0 }
});
