// End-of-game screen: score, core stats, replay, question review, and the
// data-grounded session report once the session has been saved.

import { fmtPct, fmtSec, median } from "../core/stats";
import { coachInsights, type Insight, sessionReport } from "../engine/insights";
import { h, mount } from "./dom";
import { bigNumber, soroban } from "./readout";
import { coachProgress, gettingStarted, lookSection, otherGame, scoreLine } from "./firstGames";
import { mayNotKeep } from "./install";
import { type Finished, planConfig, startGame } from "./play";
import { data, nextPlan, store } from "./store";
import { dayNote } from "./views/home";
import { questionTable } from "./views/common";

export function showResults(f: Finished, onClose: () => void): void {
	const overlay = document.getElementById("overlay")!;
	const { session, records } = f;
	const attempted = records.filter((r) => r.solved || r.wrong.length > 0);
	const firstTry = attempted.filter((r) => r.firstTryCorrect).length;
	const times = records.filter((r) => r.reliable && r.firstTryCorrect && r.rtMs !== null).map((r) => r.rtMs!);
	const close = () => {
		overlay.hidden = true;
		onClose();
	};
	// Until the coach has enough answers, the screen is about this game and what comes of it.
	const first = gettingStarted(store.profile);
	// Its room is kept from the start, so the buttons do not move when it is filled in.
	const line = h("p", { class: "score-line" }, session.interrupted && records.length ? scoreLine(session, []) : "");
	const other = first ? otherGame(session, f.config) : null;
	const status = h("div", { class: "small muted" }, "Saving…");
	const report = h("div");
	const notes = h("div");
	const tiles = h(
		"div",
		{ class: "tiles" },
		tile(String(attempted.length), "Attempted"),
		tile(String(session.withErrors), "With errors"),
		tile(fmtPct(attempted.length ? firstTry / attempted.length : NaN), "First-try accuracy"),
		tile(fmtSec(median(times)), "Median time"),
	);
	const again = h(
		"button",
		{ class: "btn primary big", type: "button", onclick: () => startGame(f.config) },
		// A coach session is built from what was due at the time; repeating it would re-drill the same problems.
		session.mode === "adaptive" ? "Repeat this session" : "Play again",
	);

	mount(
		overlay,
		h(
			"div",
			{ class: "inner" },
			h(
				"div",
				{ class: "spread" },
				h("div", { class: "brand" }, "ℤetadrill"),
				h("button", { class: "link", type: "button", onclick: close }, "Done"),
			),
			h(
				"div",
				{ style: "margin:36px 0 24px; text-align:center" },
				h("div", { class: "muted" }, session.label),
				// One number to a screen reader, not digit by digit.
				h("div", { role: "img", "aria-label": String(session.score) }, bigNumber(session.score)),
				store.settings.skin === "soroban" ? h("div", { class: "abacus" }, soroban(session.score, 3)) : null,
				h("div", { class: "muted small", style: "margin-top:6px" }, session.durationSec === null ? "correct" : "score"),
				first ? line : null,
			),
			first ? null : tiles,
			h("div", { class: "stack-buttons", style: "margin:20px 0 8px" }, again, other),
			status,
			report,
			first && records.length ? [h("h2", null, "This game"), tiles, notes] : null,
			records.length
				? h(
						"details",
						{ style: "margin-top:18px" },
						h("summary", null, `Review ${records.length} questions`),
						questionTable(records),
					)
				: null,
		),
	);
	overlay.hidden = false;
	overlay.scrollTop = 0;

	if (records.length === 0) {
		status.textContent = "Nothing answered, so nothing was saved.";
		return;
	}
	if (first) mount(report, lookSection(records));
	void f.saved.then(async (ok) => {
		if (!ok) {
			status.textContent = "Could not save this game to on-device storage. Export your data from Settings.";
			status.className = "small err";
			return;
		}
		status.textContent = session.interrupted ? "Saved (marked as interrupted)." : "Saved.";
		const d = await data();
		const prevSessions = d.sessions.filter((s) => s.id !== session.id && s.endedAt <= session.endedAt);
		const prevQuestions = d.questions.filter((q) => q.sessionId !== session.id && q.shownAt < session.startedAt);
		const rep = sessionReport(session, records, prevSessions, prevQuestions, d.profile);
		const lines = [...coachInsights(d.coach, session, records, d.questions, d.sessions), ...rep.insights];
		const next = nextPlan(d);
		store.plan = next;
		if (first) line.textContent = scoreLine(session, prevSessions.filter((s) => s.label === session.label && !s.interrupted));
		if (gettingStarted(d.profile)) {
			status.append(...mayNotKeep(d.sessions.length));
			// After a plain game the buttons above already say what to play next.
			const offered = session.mode === "standard" && (other !== null || session.durationSec === 120);
			mount(
				report,
				lookSection(records),
				h("h2", null, "Suggested next"),
				h("div", { class: "card" }, coachProgress(d.profile), offered ? null : h("button", { class: "btn small primary", type: "button", onclick: () => startGame(planConfig(next)) }, "Start a full game")),
			);
			mount(notes, insights(lines));
			return;
		}
		mount(
			report,
			h("h2", null, "Report"),
			insights(lines),
			h("h2", null, "Suggested next"),
			h(
				"div",
				{ class: "card" },
				h("h3", null, next.title),
				dayNote(d.coach),
				h("p", { class: "muted small" }, next.reasons[0] ?? ""),
				h(
					"div",
					{ class: "row" },
					h(
						"button",
						{
							class: "btn small primary",
							type: "button",
							onclick: () => startGame(planConfig(next)),
						},
						"Start",
					),
					h("a", { class: "btn small", href: "#/train", onclick: close }, "Why?"),
				),
			),
		);
	});
}

const insights = (lines: readonly Insight[]) => h("ul", { class: "insights" }, lines.map((i) => h("li", { class: i.tone }, i.text)));

function tile(v: string, k: string): HTMLElement {
	return h("div", { class: "tile" }, h("div", { class: "v" }, v), h("div", { class: "k" }, k));
}
