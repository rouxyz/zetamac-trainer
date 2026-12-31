// Does the coach raise a Normal score more than plain Normal games do in the same time?
// A simulation over many made-up learners (tests/learner.ts) under many assumptions.
// It cannot show what happens to real people. ADAPTIVE_ENGINE.md §6.5 has the results.
//
//   npm run simulate                                 quick look, about a minute
//   npm run simulate -- --full                       the whole plan below, over an hour
//   npm run simulate -- --later                      the checks added afterwards, about 40 minutes
//   npm run simulate -- --learners 200 --policies plain,coach,noFocus --world neutral
//   npm run simulate -- --policies coach,sameAgain --set repeatValue=0.5,itemShare=0.1    everyone gets these values
//   npm run simulate -- --export made-up.json --learner 7      a made-up backup file
//
// THE RULES, fixed before any coach was compared with anything (see the git history).
//
// Outcome. The learner's true average Normal 120 s score the day after four weeks of
// practice. Never the app's own projection. Every policy trains the same learners for
// the same number of minutes, and the difference is taken learner by learner.
//
// Plan. 1,000 learners for the coach against plain games, the first 400 of them for the
// other variants. Each learner has their own level, speed, error rate and schedule, and
// their own value for each of the 12 assumptions, drawn from its whole range. Then 300
// other learners in each of three fixed worlds, where re-tests, the pace bar and
// methods do nothing special (neutral), all help, or all harm.
//
// "The coach beats plain play across assumptions" needs all of:
//   1. at least 1 point more on average, with the 95% interval above zero. A single
//      game varies by 4 to 5 points and four weeks bring about 10, so less than 1 point
//      would not be worth choosing between them for;
//   2. a 95% interval above zero in the lowest, middle and highest third of the range
//      of every assumption (36 groups);
//   3. a 95% interval above zero in the neutral world. Otherwise it wins only because
//      its extras were assumed to work.
// "Plain play beats the coach" is the same with the signs turned round. If neither
// holds: "level" when the average and all 36 groups are within 1 point of zero, and
// otherwise "it depends", with the assumptions that decide it.
//
// "Change the engine" needs a variant that beats the present coach by at least 0.5
// points under rules 1 to 3, and also:
//   4. is not worse (whole interval below zero) in the helpful or the harmful world,
//      nor for any third of the learners by level, speed, errors, or any schedule;
//   5. does it all again on new learners, never used while looking for it.
//
// ADDED AFTERWARDS, once an independent review had tried the script and seen results.
// None of it changes the rules above:
//   - every verdict is printed with its size and with all three fixed worlds, because
//     one word can hide a loss ("level" allows a reliable loss of up to a point);
//   - medians and percentages beside the averages, which a few fast learners pull up;
//   - `--later`: how the answer moves with the chance of finding a better method alone,
//     with methods that do nothing or harm, and with hurried answers teaching less.
//     Also every variant in the neutral world, the promising ones in the other two, and
//     one new variant (no targeting and no problem book).
//
// That new variant passed rules 1 to 4. Rule 5 has not been run, so nothing was changed.
// To run it: `--policies plain,coach,helpersOnly --first 10001 --learners 400 --save a.json`,
// the same with `--world neutral --first 12001 --learners 300 --save b.json`, and then
// `--from a.json,b.json`.
//
// CHANGED SINCE. From version 1.10 the coach follows a miss with another problem of the
// same type, takes at most five problems from the book, × and ÷ only, and ignores typos.
// All results above are for the coach before that. `sameAgain` brings back the old rule
// after a miss: the very same problem.

import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setPriority } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { median } from "../src/core/stats";
import { makeBackup } from "../src/data/backup";
import { ASSUMED, type Assumptions, type Fixed, type Person, person, PLAIN_ASSUMPTIONS, REALISTIC, type World } from "../tests/learner";
import { POLICIES, policy, train } from "../tests/programme";

export interface Row {
	seed: number;
	world: World;
	policy: string;
	before: number;
	after: number;
	projected: number;
	minutes: number;
	answers: number;
	accuracy: number;
	kinds: Record<string, number>;
	/** One of the checks added afterwards; absent for the original plan. */
	check?: string;
}

interface Job {
	world: World;
	first: number;
	learners: number;
	policies: string[];
	days: number;
	check?: string;
}

/** Checks added afterwards: each changes one thing about the first learners of the varied world. */
export const LATER: Record<string, { assumptions?: Partial<Assumptions>; fixed?: Partial<Fixed> }> = {
	"Chance of finding a better method alone, per answer: 0.0003": { fixed: { discover: 0.0003 } },
	"… 0.003": { fixed: { discover: 0.003 } },
	"… 0.01": { fixed: { discover: 0.01 } },
	"… 0.03": { fixed: { discover: 0.03 } },
	"The shown methods change nothing (no gain, no slowdown)": { assumptions: { methodGain: 0, methodDip: 0 } },
	"The shown methods are 10% slower than their own way": { assumptions: { methodGain: -0.1 } },
	"Answers at full hurry teach 30% less": { fixed: { hurriedValue: 0.7 } },
};

/** `--set repeatValue=0.5,itemShare=0.1`: one more check, with these values for everyone in place of their own. */
function changes(check: string): { assumptions?: Partial<Assumptions>; fixed?: Partial<Fixed> } {
	if (check in LATER) return LATER[check];
	const assumptions: Record<string, number> = {};
	const fixed: Record<string, number> = {};
	for (const part of check.split(",")) {
		const [key, value] = part.split("=");
		if (!(key in PLAIN_ASSUMPTIONS || key in REALISTIC) || !value || !Number.isFinite(Number(value))) throw new Error(`Cannot set "${part}". There are: ${[...Object.keys(PLAIN_ASSUMPTIONS), ...Object.keys(REALISTIC)].join(", ")}.`);
		(key in PLAIN_ASSUMPTIONS ? assumptions : fixed)[key] = Number(value);
	}
	return { assumptions, fixed };
}

const ADDED = "helpersOnly";
/** Not part of either plan below: run it with `--policies`. */
const OLD_RULE = "sameAgain";
const others = POLICIES.map((p) => p.key).filter((k) => k !== "plain" && k !== "coach" && k !== ADDED && k !== OLD_RULE);
const two = ["plain", "coach"];
const LATER_JOBS: Job[] = [
	...Object.keys(LATER).map((check): Job => ({ world: "varied", first: 1, learners: 150, policies: two, days: 28, check })),
	{ world: "varied", first: 1, learners: 400, policies: [ADDED], days: 28 },
	{ world: "neutral", first: 5001, learners: 100, policies: [...others, ADDED], days: 28 },
	...(["helpful", "harmful"] as World[]).map((world): Job => ({ world, first: 5001, learners: 100, policies: ["noFocus", "noBook", ADDED], days: 28 })),
];
/** What LATER_JOBS is measured against, when not read from a saved `--full` run. */
const LATER_BASE: Job[] = [
	{ world: "varied", first: 1, learners: 400, policies: two, days: 28 },
	...(["neutral", "helpful", "harmful"] as World[]).map((world): Job => ({ world, first: 5001, learners: 100, policies: two, days: 28 })),
];
/** Fixed worlds use learners 5001 on, so they are not the ones the variants were compared on. */
const FULL: Job[] = [
	{ world: "varied", first: 1, learners: 1000, policies: ["plain", "coach"], days: 28 },
	{ world: "varied", first: 1, learners: 400, policies: others, days: 28 },
	...(["neutral", "helpful", "harmful"] as World[]).map((world) => ({ world, first: 5001, learners: 300, policies: ["plain", "coach"], days: 28 })),
];

// ---------------------------------------------------------------------------
// Statistics

export interface Difference {
	n: number;
	mean: number;
	lo: number;
	hi: number;
	median: number;
	/** Share of learners who end up better off. */
	better: number;
}

export function difference(xs: readonly number[]): Difference {
	const n = xs.length;
	const mean = xs.reduce((a, x) => a + x, 0) / n;
	const se = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1) / n);
	return { n, mean, lo: mean - 1.96 * se, hi: mean + 1.96 * se, median: median(xs), better: xs.filter((x) => x > 0).length / n };
}

export interface Pair {
	who: Person;
	diff: number;
	/** The same as a share of the final score with `b`. */
	ratio: number;
}

/** Final score with `a` minus final score with `b`, for every learner who did both. */
export function pairs(rows: readonly Row[], a: string, b: string, world: World = "varied", check?: string): Pair[] {
	const of = (k: string) => new Map(rows.filter((r) => r.policy === k && r.world === world && r.check === check).map((r) => [r.seed, r.after]));
	const base = of(b);
	return [...of(a)].flatMap(([seed, after]) => (base.has(seed) ? [{ who: person(seed, world), diff: after - base.get(seed)!, ratio: after / base.get(seed)! - 1 }] : []));
}

export interface Group {
	name: string;
	range: string;
	d: Difference;
}

const show = (x: number) => (Math.abs(x) >= 10 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(1) : x.toFixed(2));

/** Lowest, middle and highest third by some value. */
export function thirds(ps: readonly Pair[], name: string, value: (p: Person) => number): Group[] {
	const s = [...ps].sort((x, y) => value(x.who) - value(y.who));
	const cut = (i: number) => Math.round((i * s.length) / 3);
	return [0, 1, 2].map((i) => {
		const g = s.slice(cut(i), cut(i + 1));
		return { name, range: `${show(value(g[0].who))} to ${show(value(g[g.length - 1].who))}`, d: difference(g.map((p) => p.diff)) };
	});
}

export const byAssumption = (ps: readonly Pair[]): Group[] => ASSUMED.flatMap((i) => thirds(ps, i.label, (p) => p.assumed[i.key]));

export function byLearner(ps: readonly Pair[]): Group[] {
	const exact = (name: string, f: (p: Person) => number) =>
		[...new Set(ps.map((p) => f(p.who)))].sort((a, b) => a - b).map((v) => ({ name, range: String(v), d: difference(ps.filter((p) => f(p.who) === v).map((p) => p.diff)) }));
	return [
		...thirds(ps, "Starting score", (p) => p.traits.level),
		...thirds(ps, "Learning speed (1 = typical)", (p) => p.traits.speed),
		...thirds(ps, "Starting error rate", (p) => p.traits.errors),
		...thirds(ps, "Unevenness across types", (p) => p.traits.uneven),
		...exact("Minutes a day", (p) => p.traits.minutes),
		...exact("Days a week", (p) => p.traits.daysPerWeek),
	];
}

export type Verdict = "better" | "worse" | "level" | "depends" | "too few learners" | "not tested in the neutral world";

/** Rules 1 to 3, in one word. Never show it without `account`: "level" and "depends" can both hide a loss. */
export function verdict(varied: readonly Pair[], neutral: readonly Pair[], size: number): Verdict {
	if (varied.length < 90) return "too few learners";
	const all = difference(varied.map((p) => p.diff));
	const ds = [all, ...byAssumption(varied).map((g) => g.d)];
	const flat = neutral.length > 1 ? difference(neutral.map((p) => p.diff)) : null;
	const up = all.mean >= size && ds.every((d) => d.lo > 0);
	const down = all.mean <= -size && ds.every((d) => d.hi < 0);
	if ((up || down) && !flat) return "not tested in the neutral world";
	if (up && flat!.lo > 0) return "better";
	if (down && flat!.hi < 0) return "worse";
	if (ds.every((d) => Math.abs(d.mean) <= size)) return "level";
	return "depends";
}

/** Least squares with a constant first; returns the weights and their standard errors. */
export function regress(X: number[][], y: number[]): { w: number[]; se: number[] } {
	const p = X[0].length + 1;
	const Z = X.map((r) => [1, ...r]);
	// Gauss–Jordan on [Z'Z | I | Z'y].
	const A = Array.from({ length: p }, (_, i) => [
		...Array.from({ length: p }, (_, j) => Z.reduce((s, r) => s + r[i] * r[j], 0)),
		...Array.from({ length: p }, (_, j) => (i === j ? 1 : 0)),
		Z.reduce((s, r, k) => s + r[i] * y[k], 0),
	]);
	for (let i = 0; i < p; i++) {
		let m = i;
		for (let k = i + 1; k < p; k++) if (Math.abs(A[k][i]) > Math.abs(A[m][i])) m = k;
		[A[i], A[m]] = [A[m], A[i]];
		const d = A[i][i];
		A[i] = A[i].map((v) => v / d);
		for (let k = 0; k < p; k++) if (k !== i) A[k] = A[k].map((v, j) => v - A[k][i] * A[i][j]);
	}
	const w = A.map((r) => r[2 * p]);
	const s2 = Z.reduce((s, r, k) => s + (y[k] - r.reduce((a, v, j) => a + v * w[j], 0)) ** 2, 0) / (y.length - p);
	return { w, se: A.map((r, i) => Math.sqrt(s2 * r[p + i])) };
}

export interface Slope {
	label: string;
	/** Expected difference with this assumption at each end of its range, everything else at its middle. */
	low: number;
	high: number;
	/** Standard error of `high − low`. */
	se: number;
	/** Where the difference changes sign, if inside the range. */
	flips: number | null;
}

/** What each assumption does to the difference on its own, holding the others and the learner steady. */
export function slopes(ps: readonly Pair[]): Slope[] {
	const scale = (i: (typeof ASSUMED)[number], v: number) => (i.log ? (2 * Math.log(v / i.from)) / Math.log(i.to / i.from) - 1 : (2 * (v - i.from)) / (i.to - i.from) - 1);
	const back = (i: (typeof ASSUMED)[number], x: number) => (i.log ? i.from * (i.to / i.from) ** ((x + 1) / 2) : i.from + ((x + 1) / 2) * (i.to - i.from));
	const traits = (p: Person) => [Math.log(p.traits.level), Math.log(p.traits.speed), Math.log(p.traits.errors), p.traits.uneven, p.traits.room, Math.log(p.traits.minutes), p.traits.daysPerWeek];
	const T = ps.map((p) => traits(p.who));
	const mid = T[0].map((_, j) => T.reduce((a, r) => a + r[j], 0) / T.length);
	const { w, se } = regress(
		ps.map((p, k) => [...ASSUMED.map((i) => scale(i, p.who.assumed[i.key])), ...T[k].map((v, j) => v - mid[j])]),
		ps.map((p) => p.diff),
	);
	return ASSUMED.map((i, k) => {
		const x = -w[0] / w[k + 1];
		return { label: i.label, low: w[0] - w[k + 1], high: w[0] + w[k + 1], se: 2 * se[k + 1], flips: Math.abs(x) < 1 ? back(i, x) : null };
	});
}

// ---------------------------------------------------------------------------
// Report

const sign = (x: number) => `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(2)}`;
const text = (d: Difference) => `${sign(d.mean)} (${sign(d.lo)} to ${sign(d.hi)})`;

function groupLines(gs: readonly Group[]): string[] {
	return gs.map((g, i) => `  ${(i > 0 && gs[i - 1].name === g.name ? "" : g.name).padEnd(52)}${g.range.padEnd(16)}${text(g.d)}  n ${g.d.n}`);
}

const WORLDS: World[] = ["neutral", "helpful", "harmful", "varied"];
const WORLD_IS: Record<World, string> = {
	neutral: "neutral: the extras do nothing",
	helpful: "helpful: the extras all work",
	harmful: "harmful: the extras all harm",
	varied: "varied: anywhere in the ranges",
};

/** One comparison in full: every world with its size, then the word the rules give, then what the word leaves out. */
export function account(rows: readonly Row[], a: string, b: string, size: number): string[] {
	const by = new Map(WORLDS.map((w) => [w, pairs(rows, a, b, w)]));
	const out = [`${policy(a).label}, minus ${policy(b).label.toLowerCase()}:`, `  ${"World".padEnd(34)}${"Points, on average".padEnd(26)}${"Median".padEnd(9)}${"In % of the score".padEnd(27)}Better for`];
	const lost: string[] = [];
	const won: string[] = [];
	const missing: string[] = [];
	for (const w of WORLDS) {
		const ps = by.get(w)!;
		if (ps.length < 2) {
			out.push(`  ${WORLD_IS[w].padEnd(34)}not tested`);
			missing.push(w);
			continue;
		}
		const d = difference(ps.map((p) => p.diff));
		out.push(`  ${WORLD_IS[w].padEnd(34)}${text(d).padEnd(26)}${sign(d.median).padEnd(9)}${`${text(difference(ps.map((p) => 100 * p.ratio)))}`.padEnd(27)}${(100 * d.better).toFixed(0)}% of ${d.n}`);
		if (d.hi < 0) lost.push(`${w} (${sign(d.mean)})`);
		if (d.lo > 0) won.push(`${w} (${sign(d.mean)})`);
	}
	if (by.get("varied")!.length > 1) out.push(`  By the rules fixed in advance: ${verdict(by.get("varied")!, by.get("neutral")!, size)}.`);
	out.push(`  Reliably worse in: ${lost.join(", ") || "none"}. Reliably better in: ${won.join(", ") || "none"}.${missing.length ? ` Not tested in: ${missing.join(", ")}.` : ""}`);
	return out;
}

export function report(rows: readonly Row[]): string {
	const out: string[] = [];
	const main = rows.filter((r) => r.check === undefined);
	const has = (k: string, world: World) => main.some((r) => r.policy === k && r.world === world);
	const of = (k: string, f: (r: Row) => number) => main.filter((r) => r.policy === k && r.world === "varied").map(f);
	const mean = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;
	const run = POLICIES.filter((p) => WORLDS.some((w) => has(p.key, w)));
	const variants = run.filter((p) => !["plain", "coach", "best"].includes(p.key));
	const both = (a: string, b: string) => WORLDS.some((w) => has(a, w) && has(b, w));

	if (both("coach", "plain")) {
		out.push(...account(main, "coach", "plain", 1));
		out.push("  The varied average depends on which ranges were chosen, so read it last. The neutral world is the one", "  that does not assume the answer.", "");
	}
	const varied = run.filter((p) => has(p.key, "varied"));
	if (varied.length > 2) {
		out.push("Every way of practising, varied world. Mean points with 95% intervals; the gain is mean / median.", "");
		out.push(`${"".padEnd(40)}${"minus plain games".padEnd(26)}${"minus the coach".padEnd(26)}learners  ${"gain".padEnd(12)}answers/min  right first time`);
		for (const p of varied) {
			const cell = (b: string) => (p.key === b || !has(b, "varied") ? "" : text(difference(pairs(main, p.key, b).map((x) => x.diff))));
			const gain = of(p.key, (r) => r.after - r.before);
			out.push(`${p.label.padEnd(40)}${cell("plain").padEnd(26)}${cell("coach").padEnd(26)}${String(gain.length).padStart(8)}  ${`${mean(gain).toFixed(1)} / ${median(gain).toFixed(1)}`.padEnd(12)}${mean(of(p.key, (r) => r.answers / r.minutes)).toFixed(1).padStart(11)}  ${(100 * mean(of(p.key, (r) => r.accuracy))).toFixed(1)}%`);
		}
		out.push("");
	}
	for (const p of variants) if (both(p.key, "coach")) out.push(...account(main, p.key, "coach", 0.5), "");

	const detail = (a: string, b: string) => {
		const ps = pairs(main, a, b);
		if (ps.length < 90) return;
		out.push(`${policy(a).label}, minus ${policy(b).label.toLowerCase()}, by assumption (varied world):`, ...groupLines(byAssumption(ps)));
		out.push("", "By kind of learner:", ...groupLines(byLearner(ps)));
		out.push("", "Each assumption on its own, from one end of its range to the other, others at their middle:");
		for (const s of slopes(ps)) out.push(`  ${s.label.padEnd(52)}${sign(s.low)} → ${sign(s.high)}  (change ± ${(1.96 * s.se).toFixed(2)})${s.flips === null ? "" : `  changes sign near ${show(s.flips)}`}`);
		out.push("");
	};
	detail("coach", "plain");
	for (const p of variants) detail(p.key, "coach");
	out.push(...later(rows), ...withSettings(rows));
	return out.join("\n").trimEnd();
}

/** Runs with `--set`: every way of practising beside the coach, on the same learners with the same values. */
function withSettings(rows: readonly Row[]): string[] {
	const checks = [...new Set(rows.flatMap((r) => (r.check === undefined || r.check in LATER ? [] : [r.check])))];
	return checks.flatMap((c) => [
		`With ${c} for everyone, minus the coach with the same:`,
		...WORLDS.flatMap((w) =>
			POLICIES.flatMap((p) => {
				const d = p.key === "coach" ? null : difference(pairs(rows, p.key, "coach", w, c).map((x) => x.diff));
				return d && d.n > 1 ? [`  ${p.label.padEnd(42)}${w.padEnd(9)}${text(d).padEnd(26)}median ${sign(d.median)}  better for ${(100 * d.better).toFixed(0)}% of ${d.n}`] : [];
			}),
		),
	]);
}

/** The checks added afterwards, each beside the same learners without the change. */
function later(rows: readonly Row[]): string[] {
	const checks = Object.keys(LATER).filter((c) => rows.some((r) => r.check === c));
	if (checks.length === 0) return [];
	const line = (label: string, ps: Pair[], base?: Map<number, number>) => {
		const d = difference(ps.map((p) => p.diff));
		const moved = base ? text(difference(ps.flatMap((p) => (base.has(p.who.seed) ? [p.diff - base.get(p.who.seed)!] : [])))) : "";
		return `  ${label.padEnd(62)}${text(d).padEnd(26)}${sign(d.median).padEnd(9)}${moved}`;
	};
	const ids = new Set(rows.filter((r) => r.check === checks[0]).map((r) => r.seed));
	const before = pairs(rows, "coach", "plain").filter((p) => ids.has(p.who.seed));
	const base = new Map(before.map((p) => [p.who.seed, p.diff]));
	return [
		`ADDED AFTERWARDS, not part of the rules: coach minus plain games when one thing is changed, varied world, ${ids.size} learners.`,
		`  ${"".padEnd(62)}${"Points, on average".padEnd(26)}${"Median".padEnd(9)}Change on the same learners`,
		...(before.length > 1 ? [line("As in the plan (chance of finding a method alone: 0.001)", before)] : []),
		...checks.map((c) => line(c, pairs(rows, "coach", "plain", "varied", c), before.length > 1 ? base : undefined)),
	];
}

// ---------------------------------------------------------------------------
// Running it

function play(job: Job, shard: number, shards: number, done: (r: Row) => void): void {
	for (let i = 0; i < job.learners; i++) {
		if (i % shards !== shard) continue;
		const who = person(job.first + i, job.world);
		if (job.check) {
			const { assumptions, fixed } = changes(job.check);
			Object.assign(who.assumptions, assumptions);
			who.fixed = fixed;
		}
		for (const key of job.policies) {
			const { questions: _, sessions: __, learner: ___, ...r } = train(who, policy(key), { days: job.days });
			done({ seed: who.seed, world: job.world, policy: key, ...r, ...(job.check ? { check: job.check } : {}) });
		}
	}
}

/** Share the work between processes; each prints one JSON row per finished run. */
async function playAll(jobs: Job[], n: number): Promise<Row[]> {
	const rows: Row[] = [];
	const total = jobs.reduce((a, j) => a + j.learners * j.policies.length, 0);
	const run = fileURLToPath(new URL("./run.mjs", import.meta.url));
	const workers: ChildProcess[] = [];
	await Promise.all(
		Array.from({ length: n }, (_, i) =>
			new Promise<void>((ok, fail) => {
				const w = spawn(process.execPath, [run, "compare-coach.ts", "--worker", JSON.stringify({ jobs, shard: i, shards: n })], { stdio: ["ignore", "pipe", "inherit"] });
				workers.push(w);
				let rest = "";
				w.stdout!.setEncoding("utf8").on("data", (s: string) => {
					const lines = (rest + s).split("\n");
					rest = lines.pop()!;
					for (const l of lines) rows.push(JSON.parse(l) as Row);
					if (process.stderr.isTTY) process.stderr.write(`\r${rows.length} of ${total} runs`);
				});
				w.on("exit", (code) => (code === 0 ? ok() : fail(new Error(`A worker stopped with code ${code}.`))));
			}),
		),
	).catch((e) => {
		for (const w of workers) w.kill();
		throw e;
	});
	if (process.stderr.isTTY) process.stderr.write("\n");
	return rows.sort((a, b) => a.seed - b.seed || a.world.localeCompare(b.world) || a.policy.localeCompare(b.policy));
}

export async function main(args: string[]): Promise<number> {
	const opt = (name: string) => {
		const i = args.indexOf(`--${name}`);
		return i >= 0 ? args[i + 1] : undefined;
	};
	const path = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);
	const worker = opt("worker");
	if (worker) {
		setPriority(10); // leave the computer usable
		const { jobs, shard, shards } = JSON.parse(worker) as { jobs: Job[]; shard: number; shards: number };
		for (const j of jobs) play(j, shard, shards, (r) => process.stdout.write(`${JSON.stringify(r)}\n`));
		return 0;
	}
	const days = Number(opt("days") ?? 28);
	const file = opt("export");
	if (file) {
		const who = person(Number(opt("learner") ?? 1), (opt("world") as World) ?? "varied");
		const r = train(who, policy(opt("policy") ?? "coach"), { days });
		writeFileSync(path(file), JSON.stringify(makeBackup(r.sessions, r.questions, { settings: { daysPerWeek: who.traits.daysPerWeek } }, "simulated")));
		console.log(`Wrote ${r.sessions.length} made-up sessions to ${file}. True Normal score: ${r.before.toFixed(1)} before, ${r.after.toFixed(1)} after.`);
		return 0;
	}
	const from = opt("from");
	// `--from` reads saved rows; with `--later` or `--policies` the new runs are added to them.
	let rows = from ? from.split(",").flatMap((f) => JSON.parse(readFileSync(path(f), "utf8")) as Row[]) : [];
	if (args.includes("--later")) {
		rows = rows.concat(await playAll([...(from ? [] : LATER_BASE), ...LATER_JOBS], Number(opt("jobs") ?? 2)));
	} else if (!from || opt("policies")) {
		const policies = (opt("policies") ?? "plain,coach").split(",").map((k) => policy(k).key);
		const check = opt("set");
		if (check) changes(check); // a wrong name stops here, before any work
		const one: Job = { world: (opt("world") as World) ?? "varied", first: Number(opt("first") ?? 1), learners: Number(opt("learners") ?? 90), policies, days, ...(check ? { check } : {}) };
		rows = rows.concat(await playAll(args.includes("--full") ? FULL : [one], Number(opt("jobs") ?? 2)));
	}
	const save = opt("save");
	if (save) writeFileSync(path(save), JSON.stringify(rows));
	console.log(report(rows));
	console.log("\nThese learners are made up, and so are the sizes of the effects they were given. What the coach does for real people needs\na fair trial with real people: the same people, or alike ones, practising both ways for the same time (docs/TESTING.md).");
	return 0;
}
