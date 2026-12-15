// Small robust-statistics helpers. Response times are right-skewed, so the
// app summarises them with medians and percentiles (RESEARCH.md A9).

export function quantile(sorted: readonly number[], p: number): number {
	if (sorted.length === 0) return NaN;
	const i = (sorted.length - 1) * p;
	const lo = Math.floor(i);
	const hi = Math.ceil(i);
	return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

export function median(xs: readonly number[]): number {
	return quantile([...xs].sort((a, b) => a - b), 0.5);
}

export function mean(xs: readonly number[]): number {
	if (xs.length === 0) return NaN;
	let s = 0;
	for (const x of xs) s += x;
	return s / xs.length;
}

export interface Summary {
	n: number;
	median: number;
	p25: number;
	p75: number;
	p90: number;
	mean: number;
}

export function summarize(xs: readonly number[]): Summary {
	const s = [...xs].sort((a, b) => a - b);
	return {
		n: s.length,
		median: quantile(s, 0.5),
		p25: quantile(s, 0.25),
		p75: quantile(s, 0.75),
		p90: quantile(s, 0.9),
		mean: mean(s),
	};
}

/** Wilson score interval for a binomial proportion (95% by default). */
export function wilson(successes: number, n: number, z = 1.96): { lo: number; hi: number } {
	if (n === 0) return { lo: 0, hi: 1 };
	const p = successes / n;
	const d = 1 + (z * z) / n;
	const c = p + (z * z) / (2 * n);
	const r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
	return { lo: (c - r) / d, hi: (c + r) / d };
}

/** Ordinary least squares y = a + b x. Returns a flat line if x has no spread. */
export function linearFit(xs: readonly number[], ys: readonly number[]): { a: number; b: number } {
	const n = xs.length;
	if (n === 0) return { a: 0, b: 0 };
	const mx = mean(xs);
	const my = mean(ys);
	let sxx = 0;
	let sxy = 0;
	for (let i = 0; i < n; i++) {
		sxx += (xs[i] - mx) ** 2;
		sxy += (xs[i] - mx) * (ys[i] - my);
	}
	const b = sxx > 1e-9 ? sxy / sxx : 0;
	return { a: my - b * mx, b };
}

export function clamp(x: number, lo: number, hi: number): number {
	return Math.min(hi, Math.max(lo, x));
}

export function fmtSec(ms: number, digits = 1): string {
	if (!Number.isFinite(ms)) return "–";
	return `${(ms / 1000).toFixed(digits)} s`;
}

export function fmtPct(x: number, digits = 0): string {
	if (!Number.isFinite(x)) return "–";
	return `${(x * 100).toFixed(digits)}%`;
}
