// Game controller: binds the pure Game state machine to the static game layer
// in index.html. Everything up to input.focus() runs synchronously inside the
// tap that starts the game; iOS only opens the keyboard from a user gesture.

import { Game } from "../core/game";
import { NORMAL, seeded, standardSource } from "../core/generate";
import { firstStep } from "../core/methods";
import { playedInFull } from "../core/played";
import type { GameSettings, Mode, Question, QuestionRecord, SessionPlan, SessionRecord } from "../core/types";
import { deleteSession, kvAll, kvDelete, kvSet, saveSession, sessionIds } from "../data/db";
import { problemKey } from "../engine/deck";
import { fitPace } from "../engine/pace";
import { detectFatigue } from "../engine/profile";
import { Sampler } from "../engine/sampler";
import { APP_VERSION, applyTheme, challengeShift, invalidate, store } from "./store";

export interface GameConfig {
	mode: Mode;
	label: string;
	durationSec: number | null;
	questionLimit: number | null;
	settings: GameSettings | null;
	plan: SessionPlan | null;
	negatives: boolean;
}

export interface Finished {
	session: SessionRecord;
	records: QuestionRecord[];
	saved: Promise<boolean>;
	config: GameConfig;
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

let onFinish: (f: Finished) => void = () => {};
export function setFinishHandler(fn: (f: Finished) => void): void {
	onFinish = fn;
}

interface Playing {
	game: Game;
	config: GameConfig;
	sampler: Sampler | null;
	raf: number;
	/** Set while a save of the answers so far is waiting to run. */
	saving: number;
}
let current: Playing | null = null;

/** The answers of a running game so far. One for each game, because two windows can have one each. */
interface Draft {
	session: SessionRecord;
	records: QuestionRecord[];
}
const DRAFT = "draft:";
let wired = false;

const asked = { day: "", problems: new Set<string>() };
/** Problems asked today since the app was opened. `store.coach` has the ones from before, but not yet those of a game that has only just ended. */
function askedToday(): Set<string> {
	const day = new Date().toDateString();
	if (asked.day !== day) Object.assign(asked, { day, problems: new Set() });
	return asked.problems;
}

function uuid(): string {
	return typeof crypto.randomUUID === "function"
		? crypto.randomUUID()
		: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function standardConfig(settings: GameSettings, label: string, mode: Mode = "standard"): GameConfig {
	return {
		mode,
		label,
		durationSec: settings.durationSec,
		questionLimit: null,
		settings,
		plan: null,
		negatives: settings.negatives,
	};
}

export function planConfig(plan: SessionPlan, mode: Mode = planMode(plan)): GameConfig {
	if (isPlainGame(plan)) return { ...standardConfig(NORMAL, "Normal · 120 s"), plan };
	const { paceFactor, ...rest } = plan;
	const shift = challengeShift(store.settings.challenge);
	const p: SessionPlan = {
		...rest,
		// The challenge setting tightens or loosens the pace target too.
		...(paceFactor !== undefined && store.settings.paceBar ? { paceFactor: paceFactor * (1 + shift) } : {}),
		targetScore: { start: plan.targetScore.start + shift, end: plan.targetScore.end + shift },
	};
	return {
		mode,
		label: p.title,
		durationSec: p.durationSec,
		questionLimit: p.questionCount,
		settings: null,
		plan: p,
		negatives: p.components.some((c) => c.skill === "sub.negative"),
	};
}

/** Calibration and checkpoint games are played under plain Normal rules, with no help. */
function isPlainGame(plan: SessionPlan): boolean {
	return plan.kind === "calibration" || plan.kind === "checkpoint";
}

/** How a plan is recorded in History. */
export function planMode(plan: SessionPlan): Mode {
	if (isPlainGame(plan)) return "standard";
	if (plan.kind === "focus" || plan.kind === "speed" || plan.kind === "accuracy" || plan.kind === "mixed") return plan.kind;
	return "adaptive";
}

export function isPlaying(): boolean {
	return current !== null;
}

/** Start a game. Must be called synchronously from a tap/click handler. */
export function startGame(config: GameConfig): void {
	wire();
	if (current) return;
	const el = $("#game");
	const input = $<HTMLInputElement>(".g-input");
	document.getElementById("overlay")!.hidden = true;
	document.body.classList.add("playing");
	applyTheme(true);
	el.hidden = false;
	input.value = "";
	input.classList.remove("wrong");
	$(".g-hint").textContent = "";
	$(".g-paused").hidden = true;
	$(".g-sign").hidden = !config.negatives;
	input.setAttribute("inputmode", "numeric");

	const rng = seeded((Math.random() * 2 ** 32) >>> 0);
	let next: (i: number) => Question;
	let sampler: Sampler | null = null;
	if (config.plan && !isPlainGame(config.plan) && store.profile) {
		sampler = new Sampler(config.plan, store.profile, rng, store.coach?.pace ?? null, [...(store.coach?.today.problems ?? []), ...askedToday()]);
		next = (i) => sampler!.next(i);
	} else {
		const src = standardSource(config.settings ?? (store.settings.game as GameSettings), rng);
		next = () => src();
	}
	const game = new Game({
		sessionId: uuid(),
		mode: config.mode,
		adaptive: config.plan !== null,
		durationMs: config.durationSec === null ? null : config.durationSec * 1000,
		questionLimit: config.questionLimit,
		next,
		now: () => performance.now(),
		wall: () => Date.now(),
	});
	current = { game, config, sampler, raf: 0, saving: 0 };
	game.start();
	renderQuestion();
	renderStatus(true);
	syncViewport();
	input.focus({ preventScroll: true });
	loop();
}

function renderQuestion(): void {
	const c = current!;
	const q = c.game.question;
	$(".g-problem").textContent = q?.text ?? "";
	$(".g-hint").textContent = q?.hint && store.settings.methodHints ? `Try ${q.hint}` : "";
	// The question is on screen at the next paint; timing starts there.
	requestAnimationFrame(() => {
		current?.game.markVisible();
		startPaceBar(q?.targetMs);
	});
}

let paceAnim: Animation | null = null;
/** Drain the bar over the target time. It is information, not a deadline: nothing happens when it empties. */
function startPaceBar(ms: number | undefined): void {
	paceAnim?.cancel();
	paceAnim = null;
	const bar = $(".g-pace");
	bar.hidden = ms === undefined;
	if (ms === undefined) return;
	paceAnim = (bar.firstElementChild as HTMLElement).animate([{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }], { duration: ms, fill: "forwards" });
}

let lastStatus = "";
function renderStatus(force = false): void {
	const c = current!;
	const g = c.game;
	const time =
		c.config.durationSec !== null
			? `Time: ${g.secondsLeft()}`
			: `Question: ${Math.min(g.score + 1, c.config.questionLimit ?? Infinity)}/${c.config.questionLimit}`;
	const score = `Score: ${g.score}`;
	const key = time + score;
	if (!force && key === lastStatus) return;
	lastStatus = key;
	$(".g-time").textContent = time;
	$(".g-score").textContent = score;
}

function loop(): void {
	const c = current;
	if (!c) return;
	if (c.game.tick()) return end();
	renderStatus();
	c.raf = requestAnimationFrame(loop);
}

function onInput(): void {
	const c = current;
	if (!c) return;
	const input = $<HTMLInputElement>(".g-input");
	// Keys pressed behind "Paused" do not count, so they must not be left standing in the box either.
	if (c.game.state === "paused") return void (input.value = c.game.typed);
	const before = c.game.records.length;
	const res = c.game.input(input.value);
	// Time ran out on this very key. The game is over now, so the next tick() has nothing to report.
	if (res.kind === "ignored" && c.game.state === "over") return end();
	if (res.kind === "correct") {
		const r = c.game.records[c.game.records.length - 1];
		if (c.sampler && c.game.records.length > before) c.sampler.observe(r);
		input.value = "";
		input.classList.remove("wrong");
		if (c.game.state === "over") return end();
		renderQuestion();
		renderStatus();
		saveDraftSoon(c);
	} else if (res.kind === "wrong") {
		if (store.settings.highlightWrong) input.classList.add("wrong");
		const q = c.game.question;
		const step = c.sampler && store.settings.methodHints && q ? firstStep(q.op, q.a, q.b) : null;
		if (step) $(".g-hint").textContent = `Try ${step}`;
	} else if (res.kind === "pending") {
		input.classList.remove("wrong");
	}
}

function syncViewport(): void {
	const vv = window.visualViewport;
	const el = $("#game");
	if (!vv || el.hidden) return;
	el.style.height = `${vv.height}px`;
	el.style.top = `${vv.offsetTop}px`;
}

function pause(): void {
	const c = current;
	if (!c || c.game.state !== "running") return;
	c.game.pause();
	paceAnim?.pause();
	cancelAnimationFrame(c.raf);
	$(".g-paused").hidden = false;
	saveDraft(c);
}

function resume(): void {
	const c = current;
	if (!c || c.game.state !== "paused") return;
	$(".g-paused").hidden = true;
	c.game.resume();
	paceAnim?.play();
	$<HTMLInputElement>(".g-input").focus({ preventScroll: true });
	loop();
}

/** Keep the answers so far, in case the page never comes back. */
function saveDraft(c: Playing): void {
	const draft: Draft = { session: buildSession(c.game, c.config, true), records: [...c.game.records] };
	void kvSet(DRAFT + draft.session.id, draft).catch(() => {});
}

/**
 * The same during a game, because a page that is closed, left or killed may get no chance to: WebKit drops
 * what it writes while closing. All answers go in each time, so the wait grows with the game: 20 ms after
 * the first answer, 1 second after 50, and never more than 5.
 */
function saveDraftSoon(c: Playing): void {
	c.saving ||= window.setTimeout(() => {
		c.saving = 0;
		if (current === c && c.game.state === "running") saveDraft(c);
	}, Math.min(5000, c.game.records.length * 20));
}

/** `early`: it was closed, or it is a draft. If its time was up by then, it still counts as finished. */
function buildSession(game: Game, config: GameConfig, early: boolean): SessionRecord {
	const records = game.records;
	const pace = store.coach && store.coach.pace.n >= 60 ? store.coach.pace : fitPace(records);
	const attempted = records.length;
	const activeMs = Math.round(game.elapsedActiveMs());
	return {
		id: game.opts.sessionId,
		mode: config.mode,
		startedAt: game.startedAt,
		endedAt: game.endedAt || Date.now(),
		durationSec: config.durationSec,
		activeMs,
		score: game.score,
		attempted,
		withErrors: records.filter((r) => r.wrong.length > 0).length,
		wrongEntries: records.reduce((a, r) => a + r.wrong.length, 0),
		interrupted: early && !playedInFull({ durationSec: config.durationSec, activeMs, score: game.score, plan: config.plan }),
		...(game.wasPaused ? { paused: true } : {}),
		fatigue: detectFatigue(records, pace),
		settings: config.settings,
		plan: config.plan,
		label: config.label,
		appVersion: APP_VERSION,
	};
}

async function persist(session: SessionRecord, records: QuestionRecord[]): Promise<boolean> {
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			await saveSession(session, records);
			await kvDelete(DRAFT + session.id).catch(() => {});
			invalidate();
			return true;
		} catch (e) {
			console.error("save failed", e);
			await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
		}
	}
	return false;
}

/** Quit (close button): ends the game; one with answers is saved, as interrupted. */
function quit(): void {
	const c = current;
	if (!c) return;
	c.game.finish();
	if (c.game.records.length === 0) {
		teardown();
		void kvDelete(DRAFT + c.game.opts.sessionId).catch(() => {});
		onFinish({ session: buildSession(c.game, c.config, true), records: [], saved: Promise.resolve(false), config: c.config });
		return;
	}
	end(true);
}

function end(quitEarly = false): void {
	const c = current;
	if (!c) return;
	if (c.game.state !== "over") c.game.finish();
	const session = buildSession(c.game, c.config, quitEarly);
	const records = [...c.game.records];
	for (const r of records) askedToday().add(problemKey(r));
	teardown();
	const saved = persist(session, records);
	onFinish({ session, records, saved, config: c.config });
}

function teardown(): void {
	const c = current;
	if (c) cancelAnimationFrame(c.raf);
	current = null;
	startPaceBar(undefined);
	const input = $<HTMLInputElement>(".g-input");
	input.blur();
	$("#game").hidden = true;
	document.body.classList.remove("playing");
	applyTheme();
}

function wire(): void {
	if (wired) return;
	wired = true;
	const input = $<HTMLInputElement>(".g-input");
	input.addEventListener("input", onInput);
	input.addEventListener("keydown", (e) => {
		if (e.key === "Enter") e.preventDefault();
		if (e.key === "Escape") quit();
	});
	// Keep focus: tapping anywhere on the game screen re-focuses the field
	// (inside the tap, so iOS reopens the keyboard if it was dismissed).
	const gameEl = $("#game");
	gameEl.addEventListener("pointerdown", (e) => {
		const t = e.target as HTMLElement;
		if (t.closest(".game-close") || t === input) return;
		e.preventDefault();
		if (current?.game.state === "paused") resume();
		else input.focus({ preventScroll: true });
	});
	gameEl.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
	$(".game-close").addEventListener("click", quit);
	const sign = $(".g-sign");
	const flip = () => {
		input.value = input.value.startsWith("-") ? input.value.slice(1) : `-${input.value}`;
		input.focus({ preventScroll: true });
		onInput();
	};
	// At the touch itself. Preventing its default keeps the keyboard open, but WebKit may then send no click.
	sign.addEventListener("pointerdown", (e) => {
		e.preventDefault();
		flip();
	});
	sign.addEventListener("click", (e) => {
		if (e.detail === 0) flip(); // pressed with a key or a screen reader
	});
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") pause();
	});
	window.addEventListener("pagehide", pause);
	window.visualViewport?.addEventListener("resize", syncViewport);
	window.visualViewport?.addEventListener("scroll", syncViewport);
}

/**
 * On launch: a draft means the app was closed mid-game, or that the game is still on in another window. Keep its
 * answers as an interrupted session either way, because that window may never come back. Returns whether there were any.
 */
export async function recoverDrafts(): Promise<boolean> {
	let any = false;
	for (const [key, draft] of Object.entries(await kvAll())) {
		if (key !== "draft" && !key.startsWith(DRAFT)) continue; // "draft": from version 1.7.2 and before
		if ((draft as Draft | null)?.session) any = (await recover(draft as Draft)) || any;
		await kvDelete(key);
	}
	if (any) invalidate();
	return any;
}

/**
 * Syncing relies on a saved game never changing, and this one may still go on. So what there is of it
 * gets an id of its own, "<game>-<answers>", and saveSession removes it when the whole game is saved.
 */
async function recover({ session, records }: Draft): Promise<boolean> {
	const game = session.id;
	const n = records.length;
	const id = `${game}-${n}`;
	const isPart = (x: string) => x.startsWith(`${game}-`);
	// Not if the game was saved whole after the draft was written, or this much of it was recovered before.
	if (n === 0 || (await sessionIds()).some((x) => x === game || (isPart(x) && Number(x.slice(game.length + 1)) >= n))) return false;
	await saveSession({ ...session, id, interrupted: true }, records.map((r) => ({ ...r, id: `${id}:${r.idx}`, sessionId: id })));
	// Shorter parts go, and this one too if the other window has saved the whole game just now.
	const now = await sessionIds();
	for (const x of now) if (isPart(x) && (x !== id || now.includes(game))) await deleteSession(x);
	return true;
}
