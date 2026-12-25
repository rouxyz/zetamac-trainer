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

const PASSWORD = "correct horse";
const save = async (d: Awaited<ReturnType<typeof device>>, ...ns: number[]) => {
	const ids: string[] = [];
	for (const n of ns) {
		const g = played(n);
		await d.saveSession(g.session, g.questions);
		ids.push(g.session.id);
	}
	return ids;
};

describe("logging in", () => {
	/** Ada deletes her account on `a` and makes it again, while `b` holds two games that were only synced to the old one. */
	async function madeAgain() {
		const c = cloud();
		const a = await device(c);
		await a.signUp("ada", PASSWORD);
		await save(a, 1);
		await a.syncNow();
		const b = await device(c);
		await b.logIn("ada", PASSWORD);
		await save(b, 2, 3);
		await b.syncNow();
		await a.deleteAccount(PASSWORD);
		await a.signUp("ada", "another password");
		await b.syncNow();
		expect(b.status()!.loggedOut).toBe(true);
		await b.logIn("ada", "another password");
		expect(b.status()).toMatchObject({ loggedOut: false, error: null });
		return { a, b };
	}

	it("starts afresh when the account was deleted and made again under the same name", async () => {
		const { a, b } = await madeAgain();
		await save(a, 4);
		await a.syncNow();
		await b.syncNow();
		expect([(await a.games()).length, (await b.games()).length]).toEqual([4, 4]);
	});

	it("really has every game in that new account before a device is cleared", async () => {
		const { b } = await madeAgain();
		await b.logOut(true);
		await b.logIn("ada", "another password");
		expect(await b.games()).toHaveLength(3);
	});
});
