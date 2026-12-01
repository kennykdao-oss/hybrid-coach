// Server-side safety check for AI-proposed targets (COACHING_INSTRUCTIONS §4). Pure and tested; the coach can't override it.
export type Macros = { protein_g: number; carbs_g: number; fat_g: number; fiber_g?: number | null; water_ml?: number | null };
export type SafetyInput = {
  training: Macros; rest: Macros;
  weightKg: number | null;                 // current trend weight
  bmrKcal: number | null;                  // Mifflin–St Jeor at current weight, if the profile allows
  floorKcal?: number | null;               // owner-configured review floor; overrides the BMR-based default
  current?: { training: Macros; rest: Macros } | null;
  lastApprovedCut?: { decidedAt: string } | null;   // most recent approved proposal that lowered calories
  today: string;
};
export type Finding = { rule: string; detail: string };
export type SafetyResult = { ok: boolean; failures: Finding[]; warnings: Finding[]; computed: Record<string, number | null> };

export const kcalOf = (m: Macros) => 4 * m.protein_g + 4 * m.carbs_g + 9 * m.fat_g;
const r1 = (x: number) => Math.round(x * 10) / 10;
const DEFAULT_FLOOR = 1800, BMR_FACTOR = 1.3, CUT_COOLDOWN_DAYS = 21, BIG_CHANGE_KCAL = 250;

export function checkProposal(i: SafetyInput): SafetyResult {
  const failures: Finding[] = [], warnings: Finding[] = [];
  const kT = kcalOf(i.training), kR = kcalOf(i.rest);
  const floor = i.floorKcal ?? (i.bmrKcal != null ? Math.round(i.bmrKcal * BMR_FACTOR) : DEFAULT_FLOOR);
  const computed: Record<string, number | null> = { kcal_training: Math.round(kT), kcal_rest: Math.round(kR), kcal_floor: floor, weight_kg: i.weightKg == null ? null : r1(i.weightKg) };

  for (const [label, m, k] of [["training", i.training, kT], ["rest", i.rest, kR]] as const) {
    if (k < floor) failures.push({ rule: "calorie_floor", detail: `${label}-day ${Math.round(k)} kcal is below the review floor of ${floor} kcal; needs a professional's involvement.` });
    const fatPct = k > 0 ? (9 * m.fat_g) / k : 0;
    computed[`fat_pct_${label}`] = r1(fatPct * 100);
    if (fatPct < 0.2) failures.push({ rule: "fat_energy", detail: `${label}-day fat is ${r1(fatPct * 100)}% of energy; minimum 20%.` });
    if (i.weightKg) {
      const p = m.protein_g / i.weightKg, f = m.fat_g / i.weightKg;
      computed[`protein_g_per_kg_${label}`] = r1(p);
      if (p < 1.6) failures.push({ rule: "protein_min", detail: `${label}-day protein ${r1(p)} g/kg; minimum 1.6 g/kg.` });
      else if (p > 2.2) warnings.push({ rule: "protein_high", detail: `${label}-day protein ${r1(p)} g/kg is above the usual 2.2 g/kg; fine if intended, but it crowds out carbs.` });
      if (f < 0.6) failures.push({ rule: "fat_min", detail: `${label}-day fat ${r1(f)} g/kg; minimum 0.6 g/kg.` });
    }
  }
  if (i.weightKg) {
    const c = i.training.carbs_g / i.weightKg;
    computed.carbs_g_per_kg_training = r1(c);
    if (c < 3) failures.push({ rule: "training_carbs", detail: `Training-day carbs ${r1(c)} g/kg; minimum 3 g/kg.` });
  } else warnings.push({ rule: "no_weight", detail: "No recent weigh-ins, so per-kg checks were skipped." });

  if (i.current) {
    const dT = kT - kcalOf(i.current.training), dR = kR - kcalOf(i.current.rest);
    computed.delta_kcal_training = Math.round(dT); computed.delta_kcal_rest = Math.round(dR);
    const isCut = dT < -25 || dR < -25;
    if (isCut && i.lastApprovedCut) {
      const days = Math.round((Date.parse(i.today) - Date.parse(i.lastApprovedCut.decidedAt.slice(0, 10))) / 86400000);
      if (days < CUT_COOLDOWN_DAYS) failures.push({ rule: "repeated_cut", detail: `Calories were cut ${days} days ago; no second cut without ≥ ${CUT_COOLDOWN_DAYS} days of complete data showing a stall.` });
    }
    if (Math.abs(dT) > BIG_CHANGE_KCAL || Math.abs(dR) > BIG_CHANGE_KCAL) warnings.push({ rule: "large_change", detail: `Changes calories by more than ${BIG_CHANGE_KCAL} kcal/day; consider a smaller step.` });
  }
  return { ok: failures.length === 0, failures, warnings, computed };
}
