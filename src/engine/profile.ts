// Skill profiles, rebuilt deterministically by replaying the stored question
// history. Nothing here is persisted separately, so deleting or importing data
// can never leave the profile out of sync with the history.

import { allSkills, skillInfo } from "../core/skills";
import { linearFit, median, quantile, wilson } from "../core/stats";
import type { Op, QuestionRecord, SessionRecord } from "../core/types";
import { fitPace, logMs, type PaceModel, typicalMs } from "./pace";
import { INITIAL_RATING, type Rating, srtScore, updateRating } from "./rating";
import { isMiss } from "./typo";

export const MIN_OBS = 15; // below this a skill is "not enough data"
export const STRONG_MIN_OBS = 25;
export const WINDOW = 60; // recent observations used for status
export const SLOW_RATIO = 1.25;
export const ACC_NEEDS_WORK = 0.85;
/** ...and the 95% interval must top out below this, so ordinary bad luck cannot trigger it. */
export const ACC_NEEDS_WORK_HI = 0.9;
export const ACC_STRONG = 0.95;
export const DAY = 86_400_000;
const FATIGUE_WEIGHT = 0.5;

export type Status = "insufficient" | "inaccurate" | "slow" | "developing" | "strong";
export type Trend = "unknown" | "improving" | "steady" | "stagnant" | "deteriorated" | "dip";

export const STATUS_LABEL: Record<Status, string> = {
	insufficient: "Not enough data",
	inaccurate: "Needs accuracy",
	slow: "Accurate but slow",
	developing: "Developing",
	strong: "Strong",
};

export const TREND_LABEL: Record<Trend, string> = {
	unknown: "–",
	improving: "Improving",
	steady: "Steady",
	stagnant: "Stagnating",
	deteriorated: "Deteriorated",
	dip: "Recent dip (fatigue?)",
};

/** Expected log response time as a function of item difficulty, fitted to this user. */
export interface SpeedModel {
	a: number;
	b: number;
	n: number;
}

export interface Obs {
	t: number;
	session: string;
	correct: boolean;
	/** log(rt) minus the user's expected log(rt) for that difficulty; null if timing unusable. */
	resid: number | null;
	/** The same against the full pace model, so a different mix of problems never looks like a change in speed. */
	fair: number | null;
	rtMs: number | null;
	difficulty: number;
}

export interface SkillProfile {
	key: string;
	label: string;
	op: Op;
	primary: boolean;
	n: number;
	sessions: number;
	/** Recent-window stats. */
	windowN: number;
	accuracy: number;
	accLo: number;
	accHi: number;
	medianMs: number;
	p25Ms: number;
	p75Ms: number;
	/** Median time relative to this user's usual time for the same difficulty (1 = typical). */
	speedRatio: number;
	rating: number;
	status: Status;
	trend: Trend;
	trendNote: string;
	/** Spaced-review state; null if the skill has not yet been mastered. */
	review: { intervalDays: number; due: number } | null;
	lastPracticed: number;
	meanDifficulty: number;
}

export interface Profile {
	skills: Map<string, SkillProfile>;
	speed: SpeedModel;
	globalRating: number;
	totalObs: number;
	reliableObs: number;
	overallMedianMs: number;
	fatigueSessions: Set<string>;
	builtAt: number;
}

/** Fit log(rt) = a + b·difficulty on reliable first-try-correct answers (most recent 3000). */
export function fitSpeed(qs: readonly QuestionRecord[]): SpeedModel {
	const xs: number[] = [];
	const ys: number[] = [];
	for (let i = qs.length - 1; i >= 0 && xs.length < 3000; i--) {
		const q = qs[i];
		if (q.reliable && q.firstTryCorrect && q.rtMs !== null && q.rtMs > 0) {
			xs.push(q.difficulty);
			ys.push(Math.log(q.rtMs));
		}
	}
	if (xs.length < 20) return { a: Math.log(2500), b: 0, n: xs.length };
	const fit = linearFit(xs, ys);
	// Harder items should never be predicted faster; guard against odd small samples.
	if (fit.b < 0) return { a: median(ys), b: 0, n: xs.length };
	// Centre on the median residual so "1.00×" means a typical answer, not the mean of a skewed distribution.
	const shift = median(ys.map((y, i) => y - (fit.a + fit.b * xs[i])));
	return { a: fit.a + shift, b: fit.b, n: xs.length };
}

export function expectedMs(m: SpeedModel, difficulty: number): number {
	return Math.exp(m.a + m.b * difficulty);
}

/**
 * Possible fatigue inside one session: the last third is clearly slower *for those
 * exact problems* than the first third. Sessions get harder as they go on, so the
 * comparison has to allow for the problems themselves. Heuristic H3.
 */
export function detectFatigue(records: readonly QuestionRecord[], pace: PaceModel): boolean {
	const rs = records.filter((r) => r.solved || r.wrong.length > 0);
	if (rs.length < 24) return false;
	const third = Math.floor(rs.length / 3);
	const first = rs.slice(0, third);
	const last = rs.slice(rs.length - third);
	const res = (xs: readonly QuestionRecord[]) =>
		median(xs.filter((r) => r.reliable && r.firstTryCorrect && r.rtMs).map((r) => logMs(r) - Math.log(typicalMs(pace, r))));
	const acc = (xs: readonly QuestionRecord[]) => xs.filter((r) => r.firstTryCorrect).length / xs.length;
	const slow = res(last) - res(first);
	const accDrop = acc(first) - acc(last);
	if (!Number.isFinite(slow)) return false;
	return slow >= Math.log(1.3) || (slow >= Math.log(1.15) && accDrop >= 0.1);
}

interface SkillAcc {
	rating: Rating;
	obs: Obs[];
	sessions: Set<string>;
	review: { intervalDays: number; due: number } | null;
	lastPracticed: number;
	diffSum: number;
}

export function buildProfile(
	questions: readonly QuestionRecord[],
	sessions: readonly SessionRecord[],
	now = Date.now(),
): Profile {
	const qs = [...questions].sort((x, y) => x.shownAt - y.shownAt || x.idx - y.idx);
	const speed = fitSpeed(qs);
	const pace = fitPace(qs);
	const fatigueSessions = new Set(sessions.filter((s) => s.fatigue).map((s) => s.id));
	const sessionEnd = new Map(sessions.map((s) => [s.id, s.endedAt]));

	let global: Rating = { value: INITIAL_RATING, n: 0 };
	const acc = new Map<string, SkillAcc>();
	const get = (key: string): SkillAcc => {
		let s = acc.get(key);
		if (!s) {
			// A new skill starts from the user's general rating, not from zero.
			s = {
				rating: { value: global.value, n: 0 },
				obs: [],
				sessions: new Set(),
				review: null,
				lastPracticed: 0,
				diffSum: 0,
			};
			acc.set(key, s);
		}
		return s;
	};

	let reliableObs = 0;
	let totalObs = 0;
	const rts: number[] = [];
	// Per-session per-skill tallies for the review schedule, processed at session end.
	let curSession = "";
	let sessionTally = new Map<string, { n: number; correct: number; resid: number[] }>();
	const closeSession = () => {
		if (!curSession) return;
		const end = sessionEnd.get(curSession) ?? 0;
		for (const [key, t] of sessionTally) {
			if (t.n < 3) continue;
			const s = get(key);
			const good = t.correct / t.n >= 0.9 && (t.resid.length === 0 || median(t.resid) <= Math.log(1.15));
			if (!s.review) {
				const w = s.obs.slice(-WINDOW);
				const wAcc = w.filter((o) => o.correct).length / w.length;
				if (good && s.obs.length >= STRONG_MIN_OBS && wAcc >= ACC_STRONG) {
					s.review = { intervalDays: 1, due: end + DAY };
				}
			} else if (end >= s.review.due - DAY / 4) {
				const interval = good ? Math.min(30, s.review.intervalDays * 2) : 1;
				s.review = { intervalDays: interval, due: end + interval * DAY };
			}
		}
		sessionTally = new Map();
	};

	for (const q of qs) {
		if (!q.solved && q.wrong.length === 0) continue; // never really attempted
		if (q.sessionId !== curSession) {
			closeSession();
			curSession = q.sessionId;
		}
		totalObs++;
		const timed = q.reliable && q.rtMs !== null;
		if (timed) {
			reliableObs++;
			if (q.firstTryCorrect) rts.push(q.rtMs!);
		}
		const resid = timed && q.firstTryCorrect ? Math.log(q.rtMs!) - (speed.a + speed.b * q.difficulty) : null;
		// A typo put right at once was known. Its time stays out of the speed figures, as after any wrong first try.
		const known = !isMiss(q);
		// Unreliable timing: still informative about accuracy; score as slow.
		const score = timed ? srtScore(known, q.rtMs!) : known ? 0.1 : -0.1;
		const weight = fatigueSessions.has(q.sessionId) ? FATIGUE_WEIGHT : 1;
		global = updateRating(global, q.difficulty, score, weight);
		for (const key of q.skills) {
			const s = get(key);
			s.rating = updateRating(s.rating, q.difficulty, score, weight);
			s.obs.push({
				t: q.shownAt,
				session: q.sessionId,
				correct: known,
				resid,
				fair: resid === null ? null : logMs(q) - Math.log(typicalMs(pace, q)),
				rtMs: timed && q.firstTryCorrect ? q.rtMs : null,
				difficulty: q.difficulty,
			});
			s.sessions.add(q.sessionId);
			s.lastPracticed = q.shownAt;
			s.diffSum += q.difficulty;
			let t = sessionTally.get(key);
			if (!t) sessionTally.set(key, (t = { n: 0, correct: 0, resid: [] }));
			t.n++;
			if (known) t.correct++;
			if (resid !== null) t.resid.push(resid);
		}
	}
	closeSession();

	// Speed ratios are relative to the user's typical *skill*: one heavily practised
	// slow skill must not make every other skill look fast.
	const raw = new Map<string, number>();
	for (const [key, s] of acc) {
		const resids = s.obs.slice(-WINDOW).flatMap((o) => (o.resid !== null ? [o.resid] : []));
		if (resids.length >= 5) raw.set(key, median(resids));
	}
	const primaryRaw = allSkills()
		.filter((i) => i.primary && (acc.get(i.key)?.obs.length ?? 0) >= MIN_OBS && raw.has(i.key))
		.map((i) => raw.get(i.key)!);
	const centre = primaryRaw.length >= 3 ? median(primaryRaw) : 0;
	const skills = new Map<string, SkillProfile>();
	for (const info of allSkills()) {
		const s = acc.get(info.key);
		skills.set(info.key, summariseSkill(info.key, s, global.value, fatigueSessions, raw.has(info.key) ? Math.exp(raw.get(info.key)! - centre) : NaN));
	}
	return {
		skills,
		speed,
		globalRating: global.value,
		totalObs,
		reliableObs,
		overallMedianMs: median(rts),
		fatigueSessions,
		builtAt: now,
	};
}

function summariseSkill(
	key: string,
	s: SkillAcc | undefined,
	globalRating: number,
	fatigue: Set<string>,
	speedRatio: number,
): SkillProfile {
	const info = skillInfo(key)!;
	const obs = s?.obs ?? [];
	const w = obs.slice(-WINDOW);
	const correct = w.filter((o) => o.correct).length;
	const accuracy = w.length ? correct / w.length : NaN;
	const ci = wilson(correct, w.length);
	const times = w.flatMap((o) => (o.rtMs !== null ? [o.rtMs] : [])).sort((a, b) => a - b);
	const n = obs.length;
	let status: Status;
	if (n < MIN_OBS) status = "insufficient";
	else if (accuracy < ACC_NEEDS_WORK && ci.hi < ACC_NEEDS_WORK_HI) status = "inaccurate";
	else if (speedRatio >= SLOW_RATIO) status = "slow";
	else if (n >= STRONG_MIN_OBS && accuracy >= ACC_STRONG && !(speedRatio > 1.05)) status = "strong";
	else status = "developing";
	const { trend, note } = trendOf(obs, fatigue);
	return {
		key,
		label: info.label,
		op: info.op,
		primary: info.primary,
		n,
		sessions: s?.sessions.size ?? 0,
		windowN: w.length,
		accuracy,
		accLo: ci.lo,
		accHi: ci.hi,
		medianMs: quantile(times, 0.5),
		p25Ms: quantile(times, 0.25),
		p75Ms: quantile(times, 0.75),
		speedRatio,
		rating: s?.rating.value ?? globalRating,
		status,
		trend,
		trendNote: note,
		review: s?.review ?? null,
		lastPracticed: s?.lastPracticed ?? 0,
		meanDifficulty: n ? s!.diffSum / n : NaN,
	};
}

/**
 * Trend: the last two sessions that practised the skill (≥ 5 observations each)
 * against the up-to-80 observations before them. A decline must show in both
 * sessions to count as deterioration; if those sessions were flagged for
 * fatigue it is reported as a dip instead.
 */
export function trendOf(obs: readonly Obs[], fatigue: Set<string>): { trend: Trend; note: string } {
	const bySession: Obs[][] = [];
	for (const o of obs) {
		const last = bySession[bySession.length - 1];
		if (last && last[0].session === o.session) last.push(o);
		else bySession.push([o]);
	}
	const qualifying = bySession.filter((g) => g.length >= 5);
	if (qualifying.length < 3) return { trend: "unknown", note: "Needs at least 3 sessions with this skill." };
	const recent = qualifying.slice(-2);
	const before = bySession
		.slice(0, bySession.indexOf(recent[0]))
		.flat()
		.slice(-80);
	if (before.length < 20) return { trend: "unknown", note: "Needs more earlier history to compare against." };
	const acc = (xs: readonly Obs[]) => xs.filter((o) => o.correct).length / xs.length;
	const res = (xs: readonly Obs[]) => median(xs.flatMap((o) => (o.fair !== null ? [o.fair] : [])));
	const baseAcc = acc(before);
	const baseRes = res(before);
	const worse = (g: readonly Obs[]) =>
		acc(g) <= baseAcc - 0.1 || (Number.isFinite(res(g)) && res(g) - baseRes >= Math.log(1.2));
	const all = recent.flat();
	const dAcc = acc(all) - baseAcc;
	const dRes = res(all) - baseRes;
	const speedPct = Number.isFinite(dRes) ? Math.round((Math.exp(dRes) - 1) * 100) : NaN;
	const fmt = `accuracy ${dAcc >= 0 ? "+" : ""}${Math.round(dAcc * 100)} pts, time ${
		Number.isFinite(speedPct) ? `${speedPct >= 0 ? "+" : ""}${speedPct}%` : "n/a"
	} vs earlier`;
	if (recent.every(worse)) {
		const tired = recent.every((g) => fatigue.has(g[0].session));
		return tired
			? { trend: "dip", note: `Both recent sessions were flagged for possible fatigue (${fmt}).` }
			: { trend: "deteriorated", note: `Worse in both of the last 2 sessions (${fmt}).` };
	}
	if (dRes <= Math.log(0.9) && dAcc > -0.05) return { trend: "improving", note: `Faster (${fmt}).` };
	if (dAcc >= 0.08 && !(dRes > Math.log(1.05))) return { trend: "improving", note: `More accurate (${fmt}).` };
	if (qualifying.length >= 4 && obs.length >= 60 && Math.abs(dRes) < Math.log(1.05) && Math.abs(dAcc) < 0.03)
		return { trend: "stagnant", note: `No measurable change (${fmt}).` };
	return { trend: "steady", note: `No clear change (${fmt}).` };
}

/** Skills with enough data, sorted weakest first by rating within the user's skills. */
export function measured(p: Profile): SkillProfile[] {
	return [...p.skills.values()].filter((s) => s.status !== "insufficient");
}
