// Home: one-tap quick start, latest and best score, today's recommendation,
// and a short progress summary.

import { median } from "../../core/stats";
import type { SessionRecord } from "../../core/types";
import { planSession } from "../../engine/planner";
import { h, mount } from "../dom";
import { planConfig, standardConfig, startGame } from "../play";
import { data, recentPlans, store } from "../store";
import { settingsLabel } from "./common";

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
		h("h1", null, h("span", null, "ℤ"), "etadrill"),
		quick,
		h("p", { class: "muted small", style: "margin-top:8px;text-align:center" }, label),
		h("h2", null, "Recommended"),
		rec,
		summary,
	);

	const d = await data();
	const plan = planSession(d.profile, { recentPlans: recentPlans(d.sessions) });
	store.plan = plan;
	mount(
		rec,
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
					onclick: () => startGame(planConfig(plan, plan.kind === "calibration" ? "standard" : "adaptive")),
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
	);
}

function tile(v: string, k: string): HTMLElement {
	return h("div", { class: "tile" }, h("div", { class: "v" }, v), h("div", { class: "k" }, k));
}
