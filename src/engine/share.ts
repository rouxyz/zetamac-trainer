// What people can choose to share, and nothing else. Two levels, both off by default:
//
// - Averages: rough numbers per problem type and the shape of the learning curve, to
//   give new players better starting forecasts and difficulty.
// - Everything: also each game, question by question, to find out which kinds of
//   practice cause improvement. That needs the order of things, mistakes, session
//   types and the gaps between sessions.
//
// Neither has a name, a real date or time, or anything about the device: those would
// not help answer the question and could point to a person.

import { bucket, isBucket } from "../core/buckets";
import { skillInfo } from "../core/skills";
import { fmtSec } from "../core/stats";
import type { Op, QuestionRecord, SessionRecord } from "../core/types";
import { type Coach, isStandardGame } from "./coach";
import { startOfDay } from "./trajectory";

export interface SharedStats {
	v: 1;
	/** Practice days so far. */
	days: number;
	/** Learning curve: [effective practice days, projected Normal score]. */
	curve: [number, number][];
	/** Per problem type: [answers, average ms, % right first time]. */
	types: Record<string, [number, number, number]>;
}

const MIN_PER_TYPE = 10;
const to = (step: number, x: number) => Math.round(x / step) * step;

/** null until there is enough practice (100 answers) for the numbers to mean anything. */
export function sharedStats(c: Coach): SharedStats | null {
	const t = c.trajectory;
	if (!t) return null;
	const types: SharedStats["types"] = {};
	for (const l of c.leaks) if (l.n >= MIN_PER_TYPE) types[l.bucket.key] = [to(10, l.n), to(50, l.nowMs), to(5, l.accuracy * 100)];
	return { v: 1, days: t.daysPractised, curve: t.points.slice(-60).map((p) => [to(0.5, p.x), Math.round(p.score)]), types };
}

/** The same content in words, for the "exactly what is shared" list. */
export function describeStats(s: SharedStats): string[] {
	return [
		`Practice days: ${s.days}`,
		`Score as practice grew: ${s.curve.map(([, y]) => y).join(", ")}`,
		...Object.entries(s.types).map(([k, [n, ms, acc]]) => `${bucket(k)?.label ?? k}: about ${n} answers, ${fmtSec(ms, 2)}, ${acc}% right first time`),
	];
}

const MAX_QUESTIONS = 2000;
const OPS: Op[] = ["add", "sub", "mul", "div"];

/** [operation 0-3, a, b, ms, ms to first key, flags (1 solved, 2 timing reliable), pace target ms, ...wrong entries] */
export type SharedQuestion = number[];

export interface SharedGame {
	/** Day number with a secret offset: shows how far apart games were, not when. */
	d: number;
	/** Which game of that day it was, from 0. */
	n: number;
	/** Minutes since the previous game ended, in fives; null for the first or after more than a day. */
	gap: number | null;
	kind: string;
	/** Length in seconds; null = no clock. */
	sec: number | null;
	score: number;
	/** 1 = ended early. */
	quit: number;
	/** 1 = standard Normal rules. */
	normal: number;
	/** Problem types the session focused on. */
	focus: string[];
	q: SharedQuestion[];
}

/** Whole local days since 1970, unaffected by daylight saving. */
function dayNumber(t: number): number {
	const d = new Date(startOfDay(t));
	return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
}

/** `offset` comes from the person's secret sharing id, so real dates cannot be worked out. */
export function sharedGame(s: SessionRecord, questions: readonly QuestionRecord[], previousEnd: number | null, offset: number, n = 0): SharedGame {
	const wait = previousEnd === null ? null : Math.max(0, to(5, (s.startedAt - previousEnd) / 60_000));
	return {
		d: dayNumber(s.startedAt) + offset,
		n,
		gap: wait === null || wait > 1440 ? null : wait,
		kind: s.plan?.kind ?? s.mode,
		sec: s.durationSec,
		score: s.score,
		quit: s.interrupted ? 1 : 0,
		normal: isStandardGame({ ...s, interrupted: false }) ? 1 : 0,
		focus: (s.plan?.components ?? []).filter((c) => c.role === "focus").map((c) => c.skill).filter((k) => isBucket(k) || skillInfo(k)).slice(0, 6),
		q: [...questions]
			.sort((x, y) => x.idx - y.idx)
			.slice(0, MAX_QUESTIONS)
			.map((q) => [
				OPS.indexOf(q.op),
				q.a,
				q.b,
				q.rtMs === null ? -1 : to(10, q.rtMs),
				q.firstInputMs === null ? -1 : to(10, q.firstInputMs),
				(q.solved ? 1 : 0) + (q.reliable ? 2 : 0),
				q.targetMs === undefined ? -1 : to(10, q.targetMs),
				// A long number typed as an answer is not a slip in arithmetic, so it stays private.
				...q.wrong.filter((w) => Math.abs(w) < 100_000).slice(0, 5),
			]),
	};
}

const SIGNS = ["+", "-", "×", "÷"];

/** A few questions of a game in words, for the preview. */
export function describeGame(g: SharedGame, n = 4): string {
	const qs = g.q.slice(0, n).map(([o, a, b, ms, , , , ...wrong]) => `${a} ${SIGNS[o]} ${b}${ms >= 0 ? ` in ${fmtSec(ms, 2)}` : ""}${wrong.length ? `, typed ${wrong.join(", ")}${ms >= 0 ? " first" : ""}` : ""}`);
	return `${g.kind} session, ${g.q.length} questions: ${qs.join("; ")}${g.q.length > n ? "…" : ""}`;
}
