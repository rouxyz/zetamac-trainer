// What the account and data code does on a whole device (tests/device.ts), where the
// order of things matters: closing the app half way, lost answers, two tabs, offline.
// Merging games between devices is tested in sync.test.ts.

import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBackup, parseBackup } from "../src/data/backup";
import { message } from "../src/account/api";
import { cloud, device, lost } from "./device";
import { baseline, simulate } from "./sim";

// Turning passwords into keys is slow on purpose, and much slower on a busy computer.
vi.setConfig({ testTimeout: 30_000 });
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

describe("changing accounts while something else is going on", () => {
	/** Hold the answer to the next sync back until `release` is called. */
	function slowSync(c: ReturnType<typeof cloud>) {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let first = true;
		const reached = new Promise<void>((there) => {
			c.net.after = async (path) => {
				if (path !== "/sync" || !first) return;
				first = false;
				there();
				await held;
			};
		});
		return { reached, release };
	}
	/** Ada is logged in on `d`; another device of hers has just sent a game that `d` has not fetched. */
	async function adaHasNews(c: ReturnType<typeof cloud>) {
		const other = await device(c);
		await other.signUp("ada", PASSWORD);
		const d = await device(c);
		await d.logIn("ada", PASSWORD);
		await save(other, 1);
		await other.syncNow();
		return d;
	}

	it("logging in as someone else during a slow sync fetches their games and none of the last person's", async () => {
		const c = cloud();
		const bobs = await device(c);
		const his = await save(bobs, 9);
		await bobs.signUp("bob", PASSWORD);
		const d = await adaHasNews(c);
		const { reached, release } = slowSync(c);
		void d.syncNow();
		await reached;
		await d.logOut(false);
		const login = d.logIn("bob", PASSWORD, true);
		await vi.waitFor(async () => expect(await d.kvGet("owner")).toBe("bob"));
		release();
		await login;
		expect(await d.games()).toEqual(his);
		expect(d.status()).toMatchObject({ username: "bob", error: null });
	});

	it("resetting the app during a slow sync leaves nothing behind", async () => {
		const c = cloud();
		const d = await adaHasNews(c);
		const { reached, release } = slowSync(c);
		const syncing = d.syncNow();
		await reached;
		await d.resetApp();
		release();
		await syncing;
		expect([await d.games(), await d.kvAll()]).toEqual([[], {}]);
	});

	it("games that arrived before the connection dropped are shown", async () => {
		const c = cloud();
		const d = await adaHasNews(c);
		await save(d, 2);
		expect((await d.data()).sessions).toHaveLength(1);
		let n = 0;
		c.net.before = async (path) => {
			if (path === "/sync" && ++n === 2) await lost(); // fetching worked, sending does not
		};
		const told: boolean[] = [];
		d.onSync((received) => told.push(received));
		await d.syncNow();
		expect(d.status()!.error).toMatchObject({ code: "offline" });
		expect(told).toEqual([true]);
		expect((await d.data()).sessions).toHaveLength(2);
	});

	it("a second tab does not bring back an account that the first one logged out of", async () => {
		const c = cloud();
		const tab1 = await device(c);
		await save(tab1, 1);
		await tab1.signUp("ada", PASSWORD);
		const tab2 = await device(c, tab1.disk);
		await tab1.logOut(true);
		await tab2.syncNow(); // what happens on looking at the second tab
		expect(tab2.status()).toBe(null);
		expect([await tab2.games(), await tab2.kvGet("account")]).toEqual([[], undefined]);
	});

	it("a second tab carries on after a new password in the first, without undoing it", async () => {
		const c = cloud();
		const tab1 = await device(c);
		await tab1.signUp("ada", PASSWORD);
		const tab2 = await device(c, tab1.disk);
		await tab1.changePassword(PASSWORD, "eleven blue lamps");
		await tab2.syncNow();
		expect(tab2.status()).toMatchObject({ loggedOut: false, error: null });
		const later = await device(c, tab1.disk);
		await later.changePassword("eleven blue lamps", "seven green kettles");
	});

	it("closing the app while someone else logs in never deletes the first person's games from their account", async () => {
		const c = cloud();
		const bobs = await device(c);
		await bobs.signUp("bob", PASSWORD);
		const d = await device(c);
		const hers = await save(d, 1);
		await d.signUp("ada", PASSWORD);
		Object.assign(d.store.settings, { shareStats: true, shareId: "ab".repeat(16) });
		await d.saveSettings();
		await d.syncNow();
		await c.env.DB.prepare("DELETE FROM tokens").run(); // a new password on another device
		await d.syncNow();
		expect(d.status()!.loggedOut).toBe(true);
		// Bob logs in there and has the app closed right after her games were removed from the device.
		vi.stubGlobal("document", {});
		await expect(d.logIn("bob", PASSWORD, true)).rejects.toThrow(TypeError);
		expect(await d.games()).toEqual([]);
		const reopened = await device(c, d.disk);
		await reopened.logIn("ada", PASSWORD);
		expect(await reopened.games()).toEqual(hers);
	});
});

describe("changing the password", () => {
	it("works again after an answer got lost, with the password that now applies", async () => {
		const c = cloud();
		const d = await device(c);
		await save(d, 1);
		await d.signUp("ada", PASSWORD);
		c.net.after = async (path) => (path === "/password" ? lost() : undefined);
		await expect(d.changePassword(PASSWORD, "eleven blue lamps")).rejects.toMatchObject({ code: "offline" });
		c.net.after = async () => {};
		await expect(d.changePassword(PASSWORD, "eleven blue lamps")).rejects.toMatchObject({ code: "wrong_password" });
		await d.changePassword("eleven blue lamps", "seven green kettles");
		const other = await device(c);
		await other.logIn("ada", "seven green kettles");
		expect(await other.games()).toEqual(await d.games());
		expect(await c.rows("SELECT COUNT(*) FROM tokens")).toBe(2); // the two devices
	});
});

describe("settings that follow the account", () => {
	it("reach the other devices when the device's clock is behind theirs", async () => {
		const c = cloud();
		const fast = await device(c);
		await fast.signUp("ada", PASSWORD);
		const slow = await device(c);
		await slow.logIn("ada", PASSWORD);
		vi.useFakeTimers({ toFake: ["Date"] });
		const now = Date.now();
		vi.setSystemTime(now + 60_000);
		fast.store.settings.daysPerWeek = 3;
		await fast.saveSettings();
		await fast.syncNow();
		vi.setSystemTime(now + 20_000); // later, by a clock that is a minute slower
		await slow.syncNow();
		expect(slow.store.settings.daysPerWeek).toBe(3);
		Object.assign(slow.store.settings, { daysPerWeek: 6, countMe: false });
		await slow.saveSettings();
		await slow.syncNow();
		await fast.syncNow();
		expect(fast.store.settings).toMatchObject({ daysPerWeek: 6, countMe: false });
	});

	it("can still be changed on a page that was open when newer ones arrived", async () => {
		const c = cloud();
		const a = await device(c);
		await a.signUp("ada", PASSWORD);
		const b = await device(c);
		await b.logIn("ada", PASSWORD);
		const page = b.store.settings; // the Settings page holds on to this until it is drawn again
		a.store.settings.daysPerWeek = 3;
		await a.saveSettings();
		await a.syncNow();
		await b.syncNow();
		page.countMe = false; // "Leave me out"
		await b.saveSettings();
		expect(await b.kvGet("settings")).toMatchObject({ countMe: false, daysPerWeek: 3 });
	});

	it("include those restored from a backup file", async () => {
		const c = cloud();
		const a = await device(c);
		await a.signUp("ada", PASSWORD);
		await a.importBackup({ sessions: [], questions: [], settings: { settings: { daysPerWeek: 2 } } }, true);
		await a.syncNow();
		const b = await device(c);
		await b.logIn("ada", PASSWORD);
		expect(b.store.settings.daysPerWeek).toBe(2);
	});
});

describe("an account that has taken all it can for the day", () => {
	it("says so, keeps every game on the device, and gets the rest the next day", async () => {
		const c = cloud();
		const d = await device(c);
		await d.signUp("ada", PASSWORD);
		const tomorrow = Date.now() + 86_400_000;
		await c.env.DB.prepare("UPDATE hits SET n = 4000 WHERE k LIKE 'items|%'").run();
		const ids = await save(d, 1, 2, 3);
		await d.syncNow();
		expect(message(d.status()!.error)).toMatch(/for today.*tomorrow/);
		await expect(d.logOut(true)).rejects.toMatchObject({ code: "enough_today" });
		expect(await d.games()).toEqual(ids);
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(tomorrow);
		await d.syncNow(); // on opening the app, or after a game
		expect(d.status()!.error).toBe(null);
		const other = await device(c);
		await other.logIn("ada", PASSWORD);
		expect(await other.games()).toEqual(ids);
	});
});

describe("sharing", () => {
	/** Four games are enough to share something. */
	async function sharing(c: ReturnType<typeof cloud>) {
		const d = await device(c);
		for (const n of [1, 2, 3, 4]) {
			const g = played(n, 60);
			await d.saveSession(g.session, g.questions);
		}
		expect(await d.setShareLevel("everything")).toBe(true);
		expect(await c.rows("SELECT COUNT(*) FROM shared_games")).toBe(4);
		return d;
	}

	it("ends when the app is reset, even if that happens offline", async () => {
		const c = cloud();
		const d = await sharing(c);
		c.net.before = lost;
		await d.resetApp();
		expect(await d.kvAll()).toMatchObject({ shareWithdraw: [expect.any(String)] });
		c.net.before = async () => {};
		const later = await device(c, d.disk);
		await later.shareIfDue();
		expect(await c.rows("SELECT (SELECT COUNT(*) FROM stats) + (SELECT COUNT(*) FROM shared_games)")).toBe(0);
	});

	it("goes on once 2,000 games are shared, and still deletes those deleted here", async () => {
		const c = cloud();
		const d = await sharing(c);
		// Older games of the same person, which are no longer among the newest 2,000 on the device.
		await c.env.DB.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1996) INSERT INTO shared_games (k, g, data) SELECT (SELECT k FROM stats), printf('%032x', i), '{}' FROM n").run();
		await d.deleteSession((await d.games())[0]);
		const g = played(5, 60);
		await d.saveSession(g.session, g.questions);
		d.invalidate();
		await d.shareIfDue(true);
		expect([await c.rows("SELECT COUNT(*) FROM shared_games"), await c.rows("SELECT COUNT(*) FROM shared_games WHERE data = '{}'")]).toEqual([4, 0]);
	});
});

describe("games deleted and then imported again from a backup file", () => {
	/** Two games in an account, exported, deleted with "Reset statistics", and imported again. */
	async function restored(c: ReturnType<typeof cloud>) {
		const d = await device(c);
		const ids = (await save(d, 1, 2)).sort();
		await d.signUp("ada", PASSWORD);
		const file = parseBackup(JSON.stringify(makeBackup(await d.allSessions(), await d.allQuestions(), {}, "t")));
		if (!file.ok) throw new Error(file.error);
		const other = await device(c);
		await other.logIn("ada", PASSWORD);
		await d.clearHistory();
		await d.syncNow();
		await other.syncNow();
		expect(await other.games()).toEqual([]);
		await d.importBackup(file, false);
		return { d, other, ids };
	}

	it("are in the account again, on every device", async () => {
		const { d, other, ids } = await restored(cloud());
		await d.syncNow();
		await other.syncNow();
		expect(await other.games()).toEqual(ids);
		await d.logOut(true);
		await d.logIn("ada", PASSWORD);
		expect(await d.games()).toEqual(ids);
		// And they can be deleted again, everywhere.
		await d.deleteSession(ids[0]);
		await d.syncNow();
		await other.syncNow();
		expect([await d.games(), await other.games()]).toEqual([[ids[1]], [ids[1]]]);
	});

	it("are never removed by clearing the device while the account does not have them", async () => {
		const c = cloud();
		// A server from before it knew `back`.
		const send = c.fetch;
		c.fetch = (url, init) => send(url, { ...init, body: init.body && String(init.body).replaceAll('"back":true', '"other":true') });
		const { d, ids } = await restored(c);
		await d.syncNow();
		await d.syncNow();
		await expect(d.logOut(true)).rejects.toMatchObject({ code: "only_here" });
		expect(await d.games()).toEqual(ids);
		expect(d.status()!.username).toBe("ada");
		expect(await c.rows("SELECT bytes FROM users")).toBeLessThan(10_000); // asked once, not every time
	});

	it("do not stand in the way when the account never lost them", async () => {
		const d = await device(cloud());
		await save(d, 1, 2);
		await d.signUp("ada", PASSWORD);
		const file = { sessions: await d.allSessions(), questions: await d.allQuestions(), settings: {} };
		await d.clearHistory();
		await d.importBackup(file, false); // before the deletion was sent
		await d.logOut(true);
		await d.logIn("ada", PASSWORD);
		expect(await d.games()).toHaveLength(2);
	});
});
