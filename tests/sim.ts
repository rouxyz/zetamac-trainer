// A deterministic simulated player for engine tests: per-skill accuracy and
// speed multipliers, so tests can check the engine finds planted weaknesses.

import { seeded, standardQuestion, NORMAL, type Rng } from "../src/core/generate";
import type { Mode, Question, QuestionRecord, SessionPlan, SessionRecord } from "../src/core/types";

export interface Player {
	/** Probability of a first-try error for a skill key (primary). */
	errorRate: (q: Question) => number;
	/** Response time in ms. */
	timeMs: (q: Question, rng: Rng) => number;
}

export const baseline: Player = {
	errorRate: () => 0.03,
	timeMs: (q, rng) => 600 + 260 * q.difficulty * (0.8 + 0.4 * rng()),
};

export function withWeakness(
	p: Player,
	skill: string,
	opts: { error?: number; slow?: number },
): Player {
	return {
		errorRate: (q) => (q.skills.includes(skill) && opts.error !== undefined ? opts.error : p.errorRate(q)),
		timeMs: (q, rng) => p.timeMs(q, rng) * (q.skills.includes(skill) ? (opts.slow ?? 1) : 1),
	};
}

/** A wrong answer two out in its last digit. Never the key next to the right one, so never taken for a typo. */
export const wrongFor = (answer: number) => (Math.abs(answer) % 10 >= 8 ? answer - 2 * Math.sign(answer) : answer + 2 * (Math.sign(answer) || 1));
/** The answer typed with the key beside its last digit. */
export const beside = (answer: number) => Math.sign(answer || 1) * (Math.floor(Math.abs(answer) / 10) * 10 + [8, 2, 1, 2, 5, 4, 5, 8, 7, 8][Math.abs(answer) % 10]);

let counter = 0;

/** Simulate one session; returns records like the real game would save. */
export function simulate(
	player: Player,
	opts: {
		start: number;
		count: number;
		mode?: Mode;
		next?: (i: number) => Question;
		seed?: number;
		plan?: SessionPlan | null;
		fatigueAfter?: number;
		label?: string;
	},
): { session: SessionRecord; questions: QuestionRecord[] } {
	const rng = seeded(opts.seed ?? ++counter * 7919);
	const id = `sim-${++counter}`;
	const next = opts.next ?? (() => standardQuestion(NORMAL, rng));
	let t = opts.start;
	const questions: QuestionRecord[] = [];
	let score = 0;
	let withErrors = 0;
	for (let i = 0; i < opts.count; i++) {
		const q = next(i);
		const tired = opts.fatigueAfter !== undefined && i >= opts.fatigueAfter;
		const wrongFirst = rng() < player.errorRate(q) * (tired ? 3 : 1);
		const rt = Math.round(player.timeMs(q, rng) * (tired ? 1.8 : 1) + (wrongFirst ? 900 : 0));
		questions.push({
			id: `${id}:${i}`,
			sessionId: id,
			idx: i,
			op: q.op,
			a: q.a,
			b: q.b,
			answer: q.answer,
			text: q.text,
			skills: q.skills,
			difficulty: q.difficulty,
			wrong: wrongFirst ? [wrongFor(q.answer)] : [],
			userAnswer: q.answer,
			solved: true,
			firstTryCorrect: !wrongFirst,
			rtMs: rt,
			firstInputMs: Math.round(rt * 0.6),
			reliable: true,
			shownAt: t,
			mode: opts.mode ?? "standard",
			adaptive: false,
		});
		score++;
		if (wrongFirst) withErrors++;
		t += rt + 50;
	}
	const session: SessionRecord = {
		id,
		mode: opts.mode ?? "standard",
		startedAt: opts.start,
		endedAt: t,
		durationSec: 120,
		activeMs: t - opts.start,
		score,
		attempted: opts.count,
		withErrors,
		wrongEntries: withErrors,
		interrupted: false,
		fatigue: false,
		settings: NORMAL,
		plan: opts.plan ?? null,
		label: opts.label ?? "Normal · 120 s",
		appVersion: "test",
	};
	return { session, questions };
}
