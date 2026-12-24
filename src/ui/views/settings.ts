// Settings: theme, game feedback, adaptive challenge, backup/restore, resets,
// storage status and install instructions.

import { accountsAvailable, forgetAccount, status } from "../../account/account";
import { allQuestions, allSessions, bulkPut, clearAll, clearHistory, kvAll } from "../../data/db";
import { makeBackup, parseBackup } from "../../data/backup";
import { chips, h, mount, toast } from "../dom";
import { APP_VERSION, type Challenge, data, DEFAULT_SETTINGS, invalidate, IS_BETA, loadSettings, saveSettings, store, type Theme } from "../store";
import { accountLine } from "./account";
import { setShareLevel, shareableGames, shareIfDue, shareLevel, type ShareLevel } from "../../account/share";
import { describeGame, describeStats, sharedStats } from "../../engine/share";
import { checkForUpdate } from "../sw-client";

const REPO = "https://github.com/rouxyz/zetamac-trainer";
const link = (text: string, href: string) => h("a", { href, target: "_blank", rel: "noopener" }, text);

export function renderSettings(root: HTMLElement): void {
	const st = store.settings;
	const redraw = () => renderSettings(root);
	const set = async (fn: () => void) => {
		fn();
		await saveSettings();
		redraw();
	};
	const storageInfo = h("p", { class: "small muted" }, "Checking storage…");
	void describeStorage().then((t) => (storageInfo.textContent = t));
	const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

	mount(
		root,
		h("h1", null, "Settings"),
		accountsAvailable()
			? [
					h("h2", null, "Account"),
					h("a", { class: "item", href: "#/account" }, h("div", null, h("div", null, "Same progress on every device"), h("div", { class: "small muted" }, "Log in with a username and password")), h("span", { class: "muted" }, `${accountLine()} ›`)),
				]
			: null,
		h("h2", null, "Appearance"),
		chips<Theme>(
			[
				{ value: "dark", label: "Dark" },
				{ value: "light", label: "Light" },
				{ value: "system", label: "System" },
			],
			st.theme,
			(v) => void set(() => (st.theme = v)),
		),
		h("h2", null, "During a game"),
		toggle("Highlight wrong answers in red", st.highlightWrong, (v) => void set(() => (st.highlightWrong = v))),
		toggle("Show the answer after 2 wrong tries", st.revealAfter > 0, (v) => void set(() => (st.revealAfter = v ? 2 : 0))),
		toggle("Pace bar in coach sessions", st.paceBar, (v) => void set(() => (st.paceBar = v))),
		toggle("Show a first step after a mistake (training only)", st.methodHints, (v) => void set(() => (st.methodHints = v))),
		h("p", { class: "small muted" }, "Answers are checked as you type, like Zetamac: a correct answer moves on instantly, so the keypad never needs a return key."),
		h("h2", null, "Adaptive challenge"),
		chips<Challenge>(
			[
				{ value: "gentle", label: "Gentle" },
				{ value: "standard", label: "Standard" },
				{ value: "hard", label: "Hard" },
			],
			st.challenge,
			(v) => void set(() => (st.challenge = v)),
		),
		h("p", { class: "small muted" }, "Shifts the pace target in coach sessions, and how hard questions are in the sessions you pick yourself. Hard means a tighter pace and harder questions."),
		h("h2", null, "Your data"),
		h(
			"p",
			{ class: "small muted" },
			status()
				? "Your games are on this device and, encrypted, in your account. Keep a backup too: without your password, nobody can open the account."
				: `Your games stay on this device${st.shareStats ? ", apart from what you chose to share below" : ". Nothing is sent anywhere"}. Export regularly: it is your backup, and the way to move data between Safari and the Home Screen app (iOS keeps their storage separate).`,
		),
		h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: exportData }, "Export JSON"), importButton(false, redraw), importButton(true, redraw)),
		storageInfo,
		accountsAvailable() ? [h("h2", null, "Help improve Zetadrill"), shareSection(redraw)] : null,
		h("h2", null, "Reset"),
		h(
			"div",
			{ class: "row" },
			h(
				"button",
				{
					class: "btn danger",
					type: "button",
					onclick: async () => {
						if (!confirm(`Delete all games and statistics${status() ? " from your account and all your devices" : ""}? Settings are kept. Export first if you may want them back.`)) return;
						await clearHistory();
						invalidate();
						store.plan = null;
						void shareIfDue(true);
						toast("Statistics reset");
					},
				},
				"Reset statistics",
			),
			h(
				"button",
				{
					class: "btn danger",
					type: "button",
					onclick: async () => {
						if (!confirm(status() ? "Erase everything on this device and log out? Games already synced stay in your account." : "Erase everything, including settings? This cannot be undone.")) return;
						await setShareLevel("off");
						await forgetAccount();
						await clearAll();
						invalidate();
						store.settings = structuredClone(DEFAULT_SETTINGS);
						store.plan = null;
						await loadSettings();
						toast("App reset");
						redraw();
					},
				},
				"Reset app",
			),
		),
		h("h2", null, "Install on iPhone"),
		standalone
			? h("p", { class: "small muted" }, "Running as a Home Screen app.")
			: h(
					"ol",
					{ class: "small", style: "padding-left:18px;line-height:1.6" },
					h("li", null, "Open this page in Safari."),
					h("li", null, "Tap the Share button, then “Add to Home Screen”."),
					h("li", null, "Open Zetadrill from the Home Screen. It works offline from then on."),
				),
		h("h2", null, "About"),
		h("p", { class: "small muted" }, `Version ${APP_VERSION.replace("-beta", " beta")}. Inspired by Zetamac; independent and not affiliated with it.`),
		IS_BETA ? h("p", { class: "small muted" }, "This is a beta: things may change or go wrong, so export a backup now and then.") : null,
		h("p", { class: "small" }, link("Report a problem", `${REPO}/issues`), " · ", link("Privacy", `${REPO}#privacy`)),
		h("button", { class: "btn small", type: "button", onclick: () => void checkForUpdate(true) }, "Check for update"),
	);
}

/** Off unless chosen here. Shows the exact content before anything is sent. */
function shareSection(redraw: () => void): HTMLElement {
	const level = shareLevel();
	const list = h("div", { class: "small muted" }, "Loading…");
	const fill = async () => {
		const s = sharedStats((await data()).coach);
		if (!s) return mount(list, "Nothing yet: this starts after your first 100 answers.");
		// Any id gives the same preview; the real one is only made when sharing starts.
		const games = (await shareableGames(store.settings.shareId || "preview")).map((x) => x.game);
		const ul = (xs: string[]) => h("ul", { style: "padding-left:18px;margin:6px 0 10px" }, xs.map((x) => h("li", null, x)));
		mount(list, h("strong", null, "Averages"), ul(describeStats(s)), h("strong", null, "Everything: the above, and each game"), ul([`${games.length} games, ${games.reduce((a, g) => a + g.q.length, 0)} questions`, ...games.slice(-3).reverse().map((g) => describeGame(g)), "Days are shifted by a secret number: they show how far apart games were, not the dates."]));
	};
	return h(
		"div",
		null,
		h("p", { class: "small muted" }, "Choose what to share to help work out which practice makes people faster."),
		chips<ShareLevel>(
			[
				{ value: "off", label: "Off" },
				{ value: "averages", label: "Averages" },
				{ value: "everything", label: "Everything" },
			],
			level,
			(v) => {
				if (v === level) return;
				void setShareLevel(v)
					.then((done) => toast(v !== "off" && (level === "off" || v === "everything") ? "Thank you. Change it any time." : done ? "What you had shared was deleted" : "Changed. What you had shared will be deleted when you are next online", 3500))
					.then(redraw);
			},
		),
		h("p", { class: "small", style: "margin-top:10px" }, h("strong", null, "Averages: "), "rough numbers only, like your time per problem type and how your score changed."),
		h("p", { class: "small" }, h("strong", null, "Everything: "), "also every question you were asked, what you typed and how long you took, the kind of session, and how far apart sessions were. This shows best which practice really works."),
		h("p", { class: "small muted" }, "Never your username, real dates or times, or your device. It is kept under a random code that is not connected to an account. Choosing less deletes what you shared before. Under 13? Ask a parent first."),
		h("details", { ontoggle: () => void fill() }, h("summary", null, "See exactly what each one shares"), list),
	);
}

function toggle(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
	return h(
		"label",
		{ class: "field" },
		h("span", null, label),
		h("input", { type: "checkbox", class: "switch", checked: value, onchange: (e: Event) => onChange((e.target as HTMLInputElement).checked) }),
	);
}

async function describeStorage(): Promise<string> {
	try {
		const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
		const est = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
		const used = est?.usage !== undefined ? `${(est.usage / 1024 / 1024).toFixed(1)} MB used` : "usage unknown";
		return `Storage: ${used}; ${persisted ? "persistent (protected from automatic clean-up)" : "not marked persistent (the browser may clear it under storage pressure; Home Screen apps are exempt from Safari's 7-day rule)"}.`;
	} catch {
		return "Storage status unavailable.";
	}
}

async function exportData(): Promise<void> {
	const backup = makeBackup(await allSessions(), await allQuestions(), await kvAll(), APP_VERSION);
	const blob = new Blob([JSON.stringify(backup)], { type: "application/json" });
	const name = `zetadrill-backup-${new Date().toISOString().slice(0, 10)}.json`;
	const file = new File([blob], name, { type: "application/json" });
	// iOS: the share sheet is the most reliable way to save a file ("Save to Files").
	const nav = navigator as Navigator & { canShare?: (d: unknown) => boolean };
	if (nav.canShare?.({ files: [file] })) {
		try {
			await navigator.share({ files: [file], title: name });
			return;
		} catch (e) {
			if ((e as Error).name === "AbortError") return;
		}
	}
	const url = URL.createObjectURL(blob);
	const a = h("a", { href: url, download: name });
	document.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
	toast(`Exported ${backup.sessions.length} sessions`);
}

function importButton(replace: boolean, redraw: () => void): HTMLElement {
	const input = h("input", { type: "file", accept: "application/json,.json", hidden: true });
	input.addEventListener("change", async () => {
		const f = input.files?.[0];
		if (!f) return;
		const r = parseBackup(await f.text());
		input.value = "";
		if (!r.ok) {
			alert(`Import failed: ${r.error}\nNothing was changed.`);
			return;
		}
		const msg = replace
			? `Replace ALL current data${status() ? ", in your account and on all your devices," : ""} with ${r.sessions.length} sessions from this backup?`
			: `Merge ${r.sessions.length} sessions from this backup into your data? Sessions already present are kept once.`;
		if (!confirm(msg)) return;
		await bulkPut(r.sessions, r.questions, replace ? r.settings : null, replace);
		invalidate();
		store.plan = null;
		if (replace) {
			const { shareStats, shareFull, shareId } = store.settings;
			await loadSettings();
			// Not in the file, so keep this device's own choice.
			Object.assign(store.settings, { shareStats, shareFull, shareId });
			await saveSettings();
			redraw(); // this page still shows, and would edit, the settings from before
		}
		toast(`Imported ${r.sessions.length} sessions`);
	});
	return h(
		"span",
		null,
		input,
		h("button", { class: "btn", type: "button", onclick: () => input.click() }, replace ? "Restore (replace)" : "Import (merge)"),
	);
}
