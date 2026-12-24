// Zetadrill service worker. Precaches the whole app at install (the list is
// generated at build time), then serves it cache-first so it works offline.
const VERSION = "__VERSION__";
const CACHE = `zetadrill-${VERSION}`;
const ASSETS = __ASSETS__;

self.addEventListener("install", (event) => {
	event.waitUntil(
		caches.open(CACHE).then((c) => c.addAll(ASSETS.map((a) => new Request(a, { cache: "reload" })))),
	);
	// Do not skipWaiting automatically: the page asks the user first.
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			await Promise.all(keys.filter((k) => k.startsWith("zetadrill-") && k !== CACHE).map((k) => caches.delete(k)));
			await self.clients.claim();
		})(),
	);
});

self.addEventListener("message", (event) => {
	if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
	const req = event.request;
	// The goodbye a closing page sends (src/account/count.ts). Left to the browser, it is dropped along with the page.
	if (req.method === "POST" && req.url.endsWith("/here") && (req.headers.get("Content-Type") || "").startsWith("text/plain")) {
		event.respondWith(req.text().then((body) => fetch(req.url, { method: "POST", body })));
		return;
	}
	if (req.method !== "GET") return;
	const url = new URL(req.url);
	if (url.origin !== self.location.origin) return;
	if (req.mode === "navigate") {
		// App shell: always the cached index.html (single-page app, hash routing).
		event.respondWith(
			caches.match("./index.html", { ignoreSearch: true, ignoreVary: true }).then((r) => r || fetch(req)),
		);
		return;
	}
	event.respondWith(
		caches.match(req, { ignoreSearch: true, ignoreVary: true }).then(
			(hit) =>
				hit ||
				fetch(req).then((res) => {
					if (res.ok && res.type === "basic") {
						const copy = res.clone();
						caches.open(CACHE).then((c) => c.put(req, copy));
					}
					return res;
				}),
		),
	);
});
