// What tends to go wrong on an iPhone, as far as a test can bring it about. The rest is
// in the checklist in docs/TESTING.md.
import { expect, type Page, test } from "@playwright/test";
import { answer, withHistory } from "./game";
import { openOwn, type OwnServer, serveApp } from "./serve";

const start = (page: Page) => page.getByRole("button", { name: "Start" }).first();

test.describe("updates", () => {
	let server: OwnServer;
	test.beforeEach(async () => {
		server = await serveApp();
	});
	test.afterEach(() => server.stop());
	const bar = (page: Page) => page.getByRole("button", { name: "Update ready" });
	/** Publish a version, bring the app back from the background (which is when it looks), and wait for the download. */
	async function publish(page: Page, name: string): Promise<void> {
		server.release(name);
		await page.evaluate(async () => {
			(window as any).before = (await navigator.serviceWorker.ready).waiting;
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await expect.poll(() => page.evaluate(async () => {
			const { waiting } = await navigator.serviceWorker.ready;
			return !!waiting && waiting !== (window as any).before;
		})).toBe(true);
	}

	test("a first visit is never told there is an update, even while the page is busy", async ({ page }) => {
		// A busy page, such as a phone's on its first load, hears of the service worker's first
		// steps late. In WebKit the worker is in charge by then, as if it were replacing an older one.
		await page.addInitScript(() => {
			const { register } = ServiceWorkerContainer.prototype;
			ServiceWorkerContainer.prototype.register = async function (...args) {
				const registration = await register.apply(this, args);
				const end = performance.now() + 1500;
				const busy = () => {
					const until = performance.now() + 120;
					while (performance.now() < until);
					if (performance.now() < end) setTimeout(busy);
				};
				setTimeout(busy);
				return registration;
			};
		});
		await openOwn(page, server);
		await page.waitForTimeout(1500);
		await expect(bar(page)).toHaveCount(0);
	});

	test("a new version is offered, stays out of a game, and one tap loads it", async ({ page }) => {
		await openOwn(page, server);
		await publish(page, "two");
		await expect(bar(page)).toBeVisible();
		// Not over a game, where tapping it would also close the keyboard.
		await start(page).click();
		await answer(page, 2);
		await expect(bar(page)).toBeHidden();
		await page.getByRole("button", { name: "End game" }).click();
		await page.getByRole("button", { name: "Done" }).click();
		await expect(bar(page)).toBeVisible();
		await expect(page.locator("body")).not.toHaveAttribute("data-release");
		await bar(page).click();
		await expect(page.locator("body")).toHaveAttribute("data-release", "two");
		await expect(bar(page)).toHaveCount(0);
		await page.goto(`${server.url}#/history`);
		await expect(page.locator("#app")).toContainText("Normal · 120 s");
	});

	test("the offer still works when a second new version arrives before it is taken", async ({ page }) => {
		await openOwn(page, server);
		await publish(page, "two");
		await expect(bar(page)).toBeVisible();
		await publish(page, "three");
		await bar(page).click();
		await expect(page.locator("body")).toHaveAttribute("data-release", "three");
	});
});

test.describe("interruptions", () => {
	test.beforeEach(async ({ page }) => {
		await page.goto("/");
	});

	test("a game is saved even if iOS has cut the connection to its storage meanwhile", async ({ page }) => {
		// iOS stops the process behind IndexedDB when it wants the memory. Every open connection is then
		// closed from outside, and the page is told with a "close" event.
		await page.addInitScript(() => {
			const { open } = IDBFactory.prototype;
			const connections: IDBDatabase[] = [];
			IDBFactory.prototype.open = function (...args) {
				const request = open.apply(this, args);
				request.addEventListener("success", () => connections.push(request.result));
				return request;
			};
			(window as any).cutStorage = () => {
				for (const db of connections.splice(0)) {
					db.close();
					db.dispatchEvent(new Event("close"));
				}
			};
		});
		await page.reload();
		await start(page).click();
		await answer(page, 3);
		await page.evaluate(() => (window as any).cutStorage());
		await answer(page, 2, 3);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay")).toContainText("Saved");
		await expect(page.locator("#overlay")).toContainText("Suggested next");
		await page.getByRole("button", { name: "Done" }).click();
		await page.goto("/#/history");
		await expect(page.locator("#app")).toContainText("Normal · 120 s");
	});

	test("leaving for another site in the first seconds of a game keeps every answer; going back within the app keeps the game", async ({ page }) => {
		const elsewhere = await serveApp();
		await page.goto(elsewhere.url);
		await page.goto("/");
		await page.locator("#tabs").getByText("Play", { exact: true }).click();
		await start(page).click();
		await answer(page, 3);
		await page.goBack();
		await expect(page).toHaveURL(/\/$/);
		await expect(page.locator(".g-score")).toHaveText("Score: 3");
		await answer(page, 1, 3);
		await page.waitForTimeout(300);
		await page.goBack();
		await expect(page).toHaveURL(elsewhere.url);
		await page.goto("/#/history");
		await expect(page.locator("#toast")).toContainText("Recovered answers");
		await expect(page.getByRole("link", { name: "interrupted" })).toHaveText(/4$/);
		await elsewhere.stop();
	});

	test("a game survives the page going away without warning", async ({ page, context }) => {
		// Swiped away in the app switcher, or stopped for its memory: the page is not told, so it cannot save at that moment.
		await page.addInitScript(() => {
			for (const type of ["pagehide", "visibilitychange"]) window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
		});
		await page.reload();
		await start(page).click();
		await answer(page, 4);
		await page.waitForTimeout(300);
		await page.close();
		const again = await context.newPage();
		await again.goto("/");
		await expect(again.locator("#toast")).toContainText("Recovered answers");
		await again.goto("/#/history");
		await expect(again.getByRole("link", { name: "interrupted" })).toHaveText(/4$/);
	});

	test("two tabs with a game each keep both, if iOS ends them", async ({ page, context }) => {
		const hide = (p: Page) => p.evaluate(() => void window.dispatchEvent(new Event("pagehide")));
		await start(page).click();
		await answer(page, 3);
		await hide(page);
		const second = await context.newPage();
		await second.goto("/");
		await start(second).click();
		await answer(second, 2);
		await hide(second);
		// Back in the first tab for one more answer.
		await page.locator(".g-paused").click();
		await answer(page, 1, 3);
		await hide(page);
		await page.waitForTimeout(300);
		await page.close();
		await second.close();
		const again = await context.newPage();
		await again.goto("/#/history");
		await expect(again.locator("#toast")).toContainText("Recovered answers");
		await expect(again.getByRole("link", { name: "interrupted" })).toHaveText([/2$|4$/, /2$|4$/]);
		const scores = await again.getByRole("link", { name: "interrupted" }).evaluateAll((links) => links.map((a) => a.lastElementChild!.textContent).sort());
		expect(scores).toEqual(["2", "4"]);
	});

	test("a game that the version before this one left unfinished is recovered", async ({ page, context }) => {
		await start(page).click();
		await answer(page, 3);
		await page.evaluate(() => void window.dispatchEvent(new Event("pagehide")));
		await page.waitForTimeout(300);
		// It kept one draft for all games.
		await page.evaluate(
			() =>
				new Promise<void>((done) => {
					const open = indexedDB.open("zetadrill");
					open.onsuccess = () => {
						const t = open.result.transaction("kv", "readwrite");
						const kv = t.objectStore("kv");
						const keys = kv.getAllKeys(IDBKeyRange.bound("draft:", "draft:\uffff"));
						keys.onsuccess = () => {
							const draft = kv.get(keys.result[0]);
							draft.onsuccess = () => {
								kv.put(draft.result, "draft");
								kv.delete(keys.result[0]);
							};
						};
						t.oncomplete = () => {
							open.result.close();
							done();
						};
					};
				}),
		);
		await page.close();
		const again = await context.newPage();
		await again.goto("/#/history");
		await expect(again.locator("#toast")).toContainText("Recovered answers");
		await expect(again.getByRole("link", { name: "interrupted" })).toHaveText(/3$/);
	});

	test("an app left open overnight shows the new day when it comes back", async ({ page }, info) => {
		// Home Screen apps stay in memory for days, so there may be no fresh start to do this.
		await page.addInitScript(() => {
			const now = Date.now;
			(window as any).ahead = 0;
			Date = class extends Date {
				constructor(...args: any[]) {
					super(...((args.length ? args : [now() + (window as any).ahead]) as [number]));
				}
				static now = () => now() + (window as any).ahead;
			} as DateConstructor;
		});
		await page.reload();
		// The line about today is there once the coach has enough answers.
		await withHistory(page, info.outputPath("history.json"));
		await page.goto("/#/home");
		await start(page).click();
		await answer(page, 2);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay")).toContainText("Saved");
		await page.getByRole("button", { name: "Done" }).click();
		await expect(page.locator("#app")).toContainText("2 of about 250 answers today");
		await page.evaluate(() => {
			(window as any).ahead = 86_400_000;
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await expect(page.locator("#app")).toContainText("Next session", { ignoreCase: true });
		await expect(page.locator("#app")).not.toContainText("answers today");
	});
});

test.describe("keyboard", () => {
	/** iOS opens the keyboard only for a focus() made during the tap itself: record what each one on the answer box was part of. */
	const watchFocus = (page: Page) =>
		page.addInitScript(() => {
			const { focus } = HTMLElement.prototype;
			HTMLElement.prototype.focus = function (...args) {
				if (this.matches(".g-input")) (window as any).during = window.event?.type ?? "no tap";
				focus.apply(this, args);
			};
		});
	async function opens(page: Page, tap: () => Promise<void>, event = "click"): Promise<void> {
		await page.evaluate(() => void ((window as any).during = "nothing"));
		await tap();
		expect(await page.evaluate(() => (window as any).during)).toBe(event);
		await expect(page.locator(".g-input")).toBeFocused();
	}

	test("every way into a game focuses the answer box inside the tap", async ({ page }, info) => {
		await watchFocus(page);
		await page.goto("/");
		const end = page.getByRole("button", { name: "End game" });
		const button = (name: string) => page.getByRole("button", { name }).first();
		const done = () => button("Done").tap();

		// The ways in that only newcomers see.
		await opens(page, () => button("Play for 30 seconds").tap());
		await end.tap();
		await opens(page, () => button("Try smaller numbers").tap());
		await end.tap();
		await done();
		await opens(page, () => button("Start the full game").tap());
		await answer(page, 1);
		await end.tap();
		await opens(page, () => page.locator("#overlay").getByRole("button", { name: "Play for 30 seconds" }).tap());
		await end.tap();
		await done();

		await withHistory(page, info.outputPath("history.json"));
		await page.goto("/#/home");
		await opens(page, () => button("Start").tap());
		await answer(page, 1);
		await end.tap();
		await opens(page, () => button("Play again").tap());
		await answer(page, 1);
		await end.tap();
		await opens(page, () => page.locator("#overlay").getByRole("button", { name: "Start", exact: true }).tap()); // Suggested next
		await end.tap();
		await done();
		await opens(page, () => page.locator("#app .card").getByRole("button", { name: "Start" }).tap()); // Next session
		await end.tap();
		await done();
		await page.goto("/#/play");
		for (const name of ["Start", "Benchmark", "Speed", "Accuracy", "Mixed"]) {
			await opens(page, () => button(name).tap());
			await end.tap();
			await done();
		}
		await page.goto("/#/train");
		await opens(page, () => button("Start session").tap());
		await end.tap();
		await done();
		await page.goto("/#/train/focus");
		await opens(page, () => button("All addition").tap());

		// Closed with the keyboard's own Done key: a tap anywhere on the game brings it back, and nothing takes it away again.
		await page.locator(".g-input").evaluate((el) => el.blur());
		await opens(page, () => page.locator(".g-score").tap(), "pointerdown");
		await page.waitForTimeout(400);
		await expect(page.locator(".g-input")).toBeFocused();
	});

	test("the ± key works by touch and leaves the answer box focused", async ({ page }) => {
		await page.goto("/#/play");
		await page.getByRole("button", { name: "With negatives" }).tap();
		await start(page).tap();
		const sign = page.getByRole("button", { name: "Toggle minus sign" });
		const input = page.locator(".g-input");
		for (const value of ["-", "", "-"]) {
			await sign.tap();
			await expect(input).toHaveValue(value);
			await expect(input).toBeFocused();
		}
	});

	test("putting the app away pauses the game, and one tap carries on where it was", async ({ page }) => {
		const turn = (state: string) =>
			page.evaluate((s) => {
				Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
				document.dispatchEvent(new Event("visibilitychange"));
			}, state);
		await watchFocus(page);
		await page.goto("/");
		await start(page).tap();
		await answer(page, 2);
		const time = page.locator(".g-time");
		await turn("hidden");
		const before = await time.textContent();
		await page.waitForTimeout(2500);
		await turn("visible");
		await expect(page.locator(".g-paused")).toBeVisible();
		await expect(time).toHaveText(before!);
		// The keyboard may still be up. What is typed before the game goes on is not part of an answer.
		await page.keyboard.type("77");
		await opens(page, () => page.locator(".g-paused").tap(), "pointerdown");
		await expect(page.locator(".g-paused")).toBeHidden();
		await expect(page.locator(".g-input")).toHaveValue("");
		const seconds = async () => Number((await time.textContent())!.replace(/\D/g, ""));
		expect(Number(before!.replace(/\D/g, "")) - (await seconds())).toBeLessThanOrEqual(1);
		await expect.poll(seconds).toBeLessThan(Number(before!.replace(/\D/g, "")));
		await answer(page, 1, 2);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay")).toContainText("Saved (marked as interrupted)");
		await expect(page.locator("#overlay")).toContainText(/0\s*With errors/);
	});

	test("a game that is paused and then played to the end counts like any other", async ({ page }) => {
		const turn = (state: string) =>
			page.evaluate((s) => {
				Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
				document.dispatchEvent(new Event("visibilitychange"));
			}, state);
		await page.clock.install();
		await page.goto("/");
		const play = page.getByRole("button", { name: "Play for 30 seconds" });
		// One that is given up, for the difference. Its score is not one to beat.
		await play.tap();
		await answer(page, 3);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay")).toContainText("not kept for comparison");
		await page.getByRole("button", { name: "Done" }).click();

		await play.tap();
		await answer(page, 1);
		await turn("hidden");
		await page.clock.fastForward(300_000);
		await turn("visible");
		await page.locator(".g-paused").tap();
		await answer(page, 1, 1);
		await page.clock.fastForward(31_000);
		await expect(page.locator("#overlay")).toContainText("Your first score. That is the one to beat.");
		await expect(page.locator("#overlay")).not.toContainText(/interrupted/i);
		await page.getByRole("button", { name: "Done" }).click();
		await expect(page.locator("#app")).toContainText("Your score to beat: 2");
		await page.goto("/#/history");
		await expect(page.locator("#app").getByRole("link", { name: "paused" })).toHaveText(/2$/);
		await expect(page.locator("#app").getByRole("link", { name: "interrupted" })).toHaveText(/3$/);
	});

	for (const [name, width, height, visible] of [
		["a small phone", 375, 553, 320],
		["a phone on its side", 852, 340, 130],
	] as const) {
		test(`the game fits above the keyboard on ${name}`, async ({ page }) => {
			await page.setViewportSize({ width, height });
			await page.addInitScript((h) => Object.defineProperty(VisualViewport.prototype, "height", { get: () => h }), visible);
			await page.goto("/");
			await start(page).click();
			await page.evaluate(() => visualViewport!.dispatchEvent(new Event("resize")));
			for (const part of [".g-time", ".g-score", ".g-problem", ".g-input", ".g-hint", ".game-close"]) {
				const box = (await page.locator(part).boundingBox())!;
				expect(box.y, part).toBeGreaterThanOrEqual(0);
				expect(box.y + box.height, part).toBeLessThanOrEqual(visible);
			}
		});
	}
});

test.describe("older or restricted Safari", () => {
	test("the app works on the oldest Safari the build is for, and a paused game hides its question there", async ({ page }) => {
		// Everything the app uses that came after Safari 15.0: structuredClone and dialogs 15.4, AbortSignal.timeout 16, color-mix 16.2, CompressionStream 16.4.
		await page.addInitScript(() => {
			for (const name of ["structuredClone", "HTMLDialogElement", "CompressionStream", "DecompressionStream"]) delete (window as any)[name];
			delete (AbortSignal as any).timeout;
			delete (Crypto.prototype as any).randomUUID;
			delete (navigator as any).serviceWorker;
		});
		await page.route("**/*.css", async (route) => {
			const res = await route.fetch();
			await route.fulfill({ response: res, body: (await res.text()).replaceAll("color-mix(", "unknown-to-it(") });
		});
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await page.goto("/");
		await start(page).click();
		await answer(page, 2);
		await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
		await expect(page.locator(".g-paused")).toBeVisible();
		expect(await page.locator(".g-paused").evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^rgba?\(0, 0, 0/);
		expect(await page.locator("#tabs").evaluate((el) => getComputedStyle(el).backgroundColor)).not.toMatch(/, 0\)$|transparent/);
		await page.locator(".g-paused").tap();
		await answer(page, 1, 2);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay")).toContainText("Saved");
		// Requests get through too, for example what someone chose to share.
		const status = page.waitForResponse((r) => r.url().endsWith("/stats/delete"));
		await page.getByRole("button", { name: "Done" }).click();
		await page.goto("/#/settings");
		await page.getByRole("button", { name: "Averages", exact: true }).click();
		await page.getByRole("button", { name: "Off", exact: true }).click();
		expect((await status).ok()).toBe(true);
		expect(errors).toEqual([]);
	});

	test("with all storage blocked, a game can still be played", async ({ page }) => {
		// Settings → Safari → Block All Cookies does this.
		await page.addInitScript(() => {
			const refuse = () => {
				throw new DOMException("The operation is insecure.", "SecurityError");
			};
			Object.defineProperty(window, "localStorage", { get: refuse });
			IDBFactory.prototype.open = refuse;
		});
		await page.goto("/");
		await expect(page.locator("#app")).toContainText("not letting Zetadrill save anything");
		// Pages about past games have nothing to show, but still lead to a game.
		await page.goto("/#/progress");
		await expect(page.locator("#app")).toContainText("Something went wrong");
		await page.getByRole("link", { name: "Play anyway" }).click();
		await start(page).click();
		await answer(page, 2);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay .hero")).toHaveText("2");
		await expect(page.locator("#overlay")).toContainText("Could not save this game");
	});
});

test("exporting hands iPhone's share sheet the backup file while the tap still counts, and closing the sheet is not an error", async ({ page }) => {
	await page.addInitScript(() => {
		const shared: unknown[] = ((window as any).shared = []);
		Object.assign(navigator, {
			canShare: (d: ShareData) => !!d.files?.length,
			share: async (d: ShareData) => {
				const active = navigator.userActivation.isActive;
				const f = d.files![0];
				shared.push({ active, name: f.name, type: f.type, text: await f.text() });
				throw new DOMException("Share canceled", "AbortError");
			},
		});
	});
	let downloads = 0;
	page.on("download", () => downloads++);
	await page.goto("/");
	await start(page).tap();
	await answer(page, 2);
	await page.getByRole("button", { name: "End game" }).tap();
	await expect(page.locator("#overlay")).toContainText("Saved");
	await page.getByRole("button", { name: "Done" }).tap();
	await page.goto("/#/settings");
	await page.getByRole("button", { name: "Export JSON" }).tap();
	await expect.poll(() => page.evaluate(() => (window as any).shared.length)).toBe(1);
	const [f] = await page.evaluate(() => (window as any).shared);
	expect(f).toMatchObject({ active: true, type: "application/json", name: expect.stringMatching(/^zetadrill-backup-[\d-]+\.json$/) });
	expect(JSON.parse(f.text).questions).toHaveLength(2);
	expect(downloads).toBe(0);
});
