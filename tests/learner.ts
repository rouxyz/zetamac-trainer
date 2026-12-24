// A simulated learner whose skill changes with practice, for checking that the coach
// spends practice where it raises the score, and that the forecast is calibrated.
//
// Assumptions (they are assumptions, not findings): each problem type has its own
// time gap that shrinks with practice on it, a third of the benefit spreads to the
// same family, practice within one day saturates, and errors shrink the same way.

import { BUCKETS, bucketOf, familyOf } from "../src/core/buckets";
import { Game } from "../src/core/game";
import type { Rng } from "../src/core/generate";
import type { Mode, Question, QuestionRecord, SessionPlan, SessionRecord } from "../src/core/types";
import { averageMs, bucketTimes, fitPace } from "../src/engine/pace";

export interface LearnerSpec {
	/** Starting average time per type, ms, before errors. */
	start: (key: string) => number;
	/** Time that practice cannot go below. */
	limit: (key: string) => number;
	error: (key: string) => number;
	/** Effective answers on a type to close ~63% of its gap. */
	rate: (key: string) => number;
	noise: number;
}

export class Learner {
	private practice = new Map<string, number>();
	private today = new Map<string, number>();
	readonly spec: LearnerSpec;
	private rng: Rng;
	constructor(spec: LearnerSpec, rng: Rng) {
		this.spec = spec;
		this.rng = rng;
	}

	private done(key: string): number {
		let x = this.practice.get(key) ?? 0;
		for (const [k, v] of this.practice) if (k !== key && familyOf(k) === familyOf(key)) x += 0.08 * v;
		return x;
	}
	time(key: string): number {
		return this.spec.limit(key) + (this.spec.start(key) - this.spec.limit(key)) * Math.exp(-this.done(key) / this.spec.rate(key));
	}
	error(key: string): number {
		return 0.03 + (this.spec.error(key) - 0.03) * Math.exp(-this.done(key) / this.spec.rate(key));
	}
	/** Expected score-relevant time saved by one more answer on this type, now. */
	gain(key: string): number {
		const b = BUCKETS.find((x) => x.key === key)!;
		const left = this.time(key) - this.spec.limit(key) + 1300 * (this.error(key) - 0.03);
		return ((b.share * left) / this.spec.rate(key)) * Math.exp(-(this.today.get(key) ?? 0) / 40);
	}
	newDay(): void {
		this.today.clear();
	}
	/** The true average Normal score right now. */
	score(): number {
		return 120_000 / BUCKETS.reduce((a, b) => a + b.share * (this.time(b.key) + 1300 * this.error(b.key)), 0);
	}

	/** Answer one question; returns the time taken and whether the first try was wrong. */
	answer(q: Question): { rt: number; wrong: boolean } {
		const key = bucketOf(q.op, q.a, q.b) ?? `n.${q.op}.${q.op === "add" || q.op === "sub" ? 2 : 12}`;
		const wrong = this.rng() < this.error(key);
		const z = Math.sqrt(-2 * Math.log(1 - this.rng())) * Math.cos(2 * Math.PI * this.rng());
		// Within a type, harder problems take longer.
		const size = averageMs(REF, q) / REF_MEAN.get(key)!;
		const rt = this.time(key) * (Number.isFinite(size) ? size : 1) * Math.exp(this.spec.noise * z - this.spec.noise ** 2 / 2) + (wrong ? 1300 : 0);
		const n = (this.today.get(key) ?? 0) + 1;
		this.today.set(key, n);
		this.practice.set(key, (this.practice.get(key) ?? 0) + Math.exp(-n / 40));
		return { rt: Math.max(350, rt), wrong };
	}
}

const REF = fitPace([]);
const REF_MEAN = bucketTimes(REF);

let seq = 0;
/** Play one session through the real Game state machine. */
export function playSession(
	learner: Learner,
	opts: { start: number; mode: Mode; label: string; durationSec: number | null; questionLimit: number | null; plan: SessionPlan | null; settings: SessionRecord["settings"]; next: (i: number) => Question; observe?: (r: QuestionRecord) => void },
): { session: SessionRecord; questions: QuestionRecord[] } {
	let t = 0;
	const id = `learner-${++seq}`;
	const game = new Game({ sessionId: id, mode: opts.mode, adaptive: opts.plan !== null, durationMs: opts.durationSec === null ? null : opts.durationSec * 1000, questionLimit: opts.questionLimit, next: opts.next, now: () => t, wall: () => opts.start + t, revealAfter: 0 });
	game.start();
	while (game.state === "running") {
		game.markVisible();
		const q = game.question!;
		const { rt, wrong } = learner.answer(q);
		if (wrong) {
			t += rt * 0.5;
			if (game.tick()) break;
			const w = q.answer % 10 === 9 ? q.answer - 1 : q.answer + 1;
			game.input(String(w));
			t += rt * 0.5;
		} else t += rt;
		if (game.tick()) break;
		game.input("");
		const before = game.records.length;
		game.input(String(q.answer));
		if (game.records.length > before) opts.observe?.(game.records[game.records.length - 1]);
	}
	const rs = [...game.records];
	return {
		questions: rs,
		session: { id, mode: opts.mode, startedAt: opts.start, endedAt: opts.start + t, durationSec: opts.durationSec, activeMs: t, score: game.score, attempted: rs.length, withErrors: rs.filter((r) => r.wrong.length).length, wrongEntries: rs.reduce((a, r) => a + r.wrong.length, 0), interrupted: false, fatigue: false, settings: opts.settings, plan: opts.plan, label: opts.label, appVersion: "test" },
	};
}
