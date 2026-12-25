import "fake-indexeddb/auto";
import { forceCloseDatabase } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { NORMAL } from "../src/core/generate";
import { makeBackup, parseBackup } from "../src/data/backup";
import {
	_resetDbForTests,
	allQuestions,
	allSessions,
	bulkPut,
	clearAll,
	clearHistory,
	deleteSession,
	deletions,
	deletionsDone,
	dropSessions,
	kvAll,
	kvGet,
	kvSet,
	openDb,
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

	it("still saves after the browser has closed the database under a running app", async () => {
		// iOS does this to pages left in the background, and any browser when it clears storage.
		forceCloseDatabase((await openDb()) as never);
		const a = simulate(baseline, { start: 1000, count: 10 });
		await saveSession(a.session, a.questions);
		expect(await allSessions()).toHaveLength(1);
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

describe("deletions for syncing", () => {
	const three = async () => {
		const rs = [1, 2, 3].map((n) => simulate(baseline, { start: n * 1e6, count: 3 }));
		await bulkPut(rs.map((r) => r.session), rs.flatMap((r) => r.questions), null, false);
		return rs;
	};

	it("are noted only when there is an account", async () => {
		const [a] = await three();
		await deleteSession(a.session.id);
		await clearHistory();
		expect(await deletions()).toEqual([]);
	});

	it("cover one game, everything, and a restore, but not games removed by another device", async () => {
		await kvSet("account", { username: "ada" });
		const [a, b, c] = await three();
		await deleteSession(a.session.id);
		expect(await deletions()).toEqual([a.session.id]);
		await dropSessions([b.session.id]);
		expect(await deletions()).toEqual([a.session.id]);
		expect(await allQuestions()).toHaveLength(3);
		// Restoring a backup that holds only the first game: the third goes, the first is wanted again.
		await bulkPut([a.session], a.questions, null, true);
		expect(await deletions()).toEqual([c.session.id]);
		await deletionsDone([c.session.id]);
		await clearHistory();
		expect(await deletions()).toEqual([a.session.id]);
	});
});

describe("backup", () => {
	it("never contains an account's log-in or keys, and a file cannot plant one", async () => {
		await kvSet("settings", { theme: "dark" });
		await kvSet("account", { username: "ada", token: "SECRET" });
		await kvSet("deletions", ["x"]);
		const json = JSON.stringify(makeBackup([], [], await kvAll(), "t"));
		expect(json).not.toMatch(/SECRET|ada|deletions/);
		const planted = parseBackup(JSON.stringify({ ...JSON.parse(json), settings: { settings: {}, account: { token: "EVIL" } } }));
		expect(planted.ok && Object.keys(planted.settings)).toEqual(["settings"]);
	});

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

	it("rejects a session plan or game settings that the app could not open", () => {
		const { session, questions } = simulate(baseline, { start: 1000, count: 3 });
		const file = (plan: unknown, game: unknown) => parseBackup(JSON.stringify({ ...makeBackup([session], questions, {}, "t"), sessions: [{ ...session, plan }], settings: { settings: { theme: "dark", ...(game === undefined ? {} : { game }) } } }));
		for (const ok of [file(null, undefined), file(undefined, NORMAL), file({ reasons: [], components: [] }, { ...NORMAL, durationSec: 30 })]) expect(ok.ok).toBe(true);
		for (const plan of ["x", {}, { reasons: [] }, { components: [] }]) expect(file(plan, undefined)).toEqual({ ok: false, error: "Session 1: bad plan." });
		for (const game of ["x", null, { ...NORMAL, ops: {} }, { ...NORMAL, addA: { min: 9, max: 1 } }, { ...NORMAL, mulB: null }]) expect(file(null, game).ok, JSON.stringify(game)).toBe(false);
	});

	it("recomputes skill tags instead of trusting the file", () => {
		const a = simulate(baseline, { start: 1000, count: 3 });
		const b = makeBackup([a.session], a.questions, {}, "t");
		b.questions[0].skills = ["bogus"];
		const r = parseBackup(JSON.stringify(b));
		expect(r.ok && r.questions[0].skills[0]).not.toBe("bogus");
	});
});
