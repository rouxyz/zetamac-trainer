// Post-session and periodic reports. Every statement is computed from recorded
// answers, and "improved"/"slower" claims require a minimum sample and a change
// larger than a noise threshold; otherwise the report says the data is inconclusive.

import { bucket, bucketOf, isBucket } from "../core/buckets";
import { OP_LABEL, skillLabel } from "../core/skills";
import { fmtPct, fmtSec, median } from "../core/stats";
import type { Op, QuestionRecord, SessionRecord } from "../core/types";
import type { Coach } from "./coach";
import { buildProfile, type Profile, STATUS_LABEL } from "./profile";
import { formNow, untimedSessions } from "./trajectory";
import { isMiss, isTypo } from "./typo";

export interface Insight {
	tone: "up" | "down" | "flat" | "info";
	text: string;
}

const MIN_N = 8;

interface Stats {
	n: number;
	acc: number;
	med: number;
	timed: number;
}

export function statsOf(rs: readonly QuestionRecord[]): Stats {
	const att = rs.filter((r) => r.solved || r.wrong.length > 0);
	const times = att.flatMap((r) => (r.reliable && r.firstTryCorrect && r.rtMs !== null ? [r.rtMs] : []));
	return {
		n: att.length,
		acc: att.length ? att.filter((r) => r.firstTryCorrect).length / att.length : NaN,
		med: median(times),
		timed: times.length,
	};
}

/** Does this answer belong to a plan component (a problem type or a skill tag)? */
const trains = (r: QuestionRecord, key: string) => (isBucket(key) ? bucketOf(r.op, r.a, r.b) === key : r.skills.includes(key));
const labelFor = (key: string) => bucket(key)?.label ?? skillLabel(key);

/** Two-proportion z test at ~95%: is the accuracy change bigger than noise? */
function accChange(a: Stats, b: Stats): "up" | "down" | "flat" | "unknown" {
	if (a.n < MIN_N || b.n < MIN_N) return "unknown";
	const p = (a.acc * a.n + b.acc * b.n) / (a.n + b.n);
	const se = Math.sqrt(p * (1 - p) * (1 / a.n + 1 / b.n));
	if (se === 0) return "flat";
	const z = (b.acc - a.acc) / se;
	return z > 1.96 ? "up" : z < -1.96 ? "down" : "flat";
}

/** Median time change counts only with ≥ 8 timed answers each side and ≥ 10% difference. */
function timeChange(a: Stats, b: Stats): "faster" | "slower" | "flat" | "unknown" {
	if (a.timed < MIN_N || b.timed < MIN_N) return "unknown";
	const r = b.med / a.med;
	return r <= 0.9 ? "faster" : r >= 1.1 ? "slower" : "flat";
}

function describe(label: string, before: Stats, now: Stats, against: string): Insight[] {
	const out: Insight[] = [];
	const t = timeChange(before, now);
	const a = accChange(before, now);
	if (t === "unknown" && a === "unknown") return out;
	if (t === "faster")
		out.push({
			tone: "up",
			text: `${label}: median ${fmtSec(now.med)}, faster than ${fmtSec(before.med)} ${against}.`,
		});
	else if (t === "slower")
		out.push({
			tone: "down",
			text: `${label}: median ${fmtSec(now.med)}, slower than ${fmtSec(before.med)} ${against}.`,
		});
	if (a === "up")
		out.push({ tone: "up", text: `${label}: accuracy ${fmtPct(now.acc)}, up from ${fmtPct(before.acc)} ${against}.` });
	else if (a === "down")
		out.push({
			tone: "down",
			text: `${label}: accuracy ${fmtPct(now.acc)}, down from ${fmtPct(before.acc)} ${against}.`,
		});
	if (out.length === 0 && (t === "flat" || a === "flat"))
		out.push({
			tone: "flat",
			text: `${label}: no clear change ${against} (${fmtPct(now.acc)}, median ${fmtSec(now.med)}).`,
		});
	return out;
}

export interface SessionReport {
	headline: string;
	insights: Insight[];
	stats: Stats;
	comparable: number;
}

/**
 * Report for one finished session. `history` = all stored sessions and questions
 * *before* this one (so comparisons never include the session itself).
 */
export function sessionReport(
	session: SessionRecord,
	records: readonly QuestionRecord[],
	prevSessions: readonly SessionRecord[],
	prevQuestions: readonly QuestionRecord[],
	after: Profile,
): SessionReport {
	const st = statsOf(records);
	const insights: Insight[] = [];
	const comparable = prevSessions
		.filter((s) => s.label === session.label && s.id !== session.id && !s.interrupted)
		.sort((a, b) => b.endedAt - a.endedAt)
		.slice(0, 5);
	if (comparable.length >= 3) {
		const med = median(comparable.map((s) => s.score));
		const d = session.score - med;
		insights.push({
			tone: d > 0 ? "up" : d < 0 ? "down" : "flat",
			text: `Score ${session.score} vs a median of ${med} over your previous ${comparable.length} “${session.label}” games.`,
		});
		const ids = new Set(comparable.map((s) => s.id));
		const before = statsOf(prevQuestions.filter((q) => ids.has(q.sessionId)));
		insights.push(...describe("Overall", before, st, `in those games`));
	} else {
		insights.push({
			tone: "info",
			text: `Fewer than 3 earlier “${session.label}” games to compare with, so no score trend yet.`,
		});
	}

	// Per-operation comparison against the last 200 earlier answers of that operation.
	for (const op of ["add", "sub", "mul", "div"] as Op[]) {
		const now = statsOf(records.filter((r) => r.op === op));
		if (now.n < MIN_N) continue;
		const before = statsOf(prevQuestions.filter((q) => q.op === op).slice(-200));
		insights.push(...describe(OP_LABEL[op], before, now, "your recent average").filter((i) => i.tone !== "flat"));
	}

	// Targeted categories from the plan.
	if (session.plan) {
		for (const c of session.plan.components.filter((c) => c.role === "focus")) {
			const now = statsOf(records.filter((r) => trains(r, c.skill)));
			const before = statsOf(prevQuestions.filter((q) => trains(q, c.skill)).slice(-60));
			const lines = describe(`Focus — ${labelFor(c.skill)}`, before, now, "your previous 60 answers");
			insights.push(
				...(lines.length
					? lines
					: [
							{
								tone: "info" as const,
								text: `Focus — ${labelFor(c.skill)}: ${now.n} answers this session; too few to compare reliably.`,
							},
						]),
			);
		}
		if (session.plan.speedObjectiveMs) {
			const focusKeys = session.plan.components.filter((c) => c.role === "focus").map((c) => c.skill);
			const fs = statsOf(records.filter((r) => r.skills.some((k) => focusKeys.includes(k))));
			if (fs.timed >= MIN_N)
				insights.push({
					tone: fs.med <= session.plan.speedObjectiveMs ? "up" : "info",
					text: `Speed objective ${fmtSec(session.plan.speedObjectiveMs)}: focus median was ${fmtSec(fs.med)} — ${
						fs.med <= session.plan.speedObjectiveMs ? "met" : "not met yet"
					}.`,
				});
		}
		if (st.n >= MIN_N)
			insights.push({
				tone: st.acc >= session.plan.accuracyObjective ? "up" : "info",
				text: `Accuracy objective ${fmtPct(session.plan.accuracyObjective)}: ${fmtPct(st.acc)} — ${
					st.acc >= session.plan.accuracyObjective ? "met" : "not met"
				}.`,
			});
	}

	// Slowest categories this session relative to the user's speed model.
	const slowest = slowestCategories(records, after);
	if (slowest.length)
		insights.push({
			tone: "info",
			text: `Slowest relative to difficulty this session: ${slowest.map((s) => `${s.label} (${s.ratio.toFixed(1)}×)`).join(", ")}.`,
		});

	if (session.fatigue)
		insights.push({
			tone: "info",
			text: "The last third of this session was clearly slower or less accurate than the first third. That can be fatigue, so these answers count half in your skill ratings.",
		});
	if (session.interrupted)
		insights.push({
			tone: "info",
			text: "The session was ended early, so it is left out of score comparisons.",
		});

	const weak = [...after.skills.values()]
		.filter((s) => s.primary && (s.status === "inaccurate" || s.status === "slow"))
		.slice(0, 3);
	if (weak.length)
		insights.push({
			tone: "info",
			text: `Remaining weaknesses: ${weak.map((s) => `${s.label} (${STATUS_LABEL[s.status].toLowerCase()})`).join("; ")}.`,
		});

	const headline =
		session.durationSec === null
			? `${session.score} correct · ${fmtPct(st.acc)} first try`
			: `Score ${session.score} · ${fmtPct(st.acc)} first try · median ${fmtSec(st.med)}`;
	return { headline, insights, stats: st, comparable: comparable.length };
}

/** What this session did to the forecast and the pace target, and how the misses went the next time their type came up. */
export function coachInsights(c: Coach, session: SessionRecord, records: readonly QuestionRecord[], all: readonly QuestionRecord[], sessions: readonly SessionRecord[]): Insight[] {
	const out: Insight[] = [];
	const t = c.trajectory;
	if (t) {
		const before = formNow(c.pace, all.filter((q) => q.sessionId !== session.id && q.shownAt < session.startedAt), untimedSessions(sessions));
		const now = Math.round(t.form.mid);
		const was = before ? Math.round(before.mid) : now;
		const week = t.week ? ` This week's goal is ${t.week.target}${t.week.met ? ", reached" : ""}.` : "";
		out.push({ tone: now > was ? "up" : now < was ? "down" : "flat", text: `Projected Normal score ${now}${now === was ? ", unchanged" : `, from ${was}`}.${week}` });
	}
	const paced = records.filter((r) => r.targetMs !== undefined && r.solved);
	if (paced.length >= MIN_N) {
		const beat = paced.filter((r) => r.firstTryCorrect && r.rtMs !== null && r.rtMs <= r.targetMs!).length;
		out.push({ tone: "info", text: `Beat the pace on ${beat} of ${paced.length}. It tightens when you beat it and eases when you don't.` });
	}
	if (session.plan?.followUp) {
		const answered = records.filter((r) => r.solved || r.wrong.length > 0);
		const missed = answered.filter(isMiss);
		const type = (r: QuestionRecord) => bucketOf(r.op, r.a, r.b);
		// Whether it went better the next time that type came up, which is what a follow-up is for.
		const next = missed.flatMap((m) => answered.find((r) => r.idx > m.idx && type(r) === type(m)) ?? []);
		const right = next.filter((r) => !isMiss(r)).length;
		if (missed.length)
			out.push({
				tone: "info",
				text: [
					`${missed.length} missed.`,
					next.length === 1 ? `The next question of the same type was ${right ? "right" : "missed as well"}.` : next.length ? `The next question of the same type was right ${right} ${right === 1 ? "time" : "times"} out of ${next.length}.` : "",
					missed.some((r) => r.op === "mul" || r.op === "div") ? "Missed × and ÷ problems come back on another day." : "",
				].filter(Boolean).join(" "),
			});
		const typos = answered.filter(isTypo).length;
		if (typos) out.push({ tone: "info", text: typos === 1 ? "1 typo put right at once. It does not count as something to practise." : `${typos} typos put right at once. They do not count as something to practise.` });
	}
	return out;
}

export function slowestCategories(
	records: readonly QuestionRecord[],
	p: Profile,
): { key: string; label: string; ratio: number }[] {
	const by = new Map<string, number[]>();
	for (const r of records) {
		if (!(r.reliable && r.firstTryCorrect && r.rtMs)) continue;
		const resid = Math.log(r.rtMs) - (p.speed.a + p.speed.b * r.difficulty);
		const key = r.skills[0];
		if (!by.has(key)) by.set(key, []);
		by.get(key)!.push(resid);
	}
	return [...by.entries()]
		.filter(([, xs]) => xs.length >= 4)
		.map(([key, xs]) => ({ key, label: skillLabel(key), ratio: Math.exp(median(xs)) }))
		.filter((x) => x.ratio >= 1.2)
		.sort((a, b) => b.ratio - a.ratio)
		.slice(0, 2);
}

export interface PeriodReport {
	label: string;
	sessions: number;
	questions: number;
	practiceMs: number;
	bestScore: number | null;
	insights: Insight[];
}

/** Weekly / monthly report: [from, to) compared against the period of equal length before it. */
export function periodReport(
	label: string,
	questions: readonly QuestionRecord[],
	sessions: readonly SessionRecord[],
	from: number,
	to: number,
): PeriodReport {
	const len = to - from;
	const inP = (t: number) => t >= from && t < to;
	const inPrev = (t: number) => t >= from - len && t < from;
	const ss = sessions.filter((s) => inP(s.endedAt));
	const qs = questions.filter((q) => inP(q.shownAt));
	const prevQs = questions.filter((q) => inPrev(q.shownAt));
	const insights: Insight[] = [];
	if (qs.length === 0) {
		insights.push({ tone: "info", text: "No practice recorded in this period." });
	} else {
		insights.push(...describe("Overall", statsOf(prevQs), statsOf(qs), "the previous period"));
		for (const op of ["add", "sub", "mul", "div"] as Op[]) {
			insights.push(
				...describe(
					OP_LABEL[op],
					statsOf(prevQs.filter((q) => q.op === op)),
					statsOf(qs.filter((q) => q.op === op)),
					"the previous period",
				).filter((i) => i.tone !== "flat"),
			);
		}
		const bench = ss.filter((s) => s.mode === "benchmark" && !s.interrupted);
		const prevBench = sessions.filter((s) => s.mode === "benchmark" && !s.interrupted && inPrev(s.endedAt));
		if (bench.length && prevBench.length)
			insights.push({
				tone: "info",
				text: `Benchmark median ${median(bench.map((s) => s.score))} (${bench.length} runs) vs ${median(
					prevBench.map((s) => s.score),
				)} (${prevBench.length} runs) in the previous period.`,
			});
		const profile = buildProfile(
			questions.filter((q) => q.shownAt < to),
			sessions.filter((s) => s.endedAt < to),
			to,
		);
		const det = [...profile.skills.values()].filter((s) => s.trend === "deteriorated").map((s) => s.label);
		const imp = [...profile.skills.values()].filter((s) => s.trend === "improving").map((s) => s.label);
		if (imp.length) insights.push({ tone: "up", text: `Improving at period end: ${imp.slice(0, 4).join(", ")}.` });
		if (det.length) insights.push({ tone: "down", text: `Deteriorated at period end: ${det.slice(0, 4).join(", ")}.` });
	}
	const timed = ss.filter((s) => s.durationSec !== null && s.mode !== "accuracy");
	return {
		label,
		sessions: ss.length,
		questions: qs.filter((q) => q.solved || q.wrong.length > 0).length,
		practiceMs: ss.reduce((a, s) => a + s.activeMs, 0),
		bestScore: timed.length ? Math.max(...timed.map((s) => s.score)) : null,
		insights,
	};
}
