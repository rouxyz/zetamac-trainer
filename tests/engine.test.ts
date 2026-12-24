import { describe, expect, it } from "vitest";
import { NORMAL, seeded, standardQuestion } from "../src/core/generate";
import { makeQuestion } from "../src/core/skills";
import type { QuestionRecord, SessionRecord } from "../src/core/types";
import { periodReport, sessionReport } from "../src/engine/insights";
import { fitPace } from "../src/engine/pace";
import { needsCalibration, planSession } from "../src/engine/planner";
import { buildProfile, DAY, detectFatigue } from "../src/engine/profile";
import { expectedScore, marginFor, srtScore, updateRating } from "../src/engine/rating";
import { Sampler } from "../src/engine/sampler";
import { baseline, type Player, simulate, withWeakness } from "./sim";

const T0 = Date.UTC(2026, 0, 1);

function history(player: Player, sessions: number, perSession = 100) {
	const ss: SessionRecord[] = [];
	const qs: QuestionRecord[] = [];
	for (let i = 0; i < sessions; i++) {
		const r = simulate(player, { start: T0 + i * DAY, count: perSession, seed: 1000 + i });
		ss.push(r.session);
		qs.push(...r.questions);
	}
	return { ss, qs };
}

describe("rating maths", () => {
	it("SRT score rewards fast correct and penalises fast wrong", () => {
		expect(srtScore(true, 0)).toBe(1);
		expect(srtScore(false, 0)).toBe(-1);
		expect(srtScore(true, 8000)).toBe(0);
		expect(srtScore(true, 20000)).toBe(0);
		expect(srtScore(true, 2000)).toBeCloseTo(0.75);
	});

	it("expected score is monotone, odd, bounded and inverted by marginFor", () => {
		let prev = -1;
		for (let x = -10; x <= 10; x += 0.25) {
			const e = expectedScore(x);
			expect(e).toBeGreaterThanOrEqual(prev);
			expect(Math.abs(e)).toBeLessThan(1);
			expect(expectedScore(-x)).toBeCloseTo(-e);
			prev = e;
		}
		for (const e of [-0.5, 0, 0.3, 0.6, 0.8]) expect(expectedScore(marginFor(e))).toBeCloseTo(e, 4);
	});

	it("ratings move toward performance and settle", () => {
		let r = { value: 5, n: 0 };
		for (let i = 0; i < 200; i++) r = updateRating(r, 5, srtScore(true, 1000));
		// 1 s answers → score 0.875 → x ≈ 8
		expect(r.value - 5).toBeGreaterThan(6);
		expect(r.value - 5).toBeLessThan(10);
		const before = r.value;
		r = updateRating(r, 5, -1);
		expect(before - r.value).toBeLessThan(0.6); // one bad answer does not swing a settled rating
	});
});

describe("profile and weakness detection", () => {
	it("does not judge skills without enough data", () => {
		const { ss, qs } = history(baseline, 1, 30);
		const p = buildProfile(qs, ss, T0 + 2 * DAY);
		const judged = [...p.skills.values()].filter((s) => s.status !== "insufficient");
		for (const s of judged) expect(s.n).toBeGreaterThanOrEqual(15);
		expect(needsCalibration(p)).toBe(true);
	});

	it("does not call a skill inaccurate on a sample that bad luck could explain", () => {
		// 16 of 20 right is 80%, but the 95% interval reaches 92%.
		const { ss, qs } = history(withWeakness(baseline, "add.carry1", { error: 0 }), 3, 120);
		const keep = qs.filter((q) => q.skills[0] === "add.carry1").slice(0, 20);
		expect(keep.length).toBeGreaterThanOrEqual(15);
		const some = keep.map((q, i) => (i % 5 === 0 ? { ...q, firstTryCorrect: false, wrong: [1] } : q));
		const s = buildProfile(some, ss).skills.get("add.carry1")!;
		expect(s.accuracy).toBeLessThan(0.85);
		expect(s.status).not.toBe("inaccurate");
	});

	it("does not read a change of problem mix as a change of speed", () => {
		const { ss, qs } = history(baseline, 8);
		// Two later sessions at the same ability, but only the hard end of × 12.
		const hard = [9, 10].map((i) => simulate(baseline, { start: T0 + i * DAY, count: 60, seed: 500 + i, next: (k) => makeQuestion("mul", 12, 60 + (k % 40)) }));
		const p = buildProfile([...qs, ...hard.flatMap((r) => r.questions)], [...ss, ...hard.map((r) => r.session)]);
		expect(p.skills.get("mul.x12")!.trend).not.toBe("deteriorated");
	});

	it("finds a planted accuracy weakness and plans an untimed accuracy session for it", () => {
		const player = withWeakness(baseline, "sub.borrow1", { error: 0.35 });
		const { ss, qs } = history(player, 12);
		const p = buildProfile(qs, ss, T0 + 13 * DAY);
		const s = p.skills.get("sub.borrow1")!;
		expect(s.status).toBe("inaccurate");
		expect(p.skills.get("add.nocarry")!.status).not.toBe("inaccurate");
		const plan = planSession(p, { kind: "accuracy", now: T0 + 13 * DAY });
		expect(plan.kind).toBe("accuracy");
		expect(plan.durationSec).toBeNull();
		expect(plan.components.filter((c) => c.role === "focus").map((c) => c.skill)).toContain("sub.borrow1");
		expect(plan.reasons.join(" ")).toMatch(/Subtraction, one borrow/);
		// Never exclusively the weakest skill.
		expect(plan.components.some((c) => c.role !== "focus")).toBe(true);
	});

	it("finds an accurate-but-slow skill and plans speed work", () => {
		const player = withWeakness(baseline, "mul.ext", { slow: 1.9 });
		const { ss, qs } = history(player, 14);
		const p = buildProfile(qs, ss, T0 + 15 * DAY);
		const s = p.skills.get("mul.ext")!;
		expect(s.accuracy).toBeGreaterThan(0.85);
		expect(s.speedRatio).toBeGreaterThan(1.25);
		expect(s.status).toBe("slow");
		const plan = planSession(p, { kind: "speed", now: T0 + 15 * DAY });
		expect(plan.kind).toBe("speed");
		expect(plan.components[0].skill).toBe("mul.ext");
		expect(plan.speedObjectiveMs).toBeGreaterThan(0);
	});

	it("targets a specific times table when only that family is slow", () => {
		const player = withWeakness(baseline, "mul.x7", { slow: 2.2 });
		const { ss, qs } = history(player, 30);
		const p = buildProfile(qs, ss, T0 + 31 * DAY);
		expect(p.skills.get("mul.x7")!.status).toBe("slow");
		const plan = planSession(p, { kind: "speed", now: T0 + 31 * DAY });
		expect(plan.kind).toBe("speed");
		expect(plan.components.filter((c) => c.role === "focus").map((c) => c.skill)).toContain("mul.x7");
	});

	it("does not call a skill deteriorated after one bad session", () => {
		const { ss, qs } = history(baseline, 10);
		const bad = withWeakness(withWeakness(baseline, "add.carry1", { error: 0.4, slow: 1.8 }), "add.carry2", {
			error: 0.4,
			slow: 1.8,
		});
		const r = simulate(bad, { start: T0 + 11 * DAY, count: 100, seed: 77 });
		const p1 = buildProfile([...qs, ...r.questions], [...ss, r.session], T0 + 12 * DAY);
		expect(p1.skills.get("add.carry1")!.trend).not.toBe("deteriorated");
		const r2 = simulate(bad, { start: T0 + 12 * DAY, count: 100, seed: 78 });
		const p2 = buildProfile([...qs, ...r.questions, ...r2.questions], [...ss, r.session, r2.session], T0 + 13 * DAY);
		expect(p2.skills.get("add.carry1")!.trend).toBe("deteriorated");
	});

	it("reports a dip, not deterioration, when the bad sessions were fatigue-flagged", () => {
		const { ss, qs } = history(baseline, 10);
		const bad = withWeakness(baseline, "add.carry1", { error: 0.4, slow: 1.8 });
		const r1 = simulate(bad, { start: T0 + 11 * DAY, count: 100, seed: 5 });
		const r2 = simulate(bad, { start: T0 + 12 * DAY, count: 100, seed: 6 });
		r1.session.fatigue = true;
		r2.session.fatigue = true;
		const p = buildProfile([...qs, ...r1.questions, ...r2.questions], [...ss, r1.session, r2.session]);
		expect(p.skills.get("add.carry1")!.trend).toBe("dip");
	});

	it("schedules spaced reviews for mastered skills with expanding intervals", () => {
		const { ss, qs } = history(baseline, 12);
		const p = buildProfile(qs, ss, T0 + 13 * DAY);
		const reviewed = [...p.skills.values()].filter((s) => s.review);
		expect(reviewed.length).toBeGreaterThan(0);
		expect(Math.max(...reviewed.map((s) => s.review!.intervalDays))).toBeGreaterThan(1);
		for (const s of reviewed) expect(s.review!.intervalDays).toBeLessThanOrEqual(30);
	});

	it("is deterministic and independent of input order", () => {
		const { ss, qs } = history(baseline, 5);
		const a = buildProfile(qs, ss, T0);
		const b = buildProfile([...qs].reverse(), [...ss].reverse(), T0);
		expect([...a.skills.values()].map((s) => s.rating)).toEqual([...b.skills.values()].map((s) => s.rating));
	});
});

describe("fatigue", () => {
	it("flags a session whose last third is much slower and less accurate", () => {
		const { qs } = history(baseline, 6);
		const pace = fitPace(qs);
		const tired = simulate(baseline, { start: T0, count: 90, fatigueAfter: 60, seed: 9 });
		const fresh = simulate(baseline, { start: T0, count: 90, seed: 9 });
		expect(detectFatigue(tired.questions, pace)).toBe(true);
		expect(detectFatigue(fresh.questions, pace)).toBe(false);
	});
});

describe("sampler", () => {
	it("draws mostly from focus skills and adapts difficulty to the ramp", () => {
		const player = withWeakness(baseline, "sub.borrow1", { error: 0.35 });
		const { ss, qs } = history(player, 12);
		const p = buildProfile(qs, ss);
		const plan = planSession(p, { kind: "accuracy" });
		const sampler = new Sampler(plan, p, seeded(3));
		const picked = Array.from({ length: 200 }, (_, i) => sampler.next(i % plan.estimatedQuestions));
		const focusKeys = plan.components.filter((c) => c.role === "focus").map((c) => c.skill);
		const share = picked.filter((q) => q.skills.some((k) => focusKeys.includes(k))).length / picked.length;
		expect(share).toBeGreaterThan(0.5);
		expect(share).toBeLessThan(1);
		for (const q of picked) {
			if (q.op === "div") expect(q.a % q.b).toBe(0);
		}
	});

	it("raises difficulty after fast correct answers and lowers it after errors", () => {
		const p = buildProfile([], []);
		const plan = planSession(p, { focus: "add.carry1" });
		const diffAfter = (correct: boolean) => {
			const s = new Sampler(plan, p, seeded(11));
			for (let i = 0; i < 25; i++) {
				const q = s.next(0);
				s.observe({
					...makeRecord(q),
					firstTryCorrect: correct,
					rtMs: correct ? 800 : 3000,
				});
			}
			const ds = Array.from({ length: 30 }, () => s.next(0).difficulty);
			return ds.reduce((a, b) => a + b) / ds.length;
		};
		expect(diffAfter(true)).toBeGreaterThan(diffAfter(false) + 1);
	});
});

function makeRecord(q: ReturnType<typeof standardQuestion>): QuestionRecord {
	return {
		id: "x",
		sessionId: "x",
		idx: 0,
		op: q.op,
		a: q.a,
		b: q.b,
		answer: q.answer,
		text: q.text,
		skills: q.skills,
		difficulty: q.difficulty,
		wrong: [],
		userAnswer: q.answer,
		solved: true,
		firstTryCorrect: true,
		rtMs: 1000,
		firstInputMs: 500,
		reliable: true,
		shownAt: 0,
		mode: "adaptive",
		adaptive: true,
	};
}

describe("insights", () => {
	it("never claims improvement from too little data", () => {
		const { ss, qs } = history(baseline, 1, 5);
		const r = simulate(baseline, { start: T0 + DAY, count: 5 });
		const p = buildProfile([...qs, ...r.questions], [...ss, r.session]);
		const rep = sessionReport(r.session, r.questions, ss, qs, p);
		expect(rep.insights.some((i) => i.tone === "up")).toBe(false);
		expect(rep.insights[0].text).toMatch(/Fewer than 3/);
	});

	it("reports a real speed improvement", () => {
		const slow: Player = { ...baseline, timeMs: (q, rng) => baseline.timeMs(q, rng) * 1.5 };
		const { ss, qs } = history(slow, 6);
		const r = simulate(baseline, { start: T0 + 7 * DAY, count: 100, seed: 3 });
		const p = buildProfile([...qs, ...r.questions], [...ss, r.session]);
		const rep = sessionReport(r.session, r.questions, ss, qs, p);
		expect(rep.insights.some((i) => i.tone === "up" && /faster/.test(i.text))).toBe(true);
	});

	it("builds a weekly report against the previous week", () => {
		const { ss, qs } = history(baseline, 14);
		const rep = periodReport("This week", qs, ss, T0 + 7 * DAY, T0 + 14 * DAY);
		expect(rep.sessions).toBe(7);
		expect(rep.questions).toBe(700);
		expect(rep.bestScore).toBe(100);
	});
});

describe("standard source sanity", () => {
	it("question mix covers all four operations", () => {
		const rng = seeded(9);
		const ops = new Set(Array.from({ length: 100 }, () => standardQuestion(NORMAL, rng).op));
		expect(ops.size).toBe(4);
	});
});
