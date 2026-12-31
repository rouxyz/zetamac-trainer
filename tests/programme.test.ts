// The simulator behind `npm run simulate`: does it do what it claims? Whether the coach
// helps is deliberately not tested here, because the answer depends on assumptions.

import { describe, expect, it } from "vitest";
import { account, byAssumption, difference, type Pair, regress, type Row, slopes, verdict } from "../scripts/compare-coach";
import { NORMAL, seeded, standardSource } from "../src/core/generate";
import type { SessionPlan, SessionRecord } from "../src/core/types";
import { buildCoach, FROM_BOOK, recommend } from "../src/engine/coach";
import { problemKey } from "../src/engine/deck";
import { buildProfile } from "../src/engine/profile";
import { ASSUMED, type Assumptions, Learner, person, type Person, playSession, REALISTIC } from "./learner";
import { policy, train } from "./programme";

const having = (p: Person, a: Partial<Assumptions>): Person => ({ ...p, assumptions: { ...p.assumptions, ...a } });

describe("simulated learner", () => {
	it("scores in Normal games what score() says, item by item differences included", () => {
		const p = person(3);
		const still = new Learner({ ...p.spec, rate: () => 1e12 }, seeded(1), { ...p.assumptions, itemShare: 0, methodGain: 0, methodDip: 0, methodUptake: 0 }, { ...REALISTIC, unknown: 0 }, 3);
		const src = standardSource(NORMAL, seeded(2));
		let total = 0;
		for (let i = 0; i < 250; i++) {
			still.newDay();
			total += playSession(still, { start: 0, mode: "standard", label: "", durationSec: 120, questionLimit: null, plan: null, settings: NORMAL, next: () => src() }).session.score;
		}
		// The question cut off by the bell costs about half a point.
		expect(Math.abs(total / 250 + 0.4 - still.score())).toBeLessThan(1);
	});

	it("starts at the level it was given, and is the same person every time", () => {
		for (const seed of [1, 2, 3, 40]) {
			const p = person(seed);
			const l = new Learner(p.spec, seeded(1), p.assumptions, REALISTIC, seed);
			expect(l.score()).toBeCloseTo(p.traits.level, 6);
			expect(person(seed).assumed).toEqual(p.assumed);
		}
	});

	it("draws every assumption from its range, and the neutral world switches the coach's extras off", () => {
		for (let seed = 1; seed <= 50; seed++) for (const i of ASSUMED) expect(person(seed).assumed[i.key]).toSatisfy((x: number) => x >= i.from && x <= i.to);
		const n = person(7, "neutral");
		expect(n.assumptions).toMatchObject({ repeatValue: 1, paceValue: 1, hurry: 0, mistakeValue: 1, methodGain: 0, methodDip: 0 });
		expect(n.assumptions.daySaturation).toBe(person(7).assumptions.daySaturation);
		expect(n.traits).toEqual(person(7).traits);
	});

	it("reacts to what is on screen, so the pace bar changes nothing in plain games, nor repeats where there are none", () => {
		const p = person(11, "neutral");
		const run = (a: Partial<Assumptions>, key: string) => train(having(p, a), policy(key), { days: 12, minutes: 5, daysPerWeek: 5 }).after;
		expect(run({ paceValue: 0.67, hurry: 1 }, "plain")).toBe(run({ paceValue: 1.5 }, "plain"));
		expect(run({ paceValue: 1.5 }, "coach")).toBeGreaterThan(run({ paceValue: 0.67 }, "coach"));
		// The coach repeats nothing. Only in the plain games in between does a problem come up twice, by chance.
		expect(Math.abs(run({ repeatValue: 4 }, "coach") - run({ repeatValue: 0.25 }, "coach"))).toBeLessThan(0.02);
		expect(run({ repeatValue: 4 }, "sameAgain")).toBeGreaterThan(run({ repeatValue: 0.25 }, "sameAgain") + 0.2);
		expect(run({ methodGain: 0.3, methodUptake: 0.3 }, "coach")).toBeGreaterThan(run({ methodDip: 0.4, methodUptake: 0.3 }, "coach"));
		expect(run({ methodGain: -0.1, methodUptake: 0.3 }, "coach")).toBeLessThan(run({ methodUptake: 0.3 }, "coach"));
	});
});

describe("simulated programme", () => {
	it("gives every policy the same practice time", () => {
		const p = person(21);
		for (const key of ["plain", "coach", "noMethods", "best"]) expect(Math.abs(train(p, policy(key), { days: 7, minutes: 6, daysPerWeek: 5 }).minutes - 30), key).toBeLessThan(3);
	});

	it("plans exactly what the app's own coach would", () => {
		const kinds = new Set<string>();
		// Someone with many errors, so that method sessions come up too.
		const p = person(Array.from({ length: 60 }, (_, i) => i + 1).find((s) => person(s).traits.errors > 0.17)!);
		let n = 0;
		train(p, policy("coach"), {
			days: 12,
			minutes: 8,
			daysPerWeek: 5,
			onPlan: (plan, seen) => {
				if (n++ % 3 && kinds.has(plan.kind)) return;
				kinds.add(plan.kind);
				const real = recommend(buildCoach(seen.questions, seen.sessions, { now: seen.now, daysPerWeek: 5 }), buildProfile(seen.questions, seen.sessions, seen.now), seen);
				// The forecast appears only in the wording of a checkpoint.
				const same = ({ reasons, goal, ...rest }: SessionPlan) => (rest.kind === "checkpoint" ? rest : { ...rest, reasons, goal });
				expect(same(plan)).toEqual(same(real));
			},
		});
		expect([...kinds].sort()).toEqual(["builder", "calibration", "checkpoint", "method"]);
	});

	it("changes only what a variant says it changes", () => {
		const p = person(5);
		const played = (key: string) => train(p, policy(key), { days: 5, minutes: 10, daysPerWeek: 5 });
		const plans = (key: string) => played(key).sessions.flatMap((s) => (s.plan && s.mode === "adaptive" ? [s.plan] : []));
		expect(plans("noPace").every((x) => x.paceFactor === undefined && x.followUp === "type")).toBe(true);
		expect(plans("noFollowUp").every((x) => !x.followUp && (x.paceFactor !== undefined) === (x.kind === "builder"))).toBe(true);
		expect(plans("noMethods").every((x) => x.kind === "builder" && x.followUp === "type")).toBe(true);
		expect(plans("noBook").every((x) => !x.repair && x.components.every((c) => c.skill !== "deck"))).toBe(true);
		expect(plans("noFocus").every((x) => x.components.every((c) => c.role === "mixed" || c.role === "repair"))).toBe(true);
		for (const key of ["noFocus", "halfFocus", "blindFocus"]) for (const x of plans(key)) expect(x.components.reduce((a, c) => a + c.weight, 0)).toBeCloseTo(1, 6);
	});

	it("never asks one problem twice in a session, unless a variant brings back the old rule", () => {
		const p = person(5);
		const played = (key: string) => {
			const r = train(p, policy(key), { days: 5, minutes: 10, daysPerWeek: 5 });
			const coached = r.sessions.filter((s) => s.plan?.followUp);
			const builders = coached.filter((s) => s.plan!.kind === "builder");
			const keys = (s: SessionRecord) => r.questions.filter((q) => q.sessionId === s.id).map(problemKey);
			const again = coached.reduce((n, s) => n + keys(s).length - new Set(keys(s)).size, 0);
			const book = builders.map((s) => s.plan!.repair!.filter((x) => keys(s).includes(problemKey(x))).length);
			return { again: again / coached.length, book };
		};
		const coach = played("coach");
		expect(coach.again).toBe(0);
		expect(Math.max(...coach.book)).toBeLessThanOrEqual(FROM_BOOK);
		expect(coach.book.reduce((a, n) => a + n, 0) / coach.book.length).toBeGreaterThan(2);
		expect(played("sameAgain").again).toBeGreaterThan(3);
	});
});

describe("comparison", () => {
	const make = (f: (p: Person) => number, world: "varied" | "neutral" = "varied"): Pair[] =>
		Array.from({ length: 300 }, (_, i) => {
			const who = person(i + 1, world);
			return { who, diff: f(who) + 0.8 * Math.sin(i * 12.9898), ratio: 0 };
		});

	it("calls a result only when it holds in every group and in the neutral world", () => {
		const neutral = make(() => 1.5, "neutral");
		expect(verdict(make(() => 1.5), neutral, 1)).toBe("better");
		expect(verdict(make(() => -1.5), make(() => -1.5, "neutral"), 1)).toBe("worse");
		expect(verdict(make(() => 0.2), neutral, 1)).toBe("level");
		// Large on average, but only because one assumption is generous.
		expect(verdict(make((p) => (p.assumptions.paceValue > 1 ? 4 : 0)), neutral, 1)).toBe("depends");
		// Large everywhere except where the extras do nothing.
		expect(verdict(make(() => 1.5), make(() => 0, "neutral"), 1)).toBe("depends");
		expect(verdict(make(() => 1.5), [], 1)).toBe("not tested in the neutral world");
		expect(verdict(make(() => 0.2), [], 1)).toBe("level");
		expect(verdict(make(() => 1.5).slice(0, 50), neutral, 1)).toBe("too few learners");
	});

	it("never lets one word hide a loss: every world is shown with its size", () => {
		const row = (seed: number, world: Row["world"], policy: string, after: number): Row => ({ seed, world, policy, after, before: 30, projected: 0, minutes: 1, answers: 1, accuracy: 1, kinds: {} });
		const lose: Record<string, number> = { varied: -0.8, neutral: -0.8, harmful: -4 };
		const rows = Object.entries(lose).flatMap(([w, by]) => Array.from({ length: 120 }, (_, i) => [row(i + 1, w as Row["world"], "plain", 40), row(i + 1, w as Row["world"], "coach", 40 + by + 0.5 * Math.sin(i))]).flat());
		const said = account(rows, "coach", "plain", 1).join("\n");
		expect(said).toMatch(/fixed in advance: level/);
		expect(said).toMatch(/Reliably worse in: neutral \(−0\.8\d?\), harmful \(−4\.0\d?\), varied \(−0\.8\d?\)\. Reliably better in: none\. Not tested in: helpful\./);
		expect(said).toMatch(/harmful: the extras all harm +−4\.0.*−10\.0.*0% of 120/);
	});

	it("finds which assumption matters and where the answer flips", () => {
		const ps = make((p) => 2 * Math.log2(p.assumptions.repeatValue) + 1);
		const s = slopes(ps);
		const top = s.reduce((a, b) => (Math.abs(b.high - b.low) > Math.abs(a.high - a.low) ? b : a));
		expect(top.label).toBe(ASSUMED[0].label);
		expect(top.flips).toBeGreaterThan(0.6);
		expect(top.flips).toBeLessThan(0.8);
		expect(byAssumption(ps)).toHaveLength(3 * ASSUMED.length);
	});

	it("gets textbook statistics right", () => {
		const d = difference([1, 2, 3, 4, 5]);
		expect(d.mean).toBe(3);
		expect(d.hi - d.mean).toBeCloseTo(1.96 * Math.sqrt(2.5 / 5), 9);
		const X = Array.from({ length: 40 }, (_, i) => [i % 7, (i * i) % 5]);
		const { w } = regress(X, X.map(([a, b]) => 4 - 2 * a + 0.5 * b));
		[4, -2, 0.5].forEach((v, i) => expect(w[i]).toBeCloseTo(v, 9));
	});
});
