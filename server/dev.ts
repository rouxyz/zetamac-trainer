// The account server on this computer, for development and tests: the same accounts.ts
// over Node's built-in SQLite. Run with `npm run server`. Data is in memory unless a
// file is given: `node server/dev.ts accounts.db`.

import { createServer } from "node:http";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { captchaWord } from "./captcha.ts";
import { createWorker, type Database, type Env, type Statement } from "./accounts.ts";

/** Cloudflare's D1 interface over SQLite. */
export function localDatabase(file = ":memory:"): Database {
	const db = new DatabaseSync(file);
	const make = (sql: string, args: SQLInputValue[] = []): Statement & { exec: () => unknown } => {
		const rows = () => db.prepare(sql).all(...args);
		return {
			bind: (...v) => make(sql, v as SQLInputValue[]),
			first: async <T>() => (rows()[0] as T | undefined) ?? null,
			all: async <T>() => {
				const results = rows() as T[];
				const one = (pragma: string) => Object.values(db.prepare(`PRAGMA ${pragma}`).get()!)[0] as number;
				return { results, meta: { size_after: one("page_count") * one("page_size") } };
			},
			run: async () => void rows(),
			exec: rows,
		};
	};
	return {
		prepare: (sql) => make(sql),
		async batch(statements) {
			db.exec("BEGIN");
			try {
				const out = statements.map((s) => (s as ReturnType<typeof make>).exec());
				db.exec("COMMIT");
				return out;
			} catch (e) {
				db.exec("ROLLBACK");
				throw e;
			}
		},
	};
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
	const port = Number(process.env.PORT ?? 8799);
	// Browser tests cannot read the picture, so they set the word themselves.
	const worker = createWorker(() => process.env.CAPTCHA_WORD ?? captchaWord());
	const env: Env = { DB: localDatabase(process.argv[2]), ORIGINS: process.env.ORIGINS ?? "http://localhost:5173,http://localhost:4173" };
	createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		try {
			for await (const c of req) chunks.push(c as Buffer);
		} catch {
			return; // the page was closed while it was sending: nobody is waiting for an answer
		}
		const r = await worker.fetch(
			new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }),
			env,
		);
		res.writeHead(r.status, Object.fromEntries(r.headers));
		res.end(await r.text());
	}).listen(port, () => console.log(`Account server on http://localhost:${port}`));
}
