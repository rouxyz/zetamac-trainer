// What the account and data code does on a whole device (tests/device.ts), where the
// order of things matters: closing the app half way, lost answers, two tabs, offline.
// Merging games between devices is tested in sync.test.ts.

import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBackup, parseBackup } from "../src/data/backup";
import { message } from "../src/account/api";
import { cloud, device, lost, olderCloud } from "./device";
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
		expect(await a.recoverDrafts()).toBe(false);
		expect((await a.allSessions())[0]).toMatchObject({ score: g.session.score, interrupted: false });
		expect(await a.kvGet("draft")).toBeUndefined();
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

	it("a tab that has not heard of the log-out does not clear games played since", async () => {
		for (const offline of [false, true]) {
			const c = cloud();
			const tab1 = await device(c);
			await tab1.signUp("ada", PASSWORD);
			const tab2 = await device(c, tab1.disk);
			await tab2.logOut(false);
			const since = await save(tab2, 7); // played on without an account
			if (offline) c.net.before = lost;
			await expect(tab1.logOut(true)).rejects.toMatchObject({ code: "logged_out" });
			expect(await tab2.games()).toEqual(since);
		}
	});

	it("clears a device only of games that the account has said it has", async () => {
		const c = cloud();
		const tab1 = await device(c);
		await tab1.signUp("ada", PASSWORD);
		const tab2 = await device(c, tab1.disk);
		await save(tab1, 1);
		let late: string[] = [];
		c.net.after = async (path) => {
			// Finished in the other tab while this one's last request is on its way.
			if (path === "/sync" && (await c.rows("SELECT COUNT(*) FROM items WHERE id <> 'settings'")) === 1 && !late.length) late = await save(tab2, 2);
		};
		await expect(tab1.logOut(true)).rejects.toMatchObject({ code: "not_sent" });
		expect(await tab2.games()).toEqual(expect.arrayContaining(late));
		await tab1.logOut(true); // a moment later
		expect(await tab2.kvAll()).not.toHaveProperty("account");
		await tab1.logIn("ada", PASSWORD);
		expect(await tab1.games()).toHaveLength(2);
	});

	it("leaves no unfinished game to the next person", async () => {
		const c = cloud();
		await (await device(c)).signUp("bob", PASSWORD);
		const g = played(1, 10);
		const draft = { session: g.session, records: g.questions };
		const leave = {
			"log out and clear": (d: Awaited<ReturnType<typeof device>>) => d.logOut(true),
			"reset the app": (d: Awaited<ReturnType<typeof device>>) => d.resetApp(),
			"someone else logs in": (d: Awaited<ReturnType<typeof device>>) => d.logOut(false).then(() => d.logIn("bob", PASSWORD, true)),
			"someone else signs up": (d: Awaited<ReturnType<typeof device>>) => d.logOut(false).then(() => d.signUp("cleo", PASSWORD, true)),
		};
		for (const [n, [how, act]] of Object.entries(leave).entries()) {
			const d = await device(c);
			await d.signUp(`ada${n}`, PASSWORD);
			await d.kvSet("draft", draft);
			await d.kvSet("draft:another", draft);
			await act(d);
			expect(Object.keys(await d.kvAll()).filter((k) => k.startsWith("draft")), how).toEqual([]);
		}
	});

	/** Two tabs of the same account, with enough games to share something. */
	async function twoTabs(c: ReturnType<typeof cloud>) {
		const tab1 = await device(c);
		for (const n of [1, 2]) {
			const g = played(n, 60);
			await tab1.saveSession(g.session, g.questions);
		}
		await tab1.signUp("ada", PASSWORD);
		return { tab1, tab2: await device(c, tab1.disk) };
	}
	/** What was shared belongs to the account and can be deleted from there, but the device has forgotten it. */
	async function sharingLeft(c: ReturnType<typeof cloud>, d: Awaited<ReturnType<typeof device>>) {
		expect((await d.storedSettings()).values).toMatchObject({ shareStats: false, shareFull: false, shareId: "" });
		expect(await c.rows("SELECT COUNT(*) FROM stats")).toBe(1);
		const other = await device(c);
		await other.logIn("ada", PASSWORD);
		expect(other.shareLevel()).toBe("averages");
		await other.setShareLevel("off");
		expect(await c.rows("SELECT COUNT(*) FROM stats")).toBe(0);
	}

	it("the next person starts with sharing off, also if it was switched on in another tab", async () => {
		const c = cloud();
		const { tab1, tab2 } = await twoTabs(c);
		await tab1.setShareLevel("averages");
		await tab2.logOut(true);
		await sharingLeft(c, tab2);
	});

	it("does not clear the device while the account has not heard that sharing was switched on", async () => {
		const c = cloud();
		const { tab1, tab2 } = await twoTabs(c);
		await save(tab1, 3);
		let n = 0;
		c.net.after = async (path) => {
			// In the first tab, while the second one's last request is on its way.
			if (path === "/sync" && ++n === 2) await tab1.setShareLevel("averages");
		};
		// Refused, or nobody could delete it any more. On a busy computer a sync of the first tab can shift the count,
		// and then the setting goes along in time. Either way the account must know before anything is cleared.
		const refused = await tab2.logOut(true).then(() => false, (e) => e.code === "not_sent" || Promise.reject(e));
		if (refused) await tab2.logOut(true);
		await sharingLeft(c, tab2);
	});

	it("a tab left behind by a log-out does not delete what the account shares", async () => {
		const c = cloud();
		const tab1 = await device(c);
		for (const n of [1, 2]) {
			const g = played(n, 60);
			await tab1.saveSession(g.session, g.questions);
		}
		await tab1.signUp("ada", PASSWORD);
		await tab1.setShareLevel("everything");
		await tab1.syncNow();
		const tab2 = await device(c, tab1.disk);
		await tab1.logOut(true);
		await tab2.kvSet("sharedOn", `${tab2.store.settings.shareId}|yesterday`);
		await tab2.syncNow();
		await tab2.shareIfDue(); // after whatever the sync has started
		expect(await c.rows("SELECT COUNT(*) FROM shared_games")).toBe(2);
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

	it("are sent as they are stored, not as another tab remembers them", async () => {
		const c = cloud();
		const tab1 = await device(c);
		await tab1.signUp("ada", PASSWORD);
		const tab2 = await device(c, tab1.disk);
		tab1.store.settings.daysPerWeek = 2;
		await tab1.saveSettings();
		await tab2.syncNow();
		tab2.store.settings.paceBar = false; // on a page that still shows the old days
		await tab2.saveSettings();
		await tab1.syncNow();
		const other = await device(c);
		await other.logIn("ada", PASSWORD);
		expect(other.store.settings).toMatchObject({ daysPerWeek: 2, paceBar: false });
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
		expect(message(d.status()!.error)).toMatch(/today.*tomorrow/);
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

describe("an account or a day with no room left", () => {
	for (const [what, sql, code] of [
		["account", "UPDATE users SET bytes = 40000000", "account_full"],
		["day", "UPDATE hits SET n = 4000 WHERE k LIKE 'items|%'", "enough_today"],
	] as const)
		it(`still passes deletions on while games have to wait: ${what}`, async () => {
			const c = cloud();
			const d = await device(c);
			await d.signUp("ada", PASSWORD);
			const ids = await save(d, 1, 2);
			await d.syncNow();
			const other = await device(c);
			await other.logIn("ada", PASSWORD);
			await c.env.DB.prepare(sql).run();
			await d.deleteSession(ids[0]);
			const [waiting] = await save(d, 3);
			d.store.settings.countMe = false;
			await d.saveSettings();
			await d.syncNow();
			expect(d.status()!.error).toMatchObject({ code });
			expect(await d.games()).toEqual([ids[1], waiting].sort());
			await other.syncNow();
			expect(await other.games()).toEqual([ids[1]]);
			expect(other.store.settings.countMe).toBe(what === "day"); // settings only take the place of older ones
		});
});

describe("updating from version 1.7.2", () => {
	/**
	 * A device exactly as 1.7.2 leaves it. That version kept no list of imported games and took them
	 * for sent, although the server ignored them. Games: 1 and 2 synced, 3 deleted, 4 and 5 deleted and
	 * then imported again, 6 not sent yet, 7 deleted but not sent yet.
	 */
	async function before(c: ReturnType<typeof cloud>) {
		const d = await device(c);
		await d.signUp("ada", PASSWORD);
		const ids = await save(d, 1, 2, 3, 4, 5, 7);
		d.store.settings.daysPerWeek = 3;
		await d.saveSettings();
		await d.syncNow();
		const again = ids.slice(3, 5);
		const file = [(await d.allSessions()).filter((s) => again.includes(s.id)), (await d.allQuestions()).filter((q) => again.includes(q.sessionId))] as const;
		for (const id of ids.slice(2, 5)) await d.deleteSession(id);
		await d.syncNow();
		await d.bulkPut(...file, null, false);
		const { sync, ...rest } = (await d.kvGet<{ sync: { cursor: number; known: string[]; settingsAt: number } }>("account"))!;
		await d.kvSet("account", { ...rest, sync: { cursor: sync.cursor, known: [...sync.known, ...again], settingsAt: sync.settingsAt } });
		await d.kvDelete("restored");
		await d.deleteSession(ids[5]);
		const [unsent] = await save(d, 6);
		return { disk: d.disk, here: [ids[0], ids[1], ...again, unsent].sort(), again };
	}

	it("keeps every game and setting, and sends imported games to the account", async () => {
		const c = cloud();
		const { disk, here } = await before(c);
		const d = await device(c, disk);
		await d.syncNow();
		expect(d.status()!.error).toBe(null);
		expect([await d.games(), d.store.settings.daysPerWeek]).toEqual([here, 3]);
		const other = await device(c);
		await other.logIn("ada", PASSWORD);
		expect([await other.games(), other.store.settings.daysPerWeek]).toEqual([here, 3]);
		await d.logOut(true);
		await d.logIn("ada", PASSWORD);
		expect(await d.games()).toEqual(here);
	});

	it("does not take games for synced that only an earlier account of the same name had", async () => {
		const c = cloud();
		const { disk, here, again } = await before(c);
		const d = await device(c, disk);
		const a = (await d.kvGet<{ sync: { cursor: number; known: string[]; settingsAt: number } }>("account"))!;
		// The account was deleted and made again on another device. 1.7.2 then carried on from its old place after logging in.
		await c.env.DB.prepare("DELETE FROM items").run();
		await c.env.DB.prepare("UPDATE users SET seq = 0, bytes = 0").run();
		expect(a.sync.known).toEqual(expect.arrayContaining(again));
		await d.syncNow();
		expect(await c.rows("SELECT COUNT(*) FROM items WHERE blob IS NOT NULL AND id <> 'settings'")).toBe(here.length);
		await d.logOut(true);
		await d.logIn("ada", PASSWORD);
		expect(await d.games()).toEqual(here);
	});

	it("keeps them on the device if the server is still the old one", async () => {
		const c = olderCloud();
		const { disk, here, again } = await before(c);
		const d = await device(c, disk);
		await d.syncNow();
		await d.syncNow();
		expect(await d.games()).toEqual(here);
		await expect(d.logOut(true)).rejects.toMatchObject({ code: "only_here" });
		expect(await d.games()).toEqual(here);
		const other = await device(c);
		await other.logIn("ada", PASSWORD);
		expect(await other.games()).toEqual(here.filter((id) => !again.includes(id)));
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
		const c = olderCloud();
		const { d, ids } = await restored(c);
		await d.syncNow();
		await d.syncNow();
		await expect(d.logOut(true)).rejects.toMatchObject({ code: "only_here" });
		expect(await d.games()).toEqual(ids);
		expect(d.status()!.username).toBe("ada");
		expect(await c.rows("SELECT bytes FROM users")).toBeLessThan(10_000); // asked once, not every time
	});

	it("can be deleted for good, and the device cleared, although the account also holds something unreadable", async () => {
		const c = cloud();
		const a = await device(c);
		await a.signUp("ada", PASSWORD);
		const [bad, x, y] = await save(a, 1, 2, 3);
		await a.syncNow();
		await c.env.DB.prepare("UPDATE items SET blob = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' WHERE id = ?").bind(bad).run();
		const b = await device(c);
		await b.logIn("ada", PASSWORD);
		const file = { sessions: await b.allSessions(), questions: await b.allQuestions(), settings: {} };
		await b.clearHistory();
		await b.importBackup(file, false); // before the deletion was sent
		await b.syncNow();
		await a.deleteSession(x);
		await a.syncNow();
		await b.syncNow();
		expect(await b.games()).toEqual([y]);
		await b.logOut(true);
		expect(await b.games()).toEqual([]);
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
