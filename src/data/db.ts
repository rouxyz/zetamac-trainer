// IndexedDB persistence: a tiny promise wrapper (no library). Local data is the
// only source of truth. Writes use put() with stable ids, so retries are idempotent.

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

/** Save a finished session and all its questions in one transaction (all or nothing). */
export async function saveSession(session: SessionRecord, questions: readonly QuestionRecord[]): Promise<void> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions"], "readwrite");
	tx.objectStore("sessions").put(session);
	const qs = tx.objectStore("questions");
	for (const q of questions) qs.put(q);
	await done(tx);
}

export async function allSessions(): Promise<SessionRecord[]> {
	const db = await openDb();
	const rows = await req(db.transaction("sessions").objectStore("sessions").getAll());
	return (rows as SessionRecord[]).sort((a, b) => a.endedAt - b.endedAt);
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
	return (await req(db.transaction("sessions").objectStore("sessions").get(id))) as SessionRecord | undefined;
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

export async function restored(): Promise<string[]> {
	return (await kvGet<string[]>("restored")) ?? [];
}

export async function restoredDone(ids: readonly string[]): Promise<void> {
	await dropFrom("restored", ids);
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
	tx.objectStore("sessions").delete(id);
	// Delete inside the request callback (not after an await) so the transaction
	// is guaranteed to still be active in every engine.
	const keysReq = tx.objectStore("questions").index("sessionId").getAllKeys(IDBKeyRange.only(id));
	keysReq.onsuccess = () => {
		for (const k of keysReq.result) tx.objectStore("questions").delete(k);
	};
	await done(tx);
}

/** Several sessions at once, on word from another device (so not noted as a deletion here). */
export async function dropSessions(ids: readonly string[]): Promise<void> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions"], "readwrite");
	const qs = tx.objectStore("questions");
	for (const id of ids) {
		tx.objectStore("sessions").delete(id);
		const keysReq = qs.index("sessionId").getAllKeys(IDBKeyRange.only(id));
		keysReq.onsuccess = () => {
			for (const k of keysReq.result) qs.delete(k);
		};
	}
	await done(tx);
}

/** Delete all sessions and questions; keep settings. */
export async function clearHistory(): Promise<void> {
	const db = await openDb();
	const tx = db.transaction(["sessions", "questions", "kv"], "readwrite");
	noteDeletions(tx, "all");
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
