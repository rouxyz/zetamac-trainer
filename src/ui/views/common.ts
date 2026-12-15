// Pieces shared by several views: question tables, skill tables, labels.

import { PRESETS } from "../../core/generate";
import { skillLabel } from "../../core/skills";
import { fmtPct, fmtSec } from "../../core/stats";
import type { GameSettings, QuestionRecord } from "../../core/types";
import { type SkillProfile, STATUS_LABEL, TREND_LABEL } from "../../engine/profile";
import { h } from "../dom";

export function settingsLabel(s: GameSettings): string {
	const p = PRESETS.find((p) => sameSettings(p.settings, s));
	return `${p ? p.name : "Custom"} · ${s.durationSec} s`;
}

export function sameSettings(a: GameSettings, b: GameSettings): boolean {
	const strip = (x: GameSettings) => JSON.stringify({ ...x, durationSec: 0 });
	return strip(a) === strip(b);
}

export function questionTable(records: readonly QuestionRecord[], onlyWrong = false): HTMLElement {
	const rows = records.filter((r) => !onlyWrong || r.wrong.length > 0 || !r.solved);
	return h(
		"div",
		{ class: "scroll-x" },
		h(
			"table",
			null,
			h(
				"thead",
				null,
				h("tr", null, h("th", null, "#"), h("th", null, "Question"), h("th", null, "Answer"), h("th", null, "Wrong"), h("th", null, "Time")),
			),
			h(
				"tbody",
				null,
				rows.map((r) =>
					h(
						"tr",
						null,
						h("td", { class: "muted" }, String(r.idx + 1)),
						h("td", null, r.text),
						h("td", { class: r.solved ? "" : "err" }, r.solved ? String(r.answer) : `${r.answer} (unsolved)`),
						h("td", { class: r.wrong.length ? "err" : "muted" }, r.wrong.length ? r.wrong.join(", ") : "–"),
						h(
							"td",
							{ class: r.reliable ? "" : "muted", title: r.reliable ? "" : "Timing not reliable" },
							r.rtMs === null ? "–" : `${fmtSec(r.rtMs)}${r.reliable ? "" : "*"}`,
						),
					),
				),
			),
		),
		rows.some((r) => !r.reliable && r.rtMs !== null)
			? h("p", { class: "small muted", style: "margin-top:6px" }, "* timing excluded from statistics (interrupted or over 30 s)")
			: null,
	);
}

export function statusBadge(s: SkillProfile): HTMLElement {
	return h("span", { class: `badge ${s.status}` }, STATUS_LABEL[s.status]);
}

export function skillTable(skills: SkillProfile[]): HTMLElement {
	return h(
		"div",
		{ class: "scroll-x" },
		h(
			"table",
			null,
			h("thead", null, h("tr", null, h("th", null, "Skill"), h("th", null, "n"), h("th", null, "Acc."), h("th", null, "Median"), h("th", { title: "Median time relative to your usual time for this difficulty" }, "Speed"))),
			h(
				"tbody",
				null,
				skills.map((s) =>
					h(
						"tr",
						null,
						h(
							"td",
							null,
							h("div", null, s.label),
							h("div", { class: "row", style: "gap:6px;margin-top:3px" }, statusBadge(s), s.trend !== "unknown" ? h("span", { class: "small muted", title: s.trendNote }, TREND_LABEL[s.trend]) : null),
						),
						h("td", null, String(s.n)),
						h("td", null, s.n ? fmtPct(s.accuracy) : "–"),
						h("td", null, fmtSec(s.medianMs)),
						h("td", null, Number.isFinite(s.speedRatio) ? `${s.speedRatio.toFixed(2)}×` : "–"),
					),
				),
			),
		),
	);
}

export { skillLabel };
