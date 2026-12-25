import { defineConfig, devices } from "@playwright/test";
import { ACCOUNTS, ACCOUNTS_PORT, APP, APP_PORT, REUSE } from "./e2e/ports";

// Chromium with iPhone emulation (viewport, touch, mobile UA). WebKit-specific
// behaviour (keyboard, Home Screen) still needs a real iPhone: see docs/TESTING.md.
const executablePath = process.env.PW_CHROMIUM_PATH || undefined;

export default defineConfig({
	testDir: "e2e",
	timeout: 60_000,
	fullyParallel: false,
	workers: 1,
	reporter: "list",
	use: {
		baseURL: APP,
		...devices["iPhone 15 Pro"],
		browserName: "chromium",
		launchOptions: { executablePath },
		trace: "off",
		// The Home Screen guide and the question about sharing would cover every other test; they have tests of their own.
		storageState: { cookies: [], origins: [{ origin: APP, localStorage: ["zd-install", "zd-share"].map((name) => ({ name, value: "done" })) }] },
	},
	webServer: [
		{
			command: `npx vite build && npx vite preview --port ${APP_PORT} --strictPort`,
			url: APP,
			env: { VITE_ACCOUNTS_URL: ACCOUNTS },
			reuseExistingServer: REUSE,
			timeout: 120_000,
		},
		// The real account server over SQLite in memory, with a captcha the tests can answer.
		{ command: "node server/dev.ts", url: ACCOUNTS, env: { CAPTCHA_WORD: "MUKAPE", PORT: String(ACCOUNTS_PORT), ORIGINS: APP }, reuseExistingServer: REUSE, timeout: 20_000 },
	],
});
