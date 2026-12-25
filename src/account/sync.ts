// Keeping games the same on every device. Games never change once played, so syncing
// is a union: fetch what is new, send what the server has not got. The device keeps a
// list of games the user deleted, and only those are deleted elsewhere. Any other game
// that goes missing here was lost (iOS can clear storage) and is fetched again.
//
// Order matters throughout: games are stored on the device before they are noted in
// `known`. The other way round, a crash in between would look like a deletion.
//
// Someone can delete a game, or import one from a backup file, at any moment, also in the
// middle of this or in another tab. So the lists are always read together, and storage checks
// them again in the same step in which it adds or removes a game. Where it is unclear whether
// a deletion or an import came last, the game stays: it can be deleted again, not found again.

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
	/** Ids of games that are here and that the server has said it has. */
	known: string[];
	/** Time stamp of the settings that the server has. */
	settingsAt: number;
	/**
	 * The version of the app that met items it could not read, null if there were none. They may be
	 * from a newer version, so everything is looked through again after an update. Missing in states
	 * saved before this was noted; those are looked through once as well.
	 */
	unread?: string | null;
	/** Imported games that the server, being an older version, did not take back. Asked again after an update. */
	asked?: string[];
}

export interface SharedSettings {
	at: number;
	values: Record<string, unknown>;
}

export interface Game {
	session: SessionRecord;
	questions: QuestionRecord[];
}

export interface Lists {
	/** Games on the device. */
	ids: string[];
	/** Games the user deleted here that the server has not confirmed yet. */
	deletions: string[];
	/** Games imported from a backup file that the account may have marked as deleted. */
	restored: string[];
}

/** What syncing needs from the device's storage. Each of these is one step: nothing comes in between. */
export interface Local {
	lists(): Promise<Lists>;
	load(ids: string[]): Promise<Game[]>;
	/** Not those in `deletions`. Returns the ids stored. */
	add(games: Game[]): Promise<string[]>;
	/** Not those in `restored`. Returns the ids removed. */
	remove(ids: string[]): Promise<string[]>;
	settings(): Promise<SharedSettings>;
	applySettings(s: SharedSettings): Promise<void>;
	deletionsDone(ids: string[]): Promise<void>;
	restoredDone(ids: string[]): Promise<void>;
	/** Adds to `restored` those that are here. */
	bringBack(ids: string[]): Promise<void>;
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

export const freshState = (): SyncState => ({ cursor: 0, known: [], settingsAt: 0, unread: null, asked: [] });

/** Same checks as importing a backup file: a damaged item is skipped, never stored. */
function valid(x: unknown, id: string): Game | null {
	const g = x as Game;
	if (!g?.session || !Array.isArray(g.questions) || g.session.id !== id) return null;
	const r = parseBackup(JSON.stringify(makeBackup([g.session], g.questions, {}, "")));
	return r.ok ? { session: r.sessions[0], questions: r.questions } : null;
}

interface Outgoing {
	id: string;
	blob: string | null;
	/** Take it back even if it was deleted. */
	back?: true;
}

export async function sync(state: SyncState, key: CryptoKey, token: string, local: Local, call: Call, app: string): Promise<{ state: SyncState; received: boolean }> {
	let received = false;
	let { cursor, settingsAt, unread } = state;
	/** This device has already carried out the deletions up to here. */
	const seen = cursor;
	const start = await local.lists();
	const [here, meant] = [new Set(start.ids), new Set(start.deletions)];
	let known = new Set(state.known);
	let asked = new Set(state.asked?.filter((id) => here.has(id)));
	if ([...known].some((id) => !here.has(id) && !meant.has(id))) {
		// Games vanished without being deleted: start over and fetch what is missing.
		known = new Set([...known].filter((id) => here.has(id)));
		cursor = 0;
	}
	if (unread !== null && unread !== app) {
		unread = null;
		// Version 1.7.2 noted games as known that the server had ignored, or that only an earlier account
		// of the same name had. The server says again which ones it has.
		known = new Set();
		asked = new Set();
		cursor = 0;
	}
	const save = () => {
		state = { cursor, known: [...known], settingsAt, unread, asked: [...asked] };
		return local.saveState(state);
	};

	/** Carry out what a page says. `before`: the lists as they were when it was asked for. `sent`: deletions asked for with it. */
	const take = async (page: Page, before: Lists, sent: ReadonlySet<string> = new Set()) => {
		const [here, deleted] = [new Set(before.ids), new Set(before.deletions)];
		const there: string[] = [];
		const games: Game[] = [];
		const gone: string[] = [];
		const back: string[] = [];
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
				// If the game is here although this device knew of the deletion, or asked for it just now,
				// it was imported again since.
				(it.seq <= seen || sent.has(it.id) ? back : gone).push(it.id);
			} else if (deleted.has(it.id)) continue; // about to be deleted there too
			else if (it.blob === undefined || here.has(it.id)) there.push(it.id);
			else {
				const g = valid(await openItem(key, it.id, it.blob).catch(() => null), it.id);
				if (g) games.push(g);
				else unread = app;
			}
		}
		if (games.length) there.push(...(await local.add(games)));
		if (back.length) await local.bringBack(back);
		const dropped = gone.length ? await local.remove(gone) : [];
		for (const id of there) known.add(id);
		for (const id of [...gone, ...back]) known.delete(id);
		received ||= games.length + dropped.length > 0;
		cursor = page.cursor;
		await save();
		// Imported before this page was asked for, and the account has them.
		const sure = before.restored.filter((id) => there.includes(id));
		if (sure.length) await local.restoredDone(sure);
		return page.items.map((it) => it.id);
	};

	const fetchAll = async () => {
		const ids: string[] = [];
		for (let more = true; more; ) {
			const before = await local.lists();
			const page = await call<Page>("/sync", { since: cursor }, token);
			ids.push(...(await take(page, before)));
			more = page.more;
		}
		return ids;
	};

	/** Send one request, and take what others have sent meanwhile. Returns the ids the server did not mention. */
	const send = async (batch: Outgoing[], before: Lists, sentAt = 0): Promise<Outgoing[]> => {
		const page = await call<Page>("/sync", { since: cursor, push: batch }, token);
		const sent = new Set(batch.filter((b) => b.blob === null).map((b) => b.id));
		for (const id of sent) known.delete(id);
		if (sent.size) await local.deletionsDone([...sent]);
		if (sentAt) settingsAt = sentAt;
		const heard = new Set(await take(page, before, sent));
		// Anything another device sent meanwhile that did not fit on this page.
		if (page.more) for (const id of await fetchAll()) heard.add(id);
		return batch.filter((b) => b.blob !== null && !heard.has(b.id));
	};

	await fetchAll();

	for (let now = await local.lists(); now.deletions.length; now = await local.lists()) await send(now.deletions.slice(0, PUSH).map((id) => ({ id, blob: null })), now);

	const mine = await local.settings();
	if (mine.at > settingsAt) await send([{ id: SETTINGS_ID, blob: await sealItem(key, SETTINGS_ID, mine) }], await local.lists(), mine.at);

	const now = await local.lists();
	const back = new Set(now.restored);
	const queue = now.ids.filter((id) => !asked.has(id) && (back.has(id) || !known.has(id)));
	let tooLong = false;
	while (queue.length) {
		const before = await local.lists();
		const games = await local.load(queue.splice(0, PUSH));
		const batch: Outgoing[] = [];
		for (let size = 0; games.length && size < PUSH_SIZE; ) {
			const g = games.shift()!;
			const blob = await sealItem(key, g.session.id, g);
			if (blob.length > LONGEST) {
				tooLong = true;
				continue;
			}
			batch.push({ id: g.session.id, blob, ...(back.has(g.session.id) ? { back: true } : {}) });
			size += blob.length;
		}
		queue.unshift(...games.map((g) => g.session.id));
		if (batch.length === 0) continue;
		const ignored = await send(batch, before);
		if (ignored.length === 0) continue;
		// The account has these as deleted, from before what this device has seen. So they came back
		// since: ask it to take them back. A server from before `back` does not. Then ask again after
		// the next update, not every time.
		for (const b of ignored) {
			if (b.back) asked.add(b.id);
			else queue.push(b.id);
			back.add(b.id);
		}
		await local.bringBack(ignored.map((b) => b.id));
		if (asked.size) unread = app;
		await save();
	}
	// Said only now, so that everything else is safe in the account first.
	if (tooLong) throw new ApiError("too_long");
	return { state, received };
}
