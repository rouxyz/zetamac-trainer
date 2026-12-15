// Per-skill ability ratings: Elo updates with the "high speed, high stakes"
// (SRT) scoring rule of Maris & van der Maas (2012), as used by Math Garden
// (Klinkenberg et al., 2011). See ADAPTIVE_ENGINE.md §2.

import { clamp } from "../core/stats";

/** Scoring deadline in ms: answers slower than this score 0 whether right or wrong. */
export const DEADLINE_MS = 8000;
export const INITIAL_RATING = 5;

/** SRT score in [-1, 1]: fast correct → near +1, fast wrong → near -1, slow → 0. */
export function srtScore(correct: boolean, rtMs: number): number {
	const remaining = clamp(1 - rtMs / DEADLINE_MS, 0, 1);
	return correct ? remaining : -remaining;
}

/**
 * Expected SRT score for ability minus difficulty `x`, normalised to [-1, 1]:
 * coth(x) - 1/x (the Langevin function), with the limit 0 at x = 0.
 */
export function expectedScore(x: number): number {
	if (Math.abs(x) < 1e-4) return x / 3;
	if (x > 20) return 1 - 1 / x;
	if (x < -20) return -1 - 1 / x;
	return 1 / Math.tanh(x) - 1 / x;
}

/** Inverse of expectedScore (by bisection): the ability margin that yields score `e`. */
export function marginFor(e: number): number {
	const target = clamp(e, -0.95, 0.95);
	let lo = -30;
	let hi = 30;
	for (let i = 0; i < 60; i++) {
		const mid = (lo + hi) / 2;
		if (expectedScore(mid) < target) lo = mid;
		else hi = mid;
	}
	return (lo + hi) / 2;
}

/** K factor shrinks with evidence (Pelánek, 2016): fast early, stable later. */
export function kFactor(n: number): number {
	return Math.max(0.15, 1.2 / (1 + 0.06 * n));
}

export interface Rating {
	value: number;
	n: number;
}

/** One Elo step. `weight` < 1 down-weights doubtful observations (fatigue). */
export function updateRating(r: Rating, difficulty: number, score: number, weight = 1): Rating {
	const e = expectedScore(r.value - difficulty);
	const value = clamp(r.value + kFactor(r.n) * weight * (score - e), -5, 20);
	return { value, n: r.n + weight };
}
