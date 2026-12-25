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
