import { z } from "zod";
import { isIsoDate } from "./analytics/dates";

const date = z.string().refine(isIsoDate, "must be YYYY-MM-DD");
const num = z.number().finite();
const ext = z.string().min(1).max(200);
const ref = z.string().max(200).optional();
const text = (n: number) => z.string().max(n);

export const SOURCES = ["workbook", "cronometer_csv", "manual", "apple_health", "profile_seed"] as const;
export const Completeness = z.enum(["complete", "partial", "estimated", "provisional", "corrected", "needs_review"]);

export const Record = z.discriminatedUnion("type", [
  z.object({ type: z.literal("weight"), external_id: ext, local_date: date, value: num.positive(), unit: z.enum(["lb", "kg"]), fasted: z.boolean().optional(), source_ref: ref,
    status: z.enum(["ok", "needs_review"]).default("ok") }),
  z.object({ type: z.literal("nutrition_day"), external_id: ext, local_date: date, completeness: Completeness, source_ref: ref,
    kcal: num.nonnegative().nullable().optional(), protein_g: num.nonnegative().nullable().optional(), carbs_g: num.nonnegative().nullable().optional(),
    fat_g: num.nonnegative().nullable().optional(), fiber_g: num.nonnegative().nullable().optional(), water_ml: num.nonnegative().nullable().optional(),
    sat_fat_g: num.nonnegative().nullable().optional(), sodium_mg: num.nonnegative().nullable().optional(), alcohol_g: num.nonnegative().nullable().optional() }),
  z.object({ type: z.literal("daily_metric"), external_id: ext, local_date: date, metric: z.enum(["steps", "sleep_hours", "peak_stress"]), value: num, source_ref: ref }),
  z.object({ type: z.literal("target_version"), external_id: ext, effective_from: date, effective_to: date.nullable().optional(),
    day_type: z.enum(["all", "training", "rest"]), protein_g: num.nullable(), carbs_g: num.nullable(), fat_g: num.nullable(),
    fiber_g: num.nullable().optional(), water_ml: num.nullable().optional(), note: text(500).optional(), source_ref: ref }),
  z.object({ type: z.literal("note"), external_id: ext, author: z.enum(["former_coach", "client", "owner"]), local_date: date.optional(), body: text(20000), source_ref: ref }),
  z.object({ type: z.literal("context"), external_id: ext, kind: text(40), title: text(200), body: text(5000).optional(), start_date: date.optional(), end_date: date.optional(), source_ref: ref }),
  z.object({ type: z.literal("phase"), external_id: ext, kind: z.enum(["cut", "maintenance", "build", "competition_prep", "calibration", "travel", "unknown"]),
    start_date: date, end_date: date.nullable().optional(), label: text(200).optional(), provenance: z.enum(["owner_confirmed", "historical_inferred", "historical_labeled"]) }),
  z.object({ type: z.literal("profile"), external_id: ext, display_name: text(80).optional(), birth_date: date.optional(), height_cm: num.optional(), sex: z.enum(["male", "female"]).optional(),
    tz: text(60).optional(), reference_weight_lb: num.optional(), reference_weight_date: date.optional() }),
  z.object({ type: z.literal("preference"), external_id: ext, category: text(40), value: text(120), note: text(300).optional() }),
  z.object({ type: z.literal("goal"), external_id: ext, kind: text(40), target_value: num.optional(), unit: text(10).optional(), target_date: date.optional(), note: text(300).optional() }),
  z.object({ type: z.literal("training_plan"), external_id: ext, effective_from: date,
    days: z.array(z.object({ weekday: z.number().int().min(0).max(6), planned: text(80), day_type: z.enum(["training", "rest"]), optional: z.boolean().default(false) })).length(7) }),
]);
export type Rec = z.infer<typeof Record>;

export const Issue = z.object({ source_ref: ref, local_date: date.optional(), field: text(40), raw_value: text(200).optional(),
  issue: z.enum(["non_numeric", "typo_suspected", "partial_day", "out_of_range", "unit_inferred", "text_in_numeric", "conflict"]),
  detail: text(500).optional(), proposed_value: text(200).optional() });

export const Batch = z.object({
  source: z.enum(SOURCES),
  job: z.object({ file_name: text(200), file_sha256: z.string().regex(/^[a-f0-9]{64}$/), chunk: z.number().int().min(0), of: z.number().int().min(1) }),
  records: z.array(Record).max(90),   // D1: ≤100 bound params per query, ~50 calls per request on the free plan
  issues: z.array(Issue).max(200).default([]),
});
export type BatchT = z.infer<typeof Batch>;
