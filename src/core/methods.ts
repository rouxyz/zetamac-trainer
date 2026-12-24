// Calculation methods: a short how-to per problem type, and the first step worked
// out for one exact problem. The step never states the final answer, so the user
// still has to produce it.

import { countBorrows, countCarries } from "./skills";
import type { Op } from "./types";

export interface Method {
	how: string;
	example: string;
}

/** Split point for division: the largest easy multiple of ten in the answer. */
const tensOf = (n: number) => Math.floor(n / 10) * 10;

/** The first step for this problem, e.g. "470 + 94" for 12 × 47; null if there is nothing to split. */
export function firstStep(op: Op, a: number, b: number): string | null {
	switch (op) {
		case "add": {
			const [hi, lo] = a >= b ? [a, b] : [b, a];
			if (lo < 10 && countCarries(hi, lo) === 0) return null;
			// Within 3 of a ten: overshoot and correct.
			const near = [hi, lo].find((n) => n % 10 >= 7);
			if (near !== undefined && countCarries(a, b) > 0) {
				const other = near === hi ? lo : hi;
				const up = near + 10 - (near % 10);
				return `${other + up} − ${up - near}`;
			}
			return lo < 10 ? `${hi} + ${10 - (hi % 10)} + ${lo - 10 + (hi % 10)}` : `${tensOf(hi) + tensOf(lo)} + ${(hi % 10) + (lo % 10)}`;
		}
		case "sub": {
			if (a < b) return `−(${b} − ${a})`;
			if (b < 10 && countBorrows(a, b) === 0) return null;
			if (b % 10 >= 7 && countBorrows(a, b) > 0) {
				const up = b + 10 - (b % 10);
				return a >= up ? `${a - up} + ${up - b}` : null;
			}
			if (b < 10) return `${a - (a % 10)} − ${b - (a % 10)}`;
			return b % 10 === 0 ? null : `${a - tensOf(b)} − ${b % 10}`;
		}
		case "mul": {
			const lo = Math.min(a, b);
			const hi = Math.max(a, b);
			if (lo < 2) return null;
			if (hi <= 12) return lo === 9 || hi === 9 ? `${10 * (lo === 9 ? hi : lo)} − ${lo === 9 ? hi : lo}` : null;
			if (hi % 10 === 0) return `${lo} × ${hi / 10}, then × 10`;
			if (lo === 10) return null;
			if (lo === 9) return `${10 * hi} − ${hi}`;
			if (lo === 11) return `${10 * hi} + ${hi}`;
			if (lo === 12) return `${10 * hi} + ${2 * hi}`;
			if (lo === 5) return `${10 * hi} ÷ 2`;
			if (hi % 10 >= 8) return `${lo * (hi + 10 - (hi % 10))} − ${lo * (10 - (hi % 10))}`;
			return `${lo * tensOf(hi)} + ${lo * (hi % 10)}`;
		}
		case "div": {
			const q = a / b;
			if (b === 10 || q <= 12 || q % 10 === 0) return null;
			if (b === 5) return `${2 * a} ÷ 10`;
			if (q % 10 >= 8) return `${b * (tensOf(q) + 10)} ÷ ${b}, then − ${10 - (q % 10)}`;
			return `${b * tensOf(q)} ÷ ${b}  +  ${b * (q % 10)} ÷ ${b}`;
		}
	}
}

/** How to do a Normal problem type quickly; null where it is plain recall. */
export function methodFor(bucketKey: string): Method | null {
	const [, op, sub] = bucketKey.split(".");
	const n = Number(sub);
	if (op === "add")
		return {
			how: n === 0 ? "Work left to right: tens first, then ones." : "Tens first, then ones. If a number ends in 7, 8 or 9, round it up and take the extra back off.",
			example: n === 0 ? "42 + 35 → 70 + 7" : "46 + 38 → 86 − 2",
		};
	if (op === "sub")
		return {
			how: n === 0 ? "Take off the tens, then the ones." : "Round the number you take away up to a ten, then add the difference back. There is nothing to borrow.",
			example: n === 0 ? "86 − 51 → 36 − 1" : "141 − 58 → 81 + 2",
		};
	if (sub === "fact") return null;
	if (op === "mul") {
		if (n === 10) return null;
		if (n === 12) return { how: "Ten lots plus two lots. Say the ten lots first, then add double.", example: "12 × 47 → 470 + 94" };
		if (n === 11) return { how: "Ten lots plus one more.", example: "11 × 47 → 470 + 47" };
		if (n === 9) return { how: "Ten lots minus one.", example: "9 × 47 → 470 − 47" };
		if (n === 5) return { how: "Ten lots, then halve.", example: "5 × 47 → 470 ÷ 2" };
		if (n === 2) return { how: "Double the tens, double the ones.", example: "2 × 47 → 80 + 14" };
		return { how: "Tens first, hold that number, then add the ones. If the big number ends in 8 or 9, round up and subtract.", example: firstExample(n) };
	}
	if (n === 10) return null;
	if (n === 5) return { how: "Double it, then divide by ten.", example: "235 ÷ 5 → 470 ÷ 10" };
	if (n === 2) return { how: "Halve the tens, halve the ones.", example: "94 ÷ 2 → 40 + 7" };
	return { how: "Take out the biggest multiple of ten you know, then deal with what is left.", example: `${n * 47} ÷ ${n} → ${n * 40} ÷ ${n} + ${n * 7} ÷ ${n}` };
}

const firstExample = (n: number) => `${n} × 47 → ${n * 40} + ${n * 7}`;
