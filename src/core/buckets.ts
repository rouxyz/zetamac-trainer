// Problem types of a Normal game (2–100 ± 2–100, 2–12 × or ÷ 2–100). Unlike the
// skill tags, these are mutually exclusive and carry the exact share of a Normal
// game they make up, so time spent on each adds up to the score.

import { NORMAL, type Rng, randInt } from "./generate";
import { countBorrows, countCarries, makeQuestion } from "./skills";
import type { Op, Question } from "./types";

export interface Bucket {
	key: string;
	label: string;
	op: Op;
	/** Share of Normal-mode questions. */
	share: number;
}

const inRange = (n: number, lo: number, hi: number) => n >= lo && n <= hi;

/** The Normal-mode type of a problem, or null if a Normal game could never ask it. */
export function bucketOf(op: Op, a: number, b: number): string | null {
	switch (op) {
		case "add":
			if (!inRange(a, 2, 100) || !inRange(b, 2, 100)) return null;
			return `n.add.${Math.min(2, countCarries(a, b))}`;
		case "sub":
			if (!inRange(b, 2, 100) || !inRange(a - b, 2, 100)) return null;
			return `n.sub.${Math.min(2, countBorrows(a, b))}`;
		case "mul": {
			const lo = Math.min(a, b);
			const hi = Math.max(a, b);
			if (!inRange(lo, 2, 12) || !inRange(hi, 2, 100)) return null;
			return hi <= 12 ? "n.mul.fact" : `n.mul.${lo}`;
		}
		case "div": {
			const q = a / b;
			if (!inRange(b, 2, 12) || !inRange(q, 2, 100)) return null;
			return q <= 12 ? "n.div.fact" : `n.div.${b}`;
		}
	}
}

function labelOf(key: string): string {
	const [, op, sub] = key.split(".");
	if (op === "add") return ["Addition, no carry", "Addition, one carry", "Addition, two carries"][Number(sub)];
	if (op === "sub") return ["Subtraction, no borrow", "Subtraction, one borrow", "Subtraction, two borrows"][Number(sub)];
	if (sub === "fact") return op === "mul" ? "Times tables up to 12 × 12" : "Division facts up to 144 ÷ 12";
	return op === "mul" ? `${sub} × a bigger number` : `÷ ${sub}, answer over 12`;
}

// Exact shares, by listing every equally likely Normal question once. Add and
// subtract are enumerated on the fly; × and ÷ also keep their problem pools.
const shares = new Map<string, number>();
const pools = new Map<string, [Op, number, number][]>();
{
	const bump = (key: string, w: number) => shares.set(key, (shares.get(key) ?? 0) + w);
	const keep = (key: string, p: [Op, number, number]) => {
		if (!pools.has(key)) pools.set(key, []);
		pools.get(key)!.push(p);
	};
	const { addA, addB, mulA, mulB } = NORMAL;
	const nAdd = (addA.max - addA.min + 1) * (addB.max - addB.min + 1);
	const nMul = (mulA.max - mulA.min + 1) * (mulB.max - mulB.min + 1);
	for (let x = addA.min; x <= addA.max; x++)
		for (let y = addB.min; y <= addB.max; y++) {
			bump(bucketOf("add", x, y)!, 1 / 4 / nAdd);
			bump(bucketOf("sub", x + y, x)!, 1 / 4 / nAdd);
		}
	for (let x = mulA.min; x <= mulA.max; x++)
		for (let y = mulB.min; y <= mulB.max; y++) {
			const m = bucketOf("mul", x, y)!;
			const d = bucketOf("div", x * y, x)!;
			bump(m, 1 / 4 / nMul);
			bump(d, 1 / 4 / nMul);
			keep(m, ["mul", x, y]);
			keep(d, ["div", x * y, x]);
		}
}

export const BUCKETS: readonly Bucket[] = [...shares.entries()].map(([key, share]) => ({
	key,
	label: labelOf(key),
	op: key.split(".")[1] as Op,
	share,
}));
const BY_KEY = new Map(BUCKETS.map((b) => [b.key, b]));

export function bucket(key: string): Bucket | undefined {
	return BY_KEY.get(key);
}

export function isBucket(key: string): boolean {
	return BY_KEY.has(key);
}

/** One random Normal question of the given type. */
export function bucketQuestion(key: string, rng: Rng): Question {
	const pool = pools.get(key);
	if (pool) {
		const [op, a, b] = pool[Math.floor(rng() * pool.length)];
		return makeQuestion(op, a, b);
	}
	const op = BY_KEY.get(key)!.op;
	for (;;) {
		const x = randInt(rng, 2, 100);
		const y = randInt(rng, 2, 100);
		if (op === "add" && bucketOf("add", x, y) === key) return makeQuestion("add", x, y);
		if (op === "sub" && bucketOf("sub", x + y, x) === key) return makeQuestion("sub", x + y, x);
	}
}

/** A coarse family, used to keep a session from stacking near-identical types. */
export function familyOf(key: string): string {
	const [, op, sub] = key.split(".");
	return op === "add" || op === "sub" ? op : sub === "fact" ? "facts" : op;
}
