// How each theme shows a score: a sum in pen, a paper tape, a soroban, plates on a
// scoreboard, a typed slip. The look is in skins/; the numbers are always real.

import { h, s } from "./dom";
import type { SkinId } from "./skins";

export interface Standing {
	/** Finished games of one kind, oldest first. */
	scores: number[];
	last: number | null;
	best: number | null;
	/** Median of the last ten. */
	typical: number | null;
	streak: number;
}

const digits = (n: number) => String(Math.max(0, Math.round(n)));

/** A number with an element for each digit, so that a theme can put each on a plate or in a square. */
export function bigNumber(n: number, cls = "hero"): HTMLElement {
	return h("div", { class: cls }, [...digits(n)].map((d) => h("span", { class: "digit" }, d)));
}

export function readout(skin: SkinId, st: Standing): HTMLElement {
	const el = { classic: board, squared: sum, adding: tape, soroban: abacus, scoreboard: board, carbon: slip }[skin](st);
	// One sentence for screen readers, in place of the drawing.
	el.setAttribute("role", "img");
	el.setAttribute("aria-label", st.last === null ? "No score yet." : `Last score ${st.last}. Best ${st.best}. Usually ${Math.round(st.typical!)}. ${streakText(st.streak)}.`);
	return el;
}

const streakText = (n: number) => (n === 1 ? "1 day in a row" : `${n} days in a row`);

/** Squared paper: a column sum. How far the last score was from the best, or how far it beat the one before. */
function sum(st: Standing): HTMLElement {
	const last = st.last ?? 0;
	const earlier = st.scores.slice(0, -1);
	const before = earlier.length ? Math.max(...earlier) : null;
	const width = Math.max(2, digits(st.best ?? 0).length);
	const row = (n: number | null, sign: string | null, note: string, ...cls: string[]) =>
		h(
			"div",
			{ class: ["sum-row", ...cls].join(" ") },
			sign === null ? null : h("span", { class: "sum-sign" }, sign),
			// Without a score, boxes to fill in, as in "5 + □ = 12".
			n === null ? Array.from({ length: width }, () => h("span", { class: "digit sum-box" })) : [...digits(n).padStart(width, " ")].map((d) => h("span", { class: "digit" }, d)),
			h("span", { class: "sum-note" }, note),
			cls.includes("right") ? s("svg", { class: "sum-tick", viewBox: "0 0 32 32" }, s("path", { d: "M4,18C8,20 11,23 13,28C16,17 22,9 30,4" })) : null,
		);
	const rows = () => {
		if (st.last === null) return [row(null, null, "no score yet")];
		if (before === null) return [row(last, null, "your first score")];
		if (last > before) return [row(last, "", "a new best"), row(before, "−", "best before"), row(last - before, "", "better", "sum-answer", "right")];
		return [row(before, "", "your best"), row(last, "−", "last game"), last === before ? row(0, "", "level", "sum-answer", "right") : row(before - last, "", "to catch up", "sum-answer")];
	};
	return h("div", { class: width > 2 ? "readout sum sum-wide" : "readout sum", style: `--n:${width + 1}` }, rows());
}

/** Adding machine: the tape with the last few scores, newest at the slot and the best in red as the total. */
function tape(st: Standing): HTMLElement {
	const { last, best } = st;
	const row = (label: string, n: number, sign = "", cls = "") => h("div", { class: `tape-row ${cls}` }, h("span", null, label), h("span", null, String(n)), h("span", null, sign));
	const isBest = last !== null && last === best && last > 0;
	return h(
		"div",
		{ class: "readout tape" },
		h("div", { class: "tape-slot" }),
		h(
			"div",
			{ class: "tape-paper" },
			st.scores.slice(isBest ? -5 : -4, -1).map((n) => row("", n)),
			isBest ? row("last game, your best", last, "*", "tape-last tape-total") : row(last === null ? "no games yet" : "last", last ?? 0, "", "tape-last"),
			isBest || best === null ? null : row("best so far", best, "*", "tape-total"),
		),
	);
}

/** Soroban: the last score set in beads, and in figures for those who do not read it. */
function abacus(st: Standing): HTMLElement {
	const note = (n: number, label: string, cls = "") => h("span", { class: cls }, h("b", null, digits(n)), ` ${label}`);
	return h(
		"div",
		{ class: "readout abacus" },
		soroban(st.last ?? 0),
		h("div", { class: "abacus-notes" }, st.last === null ? "No score yet" : [note(st.last, "last", "abacus-last"), note(st.best!, "best"), note(st.typical!, "usual")]),
	);
}

/** A number in beads, ones on the last rod. A bead counts when it is against the beam: five above it, one each below. */
export function soroban(n: number, rods = 7): SVGSVGElement {
	const ds = [...digits(n).padStart(rods, "0")];
	const [gap, bead, rim, beam, slide] = [46, 21, 11, 9, 20];
	const step = bead + 1; // beads that touch still show a little of the rod between them
	const bar = rim + bead + slide;
	const low = bar + beam;
	const [W, H] = [ds.length * gap + 2 * rim, low + 3 * step + bead + slide + rim];
	const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });
	svg.append(s("rect", { class: "ab-frame", width: W, height: H, rx: 4 }), s("rect", { class: "ab-floor", x: rim, y: rim, width: W - 2 * rim, height: H - 2 * rim }));
	const beadAt = (x: number, y: number, on: boolean) => {
		// Two cones, base to base, with a blunt edge between. A side of it runs from a to b on the flat end and from c to d on the edge.
		const [top, edge, under, end] = [y, y + 9, y + 12, y + bead];
		const side = (a: number, b: number, c: number, d: number) => `M${x + a},${top}H${x + b}L${x + d},${edge}V${under}L${x + b},${end}H${x + a}L${x + c},${under}V${edge}Z`;
		return s(
			"g",
			{ class: on ? "ab-bead on" : "ab-bead" },
			s("path", { class: "ab-edge", d: side(-7, 7, -21, 21) }),
			s("path", { class: "ab-up", d: `M${x - 7},${top}H${x + 7}L${x + 21},${edge}H${x - 21}Z` }),
			s("path", { class: "ab-down", d: `M${x - 21},${under}H${x + 21}L${x + 7},${end}H${x - 7}Z` }),
			s("path", { class: "ab-light", d: side(-4, -1, -13, -5) }),
			s("path", { class: "ab-shade", d: side(3, 7, 9, 21) }),
		);
	};
	ds.forEach((d, i) => {
		const x = rim + gap * (i + 0.5);
		const v = Number(d);
		svg.append(s("line", { class: "ab-rod", x1: x, x2: x, y1: rim, y2: H - rim }));
		svg.append(beadAt(x, v >= 5 ? bar - bead : rim, v >= 5));
		for (let b = 0; b < 4; b++) svg.append(beadAt(x, low + b * step + (b < v % 5 ? 0 : slide), b < v % 5));
	});
	svg.append(s("rect", { class: "ab-beam", x: rim, y: bar, width: W - 2 * rim, height: beam }));
	// Ones, thousands, millions
	for (let i = ds.length - 1; i >= 0; i -= 3) svg.append(s("circle", { class: "ab-dot", cx: rim + gap * (i + 0.5), cy: bar + beam / 2, r: 2 }));
	return svg;
}

/** Scoreboard: painted labels, a hook for every place, and a plate for each digit. Nothing hangs there before the first score. */
function board(st: Standing): HTMLElement {
	const item = (label: string, n: number | null, cls = "") => h("div", { class: `board-item ${cls}` }, h("div", { class: "board-label" }, label), n === null ? h("div", { class: "plates" }) : bigNumber(n, "plates"));
	return h(
		"div",
		{ class: "readout board" },
		item("Last score", st.last, "board-main"),
		h("div", { class: "board-rest" }, item("Best", st.best), item("Usual", st.typical), item("Days in a row", st.streak, "board-days")),
	);
}

/** Carbon copy: the same typed on a slip, with its copies underneath. Slips in a pad are numbered: this is the number of the game. */
function slip(st: Standing): HTMLElement {
	const row = (label: string, value: string | HTMLElement, cls = "") => h("div", { class: `slip-row ${cls}` }, h("span", null, label), h("i", null), typeof value === "string" ? h("span", null, value) : value);
	return h(
		"div",
		{ class: "readout slip" },
		h(
			"div",
			{ class: "slip-paper" },
			st.scores.length ? h("div", { class: "slip-no" }, `Game ${st.scores.length}`) : null,
			st.last === null ? row("Last score", "none yet") : row("Last score", bigNumber(st.last, "slip-big"), "slip-main"),
			row("Best so far", st.best === null ? "none yet" : String(st.best)),
			row("Usual score", st.typical === null ? "none yet" : String(Math.round(st.typical))),
			row("Days in a row", String(st.streak)),
		),
	);
}
