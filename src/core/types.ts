// Shared data types. Everything persisted is plain JSON (no classes, no Dates).

export type Op = "add" | "sub" | "mul" | "div";

export interface Question {
	op: Op;
	a: number;
	b: number;
	answer: number;
	/** Display text, e.g. "105 - 60". */
	text: string;
	/** Primary skill key (one per question) followed by secondary tags. */
	skills: string[];
	/** Heuristic difficulty, on the same scale as skill ratings. */
	difficulty: number;
}

export type Mode = "standard" | "adaptive" | "focus" | "speed" | "accuracy" | "mixed" | "benchmark";

export interface Range {
	min: number;
	max: number;
}

export interface GameSettings {
	ops: Record<Op, boolean>;
	/** Addition operand ranges; subtraction is addition in reverse (Zetamac rule). */
	addA: Range;
	addB: Range;
	/** Multiplication factor ranges; division is multiplication in reverse. */
	mulA: Range;
	mulB: Range;
	/** Allow subtraction to produce negative answers (a - b with b > a). */
	negatives: boolean;
	durationSec: number;
}

/** One answered (or abandoned) question, as stored in IndexedDB. */
export interface QuestionRecord {
	id: string;
	sessionId: string;
	idx: number;
	op: Op;
	a: number;
	b: number;
	answer: number;
	text: string;
	skills: string[];
	difficulty: number;
	/** Wrong values submitted before the correct one (or before time ran out). */
	wrong: number[];
	/** The final value entered: the answer if solved. */
	userAnswer: number | null;
	solved: boolean;
	firstTryCorrect: boolean;
	/** Visible -> solved, in ms (performance.now based, pauses excluded). */
	rtMs: number | null;
	/** Visible -> first keystroke. */
	firstInputMs: number | null;
	/** False when the timing is unusable (backgrounded, paused, > 30 s, unsolved). */
	reliable: boolean;
	/** Wall-clock time the question was shown (epoch ms). */
	shownAt: number;
	mode: Mode;
	adaptive: boolean;
}

export interface SessionRecord {
	id: string;
	mode: Mode;
	startedAt: number;
	endedAt: number;
	/** Configured length in seconds, or null for untimed (question-count) sessions. */
	durationSec: number | null;
	/** Active play time in ms, pauses excluded. */
	activeMs: number;
	score: number;
	/** Questions shown that received input or were solved. */
	attempted: number;
	/** Questions solved with at least one wrong entry first. */
	withErrors: number;
	wrongEntries: number;
	interrupted: boolean;
	/** Possible fatigue detected within the session (see engine/fatigue). */
	fatigue: boolean;
	settings: GameSettings | null;
	plan: SessionPlan | null;
	/** Label shown in history, e.g. "Normal · 120 s". */
	label: string;
	appVersion: string;
}

export type SessionKind = "calibration" | "weakness" | "speed" | "accuracy" | "retention" | "focus" | "mixed";

export interface PlanComponent {
	skill: string;
	weight: number;
	role: "focus" | "near" | "review" | "mixed";
}

export interface SessionPlan {
	kind: SessionKind;
	title: string;
	/** Plain-language reasons, each grounded in a statistic. */
	reasons: string[];
	evidence: { label: string; value: string }[];
	components: PlanComponent[];
	durationSec: number | null;
	questionCount: number | null;
	estimatedQuestions: number;
	/** Expected SRT score the sampler aims for (start and end of the session, for ramping). */
	targetScore: { start: number; end: number };
	accuracyObjective: number;
	/** Target median response time for focus skills, ms (null = none). */
	speedObjectiveMs: number | null;
	includesReview: boolean;
	goal: string;
	/** Start blocked (focus skills only) for the first fraction of the session. */
	blockedFraction: number;
	createdAt: number;
}
