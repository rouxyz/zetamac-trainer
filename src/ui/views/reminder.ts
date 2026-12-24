// The scrolling reminder: setup guide, and the button that tells the iPhone today's
// drill is done (see core/reminder.ts).

import { CALL_URL, callNumber, callRequest, CHECK_SHORTCUT, dayStamp, DONE_SHORTCUT, doneLink, drilledToday, type ReminderRule, TEST_MESSAGE } from "../../core/reminder";
import type { SessionRecord } from "../../core/types";
import type { Coach } from "../../engine/coach";
import { chips, h, mount, toast } from "../dom";
import { saveSettings, store } from "../store";

const SENT = "zd-reminder-sent";

function lastSent(): string | null {
	try {
		return localStorage.getItem(SENT);
	} catch {
		return null; // private mode: the button simply stays
	}
}

/** "Switch off today's alarm", shown once the day's drill is done; null when there is nothing to do. */
export function reminderButton(d: { sessions: readonly SessionRecord[]; coach: Coach }): HTMLElement | null {
	const rule = store.settings.reminder;
	const now = Date.now();
	if (rule === "off" || lastSent() === dayStamp(now) || !drilledToday(rule, d.sessions, d.coach.today, now)) return null;
	const box = h(
		"div",
		{ style: "margin:12px 0" },
		h(
			"a",
			{
				class: "btn primary big",
				href: doneLink(dayStamp(now)),
				onclick: () => {
					try {
						localStorage.setItem(SENT, dayStamp(now));
					} catch {
						/* private mode */
					}
					// After the tap has opened the link, not before.
					setTimeout(() => box.remove(), 1000);
				},
			},
			"Switch off today's alarm",
		),
		h("p", { class: "small muted", style: "margin-top:6px" }, "Tells your iPhone you have drilled, so X and TikTok stay quiet until tomorrow."),
	);
	return box;
}

type Items = (HTMLElement | string | (HTMLElement | string)[])[];

/** Optional: ring through the /call-me app. The number is only used to build the text to copy; it is never stored. */
function callSection(name: (s: string) => HTMLElement, steps: (...items: Items) => HTMLElement): HTMLElement {
	const input = h("input", { type: "text", inputmode: "numeric", placeholder: "10 digits", autocomplete: "off", "aria-label": "Your /call-me number", style: "width:140px;text-align:left" });
	const copy = async (text: string, done: string) => {
		try {
			await navigator.clipboard.writeText(text);
			toast(done);
		} catch {
			toast("Could not copy. Check that this page may use the clipboard.");
		}
	};
	return h(
		"div",
		null,
		h("p", { class: "small muted" }, "Your phone rings the moment you open X or TikTok, and a voice tells you to go and drill. This uses /call-me, a separate subscription app. Try the free timer first."),
		steps(
			["Get ", name("/call-me"), " from the App Store. It gives you a private 10-digit number. Anyone who has it can ring you, so keep it to yourself."],
			"Type it here and copy the request. Zetadrill does not save the number.",
		),
		h(
			"div",
			{ class: "field", style: "margin-bottom:14px" },
			input,
			h(
				"button",
				{
					class: "btn small",
					type: "button",
					onclick: () => {
						const n = callNumber(input.value);
						if (n) void copy(callRequest(n), "Request copied");
						else toast("That should be the 10 digits from My Number in /call-me.");
					},
				},
				"Copy request",
			),
		),
		steps(
			["In ", name(CHECK_SHORTCUT), ", inside the If, add a ", name("Text"), " action and paste."],
			["Under it add ", name("Get Contents of URL"), " with this address: ", h("button", { class: "link", type: "button", onclick: () => void copy(CALL_URL, "Address copied") }, "copy address"), "."],
			["Show more: Method ", name("POST"), "; add a header ", name("Content-Type"), " = ", name("application/json"), "; Request Body ", name("File"), ", set to the Text above."],
			["Delete ", name("Start Timer"), " if you want only the call."],
		),
	);
}

export function renderReminder(root: HTMLElement): void {
	const rule = store.settings.reminder;
	const name = (s: string) => h("strong", null, s);
	const steps = (...items: Items) => h("ol", { style: "padding-left:20px;line-height:1.55;margin:0 0 10px" }, items.map((i) => h("li", { style: "margin-bottom:6px" }, i)));
	mount(
		root,
		h("p", null, h("a", { href: "#/settings", class: "link small" }, "← Settings")),
		h("h1", null, "Scrolling reminder"),
		h("p", null, "Open X or TikTok before you have drilled, and your iPhone starts a 10-minute timer. It rings while you scroll. Once you have drilled, it leaves you alone until tomorrow."),
		h("p", { class: "small muted" }, "It uses the Shortcuts app that comes with your iPhone. It is free, and nothing leaves your phone. Set it up once."),
		h("h2", null, "What counts as drilled"),
		chips<ReminderRule>(
			[
				{ value: "off", label: "Off" },
				{ value: "game", label: "One finished game" },
				{ value: "day", label: "A full day (250 answers)" },
			],
			rule,
			(v) => {
				store.settings.reminder = v;
				void saveSettings();
				renderReminder(root);
			},
		),
		rule === "off" ? h("p", { class: "small muted", style: "margin-top:8px" }, "Pick one to turn the reminder on.") : null,
		h("h2", null, "1. Let Zetadrill tell your phone"),
		steps(
			["In Shortcuts, tap + and name the new shortcut ", name(DONE_SHORTCUT), " exactly."],
			["Add the action ", name("Save File"), ". Set it to save ", name("Shortcut Input"), "."],
			["Open its options: turn ", name("Ask Where to Save"), " off, set the path to ", name("zetadrill.txt"), ", and turn ", name("Overwrite"), " on."],
			"Come back here and tap the button below. Allow anything your iPhone asks.",
		),
		h("a", { class: "btn", href: doneLink(TEST_MESSAGE) }, "Send a test"),
		h("h2", null, "2. Make the check"),
		steps(
			["Make a second shortcut named ", name(CHECK_SHORTCUT), "."],
			["Add ", name("Get File from Folder"), ": folder Shortcuts, path ", name("zetadrill.txt"), "."],
			["Add ", name("Get Text from Input"), "."],
			["Add ", name("Format Date"), ": Current Date, format Custom, ", name("yyyy-MM-dd"), "."],
			["Add ", name("If"), ": Text ", name("is not"), " Formatted Date."],
			["Inside the If, add ", name("Start Timer"), " for 10 minutes, then ", name("Show Notification"), ": “No Zetadrill yet. 10 minutes.”"],
		),
		h("h2", null, "3. Run it when you scroll"),
		steps(
			["In Shortcuts, open ", name("Automation"), ", tap + and choose ", name("App"), "."],
			["Choose X and TikTok, ", name("Is Opened"), ", and ", name("Run Immediately"), "."],
			["Pick ", name(CHECK_SHORTCUT), " as the shortcut to run."],
			"Open TikTok to try it. You should see the notification, and a timer running.",
		),
		h("h2", null, "4. Evening backstop (optional)"),
		steps(["Add another automation: ", name("Time of Day"), ", say 20:00, ", name("Run Immediately"), ", running ", name(CHECK_SHORTCUT), ". This catches the days you do not scroll."]),
		h("h2", null, "5. A real phone call instead (optional, paid)"),
		callSection(name, steps),
		h("h2", null, "Good to know"),
		h(
			"ul",
			{ class: "small muted", style: "padding-left:18px;line-height:1.5" },
			h("li", null, "When you finish your drill, tap “Switch off today's alarm”. A web app is not allowed to do that without a tap."),
			h("li", null, "Every time you open X or TikTok before drilling, it goes off again. A timer that has started still rings if you close the app or go and drill."),
			h("li", null, "With calls, your message and number go to /call-me. With the timer, nothing leaves your phone."),
			h("li", null, "Action names can differ slightly between iOS versions."),
		),
	);
}
