// Idempotent ingestion. One request = one chunk (≤ 90 records): a handful of bulk reads, then one atomic db.batch() write.
// Rules (DATA_MODEL.md): identical payloads are no-ops; changed payloads supersede + log corrections; cross-source
// disagreements beyond tolerance become import issues and never silently overwrite; manual/corrected values always win.
import type { BatchT, Rec } from "./schema";
import { lbToKg } from "./units";
import { nowIso, sha256, stableJson, ulid } from "./util";

type Env = { DB: D1Database };
const PRIORITY: Record<string, number> = { manual: 100, profile_seed: 90, cronometer_csv: 80, whoop: 70, apple_health: 60, workbook: 40 };
const NUT_FIELDS = ["kcal", "protein_g", "carbs_g", "fat_g", "fiber_g", "water_ml", "sat_fat_g", "sodium_mg", "alcohol_g"] as const;
const KCAL_TOLERANCE = 50;

export type IngestSummary = { job_id: string; duplicate_file: boolean; chunk: number; of: number;
  inserted: number; updated: number; unchanged: number; conflicts: number; issues: number; by_type: Record<string, number> };

const inList = (n: number) => Array(n).fill("?").join(",");

export async function ingestBatch(env: Env, b: BatchT): Promise<IngestSummary> {
  const db = env.DB, now = nowIso(), src = b.source;
  const S: D1PreparedStatement[] = [];
  const sum: IngestSummary = { job_id: "", duplicate_file: false, chunk: b.job.chunk, of: b.job.of, inserted: 0, updated: 0, unchanged: 0, conflicts: 0, issues: 0, by_type: {} };

  // ---- job (dedup by file checksum) ----
  const job = await db.prepare("SELECT id, status FROM import_job WHERE file_sha256 = ?").bind(b.job.file_sha256).first<{ id: string; status: string }>();
  if (job?.status === "done") return { ...sum, job_id: job.id, duplicate_file: true };
  const jobId = job?.id ?? ulid();
  sum.job_id = jobId;
  if (!job) S.push(db.prepare("INSERT INTO import_job (id, source_id, file_name, file_sha256, started_at, status) VALUES (?,?,?,?,?, 'running')")
    .bind(jobId, src, b.job.file_name, b.job.file_sha256, now));

  // ---- bulk reads ----
  const exts = b.records.map(r => r.external_id);
  const hashes = new Map<string, string>();
  for (const r of b.records) hashes.set(r.external_id, await sha256(stableJson(r)));
  const priorRaw = exts.length ? (await db.prepare(`SELECT id, external_id, record_type, payload_sha256, payload_json FROM raw_record
      WHERE source_id = ? AND superseded_by IS NULL AND external_id IN (${inList(exts.length)})`).bind(src, ...exts).all<any>()).results : [];
  const rawByExt = new Map(priorRaw.map(r => [r.external_id + "|" + r.record_type, r]));

  const nutDates = [...new Set(b.records.filter(r => r.type === "nutrition_day").map(r => (r as any).local_date as string))];
  const nutRows = nutDates.length ? (await db.prepare(`SELECT * FROM nutrition_day WHERE local_date IN (${inList(nutDates.length)})`).bind(...nutDates).all<any>()).results : [];
  const nutByDate = new Map(nutRows.map(r => [r.local_date, r]));

  const wDates = [...new Set(b.records.filter(r => r.type === "weight").map(r => (r as any).local_date as string))];
  const wRows = wDates.length ? (await db.prepare(`SELECT * FROM weight_measurement WHERE source_id = ? AND local_date IN (${inList(wDates.length)})`).bind(src, ...wDates).all<any>()).results : [];
  const wByDate = new Map(wRows.map(r => [r.local_date, r]));

  const issue = (o: { source_ref?: string; local_date?: string; field: string; raw_value?: string; issue: string; detail?: string; proposed_value?: string }) => {
    sum.issues++;
    S.push(db.prepare(`INSERT INTO import_issue (id, import_job_id, source_id, source_ref, local_date, field, raw_value, issue, detail, proposed_value, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (source_id, source_ref, field, issue) DO NOTHING`)
      .bind(ulid(), jobId, src, o.source_ref ?? o.local_date ?? null, o.local_date ?? null, o.field, o.raw_value ?? null, o.issue, o.detail ?? null, o.proposed_value ?? null, now));
  };
  const correction = (table: string, key: string, field: string, oldV: unknown, newV: unknown, reason: string) =>
    S.push(db.prepare("INSERT INTO correction (id, table_name, row_key, field, old_value, new_value, reason, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(ulid(), table, key, field, oldV == null ? null : String(oldV), newV == null ? null : String(newV), reason, "source:" + src, now));

  // ---- per record ----
  for (const r of b.records) {
    sum.by_type[r.type] = (sum.by_type[r.type] ?? 0) + 1;
    const h = hashes.get(r.external_id)!;
    const prior = rawByExt.get(r.external_id + "|" + r.type);
    if (prior?.payload_sha256 === h) { sum.unchanged++; continue; }
    const rawId = ulid();
    S.push(db.prepare(`INSERT INTO raw_record (id, source_id, record_type, external_id, local_date, payload_json, payload_sha256, import_job_id, received_at)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(rawId, src, r.type, r.external_id, (r as any).local_date ?? (r as any).effective_from ?? null, stableJson(r), h, jobId, now));
    if (prior) S.push(db.prepare("UPDATE raw_record SET superseded_by = ? WHERE id = ?").bind(rawId, prior.id));
    const isUpdate = !!prior;
    applyCanonical(r, rawId, isUpdate);
  }
  for (const i of b.issues) issue(i);

  if (b.job.chunk === b.job.of - 1)
    S.push(db.prepare("UPDATE import_job SET status = 'done', finished_at = ? WHERE id = ?").bind(now, jobId));
  if (S.length) await db.batch(S);
  return sum;

  // ------------------------------------------------------------------------------
  function applyCanonical(r: Rec, rawId: string, isUpdate: boolean) {
    switch (r.type) {
      case "weight": {
        const kg = r.unit === "lb" ? lbToKg(r.value) : r.value;
        const ex = wByDate.get(r.local_date);
        if (ex) {
          if (Math.abs(ex.kg - kg) > 1e-9) { correction("weight_measurement", ex.id, "kg", ex.kg, kg, "source re-import changed value"); sum.updated++; }
          else sum.unchanged++;
          S.push(db.prepare("UPDATE weight_measurement SET kg=?, raw_record_id=?, source_ref=?, status=?, updated_at=? WHERE id=?")
            .bind(kg, rawId, r.source_ref ?? null, r.status, now, ex.id));
        } else {
          sum.inserted++;
          S.push(db.prepare(`INSERT INTO weight_measurement (id, local_date, kg, fasted, source_id, raw_record_id, source_ref, status, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(ulid(), r.local_date, kg, r.fasted == null ? null : r.fasted ? 1 : 0, src, rawId, r.source_ref ?? null, r.status, now, now));
        }
        return;
      }
      case "nutrition_day": return applyNutrition(r, rawId);
      case "daily_metric":
        (isUpdate ? sum.updated++ : sum.inserted++);
        S.push(db.prepare(`INSERT INTO daily_metric (local_date, metric, value, source_id, source_ref, created_at, updated_at) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT (local_date, metric, source_id) DO UPDATE SET value=excluded.value, source_ref=excluded.source_ref, updated_at=excluded.updated_at`)
          .bind(r.local_date, r.metric, r.value, src, r.source_ref ?? null, now, now));
        return;
      case "target_version": {
        (isUpdate ? sum.updated++ : sum.inserted++);
        const id = "tv_" + src + "_" + r.effective_from;
        S.push(db.prepare(`INSERT INTO target_version (id, effective_from, effective_to, origin, source_ref, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)
          ON CONFLICT (id) DO UPDATE SET effective_to=excluded.effective_to, source_ref=excluded.source_ref, note=excluded.note, updated_at=excluded.updated_at`)
          .bind(id, r.effective_from, r.effective_to ?? null, src === "workbook" ? "historical_import" : "manual", r.source_ref ?? null, r.note ?? null, now, now));
        S.push(db.prepare(`INSERT INTO target_daytype (target_version_id, day_type, protein_g, carbs_g, fat_g, fiber_g, water_ml) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT (target_version_id, day_type) DO UPDATE SET protein_g=excluded.protein_g, carbs_g=excluded.carbs_g, fat_g=excluded.fat_g, fiber_g=excluded.fiber_g, water_ml=excluded.water_ml`)
          .bind(id, r.day_type, r.protein_g, r.carbs_g, r.fat_g, r.fiber_g ?? null, r.water_ml ?? null));
        return;
      }
      case "note":
        (isUpdate ? sum.updated++ : sum.inserted++);
        S.push(db.prepare(`INSERT INTO coaching_note (id, author, local_date, body, source_id, source_ref, created_at) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT (source_id, source_ref) DO UPDATE SET body=excluded.body, local_date=excluded.local_date`)
          .bind(ulid(), r.author, r.local_date ?? null, r.body, src, r.source_ref ?? r.external_id, now));
        return;
      case "context":
        (isUpdate ? sum.updated++ : sum.inserted++);
        S.push(db.prepare(`INSERT INTO context_item (id, kind, title, body, start_date, end_date, source_id, source_ref, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT (source_id, source_ref) DO UPDATE SET kind=excluded.kind, title=excluded.title, body=excluded.body, start_date=excluded.start_date, end_date=excluded.end_date, updated_at=excluded.updated_at`)
          .bind(ulid(), r.kind, r.title, r.body ?? null, r.start_date ?? null, r.end_date ?? null, src, r.source_ref ?? r.external_id, now, now));
        return;
      case "phase":
        (isUpdate ? sum.updated++ : sum.inserted++);
        S.push(db.prepare(`INSERT INTO nutrition_phase (id, kind, start_date, end_date, label, provenance, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)
          ON CONFLICT (id) DO UPDATE SET kind=excluded.kind, start_date=excluded.start_date, end_date=excluded.end_date, label=excluded.label, updated_at=excluded.updated_at`)
          .bind("ph_" + src + "_" + r.start_date, r.kind, r.start_date, r.end_date ?? null, r.label ?? null, r.provenance, now, now));
        return;
      case "profile":
        sum.updated++;
        S.push(db.prepare(`INSERT INTO user_profile (id, display_name, birth_date, height_cm, sex, tz, reference_weight_kg, reference_weight_date, created_at, updated_at)
          VALUES ('owner',?,?,?,?,COALESCE(?, 'America/New_York'),?,?,?,?) ON CONFLICT (id) DO UPDATE SET display_name=COALESCE(excluded.display_name, display_name),
          birth_date=COALESCE(excluded.birth_date, birth_date), height_cm=COALESCE(excluded.height_cm, height_cm), sex=COALESCE(excluded.sex, sex), tz=excluded.tz,
          reference_weight_kg=COALESCE(excluded.reference_weight_kg, reference_weight_kg), reference_weight_date=COALESCE(excluded.reference_weight_date, reference_weight_date), updated_at=excluded.updated_at`)
          .bind(r.display_name ?? null, r.birth_date ?? null, r.height_cm ?? null, r.sex ?? null, r.tz ?? null,
            r.reference_weight_lb != null ? lbToKg(r.reference_weight_lb) : null, r.reference_weight_date ?? null, now, now));
        return;
      case "preference":
        (isUpdate ? sum.updated++ : sum.inserted++);
        S.push(db.prepare(`INSERT INTO preference (id, category, value, note, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT (category, value) DO UPDATE SET note=excluded.note, active=1, updated_at=excluded.updated_at`)
          .bind(ulid(), r.category, r.value, r.note ?? null, src, now, now));
        return;
      case "goal":
        (isUpdate ? sum.updated++ : sum.inserted++);
        S.push(db.prepare(`INSERT INTO goal (id, kind, target_value, unit, target_date, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)
          ON CONFLICT (id) DO UPDATE SET target_value=excluded.target_value, unit=excluded.unit, target_date=excluded.target_date, note=excluded.note, updated_at=excluded.updated_at`)
          .bind("goal_" + r.kind, r.kind, r.target_value ?? null, r.unit ?? null, r.target_date ?? null, r.note ?? null, now, now));
        return;
      case "training_plan":
        (isUpdate ? sum.updated++ : sum.inserted++);
        for (const d of r.days) S.push(db.prepare(`INSERT INTO training_plan (effective_from, weekday, planned, day_type, optional) VALUES (?,?,?,?,?)
          ON CONFLICT (effective_from, weekday) DO UPDATE SET planned=excluded.planned, day_type=excluded.day_type, optional=excluded.optional`)
          .bind(r.effective_from, d.weekday, d.planned, d.day_type, d.optional ? 1 : 0));
        return;
    }
  }

  function applyNutrition(r: Extract<Rec, { type: "nutrition_day" }>, rawId: string) {
    const ex = nutByDate.get(r.local_date);
    const incoming: Record<string, number | null> = Object.fromEntries(NUT_FIELDS.map(f => [f, (r as any)[f] ?? null]));
    if (!ex) {
      sum.inserted++;
      S.push(db.prepare(`INSERT INTO nutrition_day (local_date, ${NUT_FIELDS.join(",")}, completeness, primary_source_id, raw_record_ids, source_ref, created_at, updated_at)
        VALUES (?,${inList(NUT_FIELDS.length)},?,?,?,?,?,?)`).bind(r.local_date, ...NUT_FIELDS.map(f => incoming[f]), r.completeness, src, rawId, r.source_ref ?? null, now, now));
      nutByDate.set(r.local_date, { local_date: r.local_date, ...incoming, completeness: r.completeness, primary_source_id: src });
      return;
    }
    const exProt = ex.completeness === "corrected" || ex.primary_source_id === "manual";
    const sameSource = ex.primary_source_id === src;
    const kcalConflict = ex.kcal != null && incoming.kcal != null && Math.abs(ex.kcal - incoming.kcal) > KCAL_TOLERANCE;
    const conflict = () => {
      sum.conflicts++;
      issue({ local_date: r.local_date, source_ref: r.source_ref ?? r.local_date, field: "kcal", raw_value: String(incoming.kcal), issue: "conflict",
        detail: `Existing ${Math.round(ex.kcal)} kcal from ${ex.primary_source_id} vs ${Math.round(incoming.kcal!)} kcal from ${src}`,
        proposed_value: stableJson({ source: src, completeness: r.completeness, ...incoming }) });
    };
    if (sameSource && !exProt) {
      // Re-import of a changed source record: update and audit each changed field.
      let changed = false;
      for (const f of NUT_FIELDS) if ((ex[f] ?? null) !== incoming[f]) { changed = true; correction("nutrition_day", r.local_date, f, ex[f], incoming[f], "source re-import changed value"); }
      if (ex.completeness !== r.completeness) { changed = true; correction("nutrition_day", r.local_date, "completeness", ex.completeness, r.completeness, "source re-import"); }
      changed ? sum.updated++ : sum.unchanged++;
      S.push(db.prepare(`UPDATE nutrition_day SET ${NUT_FIELDS.map(f => f + "=?").join(",")}, completeness=?, raw_record_ids=?, source_ref=?, updated_at=? WHERE local_date=?`)
        .bind(...NUT_FIELDS.map(f => incoming[f]), r.completeness, rawId, r.source_ref ?? null, now, r.local_date));
      return;
    }
    if (exProt) { if (NUT_FIELDS.some(f => incoming[f] != null && ex[f] != null && Math.abs(ex[f] - incoming[f]!) > 1e-9)) conflict(); fillNulls(); return; }
    if (kcalConflict) { conflict(); fillNulls(); return; }
    // Within tolerance, different source: higher priority source takes over; lower priority only fills gaps.
    if ((PRIORITY[src] ?? 0) > (PRIORITY[ex.primary_source_id] ?? 0)) {
      for (const f of NUT_FIELDS) if (incoming[f] != null && ex[f] !== incoming[f]) correction("nutrition_day", r.local_date, f, ex[f], incoming[f], `higher-priority source ${src}`);
      sum.updated++;
      S.push(db.prepare(`UPDATE nutrition_day SET ${NUT_FIELDS.map(f => f + "=COALESCE(?, " + f + ")").join(",")}, completeness=?, primary_source_id=?, raw_record_ids=?, source_ref=?, updated_at=? WHERE local_date=?`)
        .bind(...NUT_FIELDS.map(f => incoming[f]), r.completeness, src, rawId, r.source_ref ?? null, now, r.local_date));
    } else fillNulls();

    function fillNulls() {
      const fill = NUT_FIELDS.filter(f => ex[f] == null && incoming[f] != null);
      if (!fill.length) { sum.unchanged++; return; }
      sum.updated++;
      for (const f of fill) correction("nutrition_day", r.local_date, f, null, incoming[f], `filled from ${src}`);
      S.push(db.prepare(`UPDATE nutrition_day SET ${fill.map(f => f + "=?").join(",")}, updated_at=? WHERE local_date=?`).bind(...fill.map(f => incoming[f]), now, r.local_date));
    }
  }
}
