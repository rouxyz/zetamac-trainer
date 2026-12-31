import { readFileSync } from "node:fs";
import { type Browser, devices, expect, type Page, test } from "@playwright/test";
import { bucketOf } from "../src/core/buckets";
import { beside } from "../tests/sim";
import { answer, importInput, solve, withHistory, withMonths } from "./game";
import { ACCOUNTS, APP } from "./ports";
import { openOwn, serveApp } from "./serve";

test.beforeEach(async ({ page }) => {
	await page.goto("/");
	await page.evaluate(async () => {
		localStorage.removeItem("zd-theme");
		await new Promise<void>((res) => {
			const r = indexedDB.deleteDatabase("zetadrill");
			r.onsuccess = r.onerror = r.onblocked = () => res();
		});
	});
	await page.reload();
});

test("quick start plays a Zetamac-style game, saves it, and shows it in history", async ({ page }) => {
	await page.getByRole("button", { name: "Start" }).first().click();
	await expect(page.locator("#game")).toBeVisible();
	await expect(page.locator(".g-input")).toBeFocused();
	await expect(page.locator(".g-time")).toHaveText(/Time: 1[12]\d/);
	await answer(page, 6);
	await expect(page.locator(".g-input")).toHaveValue("");
	await page.getByRole("button", { name: "End game" }).click();
	await expect(page.locator("#overlay .hero")).toHaveText("6");
	await expect(page.locator("#overlay")).toContainText(/Saved/);
	await page.getByRole("button", { name: "Done" }).click();
	await page.goto("/#/history");
	await expect(page.locator("#app")).toContainText("Normal · 120 s");
	// Survives a reload.
	await page.reload();
	await expect(page.locator("#app")).toContainText("Normal · 120 s");
});

test("wrong answers turn red and count as errors, and the answer is never shown", async ({ page }) => {
	await page.getByRole("button", { name: "Start" }).first().click();
	const text = (await page.locator(".g-problem").textContent())!;
	const ans = solve(text);
	const wrong1 = String(ans + 1);
	const input = page.locator(".g-input");
	await input.pressSequentially(wrong1.padStart(String(ans).length, "1"));
	await expect(input).toHaveClass(/wrong/);
	await input.fill("");
	for (const off of [2, 3, 4]) {
		await input.fill("");
		await input.pressSequentially(String(ans + off).padStart(String(ans).length, "1"));
		await expect(input).toHaveClass(/wrong/);
	}
	await expect(page.locator(".g-hint")).toHaveText("");
	await input.fill("");
	await input.pressSequentially(String(ans));
	await expect(page.locator(".g-score")).toHaveText("Score: 1");
	await expect(input).not.toHaveClass(/wrong/);
	await page.getByRole("button", { name: "End game" }).click();
	await expect(page.locator("#overlay")).toContainText("With errors");
	await page.locator("#overlay summary").click();
	await expect(page.locator("#overlay table")).toContainText(text);
	await page.goto("/#/settings");
	await expect(page.getByLabel(/Show the answer/)).toHaveCount(0);
});

test("countdown ends the game on time with a custom duration", async ({ page }) => {
	await page.goto("/#/play");
	const dur = page.getByLabel("Custom duration in seconds");
	await dur.fill("5");
	await dur.dispatchEvent("change");
	await expect(page.locator("#app")).toContainText("· 5 s");
	await page.getByRole("button", { name: "Start" }).first().click();
	await answer(page, 2);
	await expect(page.locator("#overlay .hero")).toHaveText("2", { timeout: 8000 });
	await expect(page.locator("#game")).toBeHidden();
	// Restore normal duration for other tests' expectations.
	await page.getByRole("button", { name: "Done" }).click();
});

test("a key pressed at the very moment time runs out still ends the game normally", async ({ page }) => {
	await page.getByRole("button", { name: "Start" }).first().click();
	await answer(page, 2);
	// The key arrives after the deadline but before the next frame, where the clock is normally checked.
	await page.evaluate(() => {
		const real = performance.now.bind(performance);
		performance.now = () => real() + 121_000;
		const input = document.querySelector<HTMLInputElement>(".g-input")!;
		input.value = "1";
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await expect(page.locator("#overlay .hero")).toHaveText("2", { timeout: 3000 });
	await expect(page.locator("#overlay")).toContainText("Saved.");
});

test("what is typed while the game is paused is not left behind in the answer box", async ({ page }) => {
	await page.getByRole("button", { name: "Start" }).first().click();
	const ans = String(solve((await page.locator(".g-problem").textContent())!));
	const visibility = (state: string) =>
		page.evaluate((state) => {
			Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
			document.dispatchEvent(new Event("visibilitychange"));
		}, state);
	await visibility("hidden");
	await visibility("visible");
	await expect(page.locator(".g-paused")).toBeVisible();
	await page.keyboard.type(ans);
	await page.locator(".g-paused").click();
	await expect(page.locator(".g-input")).toHaveValue("");
	await page.locator(".g-input").pressSequentially(ans);
	await expect(page.locator(".g-score")).toHaveText("Score: 1");
});

test("negative-answer mode shows a sign key that toggles minus", async ({ page }) => {
	await page.goto("/#/play");
	await page.getByRole("button", { name: "With negatives" }).click();
	await page.getByRole("button", { name: "Start" }).first().click();
	const sign = page.getByRole("button", { name: "Toggle minus sign" });
	await expect(sign).toBeVisible();
	// About 1 question in 16 is negative, so 200 tries all but rules out an unlucky run.
	for (let i = 0; i < 200; i++) {
		const ans = solve((await page.locator(".g-problem").textContent())!);
		if (ans < 0) {
			await page.locator(".g-input").pressSequentially(String(-ans));
			await sign.click();
			await expect(page.locator(".g-score")).toHaveText(`Score: ${i + 1}`);
			await expect(page.locator(".g-input")).toBeFocused();
			return;
		}
		await page.locator(".g-input").pressSequentially(String(ans));
		await expect(page.locator(".g-score")).toHaveText(`Score: ${i + 1}`);
	}
	throw new Error("no negative question in 200 tries");
});

test("works offline after the first visit", async ({ page, context }) => {
	const server = await serveApp();
	await openOwn(page, server);
	// The server really goes away. setOffline is on for the game only, so that the browser says it is offline:
	// in Playwright's WebKit it blocks pages and modules even when the service worker has them.
	await server.stop();
	await page.reload();
	await expect(page.locator("#tabs")).toContainText("Stats");
	await context.setOffline(true);
	await page.getByRole("button", { name: "Start" }).first().click();
	await answer(page, 3);
	await page.getByRole("button", { name: "End game" }).click();
	await expect(page.locator("#overlay")).toContainText("Saved");
	await page.getByRole("button", { name: "Done" }).click();
	await context.setOffline(false);
	await page.goto(`${server.url}#/stats`);
	await expect(page.locator("#app")).toContainText("Games played");
});

test("adaptive engine: calibration first, then explained sessions", async ({ page }) => {
	await page.goto("/#/train");
	await expect(page.locator("#app")).toContainText("Calibration game");
	await expect(page.locator("#app")).toContainText("What the system found");
	await page.getByRole("button", { name: "Accuracy", exact: true }).click();
	await expect(page.locator("#app")).toContainText("untimed");
	await page.getByRole("button", { name: "Start session" }).click();
	await expect(page.locator(".g-time")).toHaveText("Question: 1/30");
	await answer(page, 3);
	await page.getByRole("button", { name: "End game" }).click();
	await expect(page.locator("#overlay")).toContainText("Suggested next");
});

test("export then import (replace) restores data", async ({ page }) => {
	await page.getByRole("button", { name: "Start" }).first().click();
	await answer(page, 4);
	await page.getByRole("button", { name: "End game" }).click();
	await expect(page.locator("#overlay")).toContainText("Saved");
	await page.getByRole("button", { name: "Done" }).click();
	await page.goto("/#/settings");
	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export JSON" }).click();
	const file = await (await download).path();
	page.on("dialog", (d) => d.accept());
	await page.getByRole("button", { name: "Reset statistics" }).click();
	await expect(page.locator("#toast")).toContainText("Statistics reset");
	await page.goto("/#/history");
	await expect(page.locator("#app")).toContainText("No sessions yet");
	await page.goto("/#/settings");
	await importInput(page, "replace").setInputFiles(file!);
	await expect(page.locator("#toast")).toContainText("Imported 1 sessions");
	// Settings changed straight after a restore must stick.
	await page.getByRole("button", { name: "Light", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	await page.goto("/#/history");
	await expect(page.locator("#app")).toContainText("Normal · 120 s");
});

test("a game can be deleted from History, also where the browser's own pop-ups are blocked", async ({ page }, info) => {
	await withHistory(page, info.outputPath("history.json"));
	const games = page.locator('#app a[href^="#/history/"]:not([href$="compare"])');
	const ask = page.getByRole("dialog");
	const press = () => page.locator("#app").getByRole("button", { name: "Delete session" }).click();
	// What a page inside another app or a frame gets: no question, and "no" for an answer.
	await page.evaluate(() => void (window.confirm = () => false));
	await page.goto("/#/history");
	await expect(games).toHaveCount(7);
	const second = await games.nth(1).getAttribute("href");
	await games.nth(1).click();
	// On the first screen, not under the questions.
	await expect(page.locator("#app").getByRole("button", { name: "Delete session" })).toBeInViewport();

	// Every way of not meaning it.
	await press();
	await expect(ask).toContainText("Delete this session?");
	await ask.getByRole("button", { name: "Cancel" }).click();
	await expect(ask).toHaveCount(0);
	await press();
	await page.keyboard.press("Escape");
	await expect(ask).toHaveCount(0);
	await press();
	await expect(ask).toBeVisible();
	await page.goBack();
	await expect(ask).toHaveCount(0);
	await expect(games).toHaveCount(7);

	await games.nth(1).click();
	await press();
	await ask.getByRole("button", { name: "Delete session" }).click();
	await expect(page.locator("#toast")).toContainText("Session deleted");
	await expect(games).toHaveCount(6);
	await page.reload();
	await expect(games).toHaveCount(6);
	await expect(page.locator(`#app a[href="${second}"]`)).toHaveCount(0);
});

test("all tabs render without errors", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.getByRole("button", { name: "Start" }).first().click();
	await answer(page, 3);
	await page.getByRole("button", { name: "End game" }).click();
	await page.getByRole("button", { name: "Done" }).click();
	for (const tab of ["Play", "Train", "Stats", "History", "Settings", "Home"]) {
		await page.locator("#tabs").getByText(tab, { exact: true }).click();
		await expect(page.locator("#app h1").first()).toBeVisible();
	}
	await page.goto("/#/train/focus");
	await expect(page.locator("#app")).toContainText("Times tables");
	expect(errors).toEqual([]);
});

test("progress shows where you are, where you should be, and moves with the planned days", async ({ page }, info) => {
	await withHistory(page, info.outputPath("history.json"));
	await page.goto("/#/home");
	await expect(page.locator("#app")).toContainText("Where you should be");
	await page.getByRole("link", { name: "See all" }).click();
	const app = page.locator("#app");
	await expect(app).toContainText("This week's goal");
	await expect(app).toContainText("Where your points are");
	await expect(app.locator(".chart svg").first()).toBeVisible();
	await expect(app.locator(".legend")).toContainText("Forecast");
	const next = app.locator("h2", { hasText: "What comes next" }).locator("xpath=following-sibling::div[1]");
	const before = await next.textContent();
	await app.getByRole("button", { name: "2", exact: true }).click();
	await expect(next).not.toHaveText(before!);
	await page.reload();
	await expect(app.getByRole("button", { name: "2", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("months of games stay readable: a line by weeks, and specks instead of rings", async ({ page }, info) => {
	await withMonths(page, info.outputPath("months.json"));
	await page.goto("/#/home");
	const chart = page.locator("#app .chart").first();
	await expect(chart.locator(".legend")).toContainText("You, week by week");
	await expect(chart.locator(".specks, .games")).toHaveCount(0); // too small for them
	await page.goto("/#/progress");
	await expect(chart.locator(".specks circle")).toHaveCount(120);
	await expect(chart.locator(".games")).toHaveCount(0);
	// One bend a week, not one a day.
	const bends = (await chart.locator("path.you").getAttribute("d"))!.match(/[ML]/g)!.length;
	expect(bends).toBeGreaterThanOrEqual(11);
	expect(bends).toBeLessThanOrEqual(13);
	await page.goto("/#/stats");
	await expect(page.locator("#app")).toContainText("The line is the average of the last 10.");
	await expect(page.locator("#app .chart").first().locator(".speck")).toHaveCount(120);
});

test("a coach session shows a pace bar and a first step after a miss, and then asks another problem of that type, never the same one", async ({ page }, info) => {
	await withHistory(page, info.outputPath("history.json"));
	await page.goto("/#/train");
	await page.getByRole("button", { name: "Score builder" }).click();
	await expect(page.locator("#app")).toContainText("points per game");
	await expect(page.locator("#app")).toContainText("a different question of the same type");
	await page.getByRole("button", { name: "Start session" }).click();
	await expect(page.locator(".g-pace")).toBeVisible();
	const input = page.locator(".g-input");
	const parts = (text: string) => {
		const [a, sign, b] = text.trim().split(" ");
		return { a: +a, b: +b, op: ({ "+": "add", "-": "sub", "×": "mul", "÷": "div" } as const)[sign]! };
	};
	const type = (text: string) => bucketOf(parts(text).op, parts(text).a, parts(text).b);
	let missed = -1;
	const asked: string[] = [];
	for (let i = 0; i < 24; i++) {
		const text = (await page.locator(".g-problem").textContent())!;
		asked.push(text);
		const ans = solve(text);
		const { a, b, op } = parts(text);
		// Miss the first big multiplication, or addition that is easier to split: those always have a first step.
		if (missed < 0 && (op === "mul" ? Math.min(a, b) !== 10 && Math.max(a, b) > 12 : op === "add" && b % 10 !== 0 && a % 10 !== 0 && a > 10 && b > 10)) {
			missed = i;
			await input.pressSequentially(String(String(ans + 10).length === String(ans).length ? ans + 10 : ans - 10));
			await expect(page.locator(".g-hint")).toHaveText(/^Try .*\d/);
			await expect(page.locator(".g-hint")).not.toContainText(String(ans));
			await input.fill("");
		} else if (missed >= 0 && i === missed + 1) {
			// The key beside the right one, put right in the same breath. Not before the question has been painted: then there is no time to go by.
			await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
			await input.evaluate((el, tries) => {
				for (const x of tries) {
					(el as HTMLInputElement).value = x;
					el.dispatchEvent(new Event("input", { bubbles: true }));
				}
			}, [String(beside(ans)), "", String(ans)]);
			await expect(page.locator(".g-score")).toHaveText(`Score: ${i + 1}`);
			continue;
		}
		await input.pressSequentially(String(ans));
		await expect(page.locator(".g-score")).toHaveText(`Score: ${i + 1}`);
		if (missed >= 0 && i > missed + 8) break;
	}
	expect(missed).toBeGreaterThanOrEqual(0);
	expect(new Set(asked).size).toBe(asked.length);
	expect(asked.slice(missed + 4, missed + 7).map(type)).toContain(type(asked[missed]));
	await page.getByRole("button", { name: "End game" }).click();
	await expect(page.locator("#overlay")).toContainText("Projected Normal score");
	await expect(page.locator("#overlay")).toContainText("Beat the pace on");
	await expect(page.locator("#overlay")).toContainText("1 missed. The next question of the same type was right.");
	await expect(page.locator("#overlay")).toContainText("1 typo put right at once. It does not count as something to practise.");
	// Played again at once, it asks others.
	await page.getByRole("button", { name: "Repeat this session" }).click();
	for (let i = 0; i < 12; i++) {
		const text = (await page.locator(".g-problem").textContent())!;
		expect(asked).not.toContain(text);
		asked.push(text);
		await input.pressSequentially(String(solve(text)));
		await expect(page.locator(".g-score")).toHaveText(`Score: ${i + 1}`);
	}
});

test("standard games stay plain Zetamac: no pace bar and no method hints", async ({ page }, info) => {
	await withHistory(page, info.outputPath("history.json"));
	await page.goto("/#/home");
	await page.getByRole("button", { name: "Start" }).first().click();
	await expect(page.locator(".g-pace")).toBeHidden();
	const ans = solve((await page.locator(".g-problem").textContent())!);
	await page.locator(".g-input").pressSequentially(String(ans % 10 === 9 ? ans - 1 : ans + 1));
	await expect(page.locator(".g-input")).toHaveClass(/wrong/);
	await expect(page.locator(".g-hint")).toHaveText("");
});

const PASSWORD = "seven green kettles";
const uniqueName = () => `u${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.slice(0, 20);

async function fillSignUp(page: Page, name: string, o: { again?: string; letters?: string } = {}) {
	await page.getByLabel("Username").fill(name);
	await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
	await page.getByLabel("Confirm password").fill(o.again ?? PASSWORD);
	await expect(page.locator(".captcha")).toHaveAttribute("src", /^data:image/);
	await page.getByLabel("Type the letters in the picture").fill(o.letters ?? "mukape");
	await page.locator("form").getByRole("button", { name: "Create account" }).click();
}
async function logIn(page: Page, name: string, password = PASSWORD) {
	await page.goto("/#/account");
	await page.getByRole("button", { name: "Log in" }).first().click();
	await page.getByLabel("Username").fill(name);
	await page.getByLabel("Password", { exact: true }).fill(password);
	await page.locator("form").getByRole("button", { name: "Log in" }).click();
}

test.describe("accounts", () => {
	const games = (page: Page) => page.locator('#app a[href^="#/history/"]:not([href$="compare"])');
	async function playOne(page: Page, n: number) {
		await page.goto("/#/home");
		await page.getByRole("button", { name: "Start" }).first().click();
		await answer(page, n);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay")).toContainText("Saved");
		await page.getByRole("button", { name: "Done" }).click();
	}
	const synced = async (page: Page) => {
		await page.goto("/#/account");
		await page.getByRole("button", { name: "Sync now" }).click();
		await expect(page.getByRole("status").filter({ hasText: "Up to date" })).toBeVisible();
	};

	test("a game played on one device appears on another, both ways, and so does deleting it", async ({ page, browser }) => {
		const name = uniqueName();
		await playOne(page, 4);
		await page.goto("/#/settings");
		await page.getByRole("link", { name: /Same progress on every device/ }).click();
		await fillSignUp(page, name);
		await expect(page.locator("#app h1")).toHaveText(name);
		await expect(page.locator("#app")).toContainText("Up to date");

		const other = await (await browser.newContext()).newPage();
		other.on("dialog", (d) => d.accept());
		page.on("dialog", (d) => d.accept());
		await other.goto(`${APP}/#/home`);
		await other.getByRole("link", { name: "Log in to your account" }).click();
		await other.goto(`${APP}/#/account/login`);
		await other.getByLabel("Username").fill(name.toUpperCase());
		await other.getByLabel("Password", { exact: true }).fill(PASSWORD);
		await other.locator("form").getByRole("button", { name: "Log in" }).click();
		await expect(other.locator("#app h1")).toHaveText(name);
		await other.goto(`${APP}/#/history`);
		await expect(games(other)).toHaveCount(1);

		// Played on the second device; it goes up by itself.
		await playOne(other, 3);
		await expect(async () => {
			await synced(page);
			await page.goto("/#/history");
			await expect(games(page)).toHaveCount(2, { timeout: 500 });
		}).toPass({ timeout: 8000 });

		await games(page).first().click();
		await page.getByRole("button", { name: "Delete session" }).click();
		await page.getByRole("dialog").getByRole("button", { name: "Delete session" }).click();
		await expect(page.locator("#toast")).toContainText("Session deleted");
		await expect(games(page)).toHaveCount(1);
		await synced(page);
		await other.goto(`${APP}/#/account`);
		await other.getByRole("button", { name: "Sync now" }).click();
		await expect(other.locator("#app")).toContainText("Up to date");
		await other.goto(`${APP}/#/history`);
		await expect(games(other)).toHaveCount(1);
		// Still logged in after closing and opening the app.
		await other.reload();
		await other.goto(`${APP}/#/account`);
		await expect(other.locator("#app h1")).toHaveText(name);
		await other.context().close();
	});

	test("a game played on after a second window opened is whole on every device, and there once", async ({ page, context, browser }) => {
		const name = uniqueName();
		await page.goto("/#/account");
		await fillSignUp(page, name);
		await expect(page.locator("#app")).toContainText("Up to date");
		const turn = (state: string) =>
			page.evaluate((s) => {
				Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
				document.dispatchEvent(new Event("visibilitychange"));
			}, state);
		const scores = async (p: Page) => {
			await p.goto(`${APP}/#/history`);
			await p.reload();
			await expect(games(p).first()).toBeVisible();
			return games(p).evaluateAll((links) => links.map((a) => Number(a.lastElementChild!.textContent)).sort());
		};

		// The second window recovers what there is so far. It syncs that before the first one goes on, or only after it has finished.
		for (const [first, more, late] of [[3, 2, false], [2, 5, true]] as const) {
			await page.goto("/#/home");
			await page.getByRole("button", { name: "Start" }).first().click();
			await answer(page, first);
			await turn("hidden");
			const second = await context.newPage();
			await second.addInitScript((late) => {
				const { fetch } = window;
				(window as any).held = late;
				window.fetch = (url, init) => ((window as any).held && String(url).endsWith("/sync") ? Promise.reject(new TypeError("held back")) : fetch(url, init));
			}, late);
			await second.goto("/");
			await expect(second.locator("#toast")).toContainText("Recovered answers");
			if (!late) await synced(second);
			await turn("visible");
			await page.locator(".g-paused").click();
			await answer(page, more, first);
			await page.getByRole("button", { name: "End game" }).click();
			await expect(page.locator("#overlay")).toContainText("Saved");
			await page.getByRole("button", { name: "Done" }).click();
			await second.evaluate(() => void ((window as any).held = false));
			await synced(second);
			await second.close();
			await synced(page);
		}
		expect(await scores(page)).toEqual([5, 7]);
		const other = await (await browser.newContext()).newPage();
		await other.goto(APP);
		await other.goto(`${APP}/#/account/login`);
		await other.getByLabel("Username").fill(name);
		await other.getByLabel("Password", { exact: true }).fill(PASSWORD);
		await other.locator("form").getByRole("button", { name: "Log in" }).click();
		await expect(other.locator("#app h1")).toHaveText(name);
		await expect(other.locator("#app")).toContainText("Up to date");
		expect(await scores(other)).toEqual([5, 7]);
		await other.context().close();
	});

	test("sign-up checks the form, the letters and the name; a wrong password is refused", async ({ page }) => {
		const name = uniqueName();
		await page.goto("/#/account");
		await fillSignUp(page, name, { again: "something else" });
		await expect(page.getByRole("alert")).toContainText("not the same");
		await fillSignUp(page, name, { letters: "wrongs" });
		await expect(page.getByRole("alert")).toContainText("letters did not match");
		await expect(page.getByLabel("Type the letters in the picture")).toHaveValue("");
		await fillSignUp(page, name);
		await expect(page.locator("#app h1")).toHaveText(name);
		page.on("dialog", (d) => d.accept());
		await page.getByRole("button", { name: "Log out", exact: true }).click();
		await logIn(page, name, "not my password");
		await expect(page.getByRole("alert")).toContainText("Wrong username or password");
		await page.getByRole("button", { name: "Create account" }).click();
		await fillSignUp(page, name);
		await expect(page.getByRole("alert")).toContainText("taken");
		await logIn(page, name);
		await expect(page.locator("#app h1")).toHaveText(name);
	});

	test("changing the password logs the other device out without losing its games", async ({ page, browser }) => {
		const name = uniqueName();
		await page.goto("/#/account");
		await fillSignUp(page, name);
		await expect(page.locator("#app h1")).toHaveText(name);
		const ctx = await browser.newContext({ baseURL: APP });
		const other = await ctx.newPage();
		await logIn(other, name);
		await expect(other.locator("#app h1")).toHaveText(name);
		await page.getByLabel("Current password").fill(PASSWORD);
		await page.getByLabel("New password", { exact: true }).fill("eleven blue lamps");
		await page.getByLabel("Confirm new password").fill("eleven blue lamps");
		await page.getByRole("button", { name: "Change password" }).click();
		await expect(page.locator("#toast")).toContainText("Password changed");
		await playOne(other, 3);
		await other.goto("/#/account");
		await expect(other.locator("#app")).toContainText("has been logged out");
		await other.getByLabel("Password", { exact: true }).fill("eleven blue lamps");
		await other.locator("form").getByRole("button", { name: "Log in" }).click();
		await expect(other.locator("#app")).toContainText("Up to date");
		await synced(page);
		await page.goto("/#/history");
		await expect(games(page)).toHaveCount(1);
		await ctx.close();
	});

	test("log out and clear leaves nothing behind; deleting the account keeps this device's games", async ({ page }) => {
		const name = uniqueName();
		page.on("dialog", (d) => d.accept());
		await playOne(page, 3);
		await page.goto("/#/account");
		await fillSignUp(page, name);
		await expect(page.locator("#app h1")).toHaveText(name);
		await page.getByRole("button", { name: "Log out and clear this device" }).click();
		await expect(page.locator("#toast")).toContainText("Logged out");
		await page.goto("/#/history");
		await expect(page.locator("#app")).toContainText("No sessions yet");
		await logIn(page, name);
		await expect(page.locator("#app h1")).toHaveText(name);
		await page.goto("/#/history");
		await expect(games(page)).toHaveCount(1);
		await page.goto("/#/account");
		await page.locator("form").filter({ has: page.getByRole("button", { name: "Delete account" }) }).getByLabel("Password").fill(PASSWORD);
		await page.getByRole("button", { name: "Delete account" }).click();
		await expect(page.locator("#toast")).toContainText("Account deleted");
		await page.goto("/#/history");
		await expect(games(page)).toHaveCount(1);
		await logIn(page, name);
		await expect(page.getByRole("alert")).toContainText("Wrong username or password");
	});
});

test.describe("optional sharing", () => {
	type Sent = { path: string; body: any; auth: string | undefined };
	const watch = (page: Page): Sent[] => {
		const sent: Sent[] = [];
		page.on("request", (r) => {
			if (r.url().includes("/stats") && r.method() === "POST") sent.push({ path: new URL(r.url()).pathname, body: JSON.parse(r.postData() ?? "{}"), auth: r.headers().authorization });
		});
		return sent;
	};
	const answered = (page: Page, end: string) => page.waitForResponse((r) => r.url().endsWith(end) && r.request().method() === "POST");
	/** Make the app forget that it has shared today. */
	const nextDay = (page: Page) =>
		page.evaluate(() => new Promise<void>((done) => {
			const r = indexedDB.open("zetadrill");
			r.onsuccess = () => {
				const t = r.result.transaction("kv", "readwrite");
				t.objectStore("kv").put("", "sharedOn");
				t.oncomplete = () => {
					r.result.close();
					done();
				};
			};
		}));
	const pick = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

	test("averages: off by default, shown before sending, no name in them, deleted when switched off", async ({ page }, info) => {
		const sent = watch(page);
		await withHistory(page, info.outputPath("history.json"));
		await page.reload();
		await expect(pick(page, "Off")).toHaveAttribute("aria-pressed", "true");
		await expect(page.locator("#app")).toContainText("every question you were asked, what you typed"); // before choosing it
		await page.getByText("See exactly what each one shares").click();
		await expect(page.locator("#app")).toContainText("Practice days: 7");
		await page.waitForTimeout(3300); // the start-up check has run by now
		expect(sent).toEqual([]);

		const saved = answered(page, "/stats");
		await pick(page, "Averages").click();
		expect((await saved).status()).toBe(200);
		await expect(page.locator("#toast")).toContainText("Thank you"); // it has noted that today is done
		const { id, stats } = sent[0].body;
		expect(id).toMatch(/^[0-9a-f]{32}$/);
		expect(Object.keys(stats).sort()).toEqual(["curve", "days", "types", "v"]);
		// Still on after a reload, not sent twice in a day, and never any games.
		await page.reload();
		await expect(pick(page, "Averages")).toHaveAttribute("aria-pressed", "true");
		await page.waitForTimeout(3300);
		expect(sent.map((x) => x.path)).toEqual(["/stats"]);

		const gone = answered(page, "/stats/delete");
		await pick(page, "Off").click();
		expect((await gone).status()).toBe(200);
		expect(sent[sent.length - 1].body).toEqual({ id });
		await expect(page.locator("#toast")).toContainText("What you had shared was deleted");
		await expect(pick(page, "Off")).toHaveAttribute("aria-pressed", "true");
		expect(sent.every((x) => x.auth === undefined)).toBe(true);
	});

	test("everything: sends each game without ids or dates, follows deletions, and choosing less deletes it", async ({ page }, info) => {
		const sent = watch(page);
		await withHistory(page, info.outputPath("history.json"));
		await page.getByText("See exactly what each one shares").click();
		await expect(page.locator("#app")).toContainText(/\d+ games, \d+ questions/);
		const total = Number((await page.locator("#app").innerText()).match(/(\d+) games, \d+ questions/)![1]);
		await pick(page, "Everything").click();
		await expect(page.locator("#toast")).toContainText("Thank you");
		const games = sent.filter((x) => x.body.add).flatMap((x) => x.body.add);
		expect(games).toHaveLength(total);
		expect(games.map((x) => x.game.n)).toEqual(Array(total).fill(0)); // one a day
		const file = JSON.parse(readFileSync(info.outputPath("history.json"), "utf8"));
		const text = JSON.stringify(sent);
		for (const s of file.sessions) for (const secret of [s.id, String(s.startedAt)]) expect(text).not.toContain(secret);
		expect(sent.every((x) => x.auth === undefined)).toBe(true);
		const first = sent[0].body.id;

		// A game deleted here is deleted there, at the next daily run.
		await page.goto("/#/history");
		await page.locator('#app a[href^="#/history/"]:not([href$="compare"])').first().click();
		await page.getByRole("button", { name: "Delete session" }).click();
		await page.getByRole("dialog").getByRole("button", { name: "Delete session" }).click();
		await expect(page.locator("#toast")).toContainText("Session deleted");
		await nextDay(page);
		const removed = answered(page, "/stats/games");
		await page.reload();
		await removed;
		await expect.poll(() => sent.find((x) => x.body.remove?.length)?.body).toEqual({ id: sent[0].body.id, add: [], remove: [games[total - 1].g] });
		await page.goto("/#/settings");

		// Down to averages: everything goes, and averages start again under a new id.
		const again = answered(page, "/stats");
		await pick(page, "Averages").click();
		await again;
		expect(sent.some((x) => x.path === "/stats/delete" && x.body.id === first)).toBe(true);
		expect(sent[sent.length - 1].body.id).not.toBe(first);
		// Resetting statistics deletes what was shared, too.
		const second = sent[sent.length - 1].body.id;
		const wiped = answered(page, "/stats/delete");
		await page.getByRole("button", { name: "Reset statistics" }).click();
		await wiped;
		expect(sent[sent.length - 1].body).toEqual({ id: second });
		// The old id is finished for good.
		const r = await page.request.post(`${ACCOUNTS}/stats`, { data: { id: first, stats: sent[0].body.stats }, headers: { Origin: APP } });
		expect(r.status()).toBe(410);
	});

	test("switching off on one device switches off the other, even one that changed its settings meanwhile", async ({ page, browser }, info) => {
		const name = uniqueName();
		await withHistory(page, info.outputPath("history.json"));
		await pick(page, "Everything").click();
		await expect(page.locator("#toast")).toContainText("Thank you");
		await page.goto("/#/account");
		await fillSignUp(page, name);
		await expect(page.locator("#app")).toContainText("Up to date");
		const other = await (await browser.newContext(info.project.use)).newPage();
		await other.goto("/");
		await logIn(other, name);
		await expect(other.locator("#app")).toContainText("Up to date");
		await other.goto("/#/settings");
		await expect(pick(other, "Everything")).toHaveAttribute("aria-pressed", "true");
		await other.context().setOffline(true);

		await page.goto("/#/settings");
		const gone = answered(page, "/stats/delete");
		await pick(page, "Off").click();
		await gone;
		await other.getByLabel("Pace bar in coach sessions").click(); // newer settings, still with sharing on
		const sent = watch(other);
		await nextDay(other);
		await other.context().setOffline(false);
		await expect.poll(async () => {
			await other.goto("/#/home");
			await other.goto("/#/settings");
			return pick(other, "Off").getAttribute("aria-pressed");
		}, { timeout: 10_000 }).toBe("true");
		expect(sent.filter((x) => x.body.add)).toEqual([]);
		await other.context().close();
	});
});

test.describe("asking about sharing", () => {
	const sheet = (page: Page) => page.getByRole("dialog");
	const saved = (page: Page) => page.evaluate(() => localStorage.getItem("zd-share"));
	const asked = "Help make Zetadrill better?";
	/** Someone new, who has dealt with the Home Screen guide unless `guide`. */
	const newcomer = async (browser: Browser, use: object, guide = false) => {
		const localStorage = guide ? [] : [{ name: "zd-install", value: "done" }];
		const page = await (await browser.newContext({ ...use, storageState: { cookies: [], origins: [{ origin: APP, localStorage }] } })).newPage();
		const sent: string[] = [];
		page.on("request", (r) => void (r.url().includes("/stats") && r.method() === "POST" && sent.push(new URL(r.url()).pathname)));
		await page.goto("/");
		return { page, sent };
	};
	async function play(page: Page) {
		await page.getByRole("button", { name: "Start" }).first().click();
		await answer(page, 1);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay")).toContainText("Saved");
	}
	const finish = (page: Page) => page.getByRole("button", { name: "Done" }).click();

	test("comes up after the second game, never over one, and 'No thanks' is final", async ({ browser }, info) => {
		const { page, sent } = await newcomer(browser, info.project.use);
		await play(page);
		await finish(page);
		await page.waitForTimeout(1200);
		await expect(sheet(page)).toHaveCount(0);
		await play(page);
		await page.waitForTimeout(1200);
		await expect(sheet(page)).toHaveCount(0); // not over the results
		await finish(page);
		await expect(sheet(page)).toContainText(asked);
		await expect(sheet(page)).toContainText("what you typed");
		await expect(sheet(page)).toContainText("Ask a parent first");
		await expect(sheet(page).getByRole("link", { name: "Send feedback" })).toHaveAttribute("href", /\/issues$/);
		await page.screenshot({ path: info.outputPath("ask.png") });
		await sheet(page).getByRole("button", { name: "No thanks" }).click();
		await expect(sheet(page)).toHaveCount(0);
		expect(await saved(page)).toBe("done");
		await page.reload();
		await page.waitForTimeout(1200);
		await expect(sheet(page)).toHaveCount(0);
		await page.goto("/#/settings");
		await expect(page.getByRole("button", { name: "Off", exact: true })).toHaveAttribute("aria-pressed", "true");
		expect(sent).toEqual([]);
		await page.context().close();
	});

	test("closing it without an answer shares nothing and asks once more, a week later; a choice is kept", async ({ browser }, info) => {
		const { page, sent } = await newcomer(browser, info.project.use);
		for (let i = 0; i < 2; i++) {
			await play(page);
			await finish(page);
		}
		await expect(sheet(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(sheet(page)).toHaveCount(0);
		await page.reload();
		await page.waitForTimeout(1200);
		await expect(sheet(page)).toHaveCount(0);
		expect(sent).toEqual([]);

		await page.evaluate((t) => localStorage.setItem("zd-share", String(t)), Date.now() - 8 * 86_400_000);
		await page.reload();
		await play(page);
		await finish(page);
		await sheet(page).getByRole("button", { name: "Share averages only" }).click();
		await expect(page.locator("#toast")).toContainText("Thank you");
		expect(await saved(page)).toBe("done");
		await page.goto("/#/settings");
		await expect(page.getByRole("button", { name: "Averages", exact: true })).toHaveAttribute("aria-pressed", "true");
		await page.context().close();
	});

	test("waits its turn behind the Home Screen guide, and leaves people who already share alone", async ({ browser }, info) => {
		const { page } = await newcomer(browser, info.project.use, true);
		await play(page);
		await finish(page);
		await expect(sheet(page)).toContainText("Home Screen");
		await sheet(page).getByRole("button", { name: "Got it" }).click();
		// One a visit: the second game does not bring up another.
		await play(page);
		await finish(page);
		await page.waitForTimeout(1200);
		await expect(sheet(page)).toHaveCount(0);
		await page.reload();
		await play(page);
		await finish(page);
		await expect(sheet(page)).toContainText(asked);
		await sheet(page).getByRole("button", { name: "Share everything" }).click();
		await expect(page.locator("#toast")).toContainText("Thank you");
		// Switched off later: that is an answer too.
		await page.evaluate(() => localStorage.removeItem("zd-share"));
		await page.reload();
		await expect.poll(() => saved(page)).toBe("done");
		await page.context().close();
	});
});

test("counting players: sends a daily random number and nothing else, and 'Leave me out' stops it", async ({ browser }, info) => {
	const context = await browser.newContext(info.project.use);
	// The app does not count automated browsers such as this one.
	await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
	const page = await context.newPage();
	const sent: { body: any; auth: string | undefined }[] = [];
	const left: any[] = [];
	context.on("request", (r) => {
		if (!r.url().endsWith("/here") || r.method() !== "POST") return;
		const body = JSON.parse(r.postData()!);
		if (body.gone) left.push(body);
		else sent.push({ body, auth: r.headers().authorization });
	});
	const ok = page.waitForResponse((r) => r.url().endsWith("/here") && r.request().method() === "POST");
	await page.goto("/");
	expect((await ok).status()).toBe(200);
	expect(sent).toEqual([{ body: { day: Math.floor(Date.now() / 86_400_000), k: expect.stringMatching(/^[0-9a-f]{16}$/), gap: null }, auth: undefined }]);
	const mark = () => page.evaluate(() => JSON.parse(localStorage.getItem("zd-here") ?? "null"));
	await expect.poll(async () => (await mark())?.last).toBe(sent[0].body.day);

	await page.evaluate(async () => void (await navigator.serviceWorker.ready)); // so that it is in charge from the next load on
	// The next day: a new number, and only how long it has been.
	await page.evaluate(() => {
		const m = JSON.parse(localStorage.getItem("zd-here")!);
		localStorage.setItem("zd-here", JSON.stringify({ ...m, day: m.day - 3, last: m.last - 3 }));
	});
	await page.reload();
	await expect.poll(() => sent.length).toBe(2);
	expect(sent[1].body).toEqual({ day: sent[0].body.day, k: expect.any(String), gap: 3 });
	expect(sent[1].body.k).not.toBe(sent[0].body.k);

	// Put away and brought back, as when switching apps: it says so each time, as the same visitor.
	const same = { day: sent[1].body.day, k: sent[1].body.k };
	/** Do something that should say goodbye. (It can show up twice here: the service worker sends it too.) */
	const leaving = async (how: () => Promise<unknown>) => {
		left.length = 0;
		await how();
		await expect.poll(() => left.length).toBeGreaterThan(0);
		for (const x of left) expect(x).toEqual({ ...same, gone: true });
	};
	const turn = (state: string) => page.evaluate((s) => {
		Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
		document.dispatchEvent(new Event("visibilitychange"));
	}, state);
	await leaving(() => turn("hidden"));
	await turn("visible");
	await expect.poll(() => sent.length).toBe(3);
	expect(sent[2].body).toMatchObject(same);
	// Really leaving the page. Chrome needs the service worker's help for that, and only then can this test see it.
	await page.waitForFunction(() => !!navigator.serviceWorker.controller);
	await leaving(() => page.goto("about:blank"));
	await page.goto("/");
	await expect.poll(() => sent.length).toBe(4);

	await page.goto("/#/settings");
	await leaving(() => page.getByRole("button", { name: "Leave me out" }).click());
	await expect.poll(mark).toBeNull();
	// Changing your mind does not make you someone new.
	await page.getByRole("button", { name: "Count me again" }).click();
	await expect.poll(() => sent.length).toBe(5);
	expect(sent[4].body).toMatchObject(same);
	await page.getByRole("button", { name: "Leave me out" }).click();
	await expect.poll(mark).toBeNull();
	await page.reload();
	await page.waitForTimeout(1000);
	expect(sent).toHaveLength(5);
	expect(await mark()).toBeNull();
	await context.close();
});

test("the app says it is a beta and where to report problems", async ({ page }) => {
	await page.goto("/");
	await expect(page.locator("#app h1")).toContainText("Beta");
	await page.goto("/#/settings");
	await expect(page.locator("#app")).toContainText(/Version [\d.]+ beta/);
	await expect(page.getByRole("link", { name: "Report a problem" })).toHaveAttribute("href", /github\.com\/rouxyz\/zetamac-trainer\/issues$/);
});

test.describe("Add to Home Screen tutorial", () => {
	const DAY = 86_400_000;
	const fresh = { storageState: { cookies: [], origins: [] } };
	const sheet = (page: Page) => page.getByRole("dialog");
	const saved = (page: Page) => page.evaluate(() => localStorage.getItem("zd-install"));
	/** It waits until a game has been played. */
	const play = async (page: Page) => {
		await page.getByRole("button", { name: "Start" }).first().click();
		await answer(page, 1);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay")).toContainText("Saved");
		await page.getByRole("button", { name: "Done" }).click();
	};

	test("comes up on an iPhone, never over a game, once more a week later, and then stays away", async ({ browser }, info) => {
		const page = await (await browser.newContext({ ...info.project.use, ...fresh })).newPage();
		await page.goto("/");
		// Straight into a game: it waits.
		await page.getByRole("button", { name: "Start" }).first().click();
		await answer(page, 2);
		await page.waitForTimeout(1200);
		await expect(sheet(page)).toHaveCount(0);
		await page.getByRole("button", { name: "End game" }).click();
		await page.getByRole("button", { name: "Done" }).click();
		await expect(sheet(page)).toContainText("Add Zetadrill to your Home Screen");
		await expect(sheet(page).locator("li")).toHaveCount(3);
		await expect(sheet(page)).toContainText("Open as Web App");
		// The app starts empty on iPhone, so it says how to bring the game along.
		await expect(sheet(page)).toContainText("To bring your game, make an account");
		await sheet(page).getByRole("button", { name: "Not now" }).click();
		await expect(sheet(page)).toHaveCount(0);
		await page.reload();
		await page.waitForTimeout(1200);
		await expect(sheet(page)).toHaveCount(0);

		await page.evaluate((t) => localStorage.setItem("zd-install", String(t)), Date.now() - 8 * DAY);
		await page.reload();
		await play(page);
		await sheet(page).getByRole("button", { name: "Not now" }).click();
		await expect.poll(() => saved(page)).toBe("done");
		// Still there when wanted.
		await page.goto("/#/settings");
		await expect(page.locator("#app")).toContainText("Open as Web App");
		await page.context().close();
	});

	test("Android gets its own steps, and one tap when the browser offers it", async ({ browser }) => {
		const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
		const page = await (await browser.newContext({ ...pixel, ...fresh, baseURL: APP })).newPage();
		await page.goto("/");
		await play(page);
		await expect(sheet(page)).toContainText("Install and create shortcut");
		await expect(sheet(page)).not.toContainText("separate");
		await page.evaluate(() => {
			const e = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt: async () => void ((window as any).asked = true), userChoice: Promise.resolve({ outcome: "accepted" }) });
			window.dispatchEvent(e);
		});
		await expect(sheet(page).getByRole("button", { name: "Got it" })).toHaveCount(0);
		await sheet(page).getByRole("button", { name: "Add to Home Screen" }).click();
		await expect(sheet(page)).toHaveCount(0);
		expect(await page.evaluate(() => (window as any).asked)).toBe(true);
		expect(await saved(page)).toBe("done");

		// Added from the browser's own menu while the steps are open.
		await page.evaluate(() => localStorage.removeItem("zd-install"));
		await page.reload();
		await play(page);
		await expect(sheet(page)).toBeVisible();
		await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
		await expect(sheet(page)).toHaveCount(0);
		expect(await saved(page)).toBe("done");
		await page.context().close();
	});

	test("inside another app it points to the real browser; on a computer or once installed it stays away", async ({ browser }, info) => {
		const open = async (o: object, installed = false) => {
			const page = await (await browser.newContext({ ...info.project.use, ...fresh, ...o })).newPage();
			if (installed) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
			await page.goto("/");
			await play(page);
			return page;
		};
		const [inApp, computer, app] = await Promise.all([
			open({ userAgent: `${info.project.use.userAgent!.replace(/ Version.*/, "")} Mobile/15E148 Twitter for iPhone/11.40` }),
			open({ userAgent: devices["Desktop Chrome"].userAgent, isMobile: false }),
			open({}, true),
		]);
		await expect(sheet(inApp)).toContainText("Open in Safari");
		await expect(sheet(inApp).getByRole("button", { name: "Copy link" })).toBeVisible();
		await computer.waitForTimeout(1200);
		for (const page of [computer, app]) {
			await expect(sheet(page)).toHaveCount(0);
			await page.goto("/#/settings");
		}
		await expect(computer.getByText("On Android")).toBeVisible();
		await expect(app.locator("#app")).toContainText("running as an app");
		for (const page of [inApp, computer, app]) await page.context().close();
	});
});
