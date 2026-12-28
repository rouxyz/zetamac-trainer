// Settings → Appearance: the theme, whether the play screen follows it, and people's own
// pictures behind Home and behind the game.

import { chips, h, toast } from "../dom";
import { copyToPlay, opacityOf, paint, pictureUrl, removePicture, setPicture, showPictures, type Slot } from "../pictures";
import { bigNumber } from "../readout";
import { SKINS, skinOf } from "../skins";
import { type AppSettings, saveSettings, store, type Theme } from "../store";

/** `redraw`: draw the settings page again after a choice that changes what it offers. */
export function appearanceSection(redraw: () => void): HTMLElement {
	const st = store.settings;
	const set = async (change: Partial<AppSettings>) => {
		Object.assign(st, change);
		await saveSettings().catch(() => {}); // where nothing can be stored, it still holds until the app is closed
		showPictures();
		redraw();
	};
	const skin = skinOf(st.skin);
	const modes: { value: Theme; label: string }[] = [
		{ value: "dark", label: "Dark" },
		{ value: "light", label: "Light" },
		{ value: "system", label: "System" },
	];
	return h(
		"div",
		null,
		h(
			"div",
			{ class: "skins", role: "group", "aria-label": "Theme" },
			SKINS.map((s) =>
				h(
					"button",
					// Drawn in its own colours, lettering and button, whatever the theme in use.
					{ class: "skin-card", type: "button", "data-for": s.id, "aria-pressed": String(s.id === skin.id), onclick: () => void set({ skin: s.id }) },
					h("span", { class: "skin-sample", "aria-hidden": "true" }, bigNumber(47, "skin-number"), h("span", { class: "btn primary" }, "Start")),
					h("span", { class: "skin-name" }, s.name),
					h("span", { class: "skin-note" }, s.note),
				),
			),
		),
		skin.id === "classic"
			? h("div", { style: "margin-top:14px" }, chips<Theme>(modes, st.theme, (theme) => void set({ theme })))
			: [
					h("h3", { style: "margin-top:20px" }, "Play screen"),
					chips(
						[...modes.slice(0, 2).map((m) => ({ value: m.value as string, label: `Classic ${m.label.toLowerCase()}` })), { value: "theme", label: "Match the theme" }],
						// "System" is not offered here, so what it comes to at the moment is the one marked.
						st.playSkin ? "theme" : document.documentElement.dataset.theme === "light" ? "light" : "dark",
						(v) => void set(v === "theme" ? { playSkin: true } : { playSkin: false, theme: v as Theme }),
					),
					h("p", { class: "small muted", style: "margin-top:8px" }, "Only the colours and lettering change. Playing works the same either way."),
				],
		h("h2", null, "Your own pictures"),
		h("div", { class: "pictures" }, pictureBox("home", redraw), pictureBox("play", redraw)),
		pictureUrl("home")
			? h(
					"label",
					{ class: "field" },
					h("span", null, "Show the Home picture on every page"),
					h("input", { type: "checkbox", class: "switch", checked: st.pictureEverywhere, onchange: (e: Event) => void set({ pictureEverywhere: (e.target as HTMLInputElement).checked }) }),
				)
			: null,
		h("p", { class: "small muted", style: "margin-top:10px" }, "Pictures stay on this device. They are not uploaded, synced or put in backup files."),
	);
}

/** One picture: a small view of the screen it goes behind, and how strongly it shows. */
function pictureBox(slot: Slot, redraw: () => void): HTMLElement {
	const has = pictureUrl(slot) !== null;
	const name = slot === "home" ? "Home" : "Play screen";
	const back = h("div", { class: "picture" });
	paint(back, slot);
	const value = h("output", null, `${opacityOf(slot)}%`);
	const act = (doing: Promise<void>, failed: string) => doing.catch(() => toast(failed, 4000)).then(redraw);
	const file = h("input", {
		type: "file",
		accept: "image/*",
		hidden: true,
		"aria-label": `Picture for ${name}`,
		onchange: () => {
			const f = file.files?.[0];
			if (f) void act(setPicture(slot, f).then((kept) => void (kept || toast("This browser is not letting Zetadrill save anything, so the picture goes when you close it.", 4000))), "That file could not be used as a picture. Try a JPEG or PNG.");
		},
	});
	const slider = h("input", {
		type: "range",
		min: "5",
		max: "100",
		step: "5",
		value: String(opacityOf(slot)),
		"aria-label": `Opacity of the picture for ${name}`,
		oninput: () => {
			if (slot === "home") store.settings.homeOpacity = Number(slider.value);
			else store.settings.playOpacity = Number(slider.value);
			value.textContent = `${slider.value}%`;
			paint(back, slot);
			showPictures();
		},
		onchange: () => void saveSettings(),
	});
	return h(
		"div",
		{ class: "picture-box", role: "group", "aria-label": name },
		h("h3", null, name),
		slot === "home"
			? h("div", { class: "mini mini-home" }, back, h("b", null, "ℤetadrill"), h("span", { class: "mini-start" }, "Start"))
			: h("div", { class: "mini mini-play game-look" }, back, h("small", null, "Time: 96"), h("small", null, "Score: 14"), h("b", null, "7 × 86"), h("span", { class: "mini-input" })),
		file,
		h("div", { class: "row" }, h("button", { class: "btn small", type: "button", onclick: () => file.click() }, has ? "Change" : "Choose a picture"), has ? h("button", { class: "btn small quiet", type: "button", onclick: () => void act(removePicture(slot), "Could not remove it.") }, "Remove") : null),
		slot === "play" && !has && pictureUrl("home") ? h("button", { class: "link small", type: "button", onclick: () => void act(copyToPlay(), "Could not copy it.") }, "Use the Home picture") : null,
		has ? h("label", { class: "slider" }, h("span", null, "Opacity ", value), slider) : null,
	);
}
