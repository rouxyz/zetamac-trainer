// The scrolling reminder. A web app cannot see which other apps are open, but the
// iPhone's Shortcuts app can react when one opens. So the phone does the watching,
// and Zetadrill only tells it one thing: the date of the last day that was drilled.
// The message is a link that runs a shortcut on the same phone; nothing goes online.

import type { SessionRecord } from "./types";

/** What counts as having drilled today. */
export type ReminderRule = "off" | "game" | "day";

/** Names the setup guide tells the user to give their shortcuts. */
export const DONE_SHORTCUT = "Zetadrill Done";
export const CHECK_SHORTCUT = "Zetadrill Check";
/** Sent by the setup test: any text that can never equal a date, so the alarm stays armed. */
export const TEST_MESSAGE = "test";

/** A finished game shorter than this is a warm-up, not a drill. */
const MIN_ANSWERS = 15;

/** Local date as yyyy-MM-dd, the format the check shortcut compares with. */
export function dayStamp(t: number): string {
	const d = new Date(t);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function drilledToday(rule: ReminderRule, sessions: readonly SessionRecord[], today: { done: boolean }, now: number): boolean {
	if (rule === "day") return today.done;
	return sessions.some((s) => !s.interrupted && s.attempted >= MIN_ANSWERS && dayStamp(s.endedAt) === dayStamp(now));
}

/** Link that runs the "done" shortcut with a line of text (Apple's documented URL scheme). */
export function doneLink(text: string): string {
	return `shortcuts://run-shortcut?name=${encodeURIComponent(DONE_SHORTCUT)}&input=text&text=${encodeURIComponent(text)}`;
}
