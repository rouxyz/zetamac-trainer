// Home: one-tap quick start, the coach's next session, where you stand against
// where you should be, and a short score summary.

import { median } from "../../core/stats";
import type { SessionRecord } from "../../core/types";
import { accountsAvailable, status } from "../../account/account";
import { allSessions } from "../../data/db";
import type { Coach } from "../../engine/coach";
import { trajectoryChart } from "../charts";
import { h, mount } from "../dom";
import { coachProgress, fromLastTime, offerShort, shortStart, whatComesNext } from "../firstGames";
import { planConfig, standardConfig, startGame } from "../play";
import { readout } from "../readout";
import { skinOf } from "../skins";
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

/** How someone stands in one kind of game. */
function standing(sessions: readonly SessionRecord[], label: string | null) {
	const scores = sessions.filter((s) => !s.interrupted && s.label === label).map((s) => s.score);
	const recent = scores.slice(-10);
	return {
		scores,
		recent,
		last: scores.length ? scores[scores.length - 1] : null,
		best: scores.length ? Math.max(...scores) : null,
		typical: recent.length ? median(recent) : null,
		streak: streaks(sessions).current,
	};
}

export async function renderHome(root: HTMLElement): Promise<void> {
	const skin = skinOf(store.settings.skin);
	/** The themes open with the score and leave out the figures it already shows. Classic is laid out as it always was. */
	const themed = skin.id !== "classic";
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
	// Known before anything is drawn, so that no button changes under a finger. Storage
	// can be blocked in browsers inside other apps: playing still works without it.
	const played = await allSessions().catch(() => null);
	const short = offerShort(played ?? [], store.settings.game);
	const rec = h("div", { class: "card" }, h("div", { class: "muted small" }, "Loading recommendation…"));
	const summary = h("div", { class: "home-more" });
	root.classList.add("home");
	mount(
		root,
		h("h1", null, h("span", null, "ℤ"), "etadrill", IS_BETA ? h("small", { class: "beta" }, "Beta") : null),
		h(
			"div",
			{ class: "home-start" },
			themed && !short ? readout(skin.id, standing(played ?? [], label)) : null,
			short ? shortStart(played ?? []) : [quick, h("p", { class: "muted small", style: "margin-top:8px;text-align:center" }, label)],
		),
		played === null ? h("p", { class: "small muted", style: "margin-top:14px" }, "This browser is not letting Zetadrill save anything, so games are not kept here. Another browser should.") : null,
		played?.length ? h("div", { class: "home-next" }, h("h2", null, "Next session"), rec) : null,
		summary,
	);
	if (played === null) return;

	const d = await data();
	const plan = nextPlan(d);
	store.plan = plan;
	const t = d.coach.trajectory;
	const starting = plan.kind === "calibration";
	mount(
		rec,
		starting ? coachProgress(d.profile) : [dayNote(d.coach), h("h3", null, plan.title), h("p", { class: "muted small" }, plan.reasons[0] ?? "")],
		// While the short game is offered, the full game this would start is already at the top.
		short
			? null
			: h(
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

	const finished = d.sessions.filter((s) => !s.interrupted);
	const shown = short ? (finished[finished.length - 1]?.label ?? null) : label;
	const { last, best, recent, typical } = standing(d.sessions, shown);
	const st = streaks(d.sessions);
	const weekAgo = Date.now() - 7 * DAY;
	const week = d.sessions.filter((s) => s.endedAt >= weekAgo);
	if (!d.sessions.length) {
		mount(
			summary,
			whatComesNext(),
			accountsAvailable() && !status() ? h("p", { class: "small", style: "margin-top:14px" }, "Played on another device? ", h("a", { class: "link", href: "#/account/login" }, "Log in to your account")) : null,
		);
		return;
	}
	mount(
		summary,
		starting ? fromLastTime(d.questions) : null,
		t
			? [
					h("div", { class: "spread" }, h("h2", null, "Your progress"), h("a", { class: "link small", href: "#/progress" }, "See all")),
					h("h3", null, TRACK_TEXT[t.track]),
					compareRow(t),
					trajectoryChart(t, d.sessions, { now: Date.now(), daysPerWeek: store.settings.daysPerWeek, height: 170, compact: true }),
					t.week ? h("div", { class: "list", style: "margin-top:10px" }, weekLine(t.week)) : null,
				]
			: null,
		shown && !(themed && !short)
			? [
					h("h2", null, shown),
					h(
						"div",
						{ class: "tiles" },
						tile(last !== null ? String(last) : "–", "Last score"),
						tile(best !== null ? String(best) : "–", "Personal best"),
						tile(typical !== null ? String(Math.round(typical)) : "–", `Median of last ${recent.length || 10}`),
						tile(String(st.current), `Day streak (best ${st.longest})`),
					),
				]
			: null,
		h(
			"p",
			{ class: "muted small", style: "margin-top:10px" },
			`${week.length} session${week.length === 1 ? "" : "s"} and ${week.reduce((a, s) => a + s.attempted, 0)} questions in the last 7 days.`,
		),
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
