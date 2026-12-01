// Proposals: the only path from an AI suggestion to a target change. Created by the connector; applied only after the
// owner approves with a fresh passkey assertion in the dashboard (see /api/proposals). Safety is re-checked at approval.
import { Hono } from "hono";
import { z } from "zod";
import * as A from "./analytics";
import { effectiveWeights, loadTargetVersions } from "./api";
import { assertionOptions, verifyAssertion, type AuthEnv } from "./auth";
import { nowIso, ulid } from "./util";

type Env = AuthEnv & { TZ_DEFAULT?: string };
const today = (env: Env) => A.localDate(new Date(), env.TZ_DEFAULT ?? "America/New_York");
export const MacroSchema = z.object({ protein_g: z.number().min(0).max(400), carbs_g: z.number().min(0).max(900), fat_g: z.number().min(0).max(300),
  fiber_g: z.number().min(0).max(100).nullable().optional(), water_ml: z.number().min(0).max(8000).nullable().optional() });
export const ProposalIn = z.object({ effective_from: z.string().refine(A.isIsoDate, "YYYY-MM-DD").optional(), training: MacroSchema, rest: MacroSchema,
  rationale: z.string().min(20).max(2000), evidence: z.string().max(2000).optional(), is_formal_review: z.boolean().default(false) });
type Macros = z.infer<typeof MacroSchema>;

async function currentTargets(db: D1Database, date: string) {
  const v = A.versionOn(await loadTargetVersions(db), date);
  if (!v) return null;
  const pick = (k: "training" | "rest") => { const m = v.byType[k] ?? v.byType.all; return m && m.protein_g != null && m.carbs_g != null && m.fat_g != null
    ? { protein_g: m.protein_g, carbs_g: m.carbs_g, fat_g: m.fat_g, fiber_g: m.fiber_g ?? null, water_ml: m.water_ml ?? null } : null; };
  const t = pick("training"), r = pick("rest");
  return t && r ? { version_id: v.id, effective_from: v.effective_from, training: t, rest: r } : null;
}
export async function safetyFor(env: Env, training: Macros, rest: Macros) {
  const db = env.DB, t = today(env);
  const [w, prof, floorPref, cur, lastCut] = await Promise.all([
    effectiveWeights(db, A.addDays(t, -34), t), db.prepare("SELECT * FROM user_profile WHERE id='owner'").first<any>(),
    db.prepare("SELECT value FROM preference WHERE category='calorie_review_floor_kcal' AND active=1").first<any>(), currentTargets(db, t),
    db.prepare(`SELECT decided_at FROM proposal WHERE status='approved' AND json_extract(safety,'$.is_cut') = 1 ORDER BY decided_at DESC LIMIT 1`).first<any>()]);
  const roll = A.rollingAverage(w, A.addDays(t, -27), t).filter(r => r.avg != null);
  const weightKg = roll.length ? roll[roll.length - 1]!.avg! : null;
  const bmr = weightKg && prof?.height_cm && prof?.birth_date ? A.bmrMifflin(weightKg, prof.height_cm, A.diffDays(prof.birth_date, t) / 365.25, prof.sex === "female" ? "female" : "male") : null;
  const res = A.checkProposal({ training, rest, weightKg, bmrKcal: bmr, floorKcal: floorPref ? +floorPref.value : null, current: cur, lastApprovedCut: lastCut ? { decidedAt: lastCut.decided_at } : null, today: t });
  const isCut = cur ? A.kcalOf(training) < A.kcalOf(cur.training) - 25 || A.kcalOf(rest) < A.kcalOf(cur.rest) - 25 : false;
  return { ...res, is_cut: isCut ? 1 : 0, current: cur };
}

/** Called by the MCP tool. Never changes targets. A failing safety check is refused and not stored. */
export async function createProposal(env: Env, input: z.infer<typeof ProposalIn>, author: { clientId: string; clientName: string }) {
  const db = env.DB, t = today(env);
  const eff = input.effective_from && input.effective_from > t ? input.effective_from : A.addDays(t, 1);
  if (eff > A.addDays(t, 60)) throw new Error("effective_from must be within the next 60 days.");
  const s = await safetyFor(env, input.training, input.rest);
  if (!s.ok) return { stored: false as const, safety: s };
  const id = ulid(), now = nowIso();
  const { current, ...safety } = s;
  await db.batch([
    db.prepare("UPDATE proposal SET status='superseded', decided_at=?, decision_note='replaced by a newer proposal' WHERE status='pending'").bind(now),
    db.prepare(`INSERT INTO proposal (id, kind, status, effective_from, payload, current_snapshot, rationale, evidence, safety, is_formal_review, author, client_id, created_at)
      VALUES (?, 'targets', 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, eff, JSON.stringify({ training: input.training, rest: input.rest }), current ? JSON.stringify(current) : null,
      input.rationale, input.evidence ?? null, JSON.stringify(safety), input.is_formal_review ? 1 : 0, author.clientName.slice(0, 100), author.clientId, now),
  ]);
  return { stored: true as const, id, effective_from: eff, safety };
}

// ---------- owner routes (mounted at /api/proposals; session or owner token, but approval always needs a passkey) ----------
export const proposalsApi = new Hono<{ Bindings: Env }>();
// kcal is derived server-side (4/4/9) so the dashboard never does arithmetic.
const withKcal = (x: any) => x && { training: { ...x.training, kcal: Math.round(A.kcalOf(x.training)) }, rest: { ...x.rest, kcal: Math.round(A.kcalOf(x.rest)) } };
const view = (p: any) => ({ ...p, payload: withKcal(JSON.parse(p.payload)), current_snapshot: p.current_snapshot ? withKcal(JSON.parse(p.current_snapshot)) : null, safety: JSON.parse(p.safety) });
proposalsApi.get("/", async c => {
  const rows = (await c.env.DB.prepare("SELECT * FROM proposal ORDER BY created_at DESC LIMIT 50").all<any>()).results;
  return c.json({ proposals: rows.map(view) });
});
proposalsApi.post("/:id/approve/options", async c => {
  const p = await c.env.DB.prepare("SELECT status FROM proposal WHERE id = ?").bind(c.req.param("id")).first<any>();
  if (!p) return c.json({ error: "Not found." }, 404);
  if (p.status !== "pending") return c.json({ error: "This proposal is no longer pending." }, 409);
  return c.json(await assertionOptions(c.env, "approve:" + c.req.param("id")));
});
proposalsApi.post("/:id/approve", async c => {
  const b = z.object({ challenge_id: z.string().max(40), response: z.object({ id: z.string().max(1024) }).passthrough(), note: z.string().max(500).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Face ID is required to approve." }, 400);
  const id = c.req.param("id"), db = c.env.DB;
  const v = await verifyAssertion(c.env, b.data.challenge_id, "approve:" + id, b.data.response);   // challenge is bound to this proposal
  if ("error" in v) return c.json({ error: v.error }, v.status as 400);
  const p = await db.prepare("SELECT * FROM proposal WHERE id = ?").bind(id).first<any>();
  if (!p || p.status !== "pending") return c.json({ error: "This proposal is no longer pending." }, 409);
  const pl = JSON.parse(p.payload), s = await safetyFor(c.env, pl.training, pl.rest);
  if (!s.ok) return c.json({ error: "It no longer passes the safety check: " + s.failures.map(f => f.detail).join(" ") }, 409);
  const t = today(c.env), eff = p.effective_from > t ? p.effective_from : t, now = nowIso(), tv = ulid();
  const { current, ...safety } = s;
  await db.batch([
    db.prepare("UPDATE target_version SET effective_to=? WHERE effective_to IS NULL AND effective_from < ?").bind(eff, eff),
    db.prepare("INSERT INTO target_version (id, effective_from, origin, approval_id, note, created_at, updated_at) VALUES (?,?, 'approved_proposal', ?, ?, ?, ?)")
      .bind(tv, eff, id, "Approved coach proposal", now, now),
    ...(["training", "rest"] as const).map(k => db.prepare("INSERT INTO target_daytype (target_version_id, day_type, protein_g, carbs_g, fat_g, fiber_g, water_ml) VALUES (?,?,?,?,?,?,?)")
      .bind(tv, k, pl[k].protein_g, pl[k].carbs_g, pl[k].fat_g, pl[k].fiber_g ?? null, pl[k].water_ml ?? null)),
    db.prepare("UPDATE proposal SET status='approved', decided_at=?, decision_note=?, target_version_id=?, safety=?, effective_from=? WHERE id=?")
      .bind(now, b.data.note ?? null, tv, JSON.stringify(safety), eff, id),
    db.prepare("INSERT INTO correction (id, table_name, row_key, field, old_value, new_value, reason, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(ulid(), "target_version", tv, "created", current?.version_id ?? null, tv, `approved proposal ${id} with passkey`, "owner", now),
  ]);
  return c.json({ ok: true, target_version_id: tv, effective_from: eff });
});
proposalsApi.post("/:id/reject", async c => {
  const b = z.object({ note: z.string().max(500).optional() }).safeParse(await c.req.json().catch(() => ({})));
  const r = await c.env.DB.prepare("UPDATE proposal SET status='rejected', decided_at=?, decision_note=? WHERE id=? AND status='pending'")
    .bind(nowIso(), b.success ? b.data.note ?? null : null, c.req.param("id")).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "This proposal is no longer pending." }, 409);
});

// ---------- action items, notes, check-ins (owner view) ----------
export const coachApi = new Hono<{ Bindings: Env }>();
coachApi.get("/", async c => {
  const db = c.env.DB;
  const [items, notes, checkins] = await Promise.all([
    db.prepare("SELECT * FROM action_item ORDER BY status = 'open' DESC, created_at DESC LIMIT 30").all(),
    db.prepare("SELECT id, author, local_date, body, created_at FROM coaching_note WHERE author IN ('hybrid_ai','owner') ORDER BY created_at DESC LIMIT 10").all(),
    db.prepare("SELECT * FROM checkin ORDER BY created_at DESC LIMIT 10").all()]);
  return c.json({ action_items: items.results, notes: notes.results, checkins: checkins.results });
});
coachApi.post("/action-items/:id", async c => {
  const b = z.object({ status: z.enum(["open", "done", "dropped"]) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Send {status}." }, 400);
  await c.env.DB.prepare("UPDATE action_item SET status=?, updated_at=? WHERE id=?").bind(b.data.status, nowIso(), c.req.param("id")).run();
  return c.json({ ok: true });
});
