// Minimal D1-compatible wrapper over node:sqlite so the Worker's SQL runs unchanged in Node tests.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

class Stmt {
  constructor(private db: DatabaseSync, private sql: string, private params: unknown[] = []) {}
  bind(...p: unknown[]) { return new Stmt(this.db, this.sql, p); }
  private args() { return this.params.map(v => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v)) as any[]; }
  async all<T = any>() { return { results: this.db.prepare(this.sql).all(...this.args()) as T[], success: true }; }
  async first<T = any>(col?: string) {
    const r = this.db.prepare(this.sql).get(...this.args()) as any;
    if (!r) return null; return (col ? r[col] : r) as T;
  }
  async run() { const r = this.db.prepare(this.sql).run(...this.args()); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
  runSync() { return this.db.prepare(this.sql).run(...this.args()); }
}

export class D1Shim {
  db: DatabaseSync;
  constructor() {
    this.db = new DatabaseSync(":memory:");
    const dir = join(import.meta.dirname, "..", "migrations");
    for (const f of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) this.db.exec(readFileSync(join(dir, f), "utf8"));
  }
  prepare(sql: string) { return new Stmt(this.db, sql); }
  async batch(stmts: Stmt[]) {
    this.db.exec("BEGIN");
    try { const out = []; for (const s of stmts) out.push(await s.run()); this.db.exec("COMMIT"); return out; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  async exec(sql: string) { this.db.exec(sql); return { count: 0 }; }
}
