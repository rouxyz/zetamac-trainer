// Where you are, where you should be, and where you are heading.
//
// Every session is converted into the Normal score it was worth (pace.ts), so
// training counts towards the picture and not only the few standard games. A
// learning curve is then fitted to those points:
//
//   time(x) = limit + (start − limit) · e^(−x/τ)        x = effective practice days
//
// Exponential, because that is what individual (unaveraged) learners follow better
// than the power law (Heathcote, Brown & Mewhort, 2000). A few days of data cannot
// pin down the limit or τ, so both start from priors and the answer is a spread of
// plausible curves, not one line. See ADAPTIVE_ENGINE.md §5.

import { BUCKETS } from "../core/buckets";
import { clamp } from "../core/stats";
import type { QuestionRecord, SessionRecord } from "../core/types";
import { bucketTimes, fitPace, levelOf, normalGameMs, type PaceModel, scoreFor, timedAnswers } from "./pace";

export const DAY_MS = 86_400_000;
/** Answers after which one day's practice has given ~63% of what a day can give (tunable). */
const DAY_SCALE = 150;
/** Day-to-day wobble in log(time) that no curve can explain (tunable). */
const DAY_SD = 0.05;
/**
 * Prior for τ, the practice days that close ~63% of the gap to your limit. The
 * median matches the gains Zetamac users commonly report (roughly 15 points in the
 * first month or so of daily practice); the wide spread allows 4 to 100 days.
 */
const TAU_MEDIAN = 20;
const TAU_SD = 0.8;
/** Answers needed before the user can be placed at all. */
export const MIN_ANSWERS = 100;
/** Answers in a full, worthwhile day; planning assumes this many. */
export const DAILY_DOSE = 250;

/** What a day of `answers` is worth, in effective practice days: more of the same day counts for less and less. */
export const dayValue = (answers: number) => 1 - Math.exp(-answers / DAY_SCALE);

export function startOfDay(t: number): number {
	const d = new Date(t);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Calendar arithmetic, so daylight-saving changes never shift a day. */
export function addDays(day: number, n: number): number {
	const d = new Date(day);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
}

/** Monday 00:00 of the week containing t, local time. */
export function startOfWeek(t: number): number {
	const d = new Date(startOfDay(t));
	return addDays(d.getTime(), -((d.getDay() + 6) % 7));
}

export interface DayPoint {
	/** Local midnight. */
	day: number;
	answers: number;
	/** Effective practice accumulated by the middle of this day. */
	x: number;
	/** log(average ms per Normal question). */
	log: number;
	se: number;
	score: number;
	lo: number;
	hi: number;
}

export interface Band {
	lo: number;
	mid: number;
	hi: number;
}

/** A weighted set of plausible learning curves. */
export interface CurveFit {
	curves: { start: number; limit: number; tau: number; p: number }[];
}

const quantileOf = (vs: { v: number; p: number }[], q: number): number => {
	const s = [...vs].sort((a, b) => a.v - b.v);
	const total = s.reduce((a, x) => a + x.p, 0);
	let acc = 0;
	for (const x of s) {
		acc += x.p / total;
		if (acc >= q) return x.v;
	}
	return s[s.length - 1].v;
};

export function dayPoints(m: PaceModel, questions: readonly QuestionRecord[], untimed: ReadonlySet<string>): DayPoint[] {
	const base = Math.log(normalGameMs(m));
	const by = new Map<number, QuestionRecord[]>();
	for (const q of timedAnswers(questions)) {
		const d = startOfDay(q.shownAt);
		if (!by.has(d)) by.set(d, []);
		by.get(d)!.push(q);
	}
	const out: DayPoint[] = [];
	let x = 0;
	for (const [day, qs] of [...by.entries()].sort((a, b) => a[0] - b[0])) {
		const v = dayValue(qs.length);
		const l = levelOf(m, qs, untimed);
		if (l) {
			const log = base + l.log;
			out.push({ day, answers: qs.length, x: x + v / 2, log, se: l.se, score: scoreFor(Math.exp(log)), lo: scoreFor(Math.exp(log + 1.28 * l.se)), hi: scoreFor(Math.exp(log - 1.28 * l.se)) });
		}
		x += v;
	}
	return out;
}

/** The same per week (from Monday), for histories too long to show day by day. Each day counts by its answers. */
export function weekPoints(points: readonly DayPoint[]): { week: number; day: number; answers: number; score: number }[] {
	const by = new Map<number, DayPoint[]>();
	for (const p of points) {
		const w = startOfWeek(p.day);
		if (!by.has(w)) by.set(w, []);
		by.get(w)!.push(p);
	}
	return [...by.entries()].map(([week, ps]) => {
		const answers = ps.reduce((a, p) => a + p.answers, 0);
		const mean = (f: (p: DayPoint) => number) => ps.reduce((a, p) => a + p.answers * f(p), 0) / answers;
		return { week, day: mean((p) => p.day), answers, score: scoreFor(Math.exp(mean((p) => p.log))) };
	});
}

/** Effective practice days in a set of answers. */
export function practiceSoFar(questions: readonly QuestionRecord[]): number {
	const by = new Map<number, number>();
	for (const q of timedAnswers(questions)) by.set(startOfDay(q.shownAt), (by.get(startOfDay(q.shownAt)) ?? 0) + 1);
	return [...by.values()].reduce((a, n) => a + dayValue(n), 0);
}

/**
 * The user's own speed limit: their times on facts they already know by heart
 * (reading, recalling and typing). No Normal question can average faster than this.
 */
export function personalLimitMs(m: PaceModel): number {
	const t = bucketTimes(m);
	const facts = BUCKETS.filter((b) => b.key.endsWith(".fact"));
	const avg = facts.reduce((a, b) => a + t.get(b.key)!, 0) / facts.length;
	return clamp(avg, 900, 0.8 * normalGameMs(m));
}

const U = Array.from({ length: 12 }, (_, i) => 0.04 + i * 0.08);
const TAUS = Array.from({ length: 11 }, (_, i) => TAU_MEDIAN * Math.exp(TAU_SD * (-2 + 0.4 * i)));

/** Bayesian fit on a grid: start time, how close to the personal limit you end up, and learning rate. */
export function fitCurve(points: readonly DayPoint[], limitMs: number): CurveFit | null {
	if (points.length === 0) return null;
	const sd = (p: DayPoint) => Math.hypot(p.se, DAY_SD);
	const head = points.slice(0, 3);
	const w = head.map((p) => 1 / sd(p) ** 2);
	const centre = head.reduce((a, p, i) => a + w[i] * p.log, 0) / w.reduce((a, b) => a + b, 0);
	const curves: CurveFit["curves"] = [];
	let best = -Infinity;
	for (let i = 0; i < 25; i++) {
		const start = Math.exp(centre + (-0.3 + i * 0.025));
		const limit0 = Math.min(limitMs, start * 0.8);
		for (const u of U) {
			// u = 0 reaches the personal limit; u = 1 never improves. Beta(2,2)-shaped prior.
			const limit = limit0 + u * (start - limit0);
			const lpU = Math.log(u * (1 - u));
			TAUS.forEach((tau, k) => {
				let lp = lpU - 0.5 * (-2 + 0.4 * k) ** 2;
				for (const p of points) {
					const y = Math.log(limit + (start - limit) * Math.exp(-p.x / tau));
					lp -= 0.5 * ((p.log - y) / sd(p)) ** 2;
				}
				best = Math.max(best, lp);
				curves.push({ start, limit, tau, p: lp });
			});
		}
	}
	for (const c of curves) c.p = Math.exp(c.p - best);
	return { curves: curves.filter((c) => c.p > 1e-4) };
}

const at = (c: CurveFit["curves"][number], x: number) => scoreFor(c.limit + (c.start - c.limit) * Math.exp(-x / c.tau));

/**
 * Predicted Normal score after x effective practice days. The band is the middle 90%
 * of plausible curves; because real learners do not follow the curve exactly, it
 * catches about four in five in simulation (tests/learner.test.ts).
 */
export function predict(fit: CurveFit, x: number, tail = 0.05): Band {
	const vs = fit.curves.map((c) => ({ v: at(c, x), p: c.p }));
	return { lo: quantileOf(vs, tail), mid: quantileOf(vs, 0.5), hi: quantileOf(vs, 1 - tail) };
}

/** Effective practice days needed to reach a score: null in a slot = may not get there on this curve. */
export function practiceTo(fit: CurveFit, score: number): { early: number | null; mid: number | null; late: number | null; chance: number } {
	const target = 120_000 / score;
	const vs = fit.curves.map((c) => {
		const f = (target - c.limit) / (c.start - c.limit);
		return { v: f <= 0 ? Infinity : f >= 1 ? 0 : -c.tau * Math.log(f), p: c.p };
	});
	const total = vs.reduce((a, x) => a + x.p, 0);
	const chance = vs.reduce((a, x) => a + (Number.isFinite(x.v) ? x.p : 0), 0) / total;
	const get = (q: number) => {
		const v = quantileOf(vs, q);
		return Number.isFinite(v) ? v : null;
	};
	return { early: get(0.2), mid: get(0.5), late: get(0.8), chance };
}

export interface WeekGoal {
	/** Monday 00:00 local. */
	from: number;
	to: number;
	target: number;
	/** Where the user stood when the goal was set. */
	base: number;
	/** Best evidence so far that week: projected score over the week's last answers. */
	reached: number | null;
	met: boolean;
	practiceDays: number;
	plannedDays: number;
	closed: boolean;
}

export interface Milestone {
	score: number;
	/** Expected date at the planned rhythm; null when the curve may never reach it. */
	when: number | null;
	early: number | null;
	late: number | null;
	chance: number;
}

export type Track = "ahead" | "on" | "behind" | "early";

export interface Trajectory {
	points: DayPoint[];
	/** Projected Normal score right now (recent answers count most). */
	form: Band & { se: number };
	/** What the practice actually done should have produced, predicted from earlier data only. */
	expected: Band | null;
	/** What the planned rhythm would have produced since the first day. */
	ifPlanned: number | null;
	track: Track;
	week: WeekGoal | null;
	pastWeeks: WeekGoal[];
	milestones: Milestone[];
	fit: CurveFit;
	expectedFit: CurveFit | null;
	practice: number;
	daysPractised: number;
	limitScore: number;
}

/** Projected score now: recent answers, halving in weight every 200 answers (most of a full day). */
export function formNow(m: PaceModel, questions: readonly QuestionRecord[], untimed: ReadonlySet<string>, halfLife = 200): (Band & { se: number }) | null {
	const qs = timedAnswers(questions).slice(-600);
	const pos = new Map(qs.map((q, i) => [q.id, qs.length - 1 - i]));
	const l = levelOf(m, qs, untimed, (q) => 0.5 ** (pos.get(q.id)! / halfLife));
	if (!l) return null;
	const y = Math.log(normalGameMs(m)) + l.log;
	return { mid: scoreFor(Math.exp(y)), lo: scoreFor(Math.exp(y + 1.28 * l.se)), hi: scoreFor(Math.exp(y - 1.28 * l.se)), se: l.se };
}

/** Effective practice gained over `days` calendar days at the planned rhythm. */
export const plannedPractice = (days: number, daysPerWeek: number) => (days * daysPerWeek * dayValue(DAILY_DOSE)) / 7;

const goalCache = new Map<string, { base: number; target: number }>();

/** Goal for the week after `earlier`. Cached, because past weeks are asked for again after every game. */
function goalFrom(earlier: QuestionRecord[], untimed: ReadonlySet<string>, daysPerWeek: number): { base: number; target: number } | null {
	const key = `${earlier.length}:${earlier[0].id}:${earlier[earlier.length - 1].id}:${daysPerWeek}`;
	let g = goalCache.get(key);
	if (!g) {
		const m = fitPace(earlier, untimed);
		const x = practiceSoFar(earlier);
		const fit = fitCurve(dayPoints(m, earlier, untimed), personalLimitMs(m));
		if (!fit) return null; // only a handful of answers on each day
		const base = predict(fit, x).mid;
		// The central forecast for a full week, rounded up: about an even chance if the
		// practice gets done. Never less than one point up.
		g = { base, target: Math.max(Math.floor(base) + 1, Math.ceil(predict(fit, x + daysPerWeek * dayValue(DAILY_DOSE)).mid)) };
		goalCache.set(key, g);
	}
	return g;
}

/** Everything about a week's goal is computed from earlier answers alone, so it cannot move during the week. */
function weekGoal(from: number, earlier: QuestionRecord[], during: QuestionRecord[], m: PaceModel, untimed: ReadonlySet<string>, daysPerWeek: number, now: number): WeekGoal | null {
	if (earlier.length < MIN_ANSWERS) return null;
	const g = goalFrom(earlier, untimed, daysPerWeek);
	if (!g) return null;
	const reached = formNow(m, during, untimed);
	const days = new Set(timedAnswers(during).map((q) => startOfDay(q.shownAt)));
	return {
		from,
		to: addDays(from, 7),
		...g,
		reached: reached && during.length >= 40 ? reached.mid : null,
		met: !!reached && during.length >= 40 && Math.round(reached.mid) >= g.target,
		practiceDays: days.size,
		plannedDays: daysPerWeek,
		closed: addDays(from, 7) <= now,
	};
}

/** null until there are enough answers (100) to place the user at all. */
export function buildTrajectory(m: PaceModel, questions: readonly QuestionRecord[], sessions: readonly SessionRecord[], opts: { now: number; daysPerWeek: number }): Trajectory | null {
	const { now, daysPerWeek } = opts;
	const untimed = untimedSessions(sessions);
	const qs = [...timedAnswers(questions)].sort((a, b) => a.shownAt - b.shownAt);
	if (qs.length < MIN_ANSWERS) return null;
	const points = dayPoints(m, qs, untimed);
	const form = formNow(m, qs, untimed);
	if (points.length === 0 || !form) return null;
	const limit = personalLimitMs(m);
	const fit = fitCurve(points, limit)!;
	const practice = practiceSoFar(qs);

	// "Should be" comes from data before this week (or, in week one, before today),
	// so it is a real prediction and not a line drawn through the answer.
	const monday = startOfWeek(now);
	const enough = (ps: DayPoint[]) => ps.reduce((a, p) => a + p.answers, 0) >= MIN_ANSWERS;
	const lastDay = points[points.length - 1].day;
	let known = points.filter((p) => p.day < monday);
	if (!enough(known) || known.length === points.length) known = points.filter((p) => p.day < lastDay);
	const expectedFit = enough(known) ? fitCurve(known, limit) : null;
	const expected = expectedFit ? predict(expectedFit, practice) : null;
	const span = Math.round((startOfDay(now) - points[0].day) / DAY_MS) + 1;
	const ifPlanned = expectedFit ? predict(expectedFit, plannedPractice(span, daysPerWeek)).mid : null;
	const track: Track = !expected ? "early" : form.lo > expected.mid + 0.5 ? "ahead" : form.hi < expected.mid - 0.5 ? "behind" : "on";

	const goals: WeekGoal[] = [];
	for (let w = startOfWeek(points[0].day); w <= now; w = addDays(w, 7)) {
		if (w < addDays(monday, -56)) continue;
		const end = addDays(w, 7);
		const g = weekGoal(w, qs.filter((q) => q.shownAt < w), qs.filter((q) => q.shownAt >= w && q.shownAt < end), m, untimed, daysPerWeek, now);
		if (g) goals.push(g);
	}
	const week = goals.find((g) => g.from === monday) ?? null;

	const perDay = plannedPractice(1, daysPerWeek);
	const next = Math.floor(Math.max(form.mid, predict(fit, practice).mid) / 5) * 5 + 5;
	const dateFor = (x: number | null) => (x === null ? null : addDays(startOfDay(now), Math.ceil(Math.max(0, x - practice) / perDay)));
	const milestones: Milestone[] = [next, next + 5, next + 10, next + 20].map((score) => {
		const t = practiceTo(fit, score);
		return { score, when: dateFor(t.mid), early: dateFor(t.early), late: dateFor(t.late), chance: t.chance };
	});

	return {
		points,
		form,
		expected,
		ifPlanned,
		track,
		week,
		pastWeeks: goals.filter((g) => g.closed),
		milestones,
		fit,
		expectedFit,
		practice,
		daysPractised: new Set(qs.map((q) => startOfDay(q.shownAt))).size,
		limitScore: scoreFor(limit),
	};
}

export function untimedSessions(sessions: readonly SessionRecord[]): Set<string> {
	return new Set(sessions.filter((s) => s.durationSec === null).map((s) => s.id));
}
