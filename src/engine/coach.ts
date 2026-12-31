// The coach: one object with everything the app needs to say where the user stands
// and what to do next, rebuilt from the history. `recommend` turns it into the next
// session. Every reason it gives quotes the number behind it.

import { bucketOf, familyOf } from "../core/buckets";
import { NORMAL } from "../core/generate";
import { methodFor } from "../core/methods";
import { fmtPct, fmtSec, wilson } from "../core/stats";
import type { GameSettings, PlanComponent, QuestionRecord, SessionPlan, SessionRecord } from "../core/types";
import { buildDeck, type Deck, type DeckItem, dueItems, problemKey } from "./deck";
import { findLeaks, type Leak } from "./leaks";
import { fitPace, normalGameMs, type PaceModel } from "./pace";
import { basePlan, calibrationPlan, estimate, needsCalibration, normaliseWeights } from "./planner";
import type { Profile } from "./profile";
import { buildTrajectory, DAILY_DOSE, startOfDay, type Trajectory, untimedSessions } from "./trajectory";
import { isMiss } from "./typo";

/** A standard game is due after this many training answers, or on a new day two or more days after the last one. */
const CHECK_ANSWERS = 300;
const CHECK_DAYS = 2;
/** Problems from the book in one Score builder. */
export const FROM_BOOK = 5;

export interface Coach {
	pace: PaceModel;
	trajectory: Trajectory | null;
	leaks: Leak[];
	deck: Deck;
	due: DeckItem[];
	/** `problems`: keys of what was asked today, so that sessions do not bring it round again. */
	today: { answers: number; dose: number; done: boolean; problems: ReadonlySet<string> };
	/** Share known at the first try over the last 100 Normal-range answers. A typo put right at once counts as known. */
	accuracy: { value: number; hi: number; n: number };
	/** Why a standard game should be played now, or null. */
	checkpoint: string | null;
}

/** A completed game under Normal rules: the only scores that compare directly. */
export function isStandardGame(s: SessionRecord): boolean {
	const same = (g: GameSettings) => JSON.stringify({ ...g, durationSec: 0 }) === JSON.stringify({ ...NORMAL, durationSec: 0 });
	return (s.mode === "standard" || s.mode === "benchmark") && !s.interrupted && s.durationSec === 120 && s.settings !== null && same(s.settings);
}

export function buildCoach(questions: readonly QuestionRecord[], sessions: readonly SessionRecord[], opts: { now: number; daysPerWeek: number }): Coach {
	const { now } = opts;
	const qs = [...questions].sort((a, b) => a.shownAt - b.shownAt || a.idx - b.idx);
	const untimed = untimedSessions(sessions);
	const pace = fitPace(qs, untimed);
	const trajectory = buildTrajectory(pace, qs, sessions, opts);
	const ms = trajectory ? 120_000 / trajectory.form.mid : normalGameMs(pace);
	const deck = buildDeck(pace, qs);
	const attempted = qs.filter((q) => q.solved || q.wrong.length > 0);
	const today = attempted.filter((q) => q.shownAt >= startOfDay(now));
	const last = attempted.filter((q) => bucketOf(q.op, q.a, q.b) !== null).slice(-100);
	const right = last.filter((q) => !isMiss(q)).length;
	return {
		pace,
		trajectory,
		leaks: findLeaks(pace, qs, untimed, ms, now),
		deck,
		due: dueItems(deck, now),
		today: { answers: today.length, dose: DAILY_DOSE, done: today.length >= DAILY_DOSE, problems: new Set(today.map(problemKey)) },
		accuracy: { value: right / last.length, hi: wilson(right, last.length).hi, n: last.length },
		checkpoint: checkpointDue(attempted, sessions, now),
	};
}

function checkpointDue(attempted: QuestionRecord[], sessions: readonly SessionRecord[], now: number): string | null {
	const games = sessions.filter(isStandardGame);
	const last = games.reduce((a, s) => Math.max(a, s.endedAt), 0);
	const since = attempted.filter((q) => q.shownAt > last).length;
	if (!last) return attempted.length >= CHECK_ANSWERS ? "You have not played a full Normal game yet, so nothing here compares directly with a Zetamac score." : null;
	const days = Math.round((startOfDay(now) - startOfDay(last)) / 86_400_000);
	if (since >= CHECK_ANSWERS) return `You have answered ${since} training questions since your last full Normal game.`;
	if (days >= CHECK_DAYS && since >= 60) return `Your last full Normal game was ${days} days and ${since} training questions ago.`;
	return null;
}

/**
 * Points on offer per unit of practice. Discounted for what was already drilled
 * today, raised a little where data is thin, and doubled for the narrow × and ÷
 * types: practice gains are largely problem-specific (RESEARCH.md A1), so a pool of
 * 88 problems should move faster than one of 4,000. The factor 2 sits between "no
 * difference" and "fully proportional"; tests/learner.test.ts checks both ends.
 */
export function priority(l: Leak): number {
	const [, op, sub] = l.bucket.key.split(".");
	const narrow = (op === "mul" || op === "div") && sub !== "fact" ? 2 : 1;
	return l.points * narrow * Math.exp(-l.today / 30) * (1 + 0.6 / Math.sqrt(1 + l.n / 5));
}

/** Focus types: the biggest leaks, one per family (+, −, ×, ÷) so every session stays mixed. */
function chooseFocus(leaks: readonly Leak[], n: number): Leak[] {
	const out: Leak[] = [];
	for (const l of [...leaks].sort((a, b) => priority(b) - priority(a))) {
		if (out.length >= n) break;
		if (l.points < 0.05) continue;
		if (out.some((o) => familyOf(o.bucket.key) === familyOf(l.bucket.key))) continue;
		out.push(l);
	}
	return out;
}

function leakReason(l: Leak): string {
	return `${l.bucket.label}: ${fmtSec(l.nowMs)} on average, but ${fmtSec(l.goalMs)} on your better answers. Closing that gap is worth about ${l.points.toFixed(1)} points per game.`;
}

function evidenceOf(l: Leak): { label: string; value: string } {
	return {
		label: l.bucket.label,
		value: `${fmtSec(l.nowMs)} now · ${fmtSec(l.goalMs)} on good answers · ${l.n ? fmtPct(l.accuracy) : "–"} right first time · ${l.n} answers · ${(l.bucket.share * 100).toFixed(0)}% of a game`,
	};
}

/** Next session. `recent` is adaptive plans, newest first. */
export function recommend(c: Coach, p: Profile, opts: { recent?: readonly SessionPlan[]; now?: number; kind?: "builder" | "method" } = {}): SessionPlan {
	const now = opts.now ?? Date.now();
	const recent = opts.recent ?? [];
	if (needsCalibration(p)) return calibrationPlan(p, now);
	if (opts.kind === "method") return methodPlan(c, now, null);
	if (opts.kind === "builder") return builderPlan(c, p, now);
	if (c.checkpoint) return checkpointPlan(c, p, now);
	// Method work is slow by design: at most one session in four.
	if (!recent.slice(0, 3).some((r) => r.kind === "method")) {
		if (c.accuracy.n >= 60 && c.accuracy.hi < 0.85)
			return methodPlan(c, now, `Only ${fmtPct(c.accuracy.value)} of your last ${c.accuracy.n} answers were right first time, not counting typos. Speed built on that would mostly rehearse mistakes, so this one has no clock.`);
		const shaky = chooseFocus(c.leaks, 4).find((l) => l.stuck || (l.n >= 12 && wilson(Math.round(l.accuracy * Math.min(40, l.n)), Math.min(40, l.n)).hi < 0.85));
		if (shaky && methodFor(shaky.bucket.key))
			return methodPlan(c, now, shaky.stuck ? `${shaky.bucket.label} has stopped getting faster over your last sessions. More of the same is unlikely to help, so this works on how you do it.` : `${shaky.bucket.label} is right first time only ${fmtPct(shaky.accuracy)} of the time, not counting typos, so this works on how you do it before the clock comes back.`, shaky);
	}
	return builderPlan(c, p, now);
}

function checkpointPlan(c: Coach, p: Profile, now: number): SessionPlan {
	const plan = basePlan("checkpoint", "Checkpoint game", now);
	plan.reasons.push(c.checkpoint!, "A plain Normal game with no help shows whether training is carrying over, and keeps your forecast honest.");
	plan.components = [{ skill: "mixed", weight: 1, role: "mixed" }];
	plan.estimatedQuestions = estimate(p, 120);
	const week = c.trajectory?.week;
	plan.goal = week ? `Play it like a real game. This week's goal is ${week.target}.` : "Play it like a real game.";
	return plan;
}

function builderPlan(c: Coach, p: Profile, now: number): SessionPlan {
	const plan = basePlan("builder", "Score builder", now);
	const focus = chooseFocus(c.leaks, 4);
	const probe = c.leaks.filter((l) => l.n < 12 && !focus.includes(l) && !l.bucket.key.endsWith(".10")).slice(0, 2);
	const repair = c.due.slice(0, FROM_BOOK);
	const total = focus.reduce((a, l) => a + priority(l), 0);
	const cs: PlanComponent[] = focus.map((l) => ({ skill: l.bucket.key, weight: (0.55 * priority(l)) / total, role: "focus" }));
	if (repair.length) cs.push({ skill: "deck", weight: 0.12, role: "repair" });
	for (const l of probe) cs.push({ skill: l.bucket.key, weight: 0.04, role: "probe" });
	cs.push({ skill: "mixed", weight: 0.24, role: "mixed" });
	plan.components = normaliseWeights(cs);
	plan.repair = repair.map(({ op, a, b }) => ({ op, a, b }));
	plan.followUp = "type";
	plan.paceFactor = 0.9;
	plan.includesReview = repair.length > 0;
	plan.reasons.push(...focus.slice(0, 2).map(leakReason));
	plan.reasons.push("After a miss or a slow answer, a different question of the same type follows a few questions later. That way you practise working it out, not remembering the answer.");
	if (repair.length) plan.reasons.push(`${repair.length === 1 ? "1 problem from an earlier day that you missed or were slow on comes back." : `${repair.length} problems from earlier days that you missed or were slow on come back, all of them × or ÷.`} Three clean answers on different days clear a problem from your book.`);
	plan.evidence = focus.map(evidenceOf);
	plan.accuracyObjective = 0.9;
	plan.speedObjectiveMs = null;
	plan.estimatedQuestions = estimate(p, 120);
	plan.goal = "Beat the pace bar on about two thirds of questions while staying at 90% or better first time.";
	return plan;
}

function methodPlan(c: Coach, now: number, why: string | null, target?: Leak): SessionPlan {
	const plan = basePlan("method", "Method work", now);
	const usable = c.leaks.filter((l) => methodFor(l.bucket.key));
	const first = target ?? chooseFocus(usable, 1)[0] ?? usable[0];
	const second = chooseFocus(usable.filter((l) => l !== first && familyOf(l.bucket.key) !== familyOf(first.bucket.key)), 1)[0];
	const m = methodFor(first.bucket.key)!;
	if (why) plan.reasons.push(why);
	plan.reasons.push(leakReason(first), `Method: ${m.how} For example ${m.example}.`);
	plan.evidence = [first, second].filter(Boolean).map(evidenceOf);
	const cs: PlanComponent[] = [{ skill: first.bucket.key, weight: 0.6, role: "focus" }];
	if (second) cs.push({ skill: second.bucket.key, weight: 0.2, role: "review" });
	cs.push({ skill: "mixed", weight: 0.2, role: "mixed" });
	plan.components = normaliseWeights(cs);
	plan.durationSec = null;
	plan.questionCount = 24;
	plan.estimatedQuestions = 24;
	plan.blockedFraction = 0.4;
	plan.workedExamples = 3;
	plan.followUp = "type";
	plan.accuracyObjective = 0.95;
	plan.goal = "Use the method on every one, even if your old way feels quicker today. The clock comes back next session.";
	return plan;
}
