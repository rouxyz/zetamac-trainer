// Entry point: settings, storage, tabs, hash router, service worker.

import "./old-safari";
import "./ui/style.css";
import "./ui/skins/base.css";
import "./ui/skins/squared.css";
import "./ui/skins/adding.css";
import "./ui/skins/soroban.css";
import "./ui/skins/scoreboard.css";
import "./ui/skins/carbon.css";
import { h, mount, toast } from "./ui/dom";
import { offerInstall } from "./ui/install";
import { isPlaying, recoverDrafts, setFinishHandler } from "./ui/play";
import { showResults } from "./ui/results";
import { startAccount } from "./account/account";
import { startCounting } from "./account/count";
import { offerSharing } from "./ui/sharing";
import { gamePlayed } from "./ui/sheet";
import { loadPictures, showPictures } from "./ui/pictures";
import { data, loadSettings } from "./ui/store";
import { registerSw } from "./ui/sw-client";
import { renderAccount, watchSync } from "./ui/views/account";
import { renderHistory } from "./ui/views/history";
import { renderHome } from "./ui/views/home";
import { renderPlay } from "./ui/views/playSetup";
import { renderProgress } from "./ui/views/progress";
import { renderSettings } from "./ui/views/settings";
import { renderTrain } from "./ui/views/train";

const ICONS: Record<string, string> = {
	home: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
	play: "M8 5v14l11-7z",
	train: "M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5M12 11a1 1 0 1 0 1 1M14 10l7-7M17 3h4v4",
	stats: "M4 20V10M10 20V4M16 20v-7M22 20H2",
	history: "M12 7v5l3 2M3 12a9 9 0 1 0 3-6.7M3 4v4h4",
	settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 2.9-1.2V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
};

const TABS: [string, string][] = [
	["home", "Home"],
	["play", "Play"],
	["train", "Train"],
	["stats", "Stats"],
	["history", "History"],
	["settings", "Settings"],
];

function renderTabs(active: string): void {
	const nav = document.getElementById("tabs")!;
	nav.replaceChildren(
		...TABS.map(([id, label]) => {
			const a = h("a", { href: `#/${id}`, "aria-current": id === active ? "page" : undefined });
			a.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[id]}"/></svg>`;
			a.append(label);
			return a;
		}),
	);
}

let routeSeq = 0;
/** The day the page was last drawn on. */
let drawnOn = "";
async function route(): Promise<void> {
	if (isPlaying()) return;
	drawnOn = new Date().toDateString();
	const seq = ++routeSeq;
	const [, name, sub] = location.hash.replace(/^#/, "").split("/");
	const view = name || "home";
	// A fresh container per visit: async renders that finish after the user has
	// moved on write into a detached element instead of over the new view.
	const root = h("div", { "data-page": view }); // for the themes
	document.getElementById("app")!.replaceChildren(root);
	showPictures(!["play", "train", "stats", "progress", "history", "account", "settings"].includes(view));
	renderTabs(view === "progress" ? "home" : view === "account" ? "settings" : view);
	window.scrollTo(0, 0);
	try {
		switch (view) {
			case "play":
				renderPlay(root);
				break;
			case "train":
				await renderTrain(root, sub);
				break;
			case "stats": {
				mount(root, h("h1", null, "Analytics"), h("p", { class: "muted" }, "Loading…"));
				const m = await import("./ui/views/stats");
				if (seq === routeSeq) await m.renderStats(root);
				break;
			}
			case "progress":
				await renderProgress(root);
				break;
			case "history":
				await renderHistory(root, sub);
				break;
			case "account":
				renderAccount(root, sub);
				break;
			case "settings":
				renderSettings(root);
				break;
			default:
				await renderHome(root);
		}
		// One thing at a time, only after a game, and only on pages where people are about to start something.
		if (!["home", "play", "train"].includes(view)) return;
		const games = await data().then((d) => d.sessions.length, () => 0);
		if (seq === routeSeq && !(view === "home" && offerInstall(games))) offerSharing(games);
	} catch (e) {
		console.error(e);
		mount(root, h("h1", null, "Something went wrong"), h("p", { class: "muted" }, String((e as Error)?.message ?? e)), h("p", null, "Your saved data is untouched. Try reloading."), view === "play" ? null : h("a", { class: "btn", href: "#/play" }, "Play anyway"));
	}
}

async function boot(): Promise<void> {
	try {
		await loadSettings();
	} catch (e) {
		console.error(e);
	}
	// Before the first page is drawn, so it knows whether this device is logged in.
	await startAccount().catch((e) => console.error("account load failed", e));
	setFinishHandler((f) => {
		if (f.records.length) gamePlayed();
		showResults(f, () => void route());
	});
	window.addEventListener("hashchange", () => {
		// A link in a sheet over the results, or the back button: go there, not underneath.
		document.getElementById("overlay")!.hidden = true;
		void route();
	});
	try {
		if (await recoverDrafts()) toast("Recovered answers from an unfinished game");
	} catch (e) {
		console.error("draft recovery failed", e);
	}
	await loadPictures().catch((e) => console.error("pictures failed", e));
	await route();
	void data(); // warm the profile so planned sessions can start instantly
	void navigator.storage?.persist?.().catch(() => {});
	registerSw();
	startCounting();
	// Games fetched from the account appear at once.
	watchSync(refresh);
	// A Home Screen app can stay open for days, and pages say things about "today".
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible" && drawnOn !== new Date().toDateString()) refresh();
	});
}

/** Draw the page again with what is new, unless that would interrupt something. */
function refresh(): void {
	const view = location.hash.replace(/^#\/?/, "").split("/")[0] || "home";
	const reading = ["home", "progress", "stats", "history", "train"].includes(view);
	if (reading && !isPlaying() && document.getElementById("overlay")!.hidden) void route();
	else void data();
}

// iOS shows buttons as pressed only on pages that listen for touches.
document.addEventListener("touchstart", () => {}, { passive: true });
void boot();
