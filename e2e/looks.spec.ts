// How the app looks: the themes, and people's own pictures behind Home and behind the game.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { SKINS } from "../src/ui/skins";
import { answer, solve, withHistory, withMonths } from "./game";
import { openOwn, serveApp } from "./serve";

const THEMES = SKINS.filter((s) => s.id !== "classic");
const html = (page: Page) => page.locator("html");
const theme = (page: Page, name: string) => page.getByRole("group", { name: "Theme" }).getByRole("button", { name: new RegExp(`^${name}`) });
async function choose(page: Page, name: string): Promise<void> {
	await page.goto("/#/settings");
	await theme(page, name).click();
	await expect(theme(page, name)).toHaveAttribute("aria-pressed", "true");
}
const matching = (page: Page) => page.getByRole("button", { name: "Match the theme" });
async function start(page: Page): Promise<void> {
	await page.goto("/#/play");
	await page.getByRole("button", { name: "Start", exact: true }).first().click();
	await expect(page.locator("#game")).toBeVisible();
}
async function stop(page: Page): Promise<void> {
	await page.getByRole("button", { name: "End game" }).click();
	await page.getByRole("button", { name: "Done" }).click();
}
const css = (l: Locator, what: string) => l.evaluate((el, what) => getComputedStyle(el).getPropertyValue(what), what);
/** The colour of the browser's own bars, as rgb(). */
const bars = (page: Page) =>
	page.evaluate(() => {
		const el = document.body.appendChild(document.createElement("i"));
		el.style.color = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content;
		const colour = getComputedStyle(el).color;
		el.remove();
		return colour;
	});

test.describe("themes", () => {
	test("one tap applies a theme, and after a reload it is there before the app's own script runs", async ({ page }) => {
		await page.goto("/#/settings");
		await expect(theme(page, "Classic")).toHaveAttribute("aria-pressed", "true");
		await expect(html(page)).not.toHaveAttribute("data-skin");
		for (const { id, name } of THEMES) {
			await choose(page, name);
			await expect(html(page)).toHaveAttribute("data-skin", id);
			await expect(theme(page, "Classic")).toHaveAttribute("aria-pressed", "false");
			// The browser's bars carry on the colour of the page.
			expect(await bars(page), name).toBe(await css(page.locator("body"), "background-color"));
		}

		// Between the page being read and its scripts running: whatever is missing here would flash.
		await page.addInitScript(() => {
			document.addEventListener("readystatechange", () => {
				if (document.readyState !== "interactive") return;
				(window as any).early = { skin: document.documentElement.dataset.skin, play: document.documentElement.dataset.playSkin, running: document.querySelector("#tabs a") !== null };
			});
		});
		await choose(page, "Soroban");
		await page.reload();
		expect(await page.evaluate(() => (window as any).early)).toEqual({ skin: "soroban", running: false });
		await expect(theme(page, "Soroban")).toHaveAttribute("aria-pressed", "true");
		await matching(page).click();
		await expect(matching(page)).toHaveAttribute("aria-pressed", "true");
		await page.reload();
		expect(await page.evaluate(() => (window as any).early)).toEqual({ skin: "soroban", play: "", running: false });

		await choose(page, "Classic");
		await expect(html(page)).not.toHaveAttribute("data-skin");
		await page.reload();
		expect(await page.evaluate(() => (window as any).early)).toEqual({ running: false });
	});

	test("every page works in every theme, and none is wider than the phone", async ({ page }, info) => {
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await withHistory(page, info.outputPath("history.json"));
		for (const { name } of THEMES) {
			await choose(page, name);
			for (const view of ["home", "play", "train", "stats", "progress", "history", "account", "settings"]) {
				await page.goto(`/#/${view}`);
				await expect(page.locator("#app h1").first()).toBeVisible();
				if (view === "home") await expect(page.locator(".readout")).toHaveAttribute("aria-label", /^Last score 130\. Best 130\. Usually 130\. \d days? in a row\.$/);
				if (view === "home" || view === "progress") await expect(page.locator(".number-line svg")).toHaveAttribute("aria-label", /^You now: \d+\. Where you should be: \d+\. This week's goal: \d+\.$/);
				expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${name}, ${view}`).toBeLessThanOrEqual(0);
			}
		}
		expect(errors).toEqual([]);
	});

	test("months of games are drawn week by week in a theme too", async ({ page }, info) => {
		await withMonths(page, info.outputPath("months.json"));
		for (const name of ["Squared paper", "Scoreboard"]) {
			await choose(page, name);
			await page.goto("/#/home");
			const chart = page.locator("#app .chart", { has: page.locator(".legend") });
			await expect(chart.locator(".legend")).toContainText("You, week by week");
			await expect(chart.locator("path.you")).toBeVisible();
			await expect(chart.locator(".specks, .games")).toHaveCount(0);
			await page.goto("/#/progress");
			await expect(chart.first().locator(".legend")).toContainText("You, week by week");
			await expect(chart.first().locator(".specks circle")).toHaveCount(120);
		}
	});

	test("themes work offline, with their own lettering", async ({ page }) => {
		const server = await serveApp();
		await openOwn(page, server);
		await page.goto(`${server.url}#/settings`);
		await theme(page, "Scoreboard").click();
		await expect(html(page)).toHaveAttribute("data-skin", "scoreboard");
		await server.stop();
		await page.goto(`${server.url}#/home`);
		await page.reload();
		await expect(html(page)).toHaveAttribute("data-skin", "scoreboard");
		await expect(page.locator("#tabs")).toContainText("Stats");
		// Every font of every theme, since the next one may be chosen offline too. One that cannot be had is an error here.
		const loaded = await page.evaluate(async () => {
			const faces = await Promise.all([...document.fonts].map((f) => f.load()));
			return faces.map((f) => `${f.family.replaceAll('"', "")} ${f.status}`);
		});
		for (const family of ["Klee One", "M PLUS Rounded", "Zen Antique", "Big Shoulders", "Barlow", "Courier Prime"]) expect(loaded).toContain(`${family} loaded`);
		expect(loaded.filter((f) => !f.endsWith(" loaded"))).toEqual([]);
	});

	test("the play screen stays Classic, dark or light, until 'Match the theme' is chosen", async ({ page }) => {
		const look = async () => {
			await start(page);
			const game = page.locator("#game");
			const seen = { ground: await css(game, "background-color"), pattern: await css(game, "background-image"), text: await css(page.locator(".g-problem"), "color"), font: await css(page.locator(".g-problem"), "font-family"), input: await css(page.locator(".g-input"), "font-family"), bars: await bars(page) };
			await answer(page, 1);
			await stop(page);
			return seen;
		};
		await page.goto("/#/settings");
		const dark = await look();
		expect(dark).toMatchObject({ ground: "rgb(0, 0, 0)", text: "rgb(255, 255, 255)", pattern: "none", bars: "rgb(0, 0, 0)" });

		for (const name of ["Squared paper", "Carbon copy"]) {
			await choose(page, name);
			expect(await look(), name).toEqual(dark);
			// The pages are themselves again after the game.
			expect(await bars(page)).toBe(await css(page.locator("body"), "background-color"));
			expect(await bars(page)).not.toBe("rgb(0, 0, 0)");
		}
		await page.goto("/#/settings");
		await page.getByRole("button", { name: "Classic light" }).click();
		expect(await look()).toEqual({ ...dark, ground: "rgb(255, 255, 255)", text: "rgb(0, 0, 0)", bars: "rgb(255, 255, 255)" });

		await page.goto("/#/settings");
		await matching(page).click();
		await expect(matching(page)).toHaveAttribute("aria-pressed", "true");
		const matched = await look();
		expect(matched.ground).toBe(await css(page.locator("body"), "background-color"));
		expect(matched.bars).toBe(matched.ground);
		expect(matched.font).toContain("Courier Prime");
	});

	test("matching the theme moves and resizes nothing on the play screen", async ({ page }) => {
		/** Boxes have to be the same all round. Words may be wider or narrower, around the same middle; time and score only share a line on its side. */
		const measure = async () => {
			await page.goto("/#/play");
			await page.getByRole("button", { name: "With negatives" }).click();
			await start(page);
			const at = async (state: string) =>
				page.evaluate(async (state) => {
					const frame = () => new Promise(requestAnimationFrame);
					for (let i = 0; i < 3; i++) await frame(); // the app sets up the first question in one of these
					document.querySelector(".g-problem")!.textContent = "168 ÷ 12";
					document.querySelector(".g-hint")!.textContent = "Try 120 ÷ 12";
					document.querySelector<HTMLElement>(".g-pace")!.hidden = false;
					await document.fonts.ready;
					// The game follows the size of the window a moment later.
					while (document.querySelector("#game")!.clientHeight !== innerHeight) await frame();
					const r = (sel: string) => {
						const { x, y, width, height } = document.querySelector(`#game ${sel}`)!.getBoundingClientRect();
						return { x: Math.round(x * 2) / 2, y, width, height };
					};
					const box = (sel: string) => [sel, r(sel).x, r(sel).y, r(sel).width, r(sel).height];
					const words = (sel: string) => [sel, state === "on its side" && /time|score/.test(sel) ? "" : Math.round((r(sel).x + r(sel).width / 2) / 2) * 2, r(sel).y, r(sel).height];
					return [state, box(".game-head"), box(".game-close"), box(".g-input"), box(".g-sign"), box(".g-pace"), words(".g-time"), words(".g-score"), words(".g-problem"), words(".g-hint")];
				}, state);
			const upright = await at("upright");
			const { width, height } = page.viewportSize()!;
			await page.setViewportSize({ width: 852, height: 240 }); // on its side, with the keyboard up
			const flat = await at("on its side");
			await page.setViewportSize({ width, height });
			await stop(page);
			return [upright, flat];
		};
		const classic = await measure();
		for (const { name } of THEMES) {
			await choose(page, name);
			await matching(page).click();
			await expect(matching(page)).toHaveAttribute("aria-pressed", "true");
			expect(await measure(), name).toEqual(classic);
		}
	});
});

test.describe("own pictures", () => {
	/** A photo of one colour, made in the page itself. */
	async function photo(page: Page, colour: string, width = 600, height = 900) {
		const data = await page.evaluate(
			({ colour, width, height }) => {
				const c = Object.assign(document.createElement("canvas"), { width, height });
				const g = c.getContext("2d")!;
				g.fillStyle = colour;
				g.fillRect(0, 0, width, height);
				return c.toDataURL("image/png").split(",")[1];
			},
			{ colour, width, height },
		);
		return { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") };
	}
	const stored = (page: Page) =>
		page.evaluate(
			() =>
				new Promise<Record<string, unknown>>((done) => {
					const open = indexedDB.open("zetadrill");
					open.onsuccess = () => {
						const get = open.result.transaction("kv").objectStore("kv").get("settings");
						get.onsuccess = () => done(get.result);
					};
				}),
		);
	const box = (page: Page, name: "Home" | "Play screen") => page.getByRole("group", { name, exact: true });
	const slider = (page: Page, name: "Home" | "Play screen") => page.getByLabel(`Opacity of the picture for ${name}`);
	const behindHome = (page: Page) => page.locator("#backdrop");
	const behindGame = (page: Page) => page.locator("#game > .picture");
	async function add(page: Page, name: "Home" | "Play screen", colour: string, width?: number, height?: number): Promise<void> {
		const small = box(page, name).locator(".picture");
		const before = (await small.getAttribute("style"))!;
		await page.getByLabel(`Picture for ${name}`, { exact: true }).setInputFiles(await photo(page, colour, width, height));
		await expect(small).not.toHaveAttribute("style", before);
		await expect(box(page, name).getByRole("button", { name: "Remove" })).toBeVisible();
	}
	/** What is really in the picture an element shows: its size, and the colour in the middle. */
	const shown = (l: Locator) =>
		l.evaluate(async (el) => {
			const url = /url\("(.+)"\)/.exec((el as HTMLElement).style.backgroundImage)![1];
			const blob = await (await fetch(url)).blob();
			const img = await createImageBitmap(blob);
			const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
			const g = c.getContext("2d")!;
			g.drawImage(img, 0, 0);
			const [r, green, b] = g.getImageData(img.width >> 1, img.height >> 1, 1, 1).data;
			return { type: blob.type, width: img.width, height: img.height, colour: r > 200 ? "red" : green > 100 ? "green" : b > 200 ? "blue" : "?" };
		});

	test("one for Home and one for the play screen, each as strong as its slider says while it moves, and kept", async ({ page }) => {
		await page.goto("/#/settings");
		await expect(slider(page, "Home")).toHaveCount(0);
		await add(page, "Home", "red", 2400, 1200);
		await add(page, "Play screen", "blue");
		await expect(slider(page, "Home")).toHaveValue("40");
		await expect(slider(page, "Play screen")).toHaveValue("30");

		// Still held down: the browser reports every step, and only the end of it as a change.
		const drag = (name: "Home" | "Play screen", to: string) =>
			slider(page, name).evaluate((el: HTMLInputElement, to) => {
				el.value = to;
				el.dispatchEvent(new Event("input", { bubbles: true }));
			}, to);
		for (const to of ["55", "85"]) {
			await drag("Home", to);
			await expect(box(page, "Home")).toContainText(`Opacity ${to}%`);
			await expect(box(page, "Home").locator(".picture")).toHaveCSS("opacity", String(Number(to) / 100));
			await expect(behindHome(page)).toHaveCSS("opacity", String(Number(to) / 100));
		}
		await drag("Play screen", "20");
		await expect(behindGame(page)).toHaveCSS("opacity", "0.2");
		await expect(behindHome(page)).toHaveCSS("opacity", "0.85");
		await slider(page, "Home").press("ArrowRight");
		await slider(page, "Play screen").press("ArrowLeft");
		await expect(box(page, "Home")).toContainText("Opacity 90%");
		await expect(box(page, "Play screen")).toContainText("Opacity 15%");
		await expect.poll(() => stored(page)).toMatchObject({ homeOpacity: 90, playOpacity: 15 });

		await page.reload();
		await expect(slider(page, "Home")).toHaveValue("90");
		await expect(slider(page, "Play screen")).toHaveValue("15");
		await page.goto("/#/home");
		await expect(behindHome(page)).toBeVisible();
		await expect(behindHome(page)).toHaveCSS("opacity", "0.9");
		// A large photo is made smaller, in proportion.
		expect(await shown(behindHome(page))).toEqual({ type: "image/jpeg", width: 1600, height: 800, colour: "red" });
		expect(await shown(behindGame(page))).toEqual({ type: "image/jpeg", width: 600, height: 900, colour: "blue" });
	});

	test("the Home picture is on Home only, unless it is wanted on every page, and can be taken away", async ({ page }) => {
		await page.goto("/#/settings");
		const everywhere = page.getByLabel("Show the Home picture on every page");
		await expect(everywhere).toHaveCount(0);
		await add(page, "Home", "red");
		const on = async (view: string, there: boolean) => {
			await page.goto(`/#/${view}`);
			await expect(page.locator("#app h1").first()).toBeVisible();
			await expect(behindHome(page)).toBeVisible({ visible: there });
			// Text has a rim only where it stands on a picture.
			await expect(page.locator("#app")).toHaveCSS("text-shadow", there ? /rgb/ : "none");
		};
		await on("home", true);
		for (const view of ["play", "stats", "history", "settings"]) await on(view, false);
		await everywhere.check();
		await expect(behindHome(page)).toBeVisible();
		for (const view of ["play", "stats", "home", "settings"]) await on(view, true);
		await page.reload();
		await expect(behindHome(page)).toBeVisible();
		await everywhere.uncheck();
		await on("play", false);
		await on("home", true);

		await page.goto("/#/settings");
		await box(page, "Home").getByRole("button", { name: "Remove" }).click();
		await expect(box(page, "Home").getByRole("button", { name: "Choose a picture" })).toBeVisible();
		await expect(slider(page, "Home")).toHaveCount(0);
		await on("home", false);
		await page.reload();
		await on("home", false);
	});

	test("a file that is no picture is refused with a message, and the picture there was stays", async ({ page }) => {
		await page.goto("/#/settings");
		const wrong = { name: "holiday.jpg", mimeType: "image/jpeg", buffer: Buffer.from("this is not a picture") };
		await page.getByLabel("Picture for Home", { exact: true }).setInputFiles(wrong);
		await expect(page.locator("#toast")).toContainText("could not be used as a picture");
		await expect(box(page, "Home").getByRole("button", { name: "Choose a picture" })).toBeVisible();
		await add(page, "Home", "red");
		await page.getByLabel("Picture for Home", { exact: true }).setInputFiles(wrong);
		await expect(page.locator("#toast")).toContainText("could not be used as a picture");
		await page.goto("/#/home");
		expect(await shown(behindHome(page))).toMatchObject({ colour: "red" });
		await page.reload();
		expect(await shown(behindHome(page))).toMatchObject({ colour: "red" });
	});

	test("a game with a picture behind it plays as always, and only the game shows it", async ({ page }) => {
		await page.goto("/#/settings");
		await add(page, "Play screen", "blue");
		await page.goto("/#/home");
		await expect(behindHome(page)).toBeHidden();
		await page.getByRole("button", { name: "Start" }).first().click();
		await expect(behindGame(page)).toBeVisible();
		await expect(behindGame(page)).toHaveCSS("opacity", "0.3");
		await expect(page.locator(".g-input")).toBeFocused();
		await answer(page, 5);
		// A wrong answer is as red as ever, and a tap on the picture keeps the keyboard.
		const right = String(solve((await page.locator(".g-problem").textContent())!));
		await page.locator(".g-input").pressSequentially(right.replace(/.$/, (d) => String((Number(d) + 1) % 10)));
		await expect(page.locator(".g-input")).toHaveClass(/wrong/);
		await page.locator("#game").click({ position: { x: 40, y: 500 } });
		await expect(page.locator(".g-input")).toBeFocused();
		await page.locator(".g-input").fill("");
		await answer(page, 1, 5);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay .hero")).toHaveText("6");
		await expect(page.locator("#overlay")).toContainText("Saved");
	});

	test("'Use the Home picture' puts the same one behind the game, and each can then change by itself", async ({ page }) => {
		await page.goto("/#/settings");
		const same = page.getByRole("button", { name: "Use the Home picture" });
		await expect(same).toHaveCount(0);
		await add(page, "Home", "green");
		await same.click();
		await expect(box(page, "Play screen").getByRole("button", { name: "Remove" })).toBeVisible();
		await expect(same).toHaveCount(0);
		expect(await shown(behindGame(page))).toMatchObject({ colour: "green" });
		await add(page, "Home", "red");
		expect(await shown(box(page, "Home").locator(".picture"))).toMatchObject({ colour: "red" });
		await page.reload();
		expect(await shown(behindGame(page))).toMatchObject({ colour: "green" });
		await box(page, "Home").getByRole("button", { name: "Remove" }).click();
		await expect(slider(page, "Home")).toHaveCount(0);
		expect(await shown(behindGame(page))).toMatchObject({ colour: "green" });
	});

	test("resetting the app takes the pictures and the theme with it", async ({ page }) => {
		page.on("dialog", (d) => d.accept());
		await choose(page, "Adding machine");
		await add(page, "Home", "red");
		await add(page, "Play screen", "blue");
		await page.getByRole("button", { name: "Reset app" }).click();
		await expect(page.locator("#toast")).toContainText("App reset");
		await expect(html(page)).not.toHaveAttribute("data-skin");
		await expect(slider(page, "Home")).toHaveCount(0);
		await page.goto("/#/home");
		await expect(behindHome(page)).toBeHidden();
		await page.reload();
		await expect(page.locator("#app h1")).toBeVisible();
		await expect(behindHome(page)).toBeHidden();
		await expect(behindGame(page)).toHaveAttribute("hidden");
	});

	test("where nothing can be stored, a theme and a picture still show, and it says they will not last", async ({ page }) => {
		await page.addInitScript(() => {
			const refuse = () => {
				throw new DOMException("The operation is insecure.", "SecurityError");
			};
			Object.defineProperty(window, "localStorage", { get: refuse });
			IDBFactory.prototype.open = refuse;
		});
		await choose(page, "Soroban");
		await add(page, "Home", "red");
		await expect(page.locator("#toast")).toContainText("the picture goes when you close it");
		await page.goto("/#/home");
		await expect(behindHome(page)).toBeVisible();
	});
});
