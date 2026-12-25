// A whole device for tests: the app's own storage, settings, account and sharing code
// with only the browser around it faked, talking to the real server code. Each device
// has its own copy of the modules, as if it were another phone or another tab.

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { vi } from "vitest";
import { createWorker, type Env } from "../server/accounts";
import { localDatabase } from "../server/dev";

const SERVER = "http://accounts.test";

export function cloud(over: Partial<Env> = {}) {
	const env: Env = { DB: localDatabase(), ORIGINS: "", ...over };
	const worker = createWorker(() => "MUKAPE");
	/** `before` runs as a request leaves, `after` once the server has dealt with it; throw in either to lose it there. */
	const net = { before: async (_path: string) => {}, after: async (_path: string) => {} };
	const fetch = async (url: string, init: RequestInit) => {
		const path = url.slice(SERVER.length);
		await net.before(path);
		const r = await worker.fetch(new Request(url, init), env);
		await net.after(path);
		return r;
	};
	const rows = async (sql: string) => Object.values((await env.DB.prepare(sql).first<Record<string, number>>())!)[0];
	return { env, net, fetch, rows };
}
export type Cloud = ReturnType<typeof cloud>;

/** The server as it was before it could take deleted games back. */
export function olderCloud() {
	const c = cloud();
	const send = c.fetch;
	c.fetch = (url, init) => send(url, { ...init, body: init.body && String(init.body).replaceAll('"back":true', '"other":true') });
	return c;
}
export const lost = async (): Promise<void> => {
	throw new TypeError("connection lost");
};

/** `disk`: the storage of an earlier device, to open the app there again or in a second tab. */
export async function device(c: Cloud, disk = new IDBFactory()) {
	vi.resetModules();
	vi.stubEnv("VITE_ACCOUNTS_URL", SERVER);
	vi.stubGlobal("fetch", c.fetch);
	vi.stubGlobal("indexedDB", disk);
	vi.stubGlobal("document", { addEventListener() {}, visibilityState: "visible", documentElement: { dataset: {} }, querySelector: () => null });
	vi.stubGlobal("window", { addEventListener() {}, setTimeout, clearTimeout });
	const db = await import("../src/data/db");
	await db.openDb(); // the connection is kept, so another device can take over `indexedDB` now
	const { data, importBackup, invalidate, store, storedSettings, loadSettings, saveSettings } = await import("../src/ui/store");
	const account = await import("../src/account/account");
	const share = await import("../src/account/share");
	const { recoverDrafts } = await import("../src/ui/play");
	await loadSettings();
	await account.startAccount();
	const signUp = async (name: string, password: string, replace = false) => {
		const r = await c.fetch(`${SERVER}/captcha`, { method: "POST" });
		await account.signUp(name, password, { token: ((await r.json()) as { token: string }).token, answer: "MUKAPE" }, replace);
	};
	const games = async () => (await db.sessionIds()).sort();
	return { ...db, ...account, ...share, signUp, games, disk, data, importBackup, invalidate, store, storedSettings, loadSettings, saveSettings, recoverDrafts };
}
