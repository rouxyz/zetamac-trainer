// App-wide state: settings (persisted in IndexedDB "kv") and a lazily loaded
// cache of history plus the derived skill profile. The cache is invalidated
// whenever data changes, so every view sees the same, current numbers.

import { NORMAL } from "../core/generate";
import type { GameSettings, QuestionRecord, SessionPlan, SessionRecord } from "../core/types";
import { allQuestions, allSessions, bulkPut, kvGet, kvRead, kvUpdate } from "../data/db";
import { buildCoach, type Coach, recommend } from "../engine/coach";
import { buildProfile, detectFatigue, type Profile } from "../engine/profile";
import { type SkinId, skinOf } from "./skins";

export type Theme = "dark" | "light" | "system";
export type Challenge = "gentle" | "standard" | "hard";

export interface AppSettings {
	/** Dark or light, for the Classic look. */
	theme: Theme;
	/** The look of the pages (skins.ts). */
	skin: SkinId;
	/** Whether the play screen follows it. If not, it stays Classic. */
	playSkin: boolean;
	/** How strongly the person's own pictures show, in % (pictures.ts). */
	homeOpacity: number;
	playOpacity: number;
	/** Show the picture for Home on the other pages too. */
	pictureEverywhere: boolean;
	game: GameSettings;
	presetId: string | null;
	highlightWrong: boolean;
	challenge: Challenge;
	/** Days a week the user plans to practise: drives goals and forecast dates. */
	daysPerWeek: number;
	/** Show a pace target during coach sessions. */
	paceBar: boolean;
	/** After a miss in training, show the first step of a quick method. */
	methodHints: boolean;
	/** Optional sharing (src/account/share.ts): averages, and separately every game. */
	shareStats: boolean;
	shareFull: boolean;
	/** Random id the stats are kept under; empty when off. */
	shareId: string;
	/** Be counted in how many people use the app (src/account/count.ts). */
	countMe: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
	theme: "dark",
	skin: "classic",
	playSkin: false,
	homeOpacity: 40,
	playOpacity: 30,
	pictureEverywhere: false,
	game: NORMAL,
	presetId: "normal",
	highlightWrong: true,
	challenge: "standard",
	daysPerWeek: 5,
	paceBar: true,
	methodHints: true,
	shareStats: false,
	shareFull: false,
	shareId: "",
	countMe: true,
};

/** How the app looks stays with the device: the pictures do too, and a phone and a laptop differ. */
const LOOKS: ReadonlySet<string> = new Set<keyof AppSettings>(["theme", "skin", "playSkin", "homeOpacity", "playOpacity", "pictureEverywhere"]);

export const APP_VERSION = __APP_VERSION__;
export const IS_BETA = APP_VERSION.endsWith("-beta");

interface Cache {
	sessions: SessionRecord[];
	questions: QuestionRecord[];
	profile: Profile;
	coach: Coach;
}

let cache: Cache | null = null;
let cacheDay = "";
let loading: Promise<Cache> | null = null;

export const store = {
	settings: structuredClone(DEFAULT_SETTINGS) as AppSettings,
	/** Most recent profile, available synchronously once loaded (for instant game start). */
	profile: null as Profile | null,
	coach: null as Coach | null,
	/** Plan prepared by the Train view / home card, ready to start inside a tap. */
	plan: null as SessionPlan | null,
};

/** Stored settings made whole. Those from older versions that no longer exist are dropped. */
function complete(s: Partial<AppSettings> | undefined): AppSettings {
	const known = Object.fromEntries(Object.entries(s ?? {}).filter(([k]) => k in DEFAULT_SETTINGS));
	return { ...structuredClone(DEFAULT_SETTINGS), ...known, game: { ...NORMAL, ...(s?.game ?? {}) } };
}

/** The settings as this tab last read or wrote them. Whatever differs from that was changed here. */
let saved = structuredClone(DEFAULT_SETTINGS);

export async function loadSettings(): Promise<void> {
	try {
		const s = await kvGet<Partial<AppSettings>>("settings");
		if (s) store.settings = complete(s);
	} catch (e) {
		console.error("settings load failed", e);
	}
	saved = structuredClone(store.settings);
	applyTheme();
}

/**
 * Stores what was changed here, on top of what may have been changed in another tab.
 * `changed`: they differ from the account's even if nothing changed since they were loaded.
 */
export async function saveSettings(changed = false): Promise<void> {
	applyTheme();
	const now = structuredClone(store.settings);
	const mine = Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(saved[k as keyof AppSettings])));
	const shared = changed || Object.keys(mine).some((k) => !LOOKS.has(k));
	await kvUpdate(["settings", "settingsAt"], ([old, at]) => ({
		settings: { ...complete(old as Partial<AppSettings> | undefined), ...mine },
		// The newest settings win, so this has to be later than what it replaces, even if that came from a
		// device whose clock is ahead of this one's.
		...(shared ? { settingsAt: Math.max(Date.now(), ((at as number | undefined) ?? 0) + 1) } : {}),
	}));
	saved = now;
	if (shared) localChange();
}

/** Add the games in a backup file (src/data/backup.ts), or replace everything with what is in it. */
export async function importBackup(file: { sessions: SessionRecord[]; questions: QuestionRecord[]; settings: Record<string, unknown> }, replace: boolean): Promise<void> {
	await bulkPut(file.sessions, file.questions, replace ? file.settings : null, replace, true);
	invalidate();
	if (!replace) return;
	const { shareStats, shareFull, shareId, countMe } = store.settings;
	await loadSettings();
	// Not in the file, so keep this device's own choice.
	Object.assign(store.settings, { shareStats, shareFull, shareId, countMe });
	await saveSettings(true);
}

/**
 * Settings that follow an account, and since when they are as they are. Read from storage and
 * together, since this tab's own copy can be older. How the app looks stays with the device.
 */
export async function storedSettings(): Promise<{ at: number; values: Record<string, unknown> }> {
	const [settings, at] = await kvRead("settings", "settingsAt");
	const values = Object.fromEntries(Object.entries(complete(settings as Partial<AppSettings> | undefined)).filter(([k]) => !LOOKS.has(k)));
	return { at: (at as number | undefined) ?? 0, values };
}

/** Take settings from another device: known names of the right type only. */
export async function adoptSettings(values: Record<string, unknown>, at: number): Promise<void> {
	const theirs = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).filter(([k, v]) => !LOOKS.has(k) && k in values && (typeof values[k] === typeof v || k === "presetId")).map(([k]) => [k, values[k]]));
	// Changed in place: a page that is open edits this very object.
	Object.assign(store.settings, theirs);
	Object.assign(saved, structuredClone(theirs));
	await kvUpdate(["settings"], ([old]) => ({ settings: { ...complete(old as Partial<AppSettings> | undefined), ...theirs }, settingsAt: at }));
}

let localChange: () => void = () => {};
/** Tell the account code when games or shared settings change on this device. */
export function onLocalChange(fn: () => void): void {
	localChange = fn;
}

/** `playing`: the play screen is up, which can look different from the pages. */
export function applyTheme(playing = false): void {
	const { theme, playSkin } = store.settings;
	const skin = skinOf(store.settings.skin);
	const themed = skin.id !== "classic";
	try {
		// Read in index.html, before anything is drawn.
		localStorage.setItem("zd-theme", theme);
		localStorage.setItem("zd-skin", themed ? `${skin.id}${playSkin ? "+play" : ""}` : "");
	} catch {
		/* private mode */
	}
	const light = theme === "light" || (theme === "system" && matchMedia("(prefers-color-scheme: light)").matches);
	const root = document.documentElement;
	root.dataset.theme = light ? "light" : "dark";
	delete root.dataset.skin;
	delete root.dataset.playSkin;
	if (themed) root.dataset.skin = skin.id;
	if (themed && playSkin) root.dataset.playSkin = "";
	const ground = themed && (playSkin || !playing) ? skin.ground : light ? "#ffffff" : "#000000";
	document.querySelector('meta[name="theme-color"]')?.setAttribute("content", ground);
}

export function data(): Promise<Cache> {
	// Goals, due problems and "today" change at midnight, not only when data does.
	if (cache && cacheDay !== new Date().toDateString()) invalidate(true);
	if (cache) return Promise.resolve(cache);
	if (!loading) {
		loading = (async () => {
			const [stored, questions] = await Promise.all([allSessions(), allQuestions()]);
			const now = Date.now();
			const coach = buildCoach(questions, stored, { now, daysPerWeek: store.settings.daysPerWeek });
			// The stored fatigue flag came from whichever version saved the game; re-judge it.
			const by = new Map<string, QuestionRecord[]>();
			for (const q of questions) {
				const qs = by.get(q.sessionId);
				if (qs) qs.push(q);
				else by.set(q.sessionId, [q]);
			}
			const sessions = stored.map((s) => ({ ...s, fatigue: detectFatigue(by.get(s.id) ?? [], coach.pace) }));
			const profile = buildProfile(questions, sessions, now);
			cache = { sessions, questions, profile, coach };
			cacheDay = new Date(now).toDateString();
			store.profile = profile;
			store.coach = coach;
			loading = null;
			return cache;
		})();
		loading.catch(() => (loading = null));
	}
	return loading;
}

/** `remote`: the change came from another device, so there is nothing to send. */
export function invalidate(remote = false): void {
	cache = null;
	store.plan = null;
	if (!remote) localChange();
}

/** What the coach suggests next. */
export function nextPlan(d: Cache): SessionPlan {
	return recommend(d.coach, d.profile, { recent: recentPlans(d.sessions) });
}

/** Recent adaptive plans, newest first. */
function recentPlans(sessions: readonly SessionRecord[]): SessionPlan[] {
	return sessions
		.filter((s) => s.plan && s.mode === "adaptive")
		.sort((a, b) => b.endedAt - a.endedAt)
		.slice(0, 4)
		.map((s) => s.plan!);
}

export function challengeShift(c: Challenge): number {
	return c === "gentle" ? 0.08 : c === "hard" ? -0.08 : 0;
}
