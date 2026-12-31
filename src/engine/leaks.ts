// Where the points are. A Normal score is 120 s divided by the average time per
// question, and that average is a weighted sum over problem types. So for each type
// we can say how many points it would be worth to do it at the pace the user
// already reaches on their better answers.

import { BUCKETS, bucketOf, type Bucket } from "../core/buckets";
import { clamp, quantile } from "../core/stats";
import type { QuestionRecord } from "../core/types";
import { bucketTimes, expectedMs, type PaceModel, scoreFor, timedAnswers } from "./pace";
import { startOfDay } from "./trajectory";
import { isMiss } from "./typo";

export interface Leak {
	bucket: Bucket;
	/** Timed answers of this type, ever. */
	n: number;
	/** Share known at the first try over the last 40. A typo put right at once counts as known. */
	accuracy: number;
	/** Average time now, slips included, for a typical problem of this type. */
	nowMs: number;
	/** The user's own quicker answers (35th percentile). */
	goalMs: number;
	/** Points a Normal score would gain if this type ran at goalMs. */
	points: number;
	/** Answers today: practising the same thing all day pays less and less. */
	today: number;
	/** Practised over many days without getting faster: change the approach. */
	stuck: boolean;
}

const HALF_LIFE = 40;
const PSEUDO = 8;

export function findLeaks(m: PaceModel, questions: readonly QuestionRecord[], untimed: ReadonlySet<string>, msPerQuestion: number, now: number): Leak[] {
	const base = bucketTimes(m);
	const by = new Map<string, QuestionRecord[]>();
	for (const q of timedAnswers(questions)) {
		const k = bucketOf(q.op, q.a, q.b);
		if (!k) continue;
		if (!by.has(k)) by.set(k, []);
		by.get(k)!.push(q);
	}
	const today = startOfDay(now);
	return BUCKETS.map((bucket) => {
		const qs = by.get(bucket.key) ?? [];
		const mean = base.get(bucket.key)!;
		const rel = qs.map((q) => Math.min(15_000, q.rtMs!) / expectedMs(m, q, untimed.has(q.sessionId)));
		let num = PSEUDO;
		let den = PSEUDO;
		rel.forEach((r, i) => {
			const w = 0.5 ** ((rel.length - 1 - i) / HALF_LIFE);
			num += w * r;
			den += w;
		});
		const level = num / den;
		const quick = rel.filter((_, i) => qs[i].firstTryCorrect).slice(-60).sort((a, b) => a - b);
		const reach = quick.length >= 10 ? clamp(quantile(quick, 0.35), 0.55 * level, 0.95 * level) : 0.8 * level;
		const nowMs = mean * level;
		const goalMs = mean * reach;
		const recent = qs.slice(-40);
		return {
			bucket,
			n: qs.length,
			accuracy: recent.length ? recent.filter((q) => !isMiss(q)).length / recent.length : Number.NaN,
			nowMs,
			goalMs,
			points: scoreFor(msPerQuestion - bucket.share * (nowMs - goalMs)) - scoreFor(msPerQuestion),
			today: qs.filter((q) => q.shownAt >= today).length,
			stuck: isStuck(qs, rel),
		};
	}).sort((a, b) => b.points - a.points);
}

/**
 * Flat for long enough to mean something: 60+ answers over 6+ practice days in the
 * last three weeks, and the later half no faster than the earlier. A few flat days
 * prove nothing, because a few days should not show much gain anyway.
 */
function isStuck(qs: QuestionRecord[], rel: number[]): boolean {
	const last = qs[qs.length - 1];
	if (!last) return false;
	const from = qs.findIndex((q) => q.shownAt >= last.shownAt - 21 * 86_400_000);
	const r = rel.slice(from);
	const days = new Set(qs.slice(from).map((q) => startOfDay(q.shownAt)));
	if (r.length < 60 || days.size < 6) return false;
	const half = Math.floor(r.length / 2);
	const med = (xs: number[]) => quantile([...xs].sort((a, b) => a - b), 0.5);
	return med(r.slice(half)) >= 0.98 * med(r.slice(0, half));
}
