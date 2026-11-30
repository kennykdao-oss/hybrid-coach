export const KG_PER_LB = 0.45359237;
export const KJ_PER_KCAL = 4.184;
export const lbToKg = (lb: number) => lb * KG_PER_LB;
export const kgToLb = (kg: number) => kg / KG_PER_LB;
export const kjToKcal = (kj: number) => kj / KJ_PER_KCAL;
export const kcalFromMacros = (p: number, c: number, f: number) => 4 * p + 4 * c + 9 * f;
