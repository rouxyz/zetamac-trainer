// Zetadrill accounts: create, log in, sync. Also takes what people choose to share, and
// counts how many devices use the app. Runs on Cloudflare Workers with a D1
// database (worker.ts is the entry point) and on this computer (dev.ts).
//
// What it can see: usernames, when things were saved and how big they are. What it
// cannot: passwords and games. The device turns the password into two separate keys
// and sends only one, as proof of who is logging in. The other unlocks the data and
// never leaves the device (src/account/crypto.ts).

import { captchaSvg, captchaWord } from "./captcha.ts";

/** The part of Cloudflare's D1 interface used here (server/dev.ts provides the same over SQLite). */
export interface Statement {
	bind(...values: unknown[]): Statement;
	first<T>(): Promise<T | null>;
	/** `size_after`: bytes in the whole database, which D1 reports with every answer. */
	all<T>(): Promise<{ results: T[]; meta?: { size_after?: number } }>;
	run(): Promise<unknown>;
}
export interface Database {
	prepare(sql: string): Statement;
	batch(statements: Statement[]): Promise<unknown[]>;
}
export interface Env {
	DB: Database;
	/** Comma-separated origins allowed to call this server from a browser. */
	ORIGINS: string;
	/** Accounts allowed in total, so strangers cannot use up the free plan. */
	MAX_USERS?: string;
}

const SCHEMA = [
	"CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID",
	`CREATE TABLE IF NOT EXISTS users (
		id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, auth_salt TEXT NOT NULL, auth_hash TEXT NOT NULL,
		wrapped_key TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`,
	"CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL) WITHOUT ROWID",
	"CREATE INDEX IF NOT EXISTS tokens_user ON tokens (user_id)",
	// blob is null once an item has been deleted; the row stays so other devices hear about it.
	"CREATE TABLE IF NOT EXISTS items (user_id INTEGER NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, blob TEXT, PRIMARY KEY (user_id, id)) WITHOUT ROWID",
	"CREATE INDEX IF NOT EXISTS items_seq ON items (user_id, seq)",
	"CREATE TABLE IF NOT EXISTS hits (k TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL) WITHOUT ROWID",
	"CREATE INDEX IF NOT EXISTS hits_expires ON hits (expires)",
	// Optional anonymous stats. `k` cannot be traced back to the id a device sends, and nothing links it to an account.
	"CREATE TABLE IF NOT EXISTS stats (k TEXT PRIMARY KEY, month INTEGER NOT NULL, data TEXT NOT NULL) WITHOUT ROWID",
	"CREATE INDEX IF NOT EXISTS stats_month ON stats (month)",
	// Whole games, only from people who chose to share everything. Same `k` as in stats.
	"CREATE TABLE IF NOT EXISTS shared_games (k TEXT NOT NULL, g TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (k, g)) WITHOUT ROWID",
	// Who is here (src/account/count.ts). `k` is random and new every day, and rows go after two days.
	"CREATE TABLE IF NOT EXISTS here (day INTEGER NOT NULL, k TEXT NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY (day, k)) WITHOUT ROWID",
	// How many devices opened the app each day (days since 1970, UTC), by how many days ago they last did:
	// -1 for new ones, 30 for 30 or more. Enough to count people over a week or a month without an id
	// for anyone. Day 0 holds the number of new devices so far.
	"CREATE TABLE IF NOT EXISTS days (day INTEGER NOT NULL, gap INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, gap)) WITHOUT ROWID",
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TOKEN_LIFE = 365 * 24 * HOUR;
const CAPTCHA_LIFE = 10 * MINUTE;
export const MAX_PUSH = 40;
/**
 * The free plan allows 100,000 rows written a day (UTC) in all databases together, and then
 * stops until midnight. An index counts as a row of its own, so a game or a deletion takes 2,
 * and each request about 5 more. These limits are per UTC day too, and keep any one account
 * or address well below that. Counted in steps of ITEM_STEP, for what a request takes by itself.
 */
export const MAX_ITEMS_A_DAY = 4000;
/** A school behind one address can send 1,200 single games. Whatever is over goes the next day. */
const ITEMS_PER_ADDRESS = 6000;
/** Deletions sent by themselves have this much more, so that a day of many games does not hold them up. */
const DELETIONS_A_DAY = 1000;
const DELETIONS_PER_ADDRESS = 1500;
const ITEM_STEP = 5;
/** Per address and day: a class can sign up in one lesson, with some mistakes. */
const SIGNUPS_PER_ADDRESS = 40;
const CAPTCHAS_PER_ADDRESS = 200;
/** Password changes, per address and day. Deleting an account is limited only for each account: nobody else may stand in its way. */
const PASSWORDS_PER_ADDRESS = 100;
const PAGE = 200;
const MAX_BLOB = 200_000;
const MAX_BODY = 1_500_000;
/** Stored text per account, counting every upload: years of daily practice. */
const MAX_BYTES = 40_000_000;
/** What an item takes besides its id and its text. */
const ROW = 40;
/**
 * The free plan's database holds 500 MB. From here on, an account that already has more
 * than its share (some 2,500 games) gets no more room, so that everyone else still does.
 */
const NEARLY_FULL = 400_000_000;
const SHARE = 10_000_000;
/** Stats nobody has refreshed for this long are deleted. */
const STATS_MONTHS = 24;
export const MAX_SHARE_PUSH = 20;
/** Shared games kept per person; the app sends the newest. Must match src/account/share.ts. */
export const MAX_SHARED_GAMES = 2000;
/**
 * Sharing must never get in the way of accounts. The free plan's database holds 500 MB, so
 * shared data stops growing at half of that, and at 1,000 requests a day with 20 games each:
 * about a quarter of the rows it can write. Nothing here counts whole tables, since the
 * 5 million rows that can be read a day would soon be used up.
 */
const SHARING_MAX_DB = 250_000_000;
const SHARED_PUSHES_A_DAY = 1000;
/**
 * Per address, in units of 4,000 questions, which is as much as the app puts in one request, and
 * at least one for each request. A first share of 2,000 games takes 100 requests (more if they
 * have over 200 questions each), and it takes nine addresses to use up everyone's 1,000.
 */
const SHARED_PER_ADDRESS = 120;
const SHARED_UNIT = 4000;
/** For the same reason, counting stops for the day here. Each device takes some ten rows, and more the longer it stays. */
export const MAX_COUNTED_A_DAY = 4000;
/** Per address, where a whole school can share one. */
const COUNTED_PER_ADDRESS = 200;

/** An error the app can show; `code` is what it switches on. */
class Refuse extends Error {
	readonly status: number;
	readonly code: string;
	constructor(status: number, code: string) {
		super(code);
		this.status = status;
		this.code = code;
	}
}

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const randomHex = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));

async function hmac(secret: string, message: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return hex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

/** Compare without stopping at the first difference. */
function same(a: string, b: string): boolean {
	let d = a.length ^ b.length;
	for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % Math.max(1, b.length));
	return d === 0;
}

const isStr = (x: unknown, re: RegExp): x is string => typeof x === "string" && re.test(x);
const USERNAME = /^[a-z0-9_-]{3,20}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/=]+$/;
const ITEM_ID = /^[A-Za-z0-9:_-]{1,80}$/;

function username(x: unknown): string {
	const u = typeof x === "string" ? x.trim().toLowerCase() : "";
	if (!USERNAME.test(u)) throw new Refuse(400, "bad_username");
	return u;
}

/** The device's derived key: 32 bytes in hex. Never the password itself. */
function authKey(x: unknown): string {
	if (!isStr(x, HEX64)) throw new Refuse(400, "bad_request");
	return x;
}

function wrappedKey(x: unknown): string {
	if (!isStr(x, BASE64) || x.length > 200) throw new Refuse(400, "bad_request");
	return x;
}

const secrets = new WeakMap<Database, string>();
/**
 * This server's own random secret; also creates the tables on first use. Only the
 * finished value is kept between requests: on Cloudflare, one request must not wait
 * for database work that another request started. Doing it twice at once is harmless.
 */
async function setUp(db: Database): Promise<string> {
	let secret = secrets.get(db);
	if (!secret) {
		await db.batch(SCHEMA.map((s) => db.prepare(s)));
		await db.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('secret', ?)").bind(randomHex(32)).run();
		secret = (await db.prepare("SELECT v FROM meta WHERE k = 'secret'").first<{ v: string }>())!.v;
		secrets.set(db, secret);
	}
	return secret;
}

/** What to count under which key, how much of it is allowed, and in which window. */
type Rule = [key: string, max: number, windowMs: number];

/**
 * Count one event (or `by`) against one or more limits, and refuse it if that makes more than `max` in any
 * of them. That is one step: a refusal writes nothing, so it does not use up what is left of the others.
 * Windows are whole hours or UTC days rather than starting with the first event, so that what is stored
 * does not say to the millisecond when that was.
 */
async function limits(db: Database, rules: Rule[], now: number, by = 1, code = "slow_down"): Promise<void> {
	const row = await db
		.prepare(
			`WITH rules AS (SELECT json_extract(value, '$[0]') AS k, json_extract(value, '$[1]') AS max, json_extract(value, '$[2]') AS ends FROM json_each(?1))
			 INSERT INTO hits (k, n, expires) SELECT k, ?2, ends FROM rules
			 WHERE NOT EXISTS (SELECT 1 FROM rules r JOIN hits h ON h.k = r.k WHERE h.expires > ?3 AND h.n + ?2 > r.max)
			 ON CONFLICT (k) DO UPDATE SET n = CASE WHEN expires <= ?3 THEN excluded.n ELSE n + excluded.n END, expires = excluded.expires
			 RETURNING n`,
		)
		.bind(JSON.stringify(rules.map(([key, max, windowMs]) => [key, max, (Math.floor(now / windowMs) + 1) * windowMs])), by, now)
		.first<{ n: number }>();
	if (!row) throw new Refuse(429, code);
}
const limit = (db: Database, key: string, max: number, windowMs: number, now: number, by = 1, code?: string) => limits(db, [[key, max, windowMs]], now, by, code);

/** Exact numbers would say more than a limit needs. */
const inSteps = (n: number, step: number) => Math.ceil(n / step) * step;

interface User {
	id: number;
	username: string;
	auth_salt: string;
	auth_hash: string;
	wrapped_key: string;
	seq: number;
	bytes: number;
}

/** Dates are kept to the day: README.md says so, and nothing needs the time. */
const dayOf = (now: number) => Math.floor(now / DAY) * DAY;

async function newToken(db: Database, userId: number, now: number): Promise<string> {
	const token = randomHex(32);
	await db.batch([
		db.prepare("DELETE FROM tokens WHERE expires <= ?").bind(now),
		db.prepare("INSERT INTO tokens (hash, user_id, expires) VALUES (?, ?, ?)").bind(await sha(token), userId, dayOf(now) + TOKEN_LIFE),
	]);
	return token;
}

async function currentUser(db: Database, req: Request, now: number): Promise<{ user: User; tokenHash: string; dbSize: number }> {
	const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get("Authorization") ?? "")?.[1];
	if (!token) throw new Refuse(401, "logged_out");
	const tokenHash = await sha(token);
	const { results, meta } = await db
		.prepare("SELECT u.id, u.username, u.auth_salt, u.auth_hash, u.wrapped_key, u.seq, u.bytes FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ? AND t.expires > ?")
		.bind(tokenHash, now)
		.all<User>();
	if (!results.length) throw new Refuse(401, "logged_out");
	return { user: results[0], tokenHash, dbSize: meta?.size_after ?? 0 };
}

const proves = async (user: Pick<User, "auth_salt" | "auth_hash">, auth: string) => same(await sha(user.auth_salt + auth), user.auth_hash);

/** What counts as one address. An IPv6 connection comes with 2^64 of them or more, so only its network part counts. */
function network(ip: string): string {
	if (!ip.includes(":") || ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1);
	const [left, right] = ip.toLowerCase().split("::").map((half) => half.split(":").filter(Boolean));
	const groups = right ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
	return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

type Body = Record<string, unknown>;

async function handle(path: string, body: Body, req: Request, env: Env, now: number, newWord: () => string): Promise<unknown> {
	const db = env.DB;
	const secret = await setUp(db);
	/**
	 * Addresses are only used to count attempts, and only as a scrambled value that changes daily. It is
	 * a different one for what goes with an account, for sharing and for the player count: README.md
	 * promises that nothing stored connects these, and the same value in two rows would.
	 */
	const address = async (use: "ip" | "share" | "here") => (await hmac(secret, `${use}|${Math.floor(now / DAY)}|${network(req.headers.get("CF-Connecting-IP") ?? "local")}`)).slice(0, 20);

	/** The same for names, some of which are typed by mistake and are nobody's. */
	const scrambled = async (name: string) => (await hmac(secret, `name|${name}`)).slice(0, 20);

	switch (path) {
		case "/captcha": {
			await limit(db, `captcha|${await address("ip")}`, CAPTCHAS_PER_ADDRESS, DAY, now, 1, "full");
			const word = newWord();
			const id = `${now + CAPTCHA_LIFE}.${randomHex(12)}`;
			return { token: `${id}.${await hmac(secret, `captcha|${id}|${word}`)}`, svg: captchaSvg(word) };
		}

		case "/signup": {
			const name = username(body.username);
			const auth = authKey(body.auth);
			const key = wrappedKey(body.key);
			const ip = await address("ip");
			await limit(db, `tries|${ip}`, CAPTCHAS_PER_ADDRESS, DAY, now, 1, "full");
			await checkCaptcha(db, secret, body.captcha, now);
			if (await db.prepare("SELECT 1 AS x FROM users WHERE username = ?").bind(name).first()) throw new Refuse(409, "taken");
			const { n } = (await db.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>())!;
			if (n >= Number(env.MAX_USERS ?? 200)) throw new Refuse(403, "full");
			await limit(db, `signup|${ip}`, SIGNUPS_PER_ADDRESS, DAY, now, 1, "full");
			const salt = randomHex(16);
			// ON CONFLICT covers two people taking the same name at the same moment.
			const row = await db
				.prepare("INSERT INTO users (username, auth_salt, auth_hash, wrapped_key, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT (username) DO NOTHING RETURNING id")
				.bind(name, salt, await sha(salt + auth), key, dayOf(now))
				.first<{ id: number }>();
			if (!row) throw new Refuse(409, "taken");
			return { username: name, token: await newToken(db, row.id, now) };
		}

		case "/login": {
			const name = username(body.username);
			const auth = authKey(body.auth);
			const ip = await address("ip");
			await limit(db, `login|${ip}`, 60, HOUR, now);
			const who = await scrambled(name);
			await limit(db, `login|${ip}|${who}`, 15, 15 * MINUTE, now);
			await limit(db, `login||${who}`, 100, HOUR, now);
			const user = await db.prepare("SELECT id, username, auth_salt, auth_hash, wrapped_key, seq, bytes FROM users WHERE username = ?").bind(name).first<User>();
			// Same work and same answer whether the name or the password is wrong.
			const ok = await proves(user ?? { auth_salt: "0".repeat(32), auth_hash: "0".repeat(64) }, auth);
			if (!user || !ok) throw new Refuse(401, "wrong_login");
			return { username: name, token: await newToken(db, user.id, now), key: user.wrapped_key };
		}

		case "/sync": {
			const { user, dbSize } = await currentUser(db, req, now);
			return sync(db, user, body, dbSize, now, () => address("ip"));
		}

		case "/password": {
			const { user, tokenHash } = await currentUser(db, req, now);
			await limits(db, [[`password|${user.id}`, 10, HOUR], [`passwords|${await address("ip")}`, PASSWORDS_PER_ADDRESS, DAY]], now);
			if (!(await proves(user, authKey(body.auth)))) throw new Refuse(403, "wrong_password");
			const salt = randomHex(16);
			await db.batch([
				db.prepare("UPDATE users SET auth_salt = ?, auth_hash = ?, wrapped_key = ? WHERE id = ?").bind(salt, await sha(salt + authKey(body.newAuth)), wrappedKey(body.newKey), user.id),
				// Every other device has to log in again.
				db.prepare("DELETE FROM tokens WHERE user_id = ? AND hash <> ?").bind(user.id, tokenHash),
			]);
			return {};
		}

		case "/stats": {
			const k = await statsKey(secret, body.id);
			await limit(db, `stats|${await address("share")}`, 200, DAY, now);
			const data = JSON.stringify(cleanStats(body.stats));
			await mayShare(db, k);
			await db.batch([
				...oldStats(db, now),
				db.prepare("INSERT INTO stats (k, month, data) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET month = excluded.month, data = excluded.data").bind(k, monthOf(now), data),
			]);
			return {};
		}

		case "/stats/delete": {
			const k = await statsKey(secret, body.id);
			await limit(db, `withdraw|${await address("share")}`, 200, DAY, now);
			await db.batch([
				// Remember that this id is finished, so a device that has not heard yet cannot bring it back.
				db.prepare("INSERT INTO hits (k, n, expires) SELECT 'gone|' || k, 1, ?2 FROM stats WHERE k = ?1 ON CONFLICT (k) DO NOTHING").bind(k, (Math.floor(now / DAY) + STATS_MONTHS * 30) * DAY),
				...["DELETE FROM shared_games WHERE k = ?", "DELETE FROM stats WHERE k = ?"].map((s) => db.prepare(s).bind(k)),
			]);
			return {};
		}

		case "/stats/games": {
			const k = await statsKey(secret, body.id);
			const ip = await address("share");
			await limit(db, `games|${ip}`, 400, DAY, now);
			const key = (g: unknown): string => {
				if (!isStr(g, /^[0-9a-f]{32}$/)) throw new Refuse(400, "bad_request");
				return g;
			};
			const list = (x: unknown, max: number): unknown[] => {
				if (x === undefined) return [];
				if (!Array.isArray(x) || x.length > max) throw new Refuse(400, "bad_request");
				return x;
			};
			// One odd game (from an edited backup, say) is left out without holding up the rest.
			const add = list(body.add, MAX_SHARE_PUSH).flatMap((x) => {
				const { g, game } = (x ?? {}) as { g?: unknown; game?: unknown };
				const clean = cleanGame(game);
				return clean ? [{ g: key(g), data: JSON.stringify(clean), questions: clean.q.length }] : [];
			});
			const remove = list(body.remove, 200).map(key);
			if (add.length) {
				await limit(db, `shared|${ip}`, SHARED_PER_ADDRESS, DAY, now, Math.ceil(add.reduce((n, x) => n + x.questions, 0) / SHARED_UNIT));
				await limit(db, "games", SHARED_PUSHES_A_DAY, DAY, now);
				await mayShare(db, k, true);
				const mine = (await db.prepare("SELECT COUNT(*) AS n FROM shared_games WHERE k = ?").bind(k).first<{ n: number }>())!.n;
				if (mine + add.length > MAX_SHARED_GAMES) throw new Refuse(413, "stats_full");
			}
			if (body.add !== undefined || body.remove !== undefined) {
				if (add.length + remove.length === 0) return {};
				await db.batch([
					// Games always hang off a stats row, which carries the month for clean-up. Checked in the
					// same step, so a game cannot slip in just after everything was deleted.
					...add.map((x) => db.prepare("INSERT INTO shared_games (k, g, data) SELECT ?, ?, ? FROM stats WHERE k = ? ON CONFLICT (k, g) DO UPDATE SET data = excluded.data").bind(k, x.g, x.data, k)),
					...(remove.length ? [db.prepare("DELETE FROM shared_games WHERE k = ? AND g IN (SELECT value FROM json_each(?))").bind(k, JSON.stringify(remove))] : []),
				]);
				return {};
			}
			return { have: (await db.prepare("SELECT g FROM shared_games WHERE k = ?").bind(k).all<{ g: string }>()).results.map((r) => r.g) };
		}

		case "/here": {
			const { day, k, gap, gone } = body as { day?: unknown; k?: unknown; gap?: unknown; gone?: unknown };
			const whole = (x: unknown, lo: number, hi: number): x is number => Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi;
			const today = Math.floor(now / DAY);
			// A day either side, for clocks that are off. Tomorrow's only from 01:00, or its row would be
			// kept for more than two days; a device that far ahead is simply counted at its next try.
			if (!whole(day, today - 1, Math.floor((now + 23 * HOUR) / DAY)) || !isStr(k, /^[0-9a-f]{16}$/)) throw new Refuse(400, "bad_request");
			if (gone === true) {
				// The row stays, so that coming back later today does not count twice.
				await db.prepare("UPDATE here SET seen = 0 WHERE day = ? AND k = ? AND seen > 0").bind(day, k).run();
				return {};
			}
			if (!(gap === null || whole(gap, 1, 30))) throw new Refuse(400, "bad_request");
			const known = await db.prepare("SELECT seen FROM here WHERE day = ? AND k = ?").bind(day, k).first<{ seen: number }>();
			if (known) {
				if (now - known.seen >= MINUTE) await db.prepare("UPDATE here SET seen = ? WHERE day = ? AND k = ?").bind(now, day, k).run();
				return {};
			}
			await limit(db, `here|${await address("here")}`, COUNTED_PER_ADDRESS, DAY, now);
			const { n } = (await db.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM days WHERE day = ?").bind(day).first<{ n: number }>())!;
			if (n >= MAX_COUNTED_A_DAY) throw new Refuse(429, "slow_down");
			// Counted only if the row below is not there yet, in one step, so nobody is counted twice.
			const count = (on: number) =>
				db.prepare("INSERT INTO days (day, gap, n) SELECT ?1, ?2, 1 WHERE NOT EXISTS (SELECT 1 FROM here WHERE day = ?3 AND k = ?4) ON CONFLICT (day, gap) DO UPDATE SET n = n + 1").bind(on, gap ?? -1, day, k);
			await db.batch([
				count(day),
				...(gap === null ? [count(0)] : []),
				db.prepare("INSERT INTO here (day, k, seen) VALUES (?, ?, ?) ON CONFLICT (day, k) DO NOTHING").bind(day, k, now),
				db.prepare("DELETE FROM here WHERE day < ?").bind(today - 1),
			]);
			return {};
		}

		case "/logout": {
			const { tokenHash } = await currentUser(db, req, now);
			await db.prepare("DELETE FROM tokens WHERE hash = ?").bind(tokenHash).run();
			return {};
		}

		case "/delete": {
			const { user } = await currentUser(db, req, now);
			await limit(db, `delete|${user.id}`, 5, HOUR, now);
			if (!(await proves(user, authKey(body.auth)))) throw new Refuse(403, "wrong_password");
			await db.batch([
				...["DELETE FROM items WHERE user_id = ?", "DELETE FROM tokens WHERE user_id = ?", "DELETE FROM users WHERE id = ?"].map((s) => db.prepare(s).bind(user.id)),
				db.prepare("DELETE FROM hits WHERE k IN (?1, ?2, ?3, ?4) OR k LIKE 'login|%|' || ?5").bind(`password|${user.id}`, `delete|${user.id}`, `items|${user.id}`, `deletions|${user.id}`, await scrambled(user.username)),
			]);
			return {};
		}
	}
	throw new Refuse(404, "not_found");
}

const monthOf = (now: number) => Math.floor(now / (30 * DAY));

/** Deletes what was shared and not refreshed for two years. */
const oldStats = (db: Database, now: number): Statement[] =>
	["DELETE FROM shared_games WHERE k IN (SELECT k FROM stats WHERE month < ?)", "DELETE FROM stats WHERE month < ?"].map((s) => db.prepare(s).bind(monthOf(now) - STATS_MONTHS));

async function statsKey(secret: string, id: unknown): Promise<string> {
	if (!isStr(id, /^[0-9a-f]{32}$/)) throw new Refuse(400, "bad_request");
	return hmac(secret, `stats|${id}`);
}

/** Refuse an id that was withdrawn, and new data once the database is half full. */
async function mayShare(db: Database, k: string, known = false): Promise<void> {
	const r = await db.prepare("SELECT (SELECT 1 FROM stats WHERE k = ?1) AS here, (SELECT 1 FROM hits WHERE k = 'gone|' || ?1) AS gone").bind(k).all<{ here: number | null; gone: number | null }>();
	const { here, gone } = r.results[0];
	if (gone) throw new Refuse(410, "withdrawn");
	if (known && !here) throw new Refuse(409, "no_stats");
	if ((known || !here) && (r.meta?.size_after ?? 0) > SHARING_MAX_DB) throw new Refuse(413, "stats_full");
}

function num(v: unknown, lo: number, hi: number): number {
	if (typeof v !== "number" || !(v >= lo && v <= hi)) throw new Refuse(400, "bad_request");
	return Math.round(v * 2) / 2;
}

/** One shared game, rebuilt from checked values like the stats below; null if anything is off. */
function cleanGame(x: unknown): ReturnType<typeof checkedGame> | null {
	try {
		return checkedGame(x);
	} catch {
		return null;
	}
}

function checkedGame(x: unknown) {
	const g = (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>;
	if (!isStr(g.kind, /^[a-z]{1,12}$/) || !Array.isArray(g.focus) || g.focus.length > 6 || !Array.isArray(g.q) || g.q.length === 0 || g.q.length > 2000) throw new Refuse(400, "bad_request");
	return {
		d: num(g.d, 0, 100_000),
		n: num(g.n, 0, 2000),
		gap: g.gap === null ? null : num(g.gap, 0, 1440),
		kind: g.kind,
		sec: g.sec === null ? null : num(g.sec, 1, 3600),
		score: num(g.score, 0, 2000),
		quit: num(g.quit, 0, 1),
		normal: num(g.normal, 0, 1),
		focus: g.focus.map((f) => {
			if (!isStr(f, /^[a-z]{1,3}(\.[a-z0-9]{1,8}){1,2}$/)) throw new Refuse(400, "bad_request");
			return f;
		}),
		q: g.q.map((q) => {
			if (!Array.isArray(q) || q.length < 7 || q.length > 12) throw new Refuse(400, "bad_request");
			return [num(q[0], 0, 3), num(q[1], 0, 1e10), num(q[2], 0, 1e6), num(q[3], -1, 3.6e6), num(q[4], -1, 3.6e6), num(q[5], 0, 3), num(q[6], -1, 1e6), ...q.slice(7).map((w) => num(w, -99_999, 99_999))];
		}),
	};
}

/** Rebuilt from checked numbers, so nothing but the documented stats can ever be stored. */
function cleanStats(x: unknown): unknown {
	const s = (typeof x === "object" && x !== null ? x : {}) as { days?: unknown; curve?: unknown; types?: unknown };
	if (!Array.isArray(s.curve) || s.curve.length > 60 || typeof s.types !== "object" || s.types === null) throw new Refuse(400, "bad_request");
	const types = Object.entries(s.types as Record<string, unknown>);
	if (types.length > 40) throw new Refuse(400, "bad_request");
	return {
		v: 1,
		days: num(s.days, 0, 20_000),
		curve: s.curve.map((p) => (Array.isArray(p) ? [num(p[0], 0, 20_000), num(p[1], 0, 1000)] : num(null, 0, 0))),
		types: Object.fromEntries(
			types.map(([k, v]) => {
				if (!/^n\.(add|sub|mul|div)\.(\d{1,2}|fact)$/.test(k) || !Array.isArray(v)) throw new Refuse(400, "bad_request");
				return [k, [num(v[0], 0, 1e7), num(v[1], 100, 30_000), num(v[2], 0, 100)]];
			}),
		),
	};
}

/** Each captcha can be tried once, right or wrong. */
async function checkCaptcha(db: Database, secret: string, x: unknown, now: number): Promise<void> {
	const c = (typeof x === "object" && x !== null ? x : {}) as { token?: unknown; answer?: unknown };
	const m = isStr(c.token, /^\d{13}\.[0-9a-f]{24}\.[0-9a-f]{64}$/) ? c.token.split(".") : null;
	if (!m || typeof c.answer !== "string" || Number(m[0]) <= now || Number(m[0]) > now + CAPTCHA_LIFE) throw new Refuse(400, "captcha");
	await db.prepare("DELETE FROM hits WHERE expires <= ?").bind(now).run();
	const used = await db.prepare("INSERT INTO hits (k, n, expires) VALUES (?, 1, ?) ON CONFLICT (k) DO NOTHING RETURNING k").bind(`used|${m[1]}`, Number(m[0])).first();
	const word = c.answer.replace(/\s/g, "").toUpperCase().slice(0, 20);
	if (!used || !same(await hmac(secret, `captcha|${m[0]}.${m[1]}|${word}`), m[2])) throw new Refuse(400, "captcha");
}

/**
 * One round trip: store what this device has, return what it has not seen. Items are
 * numbered per account in the order they arrive; `since` is the last number seen.
 */
async function sync(db: Database, user: User, body: Body, dbSize: number, now: number, ip: () => Promise<string>): Promise<unknown> {
	const since = Number.isInteger(body.since) && (body.since as number) >= 0 ? (body.since as number) : 0;
	const push = Array.isArray(body.push) ? (body.push as { id?: unknown; blob?: unknown; back?: unknown }[]) : [];
	if (push.length > MAX_PUSH) throw new Refuse(400, "bad_request");
	let bytes = 0;
	for (const p of push) {
		if (!isStr(p?.id, ITEM_ID)) throw new Refuse(400, "bad_request");
		if (p.blob !== null && (!isStr(p.blob, BASE64) || p.blob.length > MAX_BLOB)) throw new Refuse(400, "bad_request");
		// Deletions take room too: their rows stay, so that other devices hear about them.
		bytes += ROW + p.id.length + ((p.blob as string | null)?.length ?? 0);
	}
	if (push.length) {
		const deleting = push.every((p) => p.blob === null);
		// Deletions and settings (always the same one row) work however full the account is.
		if (push.some((p) => p.blob !== null && p.id !== "settings") && user.bytes + bytes > (dbSize > NEARLY_FULL ? SHARE : MAX_BYTES)) throw new Refuse(413, "account_full");
		const count = async (what: string, each: number, together: number) =>
			limits(db, [[`${what}|${user.id}`, each, DAY], [`${what}-from|${await ip()}`, together, DAY]], now, inSteps(push.length, ITEM_STEP), "enough_today");
		await count("items", MAX_ITEMS_A_DAY, ITEMS_PER_ADDRESS).catch((e) => {
			if (!deleting || !(e instanceof Refuse)) throw e;
			return count("deletions", DELETIONS_A_DAY, DELETIONS_PER_ADDRESS);
		});
		// One batch is one transaction, so numbers are never handed out twice or out of order.
		await db.batch([
			db.prepare("UPDATE users SET seq = seq + ?, bytes = bytes + ? WHERE id = ?").bind(push.length, bytes, user.id),
			...push.map((p, i) =>
				db
					.prepare(
						// Deleted stays deleted: a device that missed the news cannot bring a game back.
					// Someone who imports it from a backup file can (`back`).
						`INSERT INTO items (user_id, id, seq, blob) SELECT id, ?2, seq - ?3, ?4 FROM users WHERE id = ?1
						 ON CONFLICT (user_id, id) DO UPDATE SET seq = excluded.seq, blob = excluded.blob WHERE items.blob IS NOT NULL OR ?5`,
					)
					.bind(user.id, p.id, push.length - 1 - i, p.blob ?? null, p.back === true && p.blob !== null ? 1 : 0),
			),
		]);
	}
	const { results } = await db.prepare("SELECT id, seq, blob FROM items WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?").bind(user.id, since, PAGE + 1).all<{ id: string; seq: number; blob: string | null }>();
	// No need to send a device back what it has just sent; `blob` is left out for those.
	const sent = new Set(push.filter((p) => p.blob !== null).map((p) => p.id));
	const items = results.slice(0, PAGE).map((r) => (r.blob !== null && sent.has(r.id) ? { id: r.id, seq: r.seq } : r));
	return { items, cursor: items.length ? items[items.length - 1].seq : since, more: results.length > PAGE };
}

/** `newWord` picks the letters for each captcha; tests pass a known word. */
export const createWorker = (newWord: () => string = captchaWord) => ({
	/**
	 * Runs soon after midnight UTC (wrangler.toml). Requests delete old rows as well, but only of their own
	 * kind, and README.md promises when things are gone also if nobody comes by.
	 */
	async scheduled(_event: unknown, env: Env): Promise<void> {
		await setUp(env.DB);
		const now = Date.now();
		await env.DB.batch([
			// Yesterday's codes are of no more use, except to a device whose clock is well behind and which is
			// open on both sides of midnight. It still sends the same code, and is counted again after each run.
			env.DB.prepare("DELETE FROM here WHERE day < ?").bind(Math.floor(now / DAY)),
			env.DB.prepare("DELETE FROM hits WHERE expires <= ?").bind(now),
			env.DB.prepare("DELETE FROM tokens WHERE expires <= ?").bind(now),
			...oldStats(env.DB, now),
		]);
	},

	async fetch(req: Request, env: Env): Promise<Response> {
		const origin = req.headers.get("Origin");
		const allowed = origin !== null && env.ORIGINS.split(",").includes(origin);
		const headers: Record<string, string> = { "Content-Type": "application/json", "Cache-Control": "no-store", Vary: "Origin" };
		if (allowed) headers["Access-Control-Allow-Origin"] = origin;
		const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers });
		if (req.method === "OPTIONS") {
			if (allowed) Object.assign(headers, { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400" });
			return new Response(null, { status: 204, headers });
		}
		if (req.method === "GET" && new URL(req.url).pathname === "/") return reply(200, { service: "zetadrill-accounts" });
		if (req.method !== "POST") return reply(405, { error: "not_found" });
		if (origin !== null && !allowed) return reply(403, { error: "bad_origin" });
		try {
			if (Number(req.headers.get("Content-Length") ?? 0) > MAX_BODY) throw new Refuse(413, "bad_request");
			const text = await req.text();
			if (text.length > MAX_BODY) throw new Refuse(413, "bad_request");
			let body: unknown;
			try {
				body = text ? JSON.parse(text) : {};
			} catch {
				throw new Refuse(400, "bad_request");
			}
			if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Refuse(400, "bad_request");
			return reply(200, await handle(new URL(req.url).pathname, body as Body, req, env, Date.now(), newWord));
		} catch (e) {
			if (e instanceof Refuse) return reply(e.status, { error: e.code });
			console.error(e);
			return reply(500, { error: "server" });
		}
	},
});
