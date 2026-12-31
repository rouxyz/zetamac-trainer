// In-session question selection. Two kinds of component:
//
// - problem types and the problem book (coach sessions): drawn from Normal-range
//   problems, easier ones first; a miss or a slow answer is followed a few questions
//   later by a different problem of the same type, about as hard, so that it has to be
//   worked out and cannot be remembered; no problem comes twice in a session, nor twice
//   in a day while there are others; the pace target follows the user so about two in
//   three are beaten.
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
import { isMiss, withoutTypo } from "./typo";

/** Questions between a miss and the next problem of its type: soon enough to try the same steps again, but not back to back. */
const FOLLOW_GAP = 4;
/** So one miss brings at most this many further problems, however they go. */
const MAX_FOLLOWS = 3;
/** Problems of a type to pick the most similar one from. */
const CANDIDATES = 12;
/** Draws before giving up on finding a problem that has not been asked yet. */
const DRAWS = 60;

interface FollowUp {
	/** The problem that was missed or slow. */
	q: Question;
	/** The question number from which to ask the next one. */
	at: number;
	/** Which follow-up this is since the first miss, from 1. */
	nth: number;
}

export class Sampler {
	private ratings = new Map<string, Rating>();
	private recent: string[] = [];
	private recentSkills: string[] = [];
	private followUps: FollowUp[] = [];
	/** For a problem that is itself a follow-up, which one it was. */
	private nth = new Map<string, number>();
	/** Every problem asked this session, and those from earlier today. */
	private seen = new Set<string>();
	private earlier: ReadonlySet<string>;
	private repair: Question[];
	private examplesLeft: number;
	private asked = 0;
	/** Pace target as a multiple of the user's typical time. */
	paceFactor: number;
	readonly plan: SessionPlan;
	private profile: Profile;
	private rng: Rng;
	private pace: PaceModel | null;

	/** `today`: keys of the problems already asked today, in any game. */
	constructor(plan: SessionPlan, profile: Profile, rng: Rng, pace: PaceModel | null = null, today: Iterable<string> = []) {
		this.plan = plan;
		this.profile = profile;
		this.rng = rng;
		this.pace = pace;
		this.earlier = new Set(today);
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

	/**
	 * Up to `n` problems from `draw` that have not been asked today and are not still to come from the book.
	 * Where hardly any are left, some that were asked earlier today. Never one from this session.
	 */
	private fresh(n: number, draw: () => Question): Question[] {
		const book = new Set(this.repair.map(problemKey));
		const out: Question[] = [];
		const spare: Question[] = [];
		for (let i = 0; i < DRAWS + n && out.length < n; i++) {
			const q = draw();
			const key = problemKey(q);
			if (!this.seen.has(key) && !book.has(key)) (this.earlier.has(key) ? spare : out).push(q);
		}
		return out.length ? out : spare.slice(0, n);
	}

	/** A problem of this type, easier early in the session and harder later. */
	private fromBucket(key: string, index: number): Question {
		const pool = this.fresh(9, () => bucketQuestion(key, this.rng));
		if (!pool.length) return bucketQuestion(key, this.rng);
		if (!this.pace) return pool[0];
		const m = this.pace;
		pool.sort((x, y) => typicalMs(m, x) - typicalMs(m, y));
		return pool[Math.round((0.25 + 0.55 * this.progress(index)) * (pool.length - 1))];
	}

	/** Another problem of the same type, as close as possible in what it usually takes the user. */
	private likeIt(q: Question): Question | null {
		const type = bucketOf(q.op, q.a, q.b);
		if (type === null) return null;
		const hard = (x: Question) => (this.pace ? Math.log(typicalMs(this.pace, x)) : x.difficulty);
		const off = (x: Question) => Math.abs(hard(x) - hard(q));
		const pool = this.fresh(CANDIDATES, () => bucketQuestion(type, this.rng));
		return pool.length ? pool.reduce((best, x) => (off(x) < off(best) ? x : best)) : null;
	}

	/** What to ask after a problem that was missed or slow. */
	private follow({ q: missed, nth }: FollowUp): Question | null {
		const q = this.plan.followUp === "same" ? missed : this.likeIt(missed);
		if (q) this.nth.set(problemKey(q), nth);
		return q;
	}

	/** The next problem from the book, unless it has been asked today: by chance, or because this session is played again. */
	private fromBook(): Question | null {
		let q = this.repair.shift();
		while (q && (this.seen.has(problemKey(q)) || this.earlier.has(problemKey(q)))) q = this.repair.shift();
		return q ?? null;
	}

	next(index: number): Question {
		this.asked = index;
		const due = this.followUps.findIndex((f) => f.at <= index);
		if (due >= 0) {
			const q = this.follow(this.followUps.splice(due, 1)[0]);
			if (q) return this.finish(q, "follow-up");
		}
		const skill = this.chooseComponent(index);
		let q: Question | null = null;
		if (skill === "deck") q = this.fromBook();
		else if (isBucket(skill)) q = this.fromBucket(skill, index);
		else if (skill !== "mixed") q = skillQuestion(skill, this.rating(skill).value - marginFor(this.target(index)), this.rng, new Set(this.recent));
		return this.finish(q ?? this.fresh(1, () => standardQuestion(NORMAL, this.rng))[0] ?? standardQuestion(NORMAL, this.rng), skill);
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
		this.seen.add(problemKey(q));
		this.recent.push(q.text);
		if (this.recent.length > 30) this.recent.shift();
		this.recentSkills.push(skill);
		if (this.recentSkills.length > 4) this.recentSkills.shift();
		return q;
	}

	/** Feed back an answered question so the session adapts. */
	observe(r: QuestionRecord): void {
		const known = !isMiss(r);
		if (this.plan.followUp) {
			const nth = (this.nth.get(problemKey(r)) ?? 0) + 1;
			const slow = this.pace !== null && wasSlow(this.pace, withoutTypo(r));
			if ((!known || slow) && nth <= MAX_FOLLOWS) this.followUps.push({ q: makeQuestion(r.op, r.a, r.b), at: Math.max(r.idx, this.asked - 1) + FOLLOW_GAP + Math.floor(this.rng() * 3), nth });
		}
		if (r.targetMs !== undefined && r.reliable && r.rtMs !== null) {
			// Weighted up/down steps settle where about 65% of answers beat the bar.
			this.paceFactor = clamp(this.paceFactor * (r.firstTryCorrect && r.rtMs <= r.targetMs ? 0.985 : 1.028), 0.6, 1.5);
		}
		const score = r.reliable && r.rtMs !== null ? srtScore(known, r.rtMs) : known ? 0.1 : -0.1;
		for (const key of r.skills) {
			if (!this.ratings.has(key) && !this.plan.components.some((c) => c.skill === key)) continue;
			this.ratings.set(key, updateRating(this.rating(key), r.difficulty, score));
		}
	}
}
