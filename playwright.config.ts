import { defineConfig, devices } from "@playwright/test";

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
		baseURL: "http://localhost:4173",
		...devices["iPhone 15 Pro"],
		browserName: "chromium",
		launchOptions: { executablePath },
		trace: "off",
		// The Home Screen guide and the question about sharing would cover every other test; they have tests of their own.
		storageState: { cookies: [], origins: [{ origin: "http://localhost:4173", localStorage: ["zd-install", "zd-share"].map((name) => ({ name, value: "done" })) }] },
	},
	webServer: [
		{
			command: "npx vite build && npx vite preview --port 4173 --strictPort",
			url: "http://localhost:4173",
			env: { VITE_ACCOUNTS_URL: "http://localhost:8799" },
			reuseExistingServer: !process.env.CI,
			timeout: 120_000,
		},
		// The real account server over SQLite in memory, with a captcha the tests can answer.
		{ command: "node server/dev.ts", url: "http://localhost:8799", env: { CAPTCHA_WORD: "MUKAPE" }, reuseExistingServer: !process.env.CI, timeout: 20_000 },
	],
});
