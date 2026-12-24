// "Add to Home Screen": a short tutorial that comes up for people using a phone
// browser, with the steps for the browser they are in. Also shown in Settings.
//
// Button names follow Apple's iPhone User Guide ("Turn a website into an app in
// Safari") and Google's Chrome Help ("Use web apps"), December 2026.

import { accountsAvailable, status } from "../account/account";
import { sessionIds } from "../data/db";
import { h, s, toast } from "./dom";
import { isPlaying } from "./play";

export type Guide = "ios-safari" | "ios-chrome" | "ios-other" | "ios-in-app" | "android-chrome" | "android-samsung" | "android-other" | "android-in-app";

/** Browsers built into apps, which usually cannot add to the Home Screen. */
const IN_APP = /Instagram|FBAN|FBAV|FB_IAB|musical_ly|trill|Bytedance|TikTok|Twitter|Snapchat|LinkedInApp|Pinterest|Reddit|Discord|GSA\/|MicroMessenger|\bLine\//i;

/** Which steps fit this browser, or null when it is not a phone. */
export function guideFor(ua: string): Guide | null {
	if (/iPhone|iPod/.test(ua)) {
		// Every real browser on iPhone says "Safari/"; pages shown inside an app do not.
		if (IN_APP.test(ua) || !/Safari\//.test(ua)) return "ios-in-app";
		if (/CriOS/.test(ua)) return "ios-chrome";
		return /FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|Brave|YaBrowser/.test(ua) ? "ios-other" : "ios-safari";
	}
	if (/Android/.test(ua) && /Mobile/.test(ua)) {
		if (IN_APP.test(ua) || /; wv\)/.test(ua)) return "android-in-app";
		if (/SamsungBrowser/.test(ua)) return "android-samsung";
		return /Chrome\//.test(ua) && !/EdgA|OPR\/|YaBrowser|DuckDuckGo/.test(ua) ? "android-chrome" : "android-other";
	}
	return null;
}

export function isInstalled(): boolean {
	return matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

const PATHS = {
	share: "M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2",
	add: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM12 8v8M8 12h8",
	more: "M5 12h.01M12 12h.01M19 12h.01",
	dots: "M12 5v.01M12 12v.01M12 19v.01",
	menu: "M4 6h16M4 12h16M4 18h16",
};

function icon(name: keyof typeof PATHS): HTMLElement {
	const heavy = name === "more" || name === "dots";
	return h("span", { class: "key-icon", "aria-hidden": "true" }, s("svg", { viewBox: "0 0 24 24", width: 16, height: 16, fill: "none", stroke: "currentColor", "stroke-width": heavy ? 3.5 : 2, "stroke-linecap": "round", "stroke-linejoin": "round" }, s("path", { d: PATHS[name] })));
}

const b = (text: string) => h("strong", null, text);
type Step = (Node | string)[];

function steps(g: Guide): Step[] {
	const addIos: Step = ["Scroll down and tap ", icon("add"), " ", b("Add to Home Screen"), "."];
	switch (g) {
		case "ios-safari":
			return [
				["Tap ", icon("more"), " by the address bar, then ", icon("share"), " ", b("Share"), ". If you can already see ", icon("share"), ", just tap that."],
				addIos,
				["Leave ", b("Open as Web App"), " on if you see it, and tap ", b("Add"), "."],
			];
		case "ios-chrome":
			return [["Tap ", icon("share"), " ", b("Share"), " at the right of the address bar."], addIos, ["Tap ", b("Add"), "."]];
		case "ios-other":
			return [["Tap ", icon("share"), " ", b("Share"), ". It may be in your browser's menu."], addIos, ["Tap ", b("Add"), "."]];
		case "android-chrome":
			return [
				["Tap ", icon("dots"), " at the top right."],
				["Tap ", b("Add to Home screen"), ". Some versions say ", b("Install and create shortcut"), "."],
				["Tap ", b("Install"), "."],
			];
		case "android-samsung":
			return [["Tap ", icon("menu"), " at the bottom right."], ["Tap ", b("Add page to"), ", then ", b("Home screen"), "."], ["Tap ", b("Add"), "."]];
		case "android-other":
			return [["Open your browser's menu, usually ", icon("dots"), "."], ["Tap ", b("Add to Home screen"), " or ", b("Install"), "."], ["Confirm, and it appears with your other apps."]];
		case "ios-in-app":
		case "android-in-app": {
			const browser = g === "ios-in-app" ? "Safari" : "Chrome";
			return [["Look for ", icon(g === "ios-in-app" ? "more" : "dots"), " on this screen and tap ", b(`Open in ${browser}`), " or ", b("Open in browser"), "."], ["Can't find it? Copy the link below and paste it into ", browser, "."], ["This guide comes up again there, with the next steps."]];
		}
	}
}

// Chrome, Edge and Samsung Internet can add the app with one tap, once the browser
// has decided to allow it. Keep the offer for when the person asks.
interface InstallOffer extends Event {
	prompt(): Promise<void>;
	userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}
let offer: InstallOffer | null = null;
let refresh: () => void = () => {};
if (typeof window !== "undefined") {
	window.addEventListener("beforeinstallprompt", (e) => {
		e.preventDefault();
		offer = e as InstallOffer;
		refresh();
	});
	window.addEventListener("appinstalled", () => {
		offer = null;
		remember("done");
		document.querySelector<HTMLDialogElement>("dialog.sheet")?.close();
	});
}

/** The steps for one browser. `games`: how many are on this device. */
function tutorial(g: Guide, games: number, installed: () => void): HTMLElement {
	const inApp = g.endsWith("in-app");
	const button = offer
		? h("button", { class: "btn primary big", style: "margin-top:10px", type: "button", onclick: async () => {
				const o = offer;
				offer = null; // a browser's offer works once
				await o?.prompt();
				if ((await o?.userChoice)?.outcome === "accepted") installed();
				refresh();
			} }, "Add to Home Screen")
		: null;
	return h(
		"div",
		null,
		button ?? h("ol", { class: "steps" }, steps(g).map((x) => h("li", null, h("span", null, x)))),
		inApp ? h("button", { class: "btn", type: "button", onclick: copyLink }, "Copy link") : null,
		g.startsWith("ios") && !inApp ? h("p", { class: "small muted", style: "margin-top:12px" }, separateGames(games)) : null,
	);
}

/** iPhone gives a Home Screen app its own storage, so games do not carry over by themselves. */
function separateGames(games: number): (Node | string)[] {
	if (status()) return ["Then log in to your account in the new app, and your games will be there."];
	if (!games || !accountsAvailable()) return ["Do this before you start playing: iPhone keeps the app's games separate from this browser's."];
	return [`iPhone keeps the app's games separate from this browser's. To bring your ${games === 1 ? "game" : `${games} games`}, `, h("a", { href: "#/account" }, "make an account"), " here first, then log in to the new app."];
}

async function copyLink(): Promise<void> {
	const url = location.origin + location.pathname;
	try {
		await navigator.clipboard.writeText(url);
		toast("Link copied");
	} catch {
		toast(url, 8000);
	}
}

// "done": never bring it up again. A time: put off once, then.
const KEY = "zd-install";
const WEEK = 7 * 86_400_000;
function remember(value: string): void {
	try {
		localStorage.setItem(KEY, value);
	} catch {
		/* private mode: due() is false there too */
	}
}
function due(now = Date.now()): boolean {
	try {
		const v = localStorage.getItem(KEY);
		if (v === null) {
			// Without working storage it would come up every single time.
			localStorage.setItem(`${KEY}-test`, "1");
			localStorage.removeItem(`${KEY}-test`);
			return true;
		}
		return v !== "done" && now - Number(v) > WEEK;
	} catch {
		return false;
	}
}

let timer = 0;
/** Call when the home page is shown. Comes up at most twice, a week apart, and never over a game. */
export function offerInstall(games: number): void {
	const g = guideFor(navigator.userAgent);
	if (isInstalled()) return remember("done"); // Android shares this with the browser
	if (!g || !due() || typeof HTMLDialogElement === "undefined") return;
	clearTimeout(timer);
	timer = window.setTimeout(() => {
		const home = /^#?\/?(home)?$/.test(location.hash);
		if (home && !isPlaying() && document.getElementById("overlay")!.hidden && !document.querySelector("dialog[open]")) showSheet(g, games);
	}, 900);
}

function showSheet(g: Guide, games: number): void {
	const inApp = g.endsWith("in-app");
	const body = h("div");
	const next = localStorage.getItem(KEY) === null ? String(Date.now()) : "done"; // the second time is the last
	// Saved at the tap itself: the "close" event comes later, and a reload could overtake it.
	let chosen = false;
	const choose = (value: string) => {
		if (!chosen) remember(value);
		chosen = true;
		sheet.close();
	};
	const done = () => choose("done");
	const notNow = () => choose(next);
	const sheet = h(
		"dialog",
		{ class: "sheet", "aria-labelledby": "install-title" },
		h("h1", { id: "install-title", tabindex: "-1", autofocus: true }, inApp ? "Open Zetadrill in your browser" : "Add Zetadrill to your Home Screen"),
		h("p", { class: "muted" }, inApp ? "You are inside another app, where your games may not be kept. In your browser you can also add Zetadrill to your Home Screen." : "It opens full-screen like any other app, and works offline."),
		body,
	);
	const buttons = () =>
		h(
			"div",
			{ class: "row", style: "margin-top:16px" },
			// Not in another app, where the browser still has steps of its own to show, nor next to the one-tap button.
			inApp || offer ? null : h("button", { class: "btn", type: "button", onclick: done }, "Got it"),
			h("button", { class: "btn quiet", type: "button", onclick: notNow }, "Not now"),
		);
	const draw = () => body.replaceChildren(tutorial(g, games, done), buttons());
	refresh = draw;
	draw();
	sheet.addEventListener("click", (e) => {
		if (e.target === sheet) notNow(); // the dimmed area around it
		if ((e.target as HTMLElement).closest("a")) notNow();
	});
	sheet.addEventListener("close", () => {
		// Closed another way, such as the back gesture. (If it was just installed, that is already saved.)
		if (localStorage.getItem(KEY) !== "done") notNow();
		refresh = () => {};
		sheet.remove();
	});
	document.body.append(sheet);
	sheet.showModal();
}

/** For Settings: this phone's steps, or both kinds on a computer or tablet. */
export function installSection(): HTMLElement {
	if (isInstalled()) return h("p", { class: "small muted" }, "Zetadrill is on your Home Screen and running as an app.");
	const g = guideFor(navigator.userAgent);
	const box = h("div");
	let games = 0;
	const draw = () =>
		box.replaceChildren(
			...(g
				? [tutorial(g, games, () => remember("done"))]
				: [h("details", null, h("summary", null, "On an iPhone or iPad"), tutorial("ios-safari", games, () => {})), h("details", null, h("summary", null, "On Android"), h("ol", { class: "steps" }, steps("android-chrome").map((x) => h("li", null, h("span", null, x)))))]),
		);
	draw();
	refresh = draw;
	void sessionIds().then((ids) => {
		games = ids.length;
		draw();
	});
	return box;
}
