// App-wide state: settings (persisted in IndexedDB "kv") and a lazily loaded
// cache of history plus the derived skill profile. The cache is invalidated
// whenever data changes, so every view sees the same, current numbers.

import { NORMAL } from "../core/generate";
import type { GameSettings, QuestionRecord, SessionPlan, SessionRecord } from "../core/types";
import { allQuestions, allSessions, kvGet, kvSet } from "../data/db";
import { buildProfile, type Profile } from "../engine/profile";

export type Theme = "dark" | "light" | "system";
export type Challenge = "gentle" | "standard" | "hard";

export interface AppSettings {
	theme: Theme;
	game: GameSettings;
	presetId: string | null;
	/** Show the correct answer after this many wrong entries (0 = never). */
	revealAfter: number;
	highlightWrong: boolean;
	challenge: Challenge;
}

export const DEFAULT_SETTINGS: AppSettings = {
	theme: "dark",
	game: NORMAL,
	presetId: "normal",
	revealAfter: 2,
	highlightWrong: true,
	challenge: "standard",
};

export const APP_VERSION = __APP_VERSION__;

interface Cache {
	sessions: SessionRecord[];
	questions: QuestionRecord[];
	profile: Profile;
}

let cache: Cache | null = null;
let loading: Promise<Cache> | null = null;

export const store = {
	settings: structuredClone(DEFAULT_SETTINGS) as AppSettings,
	/** Most recent profile, available synchronously once loaded (for instant game start). */
	profile: null as Profile | null,
	/** Plan prepared by the Train view / home card, ready to start inside a tap. */
	plan: null as SessionPlan | null,
};

export async function loadSettings(): Promise<void> {
	try {
		const s = await kvGet<Partial<AppSettings>>("settings");
		if (s) store.settings = { ...structuredClone(DEFAULT_SETTINGS), ...s, game: { ...NORMAL, ...(s.game ?? {}) } };
	} catch (e) {
		console.error("settings load failed", e);
	}
	applyTheme();
}

export async function saveSettings(): Promise<void> {
	applyTheme();
	await kvSet("settings", store.settings);
}

export function applyTheme(): void {
	const t = store.settings.theme;
	try {
		localStorage.setItem("zd-theme", t);
	} catch {
		/* private mode */
	}
	const light = t === "light" || (t === "system" && matchMedia("(prefers-color-scheme: light)").matches);
	document.documentElement.dataset.theme = light ? "light" : "dark";
	document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#ffffff" : "#000000");
}

export function data(): Promise<Cache> {
	if (cache) return Promise.resolve(cache);
	if (!loading) {
		loading = (async () => {
			const [sessions, questions] = await Promise.all([allSessions(), allQuestions()]);
			const profile = buildProfile(questions, sessions);
			cache = { sessions, questions, profile };
			store.profile = profile;
			loading = null;
			return cache;
		})();
		loading.catch(() => (loading = null));
	}
	return loading;
}

export function invalidate(): void {
	cache = null;
}

/** Recent adaptive plans (newest first), for the planner's variety guard. */
export function recentPlans(sessions: readonly SessionRecord[]): SessionPlan[] {
	return sessions
		.filter((s) => s.plan && s.mode === "adaptive")
		.sort((a, b) => b.endedAt - a.endedAt)
		.slice(0, 2)
		.map((s) => s.plan!);
}

export function challengeShift(c: Challenge): number {
	return c === "gentle" ? 0.08 : c === "hard" ? -0.08 : 0;
}
