// Requests to the account server (server/accounts.ts).

/** Empty until a server exists; the app then has no accounts and stays fully local. */
export const ACCOUNTS_URL: string = (import.meta.env.VITE_ACCOUNTS_URL ?? "").replace(/\/$/, "");

export class ApiError extends Error {
	readonly code: string;
	constructor(code: string) {
		super(code);
		this.code = code;
	}
}

export type Call = <T>(path: string, body?: unknown, token?: string) => Promise<T>;

export const call: Call = async <T>(path: string, body: unknown = {}, token?: string): Promise<T> => {
	let res: Response;
	try {
		res = await fetch(ACCOUNTS_URL + path, {
			method: "POST",
			headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(20_000),
		});
	} catch {
		throw new ApiError("offline");
	}
	const data = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok) throw new ApiError(data.error ?? "server");
	return data;
};

const MESSAGES: Record<string, string> = {
	offline: "Could not reach the server. Check your connection and try again.",
	server: "The server had a problem. Try again in a minute.",
	slow_down: "Too many tries. Wait a few minutes and try again.",
	captcha: "The letters did not match. Here is a new set.",
	taken: "That username is taken. Try another.",
	full: "No new accounts can be made right now.",
	bad_username: "Usernames are 3 to 20 letters, numbers, - or _.",
	wrong_login: "Wrong username or password.",
	wrong_password: "That is not your current password.",
	logged_out: "This device has been logged out. Log in again to keep syncing.",
	enough_today: "That is as many games as the account can take for today. The rest are sent tomorrow, when you open the app.",
	account_full: "This account has no space left for new games.",
	only_here: "Some games you imported are only on this device, because they had been deleted from the account. Export them first, or log out without clearing.",
	not_sent: "Some games here are not in the account yet. Try again in a moment.",
	too_long: "One game has too many answers for the account, so it is only on this device. All others are synced.",
};

export function message(e: unknown): string {
	return MESSAGES[(e as ApiError)?.code] ?? "Something went wrong. Try again.";
}
