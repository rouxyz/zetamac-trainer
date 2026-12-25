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
