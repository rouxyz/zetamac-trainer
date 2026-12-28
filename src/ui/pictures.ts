// People's own pictures, behind Home and behind the play screen. They are made smaller,
// kept in this device's storage, and never sent anywhere or put in a backup file.

import { kvDelete, kvGet, kvSet } from "../data/db";
import { store } from "./store";

export type Slot = "home" | "play";
interface Picture {
	type: string;
	bytes: ArrayBuffer;
}

/** Long side in pixels: sharp on a phone, and a few hundred kilobytes. */
const LONGEST = 1600;
const key = (slot: Slot) => `picture:${slot}`;
const urls: Record<Slot, string | null> = { home: null, play: null };

export const pictureUrl = (slot: Slot): string | null => urls[slot];
export const opacityOf = (slot: Slot): number => (slot === "home" ? store.settings.homeOpacity : store.settings.playOpacity);

function use(slot: Slot, p: Picture | undefined): void {
	if (urls[slot]) URL.revokeObjectURL(urls[slot]);
	urls[slot] = p ? URL.createObjectURL(new Blob([p.bytes], { type: p.type })) : null;
}

/** Call at start, and after everything on the device was erased. */
export async function loadPictures(): Promise<void> {
	for (const slot of ["home", "play"] as const) use(slot, await kvGet<Picture>(key(slot)).catch(() => undefined));
	showPictures();
}

/** Returns whether it could be kept. Throws if the file is not a picture this browser can open. */
export async function setPicture(slot: Slot, file: Blob): Promise<boolean> {
	const p = await shrink(file);
	use(slot, p); // shown even if it cannot be kept, as in a private tab
	showPictures();
	return kvSet(key(slot), p).then(() => true, () => false);
}

/** The same picture for the play screen as for Home. */
export async function copyToPlay(): Promise<void> {
	const p = await kvGet<Picture>(key("home"));
	if (!p) return;
	use("play", p);
	showPictures();
	await kvSet(key("play"), p);
}

export async function removePicture(slot: Slot): Promise<void> {
	use(slot, undefined);
	showPictures();
	await kvDelete(key(slot));
}

/** Smaller and as JPEG, which also leaves out where and when a photo was taken. */
async function shrink(file: Blob): Promise<Picture> {
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		img.src = url;
		await img.decode();
		// An SVG can come without a size of its own.
		const [w, h] = [img.naturalWidth || LONGEST, img.naturalHeight || LONGEST];
		const k = Math.min(1, LONGEST / Math.max(w, h));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(w * k));
		canvas.height = Math.max(1, Math.round(h * k));
		const c = canvas.getContext("2d")!;
		c.fillStyle = "#fff"; // JPEG has no see-through parts
		c.fillRect(0, 0, canvas.width, canvas.height);
		c.drawImage(img, 0, 0, canvas.width, canvas.height);
		const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
		if (!blob) throw new Error("no picture");
		return { type: blob.type, bytes: await blob.arrayBuffer() };
	} finally {
		URL.revokeObjectURL(url);
	}
}

export function paint(el: HTMLElement, slot: Slot): void {
	const url = urls[slot];
	el.hidden = !url;
	el.style.backgroundImage = url ? `url("${url}")` : "";
	el.style.opacity = String(opacityOf(slot) / 100);
}

let onHome = true;
/** Put the pictures up as chosen. `home`: whether Home is the page being shown. */
export function showPictures(home = onHome): void {
	onHome = home;
	const back = document.getElementById("backdrop")!;
	paint(back, "home");
	if (!home && !store.settings.pictureEverywhere) back.hidden = true;
	// Text gets a rim of the page colour only where there is a picture behind it.
	document.documentElement.toggleAttribute("data-picture", !back.hidden);
	const play = document.querySelector<HTMLElement>("#game > .picture")!;
	paint(play, "play");
	play.parentElement!.toggleAttribute("data-picture", !play.hidden);
}
