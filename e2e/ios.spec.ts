// What tends to go wrong on an iPhone, as far as a test can bring it about. The rest is
// in the checklist in docs/TESTING.md.
import { expect, type Page, test } from "@playwright/test";
import { answer } from "./game";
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

	test("a game survives the page going away without warning", async ({ page, context }) => {
		// Swiped away in the app switcher, or stopped for its memory: the page is not told, so it cannot save at that moment.
		await page.addInitScript(() => {
			for (const type of ["pagehide", "visibilitychange"]) window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
		});
		await page.reload();
		await start(page).click();
		await answer(page, 3);
		await page.waitForTimeout(5000); // it saves every few seconds
		await answer(page, 1, 3);
		await page.waitForTimeout(500);
		await page.close();
		const again = await context.newPage();
		await again.goto("/");
		await expect(again.locator("#toast")).toContainText("Recovered answers");
		await again.goto("/#/history");
		await expect(again.getByRole("link", { name: "interrupted" })).toHaveText(/4$/);
	});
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
		await expect(page.locator("#app")).toContainText("Something went wrong");
		await page.getByRole("link", { name: "Play anyway" }).click();
		await start(page).click();
		await answer(page, 2);
		await page.getByRole("button", { name: "End game" }).click();
		await expect(page.locator("#overlay .hero")).toHaveText("2");
		await expect(page.locator("#overlay")).toContainText("Could not save this game");
	});
});
