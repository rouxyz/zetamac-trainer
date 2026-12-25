// A game with a second window open on it, on a device with an account. The window recovers
// what there is of the game (src/ui/play.ts) while the first plays on, and syncing
// (src/account/) may run at any point in between.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cloud, device } from "./device";
import { baseline, simulate } from "./sim";

// Turning passwords into keys is slow on purpose.
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => vi.unstubAllGlobals());

type Device = Awaited<ReturnType<typeof device>>;
const PASSWORD = "correct horse";
const played = (n: number, count = 10) => simulate(baseline, { start: Date.now() - 5 * 86_400_000 + n * 3_600_000, count, seed: n });
type Played = ReturnType<typeof played>;
/** What a running game keeps after `n` answers. */
const keep = (d: Device, g: Played, n: number, key = `draft:${g.session.id}`) =>
	d.kvSet(key, { session: { ...g.session, score: n, attempted: n, interrupted: true }, records: g.questions.slice(0, n) });
/** What a finished game does. */
const finish = async (d: Device, g: Played) => {
	await d.saveSession(g.session, g.questions);
	await d.kvDelete(`draft:${g.session.id}`);
	d.invalidate();
};
const whole = async (d: Device, g: Played) => {
	expect(await d.games()).toEqual([g.session.id]);
	expect(await d.allQuestions()).toHaveLength(10);
};
/** Nothing waiting, and nothing noted that no longer matters. */
const tidy = async (d: Device) => {
	const kv = await d.kvAll();
	expect(kv.deletions ?? []).toEqual([]);
	expect(kv.restored ?? []).toEqual([]);
	expect((kv.account as { sync?: { asked?: string[] } } | undefined)?.sync?.asked ?? []).toEqual([]);
	expect(Object.keys(kv).filter((k) => k.startsWith("draft"))).toEqual([]);
};

describe("a second window opened during a game, with an account", () => {
	for (const [when, uploaded, fetched] of [
		["before the part is sent", false, false],
		["after the part is sent", true, false],
		["after another device has the part", true, true],
	] as const)
		it(`leaves the whole game once on every device: ${when}`, async () => {
			const c = cloud();
			const w1 = await device(c);
			await w1.signUp("ada", PASSWORD);
			const other = await device(c);
			await other.logIn("ada", PASSWORD);
			const g = played(1);
			await keep(w1, g, 3);
			const w2 = await device(c, w1.disk);
			expect(await w2.recoverDrafts()).toBe(true);
			expect(await w2.games()).toEqual([`${g.session.id}-3`]);
			if (uploaded) await w2.syncNow();
			if (fetched) {
				await other.syncNow();
				expect(await other.games()).toEqual([`${g.session.id}-3`]);
			}
			// A third look, further on.
			await keep(w1, g, 6);
			expect(await w2.recoverDrafts()).toBe(true);
			expect(await w2.games()).toEqual([`${g.session.id}-6`]);
			if (uploaded) await w2.syncNow();
			await finish(w1, g);
			await whole(w1, g);
			await w1.syncNow();
			await other.syncNow();
			await whole(w1, g);
			await whole(other, g);
			await tidy(w1);
			await tidy(other);
			await w1.logOut(true);
			expect(await w1.games()).toEqual([]);
			await w1.logIn("ada", PASSWORD);
			await whole(w1, g);
			await other.syncNow();
			await whole(other, g);
		});

	it("finishes while a sync is sending the part", async () => {
		const c = cloud();
		const w1 = await device(c);
		await w1.signUp("ada", PASSWORD);
		const g = played(1);
		await keep(w1, g, 3);
		const w2 = await device(c, w1.disk);
		await w2.recoverDrafts();
		let during = false;
		c.net.before = async (path) => {
			// The second request: the first only asks what is new.
			if (path === "/sync" && during) {
				during = false;
				await w1.saveSession(g.session, g.questions);
				await w1.kvDelete(`draft:${g.session.id}`);
			} else if (path === "/sync") during = !(await w1.sessionIds()).includes(g.session.id);
		};
		await w2.syncNow();
		c.net.before = async () => {};
		await w2.syncNow();
		await w1.syncNow();
		await whole(w1, g);
		await tidy(w1);
		const other = await device(c);
		await other.logIn("ada", PASSWORD);
		await whole(other, g);
	});

	it("can log out and clear with only a part there, which stays in the account", async () => {
		const c = cloud();
		const d = await device(c);
		await d.signUp("ada", PASSWORD);
		await keep(d, played(1), 3);
		await d.recoverDrafts();
		await d.logOut(true);
		expect(await d.games()).toEqual([]);
		await tidy(d);
		await d.logIn("ada", PASSWORD);
		expect(await d.games()).toHaveLength(1);
		expect(await d.allQuestions()).toHaveLength(3);
	});

	it("recovers the one draft that version 1.7.2 kept, and removes an empty one", async () => {
		const c = cloud();
		const d = await device(c);
		await d.signUp("ada", PASSWORD);
		const g = played(1);
		await keep(d, g, 4, "draft");
		expect(await d.recoverDrafts()).toBe(true);
		expect(await d.games()).toEqual([`${g.session.id}-4`]);
		await d.kvSet("draft", null); // what 1.7.2 leaves after every game
		expect(await d.recoverDrafts()).toBe(false);
		await d.syncNow();
		await tidy(d);
	});
});
