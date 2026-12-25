// Sending and withdrawing what people choose to share (src/engine/share.ts). It goes
// to the server under a random id made when sharing is switched on. The id is separate
// from any account, no log-in is sent with it, and it exists so that switching off can
// delete what was shared.

import type { QuestionRecord } from "../core/types";
import { kvGet, kvSet } from "../data/db";
import { type SharedGame, sharedGame, sharedStats } from "../engine/share";
import { startOfDay } from "../engine/trajectory";
import { data, saveSettings, store, storedSettings } from "../ui/store";
import { ACCOUNTS_URL, ApiError, call } from "./api";

export type ShareLevel = "off" | "averages" | "everything";
/** These three must not exceed the server's limits (server/accounts.ts). */
export const PUSH = 20;
const PUSH_QUESTIONS = 4000;
export const MAX_GAMES = 2000;

const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
/** kv `sharedOn`: which id was last sent from this device, and on what day. */
const stamp = (id: string) => `${id}|${new Date().toDateString()}`;

export function shareLevel(): ShareLevel {
	return !store.settings.shareStats ? "off" : store.settings.shareFull ? "everything" : "averages";
}

async function digest(text: string): Promise<string> {
	return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Every game as it would be shared (the newest, if there are thousands). The key is a one-way mix of the sharing id and the
 * game's own id: the account server also sees game ids, and the two must not match up.
 */
export async function shareableGames(id: string): Promise<{ g: string; game: SharedGame }[]> {
	const { sessions, questions } = await data();
	const by = new Map<string, QuestionRecord[]>();
	for (const q of questions) {
		const qs = by.get(q.sessionId);
		if (qs) qs.push(q);
		else by.set(q.sessionId, [q]);
	}
	const offset = Number.parseInt((await digest(`${id}|day`)).slice(0, 8), 16) % 10_000;
	const out: { g: string; game: SharedGame }[] = [];
	let end: number | null = null;
	let day = 0;
	let n = 0;
	for (const s of [...sessions].sort((a, b) => a.startedAt - b.startedAt)) {
		const qs = by.get(s.id) ?? [];
		n = startOfDay(s.startedAt) === day ? n + 1 : 0;
		day = startOfDay(s.startedAt);
		if (qs.length) out.push({ g: (await digest(`${id}|${s.id}`)).slice(0, 32), game: sharedGame(s, qs, end, offset, n) });
		end = s.endedAt;
	}
	return out.slice(-MAX_GAMES);
}

/** The next games to send in one request: at most PUSH, and not too big together. */
export function nextBatch<T extends { game: SharedGame }>(waiting: T[]): T[] {
	const batch = waiting.splice(0, 1);
	let size = batch[0]?.game.q.length ?? 0;
	while (waiting.length && batch.length < PUSH && size + waiting[0].game.q.length <= PUSH_QUESTIONS) {
		size += waiting[0].game.q.length;
		batch.push(waiting.shift()!);
	}
	return batch;
}

/** Delete what was shared under this id, now or as soon as the device is online. */
export async function withdrawLater(id: string): Promise<void> {
	const ids = (await kvGet<string[]>("shareWithdraw")) ?? [];
	if (!ids.includes(id)) await kvSet("shareWithdraw", [...ids, id]);
}

async function withdraw(): Promise<void> {
	for (const id of (await kvGet<string[]>("shareWithdraw")) ?? []) {
		await call("/stats/delete", { id });
		// Read again: another id may have been added meanwhile.
		await kvSet("shareWithdraw", ((await kvGet<string[]>("shareWithdraw")) ?? []).filter((x) => x !== id));
	}
}

async function sendGames(id: string): Promise<void> {
	const games = await shareableGames(id);
	const { have } = await call<{ have: string[] }>("/stats/games", { id });
	const there = new Set(have);
	const here = new Set(games.map((x) => x.g));
	const add = games.filter((x) => !there.has(x.g));
	// A game deleted here is deleted from what was shared.
	const remove = have.filter((g) => !here.has(g));
	const on = () => store.settings.shareFull && store.settings.shareId === id;
	// First and by themselves: they make room, and must go through even when no more games are taken.
	while (remove.length && on()) await call("/stats/games", { id, add: [], remove: remove.splice(0, 200) });
	while (add.length && on()) await call("/stats/games", { id, add: nextBatch(add) });
}

let running: Promise<void> = Promise.resolve();

/**
 * At most once a day; quietly does nothing when off, offline or too early. One at a
 * time, so that a deletion is never overtaken by something still being sent.
 */
export function shareIfDue(force = false): Promise<void> {
	running = running.catch(() => {}).then(() => shareOnce(force));
	return running;
}

async function shareOnce(force: boolean): Promise<void> {
	if (!ACCOUNTS_URL || navigator.onLine === false) return;
	const id = store.settings.shareId;
	try {
		await withdraw();
		// Changed in another tab, or gone with a log-out there: then this tab has no say in it.
		if ((await storedSettings()).values.shareId !== store.settings.shareId) return;
		const { shareStats, shareFull, shareId } = store.settings;
		const last = (await kvGet<string>("sharedOn")) ?? "";
		if (!shareStats || !shareId || (!force && last === stamp(shareId))) return;
		const stats = sharedStats((await data()).coach);
		if (store.settings.shareId !== shareId) return;
		if (!stats) {
			// Too little to share. If there was more before, it was deleted here, so delete it there too.
			if (!last.startsWith(shareId)) return;
			store.settings.shareId = newId();
			await saveSettings();
			await withdrawLater(shareId);
			return await withdraw();
		}
		await call("/stats", { id: shareId, stats });
		if (shareFull) await sendGames(shareId);
		await kvSet("sharedOn", stamp(shareId));
	} catch (e) {
		// Switched off on another device, and this one had not heard: off here too.
		if (e instanceof ApiError && e.code === "withdrawn" && store.settings.shareId === id) {
			Object.assign(store.settings, { shareStats: false, shareFull: false, shareId: "" });
			await saveSettings();
		}
		// Anything else is not important enough to bother anyone about; the next start tries again.
	}
}

/**
 * Change what is shared. Sharing less deletes everything shared so far and starts again
 * under a new id. If offline, the deletion is sent later. Returns whether it is done.
 */
export async function setShareLevel(level: ShareLevel): Promise<boolean> {
	const before = shareLevel();
	if (level === before) return true;
	const less = level === "off" || before === "everything";
	const old = store.settings.shareId;
	store.settings.shareStats = level !== "off";
	store.settings.shareFull = level === "everything";
	if (less || !old) store.settings.shareId = level === "off" ? "" : newId();
	await saveSettings();
	if (less && old) await withdrawLater(old);
	await shareIfDue(true);
	return ((await kvGet<string[]>("shareWithdraw")) ?? []).length === 0;
}
