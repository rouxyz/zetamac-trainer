// Account: create one, log in on another device, and manage it.

import { accountsAvailable, changePassword, deleteAccount, logIn, logOut, onSync, otherOwner, signUp, status, supported, syncNow } from "../../account/account";
import { ApiError, call, message } from "../../account/api";
import { chips, fmtDate, h, mount, toast } from "../dom";
import { loadPictures } from "../pictures";

const COMMON = new Set(["password", "password1", "12345678", "123456789", "1234567890", "qwertyui", "qwerty123", "11111111", "iloveyou", "zetadrill", "00000000"]);

/** What is wrong with a new password, or null. */
export function passwordProblem(username: string, password: string, again: string): string | null {
	if (password.length < 8) return "Use at least 8 characters for the password.";
	if (COMMON.has(password.toLowerCase()) || password.toLowerCase() === username.trim().toLowerCase()) return "That password is too easy to guess.";
	if (password !== again) return "The two passwords are not the same.";
	return null;
}

type InputOptions = { type?: string; autocomplete: string; placeholder?: string };
function field(label: string, o: InputOptions): { row: HTMLElement; input: HTMLInputElement } {
	const input = h("input", { type: o.type ?? "text", autocomplete: o.autocomplete, placeholder: o.placeholder, autocapitalize: "none", autocorrect: "off", spellcheck: "false" });
	return { row: h("label", { class: "stack" }, h("span", null, label), input), input };
}

/** Run a slow action from a form: one at a time, with progress and any error shown. */
function submitter(button: HTMLButtonElement, error: HTMLElement) {
	return async (doing: string, action: () => Promise<void>): Promise<void> => {
		if (button.disabled) return;
		const label = button.textContent;
		button.disabled = true;
		button.textContent = doing;
		error.textContent = "";
		try {
			await action();
		} catch (e) {
			error.textContent = message(e);
			throw e;
		} finally {
			button.disabled = false;
			button.textContent = label;
		}
	};
}

let tab: "create" | "login" = "create";

export function renderAccount(root: HTMLElement, sub?: string): void {
	if (sub === "login") tab = "login";
	if (!accountsAvailable() || !supported()) {
		mount(root, h("h1", null, "Account"), h("p", { class: "muted" }, accountsAvailable() ? "Accounts need iOS 16.4 or later, or a browser from 2023 or later. Everything else works as normal." : "Accounts are not switched on yet."));
		return;
	}
	if (status()) return renderManage(root);
	const body = h("div");
	mount(
		root,
		h("p", null, h("a", { href: "#/settings", class: "link small" }, "← Settings")),
		h("h1", null, "Account"),
		h("p", { class: "muted" }, "Your games and settings, the same on every device. Optional: without one, everything stays on this device."),
		chips(
			[
				{ value: "create", label: "Create account" },
				{ value: "login", label: "Log in" },
			],
			tab,
			(v) => {
				tab = v as typeof tab;
				renderAccount(root);
			},
		),
		body,
	);
	if (tab === "create") createForm(root, body);
	else loginForm(root, body);
}

/** Ask before games from someone else's account are removed from this device. */
async function mayReplace(username: string): Promise<"no" | "replace" | "keep"> {
	const other = await otherOwner(username);
	if (!other) return "keep";
	return confirm(`The ${other.games} games on this device belong to “${other.owner}”. Remove them from this device and continue as “${username.trim()}”? They stay in the other account if it was synced.`) ? "replace" : "no";
}

function createForm(root: HTMLElement, body: HTMLElement): void {
	const user = field("Username", { autocomplete: "username", placeholder: "3 to 20 letters or numbers" });
	const pass = field("Password", { type: "password", autocomplete: "new-password", placeholder: "At least 8 characters" });
	const again = field("Confirm password", { type: "password", autocomplete: "new-password" });
	const letters = field("Type the letters in the picture", { autocomplete: "off" });
	letters.input.autocapitalize = "characters";
	const picture = h("img", { class: "captcha", alt: "Six jumbled letters to copy", width: "240", height: "80" });
	const error = h("p", { class: "small err", role: "alert" });
	const button = h("button", { class: "btn primary big", type: "submit" }, "Create account");
	const submit = submitter(button, error);
	let token = "";
	const newPicture = async () => {
		letters.input.value = "";
		try {
			const c = await call<{ token: string; svg: string }>("/captcha");
			token = c.token;
			picture.src = `data:image/svg+xml,${encodeURIComponent(c.svg)}`;
		} catch (e) {
			token = "";
			error.textContent = message(e);
		}
	};
	void newPicture();
	mount(
		body,
		h(
			"form",
			{
				class: "account-form",
				novalidate: true,
				onsubmit: async (e: Event) => {
					e.preventDefault();
					const name = user.input.value;
					const problem = !/^[a-z0-9_-]{3,20}$/i.test(name.trim()) ? message(new ApiError("bad_username")) : (passwordProblem(name, pass.input.value, again.input.value) ?? (letters.input.value.trim() ? null : "Type the letters in the picture."));
					if (problem) {
						error.textContent = problem;
						return;
					}
					const choice = await mayReplace(name);
					if (choice === "no") return;
					try {
						await submit("Creating your account…", () => signUp(name, pass.input.value, { token, answer: letters.input.value }, choice === "replace"));
						await loadPictures(); // the last person's are gone if their games are
						toast("Account created");
						renderAccount(root);
					} catch {
						void newPicture(); // each picture works once
					}
				},
			},
			user.row,
			pass.row,
			again.row,
			h("p", { class: "small muted" }, "Save the password somewhere safe. It is never sent to the server, so nobody can reset it for you. Let your phone save it when it offers."),
			h("div", { class: "row", style: "margin-top:6px" }, picture, h("button", { class: "link small", type: "button", onclick: () => void newPicture() }, "New picture")),
			letters.row,
			error,
			button,
			h("p", { class: "small muted", style: "margin-top:10px" }, "Games already on this device are added to the account. They are encrypted before they leave it."),
		),
	);
}

function loginForm(root: HTMLElement, body: HTMLElement, name = ""): void {
	const user = field("Username", { autocomplete: "username" });
	user.input.value = name;
	const pass = field("Password", { type: "password", autocomplete: "current-password" });
	const error = h("p", { class: "small err", role: "alert" });
	const button = h("button", { class: "btn primary big", type: "submit" }, "Log in");
	const submit = submitter(button, error);
	mount(
		body,
		h(
			"form",
			{
				class: "account-form",
				novalidate: true,
				onsubmit: async (e: Event) => {
					e.preventDefault();
					const name = user.input.value;
					if (!name.trim() || !pass.input.value) {
						error.textContent = "Enter your username and password.";
						return;
					}
					const choice = await mayReplace(name);
					if (choice === "no") return;
					try {
						await submit("Logging in and fetching your games…", () => logIn(name, pass.input.value, choice === "replace"));
						await loadPictures();
						toast("Logged in");
						renderAccount(root);
					} catch {
						pass.input.value = "";
						pass.input.focus();
					}
				},
			},
			user.row,
			pass.row,
			error,
			button,
			h("p", { class: "small muted", style: "margin-top:10px" }, "Games already on this device are added to the account."),
		),
	);
}

function renderManage(root: HTMLElement): void {
	const state = h("p", { class: "small muted", role: "status" });
	const s = status()!;
	const draw = () => {
		const s2 = status();
		if (!root.isConnected) return;
		// Logged out by the server while this page was open: show the log-in form.
		if (!s2 || s2.loggedOut !== s.loggedOut) return renderAccount(root);
		describe(s2);
	};
	const describe = (s: NonNullable<ReturnType<typeof status>>) => {
		state.textContent = s.loggedOut
			? message(new ApiError("logged_out"))
			: s.busy
				? "Syncing…"
				: s.error
					? `Last sync did not finish. ${message(s.error)} Your games are safe on this device.`
					: s.lastSync
						? `Up to date. Last synced ${fmtDate(s.lastSync)}.`
						: "Not synced yet.";
	};
	const redraw = () => renderAccount(root);
	refreshStatus = draw;
	const now = h(
		"button",
		{
			class: "btn",
			type: "button",
			onclick: () => {
				void syncNow().then(draw);
				draw();
			},
		},
		"Sync now",
	);
	// Logged out by the server, for example after a password change on another device.
	const again = h("div");
	if (s.loggedOut) loginForm(root, again, s.username);
	const out = async (clear: boolean) => {
		if (!confirm(clear ? "Log out and remove your games from this device? They stay in your account." : "Log out? Your games stay on this device and stop syncing.")) return;
		try {
			await logOut(clear);
			if (clear) await loadPictures();
			toast("Logged out");
			tab = "login";
			redraw();
		} catch (e) {
			alert(`${message(e)}\nNothing was removed, so no games are lost.`);
			draw();
		}
	};
	mount(
		root,
		h("p", null, h("a", { href: "#/settings", class: "link small" }, "← Settings")),
		h("h1", null, s.username),
		state,
		s.loggedOut
			? again
			: [
					h("div", { class: "row" }, now),
					h("p", { class: "small muted", style: "margin-top:12px" }, "Games sync by themselves after each one, and when you open the app. To use another device, open Zetadrill there and log in."),
					h("h2", null, "Change password"),
					passwordForm(s.username),
				],
		h("h2", null, "Log out"),
		h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => void out(false) }, "Log out"), s.loggedOut ? null : h("button", { class: "btn", type: "button", onclick: () => void out(true) }, "Log out and clear this device")),
		s.loggedOut ? null : [h("h2", null, "Delete account"), deleteForm(redraw)],
	);
	describe(s);
}

function passwordForm(username: string): HTMLElement {
	const current = field("Current password", { type: "password", autocomplete: "current-password" });
	const next = field("New password", { type: "password", autocomplete: "new-password" });
	const again = field("Confirm new password", { type: "password", autocomplete: "new-password" });
	const error = h("p", { class: "small err", role: "alert" });
	const button = h("button", { class: "btn", type: "submit" }, "Change password");
	const submit = submitter(button, error);
	const form = h(
		"form",
		{
			class: "account-form",
			novalidate: true,
			onsubmit: async (e: Event) => {
				e.preventDefault();
				const problem = passwordProblem(username, next.input.value, again.input.value);
				if (problem) {
					error.textContent = problem;
					return;
				}
				await submit("Changing…", () => changePassword(current.input.value, next.input.value)).then(
					() => {
						(form as HTMLFormElement).reset();
						toast("Password changed. Other devices need to log in again.", 4000);
					},
					() => {},
				);
			},
		},
		// Lets password managers know which account this is.
		h("input", { type: "text", autocomplete: "username", value: username, hidden: true, readonly: true }),
		current.row,
		next.row,
		again.row,
		error,
		button,
	);
	return form;
}

function deleteForm(done: () => void): HTMLElement {
	const pass = field("Password", { type: "password", autocomplete: "current-password" });
	const error = h("p", { class: "small err", role: "alert" });
	const button = h("button", { class: "btn danger", type: "submit" }, "Delete account");
	const submit = submitter(button, error);
	return h(
		"form",
		{
			class: "account-form",
			novalidate: true,
			onsubmit: async (e: Event) => {
				e.preventDefault();
				if (!pass.input.value) {
					error.textContent = "Enter your password to delete the account.";
					return;
				}
				if (!confirm("Delete the account and everything saved in it? The games on this device stay. This cannot be undone.")) return;
				await submit("Deleting…", () => deleteAccount(pass.input.value)).then(
					() => {
						toast("Account deleted");
						tab = "create";
						done();
					},
					() => {},
				);
			},
		},
		h("p", { class: "small muted" }, "Removes the online copy for good. The games on this device stay."),
		pass.row,
		error,
		button,
	);
}

let refreshStatus: () => void = () => {};

/** Keep the account page current, and tell the caller when games arrived. */
export function watchSync(onReceived: () => void): void {
	onSync((received) => {
		refreshStatus();
		if (received) onReceived();
	});
}

/** One line for Settings. */
export function accountLine(): string {
	const s = status();
	return !s ? "Off" : s.loggedOut ? "Log in again" : s.username;
}
