import { writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { makeBackup } from "../src/data/backup";
import { baseline, simulate } from "../tests/sim";

function solve(text: string): number {
	const [a, op, b] = text.trim().split(" ");
	const x = Number(a);
	const y = Number(b);
	switch (op) {
		case "+":
			return x + y;
		case "-":
			return x - y;
		case "×":
			return x * y;
		case "÷":
			return x / y;
	}
	throw new Error(`cannot parse ${text}`);
}

async function answer(page: Page, n: number): Promise<void> {
	for (let i = 0; i < n; i++) {
		const text = (await page.locator(".g-problem").textContent())!;
		await page.locator(".g-input").pressSequentially(String(solve(text)));
		await expect(page.locator(".g-score")).toHaveText(`Score: ${i + 1}`);
	}
}

test.beforeEach(async ({ page }) => {
	await page.goto("/");
	await page.evaluate(async () => {
		localStorage.clear();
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

test("wrong answers turn red, count as errors, and reveal after two tries", async ({ page }) => {
	await page.getByRole("button", { name: "Start" }).first().click();
	const text = (await page.locator(".g-problem").textContent())!;
	const ans = solve(text);
	const wrong1 = String(ans + 1);
	const input = page.locator(".g-input");
	await input.pressSequentially(wrong1.padStart(String(ans).length, "1"));
	await expect(input).toHaveClass(/wrong/);
	await input.fill("");
	await input.pressSequentially(String(ans + 2).padStart(String(ans).length, "1"));
	await expect(page.locator(".g-hint")).toHaveText(`Answer: ${ans}`);
	await input.fill("");
	await input.pressSequentially(String(ans));
	await expect(page.locator(".g-score")).toHaveText("Score: 1");
	await expect(input).not.toHaveClass(/wrong/);
	await page.getByRole("button", { name: "End game" }).click();
	await expect(page.locator("#overlay")).toContainText("With errors");
	await page.locator("#overlay summary").click();
	await expect(page.locator("#overlay table")).toContainText(text);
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
	await page.evaluate(() => navigator.serviceWorker.ready);
	await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
	await context.setOffline(true);
	await page.reload();
	await expect(page.locator("#tabs")).toContainText("Stats");
	await page.getByRole("button", { name: "Start" }).first().click();
	await answer(page, 3);
	await page.getByRole("button", { name: "End game" }).click();
	await expect(page.locator("#overlay")).toContainText("Saved");
	await page.getByRole("button", { name: "Done" }).click();
	await page.goto("/#/stats");
	await expect(page.locator("#app")).toContainText("Games played");
	await context.setOffline(false);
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
	await page.locator('input[type="file"]').nth(1).setInputFiles(file!);
	await expect(page.locator("#toast")).toContainText("Imported 1 sessions");
	// Settings changed straight after a restore must stick.
	await page.getByRole("button", { name: "Light", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	await page.goto("/#/history");
	await expect(page.locator("#app")).toContainText("Normal · 120 s");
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

/** Import two weeks of simulated history so the coach has something to work with. */
async function withHistory(page: Page, file: string): Promise<void> {
	const DAY = 86_400_000;
	const runs = [12, 11, 10, 8, 5, 4, 3].map((ago, i) => simulate(baseline, { start: Date.now() - ago * DAY, count: 130, seed: 900 + i }));
	writeFileSync(file, JSON.stringify(makeBackup(runs.map((r) => r.session), runs.flatMap((r) => r.questions), {}, "e2e")));
	page.on("dialog", (d) => d.accept());
	await page.goto("/#/settings");
	await page.locator('input[type="file"]').nth(1).setInputFiles(file);
	await expect(page.locator("#toast")).toContainText("Imported 7 sessions");
}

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

test("a coach session shows a pace bar, a first step after a miss, and brings the miss back", async ({ page }, info) => {
	await withHistory(page, info.outputPath("history.json"));
	await page.goto("/#/train");
	await page.getByRole("button", { name: "Score builder" }).click();
	await expect(page.locator("#app")).toContainText("points per game");
	await page.getByRole("button", { name: "Start session" }).click();
	await expect(page.locator(".g-pace")).toBeVisible();
	const input = page.locator(".g-input");
	let missed = "";
	const asked: string[] = [];
	for (let i = 0; i < 24; i++) {
		const text = (await page.locator(".g-problem").textContent())!;
		asked.push(text);
		const ans = solve(text);
		const [a, op, b] = text.split(" ");
		// Miss the first big multiplication or borrow-free-to-split subtraction: those always have a first step.
		if (!missed && (op === "×" ? Math.min(+a, +b) !== 10 && Math.max(+a, +b) > 12 : op === "+" && +b % 10 !== 0 && +a % 10 !== 0 && +a > 10 && +b > 10)) {
			missed = text;
			await input.pressSequentially(String(ans % 10 === 9 ? ans - 1 : ans + 1));
			await expect(page.locator(".g-hint")).toHaveText(/^Try .*\d/);
			await expect(page.locator(".g-hint")).not.toContainText(String(ans));
			await input.fill("");
		}
		await input.pressSequentially(String(ans));
		await expect(page.locator(".g-score")).toHaveText(`Score: ${i + 1}`);
		if (missed && asked.length - asked.indexOf(missed) > 9) break;
	}
	expect(missed).not.toBe("");
	expect(asked.filter((t) => t === missed).length).toBe(2);
	await page.getByRole("button", { name: "End game" }).click();
	await expect(page.locator("#overlay")).toContainText("Projected Normal score");
	await expect(page.locator("#overlay")).toContainText("Beat the pace on");
	await expect(page.locator("#overlay")).toContainText("1 missed, 1 put right");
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

test("scrolling reminder: off by default, set up in Settings, offered once after the day's drill", async ({ page }) => {
	const off = page.getByRole("link", { name: "Switch off today's alarm" });
	const playFiveSeconds = async () => {
		await page.goto("/#/play");
		await page.getByLabel("Custom duration in seconds").fill("5");
		await page.getByLabel("Custom duration in seconds").dispatchEvent("change");
		await page.getByRole("button", { name: "Start" }).first().click();
		await answer(page, 16);
		await expect(page.locator("#overlay")).toContainText("Suggested next", { timeout: 9000 });
	};
	await playFiveSeconds();
	await expect(off).toHaveCount(0);
	await page.getByRole("button", { name: "Done" }).click();
	await page.goto("/#/settings");
	await page.getByRole("link", { name: /Alarm when you open X or TikTok/ }).click();
	await page.getByRole("button", { name: "One finished game" }).click();
	await expect(page.getByRole("link", { name: "Send a test" })).toHaveAttribute("href", /^shortcuts:\/\/run-shortcut\?name=Zetadrill%20Done&input=text&text=test$/);
	// The optional call: only a ten-digit number gives a request, and it is not kept.
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	const number = page.getByLabel("Your /call-me number");
	await number.fill("12345");
	await page.getByRole("button", { name: "Copy request" }).click();
	await expect(page.locator("#toast")).toContainText("10 digits");
	await number.fill("555 000 1234");
	await page.getByRole("button", { name: "Copy request" }).click();
	await expect(page.locator("#toast")).toContainText("Request copied");
	const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
	expect(copied.params.arguments.to).toBe("5550001234");
	// Survives a reload, and the drill already done today counts.
	await page.reload();
	await expect(page.getByRole("button", { name: "One finished game" })).toHaveAttribute("aria-pressed", "true");
	await expect(number).toHaveValue("");
	await page.goto("/#/home");
	await expect(off).toHaveAttribute("href", /text=\d{4}-\d{2}-\d{2}$/);
	// Chromium has no Shortcuts app, so stop the navigation but keep the app's own handler.
	await off.evaluate((a) => a.addEventListener("click", (e) => e.preventDefault()));
	await off.click();
	await expect(off).toHaveCount(0);
	await page.reload();
	await expect(page.locator("#app")).toContainText("Next session");
	await expect(off).toHaveCount(0);
});
