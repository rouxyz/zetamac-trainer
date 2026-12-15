// In-session question selection for adaptive sessions. Picks a plan component
// by weight, then a question in that skill whose difficulty puts the expected
// SRT score near the session's (ramping) target. Ratings update after each
// answer, so difficulty adapts within the session too.

import { NORMAL, type Rng, skillQuestion, standardQuestion } from "../core/generate";
import { clamp } from "../core/stats";
import type { Question, QuestionRecord, SessionPlan } from "../core/types";
import type { Profile } from "./profile";
import { marginFor, type Rating, srtScore, updateRating } from "./rating";

export class Sampler {
	private ratings = new Map<string, Rating>();
	private recent: string[] = [];
	private recentSkills: string[] = [];
	readonly plan: SessionPlan;
	private profile: Profile;
	private rng: Rng;

	constructor(plan: SessionPlan, profile: Profile, rng: Rng) {
		this.plan = plan;
		this.profile = profile;
		this.rng = rng;
	}

	private rating(skill: string): Rating {
		let r = this.ratings.get(skill);
		if (!r) {
			const s = this.profile.skills.get(skill);
			// Keep in-session K factors lively even for well-measured skills.
			r = { value: s?.rating ?? this.profile.globalRating, n: Math.min(s?.n ?? 0, 30) };
			this.ratings.set(skill, r);
		}
		return r;
	}

	/** Expected-score target for question `index`, ramping from start to end. */
	target(index: number): number {
		const f = clamp(index / Math.max(1, this.plan.estimatedQuestions - 1), 0, 1);
		return this.plan.targetScore.start + (this.plan.targetScore.end - this.plan.targetScore.start) * f;
	}

	private chooseComponent(index: number): string {
		const f = index / Math.max(1, this.plan.estimatedQuestions);
		let cs = this.plan.components;
		if (f < this.plan.blockedFraction) {
			const focus = cs.filter((c) => c.role === "focus");
			if (focus.length) cs = focus;
		}
		// Avoid the same skill three times in a row when there is a choice.
		const [a, b] = this.recentSkills.slice(-2);
		if (cs.length > 1 && a && a === b && f >= this.plan.blockedFraction) {
			const others = cs.filter((c) => c.skill !== a);
			if (others.length) cs = others;
		}
		const total = cs.reduce((s, c) => s + c.weight, 0);
		let x = this.rng() * total;
		for (const c of cs) {
			x -= c.weight;
			if (x <= 0) return c.skill;
		}
		return cs[cs.length - 1].skill;
	}

	next(index: number): Question {
		const skill = this.chooseComponent(index);
		let q: Question | null = null;
		if (skill !== "mixed") {
			const r = this.rating(skill);
			const want = r.value - marginFor(this.target(index));
			q = skillQuestion(skill, want, this.rng, new Set(this.recent));
		}
		if (!q) q = standardQuestion(NORMAL, this.rng);
		this.recent.push(q.text);
		if (this.recent.length > 8) this.recent.shift();
		this.recentSkills.push(skill);
		if (this.recentSkills.length > 4) this.recentSkills.shift();
		return q;
	}

	/** Feed back an answered question so in-session difficulty adapts. */
	observe(r: QuestionRecord): void {
		const score = r.reliable && r.rtMs !== null ? srtScore(r.firstTryCorrect, r.rtMs) : r.firstTryCorrect ? 0.1 : -0.1;
		for (const key of r.skills) {
			if (!this.ratings.has(key) && !this.plan.components.some((c) => c.skill === key)) continue;
			this.ratings.set(key, updateRating(this.rating(key), r.difficulty, score));
		}
	}
}
