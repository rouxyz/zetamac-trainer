// App-wide state: settings (persisted in IndexedDB "kv") and a lazily loaded
// cache of history plus the derived skill profile. The cache is invalidated
// whenever data changes, so every view sees the same, current numbers.

import { NORMAL } from "../core/generate";
import type { ReminderRule } from "../core/reminder";
import type { GameSettings, QuestionRecord, SessionPlan, SessionRecord } from "../core/types";
import { allQuestions, allSessions, kvGet, kvSet } from "../data/db";
import { buildCoach, type Coach, recommend } from "../engine/coach";
import { buildProfile, detectFatigue, type Profile } from "../engine/profile";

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
	/** Days a week the user plans to practise: drives goals and forecast dates. */
	daysPerWeek: number;
	/** Show a pace target during coach sessions. */
	paceBar: boolean;
	/** After a miss in training, show the first step of a quick method. */
	methodHints: boolean;
	/** Scrolling reminder: what counts as drilled, or off. */
	reminder: ReminderRule;
}

export const DEFAULT_SETTINGS: AppSettings = {
	theme: "dark",
	game: NORMAL,
	presetId: "normal",
	revealAfter: 2,
	highlightWrong: true,
	challenge: "standard",
	daysPerWeek: 5,
	paceBar: true,
	methodHints: true,
	reminder: "off",
};

export const APP_VERSION = __APP_VERSION__;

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
	// Goals, due problems and "today" change at midnight, not only when data does.
	if (cache && cacheDay !== new Date().toDateString()) invalidate();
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

export function invalidate(): void {
	cache = null;
	store.plan = null;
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
