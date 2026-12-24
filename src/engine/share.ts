// The optional anonymous stats: what they contain, and nothing else. The purpose is to
// give new players better starting forecasts and difficulty, so this is only rough
// averages per problem type and the shape of the learning curve. No name, no dates, no
// single answers, nothing about the device. Numbers are rounded so that a set of stats
// does not stand out as one particular person's.

import { bucket } from "../core/buckets";
import { fmtSec } from "../core/stats";
import type { Coach } from "./coach";

export interface SharedStats {
	v: 1;
	/** Practice days so far. */
	days: number;
	/** Learning curve: [effective practice days, projected Normal score]. */
	curve: [number, number][];
	/** Per problem type: [answers, average ms, % right first time]. */
	types: Record<string, [number, number, number]>;
}

const MIN_PER_TYPE = 10;
const to = (step: number, x: number) => Math.round(x / step) * step;

/** null until there is enough practice (100 answers) for the numbers to mean anything. */
export function sharedStats(c: Coach): SharedStats | null {
	const t = c.trajectory;
	if (!t) return null;
	const types: SharedStats["types"] = {};
	for (const l of c.leaks) if (l.n >= MIN_PER_TYPE) types[l.bucket.key] = [to(10, l.n), to(50, l.nowMs), to(5, l.accuracy * 100)];
	return { v: 1, days: t.daysPractised, curve: t.points.slice(-60).map((p) => [to(0.5, p.x), Math.round(p.score)]), types };
}

/** The same content in words, for the "exactly what is shared" list. */
export function describeStats(s: SharedStats): string[] {
	return [
		`Practice days: ${s.days}`,
		`Score as practice grew: ${s.curve.map(([, y]) => y).join(", ")}`,
		...Object.entries(s.types).map(([k, [n, ms, acc]]) => `${bucket(k)?.label ?? k}: about ${n} answers, ${fmtSec(ms, 2)}, ${acc}% right first time`),
	];
}
