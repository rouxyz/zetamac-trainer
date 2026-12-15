import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { makeBackup, parseBackup } from "../src/data/backup";
import {
	_resetDbForTests,
	allQuestions,
	allSessions,
	bulkPut,
	clearAll,
	clearHistory,
	deleteSession,
	kvAll,
	kvGet,
	kvSet,
	saveSession,
	sessionQuestions,
} from "../src/data/db";
import { baseline, simulate } from "./sim";

beforeEach(async () => {
	_resetDbForTests();
	await clearAll();
});

describe("IndexedDB persistence", () => {
	it("saves sessions with their questions atomically and reads them back", async () => {
		const r = simulate(baseline, { start: 1000, count: 20 });
		await saveSession(r.session, r.questions);
		expect(await allSessions()).toHaveLength(1);
		expect(await sessionQuestions(r.session.id)).toHaveLength(20);
		// Saving again (a retry) must not duplicate anything.
		await saveSession(r.session, r.questions);
		expect(await allSessions()).toHaveLength(1);
		expect(await allQuestions()).toHaveLength(20);
	});

	it("deletes one session and its questions only", async () => {
		const a = simulate(baseline, { start: 1000, count: 10 });
		const b = simulate(baseline, { start: 5000, count: 12 });
		await saveSession(a.session, a.questions);
		await saveSession(b.session, b.questions);
		await deleteSession(a.session.id);
		expect((await allSessions()).map((s) => s.id)).toEqual([b.session.id]);
		expect(await allQuestions()).toHaveLength(12);
	});

	it("reset history keeps settings; reset all clears everything", async () => {
		const a = simulate(baseline, { start: 1000, count: 10 });
		await saveSession(a.session, a.questions);
		await kvSet("settings", { theme: "dark" });
		await clearHistory();
		expect(await allSessions()).toHaveLength(0);
		expect(await kvGet("settings")).toEqual({ theme: "dark" });
		await clearAll();
		expect(await kvGet("settings")).toBeUndefined();
	});
});

describe("backup", () => {
	it("round-trips export and import", async () => {
		const a = simulate(baseline, { start: 1000, count: 15 });
		await saveSession(a.session, a.questions);
		await kvSet("settings", { theme: "light" });
		const json = JSON.stringify(makeBackup(await allSessions(), await allQuestions(), await kvAll(), "test"));
		await clearAll();
		const parsed = parseBackup(json);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		await bulkPut(parsed.sessions, parsed.questions, parsed.settings, true);
		expect(await allSessions()).toEqual([a.session]);
		expect(await allQuestions()).toEqual(a.questions);
		expect(await kvGet("settings")).toEqual({ theme: "light" });
	});

	it("rejects malformed or tampered files without writing", () => {
		expect(parseBackup("not json").ok).toBe(false);
		expect(parseBackup(JSON.stringify({ format: "other" })).ok).toBe(false);
		const a = simulate(baseline, { start: 1000, count: 3 });
		const good = makeBackup([a.session], a.questions, {}, "t");
		expect(parseBackup(JSON.stringify({ ...good, version: 99 })).ok).toBe(false);
		const bad = structuredClone(good);
		bad.questions[0].answer += 1;
		const r = parseBackup(JSON.stringify(bad));
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toMatch(/Question 1/);
		const orphan = structuredClone(good);
		orphan.sessions = [];
		expect(parseBackup(JSON.stringify(orphan)).ok).toBe(false);
	});

	it("recomputes skill tags instead of trusting the file", () => {
		const a = simulate(baseline, { start: 1000, count: 3 });
		const b = makeBackup([a.session], a.questions, {}, "t");
		b.questions[0].skills = ["bogus"];
		const r = parseBackup(JSON.stringify(b));
		expect(r.ok && r.questions[0].skills[0]).not.toBe("bogus");
	});
});
