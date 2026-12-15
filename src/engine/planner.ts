// Turns a skill profile into an explained training session (ADAPTIVE_ENGINE.md §4).
// Every reason quotes the statistic that triggered it.

import { NORMAL } from "../core/generate";
import { allSkills, OP_LABEL, skillLabel } from "../core/skills";
import { fmtPct, fmtSec } from "../core/stats";
import type { Op, PlanComponent, SessionKind, SessionPlan } from "../core/types";
import { type Profile, type SkillProfile, STATUS_LABEL } from "./profile";

export const CALIBRATION_MIN_OBS = 120;

export interface PlanOptions {
	/** Force a session kind (user override). */
	kind?: SessionKind;
	/** Focus mode: a skill key or "op.add" etc. */
	focus?: string;
	/** Recent adaptive plans, newest first, to avoid repeating the same focus forever. */
	recentPlans?: SessionPlan[];
	now?: number;
}

const pctOf = (s: SkillProfile) => `${fmtPct(s.accuracy)} first-try accuracy over the last ${s.windowN} answers`;
const timeOf = (s: SkillProfile) =>
	Number.isFinite(s.speedRatio)
		? `median ${fmtSec(s.medianMs)}, ${s.speedRatio.toFixed(2)}× your usual time for problems of this difficulty`
		: `median ${fmtSec(s.medianMs)}`;

function evidenceFor(s: SkillProfile): { label: string; value: string } {
	return {
		label: s.label,
		value: `${STATUS_LABEL[s.status]} · ${fmtPct(s.accuracy)} acc (n=${s.windowN}) · ${fmtSec(s.medianMs)} median${
			Number.isFinite(s.speedRatio) ? ` · ${s.speedRatio.toFixed(2)}× usual` : ""
		}`,
	};
}

/**
 * Up to n focus skills without heavy overlap: at most one main category and one
 * pattern tag (times table, divisor, …) per operation.
 */
function pickDistinct(xs: SkillProfile[], n: number): SkillProfile[] {
	const out: SkillProfile[] = [];
	for (const s of xs) {
		if (out.length >= n) break;
		if (out.some((o) => o.op === s.op && o.primary === s.primary)) continue;
		out.push(s);
	}
	return out;
}

/** Size of an effect weighted by how much evidence supports it (more answers, more weight, capped). */
const evidence = (effect: number, s: SkillProfile) => effect * Math.sqrt(Math.min(s.windowN, 60));
/**
 * A pattern tag (e.g. "Multiplying by 9") is only worth targeting when it is clearly
 * worse than every main category of its operation; otherwise the main category
 * already explains the weakness and the tag would be redundant.
 */
function specific(s: SkillProfile, measured: SkillProfile[], kind: "slow" | "error"): boolean {
	if (s.primary) return true;
	const prim = measured.filter((m) => m.primary && m.op === s.op);
	if (prim.length === 0) return true;
	if (kind === "slow") return s.speedRatio >= 1.15 * Math.max(...prim.map((m) => m.speedRatio || 0));
	return 1 - s.accuracy >= 1.5 * Math.max(...prim.map((m) => 1 - m.accuracy));
}

const slowPriority = (s: SkillProfile) => evidence(Math.log(s.speedRatio), s);
const errorPriority = (s: SkillProfile) => evidence(1 - s.accuracy, s);

function estimate(p: Profile, durationSec: number): number {
	const per = (Number.isFinite(p.overallMedianMs) ? p.overallMedianMs : 2500) + 500;
	return Math.max(10, Math.round((durationSec * 1000) / per));
}

function normalise(cs: PlanComponent[]): PlanComponent[] {
	const total = cs.reduce((a, c) => a + c.weight, 0);
	return total > 0 ? cs.map((c) => ({ ...c, weight: c.weight / total })) : cs;
}

function spread(keys: string[], total: number, role: PlanComponent["role"]): PlanComponent[] {
	return keys.map((skill) => ({ skill, weight: total / keys.length, role }));
}

function supportComponents(
	p: Profile,
	focus: SkillProfile[],
	now: number,
	shares: { near: number; review: number; mixed: number },
): { cs: PlanComponent[]; reviewCount: number; near: SkillProfile[]; review: SkillProfile[] } {
	const measured = [...p.skills.values()].filter((s) => s.status !== "insufficient");
	const isFocus = new Set(focus.map((f) => f.key));
	const near = measured
		.filter((s) => s.status === "developing" && !isFocus.has(s.key))
		.sort((a, b) => b.accuracy - a.accuracy)
		.slice(0, 2);
	const due = measured
		.filter((s) => s.review && s.review.due <= now && !isFocus.has(s.key))
		.sort((a, b) => a.review!.due - b.review!.due)
		.slice(0, 3);
	// Nothing due: still revisit the strong skill practised least recently.
	const review = due.length
		? due
		: measured
				.filter((s) => s.status === "strong" && !isFocus.has(s.key))
				.sort((a, b) => a.lastPracticed - b.lastPracticed)
				.slice(0, 1);
	const cs: PlanComponent[] = [];
	cs.push(...spread(near.map((s) => s.key), near.length ? shares.near : 0, "near"));
	cs.push(...spread(review.map((s) => s.key), review.length ? shares.review : 0, "review"));
	const leftover = (near.length ? 0 : shares.near) + (review.length ? 0 : shares.review);
	cs.push({ skill: "mixed", weight: shares.mixed + leftover / 2, role: "mixed" });
	return { cs, reviewCount: due.length, near, review };
}

export function planSession(p: Profile, opts: PlanOptions = {}): SessionPlan {
	const now = opts.now ?? Date.now();
	if (opts.focus) return focusPlan(p, opts.focus, now);
	if (opts.kind === "speed") return speedPlan(p, now, true);
	if (opts.kind === "accuracy") return accuracyPlan(p, now, true);
	if (opts.kind === "mixed") return mixedPlan(p, now);

	const measured = [...p.skills.values()].filter((s) => s.status !== "insufficient");
	const primaryMeasured = measured.filter((s) => s.primary).length;
	if (p.totalObs < CALIBRATION_MIN_OBS || primaryMeasured < 4) return calibrationPlan(p, now);

	const inaccurate = measured.filter((s) => s.status === "inaccurate" && specific(s, measured, "error")).sort((a, b) => errorPriority(b) - errorPriority(a));
	const deteriorated = measured.filter((s) => s.trend === "deteriorated");
	const slow = measured.filter((s) => s.status === "slow" && specific(s, measured, "slow")).sort((a, b) => slowPriority(b) - slowPriority(a));
	const developing = measured
		.filter((s) => s.status === "developing")
		.sort((a, b) => a.accuracy - b.accuracy || b.speedRatio - a.speedRatio);

	// Variety guard: if the last two adaptive sessions had the same kind and first
	// focus skill, consolidate with a retention session instead of a third repeat.
	const recent = opts.recentPlans ?? [];
	const repeated =
		recent.length >= 2 &&
		recent[0].kind === recent[1].kind &&
		recent[0].kind !== "retention" &&
		recent[0].components[0]?.skill === recent[1].components[0]?.skill;

	if (!opts.kind && repeated) return retentionPlan(p, now, "repeat");
	if (opts.kind === "retention") return retentionPlan(p, now, "user");
	if (opts.kind === "weakness") return weaknessPlan(p, now, [...deteriorated, ...developing, ...slow, ...inaccurate]);
	if (inaccurate.length) return accuracyPlan(p, now, false);
	if (deteriorated.length) return weaknessPlan(p, now, deteriorated);
	if (slow.length) return speedPlan(p, now, false);
	if (developing.length) return weaknessPlan(p, now, developing);
	return retentionPlan(p, now, "strong");
}

function base(kind: SessionKind, title: string, now: number): SessionPlan {
	return {
		kind,
		title,
		reasons: [],
		evidence: [],
		components: [],
		durationSec: 120,
		questionCount: null,
		estimatedQuestions: 0,
		targetScore: { start: 0.55, end: 0.5 },
		accuracyObjective: 0.9,
		speedObjectiveMs: null,
		includesReview: false,
		goal: "",
		blockedFraction: 0,
		createdAt: now,
	};
}

function calibrationPlan(p: Profile, now: number): SessionPlan {
	const plan = base("calibration", "Calibration game", now);
	const primaries = [...p.skills.values()].filter((s) => s.primary && s.status !== "insufficient").length;
	plan.reasons.push(
		`Only ${p.totalObs} answers are recorded so far, and ${primaries} of the 13 main skill categories have the ${15}+ answers needed before the engine will judge them.`,
		"A Normal game (2–100 add/subtract, 2–12 × 2–100 multiply/divide) samples every operation, which is the fastest way to build a fair profile.",
	);
	plan.components = [{ skill: "mixed", weight: 1, role: "mixed" }];
	plan.estimatedQuestions = estimate(p, 120);
	plan.goal = "Collect enough answers per skill for a reliable profile. Play as you normally would.";
	plan.targetScore = { start: 0.5, end: 0.5 };
	return plan;
}

function weaknessPlan(p: Profile, now: number, candidates: SkillProfile[]): SessionPlan {
	const plan = base("weakness", "Weakness correction", now);
	const focus = pickDistinct(
		candidates.length ? candidates : [...p.skills.values()].sort((a, b) => a.rating - b.rating),
		2,
	);
	for (const s of focus) {
		plan.evidence.push(evidenceFor(s));
		if (s.trend === "deteriorated") plan.reasons.push(`${s.label} has deteriorated: ${s.trendNote}`);
		else plan.reasons.push(`${s.label} is still developing: ${pctOf(s)}, ${timeOf(s)}.`);
	}
	const sup = supportComponents(p, focus, now, { near: 0.15, review: 0.15, mixed: 0.15 });
	plan.components = normalise([...spread(focus.map((s) => s.key), 0.55, "focus"), ...sup.cs]);
	plan.includesReview = sup.review.length > 0;
	plan.targetScore = { start: 0.62, end: 0.45 };
	plan.estimatedQuestions = estimate(p, 120);
	plan.speedObjectiveMs = focus[0] && Number.isFinite(focus[0].medianMs) ? Math.round(focus[0].medianMs * 0.9) : null;
	plan.reasons.push(
		"Starts at a comfortable level and gets harder as the session goes on, aiming for about 80% success on the focus skills (RESEARCH.md A8).",
		`About 55% of questions target ${focus.map((s) => s.label).join(" and ")}; the rest mix near-mastery, review and normal questions so practice stays balanced.`,
	);
	plan.goal = `Raise first-try accuracy on the focus skills to ≥ 90%${
		plan.speedObjectiveMs ? ` with a median under ${fmtSec(plan.speedObjectiveMs)}` : ""
	}.`;
	return plan;
}

function speedPlan(p: Profile, now: number, userChosen: boolean): SessionPlan {
	const plan = base("speed", "Speed development", now);
	const measured = [...p.skills.values()].filter((s) => s.status !== "insufficient");
	let focus = pickDistinct(
		measured.filter((s) => s.status === "slow" && specific(s, measured, "slow")).sort((a, b) => slowPriority(b) - slowPriority(a)),
		2,
	);
	if (focus.length === 0)
		focus = pickDistinct(
			measured.filter((s) => s.accuracy >= 0.9).sort((a, b) => (b.speedRatio || 0) - (a.speedRatio || 0)),
			3,
		);
	for (const s of focus) {
		plan.evidence.push(evidenceFor(s));
		if (s.status === "slow")
			plan.reasons.push(`${s.label} is accurate (${fmtPct(s.accuracy)}) but slow: ${timeOf(s)}.`);
	}
	if (focus.length === 0) {
		plan.reasons.push("Not enough measured skills yet, so this uses easy Normal-range questions for fast recall.");
		plan.components = [{ skill: "mixed", weight: 1, role: "mixed" }];
	} else {
		plan.reasons.push(
			"Accurate-but-slow usually means the answer is still being worked out rather than recalled. Short, fast practice on items you already get right aims to make recall automatic (RESEARCH.md A1).",
		);
		const sup = supportComponents(p, focus, now, { near: 0, review: 0.2, mixed: 0.15 });
		plan.components = normalise([...spread(focus.map((s) => s.key), 0.65, "focus"), ...sup.cs]);
		plan.includesReview = sup.review.length > 0;
		const m = focus[0].medianMs;
		plan.speedObjectiveMs = Number.isFinite(m) ? Math.round(m * 0.85) : null;
	}
	if (userChosen) plan.reasons.unshift("You chose a speed session.");
	plan.durationSec = 90;
	plan.targetScore = { start: 0.72, end: 0.68 };
	plan.accuracyObjective = 0.95;
	plan.estimatedQuestions = estimate(p, 90);
	plan.goal = plan.speedObjectiveMs
		? `Bring the focus median under ${fmtSec(plan.speedObjectiveMs)} while staying ≥ 95% accurate. If errors appear, slow down: speed gained by guessing does not last.`
		: "Answer as fast as you can while staying ≥ 95% accurate.";
	return plan;
}

function accuracyPlan(p: Profile, now: number, userChosen: boolean): SessionPlan {
	const plan = base("accuracy", "Accuracy development", now);
	const measured = [...p.skills.values()].filter((s) => s.status !== "insufficient");
	const byAcc = [...measured].sort((a, b) => errorPriority(b) - errorPriority(a));
	const inaccurate = byAcc.filter((s) => s.status === "inaccurate" && specific(s, measured, "error"));
	// Only skills that actually miss the threshold are focus; otherwise the single least accurate one.
	const focus = pickDistinct(inaccurate.length ? inaccurate : byAcc, inaccurate.length ? 2 : 1);
	for (const s of focus) {
		plan.evidence.push(evidenceFor(s));
		plan.reasons.push(
			s.status === "inaccurate"
				? `${s.label}: ${pctOf(s)}, below the 85% threshold.`
				: `${s.label} has your lowest accuracy (${fmtPct(s.accuracy)}).`,
		);
	}
	if (userChosen) plan.reasons.unshift("You chose an accuracy session.");
	plan.reasons.push(
		"There is no countdown: errors this frequent mean timed practice would mostly rehearse mistakes. It starts with a block of the focus skill, then mixes (RESEARCH.md A6–A7).",
	);
	if (focus.length === 0) {
		plan.components = [{ skill: "mixed", weight: 1, role: "mixed" }];
	} else {
		const sup = supportComponents(p, focus, now, { near: 0.1, review: 0.1, mixed: 0.1 });
		plan.components = normalise([...spread(focus.map((s) => s.key), 0.7, "focus"), ...sup.cs]);
		plan.includesReview = sup.review.length > 0;
	}
	plan.durationSec = null;
	plan.questionCount = 30;
	plan.estimatedQuestions = 30;
	plan.blockedFraction = 0.35;
	plan.targetScore = { start: 0.68, end: 0.55 };
	plan.accuracyObjective = 0.95;
	plan.goal = "Get ≥ 95% right first time. Take the time you need: speed is not measured against you here.";
	return plan;
}

function retentionPlan(p: Profile, now: number, why: "strong" | "repeat" | "user"): SessionPlan {
	const plan = base("retention", "Mixed retention", now);
	const measured = [...p.skills.values()].filter((s) => s.status !== "insufficient");
	const weakest = pickDistinct(
		measured.filter((s) => s.primary).sort((a, b) => a.accuracy - b.accuracy || b.speedRatio - a.speedRatio),
		2,
	);
	const sup = supportComponents(p, weakest, now, { near: 0.15, review: 0.4, mixed: 0.2 });
	plan.components = normalise([...spread(weakest.map((s) => s.key), 0.25, "focus"), ...sup.cs]);
	plan.includesReview = sup.review.length > 0;
	if (why === "strong") plan.reasons.push("No measured skill is below the accuracy or speed thresholds.");
	if (why === "repeat")
		plan.reasons.push(
			"Your last two adaptive sessions had the same focus; a mixed session checks whether those gains hold when problems are interleaved (RESEARCH.md A6).",
		);
	if (why === "user") plan.reasons.push("You chose a retention session.");
	if (sup.reviewCount)
		plan.reasons.push(
			`${sup.reviewCount} mastered skill${sup.reviewCount > 1 ? "s are" : " is"} due for spaced review: ${sup.review
				.map((s) => s.label)
				.join(", ")} (RESEARCH.md A5).`,
		);
	for (const s of [...weakest, ...sup.review]) plan.evidence.push(evidenceFor(s));
	plan.reasons.push("Mixed practice feels harder than blocked practice; a lower in-session score here is expected.");
	plan.targetScore = { start: 0.6, end: 0.5 };
	plan.estimatedQuestions = estimate(p, 120);
	plan.goal = "Keep ≥ 90% accuracy across mixed problem types, including skills you have not practised recently.";
	return plan;
}

function focusPlan(p: Profile, focus: string, now: number): SessionPlan {
	const plan = base("focus", "Focus practice", now);
	let keys: string[];
	if (focus.startsWith("op.")) {
		const op = focus.slice(3) as Op;
		keys = allSkills()
			.filter((s) => s.op === op && s.primary && s.key !== "sub.negative")
			.map((s) => s.key);
		plan.title = `Focus: ${OP_LABEL[op]}`;
	} else {
		keys = [focus];
		plan.title = `Focus: ${skillLabel(focus)}`;
	}
	plan.components = normalise(spread(keys, 1, "focus"));
	for (const k of keys) {
		const s = p.skills.get(k);
		if (s && s.status !== "insufficient") plan.evidence.push(evidenceFor(s));
	}
	plan.reasons.push("You chose this focus. Difficulty adapts to your rating in each skill as you answer.");
	plan.targetScore = { start: 0.62, end: 0.48 };
	plan.estimatedQuestions = estimate(p, 120);
	plan.goal = "Work through the chosen skill at a level that is challenging but mostly correct (~80%).";
	return plan;
}

function mixedPlan(p: Profile, now: number): SessionPlan {
	const plan = base("mixed", "Mixed practice", now);
	const keys = allSkills()
		.filter((s) => s.primary)
		.map((s) => s.key);
	plan.components = normalise([...spread(keys, 0.8, "mixed"), { skill: "mixed", weight: 0.2, role: "mixed" }]);
	plan.reasons.push(
		"All operations and structures, interleaved, with difficulty widening during the session (easier to harder).",
	);
	plan.targetScore = { start: 0.65, end: 0.4 };
	plan.estimatedQuestions = estimate(p, 120);
	plan.goal = "Handle switching between operations and difficulty levels without losing accuracy.";
	return plan;
}

export const BENCHMARK_SETTINGS = { ...NORMAL, durationSec: 120 };
