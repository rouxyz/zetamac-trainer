// Counting players: while the app is on screen it tells the server so, every few
// minutes, and again when it is closed or put away. That says how many people are here
// now, and how many came each day.
//
// Nothing sent says who anyone is. The code is random and changes every day, so one
// day cannot be linked to the next. "How many this week" is worked out from `gap`, the
// number of days since this device last opened the app. No log-in is sent, and nothing
// about games. Everyone is counted unless they ask to be left out, at the bottom of
// Settings: UK rules (PECR) allow this without asking first only if people can object.

import { store } from "../ui/store";
import { ACCOUNTS_URL, call } from "./api";

const KEY = "zd-here";
const DAY = 86_400_000;
/** The server's "here now" means seen in the last 5 minutes. */
const EVERY = 4 * 60_000;

export interface Mark {
	/** Days since 1970 (UTC). */
	day: number;
	/** Today's random code. */
	k: string;
	/** Days since the last counted day, at most 30; null on a device never counted before. */
	gap: number | null;
	/** The last day the server confirmed. Stays on the device. */
	last: number | null;
}

/** Today's mark: the same one all day, so that asking twice never counts twice. */
export function markFor(before: Mark | null, today: number, random: () => string): Mark {
	if (before?.day === today) return before;
	const last = before?.last ?? null;
	return { day: today, k: random(), gap: last === null ? null : Math.min(30, Math.max(1, today - last)), last };
}

const newCode = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
const save = (m: Mark) => localStorage.setItem(KEY, JSON.stringify(m));

/** What "Leave me out" took off the device. Held until the app closes, so changing your mind does not count you twice. */
let removed: Mark | null = null;
const read = () => (JSON.parse(localStorage.getItem(KEY) ?? "null") as Mark | null) ?? removed;

function forget(): void {
	try {
		removed = read();
		localStorage.removeItem(KEY);
	} catch {
		/* nothing was kept */
	}
}

/** When this page last said it is here; 0 once it has said it left. */
let sentAt = 0;
async function sayHere(): Promise<void> {
	if (!ACCOUNTS_URL || navigator.webdriver) return; // not automated browsers
	if (!store.settings.countMe) return forget(); // perhaps chosen on another device
	if (document.visibilityState !== "visible" || navigator.onLine === false || Date.now() - sentAt < 60_000) return;
	sentAt = Date.now();
	try {
		const m = markFor(read(), Math.floor(Date.now() / DAY), newCode);
		save(m); // before sending: if the answer is lost, the next try is the same person
		await call("/here", { day: m.day, k: m.k, gap: m.gap });
		if (store.settings.countMe) save({ ...m, last: m.day });
	} catch {
		// Offline, or no storage (then every visit would look new, so it is not counted).
	}
}

/** Drop out of "here now" at once. If this gets lost, the server stops counting it after 5 minutes. */
function sayGone(closing = false): void {
	if (!sentAt) return;
	sentAt = 0;
	try {
		const m = read();
		if (!m) return;
		const url = `${ACCOUNTS_URL}/here`;
		const body = JSON.stringify({ day: m.day, k: m.k, gone: true });
		// While a page closes, Chrome drops its beacons if it has a service worker, so that sends one
		// as well (sw.template.js). The server ignores repeats.
		if (closing) navigator.serviceWorker?.controller?.postMessage({ type: "GOODBYE", url, body });
		navigator.sendBeacon(url, body); // as plain text the browser need not ask the server first
	} catch {
		/* no storage, so it was never counted */
	}
}

/** Call once at start. */
export function startCounting(): void {
	void sayHere();
	setInterval(() => void sayHere(), EVERY);
	document.addEventListener("visibilitychange", () => (document.visibilityState === "visible" ? void sayHere() : sayGone()));
	window.addEventListener("pagehide", () => sayGone(true));
}

/** After someone asks to be left out, or back in. */
export function countingChanged(): void {
	if (!store.settings.countMe) sayGone();
	void sayHere();
}
