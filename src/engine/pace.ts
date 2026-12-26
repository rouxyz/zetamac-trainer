// Personal pace model: how long *this* user takes on *any* Normal problem.
//
// log(time) = a + b·difficulty + Σ wᵢ·featureᵢ, fitted by ridge regression. With
// little data the weights stay near zero and it behaves like the one-line speed
// model; as answers accumulate the features take over. It answers three questions:
// what a session is worth as a Normal score, which types cost the most time, and
// whether a given answer was slow for that exact problem.

import { bucketQuestion, BUCKETS } from "../core/buckets";
import { seeded } from "../core/generate";
import { countBorrows, countCarries } from "../core/skills";
import { linearFit } from "../core/stats";
import type { Op, Question, QuestionRecord } from "../core/types";

const LAMBDA = 8;
/** Times below this are treated as this (a lucky buffered keystroke, not recall). */
const FLOOR_MS = 300;
const PRIOR = { a: Math.log(1100), b: 0.14 };

/** Features of a problem, of which the fit uses one more: whether it was asked against the pace bar. */
const FEATURES = 26;
/**
 * A usual day-to-day gap between coach sessions and Normal games, as SD of the log time. It is learned from 0,
 * so that a day or two on which the two happened to differ says little.
 */
const GAP_SD = 0.08;

/**
 * Coach sessions with a pace bar bring back the exact problems the user is slow on, and hurrying costs
 * slips. Both take time that a Normal game would not, whatever the type of problem.
 */
const isPaced = (q: QuestionRecord) => q.targetMs !== undefined;
const isPlain = (q: QuestionRecord) => q.mode === "standard" || q.mode === "benchmark";

type Item = Pick<Question, "op" | "a" | "b" | "answer" | "difficulty">;

const log2 = (n: number) => Math.log2(Math.max(2, n));
const flag = (b: boolean) => (b ? 1 : 0);

function features(op: Op, a: number, b: number, answer: number, untimed: boolean): number[] {
	const f = new Array<number>(FEATURES).fill(0);
	f[0] = flag(untimed);
	f[1] = String(Math.abs(answer)).length;
	if (op === "add") {
		f[2] = 1;
		f[3] = countCarries(a, b);
		f[4] = log2(Math.min(a, b));
		f[5] = flag(a % 10 === 0 || b % 10 === 0);
	} else if (op === "sub") {
		f[6] = 1;
		f[7] = a >= b ? countBorrows(a, b) : 1;
		f[8] = log2(Math.min(b, Math.abs(a - b)));
		f[9] = flag(b % 10 === 0 || a % 10 === 0);
	} else if (op === "mul") {
		const lo = Math.min(a, b);
		const hi = Math.max(a, b);
		f[10] = 1;
		f[11] = flag(hi > 12);
		f[12] = flag(lo >= 6 && lo <= 9);
		f[13] = flag(lo === 12);
		f[14] = flag(lo === 2 || lo === 10 || lo === 11 || hi === 10 || hi === 11);
		f[15] = log2(a * b);
		f[16] = flag(hi > 12 && (hi % 10) * lo >= 10);
		f[17] = flag(hi > 12 && hi % 10 === 0);
	} else {
		f[18] = 1;
		f[19] = flag(answer > 12);
		f[20] = flag(b >= 6 && b <= 9);
		f[21] = flag(b === 12);
		f[22] = flag(b === 2 || b === 5 || b === 10 || b === 11);
		f[23] = log2(a);
		f[24] = flag(answer > 12 && Math.floor(answer / 10) * 10 * b !== a);
		f[25] = flag(answer % 10 === 0);
	}
	return f;
}

export interface PaceModel {
	a: number;
	b: number;
	mean: number[];
	sd: number[];
	w: number[];
	/** Mean ÷ median time per operation: turns "typical" into "average, slips included". */
	lift: Record<Op, number>;
	/** log(time against the pace bar ÷ time for the same problems in a Normal game), for this user. */
	pacedGap: number;
	n: number;
}

/** Solve Ax = y for a symmetric positive-definite A (Cholesky). */
function solve(A: number[][], y: number[]): number[] {
	const n = y.length;
	const L = A.map((r) => [...r]);
	const x = [...y];
	for (let i = 0; i < n; i++) {
		for (let j = 0; j <= i; j++) {
			let s = L[i][j];
			for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
			L[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / L[j][j];
		}
	}
	for (let i = 0; i < n; i++) {
		for (let k = 0; k < i; k++) x[i] -= L[i][k] * x[k];
		x[i] /= L[i][i];
	}
	for (let i = n - 1; i >= 0; i--) {
		for (let k = i + 1; k < n; k++) x[i] -= L[k][i] * x[k];
		x[i] /= L[i][i];
	}
	return x;
}

/** Answers that say something about pace: solved, with an uninterrupted timing. */
export function timedAnswers(qs: readonly QuestionRecord[]): QuestionRecord[] {
	return qs.filter((q) => q.solved && q.reliable && q.rtMs !== null && q.rtMs > 0);
}

export const logMs = (q: QuestionRecord) => Math.log(Math.max(FLOOR_MS, q.rtMs!));

/** Fit on the most recent 3,000 timed answers. `untimed` holds ids of sessions without a clock. */
export function fitPace(questions: readonly QuestionRecord[], untimed: ReadonlySet<string> = new Set()): PaceModel {
	const qs = timedAnswers(questions).slice(-3000);
	const y = qs.map(logMs);
	// 20 pseudo-answers of prior keep the first games sane.
	const base = linearFit(
		[...qs.map((q) => q.difficulty), ...Array.from({ length: 20 }, (_, i) => 2 + (i % 7))],
		[...y, ...Array.from({ length: 20 }, (_, i) => PRIOR.a + PRIOR.b * (2 + (i % 7)))],
	);
	const b = Math.max(0, base.b);
	const a = base.b >= 0 ? base.a : y.reduce((s, v) => s + v, 0) / Math.max(1, y.length);
	// The last column keeps what the pace bar costs out of the other weights. Predictions leave it out.
	const X = qs.map((q) => [...features(q.op, q.a, q.b, q.answer, untimed.has(q.sessionId)), flag(isPaced(q))]);
	const p = FEATURES + 1;
	const mean = new Array<number>(p).fill(0);
	const sd = new Array<number>(p).fill(0);
	for (const r of X) for (let j = 0; j < p; j++) mean[j] += r[j] / X.length;
	for (const r of X) for (let j = 0; j < p; j++) sd[j] += (r[j] - mean[j]) ** 2 / X.length;
	for (let j = 0; j < p; j++) sd[j] = sd[j] > 1e-6 ? Math.sqrt(sd[j]) : Infinity; // unseen feature → no effect
	const A = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => (i === j ? LAMBDA : 0)));
	const v = new Array<number>(p).fill(0);
	X.forEach((r, i) => {
		const z = r.map((x, j) => (x - mean[j]) / sd[j]);
		const res = y[i] - (a + b * qs[i].difficulty);
		for (let j = 0; j < p; j++) {
			v[j] += z[j] * res;
			for (let k = 0; k <= j; k++) A[j][k] += z[j] * z[k];
		}
	});
	const model: PaceModel = { a, b, mean, sd, w: qs.length ? solve(A, v) : v, lift: { add: 1.12, sub: 1.12, mul: 1.12, div: 1.12 }, pacedGap: 0, n: qs.length };
	for (const op of ["add", "sub", "mul", "div"] as Op[]) {
		let got = 0;
		let want = 0;
		qs.forEach((q, i) => {
			if (q.op !== op) return;
			got += Math.exp(y[i]);
			want += typicalMs(model, q, untimed.has(q.sessionId));
		});
		model.lift[op] = (got + 1.12 * 20 * 1800) / (want + 20 * 1800);
	}
	model.pacedGap = pacedGap(model, qs);
	return model;
}

/**
 * How much longer the user takes against the pace bar than in a Normal game, beyond what the types of
 * problem explain. Only days with both count, so that getting faster over the weeks is not mistaken for it.
 */
function pacedGap(m: PaceModel, qs: readonly QuestionRecord[]): number {
	const days = new Map<string, { paced: QuestionRecord[]; plain: QuestionRecord[] }>();
	for (const q of qs) {
		if (!isPaced(q) && !isPlain(q)) continue;
		const d = new Date(q.shownAt).toDateString();
		if (!days.has(d)) days.set(d, { paced: [], plain: [] });
		days.get(d)![isPaced(q) ? "paced" : "plain"].push(q);
	}
	const none: ReadonlySet<string> = new Set();
	let sum = 0;
	let weight = 1 / GAP_SD ** 2;
	for (const { paced, plain } of days.values()) {
		const a = levelOf(m, paced, none);
		const b = levelOf(m, plain, none);
		if (!a || !b) continue;
		const w = 1 / (a.se ** 2 + b.se ** 2);
		sum += w * (a.log - b.log);
		weight += w;
	}
	return sum / weight;
}

/** Typical (median) time for this exact problem at the user's average level. */
export function typicalMs(m: PaceModel, q: Item, untimed = false): number {
	const f = features(q.op, q.a, q.b, q.answer, untimed);
	let y = m.a + m.b * q.difficulty;
	for (let j = 0; j < f.length; j++) y += (m.w[j] * (f[j] - m.mean[j])) / m.sd[j];
	return Math.exp(y);
}

/** Average time including slips and slow ones: what the problem costs in a game. */
export function averageMs(m: PaceModel, q: Item, untimed = false): number {
	return typicalMs(m, q, untimed) * m.lift[q.op];
}

/** Average time to expect for an answer as it was given, against the pace bar or not: what to judge it by. */
export function expectedMs(m: PaceModel, q: QuestionRecord, untimed: boolean): number {
	return averageMs(m, q, untimed) * (isPaced(q) ? Math.exp(m.pacedGap) : 1);
}

// A fixed sample of every problem type stands in for "a Normal game", so the
// projected score never moves because of which questions happened to come up.
const SAMPLE: { key: string; share: number; items: Question[] }[] = BUCKETS.map((b, i) => {
	const rng = seeded(4242 + i);
	return { key: b.key, share: b.share, items: Array.from({ length: b.share > 0.03 ? 60 : 24 }, () => bucketQuestion(b.key, rng)) };
});

/** Average time per problem type at the model's level. */
export function bucketTimes(m: PaceModel): Map<string, number> {
	return new Map(SAMPLE.map((s) => [s.key, s.items.reduce((a, q) => a + averageMs(m, q), 0) / s.items.length]));
}

/** Average time per question over a whole Normal game at the model's level. */
export function normalGameMs(m: PaceModel): number {
	const t = bucketTimes(m);
	return BUCKETS.reduce((a, b) => a + b.share * t.get(b.key)!, 0);
}

/** Normal score (120 s) for an average time per question. */
export const scoreFor = (msPerQuestion: number) => 120_000 / msPerQuestion;

export interface Level {
	/** log(actual time ÷ modelled time): below 0 means faster than the model's average. */
	log: number;
	se: number;
	n: number;
}

/**
 * How fast a set of answers was, relative to what the model expects for those exact
 * problems. Ratio of sums, so slips and slow answers count for the time they cost.
 */
export function levelOf(m: PaceModel, qs: readonly QuestionRecord[], untimed: ReadonlySet<string>, weight: (q: QuestionRecord) => number = () => 1): Level | null {
	const xs = timedAnswers(qs);
	if (xs.length < 8) return null;
	let got = 0;
	let want = 0;
	const parts = xs.map((q) => {
		const w = weight(q);
		// Beyond 15 s it is a distraction, not arithmetic.
		const t = Math.min(15_000, Math.max(FLOOR_MS, q.rtMs!));
		const e = expectedMs(m, q, untimed.has(q.sessionId));
		got += w * t;
		want += w * e;
		return { w, t, e };
	});
	const r = got / want;
	const v = parts.reduce((s, p) => s + (p.w * (p.t - r * p.e)) ** 2, 0) / want ** 2;
	return { log: Math.log(r), se: Math.max(0.03, Math.sqrt(v) / r), n: xs.length };
}

/** True when an answer took clearly longer than this problem usually would. */
export function wasSlow(m: PaceModel, q: QuestionRecord, factor = 1.6): boolean {
	return q.reliable && q.rtMs !== null && q.rtMs > factor * typicalMs(m, q);
}
