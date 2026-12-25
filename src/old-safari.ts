// Two functions the app uses that the oldest Safari it is built for (15.0) does not have.
// Imported first in main.ts: without structuredClone nothing at all would appear.

/** Safari 15.4. Only ever used on plain settings, which survive JSON unchanged. */
globalThis.structuredClone ??= <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Safari 16. */
AbortSignal.timeout ??= (ms) => {
	const c = new AbortController();
	setTimeout(() => c.abort(), ms);
	return c.signal;
};
