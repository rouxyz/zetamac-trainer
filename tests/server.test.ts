import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seeded } from "../src/core/generate";
import { captchaSvg, captchaWord } from "../server/captcha";
import { localDatabase } from "../server/dev";
import { createWorker, type Env, MAX_COUNTED_A_DAY, MAX_ITEMS_A_DAY, MAX_PUSH } from "../server/accounts";
import { type Mark, markFor } from "../src/account/count";

const SITE = "https://example.test";
const key = (n: number) => n.toString(16).padStart(64, "0");

function server(over: Partial<Env> = {}) {
	const env: Env = { DB: localDatabase(), ORIGINS: SITE, ...over };
	const worker = createWorker(() => "MUKAPE");
	const post = async (path: string, body: unknown = {}, o: { token?: string; ip?: string; origin?: string } = {}) => {
		const r = await worker.fetch(
			new Request(`https://api.test${path}`, { method: "POST", body: JSON.stringify(body), headers: { Origin: o.origin ?? SITE, "CF-Connecting-IP": o.ip ?? "1.1.1.1", ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) } }),
			env,
		);
		return { status: r.status, data: (await r.json()) as Record<string, any>, headers: r.headers };
	};
	const captcha = async (answer = "mukape", ip?: string) => ({ token: (await post("/captcha", {}, { ip })).data.token as string, answer });
	const signup = async (username: string, auth = key(1), ip?: string) => post("/signup", { username, auth, key: "d3JhcHBlZA==", captcha: await captcha("mukape", ip) }, { ip });
	/** What Cloudflare runs once a day (wrangler.toml). */
	const daily = () => worker.scheduled(undefined, env);
	return { post, captcha, signup, daily, env };
}

describe("captcha", () => {
	it("makes a word-like code and a picture that does not contain it as text", () => {
		for (let i = 0; i < 50; i++) {
			const w = captchaWord();
			expect(w).toMatch(/^([CHJKLMNPTWXY][AEU]){3}$/);
			const svg = captchaSvg(w);
			expect(svg).toMatch(/^<svg [^>]+><path d="[ML0-9. -]+" [^>]+\/><\/svg>$/);
			expect(captchaSvg(w)).not.toBe(svg);
		}
	});

	it("lets each picture be tried once, right or wrong, and forgives case and spaces", async () => {
		const s = server();
		const good = await s.captcha(" Mu Kape ");
		const make = (username: string, captcha: unknown) => s.post("/signup", { username, auth: key(1), key: "AA==", captcha });
		expect((await make("ada", good)).status).toBe(200);
		expect((await make("bob", good)).data.error).toBe("captcha");
		const c = await s.captcha("WRONGS");
		expect((await make("bob", c)).data.error).toBe("captcha");
		expect((await make("bob", { ...c, answer: "MUKAPE" })).data.error).toBe("captcha");
		for (const bad of [undefined, {}, { token: "x", answer: "MUKAPE" }, { token: `9999999999999.${"a".repeat(24)}.${"b".repeat(64)}`, answer: "MUKAPE" }]) expect((await make("bob", bad)).data.error).toBe("captcha");
	});
});

describe("accounts", () => {
	it("keeps usernames unique whatever the capitals, and rejects odd ones", async () => {
		const s = server();
		expect((await s.signup("Ada_1")).data.username).toBe("ada_1");
		expect((await s.signup("ADA_1", key(2))).data.error).toBe("taken");
		for (const u of ["ab", "a b c", "x".repeat(21), "naïve", "", null]) expect((await s.signup(u as string)).data.error).toBe("bad_username");
	});

	it("logs in only with the right key, and answers the same for a wrong name", async () => {
		const s = server();
		await s.signup("ada");
		const ok = await s.post("/login", { username: "ADA", auth: key(1) });
		expect(ok.data).toMatchObject({ username: "ada", key: "d3JhcHBlZA==" });
		expect(ok.data.token).toMatch(/^[0-9a-f]{64}$/);
		const wrong = await s.post("/login", { username: "ada", auth: key(2) });
		const nobody = await s.post("/login", { username: "nobody", auth: key(2) });
		expect([wrong.status, wrong.data]).toEqual([nobody.status, nobody.data]);
		expect(wrong.data.error).toBe("wrong_login");
	});

	it("slows down password guessing, without locking the owner out elsewhere", async () => {
		const s = server();
		await s.signup("ada");
		const codes: string[] = [];
		for (let i = 0; i < 17; i++) codes.push((await s.post("/login", { username: "ada", auth: key(9) }, { ip: "6.6.6.6" })).data.error);
		expect(codes[14]).toBe("wrong_login");
		expect(codes[15]).toBe("slow_down");
		expect((await s.post("/login", { username: "ada", auth: key(1) }, { ip: "2.2.2.2" })).status).toBe(200);
	});

	it("counts one IPv6 connection as one address, however many it uses", async () => {
		const s = server();
		await s.signup("ada");
		const guess = async (ip: string) => (await s.post("/login", { username: "ada", auth: key(9) }, { ip })).data.error;
		const same = ["2a02:c7c:1234:5600::1", "2A02:0c7c:1234:5600:a:b:c:d", "2a02:c7c:1234:5600:ffff::"];
		for (let i = 0; i < 15; i++) expect(await guess(same[i % 3])).toBe("wrong_login");
		for (const ip of [...same, "2a02:c7c:1234:5600:1234:5678:9abc:def0"]) expect(await guess(ip)).toBe("slow_down");
		for (const ip of ["2a02:c7c:1234:5601::1", "2a02:c7c::5600:0:0:1", "81.2.69.1", "81.2.69.2"]) expect(await guess(ip)).toBe("wrong_login");
	});

	it("stores neither tokens nor log-in keys as sent", async () => {
		const s = server();
		const { token } = (await s.signup("ada", key(123456))).data;
		const rows = JSON.stringify([(await s.env.DB.prepare("SELECT * FROM users").all()).results, (await s.env.DB.prepare("SELECT * FROM tokens").all()).results]);
		expect(rows).not.toContain(token);
		expect(rows).not.toContain(key(123456));
		expect(JSON.stringify((await s.env.DB.prepare("SELECT * FROM hits").all()).results)).not.toContain("1.1.1.1");
	});

	it("changing the password logs other devices out; log-out and deletion work", async () => {
		const s = server();
		const a = (await s.signup("ada")).data.token;
		const b = (await s.post("/login", { username: "ada", auth: key(1) })).data.token;
		expect((await s.post("/password", { auth: key(5), newAuth: key(2), newKey: "BB==" }, { token: a })).data.error).toBe("wrong_password");
		expect((await s.post("/password", { auth: key(1), newAuth: key(2), newKey: "BB==" }, { token: a })).status).toBe(200);
		expect((await s.post("/sync", {}, { token: b })).data.error).toBe("logged_out");
		expect((await s.post("/sync", {}, { token: a })).status).toBe(200);
		expect((await s.post("/login", { username: "ada", auth: key(1) })).data.error).toBe("wrong_login");
		const c = (await s.post("/login", { username: "ada", auth: key(2) })).data;
		expect(c.key).toBe("BB==");
		await s.post("/logout", {}, { token: c.token });
		expect((await s.post("/sync", {}, { token: c.token })).data.error).toBe("logged_out");
		await s.post("/sync", { push: [{ id: "g", blob: "AAAA" }] }, { token: a });
		expect((await s.post("/delete", { auth: key(1) }, { token: a })).data.error).toBe("wrong_password");
		expect((await s.post("/delete", { auth: key(2) }, { token: a })).status).toBe(200);
		expect((await s.env.DB.prepare("SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM items) + (SELECT COUNT(*) FROM tokens) AS n").first<{ n: number }>())!.n).toBe(0);
		expect((await s.signup("ada")).status).toBe(200);
	});

	it("leaves no trace of a deleted account, and never keeps what is typed as a username", async () => {
		const s = server();
		const { token } = (await s.signup("ada_lovelace")).data;
		await s.post("/sync", { push: [{ id: "g", blob: "AAAA" }] }, { token });
		await s.post("/login", { username: "ada_lovelace", auth: key(1) });
		await s.post("/login", { username: "my-real-password", auth: key(1) }, { ip: "2.2.2.2" });
		await s.post("/delete", { auth: key(1) }, { token });
		const left: string[] = [];
		for (const { name } of (await s.env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()).results)
			if (name !== "meta") left.push(...(await s.env.DB.prepare(`SELECT * FROM ${name}`).all()).results.map((r) => JSON.stringify(r)));
		expect(left.filter((r) => /ada_lovelace|my-real-password/.test(r))).toEqual([]);
		// Only what limits attempts per address, and the other name's two.
		expect(left.map((r) => /"k":"([a-z-]+)/.exec(r)?.[1]).sort()).toEqual(["captcha", "items-from", "login", "login", "login", "login", "signup", "tries", "used"]);
	});

	it("works when the very first requests arrive together", async () => {
		const s = server();
		const rs = await Promise.all(Array.from({ length: 8 }, () => s.captcha()));
		expect(rs.every((r) => /^\d{13}\./.test(r.token))).toBe(true);
		// All were signed with the same secret, so any of them can be used.
		expect((await s.post("/signup", { username: "ada", auth: key(1), key: "AA==", captcha: rs[0] })).status).toBe(200);
		expect((await s.post("/signup", { username: "bob", auth: key(1), key: "AA==", captcha: rs[7] })).status).toBe(200);
	});

	it("lets a class sign up from one address in a day, but not make accounts without end", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 5, 1, 0, 0, 1) });
		try {
			const s = server();
			const made: string[] = [];
			for (let n = 0; n < 35; n++) made.push((await s.signup(`pupil${n}`)).data.error);
			expect(made.filter(Boolean)).toEqual([]);
			for (let h = 1; h < 24; h++) {
				vi.setSystemTime(Date.UTC(2026, 5, 1, h, 0, 1));
				for (let n = 0; n < 20; n++) made.push((await s.signup(`more${h}-${n}`)).data.error);
			}
			expect(made.filter((e) => !e).length).toBeLessThanOrEqual(50);
			expect(made.at(-1)).toBe("full");
			expect((await s.signup("ada", key(1), "2.2.2.2")).status).toBe(200);
		} finally {
			vi.useRealTimers();
		}
	}, 30_000);

	it("lets nobody at the same address stand in the way of deleting an account", async () => {
		const s = server();
		const { token } = (await s.signup("ada")).data;
		const others: string[] = [];
		for (let n = 0; n < 12; n++) others.push((await s.signup(`user${n}`)).data.token);
		for (const path of ["/password", "/delete"]) for (const other of others) for (let i = 0; i < 11; i++) await s.post(path, { auth: key(9), newAuth: key(1), newKey: "BB==" }, { token: other });
		expect((await s.post("/password", { auth: key(1), newAuth: key(2), newKey: "BB==" }, { token })).data.error).toBe("slow_down");
		// Guessing is still limited, for each account.
		const codes: string[] = [];
		for (let i = 0; i < 20; i++) codes.push((await s.post("/delete", { auth: key(9) }, { token: others[0] })).data.error);
		expect(new Set(codes)).toEqual(new Set(["slow_down"]));
		expect((await s.post("/delete", { auth: key(1) }, { token })).status).toBe(200);
	});

	it("keeps the day of a sign-up and of a log-in, not the time", async () => {
		const s = server();
		await s.signup("ada");
		const { created, expires } = (await s.env.DB.prepare("SELECT created, expires FROM users JOIN tokens ON user_id = id").first<{ created: number; expires: number }>())!;
		expect([created % 86_400_000, expires % 86_400_000]).toEqual([0, 0]);
	});

	it("limits password changes from one address, whatever the account", async () => {
		const s = server();
		const tokens: string[] = [];
		for (let n = 0; n < 25; n++) tokens.push((await s.signup(`user${n}`, key(1), `3.3.3.${n}`)).data.token);
		const codes: number[] = [];
		for (let n = 0; n < 250; n++) codes.push((await s.post("/password", { auth: key(1), newAuth: key(1), newKey: "BB==" }, { token: tokens[n % 25] })).status);
		expect(codes.filter((c) => c === 200)).toHaveLength(100);
		expect((await s.post("/password", { auth: key(1), newAuth: key(1), newKey: "BB==" }, { token: (await s.signup("ada", key(1), "2.2.2.2")).data.token, ip: "2.2.2.2" })).status).toBe(200);
	});

	it("writes nothing for a request it refuses", async () => {
		const s = server();
		await s.signup("ada");
		const guess = () => s.post("/login", { username: "ada", auth: key(9) });
		for (let i = 0; i < 80; i++) await guess();
		const before = (await s.env.DB.prepare("SELECT * FROM hits").all()).results;
		expect((await guess()).data.error).toBe("slow_down");
		expect((await s.env.DB.prepare("SELECT * FROM hits").all()).results).toEqual(before);
	});

	it("keeps no made-up captcha for longer than a real one", async () => {
		const s = server();
		await s.post("/signup", { username: "ada", auth: key(1), key: "AA==", captcha: { token: `9999999999999.${"a".repeat(24)}.${"b".repeat(64)}`, answer: "MUKAPE" } });
		const { results } = await s.env.DB.prepare("SELECT expires FROM hits").all<{ expires: number }>();
		expect(Math.max(...results.map((r) => r.expires))).toBeLessThan(Date.now() + 2 * 86_400_000);
	});

	it("stops at the account cap", async () => {
		const s = server({ MAX_USERS: "2" });
		await s.signup("one");
		await s.signup("two");
		expect((await s.signup("three")).data.error).toBe("full");
	});
});

describe("anonymous stats", () => {
	const id = "ab".repeat(16);
	const good = { v: 1, days: 4, curve: [[0.5, 55], [1.5, 57]], types: { "n.sub.1": [160, 1950, 90], "n.mul.fact": [220, 750, 100] } };
	const rows = async (s: ReturnType<typeof server>) => (await s.env.DB.prepare("SELECT * FROM stats").all<{ k: string; data: string }>()).results;

	it("need no log-in, replace the same person's earlier ones, and are deleted on request", async () => {
		const s = server();
		await s.post("/stats", { id, stats: good });
		await s.post("/stats", { id, stats: { ...good, days: 5 } });
		await s.post("/stats", { id: "cd".repeat(16), stats: good });
		const all = await rows(s);
		expect(all).toHaveLength(2);
		expect(all.map((r) => JSON.parse(r.data).days).sort()).toEqual([4, 5]);
		expect(JSON.stringify(all)).not.toContain(id); // the id itself is not kept
		await s.post("/stats/delete", { id });
		expect(await rows(s)).toHaveLength(1);
	});

	it("keep only checked numbers: anything extra is dropped, anything odd refused", async () => {
		const s = server();
		await s.post("/stats", { id, username: "ada", stats: { ...good, name: "Ada", email: "a@b.c" } });
		expect(JSON.parse((await rows(s))[0].data)).toEqual(good);
		for (const bad of [null, {}, { ...good, days: "4" }, { ...good, curve: [["x", 1]] }, { ...good, curve: Array(61).fill([1, 1]) }, { ...good, types: { "my name": [1, 500, 50] } }, { ...good, types: { "n.sub.1": [1, 5, 50] } }, { ...good, types: { "n.sub.1": ["<b>", 500, 50] } }]) expect((await s.post("/stats", { id, stats: bad })).status, JSON.stringify(bad)).toBe(400);
		expect((await s.post("/stats", { id: "ada", stats: good })).status).toBe(400);
	});

	const game = { d: 20_000, n: 0, gap: null, kind: "standard", sec: 120, score: 2, quit: 0, normal: 1, focus: [], q: [[0, 4, 5, 900, 500, 3, -1], [2, 7, 8, 1500, 700, 3, 1400, 54]] };
	const g = (n: number) => n.toString(16).padStart(32, "0");
	const games = async (s: ReturnType<typeof server>) => (await s.env.DB.prepare("SELECT * FROM shared_games ORDER BY g").all<{ k: string; g: string; data: string }>()).results;

	it("take whole games only after stats, list them, and drop single ones", async () => {
		const s = server();
		expect((await s.post("/stats/games", { id, add: [{ g: g(1), game }] })).data.error).toBe("no_stats");
		await s.post("/stats", { id, stats: good });
		expect((await s.post("/stats/games", { id, add: [1, 2, 3].map((n) => ({ g: g(n), game })) })).status).toBe(200);
		expect((await s.post("/stats/games", { id })).data.have).toEqual([g(1), g(2), g(3)]);
		await s.post("/stats/games", { id, remove: [g(2)] });
		expect((await games(s)).map((x) => x.g)).toEqual([g(1), g(3)]);
		expect(JSON.parse((await games(s))[0].data)).toEqual(game);
		expect((await s.post("/stats/games", { id, add: Array(21).fill({ g: g(1), game }) })).status).toBe(400);
	});

	it("leave out anything undocumented, and skip an odd game without holding up the rest", async () => {
		const s = server();
		await s.post("/stats", { id, stats: good });
		const odd = [{ ...game, kind: "My Name" }, { ...game, q: [["ada"]] }, { ...game, q: [] }, { ...game, focus: ["ada@example.com"] }, { ...game, q: [[0, 4, 5, 900, 500, 3, -1, 4_111_111_111]] }, null];
		await s.post("/stats/games", { id, add: [...odd.map((x, i) => ({ g: g(i), game: x })), { g: g(99), game: { ...game, name: "Ada", at: Date.now() } }] });
		const all = await games(s);
		expect(all.map((x) => x.g)).toEqual([g(99)]);
		expect(JSON.parse(all[0].data)).toEqual(game);
	});

	it("stay deleted: a device that has not heard cannot bring them back", async () => {
		const s = server();
		const other = "cd".repeat(16);
		for (const x of [id, other]) {
			await s.post("/stats", { id: x, stats: good });
			await s.post("/stats/games", { id: x, add: [{ g: g(1), game }] });
		}
		await s.post("/stats/delete", { id });
		expect([(await rows(s)).length, (await games(s)).length]).toEqual([1, 1]);
		expect((await s.post("/stats", { id, stats: good })).data.error).toBe("withdrawn");
		expect((await s.post("/stats/games", { id, add: [{ g: g(1), game }] })).data.error).toBe("withdrawn");
		expect((await s.post("/stats/games", { id: other })).data.have).toEqual([g(1)]);
	});

	it("stop growing at half the free plan's space, while accounts carry on", async () => {
		const s = server();
		const real = s.env.DB;
		await s.post("/stats", { id, stats: good });
		let size = 260_000_000;
		const wrap = (x: ReturnType<typeof real.prepare>): ReturnType<typeof real.prepare> => ({ ...x, bind: (...v) => wrap(x.bind(...v)), all: async <T>() => ({ ...(await x.all<T>()), meta: { size_after: size } }) });
		s.env.DB = { prepare: (sql) => wrap(real.prepare(sql)), batch: (b) => real.batch(b) };
		expect((await s.post("/stats", { id: "cd".repeat(16), stats: good })).data.error).toBe("stats_full");
		expect((await s.post("/stats/games", { id, add: [{ g: g(1), game }] })).data.error).toBe("stats_full");
		expect((await s.post("/stats", { id, stats: good })).status).toBe(200); // refreshing takes no room
		expect((await s.signup("ada")).status).toBe(200);
		size = 1_000_000;
		expect((await s.post("/stats/games", { id, add: [{ g: g(1), game }] })).status).toBe(200);
	});
});

describe("sharing from one address", () => {
	const person = (n: number) => n.toString(16).padStart(32, "0");
	const stats = { v: 1, days: 4, curve: [], types: {} };
	const games = (questions: number, count = 20) =>
		Array.from({ length: count }, (_, i) => ({ g: person(i), game: { d: 1, n: 0, gap: null, kind: "standard", sec: 120, score: 2, quit: 0, normal: 1, focus: [], q: Array(questions).fill([1, 4, 5, 900, 500, 3, -1]) } }));
	beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
	afterEach(() => void vi.useRealTimers());

	it("cannot use up the day for everyone else, and nor can a handful of addresses", async () => {
		const s = server();
		const start = Date.now();
		await s.post("/stats", { id: person(99), stats }, { ip: "9.9.9.9" });
		for (let who = 1; who <= 6; who++) {
			await s.post("/stats", { id: person(who), stats }, { ip: `1.1.1.${who}` });
			for (let n = 0; n < 700; n++) {
				vi.setSystemTime(start + Math.floor(n / 120) * 3_600_001); // as fast as an hourly limit would allow
				if ((await s.post("/stats/games", { id: person(who), add: games(1, 1) }, { ip: `1.1.1.${who}` })).status !== 200 && n > 600) break;
			}
		}
		expect((await s.post("/stats/games", { id: person(99), add: games(1, 1) }, { ip: "9.9.9.9" })).data).toEqual({});
	}, 60_000);

	it("cannot fill the database, while a first share of 2,000 games fits in a day", async () => {
		const s = server();
		const start = Date.now();
		const send = async (id: number, questions: number, n: number) => {
			vi.setSystemTime(start + Math.floor(n / 50) * 3_600_001);
			if (n % 100 === 0) await s.post("/stats", { id: person(id), stats });
			return (await s.post("/stats/games", { id: person(id), add: games(questions) })).status;
		};
		// As full as the app makes a request: 20 games, 4,000 questions.
		for (let n = 0; n < 100; n++) expect(await send(1, 200, n), `request ${n}`).toBe(200);
		let more = 0;
		while (more < 200 && (await send(2, 1000, 100 + more)) === 200) more++;
		expect(more).toBeLessThan(20);
	}, 30_000);
});

describe("what the counters give away", () => {
	const HOUR = 3_600_000;
	beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 5, 1, 9, 17, 23, 456) }));
	afterEach(() => void vi.useRealTimers());

	it("nothing that ties shared data or the player count to a log-in from the same address", async () => {
		const s = server();
		const tick = () => vi.setSystemTime(Date.now() + 1234);
		const { token } = (await s.signup("ada")).data;
		await s.post("/login", { username: "ada", auth: key(1) });
		await s.post("/sync", { push: [1, 2, 3].map((n) => ({ id: `g${n}`, blob: "AAAA" })) }, { token });
		await s.post("/password", { auth: key(1), newAuth: key(2), newKey: "BB==" }, { token });
		tick();
		await s.post("/here", { day: Math.floor(Date.now() / 86_400_000), k: "a".repeat(16), gap: null });
		const seen = Date.now();
		tick();
		const [id, other] = ["ab".repeat(16), "cd".repeat(16)];
		const lengths = [37, 41, 25];
		for (const x of [id, other]) await s.post("/stats", { id: x, stats: { v: 1, days: 4, curve: [], types: {} } });
		await s.post("/stats/games", { id });
		await s.post("/stats/games", { id, add: lengths.map((n, i) => ({ g: String(i).padStart(32, "0"), game: { d: 1, n: 0, gap: null, kind: "standard", sec: 120, score: 2, quit: 0, normal: 1, focus: [], q: Array(n).fill([1, 4, 5, 900, 500, 3, -1]) } })) });
		await s.post("/stats/delete", { id: other });
		const rows = (await s.env.DB.prepare("SELECT * FROM hits").all<{ k: string; n: number; expires: number }>()).results.filter((r) => !r.k.startsWith("used|"));

		// Each purpose has its own scrambled value for the address, so the rows cannot be put side by side.
		const by = { account: new Set<string>(), sharing: new Set<string>(), counting: new Set<string>() };
		for (const { k } of rows) {
			const kind = k.split("|")[0];
			const group = ["stats", "games", "shared", "questions", "withdraw", "gone"].includes(kind) ? by.sharing : kind === "here" ? by.counting : by.account;
			for (const x of k.split("|").filter((x) => /^[0-9a-f]{20}$/.test(x))) group.add(x);
		}
		expect([by.sharing.size, by.counting.size]).toEqual([1, 1]);
		expect([...by.sharing, ...by.counting].filter((x) => by.account.has(x))).toEqual([]);
		expect([...by.sharing].filter((x) => by.counting.has(x))).toEqual([]);
		// Nor do the numbers or times in them say which shared games, or which visit, belong to an address.
		expect(rows.filter((r) => r.n === 37 + 41 + 25)).toEqual([]);
		expect(rows.filter((r) => r.expires % (HOUR / 4))).toEqual([]);
		expect(rows.some((r) => Math.abs(r.expires - 86_400_000 - seen) < 60_000)).toBe(false);
	});
});

describe("item store", () => {
	it("keeps accounts apart, pages through items in order, and never revives a deleted one", async () => {
		const s = server();
		const a = (await s.signup("ada")).data.token;
		const b = (await s.signup("bob", key(2))).data.token;
		for (let n = 0; n < 6; n++) await s.post("/sync", { since: 0, push: Array.from({ length: MAX_PUSH }, (_, i) => ({ id: `g${n}-${i}`, blob: "AAAA" })) }, { token: a });
		expect((await s.post("/sync", { since: 0 }, { token: b })).data).toEqual({ items: [], cursor: 0, more: false });
		const p1 = (await s.post("/sync", { since: 0 }, { token: a })).data;
		const p2 = (await s.post("/sync", { since: p1.cursor }, { token: a })).data;
		expect([p1.items.length, p1.more, p2.items.length, p2.more]).toEqual([200, true, 40, false]);
		expect([...p1.items, ...p2.items].map((x: { seq: number }) => x.seq)).toEqual(Array.from({ length: 240 }, (_, i) => i + 1));
		const del = (await s.post("/sync", { since: p2.cursor, push: [{ id: "g0-0", blob: null }] }, { token: a })).data;
		expect(del.items).toEqual([{ id: "g0-0", seq: 241, blob: null }]);
		const back = (await s.post("/sync", { since: del.cursor, push: [{ id: "g0-0", blob: "BBBB" }] }, { token: a })).data;
		expect(back.items).toEqual([]);
		// Only when it is imported again on purpose.
		const again = (await s.post("/sync", { since: del.cursor, push: [{ id: "g0-0", blob: "BBBB", back: true }] }, { token: a })).data;
		expect(again.items).toEqual([{ id: "g0-0", seq: 243 }]);
	});

	const batch = (n: number, blob: string | null, count = MAX_PUSH) => Array.from({ length: count }, (_, i) => ({ id: `g${n}-${i}`, blob }));
	/** Send requests until one is refused; how many went through, and why it stopped. */
	const flood = async (s: ReturnType<typeof server>, token: string, blob: string | null, ip?: string) => {
		for (let n = 0; ; n++) {
			const r = await s.post("/sync", { since: 1e9, push: batch(n, blob) }, { token, ip });
			if (r.status !== 200 || n === 400) return { sent: n * MAX_PUSH, error: r.data.error };
		}
	};

	it("lets one account use only a small part of the free plan's day", async () => {
		const s = server();
		const [a, b] = [(await s.signup("ada")).data.token, (await s.signup("bob")).data.token];
		expect(await flood(s, a, "AAAA")).toEqual({ sent: MAX_ITEMS_A_DAY, error: "enough_today" });
		expect((await s.post("/sync", { since: 0 }, { token: a })).data.items).toHaveLength(200); // reading goes on
		expect((await s.post("/sync", { push: batch(0, "AAAA") }, { token: b, ip: "2.2.2.2" })).status).toBe(200);
		// What the ids and the rows themselves take is counted too, not only the games.
		expect((await s.env.DB.prepare("SELECT bytes FROM users WHERE username = 'ada'").first<{ bytes: number }>())!.bytes).toBeGreaterThan(MAX_ITEMS_A_DAY * 40);
	});

	it("limits one address however many accounts it has, while a school's games still fit", async () => {
		const s = server();
		let sent = 0;
		for (let n = 0; n < 5; n++) sent += (await flood(s, (await s.signup(`user${n}`, key(n))).data.token, "AAAA")).sent;
		expect(sent).toBeLessThanOrEqual(8000);
		const { token } = (await s.signup("ada", key(9), "2.2.2.2")).data;
		// A hundred pupils with ten games each, sent one by one as they are played. (One account here, so its own limit is reset.)
		for (let n = 0; n < 1000; n++) {
			if (n % 500 === 499) await s.env.DB.prepare("DELETE FROM hits WHERE k = (SELECT 'items|' || id FROM users WHERE username = 'ada')").run();
			expect((await s.post("/sync", { since: 1e9, push: batch(n, "AAAA", 1) }, { token, ip: "2.2.2.2" })).status).toBe(200);
		}
	}, 30_000);

	it("does not use up an account's day with requests that the address limit refuses, or the other way round", async () => {
		const s = server();
		const [a, b, c] = [(await s.signup("ada")).data.token, (await s.signup("bob")).data.token, (await s.signup("cyd")).data.token];
		await flood(s, a, "AAAA");
		for (let n = 0; n < 60; n++) expect((await s.post("/sync", { push: batch(n, "AAAA") }, { token: a })).data.error).toBe("enough_today");
		expect((await flood(s, b, "AAAA")).sent).toBe(2000); // what is left of the address's 6,000
		for (let n = 0; n < 60; n++) expect((await s.post("/sync", { push: batch(n, "AAAA") }, { token: c })).data.error).toBe("enough_today");
		expect((await flood(s, c, "AAAA", "2.2.2.2")).sent).toBe(MAX_ITEMS_A_DAY);
	}, 30_000);

	it("starts afresh at midnight UTC, like Cloudflare's own limits, and lets deletions through before that", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 5, 1, 21) });
		try {
			const s = server();
			const { token } = (await s.signup("ada")).data;
			await flood(s, token, "AAAA");
			const gone = await flood(s, token, null);
			expect(gone.error).toBe("enough_today");
			expect(gone.sent).toBeGreaterThanOrEqual(1000);
			expect(gone.sent).toBeLessThanOrEqual(2000);
			vi.setSystemTime(Date.UTC(2026, 5, 2, 0, 0, 1)); // three hours later, but the next day
			expect((await s.post("/sync", { push: batch(1000, "AAAA") }, { token })).status).toBe(200);
			await s.post("/delete", { auth: key(1) }, { token });
			expect((await s.env.DB.prepare("SELECT k FROM hits WHERE k LIKE '%|1'").all()).results).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("always takes deletions from an account with no room left", async () => {
		const s = server();
		const { token } = (await s.signup("ada")).data;
		await s.post("/sync", { push: batch(0, "AAAA", 2) }, { token });
		await s.env.DB.prepare("UPDATE users SET bytes = 40000000").run();
		expect((await s.post("/sync", { push: batch(1, "AAAA", 1) }, { token })).data.error).toBe("account_full");
		expect((await s.post("/sync", { since: 2, push: batch(0, null, 1) }, { token })).data.items).toEqual([{ id: "g0-0", seq: 3, blob: null }]);
	});

	it("keeps room for everyone: once the database is nearly full, big accounts stop growing and small ones do not", async () => {
		const s = server();
		const real = s.env.DB;
		let size = 1_000_000;
		const wrap = (x: ReturnType<typeof real.prepare>): ReturnType<typeof real.prepare> => ({ ...x, bind: (...v) => wrap(x.bind(...v)), all: async <T>() => ({ ...(await x.all<T>()), meta: { size_after: size } }) });
		s.env.DB = { prepare: (sql) => wrap(real.prepare(sql)), batch: (b) => real.batch(b) };
		const [big, small] = [(await s.signup("big")).data.token, (await s.signup("small")).data.token];
		await real.prepare("UPDATE users SET bytes = 20000000 WHERE username = 'big'").run();
		const add = async (token: string, id: string, blob: string | null = "AAAA") => (await s.post("/sync", { push: [{ id, blob }] }, { token })).data.error;
		expect([await add(big, "g1"), await add(small, "g1")]).toEqual([undefined, undefined]);
		size = 450_000_000;
		expect([await add(big, "g2"), await add(small, "g2"), await add(big, "g1", null)]).toEqual(["account_full", undefined, undefined]);
	});

	it("refuses malformed or oversized uploads and other sites", async () => {
		const s = server();
		const { token } = (await s.signup("ada")).data;
		for (const push of [[{ id: "", blob: "AAAA" }], [{ id: "x", blob: "<b>" }], [{ id: "x", blob: "A".repeat(200_001) }], [{ id: "x" }], Array(MAX_PUSH + 1).fill({ id: "x", blob: "AAAA" })]) expect((await s.post("/sync", { push }, { token })).status, JSON.stringify(push).slice(0, 60)).toBe(400);
		expect((await s.post("/sync", {}, { token, origin: "https://evil.test" })).data.error).toBe("bad_origin");
		expect((await s.post("/sync", {}, { token })).headers.get("Access-Control-Allow-Origin")).toBe(SITE);
		expect((await s.post("/sync", {}, {})).status).toBe(401);
		expect((await s.post("/nothing")).status).toBe(404);
	});
});

describe("counting players", () => {
	const DAY = 86_400_000;
	const T0 = 20_000 * DAY + 12 * 3_600_000;
	/** A server whose clock the test moves, and devices that open the app on it. */
	function world() {
		const s = server();
		let day = 20_000;
		let codes = 0;
		const at = (d: number, ms = 0) => {
			day = d;
			vi.setSystemTime(T0 + (d - 20_000) * DAY + ms);
		};
		const device = () => {
			let mark: Mark | null = null;
			return async (o: { answered?: boolean; ip?: string; gone?: boolean } = {}) => {
				if (o.gone) return (await s.post("/here", { day: mark!.day, k: mark!.k, gone: true })).status;
				const m: Mark = markFor(mark, day, () => (++codes).toString(16).padStart(16, "0"));
				const r = await s.post("/here", { day: m.day, k: m.k, gap: m.gap }, { ip: o.ip });
				mark = r.status === 200 && o.answered !== false ? { ...m, last: m.day } : m;
				return r.status;
			};
		};
		const one = async (sql: string) => Object.values((await s.env.DB.prepare(sql).first<Record<string, number>>())!)[0];
		return {
			...s, at, device, one,
			on: (d: number) => one(`SELECT COALESCE(SUM(n), 0) FROM days WHERE day = ${d}`),
			ever: () => one("SELECT COALESCE(SUM(n), 0) FROM days WHERE day = 0"),
			/** Different devices in the `n` days up to `d`: the first visit of each. */
			within: (n: number, d: number) => one(`SELECT COALESCE(SUM(n), 0) FROM days WHERE day > ${d - n} AND day <= ${d} AND (gap < 0 OR day - gap <= ${d - n})`),
			now: () => one(`SELECT COUNT(*) FROM here WHERE seen > ${Date.now() - 5 * 60_000}`),
		};
	}
	beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
	afterEach(() => void vi.useRealTimers());

	it("counts each device once a day, also when an answer was lost, and knows who is here now", async () => {
		const w = world();
		const [ada, bob] = [w.device(), w.device()];
		w.at(20_000);
		await ada({ answered: false });
		await ada();
		await bob();
		expect([await w.on(20_000), await w.ever(), await w.now()]).toEqual([2, 2, 2]);
		w.at(20_000, 4 * 60_000);
		await ada();
		w.at(20_000, 7 * 60_000);
		expect([await w.on(20_000), await w.now()]).toEqual([2, 1]);
		w.at(20_001);
		await ada();
		expect([await w.on(20_001), await w.ever(), await w.now()]).toEqual([1, 2, 1]);
	});

	it("drops someone who leaves at once, and shows them again when they are back, still counted once", async () => {
		const w = world();
		const [ada, bob] = [w.device(), w.device()];
		w.at(20_000);
		await ada();
		await bob();
		w.at(20_000, 5_000);
		expect(await ada({ gone: true })).toBe(200);
		expect(await w.now()).toBe(1);
		w.at(20_000, 9_000); // back within the minute in which repeats are ignored
		await ada();
		expect([await w.now(), await w.on(20_000), await w.ever()]).toEqual([2, 2, 2]);
		// Leaving never makes a visit out of nothing.
		expect((await w.post("/here", { day: 20_000, k: "f".repeat(16), gone: true })).status).toBe(200);
		expect((await w.post("/here", { day: 20_000, k: "ada", gone: true })).status).toBe(400);
		expect([await w.now(), await w.on(20_000), await w.one("SELECT COUNT(*) FROM here")]).toEqual([2, 2, 2]);
	});

	it("gets weeks and months right without knowing who anyone is", async () => {
		const w = world();
		const rnd = seeded(7);
		const people = Array.from({ length: 12 }, (_, i) => ({ open: w.device(), often: 0.02 + i * 0.07 }));
		const came: Set<number>[] = [];
		for (let d = 0; d < 75; d++) {
			w.at(20_000 + d);
			came[d] = new Set();
			for (const [i, p] of people.entries()) {
				if (rnd() > p.often) continue;
				await p.open({ ip: String(i) });
				came[d].add(i);
			}
			if (d % 5) continue;
			for (const n of [1, 7, 30]) expect(await w.within(n, 20_000 + d)).toBe(new Set(came.slice(Math.max(0, d - n + 1)).flatMap((x) => [...x])).size);
			expect(await w.ever()).toBe(new Set(came.flatMap((x) => [...x])).size);
		}
	});

	it("keeps no trace of a device after two days", async () => {
		const w = world();
		for (const d of [20_000, 20_001, 20_002]) {
			w.at(d);
			await w.device()();
		}
		expect(await w.one("SELECT MIN(day) FROM here")).toBe(20_001);
		// What stays is a day, a number of days and a count.
		expect(Object.keys((await w.env.DB.prepare("SELECT * FROM days").first<object>())!).sort()).toEqual(["day", "gap", "n"]);
	});

	it("keeps no code for longer than two days, whatever the time and whatever the device's clock says", async () => {
		// The daily runs as they are set up, in minutes after midnight.
		const runs = /crons = \["([\d,]+) 0 \* \* \*"\]/.exec(readFileSync("server/wrangler.toml", "utf8"))![1].split(",").map(Number);
		const [MIN, D] = [60_000, 20_000 * DAY];
		for (const at of [0, 5, 30, 59, 60, 61, 12 * 60, 23 * 60 + 59])
			for (const ahead of [-1, 0, 1]) {
				const s = server();
				vi.setSystemTime(D + at * MIN);
				const ok = (await s.post("/here", { day: 20_000 + ahead, k: "a".repeat(16), gap: null })).status === 200;
				if (at >= 60) expect(ok).toBe(true);
				if (ahead <= 0) expect(ok).toBe(true);
				for (let d = 0; d <= 2; d++)
					for (const m of runs) {
						const t = D + d * DAY + m * MIN;
						if (t <= D + at * MIN || t > D + at * MIN + 2 * DAY) continue;
						vi.setSystemTime(t);
						await s.daily();
					}
				expect((await s.env.DB.prepare("SELECT * FROM here").all()).results, `sent at minute ${at}, clock ${ahead} days off`).toEqual([]);
			}
	});

	it("deletes on time even if nobody opens the app again", async () => {
		const w = world();
		w.at(20_000);
		await w.device()();
		await w.post("/stats", { id: "ab".repeat(16), stats: { v: 1, days: 4, curve: [], types: {} } });
		await w.post("/login", { username: "ada", auth: key(1) });
		await w.daily();
		expect([await w.one("SELECT COUNT(*) FROM here"), await w.one("SELECT COUNT(*) FROM stats")]).toEqual([1, 1]);
		w.at(20_001, -11 * 3_600_000);
		await w.daily();
		expect([await w.one("SELECT COUNT(*) FROM here"), await w.one("SELECT COUNT(*) FROM hits")]).toEqual([0, 0]);
		expect(await w.on(20_000)).toBe(1); // the totals stay
		w.at(20_000 + 26 * 30);
		await w.daily();
		expect(await w.one("SELECT COUNT(*) FROM stats")).toBe(0);
	});

	it("refuses anything odd, and stops at its limits while accounts carry on", async () => {
		const w = world();
		w.at(20_000);
		const ok = { day: 20_000, k: "a".repeat(16), gap: null };
		for (const bad of [{}, { ...ok, day: 19_998 }, { ...ok, day: "20000" }, { ...ok, k: "ada" }, { ...ok, gap: 0 }, { ...ok, gap: 31 }, { ...ok, gap: undefined }]) expect((await w.post("/here", bad)).status).toBe(400);
		expect(await w.on(20_000)).toBe(0);
		const codes: number[] = [];
		for (let i = 0; i < 201; i++) codes.push(await w.device()({ ip: "6.6.6.6" }));
		expect([codes[199], codes[200], await w.on(20_000)]).toEqual([200, 429, 200]);
		await w.env.DB.prepare(`UPDATE days SET n = ${MAX_COUNTED_A_DAY} WHERE day = 20000`).run();
		expect(await w.device()()).toBe(429);
		expect((await w.signup("ada")).status).toBe(200);
	});
});
