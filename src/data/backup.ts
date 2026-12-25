// JSON export / import with strict validation. Import never partially applies:
// the whole file is validated first, then written in a single transaction.

import { NORMAL, validateSettings } from "../core/generate";
import { classify } from "../core/skills";
import type { Op, QuestionRecord, SessionRecord } from "../core/types";

export const BACKUP_FORMAT = "zetadrill-backup";
export const BACKUP_VERSION = 1;

export interface Backup {
	format: typeof BACKUP_FORMAT;
	version: number;
	exportedAt: string;
	app: string;
	sessions: SessionRecord[];
	questions: QuestionRecord[];
	settings: Record<string, unknown>;
}

export function makeBackup(
	sessions: SessionRecord[],
	questions: QuestionRecord[],
	settings: Record<string, unknown>,
	app: string,
): Backup {
	return {
		format: BACKUP_FORMAT,
		version: BACKUP_VERSION,
		exportedAt: new Date().toISOString(),
		app,
		sessions,
		questions,
		settings: onlySettings(settings),
	};
}

/** Backups carry the app settings and little else: never an account's log-in or keys. */
function onlySettings(all: Record<string, unknown>): Record<string, unknown> {
	if (!isObj(all.settings)) return {};
	// Sharing and being counted are choices made on a device, never something a file can switch on.
	const { shareStats: _, shareFull: __, shareId: ___, countMe: ____, ...settings } = all.settings;
	return { settings };
}

const OPS: Op[] = ["add", "sub", "mul", "div"];
const MODES = ["standard", "adaptive", "focus", "speed", "accuracy", "mixed", "benchmark"];
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isInt = (x: unknown): x is number => Number.isInteger(x);
const isStr = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length < 200;
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function checkAnswer(op: Op, a: number, b: number, answer: number): boolean {
	switch (op) {
		case "add":
			return a + b === answer;
		case "sub":
			return a - b === answer;
		case "mul":
			return a * b === answer;
		case "div":
			return b !== 0 && a === b * answer;
	}
}

function validQuestion(q: unknown, sessionIds: Set<string>): string | null {
	if (!isObj(q)) return "not an object";
	if (!isStr(q.id) || !isStr(q.sessionId)) return "missing id";
	if (!sessionIds.has(q.sessionId)) return `unknown session ${q.sessionId}`;
	if (!OPS.includes(q.op as Op)) return "bad op";
	if (!isInt(q.a) || !isInt(q.b) || !isInt(q.answer) || !isInt(q.idx)) return "bad numbers";
	if (!checkAnswer(q.op as Op, q.a, q.b, q.answer)) return `wrong answer stored for ${q.a} ${q.op} ${q.b}`;
	if (!Array.isArray(q.wrong) || !q.wrong.every(isNum)) return "bad wrong list";
	if (typeof q.solved !== "boolean" || typeof q.firstTryCorrect !== "boolean" || typeof q.reliable !== "boolean")
		return "bad flags";
	if (q.rtMs !== null && !(isNum(q.rtMs) && q.rtMs >= 0)) return "bad rtMs";
	if (q.firstInputMs !== null && q.firstInputMs !== undefined && !isNum(q.firstInputMs)) return "bad firstInputMs";
	if (!isNum(q.shownAt) || !isNum(q.difficulty)) return "bad time/difficulty";
	if (!MODES.includes(q.mode as string)) return "bad mode";
	return null;
}

function validSession(s: unknown): string | null {
	if (!isObj(s)) return "not an object";
	if (!isStr(s.id)) return "missing id";
	if (!MODES.includes(s.mode as string)) return "bad mode";
	for (const k of ["startedAt", "endedAt", "activeMs", "score", "attempted", "withErrors", "wrongEntries"])
		if (!isNum(s[k])) return `bad ${k}`;
	if (s.durationSec !== null && !isNum(s.durationSec)) return "bad durationSec";
	if (typeof s.interrupted !== "boolean" || typeof s.fatigue !== "boolean") return "bad flags";
	if (typeof s.label !== "string") return "bad label";
	// What History reads from it.
	if (s.plan !== null && s.plan !== undefined && !(isObj(s.plan) && Array.isArray(s.plan.reasons) && Array.isArray(s.plan.components))) return "bad plan";
	return null;
}

/** The rules for a game, if the file has any: with bad ones no game could be started. */
function badGameRules(settings: Record<string, unknown>): boolean {
	const app = settings.settings as { game?: unknown } | undefined;
	if (app?.game === undefined) return false;
	try {
		return !isObj(app.game) || validateSettings({ ...NORMAL, ...app.game }) !== null;
	} catch {
		return true; // not even the right shape
	}
}

export type ImportResult =
	| { ok: true; sessions: SessionRecord[]; questions: QuestionRecord[]; settings: Record<string, unknown> }
	| { ok: false; error: string };

/** Parse and validate a backup file. Skill tags are recomputed (never trusted from the file). */
export function parseBackup(text: string): ImportResult {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return { ok: false, error: "The file is not valid JSON." };
	}
	if (!isObj(data) || data.format !== BACKUP_FORMAT)
		return { ok: false, error: "This is not a Zetadrill backup file." };
	if (!isInt(data.version) || data.version > BACKUP_VERSION)
		return { ok: false, error: `Backup version ${String(data.version)} is newer than this app supports.` };
	if (!Array.isArray(data.sessions) || !Array.isArray(data.questions))
		return { ok: false, error: "The backup is missing sessions or questions." };
	const sessionIds = new Set<string>();
	for (let i = 0; i < data.sessions.length; i++) {
		const e = validSession(data.sessions[i]);
		if (e) return { ok: false, error: `Session ${i + 1}: ${e}.` };
		sessionIds.add((data.sessions[i] as SessionRecord).id);
	}
	for (let i = 0; i < data.questions.length; i++) {
		const e = validQuestion(data.questions[i], sessionIds);
		if (e) return { ok: false, error: `Question ${i + 1}: ${e}.` };
	}
	const settings = isObj(data.settings) ? onlySettings(data.settings) : {};
	if (badGameRules(settings)) return { ok: false, error: "The game settings in the file are not valid." };
	const questions = (data.questions as QuestionRecord[]).map((q) => ({
		...q,
		skills: classify(q.op, q.a, q.b),
		firstInputMs: q.firstInputMs ?? null,
	}));
	return {
		ok: true,
		sessions: data.sessions as SessionRecord[],
		questions,
		settings,
	};
}
