// A simulated learner whose skill changes with practice, for checking that the coach
// spends practice where it raises the score, and that the forecast is calibrated.
//
// Everything here is an assumption, not a finding. The basic ones: each problem type
// has its own time gap that shrinks with practice on it, part of the benefit spreads
// to the rest of its family, practice on one type within a day saturates, and errors
// shrink the same way. What re-tests, the pace bar and quicker methods do is set by
// `Assumptions`, each with a setting where it does nothing and, where that is
// possible, one where it does harm. The learner only ever reacts to what a person
// would see (the same problem again, a pace bar, a first step), never to being coached.

import { BUCKETS, bucketOf, familyOf } from "../src/core/buckets";
import { Game } from "../src/core/game";
import { randInt, type Rng, seeded } from "../src/core/generate";
import { firstStep, methodFor } from "../src/core/methods";
import { makeQuestion } from "../src/core/skills";
import { clamp } from "../src/core/stats";
import type { Mode, Question, QuestionRecord, SessionPlan, SessionRecord } from "../src/core/types";
import { problemKey } from "../src/engine/deck";
import { averageMs, fitPace } from "../src/engine/pace";

export interface LearnerSpec {
	/** Starting average time per type, ms, before errors. */
	start: (key: string) => number;
	/** Time that practice cannot go below. */
	limit: (key: string) => number;
	error: (key: string) => number;
	/** Effective answers on a type to close ~63% of its gap. */
	rate: (key: string) => number;
	noise: number;
	/** Time a slip costs, ms. */
	slip?: number;
}

export interface Assumptions {
	/** What an answer teaches when the same problem already came up this session (1 = as much as a new problem). */
	repeatValue: number;
	/** What an answer teaches when a pace bar is on screen (1 = the same as without). */
	paceValue: number;
	/** How much the pace bar makes them hurry: 1 = 10% quicker and twice the errors while it shows. */
	hurry: number;
	/** What an answer teaches when the first try was wrong (1 = as much as a right one, below 0 = the mistake is learned). */
	mistakeValue: number;
	/** How much quicker a type becomes once the shown method is settled. Below 0, it is worse for them than their own way. */
	methodGain: number;
	/** How much slower a new method is at first; the cost fades over about 30 answers. */
	methodDip: number;
	/** Chance that being shown one first step makes them switch to that method. */
	methodUptake: number;
	/** How much quicker one exact × or ÷ problem becomes once it is known by heart. */
	itemShare: number;
	/** Answers on one type in a day after which another teaches 63% less. */
	daySaturation: number;
	/** Share of the benefit that reaches each other type in the same family. */
	familySpread: number;
	/** Share of what practice has built up that fades each day. */
	forgetting: number;
}

/** Re-tests, the pace bar and methods teach nothing special, and there is no item memory or forgetting. */
export const PLAIN_ASSUMPTIONS: Assumptions = { repeatValue: 1, paceValue: 1, hurry: 0, mistakeValue: 1, methodGain: 0, methodDip: 0, methodUptake: 0, itemShare: 0, daySaturation: 40, familySpread: 0.08, forgetting: 0 };

/** Smaller assumptions that are not varied. All are guesses. */
export interface Fixed {
	/** The same problem again within a session is quicker and safer, whatever it teaches. */
	repeatTime: number;
	repeatError: number;
	/** Without a clock people take longer and slip less. */
	untimedTime: number;
	untimedError: number;
	/** Reading a first step, ms. */
	hintMs: number;
	/** Chance, per type, that they do not yet use the quicker method. */
	unknown: number;
	/** Chance per answer of finding the quicker method without being told, in any kind of game. */
	discover: number;
	/** What an answer teaches at full hurry (`hurry` = 1), against an unhurried one. */
	hurriedValue: number;
	/** Spread (SD of the log) of how hard single × and ÷ problems are for this person. */
	itemSpread: number;
	/** Day-to-day wobble in speed (SD of the log). */
	wobble: number;
}
const NOTHING_FIXED: Fixed = { repeatTime: 1, repeatError: 1, untimedTime: 1, untimedError: 1, hintMs: 0, unknown: 0, discover: 0, hurriedValue: 1, itemSpread: 0, wobble: 0 };
export const REALISTIC: Fixed = { repeatTime: 0.75, repeatError: 0.5, untimedTime: 1.25, untimedError: 0.7, hintMs: 500, unknown: 0.5, discover: 0.001, hurriedValue: 1, itemSpread: 0.2, wobble: 0.05 };

const ERROR_FLOOR = 0.03;
const N = BUCKETS.length;
const INDEX = new Map(BUCKETS.map((b, i) => [b.key, i]));
const FAMILY = BUCKETS.map((b, i) => BUCKETS.flatMap((c, j) => (j !== i && familyOf(c.key) === familyOf(b.key) ? [j] : [])));
const HAS_METHOD = BUCKETS.map((b) => methodFor(b.key) !== null);

// Within a type, harder problems take longer. Sizes are relative to the type's exact
// average over a Normal game, so `score()` is what Normal games really average.
const REF = fitPace([]);
const SIZE_MEAN = new Array<number>(N).fill(0);
/** Every × and ÷ problem of a Normal game: few enough to meet the same one again. */
const ITEMS: { type: number; size: number; weight: number }[] = [];
const ITEM_OF = new Map<string, number>();
{
	const count = new Array<number>(N).fill(0);
	const add = (q: Question) => {
		const k = INDEX.get(bucketOf(q.op, q.a, q.b)!)!;
		const size = averageMs(REF, q);
		SIZE_MEAN[k] += size;
		count[k]++;
		if (q.op === "add" || q.op === "sub") return;
		const id = problemKey(q);
		const i = ITEM_OF.get(id);
		if (i !== undefined) ITEMS[i].weight++;
		else {
			ITEM_OF.set(id, ITEMS.length);
			ITEMS.push({ type: k, size, weight: 1 });
		}
	};
	for (let x = 2; x <= 100; x++)
		for (let y = 2; y <= 100; y++) {
			add(makeQuestion("add", x, y));
			add(makeQuestion("sub", x + y, x));
			if (x <= 12) {
				add(makeQuestion("mul", x, y));
				add(makeQuestion("div", x * y, x));
			}
		}
	for (let k = 0; k < N; k++) SIZE_MEAN[k] /= count[k];
	for (const it of ITEMS) {
		it.size /= SIZE_MEAN[it.type];
		it.weight /= count[it.type];
	}
}

const normal = (rng: Rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());

export class Learner {
	readonly spec: LearnerSpec;
	readonly a: Assumptions;
	readonly fixed: Fixed;
	private rng: Rng;
	/** Chance events the original model did not have, kept apart so they do not shift its random numbers. */
	private luck: Rng;
	private start: number[];
	private limit: number[];
	private err: number[];
	private rate: number[];
	private slip: number;
	private practice = new Array<number>(N).fill(0);
	private today = new Array<number>(N).fill(0);
	private day = -1;
	private lastDay = -99;
	private form = 1;
	/** Per type: -2 nothing better to learn, -1 not found yet, else answers since switching. */
	private method: number[];
	private itemTime: number[] = [];
	private itemError: number[] = [];
	/** Per item: days met, extra meetings on the same day, last day met. */
	private met: { days: number; extra: number; last: number }[] = [];
	private seen = new Set<string>();
	private timed = true;
	private coached = false;

	constructor(spec: LearnerSpec, rng: Rng, assumptions: Assumptions = PLAIN_ASSUMPTIONS, fixed: Fixed = NOTHING_FIXED, seed = 1) {
		this.spec = spec;
		this.rng = rng;
		this.a = assumptions;
		this.fixed = fixed;
		this.luck = seeded(seed * 7919 + 17);
		this.start = BUCKETS.map((b) => spec.start(b.key));
		this.limit = BUCKETS.map((b) => spec.limit(b.key));
		this.err = BUCKETS.map((b) => spec.error(b.key));
		this.rate = BUCKETS.map((b) => spec.rate(b.key));
		this.slip = spec.slip ?? 1300;
		this.method = HAS_METHOD.map((has) => (this.luck() < fixed.unknown && has ? -1 : -2));
		const time = new Array<number>(N).fill(0);
		const error = new Array<number>(N).fill(0);
		for (const it of ITEMS) {
			const z = normal(this.luck);
			const t = Math.exp(fixed.itemSpread * z);
			const e = Math.exp(4 * fixed.itemSpread * z);
			this.itemTime.push(t);
			this.itemError.push(e);
			this.met.push({ days: 0, extra: 0, last: 0 });
			time[it.type] += it.weight * it.size * t;
			error[it.type] += it.weight * e;
		}
		// Problems differ, but each type still averages what the spec says.
		ITEMS.forEach((it, i) => {
			this.itemTime[i] /= time[it.type];
			this.itemError[i] /= error[it.type];
		});
	}

	private done(k: number): number {
		let x = this.practice[k];
		for (const j of FAMILY[k]) x += this.a.familySpread * this.practice[j];
		return x;
	}
	private left(k: number): number {
		return Math.exp(-this.done(k) / this.rate[k]);
	}
	private methodFactor(k: number): number {
		const m = this.method[k];
		return m < 0 ? 1 : (1 - this.a.methodGain) * (1 + this.a.methodDip * Math.exp(-m / 30));
	}
	private timeOf(k: number, left = this.left(k)): number {
		return (this.limit[k] + (this.start[k] - this.limit[k]) * left) * this.methodFactor(k);
	}
	private errorOf(k: number, left = this.left(k)): number {
		const floor = Math.min(ERROR_FLOOR, this.err[k]);
		return floor + (this.err[k] - floor) * left;
	}
	time(key: string): number {
		return this.timeOf(INDEX.get(key)!);
	}
	error(key: string): number {
		return this.errorOf(INDEX.get(key)!);
	}

	/** How much of the full speed-up for one exact problem they have now (0–1). Fades with a half-life that doubles with each day it is met. */
	private known(i: number): number {
		const m = this.met[i];
		if (m.days === 0 || this.a.itemShare === 0) return 0;
		return (1 - Math.exp(-(m.days + 0.3 * m.extra) / 2)) * 0.5 ** ((this.day - m.last) / (7 * 2 ** (m.days - 1)));
	}

	/** Start practice on a day (counted from 0); without a number, the next one. */
	newDay(day = this.day + 1): void {
		const keep = (1 - this.a.forgetting) ** Math.max(0, day - Math.max(0, this.day));
		for (let k = 0; k < N; k++) {
			this.today[k] = 0;
			this.practice[k] *= keep;
		}
		this.day = day;
		if (this.fixed.wobble > 0) this.form = Math.exp(this.fixed.wobble * normal(this.luck));
	}

	/** Start a session. `coached`: a first step is shown after a miss, as in the app's training sessions. */
	newSession(opts: { timed: boolean; coached: boolean }): void {
		this.seen.clear();
		this.timed = opts.timed;
		this.coached = opts.coached;
	}

	/** Average time per question of a Normal game, slips included, right now. */
	private msPerQuestion(): number {
		const time: number[] = [];
		const error: number[] = [];
		for (let k = 0; k < N; k++) {
			const left = this.left(k);
			time.push(this.timeOf(k, left));
			error.push(this.slip * this.errorOf(k, left));
		}
		let ms = 0;
		for (let k = 0; k < N; k++) if (BUCKETS[k].op === "add" || BUCKETS[k].op === "sub" || this.a.itemShare === 0) ms += BUCKETS[k].share * (time[k] + error[k]);
		if (this.a.itemShare > 0)
			ITEMS.forEach((it, i) => {
				const quicker = 1 - this.a.itemShare * this.known(i);
				ms += BUCKETS[it.type].share * it.weight * quicker * (time[it.type] * it.size * this.itemTime[i] + error[it.type] * this.itemError[i]);
			});
		return ms;
	}
	/** The true average Normal score right now: no help on screen, on an average day. */
	score(): number {
		return 120_000 / this.msPerQuestion();
	}

	/**
	 * The type where one more second of practice helps a Normal score most right now, going
	 * by the learner's true speeds and errors. Greedy: it does not plan ahead, and it takes
	 * no account of methods or of single problems known by heart, so it is not a ceiling.
	 */
	bestType(): string {
		const worth: number[] = [];
		const cost: number[] = [];
		for (let k = 0; k < N; k++) {
			const left = this.left(k);
			const time = this.timeOf(k, left);
			const error = this.errorOf(k, left);
			const floor = Math.min(ERROR_FLOOR, this.err[k]);
			worth.push((BUCKETS[k].share * (time - this.limit[k] * this.methodFactor(k) + this.slip * (error - floor))) / this.rate[k]);
			cost.push(time + this.slip * error);
		}
		let best = 0;
		let top = -1;
		for (let k = 0; k < N; k++) {
			let g = worth[k];
			for (const j of FAMILY[k]) g += this.a.familySpread * worth[j];
			g *= Math.exp(-(this.today[k] + 1) / this.a.daySaturation) / cost[k];
			if (g > top) {
				top = g;
				best = k;
			}
		}
		return BUCKETS[best].key;
	}

	/** Answer one question; returns the time taken and whether the first try was wrong. */
	answer(q: Question): { rt: number; wrong: boolean } {
		const { a, fixed } = this;
		const key = bucketOf(q.op, q.a, q.b) ?? `n.${q.op}.${q.op === "add" || q.op === "sub" ? 2 : 12}`;
		const k = INDEX.get(key)!;
		const id = problemKey(q);
		const item = ITEM_OF.get(id);
		const again = this.seen.has(id);
		this.seen.add(id);
		const paced = q.targetMs !== undefined;

		let speed = this.form;
		let slips = 1;
		if (item !== undefined) {
			const quicker = 1 - a.itemShare * this.known(item);
			speed *= this.itemTime[item] * quicker;
			slips *= this.itemError[item] * quicker;
		}
		if (again) {
			speed *= fixed.repeatTime;
			slips *= fixed.repeatError;
		}
		if (paced) {
			speed *= 1 - 0.1 * a.hurry;
			slips *= 1 + a.hurry;
		}
		if (!this.timed) {
			speed *= fixed.untimedTime;
			slips *= fixed.untimedError;
		}
		const wrong = this.rng() < Math.min(0.6, this.errorOf(k) * slips);
		const z = normal(this.rng);
		const size = averageMs(REF, q) / SIZE_MEAN[k];
		let rt = this.timeOf(k) * speed * size * Math.exp(this.spec.noise * z - this.spec.noise ** 2 / 2) + (wrong ? this.slip : 0);
		const shown = q.hint !== undefined || (wrong && this.coached && firstStep(q.op, q.a, q.b) !== null);
		if (shown) rt += fixed.hintMs;

		// What it teaches.
		const n = ++this.today[k];
		let value = Math.exp(-n / a.daySaturation);
		if (again) value *= a.repeatValue;
		// Pressure has only been seen to help when practice is daily or every other day (Jazbutis et al., 2023).
		if (paced && (a.paceValue < 1 || this.day - this.lastDay <= 2)) value *= a.paceValue;
		if (paced) value *= 1 - (1 - fixed.hurriedValue) * a.hurry;
		if (wrong) value *= a.mistakeValue;
		this.practice[k] = Math.max(0, this.practice[k] + value);
		if (item !== undefined) {
			const m = this.met[item];
			if (m.days > 0 && m.last === this.day) m.extra++;
			else {
				m.days++;
				m.last = this.day;
			}
		}
		if (this.method[k] >= 0) this.method[k]++;
		else if (this.method[k] === -1 && this.luck() < (shown ? a.methodUptake : a.methodGain >= 0 ? fixed.discover : 0)) this.method[k] = 0;
		return { rt: Math.max(350, rt), wrong };
	}

	/** Call when the day's practice is over. */
	endDay(): void {
		this.lastDay = this.day;
	}
}

let seq = 0;
/** Play one session through the real Game state machine. */
export function playSession(
	learner: Learner,
	opts: { start: number; mode: Mode; label: string; durationSec: number | null; questionLimit: number | null; plan: SessionPlan | null; settings: SessionRecord["settings"]; next: (i: number) => Question; observe?: (r: QuestionRecord) => void; coached?: boolean },
): { session: SessionRecord; questions: QuestionRecord[] } {
	let t = 0;
	const id = `learner-${++seq}`;
	const game = new Game({ sessionId: id, mode: opts.mode, adaptive: opts.plan !== null, durationMs: opts.durationSec === null ? null : opts.durationSec * 1000, questionLimit: opts.questionLimit, next: opts.next, now: () => t, wall: () => opts.start + t });
	learner.newSession({ timed: opts.durationSec !== null, coached: opts.coached ?? false });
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
	// A timed game ends on the bell, not when the unfinished answer would have come.
	const active = opts.durationSec === null ? t : Math.min(t, opts.durationSec * 1000);
	return {
		questions: rs,
		session: { id, mode: opts.mode, startedAt: opts.start, endedAt: opts.start + active, durationSec: opts.durationSec, activeMs: active, score: game.score, attempted: rs.length, withErrors: rs.filter((r) => r.wrong.length).length, wrongEntries: rs.reduce((a, r) => a + r.wrong.length, 0), interrupted: false, fatigue: false, settings: opts.settings, plan: opts.plan, label: opts.label, appVersion: "test" },
	};
}

// ---------------------------------------------------------------------------
// Many different people, under many different assumptions.

export interface AssumptionInfo {
	key: keyof Assumptions | "narrowSpeed";
	label: string;
	/** Range tried. `log`: spread evenly in ratios, so half and double are equally far from 1. */
	from: number;
	to: number;
	log?: boolean;
	/** Where it makes no difference, for the ones that say what the coach's extras do. */
	neutral?: number;
	helpful?: number;
	harmful?: number;
}

/** Everything the comparison varies. Sources are in ADAPTIVE_ENGINE.md §6.5. */
export const ASSUMED: readonly AssumptionInfo[] = [
	{ key: "repeatValue", label: "What a re-test teaches (1 = a new problem)", from: 0.25, to: 4, log: true, neutral: 1, helpful: 2.5, harmful: 0.3 },
	{ key: "paceValue", label: "What an answer against the pace bar teaches", from: 0.67, to: 1.5, log: true, neutral: 1, helpful: 1.4, harmful: 0.75 },
	{ key: "hurry", label: "Hurrying for the pace bar (1 = twice the errors)", from: 0, to: 1, neutral: 0, helpful: 0.3, harmful: 1 },
	{ key: "mistakeValue", label: "What an answer teaches after a wrong first try", from: -0.5, to: 1.5, neutral: 1, helpful: 1, harmful: 0 },
	{ key: "methodGain", label: "Speed gained from a better method", from: 0, to: 0.3, neutral: 0, helpful: 0.25, harmful: 0 },
	{ key: "methodDip", label: "Slowdown at first with a new method", from: 0, to: 0.4, neutral: 0, helpful: 0.1, harmful: 0.3 },
	{ key: "methodUptake", label: "Chance one shown step changes the method", from: 0.01, to: 0.3, log: true, neutral: 0, helpful: 0.15, harmful: 0.15 },
	{ key: "itemShare", label: "Speed gained by knowing one exact × or ÷ problem", from: 0, to: 0.5 },
	{ key: "daySaturation", label: "Answers of one type a day before returns fade", from: 15, to: 150, log: true },
	{ key: "familySpread", label: "Benefit reaching each related type", from: 0, to: 0.25 },
	{ key: "forgetting", label: "Practice benefit fading per day", from: 0, to: 0.02 },
	{ key: "narrowSpeed", label: "How much faster narrow × and ÷ types improve", from: 1, to: 4, log: true },
];

export type World = "varied" | "neutral" | "helpful" | "harmful";

export interface Person {
	seed: number;
	spec: LearnerSpec;
	assumptions: Assumptions;
	/** Every varied assumption by name, for the analysis. */
	assumed: Record<string, number>;
	/** Changes to the assumptions that are otherwise the same for everyone. */
	fixed?: Partial<Fixed>;
	traits: { level: number; speed: number; errors: number; uneven: number; room: number; minutes: number; daysPerWeek: number };
}

// Relative times per type of a plausible early player: big × slow, borrowing slow, facts fast.
const SHAPE: Record<string, number> = { "n.add.0": 1500, "n.add.1": 1700, "n.add.2": 2000, "n.sub.0": 1500, "n.sub.1": 1900, "n.sub.2": 2300, "n.mul.fact": 1000, "n.div.fact": 950 };
export const shape = (k: string) => SHAPE[k] ?? (k.startsWith("n.mul") ? 2000 + 150 * Number(k.split(".")[2]) : 1700);

/** Median answers on a type to close ~63% of its gap. Set so that plain Normal games give gains like those people report (RESEARCH.md A12), before any comparison with the coach. */
export const MEDIAN_RATE = 300;

/**
 * Person number `seed`: always the same one, so every variant trains the same people.
 * `world` replaces what the coach's extras do by one fixed set of values.
 */
export function person(seed: number, world: World = "varied"): Person {
	const rng = seeded(seed * 2654435 + 99);
	const between = (lo: number, hi: number) => lo + (hi - lo) * rng();
	const z = () => normal(rng);
	const pick = <T>(xs: readonly T[]) => xs[randInt(rng, 0, xs.length - 1)];

	const assumed: Record<string, number> = {};
	for (const i of ASSUMED) {
		const x = i.log ? i.from * (i.to / i.from) ** rng() : between(i.from, i.to);
		assumed[i.key] = world !== "varied" && i.neutral !== undefined ? i[world]! : x;
	}
	const { narrowSpeed, ...assumptions } = assumed;

	const level = clamp(34 * Math.exp(0.35 * z()), 15, 65);
	const speed = Math.exp(0.5 * z());
	const errors = clamp(0.08 * Math.exp(0.5 * z()), 0.03, 0.2);
	const uneven = between(0.05, 0.45);
	const room = between(0.2, 0.6);
	const slip = between(800, 1800);
	const byOp: Record<string, number> = {};
	const err = new Map<string, number>();
	const raw = new Map<string, number>();
	const room1 = new Map<string, number>();
	for (const b of BUCKETS) {
		byOp[b.op] ??= Math.exp(0.6 * uneven * z());
		raw.set(b.key, shape(b.key) * byOp[b.op] * Math.exp(uneven * z()));
		err.set(b.key, clamp(errors * Math.exp(0.4 * z()), 0.02, 0.4));
		room1.set(b.key, b.key.endsWith("fact") ? between(0.05, 0.15) : clamp(room + 0.1 * z(), 0.1, 0.7));
	}
	// Scale the times so the starting score is exactly `level`.
	const sum = (f: (k: string) => number) => BUCKETS.reduce((a, b) => a + b.share * f(b.key), 0);
	const scale = (120_000 / level - slip * sum((k) => err.get(k)!)) / sum((k) => raw.get(k)!);
	const start = (k: string) => scale * raw.get(k)!;
	return {
		seed,
		assumed,
		assumptions: assumptions as unknown as Assumptions,
		spec: {
			start,
			// Reading, recalling and typing take at least about 0.7 s.
			limit: (k) => Math.min(0.95 * start(k), Math.max(700, (1 - room1.get(k)!) * start(k))),
			error: (k) => err.get(k)!,
			rate: (k) => (MEDIAN_RATE / speed) * (/^n\.(add|sub)|fact$/.test(k) ? 1 : 1 / narrowSpeed),
			noise: between(0.3, 0.5),
			slip,
		},
		traits: { level, speed, errors, uneven, room, minutes: pick([5, 10, 15]), daysPerWeek: pick([3, 5, 7]) },
	};
}

export function learnerFor(p: Person): Learner {
	return new Learner(p.spec, seeded(p.seed * 101 + 7), p.assumptions, { ...REALISTIC, ...p.fixed }, p.seed);
}
