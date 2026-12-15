// Adaptive training: the recommended session with its full explanation, user
// overrides, focus selection, and the skill profile it was derived from.

import { allSkills, OP_LABEL } from "../../core/skills";
import { fmtPct, fmtSec } from "../../core/stats";
import type { Op, SessionKind, SessionPlan } from "../../core/types";
import { planSession } from "../../engine/planner";
import type { Profile } from "../../engine/profile";
import { chips, h, mount } from "../dom";
import { planConfig, startGame } from "../play";
import { data, recentPlans, store } from "../store";
import { skillTable } from "./common";

const KIND_DESC: Record<SessionKind, string> = {
	calibration: "Builds your profile with a standard game.",
	weakness: "Weakness correction: targets your weakest skills, easing in then getting harder.",
	speed: "Speed development: accurate-but-slow skills, practised fast.",
	accuracy: "Accuracy development: untimed, errors first, speed later.",
	retention: "Mixed retention: strong and weak skills interleaved, with due reviews.",
	focus: "Focus: the skill you chose.",
	mixed: "Mixed: everything interleaved, difficulty widening.",
};

type Choice = "auto" | SessionKind;

export async function renderTrain(root: HTMLElement, sub: string | undefined): Promise<void> {
	mount(root, h("h1", null, "Train"), h("p", { class: "muted" }, "Analysing your history…"));
	const d = await data();
	if (sub === "focus") return renderFocus(root, d.profile);
	let choice: Choice = "auto";
	const body = h("div");
	const draw = () => {
		const plan =
			choice === "auto"
				? (store.plan ?? planSession(d.profile, { recentPlans: recentPlans(d.sessions) }))
				: planSession(d.profile, { kind: choice });
		if (choice === "auto") store.plan = plan;
		mount(
			body,
			planCard(plan),
			h("h2", null, "Choose a different session"),
			chips<Choice>(
				[
					{ value: "auto", label: "Recommended" },
					{ value: "weakness", label: "Weakness" },
					{ value: "speed", label: "Speed" },
					{ value: "accuracy", label: "Accuracy" },
					{ value: "retention", label: "Retention" },
					{ value: "mixed", label: "Mixed" },
				],
				choice,
				(c) => {
					choice = c;
					draw();
				},
			),
			h("p", { style: "margin-top:10px" }, h("a", { href: "#/train/focus", class: "link small" }, "Or pick a focus skill →")),
			profileSection(d.profile),
		);
	};
	mount(root, h("h1", null, "Train"), body);
	draw();
}

function planCard(plan: SessionPlan): HTMLElement {
	const mode = plan.kind === "calibration" ? "standard" : plan.kind === "focus" ? "focus" : plan.kind === "speed" || plan.kind === "accuracy" || plan.kind === "mixed" ? plan.kind : "adaptive";
	const focus = plan.components.filter((c) => c.role !== "mixed" || c.skill !== "mixed");
	const roleName = { focus: "Focus", near: "Near mastery", review: "Review", mixed: "Mixed" } as const;
	const dl = (k: string, v: string) => h("div", { class: "field" }, h("span", { class: "muted" }, k), h("span", { class: "num", style: "text-align:right" }, v));
	const mixedShare = plan.components.filter((c) => c.skill === "mixed").reduce((a, c) => a + c.weight, 0);
	return h(
		"div",
		null,
		h("div", { class: "card" }, h("h3", null, plan.title), h("p", { class: "muted small" }, KIND_DESC[plan.kind]), h("button", { class: "btn primary big", type: "button", onclick: () => startGame(planConfig(plan, mode)) }, "Start session")),
		h("h2", null, "What the system found"),
		h("ul", { class: "insights" }, plan.reasons.map((r) => h("li", { class: "info" }, r))),
		plan.evidence.length
			? [h("h2", null, "Statistics used"), h("div", { class: "list" }, plan.evidence.map((e) => h("div", null, h("div", null, e.label), h("div", { class: "small muted" }, e.value))))]
			: null,
		h("h2", null, "Session"),
		dl("Length", plan.durationSec !== null ? `${plan.durationSec} s (≈ ${plan.estimatedQuestions} questions)` : `${plan.questionCount} questions, untimed`),
		dl("Difficulty", describeTarget(plan)),
		dl("Accuracy objective", fmtPct(plan.accuracyObjective)),
		dl("Speed objective", plan.speedObjectiveMs ? `median ≤ ${fmtSec(plan.speedObjectiveMs)}` : "–"),
		dl("Includes review of mastered skills", plan.includesReview ? "Yes" : "No"),
		h("h2", null, "Question mix"),
		h(
			"div",
			{ class: "list" },
			focus
				.filter((c) => c.skill !== "mixed")
				.map((c) => h("div", { class: "spread" }, h("span", null, `${skillName(c.skill)}`, h("span", { class: "small muted" }, ` · ${roleName[c.role]}`)), h("span", { class: "num muted" }, fmtPct(c.weight)))),
			mixedShare > 0 ? h("div", { class: "spread" }, h("span", null, "Normal-mode questions"), h("span", { class: "num muted" }, fmtPct(mixedShare))) : null,
		),
		h("h2", null, "Goal"),
		h("p", null, plan.goal),
	);
}

function describeTarget(plan: SessionPlan): string {
	const { start, end } = plan.targetScore;
	const word = (e: number) => (e >= 0.68 ? "easy" : e >= 0.58 ? "comfortable" : e >= 0.48 ? "challenging" : "hard");
	return word(start) === word(end) ? `${word(start)} throughout` : `${word(start)} → ${word(end)}`;
}

function skillName(key: string): string {
	return allSkills().find((s) => s.key === key)?.label ?? key;
}

function profileSection(p: Profile): HTMLElement[] {
	const skills = [...p.skills.values()];
	const primary = skills.filter((s) => s.primary);
	const families = skills.filter((s) => !s.primary && s.n > 0).sort((a, b) => b.n - a.n);
	return [
		h("h2", null, "Skill profile"),
		h(
			"p",
			{ class: "small muted" },
			`${p.totalObs} answers analysed. Accuracy and median use your last 60 answers per skill. "Speed" compares your median with your usual time for problems of the same difficulty (1.00× = typical). Skills need 15+ answers before they are assessed.`,
		),
		skillTable(primary),
		families.length ? h("details", { style: "margin-top:12px" }, h("summary", null, `Times tables, divisors and other patterns (${families.length})`), skillTable(families)) : h("span"),
	];
}

function renderFocus(root: HTMLElement, p: Profile): void {
	const start = (focus: string) => startGame(planConfig(planSession(p, { focus }), "focus"));
	const ops: Op[] = ["add", "sub", "mul", "div"];
	const groups = ops.map((op) => {
		const skills = allSkills().filter((s) => s.op === op);
		return h(
			"div",
			null,
			h("h2", null, OP_LABEL[op]),
			h("button", { class: "item", type: "button", onclick: () => start(`op.${op}`) }, h("span", null, `All ${OP_LABEL[op].toLowerCase()}`), h("span", { class: "muted" }, "›")),
			skills.map((s) => {
				const sp = p.skills.get(s.key)!;
				return h(
					"button",
					{ class: "item", type: "button", onclick: () => start(s.key) },
					h("span", null, s.label),
					h("span", { class: "small muted num" }, sp.n ? `${fmtPct(sp.accuracy)} · ${fmtSec(sp.medianMs)}` : "no data", " ›"),
				);
			}),
		);
	});
	mount(root, h("h1", null, "Focus"), h("p", { class: "muted small" }, "Tap a skill to start a 2-minute session on it. Difficulty adapts as you answer."), h("p", null, h("a", { href: "#/train", class: "link small" }, "← Back to recommendation")), groups);
}
