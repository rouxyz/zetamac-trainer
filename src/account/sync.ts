// Keeping games the same on every device. Games never change once played, so syncing
// is a union: fetch what is new, send what the server has not got. The device keeps a
// list of games the user deleted, and only those are deleted elsewhere. Any other game
// that goes missing here was lost (iOS can clear storage) and is fetched again.
//
// Order matters throughout: games are stored on the device before they are noted in
// `known`. The other way round, a crash in between would look like a deletion.

import { makeBackup, parseBackup } from "../data/backup";
import type { QuestionRecord, SessionRecord } from "../core/types";
import { ApiError, type Call } from "./api";
import { openItem, sealItem } from "./crypto";

/** Must not exceed MAX_PUSH in server/accounts.ts. */
const PUSH = 40;
/** No more games go into a request once it is this long: with one more of the longest kind it stays under MAX_BODY there. */
const PUSH_SIZE = 1_200_000;
/** MAX_BLOB there. A game gets near it only after about an hour. */
const LONGEST = 200_000;
const SETTINGS_ID = "settings";

export interface SyncState {
	/** Last item number seen from the server. */
	cursor: number;
	/** Ids of games that exist both here and on the server. */
	known: string[];
	/** Time stamp of the settings that the server has. */
	settingsAt: number;
	/**
	 * The version of the app that met items it could not read, null if there were none. They may be
	 * from a newer version, so everything is looked through again after an update. Missing in states
	 * saved before this was noted; those are looked through once as well.
	 */
	unread?: string | null;
}

export interface SharedSettings {
	at: number;
	values: Record<string, unknown>;
}

export interface Game {
	session: SessionRecord;
	questions: QuestionRecord[];
}

/** What syncing needs from the device's storage. */
export interface Local {
	ids(): Promise<string[]>;
	load(ids: string[]): Promise<Game[]>;
	add(games: Game[]): Promise<void>;
	remove(ids: string[]): Promise<void>;
	settings(): Promise<SharedSettings>;
	applySettings(s: SharedSettings): Promise<void>;
	/** Games the user deleted here that the server has not confirmed yet. */
	deletions(): Promise<string[]>;
	deletionsDone(ids: string[]): Promise<void>;
	/** Games imported from a backup file that the account may have marked as deleted. */
	restored(): Promise<string[]>;
	restoredDone(ids: string[]): Promise<void>;
	saveState(s: SyncState): Promise<void>;
}

interface Item {
	id: string;
	seq: number;
	/** null = deleted. Missing = exactly what this request sent. */
	blob?: string | null;
}
interface Page {
	items: Item[];
	cursor: number;
	more: boolean;
}

export const freshState = (): SyncState => ({ cursor: 0, known: [], settingsAt: 0, unread: null });

/** Same checks as importing a backup file: a damaged item is skipped, never stored. */
function valid(x: unknown, id: string): Game | null {
	const g = x as Game;
	if (!g?.session || !Array.isArray(g.questions) || g.session.id !== id) return null;
	const r = parseBackup(JSON.stringify(makeBackup([g.session], g.questions, {}, "")));
	return r.ok ? { session: r.sessions[0], questions: r.questions } : null;
}

export async function sync(state: SyncState, key: CryptoKey, token: string, local: Local, call: Call, app: string): Promise<{ state: SyncState; received: boolean }> {
	let received = false;
	let { cursor, settingsAt, unread } = state;
	let here = new Set(await local.ids());
	let known = new Set(state.known);
	const meant = new Set(await local.deletions());
	if ([...known].some((id) => !here.has(id) && !meant.has(id))) {
		// Games vanished without being deleted: start over and fetch what is missing.
		known = new Set([...known].filter((id) => here.has(id)));
		cursor = 0;
	}
	if (unread !== null && unread !== app) {
		unread = null;
		cursor = 0;
	}
	const save = () => {
		state = { cursor, known: [...known], settingsAt, unread };
		return local.saveState(state);
	};

	const take = async (page: Page) => {
		const games: Game[] = [];
		const gone: string[] = [];
		const deleted = new Set(await local.deletions());
		const wanted = new Set(await local.restored());
		for (const it of page.items) {
			if (it.id === SETTINGS_ID) {
				if (!it.blob) continue;
				const s = (await openItem(key, it.id, it.blob).catch(() => null)) as SharedSettings | null;
				if (s && typeof s.at === "number" && s.at > (await local.settings()).at) {
					await local.applySettings(s);
					received = true;
				}
				// Older than ours if two devices sent theirs at the same moment: then ours goes again.
				if (typeof s?.at === "number") settingsAt = s.at;
			} else if (it.blob === null) {
				// Deleted before it was imported here again: it goes back to the account below.
				if (wanted.has(it.id) && here.has(it.id)) known.delete(it.id);
				else gone.push(it.id);
			}
			else if (deleted.has(it.id)) continue; // about to be deleted there too
			else if (it.blob === undefined || here.has(it.id)) known.add(it.id);
			else {
				const g = valid(await openItem(key, it.id, it.blob).catch(() => null), it.id);
				if (g) games.push(g);
				else unread = app;
			}
		}
		if (games.length) await local.add(games);
		const drop = gone.filter((id) => here.has(id));
		if (drop.length) await local.remove(drop);
		for (const g of games) {
			here.add(g.session.id);
			known.add(g.session.id);
		}
		for (const id of gone) {
			here.delete(id);
			known.delete(id);
		}
		received ||= games.length + drop.length > 0;
		cursor = page.cursor;
		await save();
		const back = page.items.filter((it) => it.blob !== null && wanted.has(it.id)).map((it) => it.id);
		if (back.length) await local.restoredDone(back);
	};

	for (let more = true; more; ) {
		const page = await call<Page>("/sync", { since: cursor }, token);
		await take(page);
		more = page.more;
	}

	// Look again: a game may have been finished or deleted while fetching.
	const deletions = await local.deletions();
	here = new Set(await local.ids());
	const out: { id: string; blob: string | null; back?: true }[] = deletions.map((id) => ({ id, blob: null }));
	const mine = await local.settings();
	if (mine.at > settingsAt) out.push({ id: SETTINGS_ID, blob: await sealItem(key, SETTINGS_ID, mine) });
	const fresh = [...here].filter((id) => !known.has(id));
	const restored = new Set(await local.restored());
	// Imported again before the account had even heard of the deletion: it still has these.
	if (unread === null && restored.size) await local.restoredDone([...restored].filter((id) => known.has(id)));
	let tooLong = false;
	while (out.length || fresh.length) {
		const batch = out.splice(0, PUSH);
		const games = await local.load(fresh.splice(0, PUSH - batch.length));
		for (let size = 0; games.length && size < PUSH_SIZE; ) {
			const g = games.shift()!;
			const blob = await sealItem(key, g.session.id, g);
			if (blob.length > LONGEST) {
				tooLong = true;
				continue;
			}
			batch.push({ id: g.session.id, blob, ...(restored.has(g.session.id) ? { back: true } : {}) });
			size += blob.length;
		}
		fresh.unshift(...games.map((g) => g.session.id));
		if (batch.length === 0) continue;
		const page = await call<Page>("/sync", { since: cursor, push: batch }, token);
		for (const b of batch) {
			if (b.id === SETTINGS_ID) settingsAt = mine.at;
			else if (b.blob === null) known.delete(b.id);
			// Also when the server ignored it because the game was deleted elsewhere:
			// sending it again would not change that.
			else known.add(b.id);
		}
		const passedOn = batch.filter((b) => b.blob === null).map((b) => b.id);
		if (passedOn.length) await local.deletionsDone(passedOn);
		await take(page);
		// Anything another device sent meanwhile that did not fit on this page.
		for (let more = page.more; more; ) {
			const p = await call<Page>("/sync", { since: cursor }, token);
			await take(p);
			more = p.more;
		}
		if (batch.some((b) => b.back)) {
			// A server from before `back` leaves them deleted. Ask again after the next update, not every time.
			const left = new Set(await local.restored());
			if (batch.some((b) => left.has(b.id))) {
				unread = app;
				await save();
			}
		}
	}
	// Said only now, so that everything else is safe in the account first.
	if (tooLong) throw new ApiError("too_long");
	return { state, received };
}
