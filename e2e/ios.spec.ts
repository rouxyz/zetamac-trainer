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
