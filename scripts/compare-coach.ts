// Does the coach raise a Normal score more than plain Normal games do in the same time?
// A simulation over many made-up learners (tests/learner.ts) under many assumptions.
// It cannot show what happens to real people: only their checkpoint games can.
//
//   npm run simulate                                 quick look, about a minute
//   npm run simulate -- --full                       the whole plan below, about an hour
//   npm run simulate -- --learners 200 --policies plain,coach,noFocus --world neutral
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

import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setPriority } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeBackup } from "../src/data/backup";
import { ASSUMED, type Person, person, type World } from "../tests/learner";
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
}

interface Job {
	world: World;
	first: number;
	learners: number;
	policies: string[];
	days: number;
}

const others = POLICIES.map((p) => p.key).filter((k) => k !== "plain" && k !== "coach");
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
	/** Share of learners who end up better off. */
	better: number;
}

export function difference(xs: readonly number[]): Difference {
	const n = xs.length;
	const mean = xs.reduce((a, x) => a + x, 0) / n;
	const se = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1) / n);
	return { n, mean, lo: mean - 1.96 * se, hi: mean + 1.96 * se, better: xs.filter((x) => x > 0).length / n };
}

export interface Pair {
	who: Person;
	diff: number;
}

/** Final score with `a` minus final score with `b`, for every learner who did both. */
export function pairs(rows: readonly Row[], a: string, b: string, world: World = "varied"): Pair[] {
	const of = (k: string) => new Map(rows.filter((r) => r.policy === k && r.world === world).map((r) => [r.seed, r.after]));
	const base = of(b);
	return [...of(a)].flatMap(([seed, after]) => (base.has(seed) ? [{ who: person(seed, world), diff: after - base.get(seed)! }] : []));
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

export type Verdict = "better" | "worse" | "level" | "depends" | "too few learners";

/** Rules 1 to 3. `neutral` is missing in a quick look, which then cannot say more than "depends". */
export function verdict(varied: readonly Pair[], neutral: readonly Pair[], size: number): Verdict {
	if (varied.length < 90) return "too few learners";
	const all = difference(varied.map((p) => p.diff));
	const groups = byAssumption(varied).map((g) => g.d);
	const flat = neutral.length > 1 ? difference(neutral.map((p) => p.diff)) : null;
	const ds = [all, ...groups];
	if (all.mean >= size && ds.every((d) => d.lo > 0) && flat && flat.lo > 0) return "better";
	if (all.mean <= -size && ds.every((d) => d.hi < 0) && flat && flat.hi < 0) return "worse";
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

export function report(rows: readonly Row[]): string {
	const out: string[] = [];
	const has = (k: string, world: World) => rows.some((r) => r.policy === k && r.world === world);
	const mean = (k: string, f: (r: Row) => number) => {
		const xs = rows.filter((r) => r.policy === k && r.world === "varied").map(f);
		return xs.reduce((a, x) => a + x, 0) / xs.length;
	};
	const run = POLICIES.filter((p) => has(p.key, "varied"));
	if (run.length) {
		out.push("Policies, on learners with every assumption varied. Differences are in Normal points after the", "practice, with 95% intervals, each on the learners who did both.", "");
		out.push(`${"".padEnd(42)}${"against plain games".padEnd(28)}${"against the coach".padEnd(28)}learners  gain  a minute  right first time`);
		for (const p of run) {
			const cell = (b: string) => (p.key === b || !has(b, "varied") ? "" : text(difference(pairs(rows, p.key, b).map((x) => x.diff))));
			const n = rows.filter((r) => r.policy === p.key && r.world === "varied").length;
			out.push(`${p.label.padEnd(42)}${cell("plain").padEnd(28)}${cell("coach").padEnd(28)}${String(n).padStart(8)}  ${mean(p.key, (r) => r.after - r.before).toFixed(1).padStart(4)}  ${mean(p.key, (r) => r.answers / r.minutes).toFixed(1).padStart(8)}  ${(100 * mean(p.key, (r) => r.accuracy)).toFixed(1)}%`);
		}
		out.push("");
	}
	const compared: [string, string, number][] = [["coach", "plain", 1], ...run.filter((p) => p.key !== "coach" && p.key !== "plain" && p.key !== "best").map((p): [string, string, number] => [p.key, "coach", 0.5])];
	for (const [a, b, size] of compared) {
		if (!has(a, "varied") || !has(b, "varied")) continue;
		const ps = pairs(rows, a, b);
		const v = verdict(ps, pairs(rows, a, b, "neutral"), size);
		out.push(`${policy(a).label}, against ${policy(b).label.toLowerCase()}: ${v}. ${text(difference(ps.map((p) => p.diff)))}; better for ${(100 * difference(ps.map((p) => p.diff)).better).toFixed(0)}% of learners.`);
	}
	out.push("");
	for (const world of ["neutral", "helpful", "harmful"] as World[])
		for (const p of POLICIES) {
			if (p.key === "plain" || !has(p.key, world)) continue;
			const vs = (b: string) => (p.key !== b && has(b, world) ? `  against ${b}: ${text(difference(pairs(rows, p.key, b, world).map((x) => x.diff)))}` : "");
			out.push(`In the ${world} world, ${p.label.toLowerCase()}:${vs("plain")}${vs("coach")}`);
		}
	const detail = (a: string, b: string) => {
		const ps = pairs(rows, a, b);
		if (ps.length < 90) return;
		out.push("", `${policy(a).label}, minus ${policy(b).label.toLowerCase()}, by assumption:`, ...groupLines(byAssumption(ps)));
		out.push("", "By kind of learner:", ...groupLines(byLearner(ps)));
		out.push("", "Each assumption on its own, from one end of its range to the other, others at their middle:");
		for (const s of slopes(ps)) out.push(`  ${s.label.padEnd(52)}${sign(s.low)} → ${sign(s.high)}  (change ± ${(1.96 * s.se).toFixed(2)})${s.flips === null ? "" : `  changes sign near ${show(s.flips)}`}`);
	};
	detail("coach", "plain");
	for (const p of run) if (p.key !== "coach" && p.key !== "plain" && p.key !== "best") detail(p.key, "coach");
	return out.join("\n");
}

// ---------------------------------------------------------------------------
// Running it

function play(job: Job, shard: number, shards: number, done: (r: Row) => void): void {
	for (let i = 0; i < job.learners; i++) {
		if (i % shards !== shard) continue;
		const who = person(job.first + i, job.world);
		for (const key of job.policies) {
			const { questions: _, sessions: __, learner: ___, ...r } = train(who, policy(key), { days: job.days });
			done({ seed: who.seed, world: job.world, policy: key, ...r });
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
	let rows: Row[];
	if (from) rows = from.split(",").flatMap((f) => JSON.parse(readFileSync(path(f), "utf8")) as Row[]);
	else {
		const policies = (opt("policies") ?? "plain,coach").split(",").map((k) => policy(k).key);
		const one: Job = { world: (opt("world") as World) ?? "varied", first: Number(opt("first") ?? 1), learners: Number(opt("learners") ?? 90), policies, days };
		rows = await playAll(args.includes("--full") ? FULL : [one], Number(opt("jobs") ?? 2));
	}
	const save = opt("save");
	if (save) writeFileSync(path(save), JSON.stringify(rows));
	console.log(report(rows));
	console.log("\nThese learners are made up, and so are the sizes of the effects they were given. Only real checkpoint games can show what the coach does for a person.");
	return 0;
}
