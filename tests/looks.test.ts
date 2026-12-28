// How the app looks: themes, opacities and people's own pictures. All of it belongs to
// the device, so none of it may reach an account, a backup file or the next person.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBackup, parseBackup } from "../src/data/backup";
import { numberLine } from "../src/ui/charts";
import { bigNumber, readout, soroban, type Standing } from "../src/ui/readout";
import { SKINS, skinOf } from "../src/ui/skins";
import { type AppSettings, DEFAULT_SETTINGS } from "../src/ui/store";
import { cloud, device, lost } from "./device";

vi.setConfig({ testTimeout: 30_000 });
afterEach(() => vi.unstubAllGlobals());

const PASSWORD = "correct horse";
const LOOK = { theme: "light", skin: "soroban", playSkin: true, homeOpacity: 75, playOpacity: 15, pictureEverywhere: true } satisfies Partial<AppSettings>;
const PICTURE = { type: "image/jpeg", bytes: new TextEncoder().encode("PICTURE").buffer };
const names = Object.keys(LOOK) as (keyof typeof LOOK)[];

describe("how the app looks stays on the device", () => {
	it("changing any of it uploads nothing and does not make this device's settings the newest", async () => {
		const c = cloud();
		const d = await device(c);
		await d.signUp("ada", PASSWORD);
		const { onLocalChange } = await import("../src/ui/store");
		const somethingToSend = vi.fn();
		onLocalChange(somethingToSend);
		const [at, items] = [await d.kvGet("settingsAt"), await c.rows("SELECT MAX(seq) FROM items")];
		for (const k of names) {
			Object.assign(d.store.settings, { [k]: LOOK[k] });
			await d.saveSettings();
		}
		await d.syncNow();
		expect(somethingToSend).not.toHaveBeenCalled();
		expect(await c.rows("SELECT MAX(seq) FROM items")).toBe(items);
		expect(await d.kvGet("settingsAt")).toBe(at);
		expect(await d.kvGet("settings")).toMatchObject(LOOK);
		// Any other setting is sent, so the silence above means something.
		d.store.settings.highlightWrong = false;
		await d.saveSettings();
		await d.syncNow();
		expect(somethingToSend).toHaveBeenCalledOnce();
		expect(await c.rows("SELECT MAX(seq) FROM items")).toBeGreaterThan(items);
	});

	it("is not in what an account gets, and what comes from another device does not change it", async () => {
		const c = cloud();
		const phone = await device(c);
		await phone.signUp("ada", PASSWORD);
		Object.assign(phone.store.settings, LOOK, { daysPerWeek: 3 });
		await phone.saveSettings();
		expect(Object.keys((await phone.storedSettings()).values).filter((k) => k in LOOK)).toEqual([]);
		await phone.syncNow();

		const laptop = await device(c);
		Object.assign(laptop.store.settings, { skin: "carbon", homeOpacity: 20 });
		await laptop.saveSettings();
		await laptop.logIn("ada", PASSWORD);
		expect(laptop.store.settings).toMatchObject({ daysPerWeek: 3, theme: "dark", skin: "carbon", playSkin: false, homeOpacity: 20, playOpacity: DEFAULT_SETTINGS.playOpacity, pictureEverywhere: false });
		// Not even if a changed app or a later version did send them.
		const { adoptSettings } = await import("../src/ui/store");
		await adoptSettings({ ...LOOK, daysPerWeek: 6 }, Date.now() + 1000);
		expect(await laptop.kvGet("settings")).toMatchObject({ daysPerWeek: 6, theme: "dark", skin: "carbon", playSkin: false, homeOpacity: 20 });
	});

	it("a theme this version does not know is shown as Classic", async () => {
		for (const s of SKINS) expect(skinOf(s.id)).toBe(s);
		for (const id of ["", "neon", "constructor", undefined as unknown as string]) expect(skinOf(id).id).toBe("classic");
		const d = await device(cloud());
		const root = document.documentElement;
		Object.assign(d.store.settings, { skin: "carbon", playSkin: true });
		await d.saveSettings();
		expect(root.dataset).toMatchObject({ skin: "carbon", playSkin: "" });
		// As after going back to an older version, or from a backup of a newer one.
		await d.kvSet("settings", { skin: "neon", playSkin: true });
		await d.loadSettings();
		expect(root.dataset).toEqual({ theme: "dark" });
	});
});

describe("people's own pictures", () => {
	const withPictures = async (d: Awaited<ReturnType<typeof device>>) => {
		await d.kvSet("picture:home", PICTURE);
		await d.kvSet("picture:play", PICTURE);
	};
	const kept = async (d: Awaited<ReturnType<typeof device>>) => Object.keys(await d.kvAll()).filter((k) => k.startsWith("picture"));

	it("are never in a backup file, and a file cannot bring one", async () => {
		const d = await device(cloud());
		await withPictures(d);
		await d.saveSettings();
		const file = JSON.parse(JSON.stringify(makeBackup([], [], await d.kvAll(), "t")));
		expect(Object.keys(file.settings)).toEqual(["settings"]);
		expect(JSON.stringify(file)).not.toMatch(/picture:|image\/jpeg|bytes/);
		file.settings["picture:home"] = { type: "image/svg+xml", bytes: "x" };
		const read = parseBackup(JSON.stringify(file));
		expect(read.ok && Object.keys(read.settings)).toEqual(["settings"]);
	});

	it("go with everything else on 'Log out and clear this device', but not if that is refused", async () => {
		const c = cloud();
		const d = await device(c);
		await d.signUp("ada", PASSWORD);
		await withPictures(d);
		c.net.before = lost;
		await expect(d.logOut(true)).rejects.toThrow();
		expect(await kept(d)).toEqual(["picture:home", "picture:play"]);
		c.net.before = async () => {};
		await d.logOut(true);
		expect(await kept(d)).toEqual([]);
	});

	it("go with the last person's games when someone else logs in, and stay when the same person is back", async () => {
		const c = cloud();
		const other = await device(c);
		await other.signUp("bob", PASSWORD);
		const d = await device(c);
		await d.signUp("ada", PASSWORD);
		await withPictures(d);
		await d.logOut(false);
		await d.logIn("ada", PASSWORD);
		expect(await kept(d)).toEqual(["picture:home", "picture:play"]);
		await d.logOut(false);
		await d.logIn("bob", PASSWORD, true);
		expect(await kept(d)).toEqual([]);
	});

	it("stay on a plain log-out, and go when the app is reset", async () => {
		const d = await device(cloud());
		await d.signUp("ada", PASSWORD);
		await withPictures(d);
		await d.logOut(false);
		expect(await kept(d)).toEqual(["picture:home", "picture:play"]);
		Object.assign(d.store.settings, LOOK);
		await d.saveSettings();
		await d.resetApp();
		expect(await kept(d)).toEqual([]);
		expect(d.store.settings).toMatchObject({ theme: "dark", skin: "classic", playSkin: false, homeOpacity: 40, playOpacity: 30, pictureEverywhere: false });
	});
});

/** Just enough of a page to build elements in and look at them. */
class El {
	attrs: Record<string, string> = {};
	children: (El | string)[] = [];
	constructor(readonly tag: string) {}
	set className(v: string) {
		this.attrs.class = v;
	}
	setAttribute(k: string, v: string) {
		this.attrs[k] = v;
	}
	appendChild(c: El | string) {
		this.children.push(c);
	}
	append(...cs: (El | string)[]) {
		this.children.push(...cs);
	}
	get text(): string {
		return this.children.map((c) => (typeof c === "string" ? c : c.text)).join("");
	}
	all(cls: string): El[] {
		return this.children.flatMap((c) => (typeof c === "string" ? [] : [...((c.attrs.class ?? "").split(" ").includes(cls) ? [c] : []), ...c.all(cls)]));
	}
}
const drawn = (el: Element) => el as unknown as El;

describe("ways of showing a score", () => {
	beforeEach(() => {
		vi.stubGlobal("document", { createElement: (t: string) => new El(t), createElementNS: (_: string, t: string) => new El(t), createTextNode: (t: string) => t });
	});

	/** Where a bead begins and ends from top to bottom, from the paths it is drawn with. */
	function extent(bead: El): [number, number] {
		const ys: number[] = [];
		for (const p of bead.children as El[])
			for (const [, command, args] of p.attrs.d.matchAll(/([A-Z])([^A-Z]*)/g)) {
				const ns = args.split(/[ ,]+/).filter(Boolean).map(Number);
				if (command === "V") ys.push(...ns);
				else if (command !== "H") ys.push(...ns.filter((_, i) => i % 2 === 1));
			}
		return [Math.min(...ys), Math.max(...ys)];
	}
	const middle = (bead: El) => {
		const xs = (bead.children as El[]).flatMap((p) => [...p.attrs.d.matchAll(/[ML](-?[\d.]+),/g)].map((m) => Number(m[1])));
		return (Math.min(...xs) + Math.max(...xs)) / 2;
	};

	/** What someone who knows a soroban reads: beads that lie against the beam count, five above it and one each below. */
	function read(svg: El): string {
		const beam = svg.all("ab-beam")[0].attrs;
		const [top, bottom] = [Number(beam.y), Number(beam.y) + Number(beam.height)];
		return svg
			.all("ab-rod")
			.map((rod) => {
				const beads = svg.all("ab-bead").filter((b) => Math.abs(middle(b) - Number(rod.attrs.x1)) < 5);
				expect(beads).toHaveLength(5);
				const lying = beads.map((b) => ({ b, at: extent(b) })).sort((p, q) => p.at[0] - q.at[0]);
				const [five, ...ones] = lying;
				expect(five.at[1]).toBeLessThanOrEqual(top + 0.5);
				expect(ones[0].at[0]).toBeGreaterThanOrEqual(bottom - 0.5);
				const touching = [];
				if (top - five.at[1] < 5) touching.push(five);
				let edge = bottom;
				for (const one of ones) {
					expect(one.at[0]).toBeGreaterThanOrEqual(edge - 0.5); // beads cannot overlap
					if (one.at[0] - edge < 5) touching.push(one);
					else break;
					edge = one.at[1];
				}
				// The beads that count are also the ones drawn to stand out.
				expect(beads.filter((b) => b.attrs.class.split(" ").includes("on")).length).toBe(touching.length);
				return (touching.includes(five) ? 5 : 0) + touching.filter((t) => t !== five).length;
			})
			.join("");
	}

	it("the soroban shows every number from 0 to 999, on three rods and on seven", () => {
		for (let n = 0; n <= 999; n++) {
			expect(read(drawn(soroban(n, 3)))).toBe(String(n).padStart(3, "0"));
			if (n % 7 === 0) expect(read(drawn(soroban(n)))).toBe(String(n).padStart(7, "0"));
		}
	});

	const standing = (scores: number[], streak: number): Standing => {
		const sorted = [...scores].sort((a, b) => a - b);
		return { scores, last: scores.at(-1) ?? null, best: scores.length ? sorted[sorted.length - 1] : null, typical: scores.length ? sorted[sorted.length >> 1] : null, streak };
	};

	it("every theme tells a screen reader the same plain sentence, also before the first game", () => {
		for (const { id } of SKINS) {
			const label = (st: Standing) => {
				const { attrs } = drawn(readout(id, st));
				expect(attrs.role).toBe("img");
				return attrs["aria-label"];
			};
			expect(label(standing([], 0))).toBe("No score yet.");
			expect(label(standing([0], 1))).toBe("Last score 0. Best 0. Usually 0. 1 day in a row.");
			expect(label(standing([41, 52, 47], 12))).toBe("Last score 47. Best 52. Usually 47. 12 days in a row.");
			expect(label({ ...standing([41, 52], 0), typical: 46.5 })).toBe("Last score 52. Best 52. Usually 47. 0 days in a row.");
		}
	});

	it("nothing in a drawing is ever 'null' or 'NaN', and the last score is there to read", () => {
		for (const { id } of SKINS)
			for (const st of [standing([], 0), standing([0], 1), standing([7], 1), standing([98, 104, 100], 3), standing([41, 52, 47], 2)]) {
				const { text } = drawn(readout(id, st));
				expect(text, id).not.toMatch(/null|NaN|undefined/);
				if (st.last !== null) expect(text, id).toContain(String(st.last));
			}
	});

	it("a big number has one element for each digit", () => {
		expect(drawn(bigNumber(105)).children.map((c) => (c as El).text)).toEqual(["1", "0", "5"]);
		expect(drawn(bigNumber(0)).text).toBe("0");
	});

	it("the number line says where you stand in words too, with or without a goal", () => {
		const label = (...args: Parameters<typeof numberLine>) => (drawn(numberLine(...args)).children[0] as El).attrs["aria-label"];
		expect(label(54.6, 56.2, 57)).toBe("You now: 55. Where you should be: 56. This week's goal: 57.");
		expect(label(54.6, null, null)).toBe("You now: 55.");
	});
});
