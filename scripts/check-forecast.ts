// How good were the forecasts? Takes a backup (Settings → Export JSON) and, for every
// plain Normal 120 s game in it, works out what the app would have said using only the
// answers from before that game. Then it compares that with the score.
//
//   npm run forecast -- zetadrill-backup-2026-12-25.json
//   npm run forecast -- backup.json --all            list every game, not only the last 15
//   npm run forecast -- --made-up 20                 the same on simulated learners
//
// It runs on this computer and sends nothing. A backup holds everything you have typed
// in the app, so keep it out of the repository (.gitignore covers the usual name).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { QuestionRecord, SessionRecord } from "../src/core/types";
import { parseBackup } from "../src/data/backup";
import { isStandardGame } from "../src/engine/coach";
import { fitPace, timedAnswers } from "../src/engine/pace";
import { addDays, type Band, buildTrajectory, MIN_ANSWERS, plannedPractice, predict, startOfDay, startOfWeek, type Trajectory, untimedSessions } from "../src/engine/trajectory";
import { person } from "../tests/learner";
import { policy, train } from "../tests/programme";

/** Below these nothing is concluded, whatever the numbers look like. */
const MIN_GAMES = 10;
const MIN_GROUPS = 5;
/** Games in the "recent average" the forecast has to beat. */
const RECENT = 5;

export interface Guess {
	/** What the app would have said, with the range it shows. */
	app: Band;
	/** Average of the last few plain games known at that moment; null before the first. */
	recent: number | null;
	/** How far one game typically lands from the player's true level, from how much their answer times vary. */
	luck: number;
}

export interface GameCheck {
	at: number;
	score: number;
	checkpoint: boolean;
	/** "You now", just before the game. */
	now: Guess | null;
	/** "Where you should be": the curve from before this week, at the practice done. */
	expected: Guess | null;
	/** The dashed line and shaded area as drawn this many days earlier. */
	ahead: Map<number, Guess | null>;
}

export const AHEAD = [7, 14];

/** One game's luck: a score counts how many answers of varying length fit in 120 s. */
function luckOf(score: number, qs: readonly QuestionRecord[]): number {
	const xs = timedAnswers(qs).slice(-500).map((q) => Math.min(15_000, q.rtMs!));
	const mean = xs.reduce((a, x) => a + x, 0) / xs.length;
	const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / xs.length);
	return (Math.sqrt(score) * sd) / mean;
}

/** A file joined from several exports can hold a game twice. */
const once = <T extends { id: string }>(xs: readonly T[]): T[] => [...new Map(xs.map((x) => [x.id, x])).values()];

/** `sessions` and `questions` as in a backup, in any order. */
export function checkGames(sessions: readonly SessionRecord[], questions: readonly QuestionRecord[], daysPerWeek: number): GameCheck[] {
	const ss = once(sessions).sort((a, b) => a.endedAt - b.endedAt);
	const ended = new Map(ss.map((s) => [s.id, s.endedAt]));
	const qs = once(questions).sort((a, b) => a.shownAt - b.shownAt || a.idx - b.idx);
	const games = ss.filter(isStandardGame);

	/** Everything known at `t`: only sessions that were over by then. */
	const at = (t: number): { t: Trajectory; recent: number | null; qs: QuestionRecord[] } | null => {
		const known = qs.filter((q) => ended.get(q.sessionId)! <= t);
		if (timedAnswers(known).length < MIN_ANSWERS) return null;
		const before = ss.filter((s) => s.endedAt <= t);
		const traj = buildTrajectory(fitPace(known, untimedSessions(before)), known, before, { now: t, daysPerWeek });
		if (!traj) return null;
		const last = games.filter((g) => g.endedAt <= t).slice(-RECENT);
		return { t: traj, recent: last.length ? last.reduce((a, g) => a + g.score, 0) / last.length : null, qs: known };
	};

	// Games on one day share the view from a week before.
	const cache = new Map<number, ReturnType<typeof at>>();
	const atOnce = (t: number) => {
		if (!cache.has(t)) cache.set(t, at(t));
		return cache.get(t)!;
	};
	const guess = (v: NonNullable<ReturnType<typeof at>>, app: Band): Guess => ({ app, recent: v.recent, luck: luckOf(app.mid, v.qs) });

	return games.map((g) => {
		const v = at(g.startedAt);
		return {
			at: g.startedAt,
			score: g.score,
			checkpoint: g.plan?.kind === "checkpoint",
			now: v && guess(v, v.t.form),
			expected: v?.t.expected ? guess(v, v.t.expected) : null,
			ahead: new Map(
				AHEAD.map((days) => {
					// The page as it stood at the end of that earlier day.
					const w = atOnce(addDays(startOfDay(g.startedAt), 1 - days) - 1);
					return [days, w && guess(w, predict(w.t.fit, w.t.practice + plannedPractice(days, daysPerWeek)))];
				}),
			),
		};
	});
}

// ---------------------------------------------------------------------------
// Summary

export interface Estimate {
	mean: number;
	lo: number;
	hi: number;
}

/**
 * Average with a 95% interval. Values in one group (a day, a week, a person) move
 * together, so the groups are what counts, not the number of games.
 */
export function clustered(xs: readonly { v: number; group: number }[]): Estimate {
	const n = xs.length;
	const mean = xs.reduce((a, x) => a + x.v, 0) / n;
	const by = new Map<number, number>();
	for (const x of xs) by.set(x.group, (by.get(x.group) ?? 0) + x.v - mean);
	const df = by.size - 1;
	if (df < 1) return { mean, lo: -Infinity, hi: Infinity };
	const se = Math.sqrt([...by.values()].reduce((a, v) => a + v * v, 0) * (by.size / df)) / n;
	const t = 1.96 + 2.372 / df + 2.82 / df ** 2; // Student's t, 97.5%
	return { mean, lo: mean - t * se, hi: mean + t * se };
}

export interface Line {
	label: string;
	games: number;
	/** Days or weeks (or made-up people) the games fall in. */
	groups: number;
	/** Average distance between forecast and score. */
	error: number;
	/** Score minus forecast: above 0, the forecast was too low. */
	bias: Estimate;
	/** What the range is meant to hold: 80% of the likely levels for "you now", 90% of the likely curves for the rest. */
	covers: 0.8 | 0.9;
	/** Share of scores inside the range as shown, and inside it once a single game's luck is allowed for. */
	inside: number;
	insideLuck: number;
	/** Forecast error minus the recent average's error, on games that have both: below 0, the forecast was closer. */
	versus: { games: number; groups: number; recentError: number; gap: Estimate } | null;
}

export interface Graded {
	score: number;
	guess: Guess;
	group: number;
}

export function grade(label: string, xs: readonly Graded[], covers: 0.8 | 0.9 = 0.8): Line | null {
	if (xs.length === 0) return null;
	const z = covers === 0.8 ? 1.28 : 1.645;
	const n = xs.length;
	const off = (x: Graded) => Math.abs(x.score - x.guess.app.mid);
	const share = (f: (x: Graded) => boolean) => xs.filter(f).length / n;
	const both = xs.filter((x) => x.guess.recent !== null);
	const offRecent = (x: Graded) => Math.abs(x.score - x.guess.recent!);
	return {
		label,
		games: n,
		groups: new Set(xs.map((x) => x.group)).size,
		error: xs.reduce((a, x) => a + off(x), 0) / n,
		bias: clustered(xs.map((x) => ({ v: x.score - x.guess.app.mid, group: x.group }))),
		covers,
		// Scores are whole numbers, so half a point outside is still on the edge.
		inside: share((x) => x.score >= x.guess.app.lo - 0.5 && x.score <= x.guess.app.hi + 0.5),
		insideLuck: share(({ score, guess: g }) => {
			const side = score < g.app.mid ? g.app.mid - g.app.lo : g.app.hi - g.app.mid;
			return Math.abs(score - g.app.mid) <= Math.hypot(side, z * g.luck) + 0.5;
		}),
		versus: both.length
			? { games: both.length, groups: new Set(both.map((x) => x.group)).size, recentError: both.reduce((a, x) => a + offRecent(x), 0) / both.length, gap: clustered(both.map((x) => ({ v: off(x) - offRecent(x), group: x.group }))) }
			: null,
	};
}

const NOW = "You now, just before the game";
const CHECKPOINTS = "  checkpoint games only";
const AHEAD_LABEL = "Forecast from ";

/** One line per kind of forecast. `person` groups by player instead of by day or week, for pooled made-up learners. */
export function summarise(checks: readonly (GameCheck & { person?: number })[]): Line[] {
	const pick = (label: string, covers: 0.8 | 0.9, get: (c: GameCheck) => Guess | null, group: (t: number) => number, keep: (c: GameCheck) => boolean = () => true) =>
		grade(label, checks.flatMap((c) => (keep(c) && get(c) ? [{ score: c.score, guess: get(c)!, group: c.person ?? group(c.at) }] : [])), covers);
	return [
		pick(NOW, 0.8, (c) => c.now, startOfDay),
		pick(CHECKPOINTS, 0.8, (c) => c.now, startOfDay, (c) => c.checkpoint),
		// These lean on the same earlier data for a week or more, so weeks are the groups.
		pick("Where you should be", 0.9, (c) => c.expected, startOfWeek),
		...AHEAD.map((d) => pick(`${AHEAD_LABEL}${d} days before`, 0.9, (c) => c.ahead.get(d) ?? null, startOfWeek)),
	].filter((x) => x !== null);
}

export const enough = (games: number, groups: number) => games >= MIN_GAMES && groups >= MIN_GROUPS;

const signed = (x: number) => `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(1)}`;

/** What the numbers allow one to say about a line, and nothing more. */
export function conclude(l: Line, unit: string): string[] {
	const what = { [NOW]: "“You now”", [CHECKPOINTS]: "“You now” before a checkpoint" }[l.label] ?? l.label;
	if (!enough(l.games, l.groups)) return [`${what}: too few games to say anything (${l.games} over ${l.groups} ${unit}; it takes at least ${MIN_GAMES} over ${MIN_GROUPS}).`];
	const out: string[] = [];
	const { mean, lo, hi } = l.bias;
	if (lo > 0) out.push(`${what} was too low: scores came out ${mean.toFixed(1)} points above it on average (between ${lo.toFixed(1)} and ${hi.toFixed(1)}).`);
	else if (hi < 0) out.push(`${what} was too high: scores came out ${(-mean).toFixed(1)} points below it on average (between ${(-hi).toFixed(1)} and ${(-lo).toFixed(1)}).${l.label.startsWith(AHEAD_LABEL) ? " That can also mean you practised less than planned: it assumes every planned day." : " About a point below is normal, whatever kind of practice it was."}`);
	else out.push(`${what} shows no clear lean: scores minus forecast average ${signed(mean)}, and could be anywhere from ${signed(lo)} to ${signed(hi)}.`);
	if (l.label === CHECKPOINTS) return out;
	const v = l.versus;
	if (!v || !enough(v.games, v.groups)) out.push(`${what}: too few games with an earlier one to compare it with your recent average.`);
	else if (v.gap.hi < 0) out.push(`${what} was closer than your recent average, by ${(-v.gap.mean).toFixed(1)} points a game.`);
	else if (v.gap.lo > 0) out.push(`${what} was further off than your recent average, by ${v.gap.mean.toFixed(1)} points a game: the simple average did better.`);
	else out.push(`${what} was not clearly closer or further off than simply using your recent average.`);
	return out;
}

export function report(checks: readonly (GameCheck & { person?: number })[], opts: { unit?: string; list?: number } = {}): string {
	const out: string[] = [];
	const list = checks.slice(-(opts.list ?? 0) || checks.length);
	if (opts.list) {
		out.push(`${"Game".padEnd(18)}${"Score".padStart(5)}  ${"You now".padEnd(14)}${"Should be".padEnd(14)}${AHEAD.map((d) => `${d} days before`.padEnd(16)).join("")}Recent average`);
		const cell = (g: Guess | null | undefined) => (g ? `${Math.round(g.app.mid)} (${Math.round(g.app.lo)}–${Math.round(g.app.hi)})` : "–");
		for (const c of list) {
			const d = new Date(c.at);
			const when = `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" })}${c.checkpoint ? " ✓" : ""}`;
			out.push(`${when.padEnd(18)}${String(c.score).padStart(5)}  ${cell(c.now).padEnd(14)}${cell(c.expected).padEnd(14)}${AHEAD.map((n) => cell(c.ahead.get(n)).padEnd(16)).join("")}${c.now?.recent?.toFixed(1) ?? "–"}`);
		}
		out.push(`✓ = checkpoint chosen by the coach. – = the app could not have said anything yet.${list.length < checks.length ? ` ${checks.length - list.length} earlier games not listed (--all shows them).` : ""}`, "");
	}
	const lines = summarise(checks);
	if (lines.length === 0) {
		out.push(`None of the ${checks.length} plain Normal 120 s games has a forecast to compare with: the app needs ${MIN_ANSWERS} timed answers first. Nothing can be said yet.`);
		return out.join("\n");
	}
	const row = (cells: string[]) => cells.map((c, i) => c.padEnd([32, 7, 9, 13, 13, 17, 11, 0][i])).join("");
	out.push(row(["", "Games", "Average", "Score minus", "Inside the", "…allowing for", "…should", "Recent average's"]), row(["", "", "error", "forecast", "range shown", "one game's luck", "be about", "error, same games"]));
	for (const l of lines)
		out.push(row([l.label, String(l.games), l.error.toFixed(1), signed(l.bias.mean), `${Math.round(100 * l.inside)}%`, `${Math.round(100 * l.insideLuck)}%`, `${100 * l.covers}%`, l.versus ? `${l.versus.recentError.toFixed(1)}${l.versus.games < l.games ? ` (${l.versus.games} games)` : ""}` : "–"]));
	out.push("", "The app's ranges are about your level, and a single game lands several points either side of that. So compare", "“allowing for one game's luck” with “should be about”. The Progress page itself promises about 80% for the", "shaded forecast. None of this says whether the coach helped: there is no plain play to compare with.", "");
	for (const l of lines) out.push(...conclude(l, opts.unit ?? (/^(Where|Forecast)/.test(l.label) ? "weeks" : "days")).map((s) => `• ${s}`));
	return out.join("\n");
}

// ---------------------------------------------------------------------------

export async function main(args: string[]): Promise<number> {
	const i = args.indexOf("--made-up");
	if (i >= 0) {
		const n = Number(args[i + 1] ?? 20);
		const checks = Array.from({ length: n }, (_, k) => k + 9001).flatMap((seed) => {
			const who = person(seed);
			const r = train(who, policy("coach"));
			return checkGames(r.sessions, r.questions, who.traits.daysPerWeek).map((c) => ({ ...c, person: seed }));
		});
		console.log(`${n} made-up learners after four weeks with the coach. This only shows that the script and the forecast\nwork on people who learn the way the simulator assumes.\n`);
		console.log(report(checks, { unit: "learners" }));
		return 0;
	}
	const file = args.find((a) => !a.startsWith("--"));
	if (!file) {
		console.error("Give the backup file: npm run forecast -- zetadrill-backup-….json (make one with Settings → Export JSON).");
		return 1;
	}
	let text: string;
	try {
		text = readFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), file), "utf8");
	} catch {
		console.error(`Cannot read ${file}.`);
		return 1;
	}
	const r = parseBackup(text);
	if (!r.ok) {
		console.error(r.error);
		return 1;
	}
	const planned = (r.settings.settings as { daysPerWeek?: unknown } | undefined)?.daysPerWeek;
	const daysPerWeek = typeof planned === "number" && planned >= 1 && planned <= 7 ? planned : 5;
	const checks = checkGames(r.sessions, r.questions, daysPerWeek);
	console.log(`${once(r.sessions).length} sessions, ${once(r.questions).length} answers, ${checks.length} finished plain Normal 120 s games. Forecasts assume ${daysPerWeek} practice days a week,\nwhich is the setting now; an earlier setting is not in the file.\n`);
	if (checks.length === 0) {
		console.log("There is no plain Normal 120 s game to compare a forecast with. Play one from the home screen, or a Checkpoint from the coach.");
		return 0;
	}
	console.log(report(checks, { list: args.includes("--all") ? checks.length : 15 }));
	return 0;
}
