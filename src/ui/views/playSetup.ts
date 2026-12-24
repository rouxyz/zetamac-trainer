// Play: Zetamac-style configuration (presets, operations, ranges, duration)
// plus the other training modes.

import { NORMAL, PRESETS, validateSettings } from "../../core/generate";
import type { GameSettings, Range } from "../../core/types";
import { BENCHMARK_SETTINGS, planSession } from "../../engine/planner";
import { buildProfile } from "../../engine/profile";
import { chips, h, mount } from "../dom";
import { planConfig, standardConfig, startGame } from "../play";
import { saveSettings, store } from "../store";
import { sameSettings, settingsLabel } from "./common";

const DURATIONS = [30, 60, 120, 180];

export function renderPlay(root: HTMLElement): void {
	const s: GameSettings = structuredClone(store.settings.game);
	const err = h("p", { class: "small err" });
	const startBtn = h("button", { class: "btn primary big", type: "button" }, "Start");
	const labelEl = h("p", { class: "muted small", style: "text-align:center;margin-top:8px" });

	const commit = () => {
		const e = validateSettings(s);
		err.textContent = e ?? "";
		startBtn.disabled = e !== null;
		labelEl.textContent = settingsLabel(s);
		if (!e) {
			store.settings.game = structuredClone(s);
			store.settings.presetId = PRESETS.find((p) => sameSettings(p.settings, s))?.id ?? null;
			void saveSettings();
		}
	};
	startBtn.addEventListener("click", () => {
		if (validateSettings(s)) return;
		startGame(standardConfig(structuredClone(s), settingsLabel(s)));
	});

	const presetRow = h("div");
	const durRow = h("div");
	const opsBox = h("div");
	const rangeBox = h("div");
	const customDur = h("input", {
		type: "number",
		inputmode: "numeric",
		min: "5",
		max: "3600",
		value: String(s.durationSec),
		"aria-label": "Custom duration in seconds",
		onchange: (e: Event) => {
			s.durationSec = Number((e.target as HTMLInputElement).value);
			redraw();
		},
	});

	const redraw = () => {
		const current = PRESETS.find((p) => sameSettings(p.settings, s))?.id ?? "custom";
		mount(
			presetRow,
			chips(
				[...PRESETS.map((p) => ({ value: p.id, label: p.name })), ...(current === "custom" ? [{ value: "custom", label: "Custom" }] : [])],
				current,
				(id) => {
					const p = PRESETS.find((p) => p.id === id);
					if (p) Object.assign(s, structuredClone({ ...p.settings, durationSec: s.durationSec }));
					redraw();
				},
			),
		);
		mount(
			durRow,
			chips(
				DURATIONS.map((d) => ({ value: d, label: `${d} s` })),
				DURATIONS.includes(s.durationSec) ? s.durationSec : -1,
				(d) => {
					s.durationSec = d;
					customDur.value = String(d);
					redraw();
				},
			),
			h("div", { class: "field" }, h("span", null, "Custom duration (s)"), customDur),
		);
		mount(
			opsBox,
			(["add", "sub", "mul", "div"] as const).map((op) =>
				h(
					"label",
					{ class: "field" },
					h("span", null, { add: "Addition", sub: "Subtraction", mul: "Multiplication", div: "Division" }[op]),
					h("input", {
						type: "checkbox",
						class: "switch",
						checked: s.ops[op],
						onchange: (e: Event) => {
							s.ops[op] = (e.target as HTMLInputElement).checked;
							redraw();
						},
					}),
				),
			),
			h(
				"label",
				{ class: "field" },
				h("span", null, "Allow negative answers (subtraction)"),
				h("input", {
					type: "checkbox",
					class: "switch",
					checked: s.negatives,
					onchange: (e: Event) => {
						s.negatives = (e.target as HTMLInputElement).checked;
						redraw();
					},
				}),
			),
		);
		mount(
			rangeBox,
			rangeField("Addition", s.addA, s.addB, redraw),
			h("p", { class: "small muted" }, "Subtraction uses addition problems in reverse."),
			rangeField("Multiplication", s.mulA, s.mulB, redraw),
			h("p", { class: "small muted" }, "Division uses multiplication problems in reverse."),
		);
		commit();
	};

	mount(
		root,
		h("h1", null, "Play"),
		startBtn,
		labelEl,
		err,
		h("h2", null, "Preset"),
		presetRow,
		h("h2", null, "Duration"),
		durRow,
		h("h2", null, "Operations"),
		opsBox,
		h("h2", null, "Number ranges"),
		rangeBox,
		h(
			"button",
			{
				class: "link small",
				type: "button",
				style: "margin-top:10px",
				onclick: () => {
					Object.assign(s, structuredClone(NORMAL));
					customDur.value = "120";
					redraw();
				},
			},
			"Reset to Normal",
		),
		h("h2", null, "Other modes"),
		modeList(),
	);
	redraw();
}

function rangeField(name: string, a: Range, b: Range, onChange: () => void): HTMLElement {
	const num = (r: Range, k: "min" | "max", label: string) =>
		h("input", {
			type: "number",
			inputmode: "numeric",
			value: String(r[k]),
			"aria-label": label,
			onchange: (e: Event) => {
				r[k] = Math.trunc(Number((e.target as HTMLInputElement).value));
				onChange();
			},
		});
	return h(
		"div",
		null,
		h(
			"div",
			{ class: "field" },
			h("span", null, name),
			h(
				"div",
				{ class: "range-pair" },
				h("span", { class: "small muted" }, "("),
				num(a, "min", `${name} first min`),
				h("span", { class: "small muted" }, "–"),
				num(a, "max", `${name} first max`),
				h("span", { class: "small muted" }, ")"),
			),
		),
		h(
			"div",
			{ class: "field" },
			h("span", { class: "muted" }, name === "Addition" ? "+" : "×"),
			h(
				"div",
				{ class: "range-pair" },
				h("span", { class: "small muted" }, "("),
				num(b, "min", `${name} second min`),
				h("span", { class: "small muted" }, "–"),
				num(b, "max", `${name} second max`),
				h("span", { class: "small muted" }, ")"),
			),
		),
	);
}

function modeList(): HTMLElement {
	// Profile is needed for planned modes; fall back to an empty profile if not loaded yet.
	const profile = () => store.profile ?? buildProfile([], []);
	const item = (title: string, desc: string, onTap: () => void) =>
		h(
			"button",
			{ class: "item", type: "button", onclick: onTap },
			h("div", null, h("div", null, title), h("div", { class: "small muted" }, desc)),
			h("span", { class: "muted" }, "›"),
		);
	return h(
		"div",
		null,
		item("Benchmark", "Fixed rules: Normal ranges, 120 s. Comparable over time.", () =>
			startGame(standardConfig(BENCHMARK_SETTINGS, "Benchmark · Normal 120 s", "benchmark")),
		),
		item("Coach", "The next session your history calls for, with reasons.", () => {
			location.hash = "#/train";
		}),
		item("Speed", "Fast recall of problems you already get right (90 s).", () =>
			startGame(planConfig(planSession(profile(), { kind: "speed" }), "speed")),
		),
		item("Accuracy", "30 untimed questions on your least accurate skills.", () =>
			startGame(planConfig(planSession(profile(), { kind: "accuracy" }), "accuracy")),
		),
		item("Mixed", "All operations, interleaved, difficulty widening (120 s).", () =>
			startGame(planConfig(planSession(profile(), { kind: "mixed" }), "mixed")),
		),
		item("Focus", "Pick one operation or skill to drill.", () => {
			location.hash = "#/train/focus";
		}),
	);
}
