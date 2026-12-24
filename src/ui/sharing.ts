// Asking whether to share practice (src/account/share.ts): in Settings, and once by
// itself after a couple of games. Nothing is sent unless someone picks it here.

import { accountsAvailable } from "../account/account";
import { setShareLevel, shareableGames, shareLevel, type ShareLevel } from "../account/share";
import { describeGame, describeStats, sharedStats } from "../engine/share";
import { chips, h, mount, toast } from "./dom";
import { openSheet, openSoon, reminder } from "./sheet";
import { data, store } from "./store";

export const REPO = "https://github.com/rouxyz/zetamac-trainer";
const ASK_AFTER_GAMES = 2;
const remind = reminder("zd-share");

const AVERAGES = "rough numbers only, like your time per problem type and how your score changed.";
const EVERYTHING = "also every question you were asked, what you typed and how long you took, the kind of session, and how far apart sessions were. This shows best which practice really works.";
const NEVER = "Never your username, real dates or times, or your device. It is kept under a random code that is not connected to an account.";

function choose(to: ShareLevel): Promise<void> {
	const from = shareLevel();
	remind.done();
	return setShareLevel(to).then((sent) => toast(to !== "off" && (from === "off" || to === "everything") ? "Thank you. Change it any time in Settings." : sent ? "What you had shared was deleted" : "Changed. What you had shared will be deleted when you are next online", 3500));
}

/** The exact content of both levels, from this device's own games. */
function preview(): HTMLElement {
	const list = h("div", { class: "small muted" }, "Loading…");
	const fill = async () => {
		const s = sharedStats((await data()).coach);
		if (!s) return mount(list, "Nothing yet: this starts after your first 100 answers.");
		// Any id gives the same preview; the real one is only made when sharing starts.
		const games = (await shareableGames(store.settings.shareId || "preview")).map((x) => x.game);
		const ul = (xs: string[]) => h("ul", { style: "padding-left:18px;margin:6px 0 10px" }, xs.map((x) => h("li", null, x)));
		mount(list, h("strong", null, "Averages"), ul(describeStats(s)), h("strong", null, "Everything: the above, and each game"), ul([`${games.length} games, ${games.reduce((a, g) => a + g.q.length, 0)} questions`, ...games.slice(-3).reverse().map((g) => describeGame(g)), "Days are shifted by a secret number: they show how far apart games were, not the dates."]));
	};
	return h("details", { ontoggle: () => void fill() }, h("summary", null, "See exactly what each one shares"), list);
}

/** For Settings. Off unless chosen. Shows the exact content before anything is sent. */
export function shareSection(redraw: () => void): HTMLElement {
	const level = shareLevel();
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
				if (v !== level) void choose(v).then(redraw);
			},
		),
		h("p", { class: "small", style: "margin-top:10px" }, h("strong", null, "Averages: "), AVERAGES),
		h("p", { class: "small" }, h("strong", null, "Everything: "), EVERYTHING),
		h("p", { class: "small muted" }, `${NEVER} Choosing less deletes what you shared before. Under 13? Ask a parent first.`),
		preview(),
	);
}

/** Call when a page is shown. Asks people who have played a couple of games and have not chosen yet. */
export function offerSharing(games: number): void {
	if (!accountsAvailable()) return;
	// Already sharing, perhaps chosen on another device: if it is ever switched off, do not ask again.
	if (shareLevel() !== "off") return remind.done();
	if (games >= ASK_AFTER_GAMES && remind.due()) openSoon(ask);
}

function ask(): void {
	const sheet = openSheet("Help make Zetadrill better?", "Share how your practice goes, to help work out what really makes people faster. It is your choice, and you can change it any time in Settings.", remind);
	const option = (level: ShareLevel, title: string, text: string) =>
		h(
			"button",
			{
				class: "btn option",
				type: "button",
				onclick: () => {
					sheet.done();
					void choose(level);
				},
			},
			h("strong", null, title),
			h("span", { class: "small muted" }, text),
		);
	sheet.body.append(
		option("everything", "Share everything", "Every question, what you typed and how long you took, the kind of session, and how far apart sessions were. This helps most."),
		option("averages", "Share averages only", "Rough numbers, like your time per problem type and how your score changes."),
		h("button", { class: "btn option", type: "button", onclick: sheet.done }, h("strong", null, "No thanks")),
		h("p", { class: "small muted" }, `${NEVER} Under 13? Ask a parent first.`),
		preview(),
		h("p", { class: "small", style: "margin-bottom:0" }, "Something wrong, or got an idea? ", h("a", { class: "link", href: `${REPO}/issues`, target: "_blank", rel: "noopener" }, "Send feedback"), "."),
	);
}
