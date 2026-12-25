// Someone's first minutes with the app, on a phone and inside another app: how soon they
// are playing, what the first results say, and what is there when they come back.
import { type Browser, devices, expect, type Page, test } from "@playwright/test";
import { APP } from "./ports";

const DAY = 86_400_000;
const START = new Date("2026-12-28T19:00:00Z");
const TIKTOK = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_40.0.0 BytedanceWebview/d8a21c6";
const sheet = (page: Page) => page.getByRole("dialog");
const home = (page: Page) => page.locator("#app");
const results = (page: Page) => page.locator("#overlay");
const short = (page: Page) => page.getByRole("button", { name: "Play for 30 seconds" });

/** A phone that has never opened the app, with a clock the test can move. */
async function newcomer(browser: Browser, use: object): Promise<Page> {
	const page = await (await browser.newContext({ ...use, baseURL: APP, storageState: { cookies: [], origins: [] } })).newPage();
	await page.clock.install({ time: START });
	await page.goto("/");
	return page;
}

/** Answer `n` questions, taking `ms` over each, and typing something else first if `slip`. */
async function answer(page: Page, n: number, ms: number, slip = false): Promise<void> {
	for (let i = 0; i < n; i++) {
		const [a, op, b] = (await page.locator(".g-problem").textContent())!.trim().split(" ");
		await page.clock.runFor(100); // the question is painted; then skip ahead, as WebKit is slow to draw every frame
		await page.clock.fastForward(ms - 100);
		if (slip) for (const wrong of ["99999", ""]) await page.locator(".g-input").fill(wrong);
		await page.locator(".g-input").fill(String(op === "+" ? +a + +b : op === "-" ? +a - +b : op === "×" ? +a * +b : +a / +b));
	}
}

test("a newcomer is one tap from a 30-second game, and nothing gets in the way first", async ({ browser }, info) => {
	const page = await newcomer(browser, info.project.use);
	await expect(short(page)).toBeInViewport();
	await expect(page.getByRole("button", { name: "Start the full game" })).toBeInViewport();
	await page.clock.runFor(5000); // however long they look at it
	await expect(sheet(page)).toHaveCount(0);
	await short(page).tap();
	await expect(page.locator(".g-input")).toBeFocused();
	await expect(page.locator(".g-time")).toHaveText("Time: 30");
	await answer(page, 6, 3000);
	await page.clock.fastForward(13_000);

	// It ended by itself, so it counts, and it says something about this game.
	await expect(results(page).locator(".hero")).toHaveText("6");
	await expect(results(page)).toContainText("Normal · 30 s");
	await expect(results(page)).toContainText("Your first score. That is the one to beat.");
	await expect(results(page)).toContainText("Your coach: 6 of 120 answers");
	await expect(results(page).getByRole("button", { name: "Play again" })).toBeInViewport();
	await expect(results(page).getByRole("button", { name: "Start the full game" })).toBeVisible();
	await expect(results(page)).toContainText("With errors");
	await results(page).getByRole("button", { name: "Play again" }).tap();
	await answer(page, 4, 3000);
	await page.clock.fastForward(19_000);
	await expect(results(page)).toContainText("Your best so far is 6.");
	await page.context().close();
});

test("the next day the score to beat is there, and the full game brings back the plain Start button", async ({ browser }, info) => {
	const page = await newcomer(browser, info.project.use);
	await short(page).tap();
	await answer(page, 5, 3000, true); // five, as a problem without a quicker first step is not brought back
	await page.clock.fastForward(16_000);
	await expect(results(page)).toContainText("Saved.");
	await expect(results(page)).toContainText(/Worth a second look.*wrong first/);
	await page.clock.setSystemTime(new Date(START.getTime() + DAY));
	await page.reload();
	await expect(home(page)).toContainText("Your score to beat: 5");
	await expect(home(page)).toContainText("Normal · 30 s");
	await expect(home(page)).toContainText("Your coach: 5 of 120 answers");
	await expect(home(page)).toContainText(/From last time.*wrong last time.*Try /);
	await page.clock.runFor(5000);
	await expect(sheet(page)).toHaveCount(0); // not before they have played today

	await page.getByRole("button", { name: "Start" }).first().tap();
	await expect(page.locator(".g-time")).toHaveText("Time: 120");
	await answer(page, 20, 3000);
	await page.clock.fastForward(61_000);
	await expect(results(page)).toContainText("Your first score."); // the first of this kind
	await page.getByRole("button", { name: "Done" }).tap();
	await expect(short(page)).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Start", exact: true }).first()).toBeInViewport();
	await expect(home(page)).toContainText("Your coach: 25 of 120 answers");
	await page.context().close();
});

test("leaving the full game early offers the short one", async ({ browser }, info) => {
	const page = await newcomer(browser, info.project.use);
	await page.getByRole("button", { name: "Start the full game" }).tap();
	await answer(page, 5, 3000);
	await page.getByRole("button", { name: "End game" }).tap();
	await expect(results(page)).toContainText("Interrupted, so this score is not kept for comparison. Your answers still count.");
	await results(page).getByRole("button", { name: "Play for 30 seconds" }).tap();
	await expect(page.locator(".g-time")).toHaveText("Time: 30");
	await page.context().close();
});

test("a first game cut short is recovered, and a second window during a game does not count it twice", async ({ browser }, info) => {
	const page = await newcomer(browser, info.project.use);
	const reopen = async () => {
		const p = await page.context().newPage();
		await p.clock.install({ time: new Date(START.getTime() + 60_000) });
		await p.goto("/");
		await expect(p.locator("#toast")).toContainText("Recovered answers");
		return p;
	};
	await short(page).tap();
	await answer(page, 4, 3000);
	await page.clock.runFor(1000);
	const second = await reopen();
	// Not a finished game, so there is no score to beat yet, but the answers count.
	await expect(home(second)).toContainText("How fast is your mental maths?");
	await expect(home(second)).toContainText("Your coach: 4 of 120 answers");
	await expect(short(second)).toBeInViewport();
	// The first window plays on to the end: the whole game takes the place of its part.
	await answer(page, 2, 3000);
	await page.clock.fastForward(13_000);
	await expect(results(page).locator(".hero")).toHaveText("6");
	await expect(results(page)).toContainText("Your first score. That is the one to beat.");
	await expect(results(page)).toContainText("Your coach: 6 of 120 answers");
	await second.reload();
	await expect(home(second)).toContainText("Your score to beat: 6");
	await expect(home(second)).toContainText("Your coach: 6 of 120 answers");
	await second.goto("/#/history");
	await expect(home(second).locator('a[href^="#/history/"]:not([href$="compare"])')).toHaveCount(1);
	// Closed in the middle of the next one: the results after that still compare with whole games only.
	await second.goto("/#/home");
	await short(second).tap();
	await answer(second, 3, 3000);
	await second.clock.runFor(1000);
	await second.close();
	const third = await reopen();
	await expect(home(third)).toContainText("Your score to beat: 6");
	await expect(home(third)).toContainText("Your coach: 9 of 120 answers");
	await short(third).tap();
	await answer(third, 7, 3000);
	await third.clock.fastForward(13_000);
	await expect(results(third)).toContainText("Your best so far. It was 6.");
	await page.context().close();
});

test("someone who is stuck is offered smaller numbers", async ({ browser }, info) => {
	const page = await newcomer(browser, info.project.use);
	await short(page).tap();
	await page.clock.fastForward(31_000);
	await expect(results(page)).toContainText("Nothing answered, so nothing was saved.");
	await results(page).getByRole("button", { name: "Try smaller numbers" }).tap();
	await expect(page.locator(".g-time")).toHaveText("Time: 30");
	await answer(page, 8, 2000);
	await page.clock.fastForward(15_000);
	await expect(results(page)).toContainText("Easy · 30 s");
	await page.getByRole("button", { name: "Done" }).tap();
	// Next time it offers the same again, and the full game is still the real one.
	await expect(home(page)).toContainText("Your score to beat: 8");
	await expect(home(page)).toContainText("Easy · 30 s");
	await page.context().close();
});

test("inside another app: playable at once on a short screen, then told how not to lose the games", async ({ browser }, info) => {
	const page = await newcomer(browser, { ...info.project.use, userAgent: TIKTOK, viewport: { width: 375, height: 553 } });
	await expect(short(page)).toBeInViewport({ ratio: 1 });
	await page.clock.runFor(5000);
	await expect(sheet(page)).toHaveCount(0);
	await short(page).tap();
	await answer(page, 5, 3000);
	await page.clock.fastForward(16_000);
	await expect(results(page)).toContainText("the app you are in may not keep your games");
	const how = results(page).getByRole("button", { name: "Open Zetadrill in Safari instead" });
	await expect(how).toBeInViewport({ ratio: 1 });
	await how.tap();
	await expect(sheet(page)).toContainText("Open in Safari");
	await expect(sheet(page)).toContainText("Your browser starts empty. To bring your game, make an account");
	// The way out of the results: the account page, not something hidden behind them.
	await sheet(page).getByRole("link", { name: "make an account" }).tap();
	await expect(sheet(page)).toHaveCount(0);
	await expect(results(page)).toBeHidden();
	await expect(page).toHaveURL(/#\/account/);
	// Having seen it, they are not shown it again by itself.
	await page.goto("/#/home");
	await page.clock.runFor(5000);
	await expect(sheet(page)).toHaveCount(0);
	await page.context().close();
});

test("a browser that blocks storage can still be played in", async ({ browser }) => {
	const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
	const context = await browser.newContext({ ...pixel, baseURL: APP, storageState: { cookies: [], origins: [] } });
	await context.addInitScript(() => {
		const no = () => {
			throw new DOMException("denied", "SecurityError");
		};
		Object.defineProperty(window, "indexedDB", { value: { open: no } });
		Object.defineProperty(window, "localStorage", { get: no });
	});
	const page = await context.newPage();
	await page.goto("/");
	await expect(home(page)).toContainText("not letting Zetadrill save anything");
	await short(page).tap();
	await expect(page.locator(".g-problem")).toHaveText(/\d+ [-+×÷] \d+/);
	await page.getByRole("button", { name: "End game" }).tap();
	await expect(results(page).getByRole("button", { name: "Try smaller numbers" })).toBeVisible();
	await results(page).getByRole("button", { name: "Play again" }).tap();
	await expect(page.locator("#game")).toBeVisible();
	await context.close();
});
