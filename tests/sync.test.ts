// Two or more simulated devices against the real server code, with real encryption.
// The one rule that matters: no game is ever lost unless the user deleted it.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { localDatabase } from "../server/dev";
import { createWorker, type Env, MAX_ITEMS_A_DAY } from "../server/accounts";
import { ApiError, type Call } from "../src/account/api";
import { deriveKeys, type Keys, newDataKey, openItem, rewrapDataKey, sealItem, unwrapDataKey } from "../src/account/crypto";
import { freshState, type Game, type Local, type SharedSettings, sync, type SyncState } from "../src/account/sync";
import { seeded } from "../src/core/generate";
import { baseline, simulate } from "./sim";

/** Stands in for an app from before a kind of game was added: it cannot make sense of any that are not in `reads`. */
const old = vi.hoisted(() => ({ reads: null as string[] | null }));
vi.mock("../src/data/backup", async (original) => {
	const real = await original<typeof import("../src/data/backup")>();
	return { ...real, parseBackup: (text: string) => (old.reads && !old.reads.some((id) => text.includes(`"${id}"`)) ? { ok: false, error: "bad mode" } : real.parseBackup(text)) };
});

const game = (seed: number, count = 6): Game => {
	const r = simulate(baseline, { start: 1_750_000_000_000 + seed * 1e6, count, seed });
	return { session: r.session, questions: r.questions };
};

let keys: Keys;
let other: Keys;
beforeAll(async () => {
	[keys, other] = await Promise.all([deriveKeys("Ada", "correct horse"), deriveKeys("ada", "wrong horse")]);
});

async function cloud() {
	const env: Env = { DB: localDatabase(), ORIGINS: "" };
	const worker = createWorker(() => "MUKAPE");
	const net = { fail: (_path: string, _n: number) => false, after: false, calls: 0 };
	const call: Call = async <T>(path: string, body: unknown = {}, token?: string) => {
		const n = ++net.calls;
		if (!net.after && net.fail(path, n)) throw new ApiError("offline");
		const r = await worker.fetch(new Request(`https://x${path}`, { method: "POST", body: JSON.stringify(body), headers: token ? { Authorization: `Bearer ${token}` } : {} }), env);
		// The server did it, but the answer got lost on the way back.
		if (net.after && net.fail(path, n)) throw new ApiError("offline");
		const data = (await r.json()) as T & { error?: string };
		if (!r.ok) throw new ApiError(data.error!);
		return data;
	};
	const { key, wrapped } = await newDataKey(keys.wrap);
	const c = await call<{ token: string }>("/captcha");
	const { token } = await call<{ token: string }>("/signup", { username: "ada", auth: keys.auth, key: wrapped, captcha: { token: c.token, answer: "MUKAPE" } });
	return { env, call, key, wrapped, token, net };
}

type Cloud = Awaited<ReturnType<typeof cloud>>;

class Device implements Local {
	games = new Map<string, Game>();
	state: SyncState = freshState();
	shared: SharedSettings = { at: 0, values: {} };
	deleted: string[] = [];
	imported: string[] = [];
	crashOnSave = false;
	version = "1.0";
	/** Called between any two steps of a sync, for tests in which something else happens meanwhile. */
	meanwhile = () => {};
	private c: Cloud;
	constructor(c: Cloud) {
		this.c = c;
	}
	play(...gs: Game[]) {
		for (const g of gs) this.games.set(g.session.id, g);
	}
	erase(id: string) {
		if (this.games.delete(id)) this.deleted = [...new Set([...this.deleted, id])];
	}
	/** Import a deleted game from a backup file. */
	restore(g: Game) {
		if (!this.games.has(g.session.id)) this.imported.push(g.session.id);
		this.play(g);
		this.deleted = this.deleted.filter((id) => id !== g.session.id);
	}
	async sync() {
		const call: Call = async (...a) => {
			this.meanwhile();
			const r = await this.c.call(...a);
			this.meanwhile();
			return r as never;
		};
		return (await sync(structuredClone(this.state), this.c.key, this.c.token, this, call, this.version)).received;
	}
	names = () => [...this.games.keys()].sort();
	private step =
		<A extends unknown[], R>(f: (...a: A) => R) =>
		async (...a: A): Promise<R> => {
			this.meanwhile();
			const r = f(...a);
			await null;
			this.meanwhile();
			return r;
		};
	lists = this.step(() => ({ ids: [...this.games.keys()], deletions: [...this.deleted], restored: [...this.imported] }));
	load = this.step((ids: string[]) => ids.flatMap((id) => this.games.get(id) ?? []));
	add = this.step((gs: Game[]) => {
		const wanted = gs.filter((g) => !this.deleted.includes(g.session.id));
		this.play(...wanted);
		return wanted.map((g) => g.session.id);
	});
	remove = this.step((ids: string[]) => ids.filter((id) => !this.imported.includes(id) && this.games.delete(id)));
	bringBack = this.step((ids: string[]) => void (this.imported = [...new Set([...this.imported, ...ids.filter((id) => this.games.has(id))])]));
	settings = this.step(() => this.shared);
	applySettings = this.step((s: SharedSettings) => void (this.shared = s));
	deletionsDone = this.step((ids: string[]) => void (this.deleted = this.deleted.filter((x) => !ids.includes(x))));
	restoredDone = this.step((ids: string[]) => void (this.imported = this.imported.filter((x) => !ids.includes(x))));
	saveState = this.step((s: SyncState) => {
		if (this.crashOnSave) throw new Error("app closed");
		this.state = structuredClone(s);
	});
}

describe("encryption", () => {
	it("same name and password give the same keys on any device; anything else does not", async () => {
		const again = await deriveKeys(" ADA ", "correct horse");
		expect(again.auth).toBe(keys.auth);
		expect(other.auth).not.toBe(keys.auth);
		expect((await deriveKeys("bob", "correct horse")).auth).not.toBe(keys.auth);
		const { key, wrapped } = await newDataKey(keys.wrap);
		const sealed = await sealItem(key, "g1", { hello: "world" });
		expect(await openItem(await unwrapDataKey(again.wrap, wrapped), "g1", sealed)).toEqual({ hello: "world" });
		await expect(unwrapDataKey(other.wrap, wrapped)).rejects.toThrow();
		// Moved to another id or altered by a byte: refused.
		await expect(openItem(key, "g2", sealed)).rejects.toThrow();
		await expect(openItem(key, "g1", (sealed[30] === "A" ? sealed.slice(0, 30) + "B" : sealed.slice(0, 30) + "A") + sealed.slice(31))).rejects.toThrow();
	});

	it("a new password opens the same games and the old one stops working", async () => {
		const { key, wrapped } = await newDataKey(keys.wrap);
		const sealed = await sealItem(key, "g", 1);
		const next = await rewrapDataKey(keys.wrap, other.wrap, wrapped);
		expect(await openItem(await unwrapDataKey(other.wrap, next), "g", sealed)).toBe(1);
		await expect(unwrapDataKey(keys.wrap, next)).rejects.toThrow();
	});

	it("the server never holds anything readable", async () => {
		const c = await cloud();
		const a = new Device(c);
		a.play(game(1));
		a.shared = { at: 5, values: { daysPerWeek: 3 } };
		await a.sync();
		const all = JSON.stringify([(await c.env.DB.prepare("SELECT * FROM items").all()).results, (await c.env.DB.prepare("SELECT * FROM users").all()).results]);
		for (const secret of ["Normal", "daysPerWeek", "score", "correct horse", keys.auth]) expect(all).not.toContain(secret);
		expect(all).toContain("ada");
	});
});

describe("syncing devices", () => {
	it("a new device gets everything, and both keep up afterwards", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		a.play(...Array.from({ length: 95 }, (_, i) => game(i)));
		expect(await a.sync()).toBe(false);
		expect(await b.sync()).toBe(true);
		expect(b.names()).toEqual(a.names());
		expect(b.games.get(a.names()[0])).toEqual(a.games.get(a.names()[0]));
		b.play(game(200));
		await b.sync();
		expect(await a.sync()).toBe(true);
		expect(a.names()).toEqual(b.names());
		// Nothing new: one small request, nothing sent.
		const before = c.net.calls;
		expect(await a.sync()).toBe(false);
		expect(c.net.calls - before).toBe(1);
	});

	it("joins two devices that both had games before", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		a.play(game(1), game(2));
		b.play(game(3));
		await a.sync();
		await b.sync();
		await a.sync();
		expect(a.names()).toHaveLength(3);
		expect(b.names()).toEqual(a.names());
	});

	it("a deletion reaches every device and stays deleted", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		const doomed = game(1);
		a.play(doomed, game(2));
		await a.sync();
		await b.sync();
		const id = doomed.session.id;
		a.erase(id);
		await a.sync();
		b.play(game(3));
		await b.sync();
		await a.sync();
		expect(a.names()).not.toContain(id);
		expect(b.names()).toEqual(a.names());
		// A third device that still had its own copy does not bring it back.
		const old = new Device(c);
		old.play(doomed);
		await old.sync();
		expect(old.names()).toEqual(a.names());
		// Importing it from a backup file does, also on a device that logs in only afterwards.
		const importer = new Device(c);
		importer.restore(doomed);
		await importer.sync();
		await a.sync();
		expect([a.names(), importer.names()]).toEqual([expect.arrayContaining([id]), a.names()]);
	});

	it("a game deleted right after an upload whose answer got lost stays deleted", async () => {
		const c = await cloud();
		const a = new Device(c);
		a.play(game(1));
		c.net.after = true;
		c.net.fail = (_, n) => n === c.net.calls && c.net.calls % 2 === 0; // the upload arrives, its answer does not
		await a.sync().catch(() => {});
		c.net.fail = () => false;
		expect((await c.env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE blob IS NOT NULL").first<{ n: number }>())!.n).toBe(1);
		expect(a.state.known).toEqual([]);
		a.erase(a.names()[0]);
		await a.sync();
		await a.sync();
		expect(a.names()).toEqual([]);
	});

	it("deleting the only game deletes it everywhere", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		a.play(game(1));
		await a.sync();
		await b.sync();
		a.erase(a.names()[0]);
		await a.sync();
		await b.sync();
		expect([a.names(), b.names()]).toEqual([[], []]);
	});

	it("storage cleared by the phone is refilled, never treated as a deletion", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		a.play(game(1), game(2), game(3));
		await a.sync();
		const all = a.names();
		a.games.delete(all[1]); // one lost
		await a.sync();
		expect(a.names()).toEqual(all);
		a.games.clear(); // all lost
		await a.sync();
		await b.sync();
		expect(a.names()).toEqual(all);
		expect(b.names()).toEqual(all);
	});

	it("the newest settings win everywhere", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		a.shared = { at: 10, values: { daysPerWeek: 3 } };
		await a.sync();
		await b.sync();
		expect(b.shared.values).toEqual({ daysPerWeek: 3 });
		b.shared = { at: 30, values: { daysPerWeek: 6 } };
		a.shared = { at: 20, values: { daysPerWeek: 2 } };
		await b.sync();
		await a.sync();
		await b.sync();
		expect([a.shared, b.shared]).toEqual([b.shared, { at: 30, values: { daysPerWeek: 6 } }]);
	});

	it("two devices that send their settings at the same moment end up with the newer ones", async () => {
		const c = await cloud();
		const b = new Device(c);
		// b's whole sync falls between a's fetching and a's sending, so a's older settings land on top.
		let first = true;
		const call: Call = async (path, body, token) => {
			if (first && (body as { push?: unknown }).push) {
				first = false;
				await b.sync();
			}
			return c.call(path, body, token);
		};
		const a = new Device({ ...c, call });
		a.shared = { at: 20, values: { daysPerWeek: 2 } };
		b.shared = { at: 30, values: { daysPerWeek: 6 } };
		await a.sync();
		await b.sync();
		await b.sync();
		await a.sync();
		expect([a.shared.at, b.shared.at]).toEqual([30, 30]);
	});

	it("games from a newer version of the app appear once this device is updated too", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		const [plain, daily] = [game(1), game(2)];
		a.play(plain, daily);
		await a.sync();
		old.reads = [plain.session.id];
		await b.sync();
		await b.sync();
		expect(b.names()).toEqual([plain.session.id]);
		old.reads = null;
		b.version = "1.1";
		await b.sync();
		expect(b.names()).toEqual(a.names());
		// Only once, and only after an update.
		const before = c.net.calls;
		await b.sync();
		b.version = "1.2";
		await b.sync();
		expect([c.net.calls - before, b.state.cursor]).toEqual([2, 2]);
	});

	it("sends any number of long games", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		const long = game(1, 1000);
		a.play(...Array.from({ length: 40 }, (_, n) => ({ session: { ...long.session, id: `long${n}` }, questions: long.questions.map((q) => ({ ...q, id: `long${n}:${q.idx}`, sessionId: `long${n}` })) })));
		await a.sync();
		await b.sync();
		expect(b.names()).toEqual(a.names());
	});

	it("a first upload that is over the day's limit carries on the next day, without losing or repeating anything", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const c = await cloud();
			const [a, b] = [new Device(c), new Device(c)];
			const one = game(1, 1);
			a.play(game(2, 1));
			await a.sync();
			// As if it had sent most of the day's games already.
			await c.env.DB.prepare("UPDATE hits SET n = ? WHERE k LIKE 'items|%'").bind(MAX_ITEMS_A_DAY - 200).run();
			const [now, total] = [201, 251];
			a.play(...Array.from({ length: total - 1 }, (_, n) => ({ session: { ...one.session, id: `g${n}` }, questions: one.questions.map((q) => ({ ...q, id: `g${n}:0`, sessionId: `g${n}` })) })));
			await expect(a.sync()).rejects.toMatchObject({ code: "enough_today" });
			await expect(a.sync()).rejects.toMatchObject({ code: "enough_today" }); // a little later
			expect([a.games.size, a.state.known.length]).toEqual([total, now]);
			await b.sync(); // fetching has no such limit
			expect(b.games.size).toBe(now);
			vi.setSystemTime(Date.now() + 86_400_000);
			await a.sync();
			await b.sync();
			expect(b.games.size).toBe(total);
			expect((await c.env.DB.prepare("SELECT seq FROM users").first<{ seq: number }>())!.seq).toBe(total); // each was sent once
		} finally {
			vi.useRealTimers();
		}
	});

	it("one game that is too long for the server does not hold up the rest, and is not taken for synced", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		a.play(game(1, 4500), game(2), game(3)); // an hour at 75 a minute
		await expect(a.sync()).rejects.toMatchObject({ code: "too_long" });
		await b.sync();
		expect(b.names()).toEqual([...a.games.values()].filter((g) => g.questions.length < 4500).map((g) => g.session.id).sort());
	});

	it("skips a damaged item and still delivers the rest", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		a.play(game(1), game(2));
		await a.sync();
		const bad = a.names()[0];
		await c.env.DB.prepare("UPDATE items SET blob = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' WHERE id = ?").bind(bad).run();
		await b.sync();
		expect(b.names()).toEqual([a.names()[1]]);
		b.play(game(3));
		await b.sync();
		await a.sync();
		expect(a.names()).toHaveLength(3); // the good copy on the first device is untouched
	});

	it("survives closing the app at the worst moment", async () => {
		const c = await cloud();
		const [a, b] = [new Device(c), new Device(c)];
		a.play(game(1), game(2));
		await a.sync();
		b.crashOnSave = true; // games stored, but the note about them is not
		await expect(b.sync()).rejects.toThrow("app closed");
		b.crashOnSave = false;
		await b.sync();
		await a.sync();
		expect(a.names()).toHaveLength(2);
		expect(b.names()).toEqual(a.names());
	});

	it("a game imported from a backup file at any moment of a sync is never lost", async () => {
		const g = game(1);
		const id = g.session.id;
		for (const pending of [true, false]) {
			// `pending`: deleted before the sync, which is about to pass that on. Otherwise deleted and imported in one go.
			let moments = 0;
			for (let at = 0; ; at++) {
				const c = await cloud();
				const [a, b] = [new Device(c), new Device(c)];
				a.play(g, game(2));
				await a.sync();
				await b.sync();
				if (pending) a.erase(id);
				let now = 0;
				a.meanwhile = () => {
					if (now++ !== at) return;
					a.erase(id);
					a.restore(g);
				};
				await a.sync();
				a.meanwhile = () => {};
				if (now <= at) break;
				moments++;
				for (const d of [a, b, a, b]) await d.sync();
				expect([a.games.has(id), b.games.has(id)], `moment ${at}`).toEqual([true, true]);
			}
			expect(moments).toBeGreaterThan(10);
		}
	});

	it("asks a server that could not take imported games back again after an update, and not before", async () => {
		const c = await cloud();
		const real = c.call;
		const sent: number[] = [];
		let takesBack = false;
		c.call = (path, body, token) => {
			const { push } = body as { push?: { back?: true }[] };
			if (push) sent.push(push.length);
			return real(path, takesBack ? body : JSON.parse(JSON.stringify(body).replaceAll('"back":true', '"other":true')), token);
		};
		const [a, b] = [new Device(c), new Device(c)];
		const g = game(1);
		a.play(g);
		await a.sync();
		await b.sync();
		a.erase(g.session.id);
		await a.sync();
		await b.sync();
		a.restore(g);
		sent.length = 0;
		for (let i = 0; i < 3; i++) await a.sync();
		expect([sent, a.names(), a.imported]).toEqual([[1], [g.session.id], [g.session.id]]);
		takesBack = true;
		a.version = "1.1";
		await a.sync();
		await b.sync();
		expect([a.imported, b.names()]).toEqual([[], [g.session.id]]);
	});

	it("never loses or invents a game over hundreds of random steps: bad connection, crashes, two tabs, imports, and changes in the middle of a sync", async () => {
		let [back, midway] = [0, 0];
		for (const seed of [1, 2, 3, 4, 5, 6]) {
			const c = await cloud();
			const rng = seeded(seed);
			const devices = [new Device(c), new Device(c), new Device(c)];
			const alive = new Set<string>();
			const all = new Map<string, Game>();
			let next = seed * 1000;
			const play = (d: Device) => {
				const g = game(next++, 2);
				d.play(g);
				alive.add(g.session.id);
				all.set(g.session.id, g);
			};
			const erase = (d: Device) => {
				const id = d.names()[Math.floor(rng() * d.games.size)];
				// If another device does not know yet that its import arrived, it would bring the game back once more.
				if (!id || devices.some((x) => x !== d && x.imported.includes(id))) return;
				d.erase(id);
				alive.delete(id);
			};
			const restore = (d: Device) => {
				// One deleted earlier, on a device that knows it was, unless another device still has to pass that on.
				const some = [...all.values()].filter((g) => !alive.has(g.session.id) && !d.games.has(g.session.id) && devices.every((x) => x === d || !x.deleted.includes(g.session.id)));
				if (!some.length) return;
				const g = some[Math.floor(rng() * some.length)];
				d.restore(g);
				alive.add(g.session.id);
				back++;
			};
			const act = (d: Device) => [play, play, erase, restore][Math.floor(rng() * 4)](d);
			for (let step = 0; step < 120; step++) {
				const d = devices[Math.floor(rng() * 3)];
				if (rng() < 0.45) {
					act(d);
					continue;
				}
				c.net.after = rng() < 0.5;
				c.net.fail = () => rng() < 0.25;
				d.meanwhile = () => {
					if (rng() < 0.03) throw new Error("app closed");
					if (rng() < 0.03 && ++midway) act(d);
				};
				await Promise.all([d.sync().catch(() => {}), rng() < 0.3 && d.sync().catch(() => {})]);
				d.meanwhile = () => {};
			}
			c.net.fail = () => false;
			for (let i = 0; i < 3; i++) for (const d of devices) await d.sync();
			for (const d of devices) expect(d.names(), `seed ${seed}`).toEqual([...alive].sort());
			expect(devices.flatMap((d) => d.imported.filter((id) => d.games.has(id)))).toEqual([]);
		}
		expect(back).toBeGreaterThan(20);
		expect(midway).toBeGreaterThan(50);
	}, 30_000);
});
