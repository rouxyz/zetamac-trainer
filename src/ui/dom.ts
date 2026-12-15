// Minimal DOM helpers. Text is always set via text nodes (never innerHTML) so
// stored data can never inject markup.

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown> | null;

export function h<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	attrs?: Attrs,
	...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	if (attrs) {
		for (const [k, v] of Object.entries(attrs)) {
			if (v === undefined || v === null || v === false) continue;
			if (k.startsWith("on") && typeof v === "function") {
				el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
			} else if (k === "class") el.className = String(v);
			else if (k === "style") el.setAttribute("style", String(v));
			else if (k in el && typeof v !== "string") (el as unknown as Record<string, unknown>)[k] = v;
			else el.setAttribute(k, v === true ? "" : String(v));
		}
	}
	append(el, children);
	return el;
}

function append(el: Node, children: (Child | Child[])[]): void {
	for (const c of children) {
		if (Array.isArray(c)) append(el, c);
		else if (c === null || c === undefined || c === false) continue;
		else el.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
	}
}

const SVG = "http://www.w3.org/2000/svg";
export function s<K extends keyof SVGElementTagNameMap>(
	tag: K,
	attrs?: Record<string, string | number | undefined>,
	...children: (SVGElement | string | null | undefined)[]
): SVGElementTagNameMap[K] {
	const el = document.createElementNS(SVG, tag);
	if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== undefined) el.setAttribute(k, String(v));
	for (const c of children) {
		if (c === null || c === undefined) continue;
		el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
	}
	return el;
}

export function mount(root: HTMLElement, ...children: (Child | Child[])[]): void {
	root.replaceChildren();
	append(root, children);
}

let toastTimer = 0;
export function toast(msg: string, ms = 2600): void {
	const t = document.getElementById("toast")!;
	t.textContent = msg;
	t.hidden = false;
	clearTimeout(toastTimer);
	toastTimer = window.setTimeout(() => (t.hidden = true), ms);
}

export function fmtDate(t: number, withTime = true): string {
	const d = new Date(t);
	const date = d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
	return withTime ? `${date}, ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : date;
}

export function fmtDuration(ms: number): string {
	const m = Math.round(ms / 60000);
	if (m < 60) return `${m} min`;
	return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function chips<T extends string | number>(
	options: { value: T; label: string }[],
	current: T,
	onPick: (v: T) => void,
): HTMLElement {
	const row = h("div", { class: "row" });
	for (const o of options) {
		row.append(
			h(
				"button",
				{
					class: "chip",
					type: "button",
					"aria-pressed": String(o.value === current),
					onclick: () => onPick(o.value),
				},
				o.label,
			),
		);
	}
	return row;
}
