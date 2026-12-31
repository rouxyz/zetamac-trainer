// The problem book: exact × and ÷ problems the user got wrong or was clearly slow on.
// They come back on later days until they have been answered right and at a normal pace
// on three separate days (successive relearning; Rawson & Dunlosky, 2022).
// Rebuilt by replaying the history, like everything else.
//
// Not + and −. A Normal game draws × and ÷ from about 1,000 problems each, so one of them
// comes round again in some 70 games. It draws + and − from nearly 10,000 each, which makes
// it some 650 games: there, only getting quicker at the type is of any use.

import { bucketOf } from "../core/buckets";
import { median } from "../core/stats";
import type { Op, QuestionRecord } from "../core/types";
import { type PaceModel, timedAnswers, typicalMs } from "./pace";
import { addDays, startOfDay } from "./trajectory";
import { withoutTypo } from "./typo";

/** Days until the next check after 0, 1, 2 successes (tunable). */
const GAPS = [1, 3, 7];

export interface DeckItem {
	op: Op;
	a: number;
	b: number;
	why: "wrong" | "slow";
	/** Successful checks on separate days. */
	step: number;
	/** Local midnight from which it may come back. */
	due: number;
	misses: number;
	last: number;
}

/** 7 × 48 and 48 × 7 are the same problem. */
export function problemKey(q: { op: Op; a: number; b: number }): string {
	const [x, y] = (q.op === "mul" || q.op === "add") && q.a > q.b ? [q.b, q.a] : [q.a, q.b];
	return `${q.op}:${x}:${y}`;
}

export interface Deck {
	items: Map<string, DeckItem>;
	/** Problems that were in the book and have been cleared. */
	cleared: number;
}

/** Answers a day needs before it says how fast the user was then. */
const DAY_MIN = 20;

/**
 * How long each answer took, as a multiple of what was usual for the user at the time. The pace model
 * describes them now, and someone who has become much faster would otherwise find nearly everything from
 * their first weeks in the book. A day that was faster than the model counts as normal.
 */
function slowness(m: PaceModel, questions: readonly QuestionRecord[]): Map<QuestionRecord, number> {
	const out = new Map(timedAnswers(questions).map((q) => [q, q.rtMs! / typicalMs(m, q)]));
	const days = new Map<number, QuestionRecord[]>();
	for (const q of out.keys()) {
		const d = startOfDay(q.shownAt);
		if (!days.has(d)) days.set(d, []);
		days.get(d)!.push(q);
	}
	let usual = 1;
	for (const qs of days.values()) {
		if (qs.length >= DAY_MIN) usual = Math.max(1, median(qs.map((q) => out.get(q)!)));
		for (const q of qs) out.set(q, out.get(q)! / usual);
	}
	return out;
}

/** `answers` in time order. A typo that was put right at once is no reason to bring a problem back. */
export function buildDeck(m: PaceModel, answers: readonly QuestionRecord[]): Deck {
	const questions = answers.map(withoutTypo);
	const items = new Map<string, DeckItem>();
	const slow = slowness(m, questions);
	let cleared = 0;
	for (const q of questions) {
		if (q.op !== "mul" && q.op !== "div") continue;
		if (!q.solved && q.wrong.length === 0) continue;
		if (bucketOf(q.op, q.a, q.b) === null) continue; // not a Normal problem: no use to the score
		const key = problemKey(q);
		const today = startOfDay(q.shownAt);
		const wrong = !q.firstTryCorrect;
		const it = items.get(key);
		if (wrong || (slow.get(q) ?? 0) > 1.6) {
			items.set(key, {
				op: q.op,
				a: q.a,
				b: q.b,
				why: wrong ? "wrong" : (it?.why ?? "slow"),
				step: 0,
				due: addDays(today, GAPS[0]),
				misses: (it?.misses ?? 0) + 1,
				last: q.shownAt,
			});
		} else if (it && today >= it.due && !((slow.get(q) ?? 0) > 1.3)) {
			it.step++;
			it.last = q.shownAt;
			if (it.step >= GAPS.length) {
				items.delete(key);
				cleared++;
			} else it.due = addDays(today, GAPS[it.step]);
		}
	}
	return { items, cleared };
}

/** What to bring back now: missed before slow, often before once, and those already under way. */
export function dueItems(d: Deck, now: number, limit = 12): DeckItem[] {
	const worth = (i: DeckItem) => (i.why === "wrong" ? 1 : 0) + Math.min(2, i.misses - 1) + (i.step > 0 ? 1 : 0);
	return [...d.items.values()]
		.filter((i) => i.due <= now)
		.sort((x, y) => worth(y) - worth(x) || y.last - x.last)
		.slice(0, limit);
}
