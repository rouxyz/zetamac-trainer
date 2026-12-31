// Games that were paused: finished ones are ordinary games, also those that versions up to 1.9.0 marked as interrupted.
import { afterEach, describe, expect, it, vi } from "vitest";
import { asPlayed } from "../src/core/played";
import type { SessionRecord } from "../src/core/types";
import { makeBackup, parseBackup } from "../src/data/backup";
import { isStandardGame } from "../src/engine/coach";
import { cloud, device } from "./device";
import { baseline, simulate } from "./sim";

vi.setConfig({ testTimeout: 30_000 });
afterEach(() => void vi.unstubAllGlobals());

const START = Date.now() - 5 * 86_400_000;
const played = (n: number, o: Partial<SessionRecord> = {}) => {
	const g = simulate(baseline, { start: START + n * 3_600_000, count: 5, seed: n });
	return { session: { ...g.session, activeMs: 120_006, ...o }, questions: g.questions };
};
const old = (o: Partial<SessionRecord>) => asPlayed(played(1, { interrupted: true, ...o }).session);
const plan = { questionCount: 24 } as SessionRecord["plan"];

describe("a game marked as interrupted by an earlier version", () => {
	it("counts if all its time was played, and is known to have been paused", () => {
		expect(old({ activeMs: 120_000 })).toMatchObject({ interrupted: false, paused: true });
		expect(old({ activeMs: 30_004, durationSec: 30 })).toMatchObject({ interrupted: false, paused: true });
		expect(isStandardGame(old({ activeMs: 120_000 }))).toBe(true);
	});

	it("stays interrupted if it ended early, by however little", () => {
		for (const o of [{ activeMs: 119_999 }, { activeMs: 60_000 }, { activeMs: 0 }]) expect(old(o)).toMatchObject({ interrupted: true });
		expect(old({ activeMs: 119_999 }).paused).toBeUndefined();
	});

	it("goes by the number of questions where there is no clock", () => {
		expect(old({ durationSec: null, plan, score: 24 })).toMatchObject({ interrupted: false, paused: true });
		expect(old({ durationSec: null, plan, score: 23, activeMs: 9e6 }).interrupted).toBe(true);
		expect(old({ durationSec: null, plan: null, score: 99, activeMs: 9e6 }).interrupted).toBe(true);
	});

	it("leaves every other game exactly as it is", () => {
		const s = played(1).session;
		expect(asPlayed(s)).toBe(s);
	});
});

describe("old games on a device", () => {
	it("count in scores once they are read, while storage keeps what was saved", async () => {
		const d = await device(cloud());
		for (const g of [played(1, { score: 40 }), played(2, { score: 61, interrupted: true }), played(3, { score: 70, interrupted: true, activeMs: 80_000 })]) await d.saveSession(g.session, g.questions);
		const { sessions } = await d.data();
		expect(sessions.filter((s) => !s.interrupted).map((s) => s.score)).toEqual([40, 61]);
		expect(sessions.filter(isStandardGame).map((s) => s.score)).toEqual([40, 61]);
		const raw = await new Promise<SessionRecord[]>((ok) => {
			const open = d.disk.open("zetadrill");
			open.onsuccess = () => {
				const all = open.result.transaction("sessions").objectStore("sessions").getAll();
				all.onsuccess = () => ok(all.result);
			};
		});
		expect(raw.map((s) => s.interrupted).sort()).toEqual([false, true, true]);
	});

	it("are put right on a second device and in a backup too", async () => {
		const c = cloud();
		const a = await device(c);
		await a.signUp("ada", "correct horse");
		const g = played(1, { interrupted: true });
		await a.saveSession(g.session, g.questions);
		await a.syncNow();
		const b = await device(c);
		await b.logIn("ada", "correct horse");
		expect(await b.allSessions()).toMatchObject([{ id: g.session.id, interrupted: false, paused: true }]);
		// A file saved by an earlier version, and one saved by this one.
		for (const sessions of [[g.session], await b.allSessions()]) {
			const file = parseBackup(JSON.stringify(makeBackup(sessions, g.questions, {}, "test")));
			expect(file.ok && asPlayed(file.sessions[0])).toMatchObject({ interrupted: false, paused: true });
		}
	});
});
