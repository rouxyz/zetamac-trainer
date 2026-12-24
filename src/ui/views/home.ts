// Home: one-tap quick start, the coach's next session, where you stand against
// where you should be, and a short score summary.

import { median } from "../../core/stats";
import type { SessionRecord } from "../../core/types";
import { accountsAvailable, status } from "../../account/account";
import type { Coach } from "../../engine/coach";
import { trajectoryChart } from "../charts";
import { h, mount } from "../dom";
import { planConfig, standardConfig, startGame } from "../play";
import { data, IS_BETA, nextPlan, store } from "../store";
import { settingsLabel } from "./common";
import { compareRow, TRACK_TEXT, weekLine } from "./progress";

const DAY = 86_400_000;

export function dayKey(t: number): string {
	const d = new Date(t);
	return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Current and longest streak of consecutive local days with at least one finished session. */
export function streaks(sessions: readonly SessionRecord[], now = Date.now()): { current: number; longest: number } {
	const days = new Set(sessions.filter((s) => s.attempted > 0).map((s) => dayKey(s.endedAt)));
	let longest = 0;
	let run = 0;
	let prev: number | null = null;
	const sorted = [...days]
		.map((k) => {
			const [y, m, d] = k.split("-").map(Number);
			return new Date(y, m - 1, d).getTime();
		})
		.sort((a, b) => a - b);
	for (const t of sorted) {
		run = prev !== null && Math.round((t - prev) / DAY) === 1 ? run + 1 : 1;
		longest = Math.max(longest, run);
		prev = t;
	}
	let current = 0;
	const cursor = new Date(now);
	if (!days.has(dayKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1); // today not played yet
	while (days.has(dayKey(cursor.getTime()))) {
		current++;
		cursor.setDate(cursor.getDate() - 1);
	}
	return { current, longest };
}

export async function renderHome(root: HTMLElement): Promise<void> {
	const label = settingsLabel(store.settings.game);
	const quick = h(
		"button",
		{
			class: "btn primary big",
			type: "button",
			onclick: () => startGame(standardConfig(store.settings.game, label)),
		},
		"Start",
	);
	const rec = h("div", { class: "card" }, h("div", { class: "muted small" }, "Loading recommendation…"));
	const summary = h("div");
	mount(
		root,
		h("h1", null, h("span", null, "ℤ"), "etadrill", IS_BETA ? h("small", { class: "beta" }, "Beta") : null),
		quick,
		h("p", { class: "muted small", style: "margin-top:8px;text-align:center" }, label),
		h("h2", null, "Next session"),
		rec,
		summary,
	);

	const d = await data();
	const plan = nextPlan(d);
	store.plan = plan;
	const t = d.coach.trajectory;
	mount(
		rec,
		dayNote(d.coach),
		h("h3", null, plan.title),
		h("p", { class: "muted small" }, plan.reasons[0] ?? ""),
		h(
			"div",
			{ class: "row" },
			h(
				"button",
				{
					class: "btn small primary",
					type: "button",
					onclick: () => startGame(planConfig(plan)),
				},
				"Start",
			),
			h("a", { class: "btn small", href: "#/train" }, "Details"),
		),
	);

	const sameLabel = d.sessions.filter((s) => s.label === label && !s.interrupted);
	const last = sameLabel[sameLabel.length - 1];
	const best = sameLabel.length ? Math.max(...sameLabel.map((s) => s.score)) : null;
	const recent = sameLabel.slice(-10).map((s) => s.score);
	const st = streaks(d.sessions);
	const weekAgo = Date.now() - 7 * DAY;
	const week = d.sessions.filter((s) => s.endedAt >= weekAgo);
	mount(
		summary,
		t
			? [
					h("div", { class: "spread" }, h("h2", null, "Your progress"), h("a", { class: "link small", href: "#/progress" }, "See all")),
					h("h3", null, TRACK_TEXT[t.track]),
					compareRow(t),
					trajectoryChart(t, d.sessions, { now: Date.now(), daysPerWeek: store.settings.daysPerWeek, height: 170, compact: true }),
					t.week ? h("div", { class: "list", style: "margin-top:10px" }, weekLine(t.week)) : null,
				]
			: null,
		h("h2", null, label),
		h(
			"div",
			{ class: "tiles" },
			tile(last ? String(last.score) : "–", "Last score"),
			tile(best !== null ? String(best) : "–", "Personal best"),
			tile(recent.length ? String(Math.round(median(recent))) : "–", `Median of last ${recent.length || 10}`),
			tile(String(st.current), `Day streak (best ${st.longest})`),
		),
		h(
			"p",
			{ class: "muted small", style: "margin-top:10px" },
			d.sessions.length
				? `${week.length} session${week.length === 1 ? "" : "s"} and ${week.reduce((a, s) => a + s.attempted, 0)} questions in the last 7 days.`
				: "No games yet. Tap Start for a standard two-minute game.",
		),
		!d.sessions.length && accountsAvailable() && !status() ? h("p", { class: "small" }, "Played on another device? ", h("a", { class: "link", href: "#/account/login" }, "Log in to your account")) : null,
	);
}

/** Today's practice against a full day. */
export function dayNote(c: Coach): HTMLElement | null {
	const { answers, dose, done } = c.today;
	if (answers === 0) return null;
	return h("p", { class: "small muted" }, done ? `You have done a full day (${answers} answers). More today adds little; tomorrow counts in full.` : `${answers} of about ${dose} answers today.`);
}

function tile(v: string, k: string): HTMLElement {
	return h("div", { class: "tile" }, h("div", { class: "v" }, v), h("div", { class: "k" }, k));
}
