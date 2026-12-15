// Default program for a new block (Block 1, approved in the prototype, D-039). Stored as a snapshot in training_block.program_json,
// so later edits to this file never rewrite a block that already exists.
import type { Accessory } from "./analytics/training";

export type Lift = "squat" | "bench" | "dead";
export type Slot = {
  key: string; kind: "lift" | "run" | "cond"; title: string;
  day: number;                       // 0 = Monday
  f45_day?: number;                  // day in F45 weeks (long run moves to Sunday)
  f45_only?: boolean; optional?: boolean;
  main?: Lift; prim?: { name: string; sets: number[]; reps: string[] };
  acc?: Accessory[]; fin?: { name: string; unit: string; by: number[] };
  miles?: number[];                  // per week including the deload
  cue?: string;
};
export type Program = {
  version: 1;
  weeks: { rpe: number; tag: string }[];        // training weeks; the deload follows
  deload: { pct: number; rpe: number; acc_sets: number };
  backoff_pct: number;
  main: Record<Lift, { name: string; lower: boolean; top: number[]; bo: [number, number][]; dl: [number, number] }>;
  slots: Slot[];
  f45_weeks: number[];               // weeks that start with F45 switched on
};

const A = (key: string, name: string, sets: number[], reps: string, rpe: string, opt = false, ss?: string): Accessory => ({ key, name, sets, reps, rpe, opt, ...(ss ? { ss } : {}) });
const ZONE2 = "Heart rate capped at the top of WHOOP zone 2. Walk hills if you drift over.";

export const BLOCK_1: Program = {
  version: 1,
  weeks: [{ rpe: 7, tag: "Find weights" }, { rpe: 7.5, tag: "Build" }, { rpe: 8, tag: "Push" }, { rpe: 8.5, tag: "Peak" }],
  deload: { pct: 0.6, rpe: 6, acc_sets: 2 },
  backoff_pct: 0.9,
  main: {
    squat: { name: "Back Squat", lower: true, top: [5, 5, 4, 3], bo: [[3, 5], [3, 5], [3, 4], [2, 3]], dl: [3, 5] },
    bench: { name: "Barbell Bench", lower: false, top: [5, 5, 4, 3], bo: [[3, 5], [3, 5], [3, 4], [2, 3]], dl: [3, 5] },
    dead: { name: "Deadlift", lower: true, top: [4, 4, 3, 3], bo: [[3, 4], [2, 4], [2, 3], [1, 3]], dl: [2, 4] },
  },
  slots: [
    { key: "LA", kind: "lift", title: "Lower A · Squat", day: 0, main: "squat",
      acc: [A("rdl", "Romanian Deadlift", [3, 3, 3, 3], "8", "7–8"), A("lp", "Leg Press", [3, 3, 3, 3], "10–12", "8"), A("lc", "Lying Leg Curl", [3, 3, 3, 3], "12–15", "8", true)],
      fin: { name: "Bike 30 s hard / 30 s easy", unit: "rounds", by: [8, 10, 10, 12] } },
    { key: "UA", kind: "lift", title: "Upper A · Bench", day: 1, main: "bench",
      acc: [A("bbrow", "Barbell Row", [4, 4, 3, 3], "8", "7–8"), A("lpd", "Lat Pulldown", [3, 3, 3, 3], "10", "8"),
        A("clr", "Cable Lateral Raise", [3, 3, 3, 3], "12–15", "8–9", true), A("ezc", "EZ Curl", [3, 3, 3, 3], "12", "8–9", true, "arms"), A("rpd", "Rope Pushdown", [3, 3, 3, 3], "12", "8–9", true, "arms")],
      fin: { name: "Row erg 250 m hard, 1 min rest", unit: "rounds", by: [4, 5, 5, 6] } },
    { key: "EZ", kind: "run", title: "Easy Run", day: 2, miles: [2.5, 3, 3.5, 3.5, 2], cue: ZONE2 },
    { key: "LB", kind: "lift", title: "Lower B · Deadlift", day: 3, main: "dead",
      acc: [A("bss", "Bulgarian Split Squat", [3, 3, 3, 3], "8/leg", "8"), A("ht", "Barbell Hip Thrust", [3, 3, 3, 3], "10", "8"), A("hlr", "Hanging Leg Raise", [3, 3, 3, 3], "10–12", "8", true)],
      fin: { name: "EMOM: 15 KB swings / 8 burpees", unit: "min", by: [8, 10, 10, 12] } },
    { key: "UB", kind: "lift", title: "Upper B · Incline + Back", day: 4, prim: { name: "Incline DB Press (per DB)", sets: [3, 4, 4, 3], reps: ["8", "8", "6–8", "6"] },
      acc: [A("pu", "Pull-Ups (+ load)", [4, 4, 4, 3], "6–8", "8"), A("cgb", "Close-Grip Bench", [3, 3, 3, 3], "8", "7–8"),
        A("dbrow", "Single-Arm DB Row", [3, 3, 3, 3], "10/arm", "8", true), A("fp", "Cable Face Pull", [3, 3, 3, 3], "15", "8", true)],
      fin: { name: "Arm pump: cable curl + pushdown", unit: "rounds", by: [3, 3, 4, 4] } },
    { key: "F45", kind: "cond", title: "F45 class", day: 5, f45_only: true, optional: true },
    { key: "LR", kind: "run", title: "Long Easy Run", day: 5, f45_day: 6, miles: [3.5, 4, 4.5, 5, 3], cue: ZONE2 + " Finish feeling you could do one more mile." },
  ],
  f45_weeks: [1, 2, 3],
};

/** Exercise names the add form offers (any name can be typed). */
export const LIBRARY = ["Back Squat", "Front Squat", "Hack Squat", "Leg Press", "Bulgarian Split Squat", "Walking Lunge", "Leg Extension", "Lying Leg Curl", "Seated Leg Curl",
  "Romanian Deadlift", "Barbell Hip Thrust", "Back Extension", "Standing Calf Raise", "Barbell Bench", "Incline DB Press", "DB Bench Press", "Close-Grip Bench", "Dips",
  "Overhead Press", "Seated DB Shoulder Press", "Machine Chest Fly", "Barbell Row", "Chest-Supported Row", "Seated Cable Row", "Single-Arm DB Row", "Lat Pulldown",
  "Pull-Ups (+ load)", "Cable Face Pull", "Cable Lateral Raise", "Rear Delt Fly", "EZ Curl", "Hammer Curl", "Bayesian Curl", "Rope Pushdown", "Overhead Cable Tricep Extension",
  "Skull Crusher", "Hanging Leg Raise", "Ab Wheel", "Pallof Press", "Farmer Carry", "Sled Push", "Wall Balls", "Ski Erg", "Row Erg"];
