// The first games: what the home and results screens show until the coach has seen
// enough answers to pick sessions. Someone arriving from a link gives an app half a
// minute, so they are offered a 30-second game first, and afterwards something from
// that game that is worth knowing. Everything here comes from their own answers.

import { NORMAL, PRESETS } from "../core/generate";
import { firstStep } from "../core/methods";
import { makeQuestion } from "../core/skills";
import { fmtSec, median } from "../core/stats";
import type { GameSettings, QuestionRecord, SessionRecord } from "../core/types";
import type { DeckItem } from "../engine/deck";
import { CALIBRATION_MIN_OBS, estimate, needsCalibration } from "../engine/planner";
import type { Profile } from "../engine/profile";
import { isMiss } from "../engine/typo";
import { h } from "./dom";
import { type GameConfig, standardConfig, startGame } from "./play";
import { store } from "./store";
import { sameSettings, settingsLabel } from "./views/common";

/** Length of the game offered first. */
export const SHORT_SEC = 30;
const EASY = PRESETS.find((p) => p.id === "easy")!.settings;

/** Whether the coach is still waiting for enough answers. No profile by the end of a game means storage is blocked. */
export const gettingStarted = (p: Profile | null): boolean => p === null || needsCalibration(p);

/**
 * Offer the short game first? Until any longer game has been finished, unless the
 * person has set a short game themselves. Everyone else keeps the plain Start button.
 */
export function offerShort(sessions: readonly SessionRecord[], game: GameSettings): boolean {
	return game.durationSec > SHORT_SEC && !sessions.some((s) => !s.interrupted && s.durationSec !== SHORT_SEC);
}

const play = (settings: GameSettings, text: string, primary = false) =>
	h("button", { class: `btn big${primary ? " primary" : ""}`, type: "button", onclick: () => startGame(standardConfig(settings, settingsLabel(settings))) }, text);

/** The full game: the settings from the Play page, which are Zetamac's unless changed. */
export function fullGameButton(): HTMLElement {
	const g = store.settings.game;
	return play(g, sameSettings(g, NORMAL) && g.durationSec === NORMAL.durationSec ? "Start the full game · 2 minutes" : `Start · ${settingsLabel(g)}`);
}

/** The top of the home page for someone new: what this is, and two ways in. */
export function shortStart(sessions: readonly SessionRecord[]): HTMLElement {
	const last = sessions.filter((s) => s.durationSec === SHORT_SEC && s.settings && !s.interrupted).pop();
	const game = last?.settings ?? { ...store.settings.game, durationSec: SHORT_SEC };
	const scores = last ? sessions.filter((s) => s.label === last.label && !s.interrupted).map((s) => s.score) : [];
	return h(
		"div",
		{ class: "stack-buttons" },
		h("p", { class: "lead" }, last ? `Your score to beat: ${Math.max(...scores)}` : "How fast is your mental maths?"),
		last ? h("p", { class: "muted" }, `${last.label}. Same rules, new questions.`) : h("p", { class: "muted" }, "Type each answer, and the next question comes as soon as it is right. No sign-up."),
		play(game, `Play for ${SHORT_SEC} seconds`, true),
		fullGameButton(),
	);
}

/** Below the buttons on a first visit: what playing leads to. */
export function whatComesNext(): HTMLElement[] {
	return [
		h("h2", null, "After a few games"),
		h(
			"ul",
			{ class: "insights" },
			[
				"A coach picks your practice from the problems that cost you the most time.",
				"A chart shows where your score stands and where it is heading.",
				"Your games stay on this device unless you choose otherwise.",
			].map((t) => h("li", { class: "info" }, t)),
		),
	];
}

/** How far the coach is from having enough answers. */
export function coachProgress(p: Profile): HTMLElement[] {
	const left = CALIBRATION_MIN_OBS - p.totalObs;
	const games = Math.ceil(left / estimate(p, 120));
	return [
		h("h3", null, left > 0 ? `Your coach: ${p.totalObs} of ${CALIBRATION_MIN_OBS} answers` : "Your coach is nearly ready"),
		h("div", { class: "meter", role: "progressbar", "aria-label": "Answers until the coach is ready", "aria-valuemin": "0", "aria-valuemax": String(CALIBRATION_MIN_OBS), "aria-valuenow": String(Math.min(p.totalObs, CALIBRATION_MIN_OBS)) }, h("div", { style: `width:${Math.min(100, (100 * p.totalObs) / CALIBRATION_MIN_OBS)}%` })),
		h(
			"p",
			{ class: "muted small" },
			left > 0
				? `After that it picks your practice from the problems that cost you the most time.${p.totalObs >= 5 ? ` That is about ${games} more full game${games === 1 ? "" : "s"} at your pace, today or later.` : ""}`
				: "It needs a few more kinds of problem. A full Normal game has them all.",
		),
	];
}

/** One plain line under the score. `earlier`: finished games of the same kind before this one. */
export function scoreLine(session: SessionRecord, earlier: readonly SessionRecord[]): string {
	if (session.interrupted) return "Interrupted, so this score is not kept for comparison. Your answers still count.";
	if (!earlier.length) return "Your first score. That is the one to beat.";
	const best = Math.max(...earlier.map((s) => s.score));
	return session.score > best ? `Your best so far. It was ${best}.` : session.score === best ? "Level with your best." : `Your best so far is ${best}.`;
}

/** What to offer besides playing the same again, if anything. */
export function otherGame(session: SessionRecord, c: GameConfig): HTMLElement | null {
	if (c.mode !== "standard" || !c.settings || c.durationSec === null) return null;
	const easy = sameSettings(c.settings, EASY);
	// Under seven a minute it is mostly waiting. Time actually played counts, as people give up early.
	if (session.score < Math.max(1, (7 * session.activeMs) / 60_000)) return easy ? null : play({ ...EASY, durationSec: SHORT_SEC }, "Try smaller numbers");
	if (session.interrupted && c.durationSec > SHORT_SEC) return play({ ...c.settings, durationSec: SHORT_SEC }, `Play for ${SHORT_SEC} seconds`);
	return c.durationSec < 120 ? fullGameButton() : null;
}

interface Look {
	text: string;
	note: string;
	step: string;
}

/** The misses and the slowest answers that have a quicker first step, misses first. */
export function worthALook(records: readonly QuestionRecord[], limit = 2): Look[] {
	const usual = median(records.flatMap((r) => (r.reliable && r.firstTryCorrect && r.rtMs !== null ? [r.rtMs] : [])));
	return records
		.filter((r) => r.reliable && r.rtMs !== null && (isMiss(r) || r.rtMs >= 1.4 * usual))
		.sort((x, y) => Number(isMiss(y)) - Number(isMiss(x)) || y.rtMs! - x.rtMs!)
		.flatMap((r) => {
			const step = firstStep(r.op, r.a, r.b);
			return step ? [{ text: r.text, note: `${isMiss(r) ? "wrong first, " : ""}${fmtSec(r.rtMs!)}`, step }] : [];
		})
		.slice(0, limit);
}

const lookRows = (looks: readonly Look[]) =>
	h("div", { class: "list" }, looks.map((l) => h("div", null, h("div", { class: "spread num" }, h("strong", null, l.text), h("span", { class: "small muted" }, l.note)), h("div", { class: "small num", style: "margin-top:4px" }, `Try ${l.step}`))));

export function lookSection(records: readonly QuestionRecord[]): HTMLElement[] {
	const looks = worthALook(records);
	return looks.length ? [h("h2", null, "Worth a second look"), lookRows(looks)] : [];
}

/** On a later day, before the coach is there to bring them back itself: problems from the problem book. */
export function fromLastTime(due: readonly DeckItem[], limit = 2): HTMLElement[] {
	const looks = due.flatMap((i): Look[] => {
		const step = firstStep(i.op, i.a, i.b);
		return step ? [{ text: makeQuestion(i.op, i.a, i.b).text, note: i.why === "wrong" ? "wrong last time" : "slow last time", step }] : [];
	});
	return looks.length ? [h("h2", null, "From last time"), lookRows(looks.slice(0, limit))] : [];
}
