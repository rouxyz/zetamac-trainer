// Training: the coach's next session with its full explanation, user overrides,
// focus selection, and the skill profile.

import { bucket } from "../../core/buckets";
import { methodFor } from "../../core/methods";
import { allSkills, OP_LABEL, skillLabel } from "../../core/skills";
import { fmtPct, fmtSec } from "../../core/stats";
import type { Op, SessionKind, SessionPlan } from "../../core/types";
import { recommend } from "../../engine/coach";
import { planSession } from "../../engine/planner";
import type { Profile } from "../../engine/profile";
import { chips, h, mount } from "../dom";
import { planConfig, startGame } from "../play";
import { data, nextPlan, store } from "../store";
import { skillTable } from "./common";

const KIND_DESC: Record<SessionKind, string> = {
	calibration: "Builds your profile with a standard game.",
	checkpoint: "A plain Normal game with no help, to see what training has changed.",
	builder: "The problem types worth most to your score, plus problems you missed before, against a pace that follows you.",
	method: "No clock. One problem type, done with a quicker method.",
	weakness: "Targets your weakest skills, easing in then getting harder.",
	speed: "Accurate-but-slow skills, practised fast.",
	accuracy: "Untimed: errors first, speed later.",
	retention: "Strong and weak skills interleaved, with due reviews.",
	focus: "The skill you chose.",
	mixed: "Everything interleaved, difficulty widening.",
};

type Choice = "auto" | "builder" | "method" | "speed" | "accuracy" | "retention" | "mixed";

function planFor(choice: Choice, d: Awaited<ReturnType<typeof data>>): SessionPlan {
	if (choice === "auto") return (store.plan ??= nextPlan(d));
	if (choice === "builder" || choice === "method") return recommend(d.coach, d.profile, { kind: choice });
	return planSession(d.profile, { kind: choice });
}

export async function renderTrain(root: HTMLElement, sub: string | undefined): Promise<void> {
	mount(root, h("h1", null, "Train"), h("p", { class: "muted" }, "Analysing your history…"));
	const d = await data();
	if (sub === "focus") return renderFocus(root, d.profile);
	let choice: Choice = "auto";
	const body = h("div");
	const draw = () => {
		const plan = planFor(choice, d);
		mount(
			body,
			planCard(plan),
			h("h2", null, "Choose a different session"),
			chips<Choice>(
				[
					{ value: "auto", label: "Recommended" },
					{ value: "builder", label: "Score builder" },
					{ value: "method", label: "Method" },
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
	const focus = plan.components.filter((c) => c.role !== "mixed" || c.skill !== "mixed");
	const roleName = { focus: "Focus", near: "Near mastery", review: "Review", mixed: "Mixed", repair: "Problem book", probe: "Not enough data yet" } as const;
	const dl = (k: string, v: string) => h("div", { class: "field" }, h("span", { class: "muted" }, k), h("span", { class: "num", style: "text-align:right" }, v));
	const methods = plan.components.filter((c) => c.role === "focus").map((c) => ({ key: c.skill, m: bucket(c.skill) ? methodFor(c.skill) : null })).filter((x) => x.m);
	const plain = plan.kind === "checkpoint" || plan.kind === "calibration";
	const mixedShare = plan.components.filter((c) => c.skill === "mixed").reduce((a, c) => a + c.weight, 0);
	return h(
		"div",
		null,
		h("div", { class: "card" }, h("h3", null, plan.title), h("p", { class: "muted small" }, KIND_DESC[plan.kind]), h("button", { class: "btn primary big", type: "button", onclick: () => startGame(planConfig(plan)) }, "Start session")),
		h("h2", null, "What the system found"),
		h("ul", { class: "insights" }, plan.reasons.map((r) => h("li", { class: "info" }, r))),
		plan.evidence.length
			? [h("h2", null, "Statistics used"), h("div", { class: "list" }, plan.evidence.map((e) => h("div", null, h("div", null, e.label), h("div", { class: "small muted" }, e.value))))]
			: null,
		h("h2", null, "Session"),
		dl("Length", plan.durationSec !== null ? `${plan.durationSec} s (≈ ${plan.estimatedQuestions} questions)` : `${plan.questionCount} questions, untimed`),
		dl("Difficulty", plan.kind === "builder" || plan.kind === "method" ? "easier → harder" : plain ? "real game" : describeTarget(plan)),
		plain ? null : dl("Accuracy objective", fmtPct(plan.accuracyObjective)),
		plain ? null : dl("Speed objective", plan.paceFactor !== undefined ? "beat the pace bar on 2 in 3" : plan.speedObjectiveMs ? `median ≤ ${fmtSec(plan.speedObjectiveMs)}` : "–"),
		plain ? null : dl(plan.repair ? "Problems from your book" : "Includes review of mastered skills", plan.repair ? String(plan.repair.length) : plan.includesReview ? "Yes" : "No"),
		h("h2", null, "Question mix"),
		h(
			"div",
			{ class: "list" },
			focus
				.filter((c) => c.skill !== "mixed")
				.map((c) => h("div", { class: "spread" }, h("span", null, `${skillName(c.skill)}`, h("span", { class: "small muted" }, ` · ${roleName[c.role]}`)), h("span", { class: "num muted" }, fmtPct(c.weight)))),
			mixedShare > 0 ? h("div", { class: "spread" }, h("span", null, "Normal-mode questions"), h("span", { class: "num muted" }, fmtPct(mixedShare))) : null,
		),
		methods.length
			? [
					h("h2", null, "Quick methods for this session"),
					h("div", { class: "list" }, methods.map(({ key, m }) => h("div", null, h("div", null, skillName(key)), h("div", { class: "small muted" }, m!.how), h("div", { class: "small num" }, m!.example)))),
				]
			: null,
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
	return key === "deck" ? "× and ÷ problems you missed or were slow on" : (bucket(key)?.label ?? skillLabel(key));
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
			`${p.totalObs} answers analysed. Accuracy and median use your last 60 answers per skill. "Speed" compares your median with your usual time for problems of the same difficulty (1.00× = typical). Skills need 15+ answers before they are assessed. A typo you put right at once counts as right.`,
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
