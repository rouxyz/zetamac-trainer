// Weeks of simulated practice under one policy: plain Normal games, the coach, or the
// coach with something taken out. Shared by the tests and scripts/compare-coach.ts.
// Every policy gets the same practice time, not the same number of questions.

import { BUCKETS, bucketOf, bucketQuestion, familyOf } from "../src/core/buckets";
import { NORMAL, randInt, type Rng, seeded, standardSource } from "../src/core/generate";
import { median, wilson } from "../src/core/stats";
import type { Op, PlanComponent, QuestionRecord, SessionPlan, SessionRecord } from "../src/core/types";
import { type Coach, isStandardGame, recommend } from "../src/engine/coach";
import { buildDeck, dueItems } from "../src/engine/deck";
import { findLeaks } from "../src/engine/leaks";
import { fitPace, normalGameMs, timedAnswers } from "../src/engine/pace";
import { needsCalibration } from "../src/engine/planner";
import { buildProfile, type Profile } from "../src/engine/profile";
import { Sampler } from "../src/engine/sampler";
import { addDays, DAILY_DOSE, formNow, MIN_ANSWERS, startOfDay, untimedSessions } from "../src/engine/trajectory";
import { type Learner, learnerFor, type Person, playSession } from "./learner";

/** Monday 5 January 2026, midday, local time. */
export const START = new Date(2026, 0, 5, 12).getTime();

export interface Policy {
	key: string;
	label: string;
	/** Not the coach at all: only Normal games, or only the type that pays most at every moment (see `bestType`). */
	source?: "normal" | "best";
	/** Never do method sessions, and show no first step after a miss. */
	noMethods?: boolean;
	/** Change the coach's plan before it is played. */
	change?: (plan: SessionPlan, rng: Rng) => SessionPlan;
}

const without = (plan: SessionPlan, ...keys: ("retest" | "paceFactor" | "repair")[]): SessionPlan => {
	const p = { ...plan };
	for (const k of keys) delete p[k];
	if (keys.includes("repair")) p.components = p.components.filter((c) => c.role !== "repair");
	return p;
};
/** Give a share of the focus questions to plain Normal ones (1 = all of them). */
const lessFocus = (plan: SessionPlan, share: number): SessionPlan => {
	const moved = plan.components.reduce((a, c) => a + (c.role === "focus" || c.role === "review" || c.role === "probe" ? c.weight * share : 0), 0);
	const components = plan.components.flatMap((c): PlanComponent[] => {
		if (c.role === "mixed") return [{ ...c, weight: c.weight + moved }];
		if (c.role === "repair") return [c];
		return share >= 1 ? [] : [{ ...c, weight: c.weight * (1 - share) }];
	});
	return { ...plan, components, blockedFraction: share >= 1 ? 0 : plan.blockedFraction };
};
/** The same shares, on types picked blindly (still one per family). */
const blindFocus = (plan: SessionPlan, rng: Rng): SessionPlan => {
	const used = new Set<string>();
	return {
		...plan,
		components: plan.components.map((c) => {
			if (c.role !== "focus") return c;
			const free = BUCKETS.filter((b) => !used.has(familyOf(b.key)));
			const b = free[randInt(rng, 0, free.length - 1)];
			used.add(familyOf(b.key));
			return { ...c, skill: b.key };
		}),
	};
};

const EVERY: readonly Op[] = ["add", "sub", "mul", "div"];
/** Re-asks are another problem of the same type, and so are problems from the book for the operations in `repair`. */
const siblings = (plan: SessionPlan, repair: readonly Op[]): SessionPlan => ({ ...plan, sibling: { retest: EVERY, repair } });

export const POLICIES: readonly Policy[] = [
	{ key: "plain", label: "Plain Normal games", source: "normal" },
	{ key: "coach", label: "Coach as it is" },
	{ key: "noRetest", label: "Coach without re-tests", change: (p) => without(p, "retest") },
	{ key: "noPace", label: "Coach without the pace bar", change: (p) => without(p, "paceFactor") },
	{ key: "noMethods", label: "Coach without methods", noMethods: true },
	{ key: "noBook", label: "Coach without the problem book", change: (p) => without(p, "repair") },
	{ key: "noFocus", label: "Coach without targeting", change: (p) => lessFocus(p, 1) },
	{ key: "halfFocus", label: "Coach with half the targeting", change: (p) => lessFocus(p, 0.5) },
	{ key: "blindFocus", label: "Coach targeting types at random", change: blindFocus },
	{ key: "onlyFocus", label: "Targeting alone, nothing else", noMethods: true, change: (p) => without(p, "retest", "paceFactor", "repair") },
	// Added after the planned results: the two parts that each cost a little, taken out together.
	{ key: "helpersOnly", label: "Coach without targeting or book (added)", change: (p) => lessFocus(without(p, "repair"), 1) },
	{ key: "best", label: "Greedy chooser (knows the true speeds)", source: "best" },
	// Added later still: another problem of the same type in place of the very same one. Sessions take × and ÷ from
	// the book first and hardly ever get to + and −, so the last of these plays almost exactly like the first. Only the
	// exact problem clears the book, so in the second the same problems stay due and lend their types again and again.
	{ key: "sibling", label: "Re-asks: another problem of the type", change: (p) => siblings(p, []) },
	{ key: "siblingBook", label: "Re-asks and book: another of the type", change: (p) => siblings(p, EVERY) },
	{ key: "siblingNotTimes", label: "Re-asks, and + − from the book: another", change: (p) => siblings(p, ["add", "sub"]) },
];
export const policy = (key: string): Policy => {
	const p = POLICIES.find((x) => x.key === key);
	if (!p) throw new Error(`No policy called ${key}. There are: ${POLICIES.map((x) => x.key).join(", ")}.`);
	return p;
};

/**
 * What `buildCoach` gives `recommend`, without the forecast, goals and past weeks that
 * only the pages show. About three times quicker. tests/programme.test.ts checks that
 * the plans come out the same.
 */
export function quickCoach(qs: readonly QuestionRecord[], sessions: readonly SessionRecord[], now: number): Coach {
	const untimed = untimedSessions(sessions);
	const pace = fitPace(qs, untimed);
	const form = timedAnswers(qs).length >= MIN_ANSWERS ? formNow(pace, qs, untimed) : null;
	const attempted = qs.filter((q) => q.solved || q.wrong.length > 0);
	const last = attempted.filter((q) => bucketOf(q.op, q.a, q.b) !== null).slice(-100);
	const right = last.filter((q) => q.firstTryCorrect).length;
	const deck = buildDeck(pace, qs);
	const today = attempted.filter((q) => q.shownAt >= startOfDay(now)).length;

	const game = sessions.filter(isStandardGame).reduce((a, s) => Math.max(a, s.endedAt), 0);
	const since = attempted.filter((q) => q.shownAt > game).length;
	const days = Math.round((startOfDay(now) - startOfDay(game)) / 86_400_000);
	const due = since >= 300 || (game > 0 && days >= 2 && since >= 60);
	return {
		pace,
		trajectory: null,
		leaks: findLeaks(pace, qs, untimed, form ? 120_000 / form.mid : normalGameMs(pace), now),
		deck,
		due: dueItems(deck, now),
		today: { answers: today, dose: DAILY_DOSE, done: today >= DAILY_DOSE },
		accuracy: { value: right / last.length, hi: wilson(right, last.length).hi, n: last.length },
		checkpoint: due ? "due" : null,
	};
}

/** Which days of the week practice falls on, spread out like most people's. */
const WEEK: Record<number, number[]> = { 1: [0], 2: [0, 3], 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 3, 4], 6: [0, 1, 2, 3, 4, 5], 7: [0, 1, 2, 3, 4, 5, 6] };

export interface Outcome {
	/** True average Normal score before the first day and on the day after the last. */
	before: number;
	after: number;
	/** What the app would call "you now" at the end. */
	projected: number;
	minutes: number;
	answers: number;
	/** Share right first time. */
	accuracy: number;
	kinds: Record<string, number>;
	questions: QuestionRecord[];
	sessions: SessionRecord[];
	learner: Learner;
}

export function train(who: Person, how: Policy, opts: { days?: number; minutes?: number; daysPerWeek?: number; onPlan?: (plan: SessionPlan, seen: { questions: QuestionRecord[]; sessions: SessionRecord[]; now: number; recent: SessionPlan[] }) => void } = {}): Outcome {
	const days = opts.days ?? 28;
	const budget = (opts.minutes ?? who.traits.minutes) * 60_000;
	const on = WEEK[opts.daysPerWeek ?? who.traits.daysPerWeek];
	const learner = learnerFor(who);
	const rng = seeded(who.seed * 31 + 5);
	const before = learner.score();
	const qs: QuestionRecord[] = [];
	const ss: SessionRecord[] = [];
	const right: number[] = [];
	const kinds: Record<string, number> = {};
	let recent: SessionPlan[] = [];
	let full: Profile | null = null;
	let owed = 0;
	let used = 0;

	const next = (t: number): ReturnType<typeof playSession> => {
		if (how.source === "best") return playSession(learner, { start: t, mode: "standard", label: "Best type", durationSec: 120, questionLimit: null, plan: null, settings: null, next: () => bucketQuestion(learner.bestType(), rng) });
		const normal = (plan: SessionPlan | null) => {
			const src = standardSource(NORMAL, rng);
			return playSession(learner, { start: t, mode: "standard", label: "Normal · 120 s", durationSec: 120, questionLimit: null, plan, settings: NORMAL, next: () => src() });
		};
		if (how.source === "normal") return normal(null);
		// Once calibration is over it stays over, and coach sessions use only two totals from the profile.
		if (!full || needsCalibration(full)) full = buildProfile(qs, ss, t);
		const profile: Profile = { ...full, totalObs: qs.length, overallMedianMs: median(right) };
		const coach = quickCoach(qs, ss, t);
		let plan = recommend(coach, profile, { now: t, recent });
		opts.onPlan?.(plan, { questions: qs, sessions: ss, now: t, recent });
		if (plan.kind === "calibration" || plan.kind === "checkpoint") return normal(plan);
		if (plan.kind === "method" && how.noMethods) plan = recommend(coach, profile, { now: t, recent, kind: "builder" });
		if (how.change) plan = how.change(plan, rng);
		recent = [plan, ...recent].slice(0, 4);
		const sampler = new Sampler(plan, profile, rng, coach.pace);
		return playSession(learner, { start: t, mode: "adaptive", label: plan.title, durationSec: plan.durationSec, questionLimit: plan.questionCount, plan, settings: null, coached: !how.noMethods, next: (i) => sampler.next(i), observe: (r) => sampler.observe(r) });
	};

	for (let day = 0; day < days; day++) {
		if (!on.includes(day % 7)) continue;
		learner.newDay(day);
		owed += budget;
		// Time over or under carries to the next day, so everyone ends within a minute of the same total.
		for (let t = addDays(START, day) + 12 * 3_600_000; owed - used >= 60_000; ) {
			const r = next(t);
			for (const q of r.questions) {
				qs.push(q);
				if (q.reliable && q.firstTryCorrect && q.rtMs !== null) right.push(q.rtMs);
			}
			ss.push(r.session);
			const kind = r.session.plan?.kind ?? (how.source === "best" ? "best" : "normal");
			kinds[kind] = (kinds[kind] ?? 0) + 1;
			used += r.session.activeMs;
			t = r.session.endedAt + 60_000;
		}
		learner.endDay();
	}
	learner.newDay(days);
	const untimed = untimedSessions(ss);
	return {
		before,
		after: learner.score(),
		projected: formNow(fitPace(qs, untimed), qs, untimed)?.mid ?? Number.NaN,
		minutes: used / 60_000,
		answers: qs.length,
		accuracy: qs.filter((q) => q.firstTryCorrect).length / qs.length,
		kinds,
		questions: qs,
		sessions: ss,
		learner,
	};
}
