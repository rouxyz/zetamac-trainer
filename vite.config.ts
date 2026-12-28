/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { defineConfig, type Plugin } from "vite";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

/** Emit sw.js with the exact list of built files and a content-hash version. */
function serviceWorker(): Plugin {
	return {
		name: "zetadrill-sw",
		apply: "build",
		generateBundle(_, bundle) {
			const files = Object.keys(bundle).filter((f) => !f.endsWith(".map"));
			const publicFiles = ["manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png"];
			const assets = ["./", "./index.html", ...[...new Set([...files, ...publicFiles])].filter((f) => f !== "index.html").map((f) => `./${f}`)];
			const hash = createHash("sha256");
			for (const f of files.sort()) {
				const item = bundle[f];
				hash.update(f);
				hash.update(item.type === "chunk" ? item.code : typeof item.source === "string" ? item.source : Buffer.from(item.source));
			}
			const version = `${pkg.version}-${hash.digest("hex").slice(0, 10)}`;
			const src = readFileSync(new URL("./sw.template.js", import.meta.url), "utf8")
				.replace("__VERSION__", version)
				.replace("__ASSETS__", JSON.stringify(assets, null, "\t"));
			this.emitFile({ type: "asset", fileName: "sw.js", source: src });
			// The fonts' licence asks to be passed on with them. Not needed offline, so not in the list above.
			this.emitFile({ type: "asset", fileName: "assets/fonts-license.txt", source: readFileSync(new URL("./src/ui/fonts/LICENSE.txt", import.meta.url), "utf8") });
		},
	};
}

export default defineConfig({
	base: "./",
	define: { __APP_VERSION__: JSON.stringify(pkg.version) },
	build: { target: "safari15", sourcemap: false },
	plugins: [serviceWorker()],
	test: { environment: "node", include: ["tests/**/*.test.ts"] },
});
