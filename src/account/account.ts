// The account on this device: create, log in, log out, and when to sync. Everything
// works without one; an account only adds a copy that other devices can fetch.

import { validateSettings } from "../core/generate";
import type { GameSettings, QuestionRecord } from "../core/types";
import { allQuestions, allSessions, bringBack, clearAll, clearHistory, clearIfSafe, deletionsDone, dropSessions, kvDelete, kvGet, kvSet, restoredDone, sessionIds, storeFetched, syncLists } from "../data/db";
import { isPlaying } from "../ui/play";
import { adoptSettings, APP_VERSION, DEFAULT_SETTINGS, invalidate, loadSettings, onLocalChange, saveSettings, store, storedSettings } from "../ui/store";
import { ACCOUNTS_URL, ApiError, call } from "./api";
import { deriveKeys, newDataKey, normaliseUsername, rewrapDataKey, sameKey, supported, unwrapDataKey } from "./crypto";
import { setShareLevel, shareIfDue, withdrawLater } from "./share";
import { freshState, type Local, sync, type SyncState } from "./sync";

interface Account {
	username: string;
	/** null once the server has logged this device out. */
	token: string | null;
	key: CryptoKey;
	wrapped: string;
	sync: SyncState;
	lastSync: number | null;
}

export type Status = { username: string; loggedOut: boolean; busy: boolean; lastSync: number | null; error: unknown } | null;

let account: Account | null = null;
let busy: Promise<void> | null = null;
let again = false;
let lastError: unknown = null;
let timer = 0;
let listener: (received: boolean) => void = () => {};

export const accountsAvailable = (): boolean => ACCOUNTS_URL !== "";
export { supported };

export function status(): Status {
	return account && { username: account.username, loggedOut: account.token === null, busy: busy !== null, lastSync: account.lastSync, error: lastError };
}

/** Called after every sync; `received` means games or settings on this device changed. */
export function onSync(fn: (received: boolean) => void): void {
	listener = fn;
}

/**
 * The account as it is on the device now. Another tab may have logged in or out or changed
 * the password since this one last looked, and what is stored is what counts.
 */
async function latest(): Promise<Account | null> {
	const before = account;
	const stored = before && ((await kvGet<Account>("account")) ?? null);
	if (account === before) account = stored; // else this tab changed it meanwhile
	return account;
}

/** Stops a sync that is still running after its account has left the device. */
async function stillOn(token: string): Promise<Account> {
	const a = await latest();
	if (a?.token !== token) throw new Error("the account changed during a sync");
	return a;
}

/** `changed` is called when games or settings from elsewhere have been stored. */
const local = (token: string, changed: () => void): Local => ({
	lists: syncLists,
	async load(ids) {
		if (ids.length === 0) return [];
		const want = new Set(ids);
		const [sessions, questions] = await Promise.all([allSessions(), allQuestions()]);
		const by = new Map<string, QuestionRecord[]>(ids.map((id) => [id, []]));
		for (const q of questions) by.get(q.sessionId)?.push(q);
		return sessions.filter((s) => want.has(s.id)).map((session) => ({ session, questions: by.get(session.id)! }));
	},
	async add(games) {
		await stillOn(token);
		const stored = await storeFetched(games.map((g) => g.session), games.flatMap((g) => g.questions));
		if (stored.length) changed();
		return stored;
	},
	async remove(ids) {
		await stillOn(token);
		const dropped = await dropSessions(ids);
		if (dropped.length) changed();
		return dropped;
	},
	settings: storedSettings,
	async applySettings(s) {
		const v = s.values as { game?: GameSettings };
		if (v.game && validateSettings(v.game) !== null) return;
		await stillOn(token);
		const sharedAs = store.settings.shareId;
		await adoptSettings(s.values, s.at);
		changed();
		// Sharing was changed on another device: nothing may stay behind under this one's old id.
		if (sharedAs && sharedAs !== store.settings.shareId) await withdrawLater(sharedAs);
	},
	deletionsDone,
	restoredDone,
	bringBack,
	async saveState(s) {
		const a = await stillOn(token);
		a.sync = s;
		await kvSet("account", a);
	},
});

/** Sync now. Calls made while one is running are answered by one more run after it. */
export function syncNow(): Promise<void> {
	clearTimeout(timer);
	timer = 0;
	if (busy) {
		again = true;
		return busy;
	}
	if (!account?.token) return Promise.resolve();
	busy = (async () => {
		let received = false;
		/** Whether everything went through, as opposed to there being nobody logged in any more. */
		let done = false;
		try {
			do {
				again = false;
				done = false;
				lastError = null;
				const a = await latest();
				const token = a?.token;
				if (!token) continue; // logged out in another tab
				try {
					await sync(a.sync, a.key, token, local(token, () => (received = true)), call, APP_VERSION);
					const now = await stillOn(token);
					now.lastSync = Date.now();
					await kvSet("account", now);
					done = true;
				} catch (e) {
					lastError = e;
					const now = await latest();
					if (now?.token !== token) {
						// Whatever went wrong has nothing to do with whoever is logged in now.
						lastError = null;
						again ||= !!now?.token;
						continue;
					}
					if (e instanceof ApiError && e.code === "logged_out") {
						now.token = null;
						await kvSet("account", now);
					} else if (!(e instanceof ApiError)) console.error("sync failed", e);
					break;
				}
			} while (again);
		} finally {
			busy = null;
			if (received) invalidate(true);
			listener(received);
			// Not unless all went well: games missing here would look deleted.
			if (done) void shareIfDue();
		}
	})();
	return busy;
}

/** Sync soon; several changes in a row make one request. Never during a game. */
export function syncSoon(ms = 400): void {
	if (!account?.token) return;
	clearTimeout(timer);
	timer = window.setTimeout(() => {
		timer = 0;
		if (isPlaying()) syncSoon(5000);
		else if (navigator.onLine !== false) void syncNow();
	}, ms);
}

/** Load the account and keep it in step from now on. Call once at start. */
export async function startAccount(): Promise<void> {
	if (!accountsAvailable()) return;
	account = (await kvGet<Account>("account")) ?? null;
	// Works without an account too; with one, it runs after each sync instead.
	if (!account?.token) setTimeout(() => void shareIfDue(), 3000);
	onLocalChange(() => syncSoon());
	window.addEventListener("online", () => syncSoon(300));
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") syncSoon(300);
		// Leaving with a change still waiting: send it while there is time.
		else if (timer && !isPlaying()) void syncNow();
	});
	syncSoon(300);
}

/**
 * The next person on this device must choose for themselves whether to share stats.
 * What the last one shared stays with their account's settings.
 */
async function forgetSharing(): Promise<void> {
	await loadSettings(); // it may have been switched on in another tab
	if (!store.settings.shareStats) return;
	store.settings.shareStats = false;
	store.settings.shareFull = false;
	store.settings.shareId = "";
	await saveSettings();
}

async function begin(a: Account): Promise<void> {
	await kvSet("owner", a.username);
	await kvSet("account", a);
	account = a;
	lastError = null;
	await syncNow();
}

/** Games on this device that were last in someone else's account, or null if there is no clash. */
export async function otherOwner(username: string): Promise<{ owner: string; games: number } | null> {
	const owner = await kvGet<string>("owner");
	if (!owner || owner === normaliseUsername(username)) return null;
	const games = (await sessionIds()).length;
	return games ? { owner, games } : null;
}

export async function signUp(username: string, password: string, captcha: { token: string; answer: string }, replace = false): Promise<void> {
	const keys = await deriveKeys(username, password);
	const { key, wrapped } = await newDataKey(keys.wrap);
	const r = await call<{ username: string; token: string }>("/signup", { username, auth: keys.auth, key: wrapped, captcha });
	if (replace) {
		await clearHistory(true);
		await forgetSharing();
	}
	await kvDelete("deletions");
	if (replace) invalidate(true);
	// This device's settings are the account's first ones.
	if (!(await kvGet<number>("settingsAt"))) await kvSet("settingsAt", Date.now());
	await begin({ username: r.username, token: r.token, key, wrapped, sync: freshState(), lastSync: null });
}

/** `replace`: drop the games on this device first (they belong to another account). */
export async function logIn(username: string, password: string, replace = false): Promise<void> {
	const keys = await deriveKeys(username, password);
	const r = await call<{ username: string; token: string; key: string }>("/login", { username, auth: keys.auth });
	const key = await unwrapDataKey(keys.wrap, r.key);
	// The same account again, after the server logged this device out: carry on where it was. If it was
	// deleted and made again under this name, its key is new, and nothing on the server is what it was.
	const before = account?.username === r.username && (await sameKey(account.key, key)) ? account : null;
	if (replace) {
		// First, or clearing would count as deleting the games from the account that was here.
		account = null;
		await kvDelete("account");
		await clearHistory(true);
		await forgetSharing();
	}
	// Otherwise, whatever was deleted before this login has nothing to do with this account.
	if (!before) {
		await kvDelete("deletions");
		// Settings follow the account, not whatever this device happened to have.
		await kvDelete("settingsAt");
	}
	invalidate(true);
	await begin({ username: r.username, token: r.token, key, wrapped: r.key, sync: before?.sync ?? freshState(), lastSync: before?.lastSync ?? null });
}

/** With `clear`, unsent games are sent first, and nothing is removed unless the account has every game. */
export async function logOut(clear: boolean): Promise<void> {
	const a = account;
	if (!a) return;
	if (clear) {
		if (!a.token) throw new ApiError("logged_out");
		await syncNow();
		if (lastError) throw lastError;
		// Logged out in another tab: whatever has been played since was sent nowhere.
		const now = await latest();
		if (now?.token !== a.token) throw new ApiError("logged_out");
		const missing = await clearIfSafe(now.sync.known, now.sync.settingsAt);
		if (missing.length) throw new ApiError(missing.some((id) => now.sync.asked?.includes(id)) ? "only_here" : "not_sent");
	}
	account = null;
	clearTimeout(timer);
	await kvDelete("account");
	if (clear) {
		await forgetSharing();
		invalidate(true);
	}
	if (a.token) await call("/logout", {}, a.token).catch(() => {}); // offline: the token simply expires
}

export async function changePassword(current: string, next: string): Promise<void> {
	const a = await latest();
	if (!a?.token) throw new ApiError("logged_out");
	const [was, now] = await Promise.all([deriveKeys(a.username, current), deriveKeys(a.username, next)]);
	const relock = (wrapped: string) => rewrapDataKey(was.wrap, now.wrap, wrapped);
	const wrapped = await relock(a.wrapped).catch(async () => {
		// Either that is the wrong password, or it was changed before and only the answer got lost.
		// Then the server has the key as it is now. (The log-in this makes ends with the change below.)
		const r = await call<{ key: string }>("/login", { username: a.username, auth: was.auth }).catch((e) => {
			throw e instanceof ApiError && e.code === "wrong_login" ? new ApiError("wrong_password") : e;
		});
		return relock(r.key);
	});
	await call("/password", { auth: was.auth, newAuth: now.auth, newKey: wrapped }, a.token);
	const kept = await latest();
	if (kept?.token === a.token) await kvSet("account", Object.assign(kept, { wrapped }));
}

/** Deletes the account and its online copy. Games on this device stay. */
export async function deleteAccount(password: string): Promise<void> {
	const a = account;
	if (!a?.token) throw new ApiError("logged_out");
	await call("/delete", { auth: (await deriveKeys(a.username, password)).auth }, a.token);
	account = null;
	clearTimeout(timer);
	await kvDelete("account");
	await kvDelete("owner");
}

/** Erase everything on this device and log out. The account's online copy stays; what was shared does not. */
export async function resetApp(): Promise<void> {
	await setShareLevel("off");
	const token = account?.token;
	account = null;
	clearTimeout(timer);
	if (token) await call("/logout", {}, token).catch(() => {});
	// Offline, what was shared is still to be deleted, and its id is the only way to do that later.
	const withdraw = await kvGet<string[]>("shareWithdraw");
	await clearAll();
	if (withdraw?.length) await kvSet("shareWithdraw", withdraw);
	invalidate();
	store.settings = structuredClone(DEFAULT_SETTINGS);
	await loadSettings();
}
