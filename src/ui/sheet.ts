// Sheets: panels that come up by themselves to explain or ask something, such as the
// Home Screen guide. Never before the first game of a visit or over a game, one a
// visit, and at most twice each.

import { h } from "./dom";
import { isPlaying } from "./play";

export interface Reminder {
	/** Whether to bring it up. */
	due(now?: number): boolean;
	/** Never again. */
	done(): void;
	/** Once more in a week; the second time is the last. */
	later(): void;
}

const WEEK = 7 * 86_400_000;

/** Kept in localStorage as "done", or the time it was first put off. */
export function reminder(key: string): Reminder {
	const set = (value: string) => {
		try {
			localStorage.setItem(key, value);
		} catch {
			/* private mode: due() is false there too */
		}
	};
	return {
		due(now = Date.now()) {
			try {
				const v = localStorage.getItem(key);
				if (v === null) {
					// Without working storage it would come up every single time.
					localStorage.setItem(`${key}-test`, "1");
					localStorage.removeItem(`${key}-test`);
					return true;
				}
				return v !== "done" && now - Number(v) > WEEK;
			} catch {
				return false;
			}
		},
		done: () => set("done"),
		later() {
			let first = false;
			try {
				first = localStorage.getItem(key) === null;
			} catch {
				/* as above */
			}
			set(first ? String(Date.now()) : "done");
		},
	};
}

/** Since the app was opened: whether a game has been played, and whether a sheet has come up by itself. */
let played = false;
let shown = false;
/** Call when a game ends. Until then nothing gets between opening the app and playing. */
export function gamePlayed(): void {
	played = true;
}

let timer = 0;
/** Open a sheet in a moment, unless the person has moved on or started a game by then. */
export function openSoon(open: () => void): void {
	if (!played || shown) return;
	clearTimeout(timer);
	const page = location.hash;
	timer = window.setTimeout(() => {
		if (location.hash === page && typeof HTMLDialogElement !== "undefined" && !isPlaying() && document.getElementById("overlay")!.hidden && !document.querySelector("dialog[open]")) {
			shown = true;
			open();
		}
	}, 900);
}

export interface Sheet {
	/** Where the content goes. */
	body: HTMLElement;
	/** Close it for good. */
	done(): void;
	/** Close it for now. So does closing it any other way, such as a tap outside it. */
	later(): void;
}

export function openSheet(title: string, text: string, remind: Reminder, closed: () => void = () => {}): Sheet {
	const body = h("div");
	// Saved at the tap itself: the "close" event comes later, and a reload could overtake it.
	let chosen = false;
	const choose = (save: () => void) => {
		if (!chosen) save();
		chosen = true;
		dialog.close();
	};
	const later = () => choose(remind.later);
	const dialog = h("dialog", { class: "sheet", "aria-labelledby": "sheet-title" }, h("h1", { id: "sheet-title", tabindex: "-1", autofocus: true }, title), h("p", { class: "muted" }, text), body);
	dialog.addEventListener("click", (e) => {
		const link = (e.target as HTMLElement).closest("a");
		// The dimmed area around it, or a link to another page of the app.
		if (e.target === dialog || (link && link.target !== "_blank")) later();
	});
	dialog.addEventListener("close", () => {
		later(); // closed another way, such as the back gesture
		dialog.remove();
		closed();
	});
	document.body.append(dialog);
	dialog.showModal();
	return { body, done: () => choose(remind.done), later };
}

/**
 * Ask before something that cannot be undone. Not the browser's own confirm(): where a page is
 * shown inside something else, that can be blocked, and then answers "no" without ever asking.
 */
export function askFirst(title: string, text: string, yes: string): Promise<boolean> {
	if (typeof HTMLDialogElement === "undefined") return Promise.resolve(confirm(`${title}\n${text}`)); // Safari before 15.4
	return new Promise((answer) => {
		let sure = false;
		const dialog = h(
			"dialog",
			{ class: "sheet", "aria-labelledby": "ask-title", "aria-describedby": "ask-text" },
			h("h1", { id: "ask-title", tabindex: "-1", autofocus: true }, title),
			h("p", { id: "ask-text", class: "muted" }, text),
			h(
				"div",
				{ class: "row", style: "margin-top:16px" },
				h("button", { class: "btn danger", type: "button", onclick: () => close(true) }, yes),
				h("button", { class: "btn", type: "button", onclick: () => close(false) }, "Cancel"),
			),
		);
		const close = (v: boolean) => {
			sure = v;
			dialog.close();
		};
		const left = () => close(false); // the back button: the question goes with its page
		dialog.addEventListener("click", (e) => e.target === dialog && close(false));
		dialog.addEventListener("close", () => {
			window.removeEventListener("hashchange", left);
			dialog.remove();
			answer(sure);
		});
		window.addEventListener("hashchange", left);
		document.body.append(dialog);
		dialog.showModal();
	});
}
