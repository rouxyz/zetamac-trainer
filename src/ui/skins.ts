// The themes. Each is a thing people have done sums on, with its own colours, lettering
// and buttons (skins/) and its own way of showing a score (readout.ts). "Classic" is
// the plain look, in dark or light, and stays exactly as it was: it has no data-skin.

export type SkinId = "classic" | "squared" | "adding" | "soroban" | "scoreboard" | "carbon";

export interface Skin {
	id: SkinId;
	name: string;
	/** What it is, for the theme picker. */
	note: string;
	/** The page colour, for the browser's own bars. */
	ground: string;
}

export const SKINS: Skin[] = [
	{ id: "classic", name: "Classic", note: "Plain black or white", ground: "#000000" },
	{ id: "squared", name: "Squared paper", note: "Blue pen, one digit per square", ground: "#ffffff" },
	{ id: "adding", name: "Adding machine", note: "Rubber keys and a paper tape", ground: "#f8bb1c" },
	{ id: "soroban", name: "Soroban", note: "Lacquer and boxwood beads", ground: "#741322" },
	{ id: "scoreboard", name: "Scoreboard", note: "Painted plates on a village green", ground: "#17493a" },
	{ id: "carbon", name: "Carbon copy", note: "Typed slips on blue carbon paper", ground: "#2c3aad" },
];

/** A theme by its stored name. One this version does not know becomes Classic. */
export const skinOf = (id: string): Skin => SKINS.find((s) => s.id === id) ?? SKINS[0];
