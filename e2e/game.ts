// Playing the game in end-to-end tests.
import { writeFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { NORMAL } from "../src/core/generate";
import { makeBackup } from "../src/data/backup";
import { baseline, simulate } from "../tests/sim";

export function solve(text: string): number {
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

/** Answer `n` more questions, in a game with `from` right so far. */
export async function answer(page: Page, n: number, from = 0): Promise<void> {
	for (let i = from; i < from + n; i++) {
		const text = (await page.locator(".g-problem").textContent())!;
		await page.locator(".g-input").pressSequentially(String(solve(text)));
		await expect(page.locator(".g-score")).toHaveText(`Score: ${i + 1}`);
	}
}

/** The backup buttons in Settings: add the games in a file, or replace everything with them. */
export const importInput = (page: Page, how: "merge" | "replace") => page.locator('input[type="file"][accept*="json"]').nth(how === "merge" ? 0 : 1);

/** Import two weeks of simulated history so the coach has something to work with. */
export async function withHistory(page: Page, file: string): Promise<void> {
	const DAY = 86_400_000;
	const runs = [12, 11, 10, 8, 5, 4, 3].map((ago, i) => simulate(baseline, { start: Date.now() - ago * DAY, count: 130, seed: 900 + i }));
	writeFileSync(file, JSON.stringify(makeBackup(runs.map((r) => r.session), runs.flatMap((r) => r.questions), {}, "e2e")));
	page.on("dialog", (d) => d.accept());
	await page.goto("/#/settings");
	await importInput(page, "replace").setInputFiles(file);
	await expect(page.locator("#toast")).toContainText("Imported 7 sessions");
}

/** The same with 120 plain games over eleven weeks, which the charts draw differently. */
export async function withMonths(page: Page, file: string): Promise<void> {
	const games = [];
	for (let d = 80; d >= 1; d -= 2) for (let k = 0; k < 3; k++) games.push(simulate(baseline, { start: Date.now() - d * 86_400_000 + k * 200_000, count: 45, seed: 10 * d + k }));
	writeFileSync(file, JSON.stringify(makeBackup(games.map((g) => ({ ...g.session, mode: "standard" as const, plan: null, durationSec: 120, settings: NORMAL, label: "Normal · 120 s" })), games.flatMap((g) => g.questions), {}, "test")));
	page.on("dialog", (d) => d.accept());
	await page.goto("/#/settings");
	await importInput(page, "merge").setInputFiles(file);
	await expect(page.locator("#toast")).toContainText("Imported 120 sessions");
}
