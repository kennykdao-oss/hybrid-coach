# HYBRID visual redesign: design

Approved by the owner on 2026-12-24 from the clickable mockup. Reference source: `prototype/redesign/App.dc.html` (synthetic data; its `/_blob/` pictures are private and not in this repo). It replaces the "Logbook" look (D-024). Behaviour stays unless listed under "New".

## Look
- Black, white and grays, one orange accent. Geist (300, 400, 500, 600). No monospace, no uppercase labels, no ruled section headers.
- Glass (blur + inner highlight) only on things that float: tab bar, + Weight, the Today panel, sheets, toast. Lists and forms sit on the plain background.
- One big light-weight number per screen where there is one. Sentence case.
- Light and dark, chosen in Settings as System / Light / Dark, plus a sun/moon button on Today.

| Token | Light | Dark |
|---|---|---|
| `--bg` | `#FFFFFF` | `#000000` |
| `--fg` | `#0A0A0A` | `#FFFFFF` |
| `--muted` | `#4A4A4A` | `#A6A6A6` |
| `--line` | `#E6E6E6` | `#262626` |
| `--sel` | `rgba(0,0,0,.08)` | `rgba(255,255,255,.17)` |
| `--accent` (text, bars, dots) | `#D63F08` | `#FF6A2B` |
| `--accent-fill` (white text on it) | `#D63F08` | `#D63F08` |

`--good`, `--warn` and `--bad` stay for safety warnings, zones and errors only.

## Must not be lost
Everything in the live app stays reachable: six tabs (Today, Train, History, Coach, Review, Settings), + Weight, and on Train: lb/kg, Week / Block / Program, week picker, RPE and stats line, F45 switch, day list with holidays and collision notes, hold-to-drag with Undo, "Move to", set logging with RPE, warm-ups, back-offs, supersets, short-on-time, low-recovery, skip lift, add/edit/remove exercise, finisher, WHOOP details and zones, manual miles, finish/skip/reopen, offline queue.

## New
1. **Appearance setting**, stored on the device.
2. **Today** opens on a full-width picture with a glass panel: Mon–Sun strip, that day's workout (tap to log), calories, protein, recovery, weight. Scrolling down shows what Today has now: coach's note, checklist, weekly tiles, 4-week weight chart, logbook.
3. **Pictures follow the workout**: lift, run, other workout, rest. Today and future days use the schedule; past days use what WHOOP recorded, falling back to the schedule. Moving a workout changes the picture, title and calorie target.
4. **Your photos**: added in Settings, one per kind plus one for Coach, each with an optional dark version. Turned black and white on the phone before upload, with no other edits.

## Privacy
The repository is public and dashboard files are served without login. No photo (owner's or licensed stock) may be committed or bundled. Photos live in D1 and are served only to a signed-in owner. The connector gets no photo tool.

## Calories on Today
| Situation | Number | Caption | Second line |
|---|---|---|---|
| Today, target set, under | target − eaten | kcal left | N eaten |
| Today, target set, over | eaten − target | kcal over | N eaten |
| Today, no target | eaten | kcal eaten | No target set |
| Past, logged | eaten | kcal eaten | N over / N under / On target, or No target set |
| Past, partly logged | eaten | kcal eaten | Partly logged |
| Today or past, nothing logged | — | No food logged | target or blank |
| Future | target, or — | kcal target | Planned, or No target set |
