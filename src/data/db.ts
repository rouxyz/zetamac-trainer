// IndexedDB persistence: a tiny promise wrapper (no library). Local data is the
// only source of truth. Writes use put() with stable ids, so retries are idempotent.

import { asPlayed } from "../core/played";
import type { QuestionRecord, SessionRecord } from "../core/types";

const DB_NAME = "zetadrill";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function req<T>(r: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});
}

function done(tx: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
		tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
	});
}

export function openDb(): Promise<IDBDatabase> {
	if (dbPromise) return dbPromise;
	dbPromise = new Promise((resolve, reject) => {
		const r = indexedDB.open(DB_NAME, DB_VERSION);
		r.onupgradeneeded = () => {
			const db = r.result;
			if (!db.objectStoreNames.contains("sessions")) {
				const s = db.createObjectStore("sessions", { keyPath: "id" });
				s.createIndex("endedAt", "endedAt");
			}
			if (!db.objectStoreNames.contains("questions")) {
				const q = db.createObjectStore("questions", { keyPath: "id" });
				q.createIndex("sessionId", "sessionId");
				q.createIndex("shownAt", "shownAt");
			}
			if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
		};
		r.onsuccess = () => {
			const db = r.result;
			// Another tab upgraded the schema: close so it can proceed; reopen lazily.
			db.onversionchange = () => {
				db.close();
				dbPromise = null;
			};
			// Closed by the browser: iOS does that to pages in the background, others when storage is
			// cleared. Every later save would fail on the dead connection, so open a new one next time.
			db.onclose = () => (dbPromise = null);
			resolve(db);
		};
		r.onerror = () => {
			dbPromise = null;
			reject(r.error);
		};
		r.onblocked = () => console.warn("IndexedDB upgrade blocked by another tab");
	});
	return dbPromise;
}

/**
 * Save a finished session and all its questions in one transaction (all or nothing). Parts of the
 * same game that were recovered earlier, "<id>-<answers>", make way for it (recoverDrafts in src/ui/play.ts).
 */
export async function saveSession(session: SessionRecord, questions: readonly QuestionRecord[]): Promise<void> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions", "kv"], "readwrite");
	const parts = tx.objectStore("sessions").getAllKeys(IDBKeyRange.bound(`${session.id}-`, `${session.id}-\uffff`));
	parts.onsuccess = () => {
		if (parts.result.length === 0) return;
		noteDeletions(tx, parts.result as string[]);
		for (const id of parts.result) remove(tx, id as string);
	};
	tx.objectStore("sessions").put(session);
	const qs = tx.objectStore("questions");
	for (const q of questions) qs.put(q);
	await done(tx);
}

export async function allSessions(): Promise<SessionRecord[]> {
	const db = await openDb();
	const rows = await req(db.transaction("sessions").objectStore("sessions").getAll());
	return (rows as SessionRecord[]).map(asPlayed).sort((a, b) => a.endedAt - b.endedAt);
}

export async function allQuestions(): Promise<QuestionRecord[]> {
	const db = await openDb();
	const rows = await req(db.transaction("questions").objectStore("questions").getAll());
	return (rows as QuestionRecord[]).sort((a, b) => a.shownAt - b.shownAt || a.idx - b.idx);
}

export async function sessionQuestions(sessionId: string): Promise<QuestionRecord[]> {
	const db = await openDb();
	const rows = await req(
		db.transaction("questions").objectStore("questions").index("sessionId").getAll(IDBKeyRange.only(sessionId)),
	);
	return (rows as QuestionRecord[]).sort((a, b) => a.idx - b.idx);
}

export async function getSession(id: string): Promise<SessionRecord | undefined> {
	const db = await openDb();
	const s = (await req(db.transaction("sessions").objectStore("sessions").get(id))) as SessionRecord | undefined;
	return s && asPlayed(s);
}

/**
 * With an account, keep the ids of games the user deleted until the server has heard
 * about them (src/account/sync.ts). Same transaction as the deletion itself. `keep`
 * holds ids that are being put back.
 */
function noteDeletions(tx: IDBTransaction, ids: "all" | readonly string[], keep: ReadonlySet<string> = new Set()): void {
	const kv = tx.objectStore("kv");
	const add = (gone: readonly string[]) => {
		const old = kv.get("deletions");
		old.onsuccess = () => kv.put([...new Set([...((old.result as string[] | undefined) ?? []), ...gone])].filter((id) => !keep.has(id)), "deletions");
	};
	const account = kv.get("account");
	account.onsuccess = () => {
		if (!account.result) return;
		if (ids !== "all") return add(ids);
		// Still there: requests in one transaction run in the order they were made.
		allKeys!.onsuccess = () => add(allKeys!.result as string[]);
	};
	const allKeys = ids === "all" ? tx.objectStore("sessions").getAllKeys() : null;
}

/**
 * Games that come from a backup file and were not on this device before. If they had been
 * deleted, the account is asked to take them back (src/account/sync.ts). They stay noted
 * until it has them. Must be called before they are written, in the same transaction.
 */
function noteRestored(tx: IDBTransaction, ids: readonly string[]): void {
	const kv = tx.objectStore("kv");
	const here = tx.objectStore("sessions").getAllKeys();
	const old = kv.get("restored");
	old.onsuccess = () => {
		const had = new Set(here.result as string[]);
		const now = [...new Set([...((old.result as string[] | undefined) ?? []), ...ids.filter((id) => !had.has(id))])];
		if (now.length) kv.put(now, "restored");
	};
}

/** What syncing goes by, read in one step: a game cannot be deleted or imported in between. */
export async function syncLists(): Promise<{ ids: string[]; deletions: string[]; restored: string[] }> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "kv"]);
	const kv = tx.objectStore("kv");
	const all = [tx.objectStore("sessions").getAllKeys(), kv.get("deletions"), kv.get("restored")].map((r) => req(r as IDBRequest<string[] | undefined>));
	const [ids, deletions, restored] = await Promise.all(all);
	return { ids: ids!, deletions: deletions ?? [], restored: restored ?? [] };
}

/** The account has these; forget that they were imported. */
export async function restoredDone(ids: readonly string[]): Promise<void> {
	await dropFrom("restored", ids);
}

/** Note games that are here as imported, although the import itself did not (src/account/sync.ts). */
export async function bringBack(ids: readonly string[]): Promise<void> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "kv"], "readwrite");
	const here = tx.objectStore("sessions").getAllKeys();
	const old = tx.objectStore("kv").get("restored");
	old.onsuccess = () => {
		const back = ids.filter((id) => (here.result as string[]).includes(id));
		if (back.length) tx.objectStore("kv").put([...new Set([...((old.result as string[] | undefined) ?? []), ...back])], "restored");
	};
	await done(tx);
}

export async function deletions(): Promise<string[]> {
	return (await kvGet<string[]>("deletions")) ?? [];
}

/** The server knows about these; forget them, keeping any added meanwhile. */
export async function deletionsDone(ids: readonly string[]): Promise<void> {
	await dropFrom("deletions", ids);
}

async function dropFrom(key: "deletions" | "restored", ids: readonly string[]): Promise<void> {
	const db = await openDb();
	const tx = db.transaction("kv", "readwrite");
	const kv = tx.objectStore("kv");
	const old = kv.get(key);
	old.onsuccess = () => kv.put(((old.result as string[] | undefined) ?? []).filter((id) => !ids.includes(id)), key);
	await done(tx);
}

export async function sessionIds(): Promise<string[]> {
	const db = await openDb();
	return (await req(db.transaction("sessions").objectStore("sessions").getAllKeys())) as string[];
}

export async function deleteSession(id: string): Promise<void> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions", "kv"], "readwrite");
	noteDeletions(tx, [id]);
	remove(tx, id);
	await done(tx);
}

function remove(tx: IDBTransaction, id: string): void {
	tx.objectStore("sessions").delete(id);
	// Delete inside the request callback (not after an await) so the transaction
	// is guaranteed to still be active in every engine.
	const keysReq = tx.objectStore("questions").index("sessionId").getAllKeys(IDBKeyRange.only(id));
	keysReq.onsuccess = () => {
		for (const k of keysReq.result) tx.objectStore("questions").delete(k);
	};
}

/** Games from the account, except those deleted here in the meantime. Returns the ones stored. */
export async function storeFetched(sessions: readonly SessionRecord[], questions: readonly QuestionRecord[]): Promise<string[]> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions", "kv"], "readwrite");
	const stored = new Set(sessions.map((s) => s.id));
	const deleted = tx.objectStore("kv").get("deletions");
	deleted.onsuccess = () => {
		for (const id of (deleted.result as string[] | undefined) ?? []) stored.delete(id);
		for (const s of sessions) if (stored.has(s.id)) tx.objectStore("sessions").put(s);
		for (const q of questions) if (stored.has(q.sessionId)) tx.objectStore("questions").put(q);
	};
	await done(tx);
	return [...stored];
}

/**
 * Several sessions at once, on word from another device (so not noted as a deletion here).
 * Not those that came from a backup file since. Returns the ones that were removed.
 */
export async function dropSessions(ids: readonly string[]): Promise<string[]> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions", "kv"], "readwrite");
	const [ss, qs] = [tx.objectStore("sessions"), tx.objectStore("questions")];
	let dropped: string[] = [];
	const here = ss.getAllKeys();
	const restored = tx.objectStore("kv").get("restored");
	restored.onsuccess = () => {
		const [there, keep] = [new Set(here.result as string[]), new Set((restored.result as string[] | undefined) ?? [])];
		dropped = ids.filter((id) => there.has(id) && !keep.has(id));
		for (const id of dropped) {
			ss.delete(id);
			const keysReq = qs.index("sessionId").getAllKeys(IDBKeyRange.only(id));
			keysReq.onsuccess = () => {
				for (const k of keysReq.result) qs.delete(k);
			};
		}
	};
	await done(tx);
	return dropped;
}

/** People's own pictures (src/ui/pictures.ts). They go when the device is cleared or someone else takes over. */
const PICTURES = ["picture:home", "picture:play"];

/** Unfinished games: `draft`, or one key for each that begins with `draft:`. */
function dropDrafts(kv: IDBObjectStore): void {
	const keys = kv.getAllKeys();
	keys.onsuccess = () => {
		for (const k of keys.result) if (k === "draft" || String(k).startsWith("draft:")) kv.delete(k);
	};
}

/**
 * Log out and leave nothing behind, all in one step, but only if the account has everything:
 * every game here is one of `safe`, and the settings are no newer than `settingsAt`.
 * Otherwise nothing changes, and what is missing there is returned.
 */
export async function clearIfSafe(safe: readonly string[], settingsAt: number): Promise<string[]> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions", "kv"], "readwrite");
	let missing: string[] = [];
	const kv = tx.objectStore("kv");
	const here = tx.objectStore("sessions").getAllKeys();
	const at = kv.get("settingsAt");
	at.onsuccess = () => {
		const ok = new Set(safe);
		missing = (here.result as string[]).filter((id) => !ok.has(id));
		if (((at.result as number | undefined) ?? 0) > settingsAt) missing.push("settings");
		if (missing.length) return;
		for (const s of ["sessions", "questions"]) tx.objectStore(s).clear();
		for (const k of ["account", "owner", "deletions", "restored", ...PICTURES]) kv.delete(k);
		dropDrafts(kv);
	};
	await done(tx);
	return missing;
}

/** Delete all sessions and questions; keep settings. `handOver`: someone else's turn on this device, so unfinished games and pictures too. */
export async function clearHistory(handOver = false): Promise<void> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions", "kv"], "readwrite");
	noteDeletions(tx, "all");
	if (handOver) {
		dropDrafts(tx.objectStore("kv"));
		for (const k of PICTURES) tx.objectStore("kv").delete(k);
	}
	tx.objectStore("sessions").clear();
	tx.objectStore("questions").clear();
	await done(tx);
}

/** Delete everything, settings included. */
export async function clearAll(): Promise<void> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions", "kv"], "readwrite");
	for (const s of ["sessions", "questions", "kv"]) tx.objectStore(s).clear();
	await done(tx);
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
	const db = await openDb();
	return (await req(db.transaction("kv").objectStore("kv").get(key))) as T | undefined;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
	const db = await openDb();
	const tx = db.transaction("kv", "readwrite");
	tx.objectStore("kv").put(value, key);
	tx.commit(); // at once: a page that is closing may not get another turn to do it
	await done(tx);
}

/** Several values at once, as they were at one moment. */
export async function kvRead(...keys: string[]): Promise<unknown[]> {
	const db = await openDb();
	const kv = db.transaction("kv").objectStore("kv");
	return Promise.all(keys.map((k) => req(kv.get(k))));
}

/** Change values depending on what they are, in one step. */
export async function kvUpdate(keys: readonly string[], change: (old: unknown[]) => Record<string, unknown>): Promise<void> {
	const db = await openDb();
	const tx = db.transaction("kv", "readwrite");
	const kv = tx.objectStore("kv");
	const old = keys.map((k) => kv.get(k));
	old[old.length - 1].onsuccess = () => {
		for (const [k, v] of Object.entries(change(old.map((r) => r.result)))) kv.put(v, k);
	};
	await done(tx);
}

export async function kvDelete(key: string): Promise<void> {
	const db = await openDb();
	const tx = db.transaction("kv", "readwrite");
	tx.objectStore("kv").delete(key);
	await done(tx);
}

export async function kvAll(): Promise<Record<string, unknown>> {
	const db = await openDb();
	const store = db.transaction("kv").objectStore("kv");
	const [keys, values] = await Promise.all([req(store.getAllKeys()), req(store.getAll())]);
	const out: Record<string, unknown> = {};
	keys.forEach((k, i) => (out[String(k)] = values[i]));
	return out;
}

/** Bulk write used by import (one transaction; nothing is written if any put fails). `fromFile`: not from the account. */
export async function bulkPut(
	sessions: readonly SessionRecord[],
	questions: readonly QuestionRecord[],
	kv: Record<string, unknown> | null,
	replace: boolean,
	fromFile = false,
): Promise<void> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions", "kv"], "readwrite");
	noteDeletions(tx, replace ? "all" : [], new Set(sessions.map((s) => s.id)));
	if (fromFile) noteRestored(tx, sessions.map((s) => s.id));
	if (replace) for (const s of ["sessions", "questions"]) tx.objectStore(s).clear();
	for (const s of sessions) tx.objectStore("sessions").put(s);
	for (const q of questions) tx.objectStore("questions").put(q);
	if (kv) for (const [k, v] of Object.entries(kv)) tx.objectStore("kv").put(v, k);
	await done(tx);
}

/** Test hook: forget the cached connection (fake-indexeddb resets between tests). */
export function _resetDbForTests(): void {
	dbPromise = null;
}
