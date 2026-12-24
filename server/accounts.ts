// Zetadrill accounts: create, log in, sync. Runs on Cloudflare Workers with a D1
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
	all<T>(): Promise<{ results: T[] }>;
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
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TOKEN_LIFE = 365 * 24 * HOUR;
const CAPTCHA_LIFE = 10 * MINUTE;
export const MAX_PUSH = 40;
const PAGE = 200;
const MAX_BLOB = 200_000;
const MAX_BODY = 1_500_000;
/** Stored text per account, counting every upload: years of daily practice. */
const MAX_BYTES = 40_000_000;
const MAX_STATS = 5000;
/** Stats nobody has refreshed for this long are deleted. */
const STATS_MONTHS = 24;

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

/** Count one event against a limit; refuses once there have been more than `max` in the window. */
async function limit(db: Database, key: string, max: number, windowMs: number, now: number): Promise<void> {
	const row = await db
		.prepare(
			`INSERT INTO hits (k, n, expires) VALUES (?1, 1, ?2)
			 ON CONFLICT (k) DO UPDATE SET n = CASE WHEN expires <= ?3 THEN 1 ELSE n + 1 END, expires = CASE WHEN expires <= ?3 THEN ?2 ELSE expires END
			 RETURNING n`,
		)
		.bind(key, now + windowMs, now)
		.first<{ n: number }>();
	if (!row || row.n > max) throw new Refuse(429, "slow_down");
}

interface User {
	id: number;
	auth_salt: string;
	auth_hash: string;
	wrapped_key: string;
	seq: number;
	bytes: number;
}

async function newToken(db: Database, userId: number, now: number): Promise<string> {
	const token = randomHex(32);
	await db.batch([
		db.prepare("DELETE FROM tokens WHERE expires <= ?").bind(now),
		db.prepare("INSERT INTO tokens (hash, user_id, expires) VALUES (?, ?, ?)").bind(await sha(token), userId, now + TOKEN_LIFE),
	]);
	return token;
}

async function currentUser(db: Database, req: Request, now: number): Promise<{ user: User; tokenHash: string }> {
	const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get("Authorization") ?? "")?.[1];
	if (!token) throw new Refuse(401, "logged_out");
	const tokenHash = await sha(token);
	const user = await db
		.prepare("SELECT u.id, u.auth_salt, u.auth_hash, u.wrapped_key, u.seq, u.bytes FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ? AND t.expires > ?")
		.bind(tokenHash, now)
		.first<User>();
	if (!user) throw new Refuse(401, "logged_out");
	return { user, tokenHash };
}

const proves = async (user: Pick<User, "auth_salt" | "auth_hash">, auth: string) => same(await sha(user.auth_salt + auth), user.auth_hash);

type Body = Record<string, unknown>;

async function handle(path: string, body: Body, req: Request, env: Env, now: number, newWord: () => string): Promise<unknown> {
	const db = env.DB;
	const secret = await setUp(db);
	// Addresses are only used to count attempts, and only as a scrambled value that changes daily.
	const ip = (await hmac(secret, `ip|${Math.floor(now / (24 * HOUR))}|${req.headers.get("CF-Connecting-IP") ?? "local"}`)).slice(0, 20);

	switch (path) {
		case "/captcha": {
			await limit(db, `captcha|${ip}`, 60, HOUR, now);
			const word = newWord();
			const id = `${now + CAPTCHA_LIFE}.${randomHex(12)}`;
			return { token: `${id}.${await hmac(secret, `captcha|${id}|${word}`)}`, svg: captchaSvg(word) };
		}

		case "/signup": {
			const name = username(body.username);
			const auth = authKey(body.auth);
			const key = wrappedKey(body.key);
			await limit(db, `signup|${ip}`, 20, HOUR, now);
			await checkCaptcha(db, secret, body.captcha, now);
			if (await db.prepare("SELECT 1 AS x FROM users WHERE username = ?").bind(name).first()) throw new Refuse(409, "taken");
			const { n } = (await db.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>())!;
			if (n >= Number(env.MAX_USERS ?? 200)) throw new Refuse(403, "full");
			const salt = randomHex(16);
			// ON CONFLICT covers two people taking the same name at the same moment.
			const row = await db
				.prepare("INSERT INTO users (username, auth_salt, auth_hash, wrapped_key, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT (username) DO NOTHING RETURNING id")
				.bind(name, salt, await sha(salt + auth), key, now)
				.first<{ id: number }>();
			if (!row) throw new Refuse(409, "taken");
			return { username: name, token: await newToken(db, row.id, now) };
		}

		case "/login": {
			const name = username(body.username);
			const auth = authKey(body.auth);
			await limit(db, `login|${ip}`, 60, HOUR, now);
			await limit(db, `login|${ip}|${name}`, 15, 15 * MINUTE, now);
			await limit(db, `login||${name}`, 100, HOUR, now);
			const user = await db.prepare("SELECT id, auth_salt, auth_hash, wrapped_key, seq, bytes FROM users WHERE username = ?").bind(name).first<User>();
			// Same work and same answer whether the name or the password is wrong.
			const ok = await proves(user ?? { auth_salt: "0".repeat(32), auth_hash: "0".repeat(64) }, auth);
			if (!user || !ok) throw new Refuse(401, "wrong_login");
			return { username: name, token: await newToken(db, user.id, now), key: user.wrapped_key };
		}

		case "/sync": {
			const { user } = await currentUser(db, req, now);
			return sync(db, user, body);
		}

		case "/password": {
			const { user, tokenHash } = await currentUser(db, req, now);
			await limit(db, `password|${user.id}`, 10, HOUR, now);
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
			await limit(db, `stats|${ip}`, 30, HOUR, now);
			const data = JSON.stringify(cleanStats(body.stats));
			const month = Math.floor(now / (30 * 24 * HOUR));
			await db.batch([
				db.prepare("DELETE FROM stats WHERE month < ?").bind(month - STATS_MONTHS),
				db.prepare("INSERT INTO stats (k, month, data) SELECT ?1, ?2, ?3 WHERE (SELECT COUNT(*) FROM stats) < ?4 OR EXISTS (SELECT 1 FROM stats WHERE k = ?1) ON CONFLICT (k) DO UPDATE SET month = excluded.month, data = excluded.data").bind(k, month, data, MAX_STATS),
			]);
			return {};
		}

		case "/stats/delete": {
			await db.prepare("DELETE FROM stats WHERE k = ?").bind(await statsKey(secret, body.id)).run();
			return {};
		}

		case "/logout": {
			const { tokenHash } = await currentUser(db, req, now);
			await db.prepare("DELETE FROM tokens WHERE hash = ?").bind(tokenHash).run();
			return {};
		}

		case "/delete": {
			const { user } = await currentUser(db, req, now);
			await limit(db, `password|${user.id}`, 10, HOUR, now);
			if (!(await proves(user, authKey(body.auth)))) throw new Refuse(403, "wrong_password");
			await db.batch(["DELETE FROM items WHERE user_id = ?", "DELETE FROM tokens WHERE user_id = ?", "DELETE FROM users WHERE id = ?"].map((s) => db.prepare(s).bind(user.id)));
			return {};
		}
	}
	throw new Refuse(404, "not_found");
}

async function statsKey(secret: string, id: unknown): Promise<string> {
	if (!isStr(id, /^[0-9a-f]{32}$/)) throw new Refuse(400, "bad_request");
	return hmac(secret, `stats|${id}`);
}

/** Rebuilt from checked numbers, so nothing but the documented stats can ever be stored. */
function cleanStats(x: unknown): unknown {
	const s = (typeof x === "object" && x !== null ? x : {}) as { days?: unknown; curve?: unknown; types?: unknown };
	const num = (v: unknown, lo: number, hi: number): number => {
		if (typeof v !== "number" || !(v >= lo && v <= hi)) throw new Refuse(400, "bad_request");
		return Math.round(v * 2) / 2;
	};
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
	if (!m || typeof c.answer !== "string" || Number(m[0]) <= now) throw new Refuse(400, "captcha");
	await db.prepare("DELETE FROM hits WHERE expires <= ?").bind(now).run();
	const used = await db.prepare("INSERT INTO hits (k, n, expires) VALUES (?, 1, ?) ON CONFLICT (k) DO NOTHING RETURNING k").bind(`used|${m[1]}`, Number(m[0])).first();
	const word = c.answer.replace(/\s/g, "").toUpperCase().slice(0, 20);
	if (!used || !same(await hmac(secret, `captcha|${m[0]}.${m[1]}|${word}`), m[2])) throw new Refuse(400, "captcha");
}

/**
 * One round trip: store what this device has, return what it has not seen. Items are
 * numbered per account in the order they arrive; `since` is the last number seen.
 */
async function sync(db: Database, user: User, body: Body): Promise<unknown> {
	const since = Number.isInteger(body.since) && (body.since as number) >= 0 ? (body.since as number) : 0;
	const push = Array.isArray(body.push) ? (body.push as { id?: unknown; blob?: unknown }[]) : [];
	if (push.length > MAX_PUSH) throw new Refuse(400, "bad_request");
	let bytes = 0;
	for (const p of push) {
		if (!isStr(p?.id, ITEM_ID)) throw new Refuse(400, "bad_request");
		if (p.blob !== null && (!isStr(p.blob, BASE64) || p.blob.length > MAX_BLOB)) throw new Refuse(400, "bad_request");
		bytes += p.blob === null ? 0 : (p.blob as string).length;
	}
	if (push.length) {
		if (user.bytes + bytes > MAX_BYTES) throw new Refuse(413, "account_full");
		// One batch is one transaction, so numbers are never handed out twice or out of order.
		await db.batch([
			db.prepare("UPDATE users SET seq = seq + ?, bytes = bytes + ? WHERE id = ?").bind(push.length, bytes, user.id),
			...push.map((p, i) =>
				db
					.prepare(
						// Deleted stays deleted: a device that missed the news cannot bring a game back.
						`INSERT INTO items (user_id, id, seq, blob) SELECT id, ?2, seq - ?3, ?4 FROM users WHERE id = ?1
						 ON CONFLICT (user_id, id) DO UPDATE SET seq = excluded.seq, blob = excluded.blob WHERE items.blob IS NOT NULL`,
					)
					.bind(user.id, p.id, push.length - 1 - i, p.blob ?? null),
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
