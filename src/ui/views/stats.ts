// Analytics (lazy-loaded): overview, scores, response times, weaknesses and
// weekly/monthly reports. Everything is computed from stored answers.

import { OP_LABEL } from "../../core/skills";
import { fmtPct, fmtSec, mean, median, quantile } from "../../core/stats";
import type { Op, QuestionRecord, SessionRecord } from "../../core/types";
import { periodReport, statsOf } from "../../engine/insights";
import { type SkillProfile, TREND_LABEL } from "../../engine/profile";
import { barChart, lineChart, scatter } from "../charts";
import { fmtDate, fmtDuration, h, mount } from "../dom";
import { data } from "../store";
import { streaks } from "./home";

const DAY = 86_400_000;
const OPS: Op[] = ["add", "sub", "mul", "div"];

let selectedLabel: string | null = null;

export async function renderStats(root: HTMLElement): Promise<void> {
	const d = await data();
	const { sessions, questions, profile } = d;
	if (sessions.length === 0) {
		mount(root, h("h1", null, "Analytics"), h("p", { class: "muted" }, "Play a game to see statistics."));
		return;
	}
	const attempted = questions.filter((q) => q.solved || q.wrong.length > 0);
	const all = statsOf(questions);
	const st = streaks(sessions);
	const timedSessions = sessions.filter((s) => s.durationSec !== null && s.attempted > 0);

	// Label (game type) selector: scores are only comparable within one set of rules.
	const counts = new Map<string, number>();
	for (const s of timedSessions) counts.set(s.label, (counts.get(s.label) ?? 0) + 1);
	const labels = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l);
	if (!selectedLabel || !counts.has(selectedLabel)) selectedLabel = labels[0] ?? null;
	const scoreBox = h("div");
	const drawScores = () => mount(scoreBox, scoreSection(sessions.filter((s) => s.label === selectedLabel && !s.interrupted)));
	const select = h(
		"select",
		{
			"aria-label": "Game type",
			onchange: (e: Event) => {
				selectedLabel = (e.target as HTMLSelectElement).value;
				drawScores();
			},
		},
		labels.map((l) => h("option", { value: l, selected: l === selectedLabel }, `${l} (${counts.get(l)})`)),
	);
	drawScores();

	const skills = [...profile.skills.values()];
	mount(
		root,
		h("h1", null, "Analytics"),
		h("p", null, h("a", { href: "#/progress", class: "link small" }, "Forecast and goals: Progress →")),
		h("h2", null, "Overview"),
		h(
			"div",
			{ class: "tiles" },
			tile(String(sessions.length), "Games played"),
			tile(String(attempted.length), "Questions attempted"),
			tile(String(questions.filter((q) => q.solved).length), "Correct answers"),
			tile(fmtPct(all.acc, 1), "First-try accuracy"),
			tile(fmtSec(all.med, 2), "Median time"),
			tile(fmtDuration(sessions.reduce((a, s) => a + s.activeMs, 0)), "Practice time"),
			tile(String(st.current), "Current streak (days)"),
			tile(String(st.longest), "Longest streak"),
		),
		h("div", { class: "spread" }, h("h2", null, "Scores"), labels.length ? select : null),
		labels.length ? scoreBox : h("p", { class: "muted small" }, "No timed games yet."),
		h("h2", null, "Response times"),
		timeSection(questions, sessions),
		h("h2", null, "Strengths and weaknesses"),
		weaknessSection(skills, questions),
		h("h2", null, "Reports"),
		reportSection(questions, sessions),
	);
}

function tile(v: string, k: string): HTMLElement {
	return h("div", { class: "tile" }, h("div", { class: "v" }, v), h("div", { class: "k" }, k));
}

function avgSince(ss: SessionRecord[], since: number): string {
	const xs = ss.filter((s) => s.endedAt >= since).map((s) => s.score);
	return xs.length ? (Math.round(mean(xs) * 10) / 10).toString() : "–";
}

function scoreSection(ss: SessionRecord[]): HTMLElement {
	if (ss.length === 0) return h("p", { class: "muted small" }, "No completed games of this type.");
	const now = Date.now();
	const today = new Date();
	today.setHours(0, 0, 0, 0);
	const scores = ss.map((s) => s.score);
	const best = Math.max(...scores);
	const bin = Math.max(1, Math.ceil((best - Math.min(...scores) + 1) / 12));
	const lo = Math.floor(Math.min(...scores) / bin) * bin;
	const bins: { label: string; value: number; text: string }[] = [];
	for (let b = lo; b <= best; b += bin) {
		const n = scores.filter((x) => x >= b && x < b + bin).length;
		const label = bin === 1 ? String(b) : `${b}–${b + bin - 1}`;
		bins.push({ label, value: n, text: `${n} game${n === 1 ? "" : "s"}` });
	}
	return h(
		"div",
		null,
		h(
			"div",
			{ class: "tiles" },
			tile(String(best), "Personal best"),
			tile(avgSince(ss, today.getTime()), "Today's average"),
			tile(avgSince(ss, now - 7 * DAY), "7-day average"),
			tile(avgSince(ss, now - 30 * DAY), "30-day average"),
			tile(String(Math.round(mean(scores) * 10) / 10), "All-time average"),
			tile(String(Math.round(median(ss.slice(-10).map((s) => s.score)))), "Median of last 10"),
		),
		h("p", { class: "small muted", style: "margin:14px 0 2px" }, ss.length > 60 ? "Score per game. The line is the average of the last 10." : "Score per game"),
		lineChart(
			ss.map((s, i) => ({ x: i, y: s.score, value: String(s.score), label: fmtDate(s.endedAt) })),
			{ xFmt: (i) => `#${i + 1}`, caption: ["Game", "Score"], average: 10 },
		),
		h("p", { class: "small muted", style: "margin:14px 0 2px" }, "Score distribution"),
		barChart(bins, { caption: ["Score", "Games"] }),
	);
}

function timeSection(qs: QuestionRecord[], sessions: SessionRecord[]): HTMLElement {
	const timed = qs.filter((q) => q.reliable && q.firstTryCorrect && q.rtMs !== null);
	if (timed.length < 5) return h("p", { class: "muted small" }, "Not enough timed answers yet.");
	const rts = timed.map((q) => q.rtMs!).sort((a, b) => a - b);
	// Distribution: 0.25 s bins to 6 s, then one overflow bin.
	const bins: { label: string; value: number; text: string }[] = [];
	for (let b = 0; b < 6000; b += 250) {
		const n = rts.filter((r) => r >= b && r < b + 250).length;
		bins.push({ label: b % 1000 === 0 ? `${b / 1000}s` : "", value: n, text: `${n} answers · ${(b / 1000).toFixed(2)}–${((b + 250) / 1000).toFixed(2)} s` });
	}
	const over = rts.filter((r) => r >= 6000).length;
	bins.push({ label: "6s+", value: over, text: `${over} answers · 6 s or more` });

	const byOp = OPS.map((op) => {
		const st = statsOf(qs.filter((q) => q.op === op));
		return { op, st };
	}).filter((x) => x.st.timed > 0);

	// By difficulty (rounded to whole points).
	const byDiff = new Map<number, number[]>();
	for (const q of timed) {
		const k = Math.round(q.difficulty);
		if (!byDiff.has(k)) byDiff.set(k, []);
		byDiff.get(k)!.push(q.rtMs!);
	}
	const diffBars = [...byDiff.entries()]
		.filter(([, xs]) => xs.length >= 3)
		.sort((a, b) => a[0] - b[0])
		.map(([k, xs]) => ({ label: String(k), value: median(xs) / 1000, text: `${fmtSec(median(xs), 2)} median · ${xs.length} answers` }));

	// Weekly median over time.
	const weeks = new Map<number, number[]>();
	for (const q of timed) {
		const w = Math.floor(q.shownAt / (7 * DAY));
		if (!weeks.has(w)) weeks.set(w, []);
		weeks.get(w)!.push(q.rtMs!);
	}
	const weekly = [...weeks.entries()].sort((a, b) => a[0] - b[0]).map(([w, xs]) => ({ x: w * 7 * DAY, y: median(xs) / 1000, value: `${fmtSec(median(xs), 2)} median`, label: `Week of ${fmtDate(w * 7 * DAY, false)} · ${xs.length} answers` }));

	// Per-session accuracy vs median time.
	const perSession = sessions
		.map((s) => ({ s, st: statsOf(qs.filter((q) => q.sessionId === s.id)) }))
		.filter((x) => x.st.timed >= 8);

	return h(
		"div",
		null,
		h(
			"div",
			{ class: "tiles" },
			tile(fmtSec(quantile(rts, 0.5), 2), "Median"),
			tile(fmtSec(mean(rts), 2), "Mean (skewed by slow answers)"),
			tile(fmtSec(quantile(rts, 0.25), 2), "25th percentile"),
			tile(fmtSec(quantile(rts, 0.9), 2), "90th percentile"),
		),
		h("p", { class: "small muted", style: "margin:14px 0 2px" }, "Distribution (first-try correct, reliable timings)"),
		barChart(bins, { caption: ["Time", "Answers"] }),
		h("p", { class: "small muted", style: "margin:14px 0 2px" }, "By operation"),
		h(
			"table",
			null,
			h("thead", null, h("tr", null, h("th", null, "Operation"), h("th", null, "n"), h("th", null, "Accuracy"), h("th", null, "Median"))),
			h("tbody", null, byOp.map(({ op, st }) => h("tr", null, h("td", null, OP_LABEL[op]), h("td", null, String(st.n)), h("td", null, fmtPct(st.acc, 1)), h("td", null, fmtSec(st.med, 2))))),
		),
		h("p", { class: "small muted", style: "margin:14px 0 2px" }, "Median time by question difficulty"),
		barChart(diffBars, { yFmt: (v) => `${v.toFixed(1)}s`, caption: ["Difficulty", "Median time"] }),
		weekly.length >= 2 ? [h("p", { class: "small muted", style: "margin:14px 0 2px" }, "Weekly median time"), lineChart(weekly, { xFmt: (x) => fmtDate(x, false), yFmt: (v) => `${v.toFixed(1)}s`, caption: ["Week", "Median"] })] : null,
		perSession.length >= 3
			? [
					h("p", { class: "small muted", style: "margin:14px 0 2px" }, "Accuracy vs speed, per session"),
					scatter(
						perSession.map(({ s, st }) => ({ x: st.med / 1000, y: st.acc * 100, value: `${fmtPct(st.acc)} · ${fmtSec(st.med, 2)}`, label: `${s.label} · ${fmtDate(s.endedAt)}` })),
						{ xFmt: (v) => `${v.toFixed(1)}s`, yFmt: (v) => `${Math.round(v)}%`, xTitle: "Median time", yTitle: "First-try accuracy", caption: ["Session", "Accuracy · median"] },
					),
					h("p", { class: "small muted" }, "Points to the upper left are fast and accurate. A cloud sloping up to the right would mean extra care buys accuracy (a speed–accuracy trade-off)."),
				]
			: null,
	);
}

function weaknessSection(skills: SkillProfile[], qs: QuestionRecord[]): HTMLElement {
	const measured = skills.filter((s) => s.status !== "insufficient");
	if (measured.length === 0)
		return h("p", { class: "muted small" }, "Skills need at least 15 answers each before they are assessed. Keep playing.");
	const opRows = OPS.map((op) => ({ op, st: statsOf(qs.filter((q) => q.op === op)), ratio: median(measured.filter((s) => s.op === op && s.primary).map((s) => s.speedRatio).filter(Number.isFinite)) })).filter((r) => r.st.n >= 15);
	const opScore = (r: (typeof opRows)[number]) => r.st.acc - (Number.isFinite(r.ratio) ? (r.ratio - 1) * 0.5 : 0);
	const opsSorted = [...opRows].sort((a, b) => opScore(b) - opScore(a));
	const list = (title: string, xs: SkillProfile[], fmt: (s: SkillProfile) => string) =>
		h("div", null, h("h3", { style: "margin-top:16px" }, title), xs.length ? h("div", { class: "list" }, xs.map((s) => h("div", { class: "spread" }, h("span", null, s.label), h("span", { class: "small muted num", style: "text-align:right" }, fmt(s))))) : h("p", { class: "small muted" }, "None."));
	const speed = (s: SkillProfile) => `${Number.isFinite(s.speedRatio) ? s.speedRatio.toFixed(2) + "× usual · " : ""}${fmtSec(s.medianMs)}`;
	return h(
		"div",
		null,
		opsSorted.length >= 2 ? h("p", null, `Strongest operation: ${OP_LABEL[opsSorted[0].op]} (${fmtPct(opsSorted[0].st.acc)}, ${fmtSec(opsSorted[0].st.med)}). Weakest: ${OP_LABEL[opsSorted[opsSorted.length - 1].op]} (${fmtPct(opsSorted[opsSorted.length - 1].st.acc)}, ${fmtSec(opsSorted[opsSorted.length - 1].st.med)}).`) : null,
		h("p", { class: "small muted" }, "Slow and inaccurate are judged separately: speed is relative to your usual time for problems of the same difficulty."),
		list("Slowest categories", measured.filter((s) => s.primary && s.speedRatio >= 1.1).sort((a, b) => b.speedRatio - a.speedRatio).slice(0, 4), speed),
		list("Slowest times tables, divisors and patterns", measured.filter((s) => !s.primary && s.speedRatio >= 1.15).sort((a, b) => b.speedRatio - a.speedRatio).slice(0, 4), speed),
		list("Most frequent errors", measured.filter((s) => s.accuracy < 0.97).sort((a, b) => a.accuracy - b.accuracy).slice(0, 5), (s) => `${fmtPct(s.accuracy)} first try (n=${s.windowN})`),
		list("Improving", measured.filter((s) => s.trend === "improving"), (s) => s.trendNote),
		list("Stagnating", measured.filter((s) => s.trend === "stagnant"), (s) => s.trendNote),
		list("Deteriorated", measured.filter((s) => s.trend === "deteriorated" || s.trend === "dip"), (s) => `${TREND_LABEL[s.trend]}: ${s.trendNote}`),
		h("p", { class: "small muted", style: "margin-top:12px" }, "Full per-skill table: ", h("a", { href: "#/train", class: "link" }, "Train → Skill profile"), "."),
	);
}

function reportSection(qs: QuestionRecord[], ss: SessionRecord[]): HTMLElement {
	const now = new Date();
	const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const week = periodReport("Last 7 days", qs, ss, startOfDay + DAY - 7 * DAY, startOfDay + DAY);
	const month = periodReport("Last 30 days", qs, ss, startOfDay + DAY - 30 * DAY, startOfDay + DAY);
	const block = (r: ReturnType<typeof periodReport>, vs: string) =>
		h(
			"div",
			{ class: "card" },
			h("h3", null, r.label),
			h("p", { class: "small muted" }, `${r.sessions} sessions · ${r.questions} questions · ${fmtDuration(r.practiceMs)} · compared with the ${vs} before`),
			h("ul", { class: "insights" }, r.insights.map((i) => h("li", { class: i.tone }, i.text))),
		);
	return h("div", null, block(week, "7 days"), block(month, "30 days"));
}
