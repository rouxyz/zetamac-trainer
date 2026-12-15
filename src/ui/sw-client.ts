// Service-worker registration and update flow. A new version installs in the
// background, then waits; the user applies it with one tap, never mid-game.

import { h, toast } from "./dom";
import { isPlaying } from "./play";

let registration: ServiceWorkerRegistration | null = null;
/** Set when the user taps "Update"; only then may a controller change reload the page. */
let updateAccepted = false;

export function registerSw(): void {
	if (!("serviceWorker" in navigator) || import.meta.env.DEV) return;
	const register = async () => {
		try {
			registration = await navigator.serviceWorker.register("sw.js", { scope: "./" });
			if (registration.waiting) offer(registration.waiting);
			registration.addEventListener("updatefound", () => {
				const w = registration!.installing;
				w?.addEventListener("statechange", () => {
					if (w.state === "installed" && navigator.serviceWorker.controller) offer(w);
				});
			});
			// Standalone apps can stay open for days: check when brought back.
			document.addEventListener("visibilitychange", () => {
				if (document.visibilityState === "visible" && !isPlaying()) void registration?.update().catch(() => {});
			});
		} catch (e) {
			console.warn("service worker registration failed", e);
		}
	};
	// Registered after boot, so the load event has usually fired already.
	if (document.readyState === "complete") void register();
	else window.addEventListener("load", () => void register(), { once: true });
	let reloaded = false;
	navigator.serviceWorker.addEventListener("controllerchange", () => {
		// First install also changes the controller (clients.claim); never reload for that.
		if (reloaded || !updateAccepted) return;
		reloaded = true;
		location.reload();
	});
}

function offer(worker: ServiceWorker): void {
	if (document.querySelector(".update-bar")) return;
	const bar = h(
		"button",
		{
			class: "btn small primary update-bar",
			type: "button",
			onclick: () => {
				if (isPlaying()) return;
				updateAccepted = true;
				worker.postMessage({ type: "SKIP_WAITING" });
			},
		},
		"Update ready — tap to reload",
	);
	document.body.append(bar);
}

export async function checkForUpdate(manual: boolean): Promise<void> {
	if (!registration) {
		if (manual) toast(import.meta.env.DEV ? "No service worker in dev mode" : "Offline support not active");
		return;
	}
	try {
		await registration.update();
		if (manual && !registration.waiting && !registration.installing) toast("You have the latest version");
	} catch {
		if (manual) toast("Could not check (offline?)");
	}
}
