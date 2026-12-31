// Whole-programme checks on a simulated learner (tests/learner.ts). They guard two
// things: the coach must not spend practice worse than simply playing Normal, and
// the forecast must be roughly right about learners it has never seen. They say
// nothing about how fast a real person improves.

import { describe, expect, it } from "vitest";
import { NORMAL, seeded, standardSource } from "../src/core/generate";
import type { QuestionRecord, SessionPlan, SessionRecord } from "../src/core/types";
import { buildCoach, recommend } from "../src/engine/coach";
import { fitPace } from "../src/engine/pace";
import { buildProfile, DAY } from "../src/engine/profile";
import { Sampler } from "../src/engine/sampler";
import { addDays, buildTrajectory, plannedPractice, predict } from "../src/engine/trajectory";
import { Learner, type LearnerSpec, playSession } from "./learner";

const MON = new Date(2026, 0, 5, 12).getTime();

// A plausible early player: big × slow, subtraction with borrowing slow, facts fast.
const START: Record<string, number> = { "n.add.0": 1500, "n.add.1": 1700, "n.add.2": 2000, "n.sub.0": 1500, "n.sub.1": 1900, "n.sub.2": 2300, "n.mul.fact": 1000, "n.div.fact": 950 };
const start = (k: string) => START[k] ?? (k.startsWith("n.mul") ? 2000 + 150 * Number(k.split(".")[2]) : 1700);
const spec = (rate: (k: string) => number): LearnerSpec => ({ start, limit: (k) => (k.endsWith("fact") ? 0.9 : 0.55) * start(k), error: () => 0.11, rate, noise: 0.35 });

function train(policy: "plain" | "coach", s: LearnerSpec, days: number, seed: number) {
	const learner = new Learner(s, seeded(seed * 101));
	const rng = seeded(seed * 7);
	let qs: QuestionRecord[] = [];
	let ss: SessionRecord[] = [];
	const recent: SessionPlan[] = [];
	const standard = (plan: SessionPlan | null, t: number) => {
		const src = standardSource(NORMAL, rng);
		return playSession(learner, { start: t, mode: "standard", label: "Normal · 120 s", durationSec: 120, questionLimit: null, plan, settings: NORMAL, next: () => src() });
	};
	const log: { day: number; score: number }[] = [];
	for (let day = 0; day < days; day++) {
		if (day % 7 >= 5) continue; // weekdays only
		learner.newDay();
		let t = addDays(MON, day);
		for (let n = 0; n < 240; t += 300_000) {
			let r: ReturnType<typeof playSession>;
			if (policy === "plain") r = standard(null, t);
			else {
				const p = buildProfile(qs, ss, t);
				const c = buildCoach(qs, ss, { now: t, daysPerWeek: 5 });
				const plan = recommend(c, p, { now: t, recent });
				if (plan.kind === "calibration" || plan.kind === "checkpoint") r = standard(plan, t);
				else {
					const sampler = new Sampler(plan, p, rng, c.pace, c.today.problems);
					r = playSession(learner, { start: t, mode: "adaptive", label: plan.title, durationSec: plan.durationSec, questionLimit: plan.questionCount, plan, settings: null, next: (i) => sampler.next(i), observe: (x) => sampler.observe(x) });
				}
				recent.unshift(plan);
			}
			qs = qs.concat(r.questions);
			ss = ss.concat(r.session);
			n += r.questions.length;
		}
		log.push({ day, score: learner.score() });
	}
	return { learner, qs, ss, log, recent };
}

describe("coach on a simulated learner", () => {
	it.each([
		["all types learn at the same rate", (): number => 600],
		["narrow types learn four times faster", (k: string): number => (/^n\.(add|sub)/.test(k) ? 600 : 150)],
	])("spends practice at least as well as plain Normal games when %s", (_, rate) => {
		const plain = train("plain", spec(rate), 12, 1);
		const coach = train("coach", spec(rate), 12, 1);
		expect(coach.learner.score()).toBeGreaterThan(plain.learner.score() - 0.6);
		expect(coach.learner.score()).toBeGreaterThan(coach.log[0].score + 2);
		const kinds = new Set(coach.recent.map((p) => p.kind));
		expect(kinds.has("builder")).toBe(true);
		expect(kinds.has("checkpoint")).toBe(true);
	});

	it("tracks the learner's true level from training sessions", () => {
		const r = train("coach", spec(() => 600), 12, 2);
		const t = buildTrajectory(fitPace(r.qs), r.qs, r.ss, { now: addDays(MON, 11) + DAY / 3, daysPerWeek: 5 })!;
		expect(Math.abs(t.form.mid - r.learner.score()) / r.learner.score()).toBeLessThan(0.08);
	});
});

describe("forecast calibration", () => {
	it("two weeks ahead, the 80% band catches most learners, fast and slow", () => {
		let caught = 0;
		const rates = [200, 350, 600, 900, 1400, 2500];
		for (const [i, rate] of rates.entries()) {
			const r = train("plain", spec(() => rate), 21, 10 + i);
			const cut = addDays(MON, 6);
			const early = r.qs.filter((q) => q.shownAt < cut);
			const t = buildTrajectory(fitPace(early), early, r.ss.filter((s) => s.endedAt < cut), { now: cut, daysPerWeek: 5 })!;
			const f = predict(t.fit, t.practice + plannedPractice(14, 5));
			const truth = r.log[r.log.length - 1].score;
			if (truth >= f.lo - 0.5 && truth <= f.hi + 0.5) caught++;
		}
		expect(caught).toBeGreaterThanOrEqual(4);
	});
});
