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

/** Squared paper: how far the last score was from the best, worked out as a column sum. */
function sum(st: Standing): HTMLElement {
	const [last, best] = [st.last ?? 0, st.best ?? 0];
	const width = Math.max(2, digits(best).length);
	const row = (n: number, sign: string, note: string, cls = "") =>
		h("div", { class: `sum-row ${cls}` }, h("span", { class: "sum-sign" }, sign), [...digits(n).padStart(width, " ")].map((d) => h("span", { class: "digit" }, d)), h("span", { class: "sum-note" }, note));
	return h(
		"div",
		{ class: "readout sum" },
		st.last === null || last === best
			? [row(best, "", st.last === null ? "nothing here yet" : "last game, your best"), row(Math.round(st.typical ?? 0), "", "usual score")]
			: [row(best, "", "your best"), row(last, "−", "last game", "sum-line"), row(best - last, "", "to find", "sum-answer")],
	);
}

/** Adding machine: the tape with the last few scores, newest at the slot. */
function tape(st: Standing): HTMLElement {
	const earlier = st.scores.slice(-4, -1);
	return h(
		"div",
		{ class: "readout tape" },
		h(
			"div",
			{ class: "tape-paper" },
			earlier.map((n) => h("div", { class: "tape-row" }, h("span", null, ""), h("span", null, String(n)))),
			h("div", { class: "tape-row tape-last" }, h("span", null, "last"), h("span", null, String(st.last ?? 0))),
			h("div", { class: "tape-row tape-total" }, h("span", null, "best so far"), h("span", null, `${st.best ?? 0} *`)),
		),
		h("div", { class: "tape-slot" }),
	);
}

/** Soroban: the last score set in beads. The bead above the bar is five, those below are one each. */
function abacus(st: Standing): HTMLElement {
	return h(
		"div",
		{ class: "readout abacus" },
		soroban(st.last ?? 0),
		h("div", { class: "abacus-notes" }, h("span", null, h("b", null, String(st.last ?? 0)), " last"), h("span", null, h("b", null, String(st.best ?? 0)), " best"), h("span", null, h("b", null, String(Math.round(st.typical ?? 0))), " usual")),
	);
}

export function soroban(n: number, rods = 7): SVGSVGElement {
	const [gap, bead, rim] = [46, 20, 11];
	const W = rods * gap + 2 * rim;
	const top = rim;
	const bar = top + 2 * bead + 7; // the beam between fives and ones
	const low = bar + 9;
	const H = low + 5 * bead + 5 + rim;
	const ds = digits(n).padStart(rods, "0").slice(-rods);
	const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });
	svg.append(s("rect", { class: "ab-frame", x: rim / 2, y: rim / 2, width: W - rim, height: H - rim, rx: 3 }));
	const beadAt = (x: number, y: number, on: boolean) => {
		const [w, m] = [20, bead / 2];
		const half = (dir: 1 | -1) => `M${x - w},${y + m}L${x - 8},${y + m - dir * (m - 0.8)}H${x + 8}L${x + w},${y + m}Z`;
		return s("g", { class: on ? "ab-bead on" : "ab-bead" }, s("path", { class: "ab-up", d: half(1) }), s("path", { class: "ab-down", d: half(-1) }));
	};
	[...ds].forEach((d, i) => {
		const x = rim + gap * (i + 0.5);
		svg.append(s("line", { class: "ab-rod", x1: x, x2: x, y1: top, y2: H - rim }));
		const v = Number(d);
		const five = v >= 5;
		svg.append(beadAt(x, five ? bar - bead - 1 : top + 2, five));
		for (let b = 0; b < 4; b++) {
			const up = b < v % 5;
			svg.append(beadAt(x, up ? low + 1 + b * bead : low + 3 + (b + 1) * bead, up));
		}
	});
	svg.append(s("rect", { class: "ab-beam", x: rim, y: bar, width: W - 2 * rim, height: 9 }));
	for (let i = rods - 1; i >= 0; i -= 3) svg.append(s("circle", { class: "ab-dot", cx: rim + gap * (i + 0.5), cy: bar + 4.5, r: 2 }));
	return svg;
}

/** Scoreboard: painted labels, and a plate for each digit. */
function board(st: Standing): HTMLElement {
	const row = (label: string, n: number, cls = "") => h("div", { class: `board-row ${cls}` }, h("span", null, label), bigNumber(n, "plates"));
	return h("div", { class: "readout board" }, row("Last score", st.last ?? 0, "board-main"), row("Best", st.best ?? 0), row("Usual", st.typical ?? 0));
}

/** Carbon copy: the same typed on a slip, with its copies underneath. */
function slip(st: Standing): HTMLElement {
	const row = (label: string, value: string, cls = "") => h("div", { class: `slip-row ${cls}` }, h("span", null, label), h("i", null), h("span", null, value));
	return h(
		"div",
		{ class: "readout slip" },
		h("div", { class: "slip-paper" }, row("Last score", String(st.last ?? 0), "slip-main"), row("Best so far", String(st.best ?? 0)), row("Usual score", String(Math.round(st.typical ?? 0))), row("Days in a row", String(st.streak))),
	);
}
