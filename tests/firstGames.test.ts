import { describe, expect, it } from "vitest";
import { NORMAL } from "../src/core/generate";
import { makeQuestion } from "../src/core/skills";
import type { Op, QuestionRecord, SessionRecord } from "../src/core/types";
import { gettingStarted, offerShort, scoreLine, worthALook, worthALookFromLastTime } from "../src/ui/firstGames";
import { buildProfile } from "../src/engine/profile";
import { addDays } from "../src/engine/trajectory";
import { baseline, simulate } from "./sim";

const game = (o: Partial<SessionRecord> = {}): SessionRecord => ({ ...simulate(baseline, { start: 1e12, count: 5, seed: 1 }).session, interrupted: false, durationSec: 30, score: 5, ...o });

function record(op: Op, a: number, b: number, rtMs: number | null, o: Partial<QuestionRecord> = {}): QuestionRecord {
	const q = makeQuestion(op, a, b);
	return { ...q, id: `${a}${op}${b}`, sessionId: "s", idx: 0, wrong: [], userAnswer: q.answer, solved: rtMs !== null, firstTryCorrect: rtMs !== null, rtMs, firstInputMs: rtMs, reliable: rtMs !== null, shownAt: 1e12, mode: "standard", adaptive: false, ...o };
}

describe("the first games", () => {
	it("offers the short game until a longer one is finished, and not to people who chose a short one", () => {
		expect(offerShort([], NORMAL)).toBe(true);
		expect(offerShort([game(), game()], NORMAL)).toBe(true);
		expect(offerShort([game({ durationSec: 120, interrupted: true })], NORMAL)).toBe(true);
		expect(offerShort([game(), game({ durationSec: 120 })], NORMAL)).toBe(false);
		expect(offerShort([game({ durationSec: null, mode: "accuracy" })], NORMAL)).toBe(false);
		expect(offerShort([], { ...NORMAL, durationSec: 30 })).toBe(false);
	});

	it("gives way to the usual screens once the coach has enough answers", () => {
		expect(gettingStarted(buildProfile([], []))).toBe(true);
		const { session, questions } = simulate(baseline, { start: 1e12, count: 200, seed: 4 });
		expect(gettingStarted(buildProfile(questions, [session]))).toBe(false);
		expect(gettingStarted(null)).toBe(true); // nothing could be loaded
	});

	it("compares a score only with finished games, and says so plainly", () => {
		expect(scoreLine(game(), [])).toContain("first score");
		expect(scoreLine(game({ score: 9 }), [game({ score: 7 }), game({ score: 8 })])).toBe("Your best so far. It was 8.");
		expect(scoreLine(game({ score: 8 }), [game({ score: 8 })])).toBe("Level with your best.");
		expect(scoreLine(game({ score: 3 }), [game({ score: 8 })])).toBe("Your best so far is 8.");
		expect(scoreLine(game({ interrupted: true, score: 9 }), [game({ score: 8 })])).toContain("not kept for comparison");
	});

	it("picks misses first, then clearly slow answers, and only problems with a quicker first step", () => {
		const usual = [record("add", 20, 30, 2000), record("add", 40, 11, 2000), record("sub", 60, 20, 2000), record("add", 31, 22, 2100)];
		expect(worthALook(usual)).toEqual([]); // nothing stood out
		const slow = record("mul", 12, 47, 9000);
		const missed = record("sub", 84, 37, 4000, { wrong: [57], firstTryCorrect: false });
		const recall = record("mul", 7, 8, 9500); // no first step to offer
		const away = record("div", 336, 7, 40_000, { reliable: false });
		const looks = worthALook([...usual, slow, missed, recall, away]);
		expect(looks.map((l) => l.text)).toEqual(["84 - 37", "12 × 47"]);
		expect(looks[0]).toMatchObject({ note: "wrong first, 4.0 s", step: "44 + 3" });
		expect(looks[1]).toMatchObject({ note: "9.0 s", step: "470 + 94" });
		expect(worthALook([record("mul", 12, 47, null)])).toEqual([]);
	});

	it("leaves out a typo that was put right at once", () => {
		const slip = record("add", 48, 77, 2400, { wrong: [124], firstTryCorrect: false, firstInputMs: 1500 }); // 125
		expect(worthALook([slip])).toEqual([]);
		expect(worthALook([{ ...slip, wrong: [115] }]).map((l) => l.note)).toEqual(["wrong first, 2.4 s"]);
	});

	it("brings up the last day again on a later one: + and − like × and ÷, misses first", () => {
		const day = (n: number) => addDays(new Date(2026, 0, 5, 12).getTime(), n) + 12 * 3_600_000;
		const usual = [1, 2, 3].map((i) => record("add", 20, 30 + i, 2000, { shownAt: day(3) + i }));
		const old = record("mul", 12, 47, 9000, { shownAt: day(1), wrong: [574], firstTryCorrect: false });
		const missed = record("sub", 84, 37, 4000, { shownAt: day(3) + 10, wrong: [57], firstTryCorrect: false });
		const slow = record("add", 58, 67, 5000, { shownAt: day(3) + 11 });
		const all = [old, ...usual, missed, slow];
		expect(worthALookFromLastTime(all, day(3) + 60_000).map((l) => l.text)).toEqual(["12 × 47"]); // still that day
		expect(worthALookFromLastTime(all, day(5)).map((l) => [l.text, l.note])).toEqual([["84 - 37", "wrong last time"], ["58 + 67", "slow last time"]]);
		expect(worthALookFromLastTime([], day(5))).toEqual([]);
	});
});
