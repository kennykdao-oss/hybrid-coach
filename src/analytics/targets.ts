import { kcalFromMacros } from "../units";
import { weekday } from "./dates";

export type DayType = "training" | "rest";
export type Macro = { protein_g: number | null; carbs_g: number | null; fat_g: number | null; fiber_g?: number | null; water_ml?: number | null };
export type TargetVersion = { id: string; effective_from: string; effective_to: string | null; byType: Partial<Record<DayType | "all", Macro>> };
export type PlanDay = { weekday: number; day_type: DayType };

/** The target version in effect on `date` (half-open intervals). Historical adherence always uses this, so later changes never rewrite the past. */
export function versionOn(versions: TargetVersion[], date: string): TargetVersion | null {
  let best: TargetVersion | null = null;
  for (const v of versions) if (v.effective_from <= date && (v.effective_to == null || date < v.effective_to) && (!best || v.effective_from > best.effective_from)) best = v;
  return best;
}
export function dayTypeFor(date: string, plan: PlanDay[], override?: DayType | null): DayType {
  if (override) return override;
  return plan.find(p => p.weekday === weekday(date))?.day_type ?? "rest";
}
export function targetFor(versions: TargetVersion[], date: string, dayType: DayType) {
  const v = versionOn(versions, date); if (!v) return null;
  const m = v.byType[dayType] ?? v.byType.all; if (!m) return null;
  const kcal = m.protein_g != null && m.carbs_g != null && m.fat_g != null ? kcalFromMacros(m.protein_g, m.carbs_g, m.fat_g) : null;
  return { versionId: v.id, ...m, kcal };
}
