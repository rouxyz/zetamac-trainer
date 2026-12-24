// In-session question selection. Two kinds of component:
//
// - problem types and the problem book (coach sessions): drawn from Normal-range
//   problems, easier ones first; anything missed or slow is asked again a few
//   questions later; the pace target follows the user so about two in three are beaten.
// - skill tags (sessions the user picks): the question whose difficulty puts the
//   expected score near the session's target, with ratings updated as they answer.

import { bucketOf, bucketQuestion, isBucket } from "../core/buckets";
import { NORMAL, type Rng, skillQuestion, standardQuestion } from "../core/generate";
import { firstStep } from "../core/methods";
import { makeQuestion } from "../core/skills";
import { clamp } from "../core/stats";
import type { Question, QuestionRecord, SessionPlan } from "../core/types";
import { problemKey } from "./deck";
import { type PaceModel, typicalMs, wasSlow } from "./pace";
import type { Profile } from "./profile";
import { marginFor, type Rating, srtScore, updateRating } from "./rating";

/** Questions between a miss and its re-ask: long enough to need recall, short enough to stay in the session. */
const RETEST_GAP = 4;
const MAX_RETESTS = 3;

interface Retest {
	q: Question;
	at: number;
}

export class Sampler {
	private ratings = new Map<string, Rating>();
	private recent: string[] = [];
	private recentSkills: string[] = [];
	private retests: Retest[] = [];
	private retested = new Map<string, number>();
	private repair: Question[];
	private examplesLeft: number;
	private asked = 0;
	/** Pace target as a multiple of the user's typical time. */
	paceFactor: number;
	readonly plan: SessionPlan;
	private profile: Profile;
	private rng: Rng;
	private pace: PaceModel | null;

	constructor(plan: SessionPlan, profile: Profile, rng: Rng, pace: PaceModel | null = null) {
		this.plan = plan;
		this.profile = profile;
		this.rng = rng;
		this.pace = pace;
		this.repair = (plan.repair ?? []).map((r) => makeQuestion(r.op, r.a, r.b));
		this.examplesLeft = plan.workedExamples ?? 0;
		this.paceFactor = plan.paceFactor ?? 1;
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

	private progress(index: number): number {
		return clamp(index / Math.max(1, this.plan.estimatedQuestions - 1), 0, 1);
	}

	/** Expected-score target for question `index`, ramping from start to end. */
	target(index: number): number {
		const { start, end } = this.plan.targetScore;
		return start + (end - start) * this.progress(index);
	}

	private chooseComponent(index: number): string {
		const f = index / Math.max(1, this.plan.estimatedQuestions);
		let cs = this.plan.components;
		if (f < this.plan.blockedFraction) {
			const focus = cs.filter((c) => c.role === "focus");
			if (focus.length) cs = focus;
		}
		if (this.repair.length === 0) cs = cs.filter((c) => c.skill !== "deck");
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

	/** A problem of this type, easier early in the session and harder later. */
	private fromBucket(key: string, index: number): Question {
		const avoid = new Set(this.recent);
		let pool = Array.from({ length: 9 }, () => bucketQuestion(key, this.rng));
		const fresh = pool.filter((q) => !avoid.has(q.text));
		if (fresh.length) pool = fresh;
		if (!this.pace) return pool[0];
		const m = this.pace;
		pool.sort((x, y) => typicalMs(m, x) - typicalMs(m, y));
		return pool[Math.round((0.25 + 0.55 * this.progress(index)) * (pool.length - 1))];
	}

	next(index: number): Question {
		this.asked = index;
		const again = this.retests.findIndex((r) => r.at <= index);
		if (again >= 0) return this.finish(this.retests.splice(again, 1)[0].q, "retest");
		const skill = this.chooseComponent(index);
		let q: Question | null = null;
		if (skill === "deck") q = this.repair.shift() ?? null;
		else if (isBucket(skill)) q = this.fromBucket(skill, index);
		else if (skill !== "mixed") q = skillQuestion(skill, this.rating(skill).value - marginFor(this.target(index)), this.rng, new Set(this.recent));
		return this.finish(q ?? standardQuestion(NORMAL, this.rng), skill);
	}

	private finish(q0: Question, skill: string): Question {
		const q: Question = { ...q0 };
		delete q.targetMs;
		delete q.hint;
		if (this.pace && this.plan.paceFactor !== undefined) q.targetMs = Math.round(this.paceFactor * typicalMs(this.pace, q));
		if (this.examplesLeft > 0 && skill !== "mixed" && this.plan.components.some((c) => c.role === "focus" && c.skill === bucketOf(q.op, q.a, q.b))) {
			const step = firstStep(q.op, q.a, q.b);
			if (step) {
				q.hint = step;
				this.examplesLeft--;
			}
		}
		this.recent.push(q.text);
		if (this.recent.length > 30) this.recent.shift();
		this.recentSkills.push(skill);
		if (this.recentSkills.length > 4) this.recentSkills.shift();
		return q;
	}

	/** Feed back an answered question so the session adapts. */
	observe(r: QuestionRecord): void {
		if (this.plan.retest) {
			const key = problemKey(r);
			const tries = this.retested.get(key) ?? 0;
			const bad = !r.firstTryCorrect || (this.pace !== null && wasSlow(this.pace, r));
			if (bad && tries < MAX_RETESTS && !this.retests.some((x) => problemKey(x.q) === key)) {
				this.retested.set(key, tries + 1);
				this.retests.push({ q: makeQuestion(r.op, r.a, r.b), at: Math.max(r.idx, this.asked - 1) + RETEST_GAP + Math.floor(this.rng() * 3) });
			}
		}
		if (r.targetMs !== undefined && r.reliable && r.rtMs !== null) {
			// Weighted up/down steps settle where about 65% of answers beat the bar.
			this.paceFactor = clamp(this.paceFactor * (r.firstTryCorrect && r.rtMs <= r.targetMs ? 0.985 : 1.028), 0.6, 1.5);
		}
		const score = r.reliable && r.rtMs !== null ? srtScore(r.firstTryCorrect, r.rtMs) : r.firstTryCorrect ? 0.1 : -0.1;
		for (const key of r.skills) {
			if (!this.ratings.has(key) && !this.plan.components.some((c) => c.skill === key)) continue;
			this.ratings.set(key, updateRating(this.rating(key), r.difficulty, score));
		}
	}
}
