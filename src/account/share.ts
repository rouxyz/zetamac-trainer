// Sending and withdrawing the optional stats (src/engine/share.ts). They go to the
// server under a random id made when sharing is switched on. The id is separate from
// any account, no log-in is sent with it, and it exists so that switching off can
// delete what was shared.

import { kvGet, kvSet } from "../data/db";
import { sharedStats } from "../engine/share";
import { data, saveSettings, store } from "../ui/store";
import { ACCOUNTS_URL, call } from "./api";

const today = () => new Date().toDateString();

async function withdraw(): Promise<void> {
	const ids = (await kvGet<string[]>("shareWithdraw")) ?? [];
	for (const id of ids) await call("/stats/delete", { id });
	if (ids.length) await kvSet("shareWithdraw", []);
}

/** At most once a day; quietly does nothing when off, offline or too early. */
export async function shareIfDue(force = false): Promise<void> {
	if (!ACCOUNTS_URL || navigator.onLine === false) return;
	try {
		await withdraw();
		const { shareStats, shareId } = store.settings;
		if (!shareStats || !shareId || (!force && (await kvGet<string>("sharedOn")) === today())) return;
		const stats = sharedStats((await data()).coach);
		if (!stats || store.settings.shareId !== shareId) return;
		await call("/stats", { id: shareId, stats });
		await kvSet("sharedOn", today());
	} catch {
		// Not important enough to bother anyone about; the next day tries again.
	}
}

export async function startSharing(): Promise<void> {
	store.settings.shareStats = true;
	store.settings.shareId = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
	await saveSettings();
	await shareIfDue(true);
}

/** Switch off and delete what was shared. If offline, the deletion is sent later. */
export async function stopSharing(): Promise<boolean> {
	const id = store.settings.shareId;
	store.settings.shareStats = false;
	store.settings.shareId = "";
	await saveSettings();
	if (id) await kvSet("shareWithdraw", [...((await kvGet<string[]>("shareWithdraw")) ?? []), id]);
	await shareIfDue();
	return ((await kvGet<string[]>("shareWithdraw")) ?? []).length === 0;
}
