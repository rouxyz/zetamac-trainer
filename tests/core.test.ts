import { describe, expect, it } from "vitest";
import { Game, normalise, UNRELIABLE_AFTER_MS } from "../src/core/game";
import {
	NORMAL,
	PRESETS,
	seeded,
	skillCandidate,
	skillQuestion,
	standardQuestion,
	validateSettings,
} from "../src/core/generate";
import { allSkills, classify, countBorrows, countCarries, makeQuestion } from "../src/core/skills";
import { median, quantile, wilson } from "../src/core/stats";
import type { Question } from "../src/core/types";

function check(q: Question) {
	const { op, a, b, answer } = q;
	expect(Number.isInteger(a) && Number.isInteger(b) && Number.isInteger(answer)).toBe(true);
	if (op === "add") expect(a + b).toBe(answer);
	if (op === "sub") expect(a - b).toBe(answer);
	if (op === "mul") expect(a * b).toBe(answer);
	if (op === "div") {
		expect(b).not.toBe(0);
		expect(b * answer).toBe(a);
	}
}

describe("arithmetic and generation", () => {
	it("generates only correct integer questions under every preset", () => {
		const rng = seeded(1);
		for (const p of PRESETS) {
			for (let i = 0; i < 3000; i++) {
				const q = standardQuestion(p.settings, rng);
				check(q);
				if (!p.settings.negatives) expect(q.answer).toBeGreaterThanOrEqual(0);
			}
		}
	});

	it("follows Zetamac normal-mode ranges", () => {
		const rng = seeded(2);
		for (let i = 0; i < 5000; i++) {
			const q = standardQuestion(NORMAL, rng);
			if (q.op === "add") {
				expect(q.a).toBeGreaterThanOrEqual(2);
				expect(q.a).toBeLessThanOrEqual(100);
				expect(q.b).toBeGreaterThanOrEqual(2);
				expect(q.b).toBeLessThanOrEqual(100);
			}
			if (q.op === "sub") {
				// subtraction is addition in reverse
				expect(q.answer).toBeGreaterThanOrEqual(2);
				expect(q.b).toBeLessThanOrEqual(100);
			}
			if (q.op === "mul") {
				expect(q.a).toBeLessThanOrEqual(12);
				expect(q.b).toBeLessThanOrEqual(100);
			}
			if (q.op === "div") {
				expect(q.b).toBeGreaterThanOrEqual(2);
				expect(q.b).toBeLessThanOrEqual(12);
				expect(q.answer).toBeLessThanOrEqual(100);
			}
		}
	});

	it("produces negative answers only when enabled", () => {
		const rng = seeded(3);
		const s = { ...NORMAL, negatives: true, ops: { add: false, sub: true, mul: false, div: false } };
		let negatives = 0;
		for (let i = 0; i < 2000; i++) {
			const q = standardQuestion(s, rng);
			check(q);
			if (q.answer < 0) negatives++;
		}
		expect(negatives).toBeGreaterThan(100);
	});

	it("rejects invalid divisions and settings", () => {
		expect(() => makeQuestion("div", 7, 2)).toThrow();
		expect(() => makeQuestion("div", 7, 0)).toThrow();
		expect(validateSettings(NORMAL)).toBeNull();
		expect(validateSettings({ ...NORMAL, ops: { add: false, sub: false, mul: false, div: false } })).not.toBeNull();
		expect(validateSettings({ ...NORMAL, mulA: { min: 0, max: 12 } })).not.toBeNull();
		expect(validateSettings({ ...NORMAL, addA: { min: 50, max: 10 } })).not.toBeNull();
		expect(validateSettings({ ...NORMAL, durationSec: 0 })).not.toBeNull();
	});

	it("every skill has a generator that produces correct questions in that skill", () => {
		const rng = seeded(4);
		for (const s of allSkills()) {
			for (let i = 0; i < 50; i++) {
				const q = skillCandidate(s.key, rng);
				expect(q, s.key).not.toBeNull();
				check(q!);
				expect(q!.skills).toContain(s.key);
			}
		}
	});

	it("skillQuestion moves toward the requested difficulty", () => {
		const rng = seeded(5);
		const easy = Array.from({ length: 40 }, () => skillQuestion("add.carry1", 2, rng, new Set())!.difficulty);
		const hard = Array.from({ length: 40 }, () => skillQuestion("add.carry1", 9, rng, new Set())!.difficulty);
		expect(median(hard)).toBeGreaterThan(median(easy) + 2);
	});
});

describe("skill classification", () => {
	it("counts carries and borrows", () => {
		expect(countCarries(45, 37)).toBe(1);
		expect(countCarries(95, 87)).toBe(2);
		expect(countCarries(12, 13)).toBe(0);
		expect(countCarries(999, 1)).toBe(3);
		expect(countBorrows(105, 60)).toBe(1);
		expect(countBorrows(165, 60)).toBe(0);
		expect(countBorrows(52, 17)).toBe(1);
		expect(countBorrows(402, 157)).toBe(2);
	});

	it("tags questions", () => {
		expect(classify("sub", 105, 60)).toEqual(["sub.borrow1", "sub.large", "sub.round"]);
		expect(classify("sub", 5, 9)[0]).toBe("sub.negative");
		expect(classify("mul", 7, 8)).toEqual(["mul.fact", "mul.x7", "mul.x8"]);
		expect(classify("mul", 7, 86)).toEqual(["mul.ext", "mul.x7"]);
		expect(classify("mul", 9, 9)).toEqual(["mul.fact", "mul.x9", "mul.near10"]);
		expect(classify("div", 56, 7)).toEqual(["div.fact", "div.d7"]);
		expect(classify("div", 602, 7)).toEqual(["div.ext", "div.d7"]);
		expect(classify("div", 345, 15)[0]).toBe("div.large");
	});

	it("difficulty reflects the problem-size effect", () => {
		expect(makeQuestion("mul", 8, 7).difficulty).toBeGreaterThan(makeQuestion("mul", 2, 3).difficulty);
		expect(makeQuestion("add", 58, 67).difficulty).toBeGreaterThan(makeQuestion("add", 21, 13).difficulty);
		expect(makeQuestion("mul", 7, 86).difficulty).toBeGreaterThan(makeQuestion("mul", 7, 8).difficulty);
	});
});

describe("stats", () => {
	it("computes robust summaries", () => {
		expect(median([5, 1, 3])).toBe(3);
		expect(median([1, 2, 3, 100])).toBe(2.5);
		expect(quantile([0, 10], 0.25)).toBe(2.5);
		const w = wilson(9, 10);
		expect(w.lo).toBeGreaterThan(0.55);
		expect(w.hi).toBeLessThan(1);
	});
});

/** Fake clocks for the game. */
function clocks() {
	let t = 1000;
	return {
		now: () => t,
		wall: () => 1_700_000_000_000 + t,
		advance: (ms: number) => (t += ms),
	};
}

function fixedSource(qs: [number, number][]) {
	return (i: number) => makeQuestion("add", qs[i % qs.length][0], qs[i % qs.length][1]);
}

describe("game engine", () => {
	it("scores correct answers and auto-advances", () => {
		const c = clocks();
		const g = new Game({
			sessionId: "s",
			mode: "standard",
			adaptive: false,
			durationMs: 120_000,
			questionLimit: null,
			next: fixedSource([
				[2, 3],
				[40, 5],
			]),
			now: c.now,
			wall: c.wall,
			revealAfter: 2,
		});
		g.start();
		g.markVisible();
		c.advance(1200);
		expect(g.input("5").kind).toBe("correct");
		expect(g.score).toBe(1);
		expect(g.question!.text).toBe("40 + 5");
		expect(g.records[0].rtMs).toBe(1200);
		expect(g.records[0].reliable).toBe(true);
		expect(g.records[0].firstTryCorrect).toBe(true);
	});

	it("records wrong entries once and keeps them out of the score", () => {
		const c = clocks();
		const g = new Game({
			sessionId: "s",
			mode: "standard",
			adaptive: false,
			durationMs: 120_000,
			questionLimit: null,
			next: fixedSource([[40, 5]]),
			now: c.now,
			wall: c.wall,
			revealAfter: 2,
		});
		g.start();
		g.markVisible();
		expect(g.input("4").kind).toBe("pending");
		expect(g.input("46")).toEqual({ kind: "wrong", reveal: false });
		expect(g.input("460").kind).toBe("wrong"); // same mistake extended
		expect(g.input("4").kind).toBe("pending");
		expect(g.input("47")).toEqual({ kind: "wrong", reveal: true });
		expect(g.input("4").kind).toBe("pending");
		expect(g.input("45").kind).toBe("correct");
		const r = g.records[0];
		expect(r.wrong).toEqual([46, 47]);
		expect(r.solved).toBe(true);
		expect(r.firstTryCorrect).toBe(false);
		expect(g.score).toBe(1);
	});

	it("waits for the sign key instead of flagging right digits with wrong sign", () => {
		const c = clocks();
		const g = new Game({
			sessionId: "s",
			mode: "standard",
			adaptive: false,
			durationMs: 60_000,
			questionLimit: null,
			next: () => makeQuestion("sub", 5, 17),
			now: c.now,
			wall: c.wall,
			revealAfter: 0,
		});
		g.start();
		expect(g.input("12").kind).toBe("pending");
		expect(g.input("-12").kind).toBe("correct");
	});

	it("counts down from a monotonic deadline and ends exactly at zero", () => {
		const c = clocks();
		const g = new Game({
			sessionId: "s",
			mode: "standard",
			adaptive: false,
			durationMs: 120_000,
			questionLimit: null,
			next: fixedSource([[1, 1]]),
			now: c.now,
			wall: c.wall,
			revealAfter: 0,
		});
		g.start();
		expect(g.secondsLeft()).toBe(120);
		c.advance(8000.5);
		expect(g.secondsLeft()).toBe(112);
		c.advance(111_999);
		expect(g.tick()).toBe(false);
		expect(g.secondsLeft()).toBe(1);
		c.advance(1);
		expect(g.tick()).toBe(true);
		expect(g.state).toBe("over");
		expect(g.input("2").kind).toBe("ignored");
	});

	it("excludes paused time and flags interrupted questions as unreliable", () => {
		const c = clocks();
		const g = new Game({
			sessionId: "s",
			mode: "standard",
			adaptive: false,
			durationMs: 60_000,
			questionLimit: null,
			next: fixedSource([[2, 2]]),
			now: c.now,
			wall: c.wall,
			revealAfter: 0,
		});
		g.start();
		g.markVisible();
		c.advance(1000);
		g.pause();
		c.advance(50_000);
		expect(g.secondsLeft()).toBe(59);
		g.resume();
		c.advance(500);
		expect(g.input("4").kind).toBe("correct");
		expect(g.records[0].rtMs).toBe(1500);
		expect(g.records[0].reliable).toBe(false);
		expect(g.interrupted).toBe(true);
		g.markVisible();
		c.advance(700);
		g.input("4");
		expect(g.records[1].reliable).toBe(true);
		expect(g.elapsedActiveMs()).toBe(2200);
	});

	it("flags very slow answers as unreliable", () => {
		const c = clocks();
		const g = new Game({
			sessionId: "s",
			mode: "accuracy",
			adaptive: false,
			durationMs: null,
			questionLimit: 2,
			next: fixedSource([[2, 2]]),
			now: c.now,
			wall: c.wall,
			revealAfter: 0,
		});
		g.start();
		g.markVisible();
		c.advance(UNRELIABLE_AFTER_MS + 1);
		g.input("4");
		expect(g.records[0].reliable).toBe(false);
		g.markVisible();
		g.input("4");
		expect(g.state).toBe("over"); // question limit reached
		expect(g.score).toBe(2);
	});

	it("records an unsolved question with input when the game ends, but not an untouched one", () => {
		const c = clocks();
		const g = new Game({
			sessionId: "s",
			mode: "standard",
			adaptive: false,
			durationMs: 1000,
			questionLimit: null,
			next: fixedSource([[20, 22]]),
			now: c.now,
			wall: c.wall,
			revealAfter: 0,
		});
		g.start();
		g.markVisible();
		g.input("4");
		c.advance(1000);
		g.tick();
		expect(g.records).toHaveLength(1);
		expect(g.records[0].solved).toBe(false);
		expect(g.records[0].reliable).toBe(false);
		const g2 = new Game({ ...g.opts });
		g2.start();
		g2.finish();
		expect(g2.records).toHaveLength(0);
	});

	it("ignores duplicate submissions of the same value", () => {
		const c = clocks();
		const g = new Game({
			sessionId: "s",
			mode: "standard",
			adaptive: false,
			durationMs: 10_000,
			questionLimit: null,
			next: fixedSource([[40, 5]]),
			now: c.now,
			wall: c.wall,
			revealAfter: 0,
		});
		g.start();
		g.input("46");
		g.input("46");
		g.input("46");
		g.input("45");
		expect(g.records[0].wrong).toEqual([46]);
		expect(g.score).toBe(1);
	});

	it("normalises input", () => {
		expect(normalise(" 12 ")).toBe("12");
		expect(normalise("-7")).toBe("-7");
		expect(normalise("−7")).toBe("-7");
		expect(normalise("1a2")).toBe("12");
	});
});
