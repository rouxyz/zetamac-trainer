// A second copy of the built app, on a server of its own that a test can switch off
// or put a new version on.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import type { Page } from "@playwright/test";

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

export interface OwnServer {
	url: string;
	/** Publish a new version; the page then has data-release="<name>" on its body. */
	release(name: string): void;
	stop(): Promise<void>;
}

export async function serveApp(): Promise<OwnServer> {
	let current = "";
	const server = createServer((req, res) => {
		const path = new URL(req.url!, "http://localhost").pathname;
		const file = path.endsWith("/") ? `${path}index.html` : path;
		try {
			let body: string | Buffer = readFileSync(join("dist", file));
			if (current && file === "/index.html") body = body.toString().replace("<body", `<body data-release="${current}"`);
			// As a real build does: any change to the app changes the version in the service worker.
			if (current && file === "/sw.js") body = body.toString().replace(/const VERSION = "/, `$&${current}-`);
			res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
			res.end(body);
		} catch {
			res.statusCode = 404;
			res.end();
		}
	});
	await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
		release: (name) => void (current = name),
		stop: () => {
			server.closeAllConnections();
			return new Promise((done) => server.close(() => done()));
		},
	};
}

/** Open it as someone who has dealt with the panels that come up by themselves, and wait for the service worker. */
export async function openOwn(page: Page, server: OwnServer): Promise<void> {
	await page.addInitScript(() => {
		for (const key of ["zd-install", "zd-share"]) localStorage.setItem(key, "done");
	});
	await page.goto(server.url);
	await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}
