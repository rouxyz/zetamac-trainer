// Skill taxonomy: every question gets one primary skill (by operation and structure)
// plus secondary tags (times-table family, divisor, round numbers). Also the
// heuristic item-difficulty model used by the adaptive engine.

import type { Op, Question } from "./types";

export interface SkillInfo {
	key: string;
	label: string;
	op: Op;
	primary: boolean;
}

const SKILLS: SkillInfo[] = [
	{ key: "add.nocarry", label: "Addition, no carrying", op: "add", primary: true },
	{ key: "add.carry1", label: "Addition, one carry", op: "add", primary: true },
	{ key: "add.carry2", label: "Addition, two or more carries", op: "add", primary: true },
	{ key: "sub.noborrow", label: "Subtraction, no borrowing", op: "sub", primary: true },
	{ key: "sub.borrow1", label: "Subtraction, one borrow", op: "sub", primary: true },
	{ key: "sub.borrow2", label: "Subtraction, two or more borrows", op: "sub", primary: true },
	{ key: "sub.negative", label: "Subtraction, negative result", op: "sub", primary: true },
	{ key: "mul.fact", label: "Times tables (both ≤ 12)", op: "mul", primary: true },
	{ key: "mul.ext", label: "Multiplication, ≤ 12 × larger number", op: "mul", primary: true },
	{ key: "mul.large", label: "Multiplication, both factors ≥ 13", op: "mul", primary: true },
	{ key: "div.fact", label: "Division facts (quotient ≤ 12)", op: "div", primary: true },
	{ key: "div.ext", label: "Division, quotient > 12", op: "div", primary: true },
	{ key: "div.large", label: "Division by 13 or more", op: "div", primary: true },
	{ key: "add.large", label: "Addition with a 3-digit number", op: "add", primary: false },
	{ key: "sub.large", label: "Subtraction with a 3-digit number", op: "sub", primary: false },
	{ key: "add.round", label: "Addition with a round number", op: "add", primary: false },
	{ key: "sub.round", label: "Subtraction of a round number", op: "sub", primary: false },
	{ key: "mul.near10", label: "Multiplying by 9 or 11", op: "mul", primary: false },
];
for (let n = 2; n <= 12; n++) {
	SKILLS.push({ key: `mul.x${n}`, label: `Multiplying by ${n}`, op: "mul", primary: false });
	SKILLS.push({ key: `div.d${n}`, label: `Dividing by ${n}`, op: "div", primary: false });
}

const BY_KEY = new Map(SKILLS.map((s) => [s.key, s]));

export function allSkills(): readonly SkillInfo[] {
	return SKILLS;
}

export function skillInfo(key: string): SkillInfo | undefined {
	return BY_KEY.get(key);
}

export function skillLabel(key: string): string {
	return BY_KEY.get(key)?.label ?? key;
}

export const OP_LABEL: Record<Op, string> = {
	add: "Addition",
	sub: "Subtraction",
	mul: "Multiplication",
	div: "Division",
};

export const OP_SYMBOL: Record<Op, string> = { add: "+", sub: "-", mul: "×", div: "÷" };

/** Number of carries when adding two non-negative integers column by column. */
export function countCarries(a: number, b: number): number {
	let carries = 0;
	let carry = 0;
	a = Math.abs(a);
	b = Math.abs(b);
	while (a > 0 || b > 0) {
		const s = (a % 10) + (b % 10) + carry;
		carry = s >= 10 ? 1 : 0;
		carries += carry;
		a = Math.floor(a / 10);
		b = Math.floor(b / 10);
	}
	return carries;
}

/** Number of borrows when computing a - b column by column (requires a >= b >= 0). */
export function countBorrows(a: number, b: number): number {
	let borrows = 0;
	let borrow = 0;
	while (a > 0 || b > 0) {
		const d = (a % 10) - borrow - (b % 10);
		borrow = d < 0 ? 1 : 0;
		borrows += borrow;
		a = Math.floor(a / 10);
		b = Math.floor(b / 10);
	}
	return borrows;
}

const digits = (n: number) => String(Math.abs(n)).length;
const isRound = (n: number) => n >= 10 && n % 10 === 0;

/** Skill keys for a question: primary first. */
export function classify(op: Op, a: number, b: number): string[] {
	const tags: string[] = [];
	switch (op) {
		case "add": {
			const c = countCarries(a, b);
			tags.push(c === 0 ? "add.nocarry" : c === 1 ? "add.carry1" : "add.carry2");
			if (Math.max(a, b) >= 100) tags.push("add.large");
			if (isRound(a) || isRound(b)) tags.push("add.round");
			break;
		}
		case "sub": {
			if (a < b) tags.push("sub.negative");
			else {
				const br = countBorrows(a, b);
				tags.push(br === 0 ? "sub.noborrow" : br === 1 ? "sub.borrow1" : "sub.borrow2");
			}
			if (Math.max(a, b) >= 100) tags.push("sub.large");
			if (isRound(b)) tags.push("sub.round");
			break;
		}
		case "mul": {
			const lo = Math.min(a, b);
			const hi = Math.max(a, b);
			tags.push(hi <= 12 ? "mul.fact" : lo <= 12 ? "mul.ext" : "mul.large");
			// Family = the smaller factor (the "times table" being used).
			if (lo >= 2 && lo <= 12) tags.push(`mul.x${lo}`);
			if (hi <= 12 && hi !== lo && hi >= 2) tags.push(`mul.x${hi}`);
			if (lo === 9 || lo === 11 || hi === 9 || hi === 11) tags.push("mul.near10");
			break;
		}
		case "div": {
			const q = a / b;
			tags.push(b > 12 ? "div.large" : q <= 12 ? "div.fact" : "div.ext");
			if (b >= 2 && b <= 12) tags.push(`div.d${b}`);
			break;
		}
	}
	return tags;
}

/**
 * Heuristic item difficulty on the rating scale (roughly 2-9). It encodes the
 * problem-size effect and carry/borrow costs (see RESEARCH.md A1-A2). Ratings
 * absorb per-skill offsets, so only the ordering within a skill must be sensible.
 */
export function difficulty(op: Op, a: number, b: number): number {
	const log2 = Math.log2;
	switch (op) {
		case "add": {
			const m = Math.max(Math.abs(a), Math.abs(b), 2);
			return 1 + 0.75 * log2(m) + 0.7 * countCarries(a, b);
		}
		case "sub": {
			const m = Math.max(Math.abs(a), Math.abs(b), 2);
			const extra = a < b ? 1.0 : 0.8 * countBorrows(a, b);
			return 1.4 + 0.75 * log2(m) + extra;
		}
		case "mul": {
			const lo = Math.min(a, b);
			const hi = Math.max(a, b);
			let d = 0.8 + 0.5 * log2(Math.max(a * b, 4));
			if (hi > 12) d += 0.6 + 0.12 * (digits(hi) - 2);
			if (lo > 12) d += 1.2;
			if (lo === 10 || hi === 10 || lo === 1) d -= 0.8;
			return d;
		}
		case "div": {
			const q = a / b;
			let d = 1.2 + 0.5 * log2(Math.max(a, 4));
			if (q > 12) d += 0.6;
			if (b > 12) d += 1.2;
			if (b === 10) d -= 0.8;
			return d;
		}
	}
}

export function makeQuestion(op: Op, a: number, b: number): Question {
	let answer: number;
	switch (op) {
		case "add":
			answer = a + b;
			break;
		case "sub":
			answer = a - b;
			break;
		case "mul":
			answer = a * b;
			break;
		case "div":
			if (b === 0 || a % b !== 0) throw new Error(`invalid division ${a} / ${b}`);
			answer = a / b;
			break;
	}
	return {
		op,
		a,
		b,
		answer,
		text: `${a} ${OP_SYMBOL[op]} ${b}`,
		skills: classify(op, a, b),
		difficulty: Math.round(difficulty(op, a, b) * 100) / 100,
	};
}
