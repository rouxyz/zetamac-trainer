// Slips of the finger against mistakes: what was typed, and how fast it was put right.
import { describe, expect, it } from "vitest";
import { makeQuestion } from "../src/core/skills";
import type { Op, QuestionRecord } from "../src/core/types";
import { isMiss, isTypo, withoutTypo } from "../src/engine/typo";
import { beside, wrongFor } from "./sim";

/** One problem answered after `wrong`, with `fix` ms between the first key and the right answer. */
function typed(op: Op, a: number, b: number, wrong: number[], fix = 800, over: Partial<QuestionRecord> = {}): QuestionRecord {
	const q = makeQuestion(op, a, b);
	return { ...q, id: "s:0", sessionId: "s", idx: 0, wrong, userAnswer: q.answer, solved: true, firstTryCorrect: wrong.length === 0, rtMs: 1500 + fix, firstInputMs: 1500, reliable: true, shownAt: 0, mode: "adaptive", adaptive: true, ...over };
}

describe("a typo", () => {
	it("has the key next to the right one as its last digit", () => {
		// Every pair of digits, against the keys that touch on a phone: 1 2 3, 4 5 6, 7 8 9, 0 under the 8.
		const touch: Record<number, number[]> = { 0: [8], 1: [2, 4], 2: [1, 3, 5], 3: [2, 6], 4: [1, 5, 7], 5: [2, 4, 6, 8], 6: [3, 5, 9], 7: [4, 8], 8: [5, 7, 9, 0], 9: [6, 8] };
		for (let right = 0; right <= 9; right++)
			for (let wrong = 0; wrong <= 9; wrong++) if (wrong !== right) expect(isTypo(typed("add", 30, 30 + right, [60 + wrong])), `6${right} as 6${wrong}`).toBe(touch[right].includes(wrong));
	});

	it("or two neighbouring digits that have changed places", () => {
		expect(isTypo(typed("div", 156, 12, [31]))).toBe(true); // 13
		expect(isTypo(typed("add", 80, 43, [132]))).toBe(true); // 123
		expect(isTypo(typed("mul", 9, 36, [423]))).toBe(false); // 324: not neighbours
		expect(isTypo(typed("mul", 7, 27, [918]))).toBe(false); // 189: all three moved
	});

	it("is not a carry or a table fact gone wrong, however fast it is put right", () => {
		expect(isTypo(typed("mul", 7, 13, [101]))).toBe(false); // 91, ten too many
		expect(isTypo(typed("sub", 90, 7, [73]))).toBe(false); // 83, ten too few
		expect(isTypo(typed("div", 72, 4, [13]))).toBe(false); // 18: 8 and 3 do not touch
		expect(isTypo(typed("mul", 11, 34, [674]))).toBe(false); // 374
		expect(isTypo(typed("add", 27, 38, [64, 66]))).toBe(false); // 65: more than one try
	});

	it("is put right at once: a little longer for longer answers, and never when the time is not known", () => {
		expect(isTypo(typed("sub", 14, 9, [4], 900))).toBe(true); // 5
		expect(isTypo(typed("sub", 14, 9, [4], 1000))).toBe(false);
		expect(isTypo(typed("mul", 8, 67, [535], 1400))).toBe(true); // 536
		expect(isTypo(typed("mul", 8, 67, [535], 1500))).toBe(false);
		for (const over of [{ firstInputMs: null }, { rtMs: null }, { reliable: false }, { solved: false }]) expect(isTypo(typed("mul", 8, 67, [535], 800, over))).toBe(false);
	});

	it("is no miss, and is judged by the time the answer would have taken without it", () => {
		const slip = typed("mul", 8, 67, [535]);
		expect(isMiss(slip)).toBe(false);
		expect(withoutTypo(slip)).toMatchObject({ firstTryCorrect: true, wrong: [], rtMs: 2000 });
		const real = typed("mul", 8, 67, [546]);
		expect(isMiss(real)).toBe(true);
		expect(withoutTypo(real)).toBe(real);
		const clean = typed("mul", 8, 67, []);
		expect(isMiss(clean)).toBe(false);
		expect(withoutTypo(clean)).toBe(clean);
	});

	it("is what the made-up players in these tests make only when asked to", () => {
		for (let n = 1; n <= 1200; n++) {
			const q = (wrong: number) => ({ answer: n, wrong: [wrong], solved: true, reliable: true, firstTryCorrect: false, rtMs: 1500, firstInputMs: 1000 });
			expect(isTypo(q(beside(n))), `${beside(n)} for ${n}`).toBe(true);
			expect(isTypo(q(wrongFor(n))), `${wrongFor(n)} for ${n}`).toBe(false);
			expect(String(wrongFor(n))).toHaveLength(String(n).length);
		}
	});
});
