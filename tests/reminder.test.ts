import { describe, expect, it } from "vitest";
import { callNumber, callRequest, dayStamp, doneLink, drilledToday, TEST_MESSAGE } from "../src/core/reminder";
import { baseline, simulate } from "./sim";

const noon = new Date(2026, 11, 24, 12).getTime();
const game = (start: number, count: number, interrupted = false) => ({ ...simulate(baseline, { start, count, seed: 1 }).session, interrupted });

describe("scrolling reminder", () => {
	it("stamps days in local time, padded like the shortcut's yyyy-MM-dd", () => {
		expect(dayStamp(new Date(2026, 0, 5, 0, 1).getTime())).toBe("2026-01-05");
		expect(dayStamp(new Date(2026, 0, 5, 23, 59).getTime())).toBe("2026-01-05");
		expect(dayStamp(noon)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it("counts one real finished game today, not a quit, a warm-up or yesterday's", () => {
		const done = (s: ReturnType<typeof game>[]) => drilledToday("game", s, { done: false }, noon);
		expect(done([])).toBe(false);
		expect(done([game(noon - 3_600_000, 50)])).toBe(true);
		expect(done([game(noon - 3_600_000, 50, true)])).toBe(false);
		expect(done([game(noon - 3_600_000, 5)])).toBe(false);
		expect(done([game(noon - 86_400_000, 50)])).toBe(false);
	});

	it("waits for the whole day's practice when asked to", () => {
		const s = [game(noon - 3_600_000, 50)];
		expect(drilledToday("day", s, { done: false }, noon)).toBe(false);
		expect(drilledToday("day", s, { done: true }, noon)).toBe(true);
	});

	it("builds the link Apple documents, and the test can never look like a date", () => {
		expect(doneLink("2026-12-24")).toBe("shortcuts://run-shortcut?name=Zetadrill%20Done&input=text&text=2026-12-24");
		expect(TEST_MESSAGE).not.toMatch(/\d/);
	});

	it("builds one valid call request, and only for a ten-digit number", () => {
		expect(callNumber("555 000-1234")).toBe("5550001234");
		for (const bad of ["", "07700 900123", "555000123", "55500012345", "abc"]) expect(callNumber(bad)).toBeNull();
		const r = JSON.parse(callRequest("5550001234"));
		expect(r).toMatchObject({ jsonrpc: "2.0", method: "tools/call", params: { name: "call", arguments: { to: "5550001234", from_label: "Zetadrill" } } });
		expect(r.params.arguments.question.length).toBeGreaterThan(20);
	});
});
