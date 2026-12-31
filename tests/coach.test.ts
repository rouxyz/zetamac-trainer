import { describe, expect, it } from "vitest";
import { BUCKETS, bucketOf, bucketQuestion } from "../src/core/buckets";
import { NORMAL, seeded, standardQuestion } from "../src/core/generate";
import { firstStep, methodFor } from "../src/core/methods";
import { makeQuestion } from "../src/core/skills";
import type { Question, QuestionRecord, SessionPlan, SessionRecord } from "../src/core/types";
import { buildCoach, recommend } from "../src/engine/coach";
import { buildDeck, dueItems, problemKey } from "../src/engine/deck";
import { coachInsights } from "../src/engine/insights";
import { averageMs, fitPace, normalGameMs, scoreFor, typicalMs } from "../src/engine/pace";
import { buildProfile, DAY } from "../src/engine/profile";
import { Sampler } from "../src/engine/sampler";
import { addDays, buildTrajectory, dayPoints, dayValue, formNow, predict, startOfDay, startOfWeek, weekPoints } from "../src/engine/trajectory";
import { baseline, beside, type Player, simulate } from "./sim";

// A Monday, noon local time, so day and week boundaries are easy to reason about.
const MON = new Date(2026, 0, 5, 12).getTime();

function play(player: Player, days: number[], perDay = 120) {
	const ss: SessionRecord[] = [];
	const qs: QuestionRecord[] = [];
	for (const d of days) {
		const r = simulate(player, { start: addDays(MON, d) + 12 * 3_600_000, count: perDay, seed: 40 + d });
		ss.push(r.session);
		qs.push(...r.questions);
	}
	return { ss, qs };
}

const rec = (q: Question, over: Partial<QuestionRecord> = {}): QuestionRecord => ({
	id: "x:0", sessionId: "x", idx: 0, op: q.op, a: q.a, b: q.b, answer: q.answer, text: q.text, skills: q.skills, difficulty: q.difficulty,
	wrong: [], userAnswer: q.answer, solved: true, firstTryCorrect: true, rtMs: 1500, firstInputMs: 700, reliable: true, shownAt: MON, mode: "adaptive", adaptive: true, ...over,
});

describe("Normal problem types", () => {
	it("cover a Normal game exactly once, with the right shares", () => {
		expect(BUCKETS.reduce((a, b) => a + b.share, 0)).toBeCloseTo(1, 10);
		const rng = seeded(5);
		const n = 40_000;
		const seen = new Map<string, number>();
		for (let i = 0; i < n; i++) {
			const q = standardQuestion(NORMAL, rng);
			const k = bucketOf(q.op, q.a, q.b)!;
			expect(k).not.toBeNull();
			seen.set(k, (seen.get(k) ?? 0) + 1);
		}
		for (const b of BUCKETS) expect(Math.abs((seen.get(b.key) ?? 0) / n - b.share)).toBeLessThan(0.006);
	});

	it("generate questions of their own type, and reject problems Normal never asks", () => {
		const rng = seeded(6);
		for (const b of BUCKETS) for (let i = 0; i < 25; i++) {
			const q = bucketQuestion(b.key, rng);
			expect(bucketOf(q.op, q.a, q.b)).toBe(b.key);
		}
		expect(bucketOf("add", 230, 60)).toBeNull();
		expect(bucketOf("mul", 14, 15)).toBeNull();
		expect(bucketOf("sub", 5, 9)).toBeNull();
	});
});

describe("methods", () => {
	it("the first step always leads to the right answer", () => {
		const rng = seeded(8);
		const value = (s: string): number => {
			const [main, then] = s.split(", then ");
			// Evaluate ÷ first, then left-to-right sums.
			const terms = main.replace(/[−]/g, "-").replace(/(\d+) ([×÷]) (\d+)/g, (_, a, o, b) => String(o === "×" ? a * b : a / b)).split(/\s+/);
			let v = Number(terms[0]);
			for (let i = 1; i < terms.length; i += 2) v += (terms[i] === "-" ? -1 : 1) * Number(terms[i + 1]);
			if (!then) return v;
			return then.startsWith("×") ? v * Number(then.slice(2)) : v - Number(then.slice(2));
		};
		let shown = 0;
		for (let i = 0; i < 20_000; i++) {
			const q = standardQuestion(NORMAL, rng);
			const step = firstStep(q.op, q.a, q.b);
			if (!step) continue;
			shown++;
			expect(value(step), `${q.text} → ${step}`).toBe(q.answer);
			expect(step.split(/[^\d]+/)).not.toContain(`=${q.answer}`);
		}
		expect(shown).toBeGreaterThan(12_000);
	});

	it("every type that is not plain recall has a method", () => {
		for (const b of BUCKETS) if (!/\.(fact|10)$/.test(b.key)) expect(methodFor(b.key), b.key).not.toBeNull();
	});
});

describe("pace model and projected score", () => {
	it("learns which problems cost this user more", () => {
		const slow12: Player = { ...baseline, timeMs: (q, rng) => baseline.timeMs(q, rng) * (q.op === "mul" && Math.min(q.a, q.b) === 12 && Math.max(q.a, q.b) > 12 ? 2.5 : 1) };
		const m = fitPace(play(slow12, [0, 1, 2, 3, 4, 7, 8, 9, 10, 11]).qs);
		const plain = fitPace(play(baseline, [0, 1, 2, 3, 4, 7, 8, 9, 10, 11]).qs);
		const q = makeQuestion("mul", 12, 47);
		expect(typicalMs(m, q) / typicalMs(plain, q)).toBeGreaterThan(1.6);
		const other = makeQuestion("sub", 131, 48);
		expect(typicalMs(m, other) / typicalMs(plain, other)).toBeCloseTo(1, 0);
	});

	it("projects the score a Normal game would give, even from sessions that were not Normal", () => {
		const { ss, qs } = play(baseline, [0, 1, 2]);
		const rng = seeded(3);
		const truth = scoreFor(Array.from({ length: 4000 }, () => { const q = standardQuestion(NORMAL, rng); return baseline.timeMs(q, rng) + baseline.errorRate(q) * 900; }).reduce((a, b) => a + b, 0) / 4000);
		expect(Math.abs(scoreFor(normalGameMs(fitPace(qs))) - truth) / truth).toBeLessThan(0.05);
		// Same player, now drilling only hard multiplications: raw speed halves, the projection must not.
		const drill = simulate(baseline, { start: addDays(MON, 3), count: 120, seed: 9, next: (i) => makeQuestion("mul", 12, 50 + (i % 50)) });
		const t = buildTrajectory(fitPace([...qs, ...drill.questions]), [...qs, ...drill.questions], [...ss, drill.session], { now: addDays(MON, 3) + DAY / 2, daysPerWeek: 5 })!;
		expect(Math.abs(t.form.mid - truth) / truth).toBeLessThan(0.08);
	});

	it("stays sane with no data at all", () => {
		const m = fitPace([]);
		const s = scoreFor(normalGameMs(m));
		expect(s).toBeGreaterThan(20);
		expect(s).toBeLessThan(90);
		for (const b of BUCKETS) expect(averageMs(m, bucketQuestion(b.key, seeded(1)))).toBeGreaterThan(300);
	});
});

describe("trajectory", () => {
	const faster = (day: number): Player => ({ ...baseline, timeMs: (q, rng) => baseline.timeMs(q, rng) * (0.6 + 0.4 * Math.exp(-day / 12)) });
	function improving(days: number[]) {
		const ss: SessionRecord[] = [];
		const qs: QuestionRecord[] = [];
		for (const d of days) {
			const r = simulate(faster(d), { start: addDays(MON, d) + DAY / 2, count: 200, seed: 70 + d });
			ss.push(r.session);
			qs.push(...r.questions);
		}
		return { ss, qs };
	}

	it("needs 100 answers before it says anything", () => {
		const { ss, qs } = play(baseline, [0], 60);
		expect(buildTrajectory(fitPace(qs), qs, ss, { now: MON + DAY, daysPerWeek: 5 })).toBeNull();
	});

	it("copes with a few answers a day, one long day, and gaps", () => {
		for (const [days, perDay] of [[Array.from({ length: 30 }, (_, i) => i), 5], [[0], 900], [[0, 40, 41], 60]] as [number[], number][]) {
			const { ss, qs } = play(baseline, days, perDay);
			const now = addDays(MON, days[days.length - 1] + 1);
			const c = buildCoach(qs, ss, { now, daysPerWeek: 5 });
			expect(recommend(c, buildProfile(qs, ss, now), { now }).components.length).toBeGreaterThan(0);
			if (c.trajectory) for (const v of [c.trajectory.form.mid, ...c.trajectory.milestones.map((m) => m.chance)]) expect(Number.isFinite(v)).toBe(true);
		}
	});

	it("a massed day is worth less than the same answers spread out", () => {
		expect(dayValue(1200)).toBeLessThan(4 * dayValue(300));
		expect(dayValue(1200)).toBeLessThanOrEqual(1);
		expect(dayValue(150)).toBeGreaterThan(0.5);
	});

	it("forecasts upwards, with a band that widens with distance and more practice", () => {
		const { ss, qs } = improving([0, 1, 2, 3, 4]);
		const t = buildTrajectory(fitPace(qs), qs, ss, { now: addDays(MON, 5), daysPerWeek: 5 })!;
		const near = predict(t.fit, t.practice + 2);
		const far = predict(t.fit, t.practice + 25);
		expect(far.mid).toBeGreaterThan(near.mid);
		expect(far.hi - far.lo).toBeGreaterThan(near.hi - near.lo);
		expect(far.hi).toBeLessThanOrEqual(t.limitScore + 1);
		const lazy = buildTrajectory(fitPace(qs), qs, ss, { now: addDays(MON, 5), daysPerWeek: 2 })!;
		expect(lazy.milestones[0].when!).toBeGreaterThan(t.milestones[0].when!);
	});

	it("says behind when form falls below what earlier days predicted, ahead when it beats it", () => {
		const base = play(baseline, [0, 1, 2, 3, 4], 200);
		const check = (factor: number) => {
			const p: Player = { ...baseline, timeMs: (q, rng) => baseline.timeMs(q, rng) * factor };
			const rs = [7, 8, 9].map((d) => simulate(p, { start: addDays(MON, d) + DAY / 2, count: 250, seed: 90 + d }));
			const qs = [...base.qs, ...rs.flatMap((r) => r.questions)];
			return buildTrajectory(fitPace(qs), qs, [...base.ss, ...rs.map((r) => r.session)], { now: addDays(MON, 10), daysPerWeek: 5 })!.track;
		};
		expect(check(1.3)).toBe("behind");
		expect(check(0.7)).toBe("ahead");
	});

	it("a week's goal is set from earlier data and does not move during the week", () => {
		const week1 = improving([0, 1, 2, 3, 4]);
		const more = improving([0, 1, 2, 3, 4, 7, 8, 9]);
		const goal = (h: typeof week1, day: number) => buildTrajectory(fitPace(h.qs), h.qs, h.ss, { now: addDays(MON, day) + DAY / 2, daysPerWeek: 5 })!.week!;
		const a = goal(week1, 7);
		const b = goal(more, 9);
		expect(a.from).toBe(startOfWeek(addDays(MON, 7)));
		expect(b.target).toBe(a.target);
		expect(a.target).toBeGreaterThan(a.base);
		expect(a.practiceDays).toBe(0);
		expect(b.practiceDays).toBe(3);
		expect(a.reached).toBeNull();
		expect(b.reached).not.toBeNull();
	});
});

describe("a long history by weeks", () => {
	it("averages each week over its answers, from Monday", () => {
		const { qs } = play(baseline, [0, 2, 4, 7, 9]);
		const m = fitPace(qs);
		const days = dayPoints(m, qs, new Set());
		const weeks = weekPoints(days);
		expect(weeks.map((w) => w.week)).toEqual([MON, addDays(MON, 7)].map(startOfDay));
		expect(weeks[0].answers + weeks[1].answers).toBe(days.reduce((a, d) => a + d.answers, 0));
		const first = days.slice(0, 3).map((d) => d.score);
		expect(weeks[0].score).toBeGreaterThanOrEqual(Math.min(...first));
		expect(weeks[0].score).toBeLessThanOrEqual(Math.max(...first));
		// A day with hardly any answers hardly counts.
		const [a, b] = days;
		expect(weekPoints([a, { ...b, answers: 1, log: b.log + 1 }])[0].score).toBeCloseTo(a.score, 0);
	});
});

describe("coach sessions and the projected score", () => {
	// Four days, each with two Normal games and two against the pace bar, on the same kinds of problem.
	const days = (slower: (day: number) => number) =>
		[0, 1, 2, 3].flatMap((d) =>
			[0, 1, 2, 3].flatMap((k) => {
				const paced = k % 2 === 1;
				const r = simulate(baseline, { start: addDays(MON, d) + DAY / 2 + k * 600_000, count: 60, seed: 50 * d + k, mode: paced ? "adaptive" : "standard" });
				return r.questions.map((q) => (paced ? { ...q, targetMs: 1800, rtMs: Math.round(q.rtMs! * slower(d)) } : q));
			}),
		);
	const now = (qs: QuestionRecord[]) => formNow(fitPace(qs), qs, new Set())!.mid;
	const plain = (qs: QuestionRecord[]) => qs.filter((q) => q.targetMs === undefined);

	it("does not take the harder problems of a coach session for getting slower", () => {
		const qs = days(() => 1.2);
		const level = now(plain(qs));
		expect(fitPace(qs).pacedGap).toBeGreaterThan(0.1);
		expect(Math.abs(now(qs) - level) / level).toBeLessThan(0.05); // 20% slower in half of the answers would be 9%
	});

	it("still notices a coach session that went worse than they usually do", () => {
		const usual = days(() => 1.2);
		const worse = days((d) => (d === 3 ? 1.6 : 1.2));
		expect(now(worse)).toBeLessThan(now(usual) - 1);
	});

	it("assumes no difference until both have been played on the same day, and changes nothing without coach sessions", () => {
		const qs = days(() => 1.2);
		expect(fitPace(plain(qs)).pacedGap).toBe(0);
		const apart = qs.map((q) => (q.targetMs === undefined ? q : { ...q, shownAt: addDays(q.shownAt, 10) }));
		expect(fitPace(apart).pacedGap).toBe(0);
	});
});

describe("problem book", () => {
	const m = fitPace(play(baseline, [0, 1, 2]).qs);
	const q = makeQuestion("mul", 7, 48);
	const at = (day: number, over: Partial<QuestionRecord> = {}) => rec(q, { shownAt: addDays(MON, day) + DAY / 2, rtMs: Math.round(typicalMs(m, q)), ...over });
	const miss = { firstTryCorrect: false, wrong: [326] };

	it("brings a miss back on later days until three clean answers on separate days", () => {
		const d0 = buildDeck(m, [at(0, miss)]);
		expect(dueItems(d0, MON + 3_600_000)).toHaveLength(0); // not again the same day
		expect(dueItems(d0, addDays(MON, 1))).toHaveLength(1);
		// Same-day repeats do not count as separate checks.
		expect(buildDeck(m, [at(0, miss), at(0), at(0), at(0)]).items.size).toBe(1);
		const cleared = buildDeck(m, [at(0, miss), at(1), at(4), at(11)]);
		expect(cleared.items.size).toBe(0);
		expect(cleared.cleared).toBe(1);
		// A later miss starts it again.
		expect([...buildDeck(m, [at(0, miss), at(1), at(4, miss)]).items.values()][0]).toMatchObject({ step: 0, misses: 2 });
	});

	it("collects slow answers too, ignores problems outside Normal, and treats 7 × 48 and 48 × 7 alike", () => {
		expect([...buildDeck(m, [at(0, { rtMs: 9000 })]).items.values()][0].why).toBe("slow");
		expect(buildDeck(m, [rec(makeQuestion("mul", 14, 35), miss)]).items.size).toBe(0);
		expect(problemKey(makeQuestion("mul", 48, 7))).toBe(problemKey(q));
		expect(problemKey(makeQuestion("sub", 48, 7))).not.toBe(problemKey(makeQuestion("sub", 7, 48)));
	});

	it("leaves out + and −, of which the same one hardly ever turns up again, and typos put right at once", () => {
		for (const [op, a, b] of [["add", 48, 77], ["sub", 131, 48]] as const) expect(buildDeck(m, [rec(makeQuestion(op, a, b), { rtMs: 9000, ...miss })]).items.size).toBe(0);
		expect(buildDeck(m, [rec(makeQuestion("div", 336, 7), miss)]).items.size).toBe(1);
		// 336 typed as 335, the key beside it. Quickly put right it is a typo, slowly it is not.
		const slip = { firstTryCorrect: false, wrong: [335], firstInputMs: 900 };
		expect(buildDeck(m, [at(0, { ...slip, rtMs: 1900 })]).items.size).toBe(0);
		expect(buildDeck(m, [at(0, { ...slip, rtMs: 4900 })]).items.size).toBe(1);
		// Nor does it undo the clean answers so far: it counts as one.
		expect(buildDeck(m, [at(0, miss), at(1), at(4, { ...slip, rtMs: 1900 }), at(11)]).items.size).toBe(0);
	});

	it("judges an old answer by the pace the user had then, not by how fast they are now", () => {
		const usual = play(baseline, [0]).qs.filter((x) => (x.op === "mul" || x.op === "div") && x.solved && x.reliable && x.firstTryCorrect).slice(0, 40);
		expect(usual).toHaveLength(40);
		// Forty problems at a steady pace: twice the time on day 0, the present time on day 30.
		const day = (n: number, factor: number) => usual.map((x, i) => ({ ...x, id: `${n}:${i}`, shownAt: addDays(MON, n) + DAY / 2 + i * 1000, rtMs: Math.round(factor * typicalMs(m, x)) }));
		const early = day(0, 2);
		expect(buildDeck(m, [...early, ...day(30, 1)]).items.size).toBe(0);
		// One that was slow even for that day is still kept.
		early[7] = { ...early[7], rtMs: early[7].rtMs! * 2 };
		expect([...buildDeck(m, [...early, ...day(30, 1).filter((_, i) => i !== 7)]).items.keys()]).toEqual([problemKey(early[7])]);
	});
});

describe("coach", () => {
	const now = addDays(MON, 5) + DAY / 2;
	function withStandard(player: Player, days = [0, 1, 2, 3, 4], perDay = 200) {
		return play(player, days, perDay);
	}

	it("starts with a calibration game", () => {
		const { ss, qs } = play(baseline, [0], 40);
		expect(recommend(buildCoach(qs, ss, { now, daysPerWeek: 5 }), buildProfile(qs, ss, now), { now }).kind).toBe("calibration");
	});

	it("focuses on the types that cost the most points and quotes them", () => {
		const slow: Player = { ...baseline, timeMs: (q, rng) => baseline.timeMs(q, rng) * (bucketOf(q.op, q.a, q.b) === "n.sub.1" && rng() < 0.6 ? 2.4 : 1) };
		const { ss, qs } = withStandard(slow);
		const c = buildCoach(qs, ss, { now, daysPerWeek: 5 });
		expect(c.leaks[0].bucket.key).toBe("n.sub.1");
		const plan = recommend(c, buildProfile(qs, ss, now), { now, kind: "builder" });
		expect(plan.kind).toBe("builder");
		expect(plan.components.filter((x) => x.role === "focus").map((x) => x.skill)).toContain("n.sub.1");
		expect(plan.reasons.join(" ")).toMatch(/Subtraction, one borrow.*points/);
		expect(plan.components.some((x) => x.role === "mixed")).toBe(true);
		expect(plan.repair!.length).toBeGreaterThan(0);
		expect(plan.repair!.length).toBeLessThanOrEqual(10);
	});

	it("asks for a plain Normal game after a lot of training without one", () => {
		const { ss, qs } = withStandard(baseline);
		const c = (h: { ss: SessionRecord[]; qs: QuestionRecord[] }) => buildCoach(h.qs, h.ss, { now, daysPerWeek: 5 }).checkpoint;
		expect(c({ ss, qs })).toBeNull();
		const training = simulate(baseline, { start: addDays(MON, 5), count: 320, mode: "adaptive", seed: 4 });
		const all = { ss: [...ss, { ...training.session, settings: null }], qs: [...qs, ...training.questions] };
		expect(c(all)).toMatch(/320 training questions/);
		expect(recommend(buildCoach(all.qs, all.ss, { now, daysPerWeek: 5 }), buildProfile(all.qs, all.ss, now), { now }).kind).toBe("checkpoint");
	});

	it("switches to untimed method work when accuracy is clearly low, but not twice in a row", () => {
		const { ss, qs } = withStandard({ ...baseline, errorRate: () => 0.3 });
		const c = buildCoach(qs, ss, { now, daysPerWeek: 5 });
		const p = buildProfile(qs, ss, now);
		const first = recommend(c, p, { now });
		expect(first.kind).toBe("method");
		expect(first.durationSec).toBeNull();
		expect(first.reasons.join(" ")).toMatch(/Method:/);
		expect(recommend(c, p, { now, recent: [first] }).kind).toBe("builder");
	});

	it("does not take the clock away because of typos", () => {
		// Three in ten typed one key off and put right at once: the answers were known.
		const { ss, qs } = withStandard({ ...baseline, errorRate: () => 0 });
		let n = 0;
		const typed = qs.map((q) => (n++ % 10 < 3 ? { ...q, firstTryCorrect: false, wrong: [beside(q.answer)], firstInputMs: q.rtMs! - 600 } : q));
		const c = buildCoach(typed, ss, { now, daysPerWeek: 5 });
		expect(c.accuracy.value).toBe(1);
		expect(c.leaks.every((l) => !l.n || l.accuracy === 1)).toBe(true);
		expect(recommend(c, buildProfile(typed, ss, now), { now }).kind).toBe("builder");
	});

	it("does not get stuck on accuracy work for a player with an ordinary slip rate", () => {
		// 10% slips is what typing fast on a phone looks like; the old rules sent this player to accuracy sessions for ever.
		const { ss, qs } = withStandard({ ...baseline, errorRate: () => 0.1 });
		const c = buildCoach(qs, ss, { now, daysPerWeek: 5 });
		expect(recommend(c, buildProfile(qs, ss, now), { now }).kind).toBe("builder");
	});

	it("changes the approach for a type that has been flat for many days, but not after a few", () => {
		const flat = (days: number[]) => {
			const h = withStandard(baseline, days);
			return buildCoach(h.qs, h.ss, { now: addDays(MON, days[days.length - 1] + 1), daysPerWeek: 5 });
		};
		expect(flat([0, 1, 2, 3]).leaks.filter((l) => l.stuck)).toHaveLength(0);
		const later = flat([0, 1, 2, 3, 4, 7, 8, 9, 10, 11]);
		const stuck = later.leaks.filter((l) => l.stuck);
		expect(stuck.length).toBeGreaterThan(0);
		const h = withStandard(baseline, [0, 1, 2, 3, 4, 7, 8, 9, 10, 11]);
		const plan = recommend(later, buildProfile(h.qs, h.ss, addDays(MON, 12)), { now: addDays(MON, 12) });
		expect(plan.kind).toBe("method");
		expect(plan.reasons[0]).toMatch(/stopped getting faster/);
	});
});

describe("coach sessions", () => {
	const now = addDays(MON, 5) + DAY / 2;
	const { ss, qs } = play({ ...baseline, errorRate: () => 0.08 }, [0, 1, 2, 3, 4], 200);
	const c = buildCoach(qs, ss, { now, daysPerWeek: 5 });
	const p = buildProfile(qs, ss, now);
	const plan = recommend(c, p, { now, kind: "builder" });

	it("ask only Normal-range questions, with a pace target on each", () => {
		const s = new Sampler(plan, p, seeded(2), c.pace);
		for (let i = 0; i < 120; i++) {
			const q = s.next(i);
			expect(bucketOf(q.op, q.a, q.b)).not.toBeNull();
			expect(q.targetMs).toBeGreaterThan(200);
		}
	});

	/** One × problem from the book, then nothing but additions without a carry: any other × is a follow-up. `answer` says how the nth × goes. */
	const oneTimes = (answer: (nth: number, q: Question) => Partial<QuestionRecord>, seed: number, over: Partial<SessionPlan> = {}) => {
		const only: SessionPlan = { ...plan, repair: [{ op: "mul", a: 12, b: 47 }], blockedFraction: 0, components: [{ skill: "deck", weight: 1e9, role: "repair" }, { skill: "n.add.0", weight: 1, role: "mixed" }], ...over };
		const s = new Sampler(only, p, seeded(seed), c.pace);
		const out: { i: number; q: Question }[] = [];
		for (let i = 0; i < 60; i++) {
			const q = s.next(i);
			const clean = { idx: i, firstInputMs: 700, rtMs: Math.round(typicalMs(c.pace, q)) };
			if (q.op === "mul") out.push({ i, q });
			s.observe(rec(q, { ...clean, ...(q.op === "mul" ? answer(out.length, q) : {}) }));
		}
		return out;
	};
	const missed = (q: Question): Partial<QuestionRecord> => ({ firstTryCorrect: false, wrong: [q.answer + 10] });

	it("follow a miss with a different problem of the same type, about as hard, and stop once one is right", () => {
		for (let seed = 1; seed <= 20; seed++) {
			const all = oneTimes((_, q) => missed(q), seed);
			// The miss and three more, each four to six questions after the last, and never one twice.
			expect(all).toHaveLength(4);
			expect(new Set(all.map((x) => problemKey(x.q))).size).toBe(4);
			all.slice(1).forEach((x, k) => expect(x.i - all[k].i).toSatisfy((gap: number) => gap >= 4 && gap <= 6));
			for (const { q } of all) {
				expect(bucketOf(q.op, q.a, q.b)).toBe("n.mul.12");
				expect(Math.abs(Math.log(typicalMs(c.pace, q) / typicalMs(c.pace, all[0].q)))).toBeLessThan(0.15);
			}
			expect(oneTimes((nth, q) => (nth === 1 ? missed(q) : {}), seed)).toHaveLength(2);
			// So does an answer that was right but took much too long.
			expect(oneTimes((nth, q) => (nth === 1 ? { rtMs: Math.round(2 * typicalMs(c.pace, q)) } : {}), seed)).toHaveLength(2);
			expect(oneTimes(() => ({}), seed)).toHaveLength(1);
			// The old rule, which only simulations ask for: the very same problem.
			const same = oneTimes((_, q) => missed(q), seed, { followUp: "same" });
			expect(same).toHaveLength(4);
			expect(new Set(same.map((x) => problemKey(x.q))).size).toBe(1);
		}
	});

	it("follow nothing up after a typo that was put right at once", () => {
		// 564 typed as 565: the key next to it. 574 is a carry gone wrong.
		const slip = (wrong: number, fix: number): Partial<QuestionRecord> => ({ firstTryCorrect: false, wrong: [wrong], firstInputMs: 1000, rtMs: 1000 + fix });
		for (let seed = 1; seed <= 20; seed++) {
			expect(oneTimes((_, q) => slip(q.answer + 1, 900), seed)).toHaveLength(1);
			expect(oneTimes((nth, q) => (nth === 1 ? slip(q.answer + 1, 4000) : {}), seed)).toHaveLength(2);
			expect(oneTimes((nth, q) => (nth === 1 ? slip(q.answer + 10, 900) : {}), seed)).toHaveLength(2);
		}
	});

	it("never ask the same problem twice in one session, however much goes wrong", () => {
		for (const kind of ["builder", "method"] as const) {
			const of = recommend(c, p, { now, kind });
			for (let seed = 1; seed <= 30; seed++) {
				const s = new Sampler(of, p, seeded(seed), c.pace);
				const rng = seeded(1000 + seed);
				const keys: string[] = [];
				for (let i = 0; i < 80; i++) {
					const q = s.next(i);
					keys.push(problemKey(q));
					s.observe(rec(q, { idx: i, rtMs: Math.round(typicalMs(c.pace, q)), ...(rng() < 0.5 ? missed(q) : {}) }));
				}
				expect(new Set(keys).size).toBe(keys.length);
			}
		}
	});

	it("ask nothing again that was asked earlier today, not even when a session is played again, unless a type runs out", () => {
		const game = (of: SessionPlan, seed: number, today: Iterable<string>) => {
			const s = new Sampler(of, p, seeded(seed), c.pace, today);
			const rng = seeded(500 + seed);
			return Array.from({ length: 48 }, (_, i) => {
				const q = s.next(i);
				s.observe(rec(q, { idx: i, rtMs: Math.round(typicalMs(c.pace, q)), ...(rng() < 0.3 ? missed(q) : {}) }));
				return problemKey(q);
			});
		};
		const book = plan.repair!.map((r) => problemKey(r));
		for (let seed = 1; seed <= 10; seed++) {
			const first = game(plan, seed, []);
			expect(first.filter((k) => book.includes(k)).length).toBeGreaterThan(0);
			const second = game(plan, seed + 100, first);
			expect(second.filter((k) => first.includes(k))).toEqual([]);
			// One type with 88 problems: the third game has to use some again, but never one twice in the same game.
			const narrow: SessionPlan = { ...plan, repair: [], components: [{ skill: "n.mul.12", weight: 1, role: "focus" }] };
			const a = game(narrow, seed, []);
			const b = game(narrow, seed + 100, a);
			const d = game(narrow, seed + 200, [...a, ...b]);
			for (const keys of [a, b, d]) expect(new Set(keys).size).toBe(48);
			expect(new Set([...a, ...b]).size).toBeGreaterThan(80);
			expect(d.every((k) => k.startsWith("mul:12:"))).toBe(true);
		}
		// Today's problems are the coach's to know.
		const last = qs.filter((x) => startOfDay(x.shownAt) === startOfDay(qs[qs.length - 1].shownAt));
		const evening = buildCoach(qs, ss, { now: qs[qs.length - 1].shownAt + 1000, daysPerWeek: 5 });
		expect(evening.today.problems).toEqual(new Set(last.map(problemKey)));
		expect(c.today.problems.size).toBe(0);
	});

	it("bring back at most five problems from earlier days, all × or ÷", () => {
		expect(c.due.length).toBeGreaterThan(5);
		expect(plan.repair).toHaveLength(5);
		expect(plan.repair!.every((x) => x.op === "mul" || x.op === "div")).toBe(true);
		expect(plan.reasons.join(" ")).toMatch(/5 problems from earlier days that you missed or were slow on come back, all of them × or ÷/);
		expect(plan.reasons.join(" ")).toMatch(/a different question of the same type/);
	});

	it("move the pace target until about two in three are beaten", () => {
		const s = new Sampler(plan, p, seeded(4), c.pace);
		const rng = seeded(12);
		let beat = 0;
		for (let i = 0; i < 1500; i++) {
			const q = s.next(i % 60);
			const rt = Math.round(typicalMs(c.pace, q) * 0.8 * Math.exp(0.5 * (rng() - 0.5)));
			if (i >= 300 && rt <= q.targetMs!) beat++;
			s.observe(rec(q, { idx: i, rtMs: rt, targetMs: q.targetMs }));
		}
		expect(beat / 1200).toBeGreaterThan(0.58);
		expect(beat / 1200).toBeLessThan(0.72);
	});

	it("show worked first steps at the start of method sessions, then fade them", () => {
		const mp = recommend(c, p, { now, kind: "method" });
		const s = new Sampler(mp, p, seeded(2), c.pace);
		const hints = Array.from({ length: 24 }, (_, i) => s.next(i).hint);
		expect(hints.filter(Boolean)).toHaveLength(mp.workedExamples!);
		expect(hints.slice(12).every((x) => x === undefined)).toBe(true);
	});

	it("report the projection, pace and corrections", () => {
		const s = new Sampler(plan, p, seeded(9), c.pace);
		const records = Array.from({ length: 30 }, (_, i) => {
			const q = s.next(i);
			const r = rec(q, { id: `s:${i}`, sessionId: "s", idx: i, shownAt: now + i * 2000, targetMs: q.targetMs, rtMs: 1200, ...(i === 3 ? { firstTryCorrect: false, wrong: [1] } : i === 5 ? { firstTryCorrect: false, wrong: [beside(q.answer)], firstInputMs: 600 } : {}) });
			s.observe(r);
			return r;
		});
		const session = { ...ss[0], id: "s", mode: "adaptive" as const, startedAt: now, endedAt: now + 60_000, plan, settings: null };
		const after = buildCoach([...qs, ...records], [...ss, session], { now: now + 60_000, daysPerWeek: 5 });
		const text = coachInsights(after, session, records, [...qs, ...records], [...ss, session]).map((i) => i.text).join(" ");
		expect(text).toMatch(/Projected Normal score \d+/);
		expect(text).toMatch(/Beat the pace on \d+ of 30/);
		expect(text).toMatch(/1 missed\. The next question of the same type was right\./);
		expect(text).toMatch(/1 typo put right at once\. It does not count/);
	});
});
