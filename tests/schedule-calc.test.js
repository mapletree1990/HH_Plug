// The schedule's pure rules. Run from the repo root:  node --test tests/schedule-calc.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const calc = require("../triplex-schedule-plugin.js");

const TECH = { rate: 1, kind: "crew", name: "Audio Technician", trackId: 0, track: null };
const CHIEF = { rate: 2, kind: "crew", name: "Audio Crew Chief", trackId: 0, track: null };
const ARTIC = { rate: 3, kind: "vehicle", name: "Artic", trackId: 0, track: null };
const CLIENT = { rate: 4, kind: "vehicle", name: "Client Transport", trackId: 0, track: null };
const RATES = {
  1: { standard: 20000, travel: 10000, day_off: null },           // a technician: days off are not charged
  2: { standard: 30000, travel: 15000, day_off: 10000 },
  3: { tour: 100000 },
  4: {}                                                           // the client's own transport has no rate
};
const d = (n) => "2027-03-" + String(n).padStart(2, "0");
const pos = (id, base) => Object.assign({ id }, base);
// paint(cells, 1, "standard", 1, 2, 3) fills position 1 on the 1st, 2nd and 3rd.
function paint(cells, id, value, ...days) {
  cells[id] = cells[id] || {};
  days.forEach((n) => { cells[id][d(n)] = value; });
  return cells;
}

test("a role is one line per rate type, counted in person-days", () => {
  const positions = [1, 2, 3].map((n) => pos(n, TECH)), cells = {};
  paint(cells, 1, "standard", 1, 2, 3, 5); paint(cells, 2, "standard", 1, 2, 3, 5); paint(cells, 3, "standard", 3, 5);
  paint(cells, 1, "travel", 4); paint(cells, 2, "travel", 4); paint(cells, 3, "travel", 4);
  paint(cells, 1, "day_off", 6);
  const { rows, uncharged } = calc.rowsFor(positions, cells, RATES);
  assert.deepEqual(rows.map((r) => [r.key, r.qty, r.unit, r.start, r.end, r.detail]), [
    ["crew:0:1:standard", 10, 20000, d(1), d(5), "3 people: 2 × 4 days, 1 × 2 days"],
    ["crew:0:1:travel", 3, 10000, d(4), d(4), "3 people × 1 day"]
  ]);
  assert.equal(rows[0].description, "Audio Technician");
  assert.equal(rows[1].description, "Audio Technician: travel days");
  assert.equal(rows[0].total, 10 * 20000);
  assert.equal(uncharged, 1);                                      // the technician's day off
  const one = calc.rowsFor(positions.slice(0, 1), paint({}, 1, "standard", 1, 2), RATES);
  assert.equal(one.rows[0].detail, "1 person × 2 days");
});

test("a vehicle is one line per type for the tour, and an unrated one makes none", () => {
  const positions = [pos(1, ARTIC), pos(2, ARTIC), pos(3, ARTIC), pos(4, CLIENT)], cells = {};
  paint(cells, 1, "load", 1); paint(cells, 1, "on", 2, 3); paint(cells, 1, "tip", 9); paint(cells, 2, "on", 2, 3, 4);
  paint(cells, 4, "on", 2);
  const { rows, uncharged } = calc.rowsFor(positions, cells, RATES);
  assert.deepEqual(rows.map((r) => [r.key, r.qty, r.unit, r.start, r.end, r.detail]), [
    ["vehicle:0:3", 2, 100000, d(1), d(9), "2 vehicles for the tour"]      // the third artic's column is empty
  ]);
  assert.equal(uncharged, 1);
});

test("every line starts its detail with the schedule's name, and each schedule makes its own", () => {
  const positions = [Object.assign(pos(1, TECH), { trackId: 1, track: "Main tour" }),
    Object.assign(pos(2, TECH), { trackId: 2, track: "Delay tech" })], cells = {};
  paint(cells, 1, "standard", 1, 2); paint(cells, 2, "standard", 5);
  const { rows } = calc.rowsFor(positions, cells, RATES);
  assert.deepEqual(rows.map((r) => [r.key, r.detail]), [
    ["crew:1:1:standard", "Main tour: 1 person × 2 days"], ["crew:2:1:standard", "Delay tech: 1 person × 1 day"]]);
});

test("a column's charge counts days, and a tour once", () => {
  const cells = {};
  paint(cells, 1, "standard", 1, 2); paint(cells, 1, "travel", 3); paint(cells, 1, "day_off", 4); paint(cells, 2, "on", 1, 2, 3);
  assert.deepEqual(calc.positionCharge(pos(1, TECH), cells, RATES), { charged: 3, uncharged: 1, total: 20000 * 2 + 10000 });
  assert.deepEqual(calc.positionCharge(pos(1, CHIEF), cells, RATES), { charged: 4, uncharged: 0, total: 30000 * 2 + 15000 + 10000 });
  assert.deepEqual(calc.positionCharge(pos(2, ARTIC), cells, RATES), { charged: 3, uncharged: 0, total: 100000 });
  assert.deepEqual(calc.positionCharge(pos(2, CLIENT), cells, RATES), { charged: 0, uncharged: 3, total: 0 });
  assert.deepEqual(calc.positionCharge(pos(9, ARTIC), cells, RATES), { charged: 0, uncharged: 0, total: 0 });
});

test("diff adds, changes, keeps and removes, and leaves a changed price alone unless asked", () => {
  const cells = {};
  paint(cells, 1, "standard", 1, 2, 3); paint(cells, 2, "standard", 1, 2);
  const { rows } = calc.rowsFor([pos(1, TECH), pos(2, CHIEF)], cells, RATES);
  const existing = {
    "crew:0:1:standard": { key: "crew:0:1:standard", detail: "1 person × 2 days", qty: 2, unit: 30000, start: d(1), end: d(2) },   // a day short, discounted by hand
    "crew:0:2:standard": { key: "crew:0:2:standard", detail: "1 person × 2 days", qty: 2, unit: 40000, start: d(1), end: d(2) },   // right, but its price was changed
    "crew:0:1:travel": { key: "crew:0:1:travel", detail: "1 person × 1 day", qty: 1, unit: 10000, start: d(4), end: d(4) }         // no longer needed
  };
  const said = (list) => list.map((c) => [c.action, c.key]);
  assert.deepEqual(said(calc.diff(rows, existing)), [["change", "crew:0:1:standard"], ["same", "crew:0:2:standard"], ["remove", "crew:0:1:travel"]]);
  assert.deepEqual(said(calc.diff(rows, existing, true)), [["change", "crew:0:1:standard"], ["change", "crew:0:2:standard"], ["remove", "crew:0:1:travel"]]);
  assert.deepEqual(said(calc.diff(rows, {})), [["add", "crew:0:1:standard"], ["add", "crew:0:2:standard"]]);
});

test("a crew day is charged as its day type", () => {
  assert.deepEqual(["travel", "day_off", "show", "prep", "other", undefined].map(calc.rateTypeFor),
    ["travel", "day_off", "standard", "standard", "standard", "standard"]);
});

test("days fold into runs of one type at one venue", () => {
  const runs = calc.dayRuns([{ date: d(3), type: "show", venue: "O2 " }, { date: d(1), type: "travel", venue: "" },
    { date: d(2), type: "show", venue: "O2" }, { date: d(5), type: "show", venue: "O2" }]);
  assert.deepEqual(runs, [{ first: d(1), last: d(1), type: "travel", venue: null }, { first: d(2), last: d(3), type: "show", venue: "O2" },
    { first: d(5), last: d(5), type: "show", venue: "O2" }]);
});

test("a plan survives being stored and read back, and its charge view turns crew days into rate types", () => {
  const plan = calc.newPlan(), tech = plan.rates.find((r) => r.name === "Audio Technician"), artic = plan.rates.find((r) => r.name === "Artic");
  const t = { id: plan.nextId++, name: "Main tour", start: d(1), end: d(4), days: {}, cols: [] };
  calc.dateRange(d(1), d(4)).forEach((day, i) => { t.days[day] = { t: ["travel", "show", "show", "day_off"][i], venue: i ? "O2" : "", note: "" }; });
  calc.addColumns(plan, t, tech.id, 2); calc.addColumns(plan, t, artic.id, 1);
  plan.tracks.push(t);
  assert.deepEqual(t.cols.map((c) => c.label), ["Audio Technician 1", "Audio Technician 2", "Artic 1"]);
  calc.dateRange(d(1), d(4)).forEach((day) => { t.cols[0].cells[day] = "on"; });
  t.cols[1].cells[d(2)] = "on"; t.cols[2].cells[d(1)] = "load"; t.cols[2].cells[d(2)] = "drive";

  const back = calc.unpack(calc.pack(plan));
  assert.deepEqual(back, plan);

  const view = calc.chargeView(back, back.tracks[0]), { rows, uncharged } = calc.rowsFor(view.positions, view.cells, view.rates);
  assert.deepEqual(rows.map((r) => [r.description, r.detail, r.qty, r.unit]), [
    ["Audio Technician", "Main tour: 2 people: 1 × 2 days, 1 × 1 day", 3, 20000],
    ["Audio Technician: travel days", "Main tour: 1 person × 1 day", 1, 10000],
    ["Artic", "Main tour: 1 vehicle for the tour", 1, 100000]]);
  assert.equal(uncharged, 1);                                      // the day off has no rate
});

test("shrinking a schedule's dates removes the days outside and their boxes", () => {
  const plan = calc.newPlan(), t = { id: 99, name: "T", start: d(1), end: d(1), days: {}, cols: [] };
  calc.setRange(t, d(1), d(5));
  calc.addColumns(plan, t, plan.rates[0].id, 1);
  [1, 2, 5].forEach((n) => { t.cols[0].cells[d(n)] = "on"; });
  assert.deepEqual(calc.rangeLoss(t, d(2), d(4)), { days: 2, boxes: 2 });
  calc.setRange(t, d(2), d(4));
  assert.deepEqual(Object.keys(t.days), [d(2), d(3), d(4)]);
  assert.deepEqual(t.cols[0].cells, { [d(2)]: "on" });
});

test("money is typed in pounds and held in pence", () => {
  assert.deepEqual(["450", "237.50", "£1,250", "", "abc", "1.234"].map(calc.parseMoney), [45000, 23750, 125000, null, undefined, undefined]);
  assert.deepEqual([45000, 23750, null].map(calc.money), ["£450", "£237.50", ""]);
});

test("a travel day at the full day price is counted on the working-day line, not a second one", () => {
  const plan = calc.newPlan(), tech = plan.rates.find((r) => r.name === "Audio Technician");
  tech.prices.travel = tech.prices.standard;
  const t = { id: plan.nextId++, name: "Main tour", start: d(1), end: d(3), days: {}, cols: [] };
  calc.dateRange(d(1), d(3)).forEach((day, i) => { t.days[day] = { t: ["travel", "show", "travel"][i], venue: "", note: "" }; });
  calc.addColumns(plan, t, tech.id, 1);
  calc.dateRange(d(1), d(3)).forEach((day) => { t.cols[0].cells[day] = "on"; });
  const v = calc.chargeView(plan, t), out = calc.rowsFor(v.positions, v.cells, v.rates);
  assert.deepEqual(out.rows.map((r) => [r.description, r.qty, r.total]), [["Audio Technician", 3, 3 * tech.prices.standard]]);
});

test("a pasted tour schedule is read into days: mixed date styles, runs of days, types from the words", () => {
  const out = calc.parseSchedule([
    "TOUR DATES",
    "Mon 1 Feb - Prep at warehouse",
    "Tue 2nd February: Travel to London",
    "03/02/27\tO2 Arena, London\tDoors 19.30",
    "Feb 4-5 Manchester AO Arena",
    "6 Feb – Day off",
    "7 Feb to 8 Feb Glasgow Hydro",
    "2027-02-09 Load out",
    "", "Any questions call the office"
  ].join("\n"), "2027-01-10");
  assert.deepEqual(out.days.map((x) => [x.date, x.t, x.venue]), [
    ["2027-02-01", "prep", "warehouse"], ["2027-02-02", "travel", ""], ["2027-02-03", "show", "O2 Arena, London"],
    ["2027-02-04", "show", "Manchester AO Arena"], ["2027-02-05", "show", "Manchester AO Arena"], ["2027-02-06", "day_off", ""],
    ["2027-02-07", "show", "Glasgow Hydro"], ["2027-02-08", "show", "Glasgow Hydro"], ["2027-02-09", "load_out", ""]]);
  assert.equal(out.skipped, 2);
  assert.equal(out.days[1].note, "Travel to London");
  assert.equal(out.days[2].note, "Doors 19.30");
});

test("a pasted schedule with no years rolls over from December into January, and a time is not a date", () => {
  const out = calc.parseSchedule("30 Dec Birmingham doors 7.30\n31 Dec Birmingham\n2 Jan Cardiff\n3/1 Bristol", "2026-12-11");
  assert.deepEqual(out.days.map((x) => x.date), ["2026-12-30", "2026-12-31", "2027-01-02", "2027-01-03"]);
  assert.deepEqual([out.days[0].venue, out.days[0].note], ["Birmingham", "doors 7.30"]);
});

test("a short tour outline as it comes in an email: days joined by &, a run with ordinals, a place in brackets", () => {
  const out = calc.parseSchedule([
    "4th & 5th April - Prep", "6th & 7th April - Rehearsal (London)", "8th April - Manchester (show 1)",
    "9th - 17th April - Tour (UK and EU)", "18th April - Returns"].join("\n"), "2026-12-11");
  assert.equal(out.days.length, 15);
  assert.equal(out.skipped, 0);
  const at = (n) => { const x = out.days.find((day) => day.date === "2027-04-" + String(n).padStart(2, "0")); return [x.t, x.venue, x.note]; };
  assert.deepEqual(at(4), ["prep", "", ""]);
  assert.deepEqual(at(5), ["prep", "", ""]);
  assert.deepEqual(at(7), ["rehearsal", "London", ""]);
  assert.deepEqual(at(8), ["show", "Manchester", "show 1"]);
  assert.deepEqual(at(9), ["show", "UK and EU", "Tour"]);
  assert.deepEqual(at(17), ["show", "UK and EU", "Tour"]);
  assert.deepEqual(at(18), ["travel", "", "Returns"]);
  const list = calc.parseSchedule("1, 2 and 4 May Leeds\n6 May & 8 May Hull", "2027-01-01").days.map((x) => x.date.slice(5) + " " + x.venue);
  assert.deepEqual(list, ["05-01 Leeds", "05-02 Leeds", "05-04 Leeds", "05-06 Hull", "05-08 Hull"]);
});

test("roles sort by trade, then grade, with crew chiefs first", () => {
  const names = ["Audio Standard RF Technician", "Audio MON Console Operator", "Audio Senior PA System Technician", "Audio Senior RF Technician",
    "Audio Crew Chief", "Audio Standard PA System Technician", "Audio FOH Console Operator"];
  assert.deepEqual(names.slice().sort(calc.byRole), ["Audio Crew Chief", "Audio FOH Console Operator", "Audio MON Console Operator",
    "Audio Senior PA System Technician", "Audio Standard PA System Technician", "Audio Senior RF Technician", "Audio Standard RF Technician"]);
});

test("a pasted line is split into the place and the rest", () => {
  const out = calc.parseSchedule([
    "1 Mar - Prep day 1, warehouse", "3 Mar - Prep day 3, load out to rehearsals (truck departs 16:00)",
    "4 Mar - Production rehearsals, LH2 Studios, London (load in from 10:00)", "7 Mar - Day off / travel to Glasgow",
    "8 Mar - Show 1, Barrowland Ballroom, Glasgow", "10 Mar - Day off, Leeds", "21 Mar - Kit returns and de-prep", "22 Mar - Production Park, Wakefield"
  ].join("\n"), "2027-03-01");
  assert.deepEqual(out.days.map((x) => [x.t, x.venue, x.note]), [
    ["prep", "warehouse", "Prep day 1"], ["load_out", "", "Prep day 3, load out to rehearsals (truck departs 16:00)"],
    ["load_in", "LH2 Studios, London", "Production rehearsals (load in from 10:00)"], ["travel", "", "Day off / travel to Glasgow"],
    ["show", "Barrowland Ballroom, Glasgow", "Show 1"], ["day_off", "Leeds", ""], ["travel", "", "Kit returns and de-prep"],
    ["show", "Production Park, Wakefield", ""]]);
});
