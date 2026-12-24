import { describe, expect, it } from "vitest";
import { isBucket } from "../src/core/buckets";
import { makeBackup, parseBackup } from "../src/data/backup";
import { buildCoach } from "../src/engine/coach";
import { describeStats, sharedStats } from "../src/engine/share";
import { baseline, simulate } from "./sim";

const DAY = 86_400_000;
const T0 = new Date(2026, 0, 5, 12).getTime();
const history = (days: number, count: number) => {
	const rs = Array.from({ length: days }, (_, i) => simulate(baseline, { start: T0 + i * DAY, count, seed: 700 + i }));
	return buildCoach(rs.flatMap((r) => r.questions), rs.map((r) => r.session), { now: T0 + days * DAY, daysPerWeek: 5 });
};

describe("anonymous stats", () => {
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

	it("can never be switched on by a backup file", () => {
		const out = makeBackup([], [], { settings: { theme: "dark", shareStats: true, shareId: "a".repeat(32) } }, "t");
		expect(JSON.stringify(out)).not.toMatch(/share/);
		const r = parseBackup(JSON.stringify({ ...out, settings: { settings: { shareStats: true, shareId: "b".repeat(32), theme: "light" } } }));
		expect(r.ok && r.settings).toEqual({ settings: { theme: "light" } });
	});
});
