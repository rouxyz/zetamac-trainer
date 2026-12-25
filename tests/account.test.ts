// What the account and data code does on a whole device (tests/device.ts), where the
// order of things matters: closing the app half way, lost answers, two tabs, offline.
// Merging games between devices is tested in sync.test.ts.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cloud, device } from "./device";
import { baseline, simulate } from "./sim";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const START = Date.now() - 5 * 86_400_000;
const played = (n: number, count = 5) => simulate(baseline, { start: START + n * 3_600_000, count, seed: n });

describe("a game that was interrupted", () => {
	it("keeps its final version if the app closed before the draft was removed", async () => {
		const a = await device(cloud());
		const g = played(1, 10);
		await a.kvSet("draft", { session: { ...g.session, score: 3 }, records: g.questions.slice(0, 3) }); // paused once
		await a.saveSession(g.session, g.questions); // played on to the end
		expect(await a.recoverDraft(() => a.kvGet("draft"))).toBe(false);
		expect((await a.allSessions())[0]).toMatchObject({ score: g.session.score, interrupted: false });
		expect(await a.kvGet("draft")).toBe(null);
	});
});
