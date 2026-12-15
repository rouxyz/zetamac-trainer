// Question generation: Zetamac-style standard games and skill-targeted
// generators for the adaptive engine. Integer arithmetic only.

import { makeQuestion } from "./skills";
import type { GameSettings, Op, Question, Range } from "./types";

export type Rng = () => number;

/** Seedable PRNG (mulberry32) for reproducible tests and benchmarks. */
export function seeded(seed: number): Rng {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export const randInt = (rng: Rng, min: number, max: number) => min + Math.floor(rng() * (max - min + 1));
const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];

/** The Zetamac "normal" defaults: (2-100)+(2-100), (2-12)×(2-100), 120 s. */
export const NORMAL: GameSettings = {
	ops: { add: true, sub: true, mul: true, div: true },
	addA: { min: 2, max: 100 },
	addB: { min: 2, max: 100 },
	mulA: { min: 2, max: 12 },
	mulB: { min: 2, max: 100 },
	negatives: false,
	durationSec: 120,
};

export interface Preset {
	id: string;
	name: string;
	settings: GameSettings;
}

const all = { add: true, sub: true, mul: true, div: true };
export const PRESETS: Preset[] = [
	{ id: "normal", name: "Normal", settings: NORMAL },
	{
		id: "easy",
		name: "Easy",
		settings: { ...NORMAL, ops: all, addA: { min: 2, max: 20 }, addB: { min: 2, max: 20 }, mulB: { min: 2, max: 12 } },
	},
	{
		id: "hard",
		name: "Hard",
		settings: { ...NORMAL, addA: { min: 2, max: 1000 }, addB: { min: 2, max: 1000 }, mulA: { min: 2, max: 20 } },
	},
	{
		id: "tables",
		name: "Times tables",
		settings: {
			...NORMAL,
			ops: { add: false, sub: false, mul: true, div: true },
			mulB: { min: 2, max: 12 },
		},
	},
	{
		id: "addsub",
		name: "Add & subtract",
		settings: { ...NORMAL, ops: { add: true, sub: true, mul: false, div: false } },
	},
	{
		id: "negatives",
		name: "With negatives",
		settings: { ...NORMAL, negatives: true },
	},
];

export function validateSettings(s: GameSettings): string | null {
	if (!Object.values(s.ops).some(Boolean)) return "Pick at least one operation.";
	const ranges: [string, Range][] = [
		["Addition first number", s.addA],
		["Addition second number", s.addB],
		["Multiplication first factor", s.mulA],
		["Multiplication second factor", s.mulB],
	];
	for (const [name, r] of ranges) {
		if (!Number.isInteger(r.min) || !Number.isInteger(r.max)) return `${name}: use whole numbers.`;
		if (r.min > r.max) return `${name}: minimum is above maximum.`;
		if (r.min < 0 || r.max > 100000) return `${name}: keep within 0 to 100000.`;
	}
	if ((s.ops.mul || s.ops.div) && (s.mulA.min < 1 || s.mulB.min < 1))
		return "Multiplication factors must be at least 1 (division by zero).";
	if (!(s.durationSec >= 5 && s.durationSec <= 3600)) return "Duration must be 5 to 3600 seconds.";
	return null;
}

/** One question under Zetamac rules for the given settings. */
export function standardQuestion(s: GameSettings, rng: Rng): Question {
	const ops = (Object.keys(s.ops) as Op[]).filter((o) => s.ops[o]);
	const op = pick(rng, ops);
	switch (op) {
		case "add":
			return makeQuestion("add", randInt(rng, s.addA.min, s.addA.max), randInt(rng, s.addB.min, s.addB.max));
		case "sub": {
			const x = randInt(rng, s.addA.min, s.addA.max);
			const y = randInt(rng, s.addB.min, s.addB.max);
			// Zetamac: subtraction is addition in reverse, so answers are never negative.
			if (s.negatives && rng() < 0.5) return makeQuestion("sub", x, y);
			return makeQuestion("sub", x + y, x);
		}
		case "mul":
			return makeQuestion("mul", randInt(rng, s.mulA.min, s.mulA.max), randInt(rng, s.mulB.min, s.mulB.max));
		case "div": {
			const x = randInt(rng, s.mulA.min, s.mulA.max);
			const y = randInt(rng, s.mulB.min, s.mulB.max);
			return makeQuestion("div", x * y, x);
		}
	}
}

/** Endless question stream that avoids immediately repeating a problem. */
export function standardSource(s: GameSettings, rng: Rng): () => Question {
	let last = "";
	return () => {
		for (let i = 0; i < 10; i++) {
			const q = standardQuestion(s, rng);
			if (q.text !== last) {
				last = q.text;
				return q;
			}
		}
		const q = standardQuestion(s, rng);
		last = q.text;
		return q;
	};
}

// ---------------------------------------------------------------------------
// Skill-targeted candidates. Each returns a random question that belongs to the
// skill, spread over a broad difficulty range; the sampler picks among several
// candidates the one closest to its target difficulty.

type Gen = (rng: Rng) => Question | null;

function addWithCarries(rng: Rng, carries: number): Question | null {
	const size = pick(rng, [1, 2, 2, 2, 3]);
	const hiA = size === 1 ? 9 : size === 2 ? 99 : 999;
	const a = randInt(rng, size === 1 ? 2 : 10, hiA);
	const b = randInt(rng, 2, pick(rng, [9, 99, hiA]));
	const q = makeQuestion("add", a, b);
	const want = carries === 0 ? "add.nocarry" : carries === 1 ? "add.carry1" : "add.carry2";
	return q.skills[0] === want ? q : null;
}

function subWithBorrows(rng: Rng, key: string): Question | null {
	if (key === "sub.negative") {
		const a = randInt(rng, 2, pick(rng, [20, 100, 100]));
		const b = randInt(rng, a + 1, a + pick(rng, [10, 50, 100]));
		return makeQuestion("sub", a, b);
	}
	const x = randInt(rng, 2, pick(rng, [9, 99, 99, 999]));
	const y = randInt(rng, 2, pick(rng, [9, 99, 99]));
	const q = makeQuestion("sub", x + y, x);
	return q.skills[0] === key ? q : null;
}

function mulFamily(rng: Rng, n: number): Question {
	const other = rng() < 0.55 ? randInt(rng, 2, 12) : randInt(rng, 13, 99);
	return rng() < 0.5 ? makeQuestion("mul", n, other) : makeQuestion("mul", other, n);
}

function divFamily(rng: Rng, n: number): Question {
	const q = rng() < 0.55 ? randInt(rng, 2, 12) : randInt(rng, 13, 99);
	return makeQuestion("div", n * q, n);
}

const GENERATORS: Record<string, Gen> = {
	"add.nocarry": (r) => addWithCarries(r, 0),
	"add.carry1": (r) => addWithCarries(r, 1),
	"add.carry2": (r) => addWithCarries(r, 2),
	"add.large": (r) => makeQuestion("add", randInt(r, 100, 999), randInt(r, 2, pick(r, [99, 999]))),
	"add.round": (r) => makeQuestion("add", randInt(r, 1, 99) * (r() < 0.7 ? 10 : 1), randInt(r, 2, 99)),
	"sub.noborrow": (r) => subWithBorrows(r, "sub.noborrow"),
	"sub.borrow1": (r) => subWithBorrows(r, "sub.borrow1"),
	"sub.borrow2": (r) => subWithBorrows(r, "sub.borrow2"),
	"sub.negative": (r) => subWithBorrows(r, "sub.negative"),
	"sub.large": (r) => {
		const x = randInt(r, 100, 999);
		const y = randInt(r, 2, 99);
		return makeQuestion("sub", x + y, x);
	},
	"sub.round": (r) => {
		const b = randInt(r, 1, 20) * 10;
		return makeQuestion("sub", b + randInt(r, 2, 150), b);
	},
	"mul.fact": (r) => makeQuestion("mul", randInt(r, 2, 12), randInt(r, 2, 12)),
	"mul.ext": (r) => makeQuestion("mul", randInt(r, 2, 12), randInt(r, 13, pick(r, [30, 99, 99]))),
	"mul.large": (r) => makeQuestion("mul", randInt(r, 13, pick(r, [19, 25, 50])), randInt(r, 13, 99)),
	"mul.near10": (r) => mulFamily(r, pick(r, [9, 11])),
	"div.fact": (r) => {
		const b = randInt(r, 2, 12);
		return makeQuestion("div", b * randInt(r, 2, 12), b);
	},
	"div.ext": (r) => {
		const b = randInt(r, 2, 12);
		return makeQuestion("div", b * randInt(r, 13, pick(r, [30, 99])), b);
	},
	"div.large": (r) => {
		const b = randInt(r, 13, pick(r, [19, 25]));
		return makeQuestion("div", b * randInt(r, 2, pick(r, [12, 30])), b);
	},
};
for (let n = 2; n <= 12; n++) {
	GENERATORS[`mul.x${n}`] = (r) => mulFamily(r, n);
	GENERATORS[`div.d${n}`] = (r) => divFamily(r, n);
}

export function canGenerate(skill: string): boolean {
	return skill in GENERATORS;
}

/** A random question for the skill, or null if the skill is unknown. Retries filters. */
export function skillCandidate(skill: string, rng: Rng): Question | null {
	const gen = GENERATORS[skill];
	if (!gen) return null;
	for (let i = 0; i < 60; i++) {
		const q = gen(rng);
		if (q && q.skills.includes(skill)) return q;
	}
	return null;
}

/** Of `n` candidates for the skill, the one whose difficulty is closest to `target`. */
export function skillQuestion(skill: string, target: number, rng: Rng, avoid: Set<string>, n = 14): Question | null {
	let best: Question | null = null;
	let bestDist = Infinity;
	for (let i = 0; i < n; i++) {
		const q = skillCandidate(skill, rng);
		if (!q) return null;
		const dist = Math.abs(q.difficulty - target) + (avoid.has(q.text) ? 5 : 0);
		if (dist < bestDist) {
			best = q;
			bestDist = dist;
		}
	}
	return best;
}
