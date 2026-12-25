// Playing the game in end-to-end tests.
import { expect, type Page } from "@playwright/test";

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
