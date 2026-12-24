import { describe, expect, it } from "vitest";
import { type Guide, guideFor } from "../src/ui/install";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)";

describe("Add to Home Screen", () => {
	it.each<[string, string, Guide | null]>([
		["Safari", `${IPHONE} Version/26.0 Mobile/15E148 Safari/604.1`, "ios-safari"],
		["Chrome on iPhone", `${IPHONE} CriOS/142.0.7444.77 Mobile/15E148 Safari/604.1`, "ios-chrome"],
		["Firefox on iPhone", `${IPHONE} FxiOS/145.0 Mobile/15E148 Safari/605.1.15`, "ios-other"],
		["X on iPhone", `${IPHONE} Mobile/15E148 Twitter for iPhone/11.40`, "ios-in-app"],
		["Instagram on iPhone", `${IPHONE} Mobile/22G86 Instagram 400.0.0.0 (iPhone16,1; iOS 18_6; en_GB)`, "ios-in-app"],
		["TikTok on iPhone", `${IPHONE} Mobile/15E148 musical_ly_40.0.0 BytedanceWebview/d8a21c6`, "ios-in-app"],
		["an unknown app on iPhone", `${IPHONE} Mobile/15E148`, "ios-in-app"],
		["the Google app on iPhone", `${IPHONE} GSA/390.0 Mobile/15E148 Safari/604.1`, "ios-in-app"],
		["Chrome on Android", `${ANDROID} Chrome/142.0.0.0 Mobile Safari/537.36`, "android-chrome"],
		["Samsung Internet", `${ANDROID} SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`, "android-samsung"],
		["Firefox on Android", "Mozilla/5.0 (Android 16; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0", "android-other"],
		["Edge on Android", `${ANDROID} Chrome/142.0.0.0 Mobile Safari/537.36 EdgA/142.0.0.0`, "android-other"],
		["an app on Android", "Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/142.0.0.0 Mobile Safari/537.36", "android-in-app"],
		["Instagram on Android", `${ANDROID} Version/4.0 Chrome/142.0.0.0 Mobile Safari/537.36 Instagram 400.0.0.0 Android`, "android-in-app"],
		["an Android tablet", `${ANDROID} Chrome/142.0.0.0 Safari/537.36`, null],
		["a Mac or iPad", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", null],
		["Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36", null],
	])("%s", (_, ua, guide) => {
		expect(guideFor(ua)).toBe(guide);
	});
});
