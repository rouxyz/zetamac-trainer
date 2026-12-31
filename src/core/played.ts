// Whether a game was played to its end. Leaving the app stops the clock and hides the
// question, so a game that was paused and then finished is as good as any other.

import type { SessionRecord } from "./types";

export function playedInFull(s: Pick<SessionRecord, "durationSec" | "activeMs" | "score" | "plan">): boolean {
	if (s.durationSec !== null) return s.activeMs >= s.durationSec * 1000; // pauses are not in it
	const count = s.plan?.questionCount;
	return typeof count === "number" && s.score >= count;
}

/**
 * Up to version 1.9.0 a single pause marked the whole game as interrupted. Those that went on
 * to the end are put right whenever they are read. What is stored stays as it is, because
 * syncing relies on a saved game never changing.
 */
export function asPlayed(s: SessionRecord): SessionRecord {
	return s.interrupted && playedInFull(s) ? { ...s, interrupted: false, paused: s.paused ?? true } : s;
}
