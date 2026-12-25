// `npm run forecast`: grading forecasts against the scores in an exported backup.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkGames, clustered, conclude, type GameCheck, grade, main, report, summarise } from "../scripts/check-forecast";
import type { QuestionRecord, SessionRecord } from "../src/core/types";
import { makeBackup, parseBackup } from "../src/data/backup";
import { isStandardGame } from "../src/engine/coach";
import { fitPace } from "../src/engine/pace";
import { DAY_MS, formNow, startOfDay, untimedSessions } from "../src/engine/trajectory";
import { person } from "./learner";
import { policy, train } from "./programme";

// A made-up player, through a real export and import.
const made = train(person(9007), policy("coach"), { days: 26, minutes: 6, daysPerWeek: 5 });
const file = JSON.stringify(makeBackup(made.sessions, made.questions, { settings: { daysPerWeek: 5 } }, "test"));
const read = parseBackup(file) as { ok: true; sessions: SessionRecord[]; questions: QuestionRecord[] };
const checks = checkGames(read.sessions, read.questions, 5);

afterEach(() => vi.restoreAllMocks());

describe("forecast check", () => {
	it("grades every finished plain Normal game, checkpoints marked, and says what the app said then", () => {
		const games = made.sessions.filter(isStandardGame);
		expect(checks.map((c) => c.score)).toEqual(games.map((g) => g.score));
		expect(checks.filter((c) => c.checkpoint)).toHaveLength(made.kinds.checkpoint);
		const i = checks.length - 1;
		const before = made.questions.filter((q) => q.shownAt < checks[i].at);
		const untimed = untimedSessions(made.sessions);
		expect(checks[i].now!.app.mid).toBeCloseTo(formNow(fitPace(before, untimed), before, untimed)!.mid, 9);
		expect(checks[i].now!.recent).toBeCloseTo(games.slice(-6, -1).reduce((a, g) => a + g.score, 0) / 5, 9);
		// Nothing to go on yet in the first game.
		expect(checks[0].now).toBeNull();
	});

	it("uses only what came before: later games cannot change an earlier forecast", () => {
		const i = checks.findIndex((c) => c.at > checks[0].at + 14 * DAY_MS);
		const at = checks[i].at;
		const other = checkGames(
			read.sessions.map((s) => (s.startedAt >= at ? { ...s, score: s.score + 30 } : s)),
			read.questions.map((q) => (q.shownAt >= at && q.rtMs ? { ...q, rtMs: q.rtMs / 3 } : q)),
			5,
		);
		const said = (c: GameCheck) => ({ now: c.now, expected: c.expected, ahead: c.ahead });
		expect(said(other[i])).toEqual(said(checks[i]));
		expect(other[checks.length - 1].now!.app.mid).toBeGreaterThan(checks[checks.length - 1].now!.app.mid + 10);
		// And a forecast from a week before ignores the week in between.
		const week = startOfDay(at) - 6 * DAY_MS;
		const gap = checkGames(read.sessions, read.questions.map((q) => (q.shownAt >= week && q.shownAt < at && q.rtMs ? { ...q, rtMs: q.rtMs / 3 } : q)), 5);
		expect(gap[i].ahead.get(7)).toEqual(checks[i].ahead.get(7));
		expect(gap[i].now!.app.mid).toBeGreaterThan(checks[i].now!.app.mid + 5);
	});

	it("does not depend on the order of the file, and counts a game once if it is there twice", () => {
		expect(checkGames([...read.sessions].reverse(), [...read.questions].reverse(), 5)).toEqual(checks);
		expect(checkGames([...read.sessions, ...read.sessions], [...read.questions, ...read.questions], 5)).toEqual(checks);
	});

	const fake = (n: number, score: (i: number) => number, recent: (i: number) => number | null = () => 40) =>
		Array.from({ length: n }, (_, i) => ({ score: score(i), group: i, guess: { app: { lo: 38, mid: 40, hi: 42 }, recent: recent(i), luck: 4 } }));
	const wobble = (i: number) => [0, 2, -2, 4, -4][i % 5];

	it("measures error, lean and how often the ranges held", () => {
		const l = grade("x", fake(20, (i) => 40 + wobble(i)))!;
		expect(l.error).toBeCloseTo(2.4, 9);
		expect(l.bias.mean).toBeCloseTo(0, 9);
		expect(l.inside).toBeCloseTo(0.6, 9); // 36 and 44 are outside 38–42
		expect(l.insideLuck).toBe(1); // but not once a game's luck of 4 points is allowed for
		expect(l.versus!.recentError).toBeCloseTo(2.4, 9);
	});

	it("holds each range to what it is meant to cover", () => {
		// Levels known exactly, games with a luck of 4 points: 80% land within 1.28 × 4, 90% within 1.645 × 4.
		const xs = Array.from({ length: 200 }, (_, i) => ({ score: 40 + [0, 3, -3, 5.5, -5.5, 5.8, -5.8, 6.9, -6.9, 9][i % 10], group: i, guess: { app: { lo: 40, mid: 40, hi: 40 }, recent: null, luck: 4 } }));
		expect(grade("x", xs, 0.8)!.insideLuck).toBeCloseTo(0.5, 9);
		expect(grade("x", xs, 0.9)!.insideLuck).toBeCloseTo(0.9, 9);
		expect(summarise(checks).map((l) => [l.label.trim(), l.covers])).toEqual([["You now, just before the game", 0.8], ["checkpoint games only", 0.8], ["Where you should be", 0.9], ["Forecast from 7 days before", 0.9], ["Forecast from 14 days before", 0.9]]);
	});

	it("draws a conclusion only from enough games, and only the one the numbers support", () => {
		const said = (xs: Parameters<typeof grade>[1]) => conclude(grade("The forecast", xs)!, "days").join(" ");
		expect(said(fake(6, () => 50))).toMatch(/too few games to say anything \(6 over 6 days/);
		// Many games on few days are still few days.
		expect(said(fake(30, () => 50).map((x) => ({ ...x, group: x.group % 3 })))).toMatch(/too few games/);
		expect(said(fake(20, (i) => 45 + wobble(i)))).toMatch(/too low: scores came out 5\.0 points above/);
		expect(said(fake(20, (i) => 35 + wobble(i)))).toMatch(/too high: scores came out 5\.0 points below/);
		expect(conclude(grade("Forecast from 7 days before", fake(20, (i) => 35 + wobble(i)))!, "weeks").join(" ")).toMatch(/too high.*practised less than planned/);
		expect(said(fake(20, (i) => 40 + wobble(i)))).toMatch(/no clear lean.*not clearly closer or further off/);
		expect(said(fake(20, (i) => 40 + wobble(i), () => 30))).toMatch(/was closer than your recent average, by 7\.6 points/);
		expect(said(fake(20, (i) => 50 + wobble(i), () => 50))).toMatch(/simple average did better/);
		expect(said(fake(20, (i) => 40 + wobble(i), () => null))).toMatch(/too few games with an earlier one/);
	});

	it("widens the interval when games come in groups", () => {
		const xs = Array.from({ length: 40 }, (_, i) => ({ v: (i % 8) - 3.5, group: i % 8 }));
		const alone = clustered(xs.map((x, i) => ({ ...x, group: i })));
		const grouped = clustered(xs);
		expect(grouped.mean).toBeCloseTo(alone.mean, 9);
		expect(grouped.hi - grouped.lo).toBeGreaterThan(2 * (alone.hi - alone.lo));
		expect(clustered([{ v: 1, group: 1 }]).hi).toBe(Infinity);
	});

	it("copes with short histories", () => {
		const first = read.sessions.filter(isStandardGame)[0];
		const one = checkGames([first], read.questions.filter((q) => q.sessionId === first.id), 5);
		expect(one).toHaveLength(1);
		expect(report(one, { list: 15 })).toMatch(/needs 100 timed answers first. Nothing can be said yet/);
		const early = read.sessions.slice(0, 8);
		const ids = new Set(early.map((s) => s.id));
		const text = report(checkGames(early, read.questions.filter((q) => ids.has(q.sessionId)), 5), { list: 15 });
		expect(text).toMatch(/too few games to say anything/);
		expect(text).not.toMatch(/was closer|too low|too high|NaN|Infinity/);
		expect(summarise([])).toEqual([]);
	});

	it("runs on an exported file, and explains what is wrong with a bad one", async () => {
		const dir = mkdtempSync(join(tmpdir(), "forecast-"));
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const err = vi.spyOn(console, "error").mockImplementation(() => {});
		const run = async (text: string) => {
			writeFileSync(join(dir, "b.json"), text);
			return main([join(dir, "b.json")]);
		};
		try {
			expect(await run(file)).toBe(0);
			const said = log.mock.calls.flat().join("\n");
			expect(said).toContain(`${made.sessions.length} sessions`);
			expect(said).toMatch(/You now, just before the game +\d+/);
			expect(await run(JSON.stringify(makeBackup([], [], {}, "test")))).toBe(0);
			expect(log.mock.calls.flat().join("\n")).toMatch(/no plain Normal 120 s game/);
			expect(await run("{}")).toBe(1);
			expect(err).toHaveBeenLastCalledWith("This is not a Zetadrill backup file.");
			expect(await main([join(dir, "missing.json")])).toBe(1);
			expect(await main([])).toBe(1);
		} finally {
			rmSync(dir, { recursive: true });
		}
	});
});
