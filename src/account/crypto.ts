// How an account keeps games private. From the password the device derives two
// unrelated keys: `auth` proves to the server who is logging in, `wrap` unlocks the
// account's data key. Only `auth` is ever sent. Games are encrypted with the data
// key, a random one, so changing the password does not mean re-encrypting them.

const enc = new TextEncoder();
/** OWASP's recommended minimum for PBKDF2 with SHA-256. About half a second on a phone. */
const ITERATIONS = 600_000;

type Bytes = Uint8Array<ArrayBuffer>;

export const normaliseUsername = (u: string) => u.trim().toLowerCase();

export function toBase64(b: Bytes): string {
	let s = "";
	for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
	return btoa(s);
}

export function fromBase64(s: string): Bytes {
	const raw = atob(s);
	const out = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
	return out;
}

export interface Keys {
	auth: string;
	wrap: CryptoKey;
}

export async function deriveKeys(username: string, password: string): Promise<Keys> {
	const base = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
	// The username makes the result unique per account, so one guess cannot be tried against everyone.
	const master = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", iterations: ITERATIONS, salt: enc.encode(`zetadrill|v1|${normaliseUsername(username)}`) }, base, 256);
	const split = await crypto.subtle.importKey("raw", master, "HKDF", false, ["deriveBits", "deriveKey"]);
	const part = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode(info) });
	const auth = new Uint8Array(await crypto.subtle.deriveBits(part("auth"), split, 256));
	return {
		auth: [...auth].map((x) => x.toString(16).padStart(2, "0")).join(""),
		wrap: await crypto.subtle.deriveKey(part("wrap"), split, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
	};
}

async function seal(key: CryptoKey, label: string, data: Bytes): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(label) }, key, data));
	const out = new Uint8Array(12 + body.length);
	out.set(iv);
	out.set(body, 12);
	return toBase64(out);
}

/** Throws if the text was changed, belongs to another label, or the key is wrong. */
async function open(key: CryptoKey, label: string, sealed: string): Promise<Bytes> {
	const b = fromBase64(sealed);
	return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12), additionalData: enc.encode(label) }, key, b.subarray(12)));
}

/** Kept on the device in a form scripts can use but not read out. */
const importDataKey = (raw: Bytes) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

export async function newDataKey(wrap: CryptoKey): Promise<{ key: CryptoKey; wrapped: string }> {
	const raw = crypto.getRandomValues(new Uint8Array(32));
	return { key: await importDataKey(raw), wrapped: await seal(wrap, "data-key", raw) };
}

export async function unwrapDataKey(wrap: CryptoKey, wrapped: string): Promise<CryptoKey> {
	return importDataKey(await open(wrap, "data-key", wrapped));
}

/** The same data key locked with a new password. */
export async function rewrapDataKey(oldWrap: CryptoKey, newWrap: CryptoKey, wrapped: string): Promise<string> {
	return seal(newWrap, "data-key", await open(oldWrap, "data-key", wrapped));
}

async function pipe(data: Bytes, through: CompressionStream | DecompressionStream): Promise<Bytes> {
	return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(through)).arrayBuffer());
}

/** Compressed, then encrypted. `id` is bound in, so the server cannot swap two items. */
export async function sealItem(key: CryptoKey, id: string, value: unknown): Promise<string> {
	return seal(key, id, await pipe(enc.encode(JSON.stringify(value)), new CompressionStream("gzip")));
}

export async function openItem(key: CryptoKey, id: string, sealed: string): Promise<unknown> {
	return JSON.parse(new TextDecoder().decode(await pipe(await open(key, id, sealed), new DecompressionStream("gzip"))));
}

/** Whether two data keys are the same one; neither can be read out to compare. */
export async function sameKey(a: CryptoKey, b: CryptoKey): Promise<boolean> {
	return openItem(b, "same", await sealItem(a, "same", 0)).then(() => true, () => false);
}

/** iOS 16.4+, and any browser from 2023 on. */
export function supported(): boolean {
	return typeof crypto !== "undefined" && !!crypto.subtle && typeof CompressionStream === "function";
}
