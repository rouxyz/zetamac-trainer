import { describe, expect, it } from "vitest";
import { isBucket } from "../src/core/buckets";
import { makeBackup, parseBackup } from "../src/data/backup";
import { buildCoach } from "../src/engine/coach";
import { createWorker, MAX_SHARE_PUSH, MAX_SHARED_GAMES } from "../server/accounts";
import { localDatabase } from "../server/dev";
import { MAX_GAMES, nextBatch, PUSH } from "../src/account/share";
import { NORMAL, PRESETS, seeded, standardQuestion } from "../src/core/generate";
import type { GameSettings, SessionKind, SessionPlan } from "../src/core/types";
import { describeGame, describeStats, sharedGame, type SharedGame, sharedStats } from "../src/engine/share";
import { baseline, simulate } from "./sim";

const DAY = 86_400_000;
const T0 = new Date(2026, 0, 5, 12).getTime();
const history = (days: number, count: number) => {
	const rs = Array.from({ length: days }, (_, i) => simulate(baseline, { start: T0 + i * DAY, count, seed: 700 + i }));
	return buildCoach(rs.flatMap((r) => r.questions), rs.map((r) => r.session), { now: T0 + days * DAY, daysPerWeek: 5 });
};

let db = localDatabase();
function shareServer() {
	db = localDatabase();
	const worker = createWorker();
	const post = async (path: string, body: unknown) => {
		const r = await worker.fetch(new Request(`https://api.test${path}`, { method: "POST", body: JSON.stringify(body) }), { DB: db, ORIGINS: "" });
		return (await r.json()) as Record<string, any>;
	};
	return { post };
}

describe("optional sharing", () => {
	it("hold exactly the documented fields: rounded numbers and problem types, nothing else", () => {
		const s = sharedStats(history(8, 150))!;
		expect(Object.keys(s).sort()).toEqual(["curve", "days", "types", "v"]);
		expect(s.days).toBe(8);
		for (const [k, v] of Object.entries(s.types)) {
			expect(isBucket(k)).toBe(true);
			expect(v).toHaveLength(3);
			expect([v[0] % 10, v[1] % 50, v[2] % 5]).toEqual([0, 0, 0]);
		}
		for (const [x, y] of s.curve) expect([Number.isInteger(x * 2), Number.isInteger(y)]).toEqual([true, true]);
		// No dates, session ids or question texts in any form.
		const text = JSON.stringify(s);
		expect(text).not.toMatch(/sim-|\d{9,}|[×÷]|2026/);
		expect(text.length).toBeLessThan(2500);
		expect(describeStats(s).join(" ")).toMatch(/Practice days: 8.*right first time/);
	});

	it("wait for 100 answers, and leave out types with too few", () => {
		expect(sharedStats(history(1, 60))).toBeNull();
		const c = history(1, 120);
		const s = sharedStats(c)!;
		for (const l of c.leaks) if (l.n < 10) expect(s.types[l.bucket.key]).toBeUndefined();
	});

	it("shared games show the practice but no dates, ids or names", () => {
		const { session, questions } = simulate(baseline, { start: T0 + 3 * DAY, count: 40, seed: 5 });
		questions[0].wrong = [12, 4_111_111_111_111_111];
		const g = sharedGame(session, questions, T0 + 3 * DAY - 61 * 60_000, 4321);
		expect(Object.keys(g).sort()).toEqual(["d", "focus", "gap", "kind", "n", "normal", "q", "quit", "score", "sec"]);
		expect(g).toMatchObject({ gap: 60, kind: "standard", sec: 120, quit: 0, normal: 1 });
		expect(g.q).toHaveLength(40);
		// A long number typed by mistake (a card or phone number, say) is never shared.
		expect(g.q[0].slice(7)).toEqual([12]);
		const text = JSON.stringify(g);
		for (const secret of [session.id, String(session.startedAt), String(session.startedAt).slice(0, 7), session.label, session.appVersion]) expect(text).not.toContain(secret);
		// The gap between two games survives the shift, the date does not.
		const later = simulate(baseline, { start: T0 + 8 * DAY, count: 5, seed: 6 });
		expect(sharedGame(later.session, later.questions, session.endedAt, 4321)).toMatchObject({ d: g.d + 5, gap: null });
		expect(g.d).not.toBe(Math.floor(session.startedAt / DAY));
		expect(describeGame(g)).toMatch(/^standard session, 40 questions: \d+ [+\-×÷] \d+ in \d/);
	});

	it("every kind of game the app can make is accepted by the server unchanged", async () => {
		const wide = { min: 0, max: 100_000 };
		const extreme: GameSettings = { ops: { add: true, sub: true, mul: true, div: true }, addA: wide, addB: wide, mulA: { min: 1, max: 100_000 }, mulB: { min: 1, max: 100_000 }, negatives: true, durationSec: 3600 };
		const made: SharedGame[] = [];
		const add = (s: GameSettings, over: object, count = 30) => {
			const rng = seeded(made.length + 1);
			const { session, questions } = simulate(baseline, { start: T0, count, seed: made.length + 1, next: () => standardQuestion(s, rng) });
			questions[1].wrong = [-7, 0, 3, 4, 5, 6, 7];
			Object.assign(questions[2], { solved: false, rtMs: null, firstInputMs: null, reliable: false, targetMs: 1234.5 });
			made.push(sharedGame({ ...session, settings: s, durationSec: s.durationSec, ...over }, questions, null, 9999));
		};
		for (const p of PRESETS) add(p.settings, {});
		add(extreme, {}, 1900);
		const kinds: SessionKind[] = ["calibration", "checkpoint", "builder", "method", "weakness", "speed", "accuracy", "retention", "focus", "mixed"];
		const focus = ["n.mul.12", "n.div.fact", "n.sub.2", "sub.noborrow", "sub.negative", "mul.near10", "div.d12", "mixed", "<b>"];
		for (const kind of kinds) add(NORMAL, { durationSec: null, plan: { kind, components: focus.map((skill) => ({ skill, weight: 1, role: "focus" })) } as unknown as SessionPlan });
		expect(made[made.length - 1].focus).toEqual(focus.slice(0, 6));

		const { post } = shareServer();
		const id = "a1".repeat(16);
		await post("/stats", { id, stats: sharedStats(history(1, 120)) });
		const waiting = made.map((game, i) => ({ g: i.toString(16).padStart(32, "0"), game }));
		while (waiting.length) expect(await post("/stats/games", { id, add: nextBatch(waiting) })).toEqual({});
		expect((await post("/stats/games", { id })).have).toHaveLength(made.length);
		const stored = (await db.prepare("SELECT data FROM shared_games ORDER BY g").all<{ data: string }>()).results.map((r) => JSON.parse(r.data));
		// Same content, apart from halves in the pace target.
		expect(stored).toEqual(made);
	});

	it("are sent in batches the server takes", () => {
		expect([PUSH, MAX_GAMES]).toEqual([MAX_SHARE_PUSH, MAX_SHARED_GAMES]);
		const game = (n: number) => ({ game: { q: Array(n).fill([1]) } as unknown as SharedGame });
		const sizes = (xs: { game: SharedGame }[]) => xs.map((x) => x.game.q.length);
		const waiting = [2000, 1500, 1000, 5000, ...Array(45).fill(60)].map(game);
		const batches: number[][] = [];
		while (waiting.length) batches.push(sizes(nextBatch(waiting)));
		expect(batches.map((b) => b.length)).toEqual([2, 1, 1, 20, 20, 5]);
	});

	it("can never be switched on by a backup file", () => {
		const out = makeBackup([], [], { settings: { theme: "dark", shareStats: true, shareFull: true, shareId: "a".repeat(32), countMe: true } }, "t");
		expect(JSON.stringify(out)).not.toMatch(/share|countMe/);
		const r = parseBackup(JSON.stringify({ ...out, settings: { settings: { shareStats: true, shareFull: true, shareId: "b".repeat(32), countMe: true, theme: "light" } } }));
		expect(r.ok && r.settings).toEqual({ settings: { theme: "light" } });
	});
});
