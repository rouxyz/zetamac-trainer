// Progress: where you are, where you should be, this week's goal, when the next
// scores are likely, and where the points are.

import { methodFor } from "../../core/methods";
import { fmtPct, fmtSec } from "../../core/stats";
import { type Coach, FROM_BOOK } from "../../engine/coach";
import { DAY_MS, MIN_ANSWERS, startOfDay, type Track, type Trajectory, type WeekGoal } from "../../engine/trajectory";
import { numberLine, trajectoryChart } from "../charts";
import { chips, fmtDate, h, mount } from "../dom";
import { skinOf } from "../skins";
import { data, invalidate, saveSettings, store } from "../store";

export const TRACK_TEXT: Record<Track, string> = {
	ahead: "Ahead of your curve",
	on: "On track",
	behind: "Behind your curve",
	early: "Too early to compare",
};

/** One plain sentence on what the comparison means. */
export function trackNote(t: Trajectory): string {
	const you = Math.round(t.form.mid);
	if (!t.expected) return "Practise on one more day and the app can start predicting where you should be.";
	const should = Math.round(t.expected.mid);
	const gap = t.ifPlanned === null ? 0 : Math.round(t.ifPlanned) - should;
	const pace = gap >= 1 ? ` Practising every planned day would have put you nearer ${Math.round(t.ifPlanned!)}.` : "";
	if (t.track === "ahead") return `Your answers are worth more than the ${should} your practice so far would predict.${pace}`;
	if (t.track === "behind") return `Your practice so far would normally give about ${should}. The sessions below target the gap.${pace}`;
	return you === should ? `You are where your practice so far should have put you.${pace}` : `That is within the normal wobble of the ${should} your practice should have given.${pace}`;
}

export function compareRow(t: Trajectory): HTMLElement {
	if (skinOf(store.settings.skin).id !== "classic") return numberLine(t.form.mid, t.expected?.mid ?? null, t.week?.target ?? null);
	const cell = (v: string, k: string, muted = false) => h("div", null, h("div", { class: muted ? "v muted" : "v" }, v), h("div", { class: "k" }, k));
	return h(
		"div",
		{ class: "compare" },
		cell(String(Math.round(t.form.mid)), "You now"),
		cell(t.expected ? String(Math.round(t.expected.mid)) : "–", "Where you should be", true),
		cell(t.week ? String(t.week.target) : "–", "This week's goal", true),
	);
}

export function weekLine(w: WeekGoal): HTMLElement {
	const daysLeft = Math.max(0, Math.round((w.to - startOfDay(Date.now())) / DAY_MS));
	const left = Math.min(daysLeft, Math.max(0, w.plannedDays - w.practiceDays));
	const dots = h("span", { class: "days", role: "img", "aria-label": `${w.practiceDays} of ${w.plannedDays} days` }, Array.from({ length: Math.max(w.plannedDays, w.practiceDays) }, (_, i) => h("i", { class: i < w.practiceDays ? "on" : "" })));
	return h("div", { class: "spread" }, h("span", null, `${w.practiceDays} of ${w.plannedDays} practice days`, left ? h("span", { class: "muted" }, ` · ${left} to go`) : null), dots);
}

export async function renderProgress(root: HTMLElement): Promise<void> {
	const d = await data();
	const c = d.coach;
	const t = c.trajectory;
	if (!t) {
		const left = Math.max(1, MIN_ANSWERS - d.questions.filter((q) => q.solved).length);
		mount(root, h("h1", null, "Progress"), h("p", { class: "muted" }, `Answer ${left} more question${left === 1 ? "" : "s"} and this page will show where you are, where you should be and what to aim for.`));
		return;
	}
	const perWeek = store.settings.daysPerWeek;
	const now = Date.now();
	mount(
		root,
		h("h1", null, "Progress"),
		h("h3", null, TRACK_TEXT[t.track]),
		compareRow(t),
		h("p", { class: "small" }, trackNote(t)),
		trajectoryChart(t, d.sessions, { now, daysPerWeek: perWeek }),
		h("p", { class: "small muted" }, `Every session counts: each is converted to the Normal 120 s score it was worth. ${t.daysPractised < 10 ? `With ${t.daysPractised} practice days the forecast still leans on typical learning curves; it becomes yours over about ten.` : "Expect to land inside the shaded area about four times in five."}`),
		h("h2", null, "Days a week I'll practise"),
		chips(
			[2, 3, 4, 5, 6, 7].map((n) => ({ value: n, label: String(n) })),
			perWeek,
			(n) => {
				store.settings.daysPerWeek = n;
				invalidate();
				void saveSettings().then(() => renderProgress(root));
			},
		),
		h("p", { class: "small muted", style: "margin-top:8px" }, `Moves the forecast and your goals. A full day is about ${c.today.dose} answers, or 10 minutes; past that, the same day gives less and less.`),
		weekSection(t),
		milestoneSection(t, perWeek),
		leakSection(c),
		bookSection(c),
	);
}

function weekSection(t: Trajectory): HTMLElement {
	const w = t.week;
	const past = t.pastWeeks.filter((g) => g.reached !== null);
	const met = past.filter((g) => g.met).length;
	return h(
		"div",
		null,
		h("h2", null, "This week"),
		w
			? h(
					"div",
					{ class: "list" },
					h("div", { class: "spread" }, h("span", null, `Projected score of ${w.target}`), h("span", { class: w.met ? "ok" : "muted" }, w.met ? "✓ Reached" : w.reached === null ? "Not enough answers yet" : `${Math.round(w.reached)} so far`)),
					weekLine(w),
				)
			: h("p", { class: "small muted" }, "Your first weekly goal appears on Monday, once there is a week to predict from."),
		w ? h("p", { class: "small muted", style: "margin-top:8px" }, `Set on Monday from your data up to then, when you stood at ${Math.round(w.base)}. It is about an even chance if you practise every planned day.`) : null,
		past.length ? h("p", { class: "small muted" }, `Earlier goals: ${met} of ${past.length} reached. `, past.slice(-6).map((g) => `${fmtDate(g.from, false)}: ${Math.round(g.reached!)}/${g.target}${g.met ? " ✓" : ""}`).join(" · ")) : null,
	);
}

function milestoneSection(t: Trajectory, perWeek: number): HTMLElement {
	return h(
		"div",
		null,
		h("h2", null, "What comes next"),
		h(
			"div",
			{ class: "list" },
			t.milestones.map((m) =>
				h(
					"div",
					{ class: "spread" },
					h("span", { class: "num", style: "font-weight:600" }, String(m.score)),
					h(
						"span",
						{ class: "small", style: "text-align:right" },
						m.when === null ? "Not on your current curve yet" : `Around ${fmtDate(m.when, false)}`,
						h("br"),
						h("span", { class: "muted" }, m.when === null ? (m.early === null ? "Needs a change of method or more data" : `${fmtDate(m.early, false)} at the earliest`) : `${fmtDate(m.early!, false)} to ${m.late === null ? "much later" : fmtDate(m.late, false)}`),
					),
				),
			),
		),
		h("p", { class: "small muted", style: "margin-top:8px" }, `Average scores at ${perWeek} days a week, not one lucky game: a single game can easily land 5 points either side.`),
	);
}

function leakSection(c: Coach): HTMLElement {
	const top = c.leaks.slice(0, 6);
	const max = top[0].points;
	const row = (l: (typeof top)[number]) => {
		const m = methodFor(l.bucket.key);
		return h(
			"div",
			{ class: "leak" },
			h("div", { class: "spread" }, h("span", null, l.bucket.label), h("span", { class: "num" }, `+${l.points.toFixed(1)}`)),
			h("div", { class: "bar", style: `width:${Math.max(2, (l.points / max) * 100).toFixed(1)}%` }),
			h("div", { class: "small muted", style: "margin-top:6px" }, `${fmtSec(l.nowMs)} now, ${fmtSec(l.goalMs)} on good answers · ${l.n ? fmtPct(l.accuracy) : "–"} right first time${l.stuck ? " · stuck" : ""}`),
			m ? h("details", null, h("summary", null, "Quick method"), h("p", { class: "small", style: "margin:4px 0 0" }, m.how), h("p", { class: "small num muted", style: "margin:2px 0 0" }, m.example)) : null,
		);
	};
	return h(
		"div",
		null,
		h("h2", null, "Where your points are"),
		h("p", { class: "small muted" }, "Points a Normal game would gain if you did each type at the speed you already reach on your better answers. Coach sessions work down this list. A typo you put right at once counts as right here."),
		h("div", { class: "chart" }, top.map(row)),
		h(
			"details",
			null,
			h("summary", null, `All ${c.leaks.length} types`),
			h(
				"div",
				{ class: "scroll-x" },
				h("table", null, h("thead", null, h("tr", null, h("th", null, "Type"), h("th", null, "n"), h("th", null, "Acc."), h("th", null, "Now"), h("th", null, "Points"))), h("tbody", null, c.leaks.map((l) => h("tr", null, h("td", null, l.bucket.label), h("td", null, String(l.n)), h("td", null, l.n ? fmtPct(l.accuracy) : "–"), h("td", null, fmtSec(l.nowMs)), h("td", null, `+${l.points.toFixed(1)}`))))),
			),
		),
	);
}

function bookSection(c: Coach): HTMLElement {
	const n = c.deck.items.size;
	return h(
		"div",
		null,
		h("h2", null, "Problem book"),
		h("p", { class: "small" }, n ? `${n} ${n === 1 ? "problem" : "problems"} you got wrong or were slow on ${n === 1 ? "is" : "are"} waiting${c.deck.cleared ? `, and ${c.deck.cleared} ${c.deck.cleared === 1 ? "has" : "have"} been cleared` : ""}. ${n === 1 ? "" : "They are all × or ÷. "}Each Score builder brings back up to ${FROM_BOOK}.` : "Empty. × and ÷ problems you get wrong or are slow on will collect here."),
		h("p", { class: "small muted" }, "The exact same + or − problem hardly ever turns up twice, so for those you get others of the same type instead."),
		c.due.length ? h("p", { class: "small muted num" }, `Next up: ${c.due.slice(0, FROM_BOOK).map((i) => `${i.a} ${{ add: "+", sub: "-", mul: "×", div: "÷" }[i.op]} ${i.b}`).join(", ")}`) : null,
	);
}

