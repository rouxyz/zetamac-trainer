// History: every saved session, per-question review, side-by-side comparison,
// the adaptive plan that produced it, and deletion.

import { OP_LABEL } from "../../core/skills";
import { fmtPct, fmtSec } from "../../core/stats";
import type { Op, QuestionRecord, SessionRecord } from "../../core/types";
import { status } from "../../account/account";
import { deleteSession } from "../../data/db";
import { statsOf } from "../../engine/insights";
import { fmtDate, fmtDuration, h, mount, toast } from "../dom";
import { askFirst } from "../sheet";
import { data, invalidate } from "../store";
import { questionTable } from "./common";

let compareSel: string[] = [];

export async function renderHistory(root: HTMLElement, sub?: string): Promise<void> {
	const d = await data();
	if (sub?.startsWith("compare")) return renderCompare(root, d.sessions, d.questions);
	if (sub) {
		const s = d.sessions.find((x) => x.id === sub);
		if (s) return renderDetail(root, s, d.questions.filter((q) => q.sessionId === s.id));
	}
	const list = [...d.sessions].reverse();
	const qBySession = new Map<string, QuestionRecord[]>();
	for (const q of d.questions) {
		if (!qBySession.has(q.sessionId)) qBySession.set(q.sessionId, []);
		qBySession.get(q.sessionId)!.push(q);
	}
	const compareBtn = h("a", { class: "btn small", href: "#/history/compare" }, "Compare (0/2)");
	const updateCompare = () => {
		compareBtn.textContent = `Compare (${compareSel.length}/2)`;
		compareBtn.style.opacity = compareSel.length === 2 ? "1" : "0.5";
		compareBtn.style.pointerEvents = compareSel.length === 2 ? "auto" : "none";
	};
	compareSel = compareSel.filter((id) => d.sessions.some((s) => s.id === id));
	updateCompare();
	mount(
		root,
		h("div", { class: "spread" }, h("h1", null, "History"), compareBtn),
		list.length === 0 ? h("p", { class: "muted" }, "No sessions yet.") : null,
		list.map((s) => {
			const st = statsOf(qBySession.get(s.id) ?? []);
			const box = h("input", {
				type: "checkbox",
				class: "switch",
				"aria-label": "Select for comparison",
				checked: compareSel.includes(s.id),
				onclick: (e: Event) => e.stopPropagation(),
				onchange: (e: Event) => {
					const on = (e.target as HTMLInputElement).checked;
					compareSel = on ? [...compareSel, s.id].slice(-2) : compareSel.filter((x) => x !== s.id);
					void renderHistory(root);
				},
			});
			return h(
				"div",
				{ class: "spread", style: "border-bottom:0.5px solid var(--line)" },
				h(
					"a",
					{ class: "item", href: `#/history/${s.id}`, style: "border:0;flex:1" },
					h(
						"div",
						null,
						h("div", null, s.label, s.interrupted || s.paused ? h("span", { class: "small muted" }, s.interrupted ? " · interrupted" : " · paused") : null),
						h("div", { class: "small muted" }, `${fmtDate(s.endedAt)} · ${fmtPct(st.acc)} · ${fmtSec(st.med)}`),
					),
					h("div", { class: "num", style: "font-size:20px;font-weight:600" }, String(s.score)),
				),
				box,
			);
		}),
	);
}

function sessionStats(s: SessionRecord, qs: QuestionRecord[]): [string, string][] {
	const st = statsOf(qs);
	return [
		["Score", String(s.score)],
		["Attempted", String(s.attempted)],
		["With errors", String(s.withErrors)],
		["Wrong entries", String(s.wrongEntries)],
		["First-try accuracy", fmtPct(st.acc)],
		["Median time", fmtSec(st.med)],
		["Active time", fmtDuration(s.activeMs)],
		...(["add", "sub", "mul", "div"] as Op[]).map((op): [string, string] => {
			const o = statsOf(qs.filter((q) => q.op === op));
			return [OP_LABEL[op], o.n ? `${o.n} · ${fmtPct(o.acc)} · ${fmtSec(o.med)}` : "–"];
		}),
		["Flags", [s.interrupted ? "interrupted" : s.paused ? "paused" : "", s.fatigue ? "possible fatigue" : ""].filter(Boolean).join(", ") || "–"],
	];
}

function renderDetail(root: HTMLElement, s: SessionRecord, qs: QuestionRecord[]): void {
	let onlyWrong = false;
	const table = h("div");
	const drawTable = () => mount(table, questionTable(qs, onlyWrong));
	drawTable();
	const remove = h(
		"button",
		{
			class: "btn small danger",
			type: "button",
			onclick: async () => {
				if (!(await askFirst("Delete this session?", `It goes with all its questions${status() ? ", on all your devices" : ""}. This cannot be undone.`, "Delete session"))) return;
				remove.disabled = true;
				try {
					await deleteSession(s.id);
				} catch {
					remove.disabled = false;
					toast("Could not delete it. Try again.");
					return;
				}
				invalidate();
				toast("Session deleted");
				location.hash = "#/history";
			},
		},
		"Delete session",
	);
	mount(
		root,
		// At the top, not under what can be a hundred questions.
		h("div", { class: "spread history-top" }, h("a", { href: "#/history", class: "link small" }, "← History"), remove),
		h("h1", null, s.label),
		h("p", { class: "muted small" }, fmtDate(s.endedAt)),
		h("div", { class: "list" }, sessionStats(s, qs).map(([k, v]) => h("div", { class: "spread" }, h("span", { class: "muted" }, k), h("span", { class: "num" }, v)))),
		s.plan
			? h(
					"div",
					null,
					h("h2", null, "Recommendation used"),
					h("div", { class: "card" }, h("h3", null, s.plan.title), h("ul", { class: "insights" }, s.plan.reasons.map((r) => h("li", { class: "info" }, r))), h("p", { class: "small muted" }, s.plan.goal)),
				)
			: null,
		h(
			"div",
			{ class: "spread" },
			h("h2", null, "Questions"),
			h(
				"label",
				{ class: "small row" },
				h("input", {
					type: "checkbox",
					onchange: (e: Event) => {
						onlyWrong = (e.target as HTMLInputElement).checked;
						drawTable();
					},
				}),
				"Errors only",
			),
		),
		table,
	);
}

function renderCompare(root: HTMLElement, sessions: SessionRecord[], questions: QuestionRecord[]): void {
	const picked = compareSel.map((id) => sessions.find((s) => s.id === id)).filter((s): s is SessionRecord => !!s);
	if (picked.length !== 2) {
		mount(root, h("p", null, h("a", { href: "#/history", class: "link small" }, "← History")), h("p", { class: "muted" }, "Select two sessions in History to compare."));
		return;
	}
	picked.sort((a, b) => a.endedAt - b.endedAt);
	const [a, b] = picked.map((s) => sessionStats(s, questions.filter((q) => q.sessionId === s.id)));
	mount(
		root,
		h("p", null, h("a", { href: "#/history", class: "link small" }, "← History")),
		h("h1", null, "Compare"),
		h(
			"div",
			{ class: "scroll-x" },
			h(
				"table",
				null,
				h("thead", null, h("tr", null, h("th", null, ""), ...picked.map((s) => h("th", null, `${s.label}`, h("br"), fmtDate(s.endedAt, false))))),
				h("tbody", null, a.map(([k, v], i) => h("tr", null, h("td", null, k), h("td", null, v), h("td", null, b[i][1])))),
			),
		),
	);
}
