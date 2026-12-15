import { expect, type Page, test } from "@playwright/test";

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
	for (let i = 0; i < 40; i++) {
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
	throw new Error("no negative question in 40 tries");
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
