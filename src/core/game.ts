// The game loop as a pure state machine. Time comes from injected clocks, so the
// countdown, scoring and response-time logic are unit tested without a browser.
// The UI calls: start → markVisible (after the question is painted) → input (per
// keystroke) → tick (per frame) → pause/resume (visibility) → finish.

import type { Mode, Question, QuestionRecord } from "./types";

export const UNRELIABLE_AFTER_MS = 30_000;

export interface GameOptions {
	sessionId: string;
	mode: Mode;
	adaptive: boolean;
	/** Countdown length in ms, or null for an untimed session. */
	durationMs: number | null;
	/** End after this many solved questions (untimed sessions). */
	questionLimit: number | null;
	next: (index: number) => Question;
	/** Monotonic clock in ms (performance.now in the browser). */
	now: () => number;
	/** Wall clock in ms (Date.now). */
	wall: () => number;
	/** Show the correct answer after this many wrong entries (0 = never). */
	revealAfter: number;
}

export type InputResult =
	| { kind: "correct" }
	| { kind: "wrong"; reveal: boolean }
	| { kind: "pending" }
	| { kind: "ignored" };

interface Live {
	q: Question;
	idx: number;
	/** Monotonic time the question became visible; null until painted. */
	visibleAt: number | null;
	shownWall: number;
	firstInputAt: number | null;
	wrong: number[];
	lastValue: string;
	interrupted: boolean;
	/** Paused time accumulated while this question was on screen. */
	pausedMs: number;
}

export class Game {
	readonly opts: GameOptions;
	state: "ready" | "running" | "paused" | "over" = "ready";
	score = 0;
	readonly records: QuestionRecord[] = [];
	startedAt = 0;
	endedAt = 0;
	interrupted = false;
	private startMono = 0;
	private deadline = 0;
	private pausedAt = 0;
	private pausedTotal = 0;
	private live: Live | null = null;
	private count = 0;

	constructor(opts: GameOptions) {
		this.opts = opts;
	}

	get question(): Question | null {
		return this.live?.q ?? null;
	}

	get wrongCount(): number {
		return this.live?.wrong.length ?? 0;
	}

	start(): void {
		if (this.state !== "ready") return;
		this.state = "running";
		this.startMono = this.opts.now();
		this.startedAt = this.opts.wall();
		this.deadline = this.opts.durationMs === null ? Infinity : this.startMono + this.opts.durationMs;
		this.advance();
	}

	/** Call once the current question has actually been painted. */
	markVisible(): void {
		if (this.live && this.live.visibleAt === null && this.state === "running") {
			this.live.visibleAt = this.opts.now();
		}
	}

	remainingMs(): number {
		if (this.opts.durationMs === null) return Infinity;
		const now = this.state === "paused" ? this.pausedAt : this.opts.now();
		return Math.max(0, this.deadline - now);
	}

	/** Display value for the countdown: whole seconds, rounded up like Zetamac. */
	secondsLeft(): number {
		return Math.ceil(this.remainingMs() / 1000);
	}

	elapsedActiveMs(): number {
		const end = this.state === "over" ? this.endMono : this.state === "paused" ? this.pausedAt : this.opts.now();
		return Math.max(0, end - this.startMono - this.pausedTotal);
	}

	private endMono = 0;

	/** Returns true when the game has just ended. */
	tick(): boolean {
		if (this.state === "running" && this.opts.now() >= this.deadline) {
			this.finish();
			return true;
		}
		return false;
	}

	input(raw: string): InputResult {
		if (this.state !== "running" || !this.live) return { kind: "ignored" };
		if (this.tick()) return { kind: "ignored" };
		const live = this.live;
		const value = normalise(raw);
		if (value === live.lastValue) return { kind: "pending" };
		live.lastValue = value;
		if (live.firstInputAt === null && value !== "") live.firstInputAt = this.opts.now();
		const ans = live.q.answer;
		if (value === String(ans)) {
			this.complete(true, ans);
			return { kind: "correct" };
		}
		const typedDigits = value.replace("-", "").length;
		const ansDigits = String(Math.abs(ans)).length;
		if (typedDigits >= ansDigits && value !== "-") {
			const v = Number(value);
			// Typing more digits after an error is the same mistake, not a new one.
			const w = live.wrong;
			if (w.length > 0 && value.startsWith(String(w[w.length - 1]))) return { kind: "wrong", reveal: this.revealNow() };
			// Right digits, wrong sign: wait for the ± key rather than flag an error.
			if (Math.abs(v) === Math.abs(ans) && typedDigits === ansDigits) return { kind: "pending" };
			live.wrong.push(v);
			return { kind: "wrong", reveal: this.revealNow() };
		}
		return { kind: "pending" };
	}

	private revealNow(): boolean {
		return this.opts.revealAfter > 0 && (this.live?.wrong.length ?? 0) >= this.opts.revealAfter;
	}

	pause(): void {
		if (this.state !== "running") return;
		this.state = "paused";
		this.pausedAt = this.opts.now();
		this.interrupted = true;
		if (this.live) this.live.interrupted = true;
	}

	resume(): void {
		if (this.state !== "paused") return;
		const d = this.opts.now() - this.pausedAt;
		this.pausedTotal += d;
		if (this.deadline !== Infinity) this.deadline += d;
		if (this.live) this.live.pausedMs += d;
		this.state = "running";
	}

	/** End the game now (time up, question limit, or quit). */
	finish(): void {
		if (this.state === "over" || this.state === "ready") return;
		if (this.state === "paused") this.resume();
		const live = this.live;
		if (live && (live.wrong.length > 0 || live.firstInputAt !== null)) {
			this.pushRecord(live, false, live.lastValue === "" ? null : Number(live.lastValue));
		}
		this.live = null;
		this.endMono = this.opts.now();
		this.endedAt = this.opts.wall();
		this.state = "over";
	}

	private complete(solved: boolean, value: number): void {
		const live = this.live!;
		this.pushRecord(live, solved, value);
		if (solved) this.score++;
		if (this.opts.questionLimit !== null && this.score >= this.opts.questionLimit) {
			this.live = null;
			this.finish();
			return;
		}
		this.advance();
	}

	private pushRecord(live: Live, solved: boolean, value: number | null): void {
		const now = this.opts.now();
		const visible = live.visibleAt;
		const rt = solved && visible !== null ? now - visible - live.pausedMs : null;
		const first = live.firstInputAt !== null && visible !== null ? live.firstInputAt - visible : null;
		const reliable = solved && rt !== null && rt >= 0 && rt <= UNRELIABLE_AFTER_MS && !live.interrupted;
		const q = live.q;
		this.records.push({
			id: `${this.opts.sessionId}:${live.idx}`,
			sessionId: this.opts.sessionId,
			idx: live.idx,
			op: q.op,
			a: q.a,
			b: q.b,
			answer: q.answer,
			text: q.text,
			skills: q.skills,
			difficulty: q.difficulty,
			wrong: live.wrong,
			userAnswer: value !== null && Number.isFinite(value) ? value : null,
			solved,
			firstTryCorrect: solved && live.wrong.length === 0,
			rtMs: rt === null ? null : Math.round(rt),
			firstInputMs: first === null ? null : Math.round(Math.max(0, first)),
			reliable,
			shownAt: live.shownWall,
			mode: this.opts.mode,
			adaptive: this.opts.adaptive,
			...(q.targetMs !== undefined ? { targetMs: q.targetMs } : {}),
		});
	}

	private advance(): void {
		const idx = this.count++;
		this.live = {
			q: this.opts.next(idx),
			idx,
			visibleAt: null,
			shownWall: this.opts.wall(),
			firstInputAt: null,
			wrong: [],
			lastValue: "",
			interrupted: false,
			pausedMs: 0,
		};
	}
}

/** Keep digits and a single leading minus. */
export function normalise(raw: string): string {
	const neg = raw.trim().startsWith("-") || raw.trim().startsWith("−");
	const digits = raw.replace(/[^0-9]/g, "");
	return (neg ? "-" : "") + digits;
}
