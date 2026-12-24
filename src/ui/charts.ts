// Hand-drawn SVG charts. Most show a single series in one accent hue; the trajectory
// chart adds a second for "where you should be". Each has a hover/tap tooltip and a
// table view, so no value is reachable by colour or hover alone.

import { clamp } from "../core/stats";
import type { SessionRecord } from "../core/types";
import { isStandardGame } from "../engine/coach";
import { addDays, dayValue, plannedPractice, predict, startOfDay, type Trajectory } from "../engine/trajectory";
import { fmtDate, h, s } from "./dom";

const W = 340;
const PAD = { l: 34, r: 8, t: 10, b: 22 };

interface Point {
	x: number;
	y: number;
	/** Tooltip lines: value first, then label. */
	value: string;
	label: string;
}

function niceTicks(lo: number, hi: number, n = 4): number[] {
	if (!(hi > lo)) return [lo];
	const step0 = (hi - lo) / n;
	const mag = 10 ** Math.floor(Math.log10(step0));
	const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => m >= step0) ?? step0;
	const out: number[] = [];
	for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Number(v.toPrecision(10)));
	return out;
}

function frame(height: number) {
	const wrap = h("div", { class: "chart" });
	const svg = s("svg", { viewBox: `0 0 ${W} ${height}`, role: "img" });
	const tip = h("div", { class: "tip", hidden: true });
	wrap.append(svg, tip);
	const showTip = (px: number, py: number, value: string, label: string) => {
		tip.replaceChildren(h("strong", null, value), h("br"), label);
		tip.hidden = false;
		const rect = svg.getBoundingClientRect();
		const scale = rect.width / W;
		tip.style.left = `${Math.min(Math.max(px * scale, 60), rect.width - 60)}px`;
		tip.style.top = `${py * scale - 6}px`;
	};
	const hideTip = () => (tip.hidden = true);
	return { wrap, svg, showTip, hideTip };
}

function yAxis(svg: SVGSVGElement, ticks: number[], y: (v: number) => number, fmt: (v: number) => string) {
	const g = s("g", { class: "grid" });
	const a = s("g", { class: "axis" });
	for (const t of ticks) {
		g.append(s("line", { x1: PAD.l, x2: W - PAD.r, y1: y(t), y2: y(t) }));
		a.append(s("text", { x: PAD.l - 5, y: y(t) + 3.5, "text-anchor": "end" }, fmt(t)));
	}
	svg.append(g, a);
}

function table(headers: [string, string], rows: [string, string][]): HTMLElement {
	return h(
		"details",
		null,
		h("summary", null, "Show table"),
		h(
			"div",
			{ class: "scroll-x" },
			h("table", null, h("thead", null, h("tr", null, h("th", null, headers[0]), h("th", null, headers[1]))), h("tbody", null, rows.map(([a, b]) => h("tr", null, h("td", null, a), h("td", null, b))))),
		),
	);
}

/** Line over time (x = epoch ms or index). Crosshair snaps to the nearest x. */
export function lineChart(points: Point[], opts: { height?: number; yFmt?: (v: number) => string; xFmt: (x: number) => string; yZero?: boolean; caption: [string, string] }): HTMLElement {
	const height = opts.height ?? 150;
	const { wrap, svg, showTip, hideTip } = frame(height);
	const yFmt = opts.yFmt ?? ((v: number) => String(Math.round(v)));
	if (points.length === 0) return h("p", { class: "muted small" }, "No data yet.");
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const x0 = Math.min(...xs);
	const x1 = Math.max(...xs);
	let y0 = opts.yZero ? 0 : Math.min(...ys);
	let y1 = Math.max(...ys);
	if (y1 === y0) {
		y1 += 1;
		y0 = Math.max(0, y0 - 1);
	}
	const ticks = niceTicks(y0, y1);
	y0 = Math.min(y0, ticks[0]);
	y1 = Math.max(y1, ticks[ticks.length - 1]);
	const x = (v: number) => (x1 === x0 ? (PAD.l + W - PAD.r) / 2 : PAD.l + ((v - x0) / (x1 - x0)) * (W - PAD.l - PAD.r));
	const y = (v: number) => PAD.t + (1 - (v - y0) / (y1 - y0)) * (height - PAD.t - PAD.b);
	yAxis(svg, ticks, y, yFmt);
	const ax = s("g", { class: "axis" });
	ax.append(s("text", { x: PAD.l, y: height - 5 }, opts.xFmt(x0)));
	if (x1 !== x0) ax.append(s("text", { x: W - PAD.r, y: height - 5, "text-anchor": "end" }, opts.xFmt(x1)));
	svg.append(ax);
	const d = points.map((p, i) => `${i ? "L" : "M"}${x(p.x).toFixed(1)},${y(p.y).toFixed(1)}`).join("");
	svg.append(s("path", { d, fill: "none", stroke: "var(--series-1)", "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
	if (points.length <= 40) for (const p of points) svg.append(s("circle", { cx: x(p.x), cy: y(p.y), r: 2.5, fill: "var(--series-1)" }));
	const hair = s("line", { y1: PAD.t, y2: height - PAD.b, stroke: "var(--fg2)", "stroke-width": 1, visibility: "hidden" });
	const dot = s("circle", { r: 4.5, fill: "var(--series-1)", stroke: "var(--bg)", "stroke-width": 2, visibility: "hidden" });
	svg.append(hair, dot);
	const move = (e: PointerEvent) => {
		const r = svg.getBoundingClientRect();
		const px = ((e.clientX - r.left) / r.width) * W;
		let best = points[0];
		for (const p of points) if (Math.abs(x(p.x) - px) < Math.abs(x(best.x) - px)) best = p;
		hair.setAttribute("x1", String(x(best.x)));
		hair.setAttribute("x2", String(x(best.x)));
		hair.setAttribute("visibility", "visible");
		dot.setAttribute("cx", String(x(best.x)));
		dot.setAttribute("cy", String(y(best.y)));
		dot.setAttribute("visibility", "visible");
		showTip(x(best.x), y(best.y), best.value, best.label);
	};
	svg.addEventListener("pointermove", move);
	svg.addEventListener("pointerdown", move);
	svg.addEventListener("pointerleave", () => {
		hair.setAttribute("visibility", "hidden");
		dot.setAttribute("visibility", "hidden");
		hideTip();
	});
	wrap.append(table(opts.caption, points.map((p) => [p.label, p.value])));
	return wrap;
}

const DAY = 86_400_000;
const shortDate = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * Where you are (dots), where your practice should have put you (expected line) and
 * where you are heading (likely-range fan). Plain Normal games are the hollow rings.
 */
export function trajectoryChart(t: Trajectory, sessions: readonly SessionRecord[], opts: { now: number; daysPerWeek: number; height?: number; compact?: boolean }): HTMLElement {
	const height = opts.height ?? 220;
	const { wrap, svg, showTip, hideTip } = frame(height);
	const today = startOfDay(opts.now);
	const first = t.points[0].day;
	// Look a little further ahead than the history is long, so the past stays readable.
	const ahead = clamp(Math.round((1.4 * (today - first)) / DAY), 21, 84);
	const end = addDays(today, ahead);

	const step = Math.max(1, Math.round(ahead / 21));
	const fan: { day: number; lo: number; mid: number; hi: number }[] = [];
	for (let d = 0; d <= ahead; d += step) fan.push({ day: addDays(today, d), ...predict(t.fit, t.practice + plannedPractice(d, opts.daysPerWeek)) });

	// The expected line follows the practice actually done: flat on days off.
	const expected: { day: number; y: number }[] = [];
	if (t.expectedFit) {
		let x = 0;
		const by = new Map(t.points.map((p) => [p.day, p.answers]));
		for (let d = first; d <= today; d = addDays(d, 1)) {
			x += dayValue(by.get(d) ?? 0);
			expected.push({ day: d, y: predict(t.expectedFit, x).mid });
		}
	}
	const games = sessions.filter((g) => isStandardGame(g) && g.endedAt >= first).map((g) => ({ day: startOfDay(g.endedAt), at: g.endedAt, score: g.score }));

	const ys = [...t.points.map((p) => p.score), ...fan.flatMap((f) => [f.lo, f.hi]), ...expected.map((e) => e.y), ...games.map((g) => g.score), ...(t.week ? [t.week.target] : [])];
	const ticks = niceTicks(Math.min(...ys) - 1, Math.max(...ys) + 1);
	const y0 = Math.min(ticks[0], Math.min(...ys) - 1);
	const y1 = Math.max(ticks[ticks.length - 1], Math.max(...ys) + 1);
	const x = (d: number) => PAD.l + 4 + ((d - first) / Math.max(DAY, end - first)) * (W - PAD.l - PAD.r - 8);
	const y = (v: number) => PAD.t + (1 - (v - y0) / (y1 - y0)) * (height - PAD.t - PAD.b);
	yAxis(svg, ticks, y, (v) => String(Math.round(v)));
	const path = (ps: [number, number][]) => ps.map(([a, b], i) => `${i ? "L" : "M"}${a.toFixed(1)},${b.toFixed(1)}`).join("");

	const ax = s("g", { class: "axis" });
	const labels: [number, string, string][] = [[x(first), shortDate(first), "start"], [W - PAD.r, shortDate(end), "end"]];
	if (x(today) - x(first) > 60) labels.push([x(today), "Today", "middle"]);
	else labels[0] = [x(first), `${shortDate(first)} · today ${shortDate(today)}`, "start"];
	for (const [px, text, anchor] of labels) ax.append(s("text", { x: px, y: height - 5, "text-anchor": anchor }, text));
	svg.append(ax);

	svg.append(s("path", { d: `${path(fan.map((f) => [x(f.day), y(f.hi)]))}${path([...fan].reverse().map((f) => [x(f.day), y(f.lo)])).replace("M", "L")}Z`, fill: "var(--series-1)", "fill-opacity": 0.2 }));
	svg.append(s("line", { x1: x(today), x2: x(today), y1: PAD.t, y2: height - PAD.b, stroke: "var(--fg3)", "stroke-width": 1 }));
	svg.append(s("path", { d: path(fan.map((f) => [x(f.day), y(f.mid)])), fill: "none", stroke: "var(--series-1)", "stroke-width": 2, "stroke-dasharray": "5 4", "stroke-linecap": "round" }));
	if (expected.length > 1) svg.append(s("path", { d: path(expected.map((e) => [x(e.day), y(e.y)])), fill: "none", stroke: "var(--series-2)", "stroke-width": 2, "stroke-linejoin": "round" }));
	for (const g of games) svg.append(s("circle", { cx: x(g.day), cy: y(g.score), r: 3, fill: "none", stroke: "var(--fg2)", "stroke-width": 1.2 }));
	svg.append(s("path", { d: path(t.points.map((p) => [x(p.day), y(p.score)])), fill: "none", stroke: "var(--series-1)", "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
	const r = t.points.length > 30 ? 2.5 : 4;
	for (const p of t.points) svg.append(s("circle", { cx: x(p.day), cy: y(p.score), r, fill: "var(--series-1)", stroke: "var(--bg)", "stroke-width": 1.5 }));
	if (t.week && !t.week.closed) {
		const gx = x(addDays(t.week.to, -1));
		const gy = y(t.week.target);
		svg.append(s("path", { d: `M${gx},${gy - 6}L${gx + 6},${gy}L${gx},${gy + 6}L${gx - 6},${gy}Z`, fill: "var(--fg)", stroke: "var(--bg)", "stroke-width": 1.5 }));
		svg.append(s("text", { x: gx, y: gy - 10, "text-anchor": "middle", class: "mark-label" }, `Goal ${t.week.target}`));
	}

	interface Stop {
		day: number;
		y: number;
		value: string;
		label: string;
	}
	const stops: Stop[] = [
		...t.points.map((p) => {
			const e = expected.find((v) => v.day === p.day);
			return { day: p.day, y: p.score, value: `${Math.round(p.score)} (${Math.round(p.lo)}–${Math.round(p.hi)})`, label: `${shortDate(p.day)} · ${p.answers} answers${e ? ` · expected ${Math.round(e.y)}` : ""}` };
		}),
		...fan.slice(1).map((f) => ({ day: f.day, y: f.mid, value: `${Math.round(f.mid)} (${Math.round(f.lo)}–${Math.round(f.hi)})`, label: `${shortDate(f.day)} · forecast` })),
	];
	const hair = s("line", { y1: PAD.t, y2: height - PAD.b, stroke: "var(--fg2)", "stroke-width": 1, visibility: "hidden" });
	const dot = s("circle", { r: 4.5, fill: "var(--series-1)", stroke: "var(--bg)", "stroke-width": 2, visibility: "hidden" });
	svg.append(hair, dot);
	const move = (e: PointerEvent) => {
		const rect = svg.getBoundingClientRect();
		const px = ((e.clientX - rect.left) / rect.width) * W;
		const best = stops.reduce((a, b) => (Math.abs(x(b.day) - px) < Math.abs(x(a.day) - px) ? b : a));
		for (const [k, v] of [["x1", x(best.day)], ["x2", x(best.day)]] as const) hair.setAttribute(k, String(v));
		dot.setAttribute("cx", String(x(best.day)));
		dot.setAttribute("cy", String(y(best.y)));
		for (const el of [hair, dot]) el.setAttribute("visibility", "visible");
		showTip(x(best.day), y(best.y), best.value, best.label);
	};
	svg.addEventListener("pointermove", move);
	svg.addEventListener("pointerdown", move);
	svg.addEventListener("pointerleave", () => {
		for (const el of [hair, dot]) el.setAttribute("visibility", "hidden");
		hideTip();
	});

	const key = (cls: string, text: string) => h("span", null, h("i", { class: `key ${cls}` }), text);
	wrap.append(
		h("div", { class: "legend" }, key("you", "You"), expected.length > 1 ? key("expected", "Where you should be") : null, key("forecast", "Forecast"), games.length ? key("ring", "Full Normal games") : null),
	);
	if (!opts.compact) {
		wrap.append(
			table(["Date", "Score (likely range)"], [
				...t.points.map((p): [string, string] => [`${fmtDate(p.day, false)}${expected.length ? `, expected ${Math.round(expected.find((e) => e.day === p.day)?.y ?? Number.NaN)}` : ""}`, `${Math.round(p.score)} (${Math.round(p.lo)}–${Math.round(p.hi)})`]),
				...fan.slice(1).filter((_, i) => i % 3 === 2).map((f): [string, string] => [`${fmtDate(f.day, false)}, forecast`, `${Math.round(f.mid)} (${Math.round(f.lo)}–${Math.round(f.hi)})`]),
			]),
		);
	}
	return wrap;
}

/** Vertical bars (histograms, per-category values). Each bar is its own hit target. */
export function barChart(bars: { label: string; value: number; text: string }[], opts: { height?: number; yFmt?: (v: number) => string; caption: [string, string] }): HTMLElement {
	const height = opts.height ?? 150;
	if (bars.length === 0 || bars.every((b) => !(b.value > 0))) return h("p", { class: "muted small" }, "No data yet.");
	const { wrap, svg, showTip, hideTip } = frame(height);
	const yFmt = opts.yFmt ?? ((v: number) => String(Math.round(v)));
	const max = Math.max(...bars.map((b) => b.value));
	const ticks = niceTicks(0, max);
	const top = Math.max(max, ticks[ticks.length - 1]);
	const y = (v: number) => PAD.t + (1 - v / top) * (height - PAD.t - PAD.b);
	yAxis(svg, ticks, y, yFmt);
	const slot = (W - PAD.l - PAD.r) / bars.length;
	const bw = Math.max(2, slot - 2); // 2px surface gap between adjacent bars
	const ax = s("g", { class: "axis" });
	const every = Math.ceil(bars.length / 8);
	bars.forEach((b, i) => {
		const bx = PAD.l + i * slot + 1;
		const by = y(Math.max(0, b.value));
		const bh = height - PAD.b - by;
		const r = Math.min(4, bw / 2, bh);
		// Rounded data-end, square at the baseline.
		const path = bh > 0 ? `M${bx},${height - PAD.b}V${by + r}Q${bx},${by} ${bx + r},${by}H${bx + bw - r}Q${bx + bw},${by} ${bx + bw},${by + r}V${height - PAD.b}Z` : "";
		if (path) svg.append(s("path", { d: path, fill: "var(--series-1)" }));
		const hit = s("rect", { x: PAD.l + i * slot, y: PAD.t, width: slot, height: height - PAD.t - PAD.b, fill: "transparent" });
		hit.addEventListener("pointerenter", () => showTip(bx + bw / 2, by, b.text, b.label));
		hit.addEventListener("pointerdown", () => showTip(bx + bw / 2, by, b.text, b.label));
		svg.append(hit);
		if (i % every === 0) ax.append(s("text", { x: bx + bw / 2, y: height - 6, "text-anchor": "middle" }, b.label));
	});
	svg.append(ax);
	svg.addEventListener("pointerleave", hideTip);
	wrap.append(table(opts.caption, bars.map((b) => [b.label, b.text])));
	return wrap;
}

/** Scatter (one series). Nearest dot within reach gets the tooltip. */
export function scatter(points: Point[], opts: { height?: number; xFmt: (v: number) => string; yFmt: (v: number) => string; xTitle: string; yTitle: string; caption: [string, string] }): HTMLElement {
	const height = opts.height ?? 190;
	if (points.length === 0) return h("p", { class: "muted small" }, "No data yet.");
	const { wrap, svg, showTip, hideTip } = frame(height);
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const xt = niceTicks(Math.min(...xs), Math.max(...xs));
	const yt = niceTicks(Math.min(...ys), Math.max(...ys));
	const x0 = Math.min(xt[0], ...xs);
	const x1 = Math.max(xt[xt.length - 1], ...xs) || x0 + 1;
	const y0 = Math.min(yt[0], ...ys);
	const y1 = Math.max(yt[yt.length - 1], ...ys) || y0 + 1;
	const x = (v: number) => PAD.l + ((v - x0) / (x1 - x0 || 1)) * (W - PAD.l - PAD.r);
	const y = (v: number) => PAD.t + (1 - (v - y0) / (y1 - y0 || 1)) * (height - PAD.t - PAD.b);
	yAxis(svg, yt, y, opts.yFmt);
	const ax = s("g", { class: "axis" });
	for (const t of xt) ax.append(s("text", { x: x(t), y: height - 6, "text-anchor": "middle" }, opts.xFmt(t)));
	svg.append(ax);
	for (const p of points) svg.append(s("circle", { cx: x(p.x), cy: y(p.y), r: 4.5, fill: "var(--series-1)", stroke: "var(--bg)", "stroke-width": 2 }));
	const move = (e: PointerEvent) => {
		const r = svg.getBoundingClientRect();
		const px = ((e.clientX - r.left) / r.width) * W;
		const py = ((e.clientY - r.top) / r.height) * height;
		let best = points[0];
		let bd = Infinity;
		for (const p of points) {
			const d = (x(p.x) - px) ** 2 + (y(p.y) - py) ** 2;
			if (d < bd) {
				bd = d;
				best = p;
			}
		}
		if (bd < 30 ** 2) showTip(x(best.x), y(best.y), best.value, best.label);
		else hideTip();
	};
	svg.addEventListener("pointermove", move);
	svg.addEventListener("pointerdown", move);
	svg.addEventListener("pointerleave", hideTip);
	wrap.append(h("div", { class: "chart-caption" }, h("span", null, `↑ ${opts.yTitle}`), h("span", null, `${opts.xTitle} →`)), table(opts.caption, points.map((p) => [p.label, p.value])));
	return wrap;
}
