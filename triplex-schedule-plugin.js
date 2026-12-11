/*!
 * Crew and transport schedule for HireHop
 * Version 0.5.5 (the matrix, the rates grid, and writing the lines to a job's supplying list)
 *
 * Adds a "Logistics Schedule" button beside New / Edit / Delete / Refresh / Menu on a HireHop
 * job page. The plan is days down the side and the crew and vehicles needed across
 * the top; "Supplying list" then shows what the plan would add, change or remove on
 * the job, and writes it only when a person presses the button. Every line the
 * plugin makes carries its schedule key in a line custom field (tpx_sched_key), so
 * a later update changes that line and never touches a line a person added.
 *
 * How it writes (read from HireHop's own items.MAX.js; UNPROVEN until run on a test job):
 *   add    = /php_functions/items_import.php, one labour item at a time (LABOUR_ID + QTY)
 *   edit   = HireHop's own edit_item(true) + save_item(), with the quantity, price and
 *            custom field put into the parameters it compiles (so its own rules apply)
 *   remove = /php_functions/items_delete.php, only for lines a person ticked
 * After writing it reloads the list and checks every line's quantity and total.
 *
 * The calculations are pure functions with tests in tests/.
 *
 * Install: Settings > Company Settings > Plugins, add this file's https URL.
 * After every change to this file, bump the ?v= number on that URL.
 * To load a page without plugins for debugging, add ?no_plugins=1 to its address.
 */
(function (root) {
  "use strict";

  // ------------------------------------------------------------------ SETTINGS
  var CFG = {
    version: "0.5.5",
    // Where a plan is kept. "browser" = this browser only (safe: HireHop is never
    // written to). "hirehop" = one custom field on the project or job. A browser
    // that has passed the storage check (Checks button) uses "hirehop" by itself.
    field: "tpx_schedule",              // custom field holding the plan
    checkField: "tpx_schedule_check",   // custom field the storage check writes and empties
    checkBytes: 40000,                  // size the storage check proves a field can hold
    lineField: "tpx_sched_key",         // custom field on each supplying-list line the plugin makes
    // New lines go under the first of these headings the job has (else at the top level).
    headings: { crew: ["Labour", "Crew", "Crew and transport"], vehicle: ["Logistics", "Transport", "Crew and transport"] },
    travelPct: 100,                     // a crew travel day is charged at this % of the labour item's day price
    dayOffPct: 100,                     // and a day off at this %; 0 = not charged
    memoTag: "Logistics Schedule: ",    // first line of each line's internal memo: which schedule it is for
    pace: 500,                          // ms between HireHop calls (its limit is 3 a second, 60 a minute)
    maxDays: 400, maxColumns: 200, maxSchedules: 20
  };

  // Starting rates, in pence. These are placeholders, not real prices:
  // each plan takes a copy, and the copy is edited on the Rates screen.
  // A blank price means "not charged".
  var DEFAULT_RATES = [
    { kind: "crew",    name: "Audio Crew Chief",        prices: { standard: 30000, travel: 15000 } },
    { kind: "crew",    name: "Audio Senior Technician", prices: { standard: 25000, travel: 12500 } },
    { kind: "crew",    name: "Audio Technician",        prices: { standard: 20000, travel: 10000 } },
    { kind: "vehicle", name: "Artic",                   prices: { tour: 100000 } },
    { kind: "vehicle", name: "Client transport",        prices: {} }
  ];

  var DAY_TYPES = [["prep", "Prep"], ["load_in", "Load in"], ["rehearsal", "Rehearsal"], ["show", "Show"],
    ["load_out", "Load out"], ["travel", "Travel"], ["day_off", "Day off"], ["other", "Other"]];
  var VEHICLE_VALUES = [["on", "On tour", "On"], ["load", "Load", "Ld"], ["drive", "Drive", "Dr"], ["tip", "Tip", "Tip"], ["held", "Held", "Hd"]];

  // =================================================================== CALC
  // Pure functions: no page, no clock, no HireHop.
  var CREW_RATES = ["standard", "travel", "day_off"];
  var RATE_LABEL = { standard: "working days", travel: "travel days", day_off: "days off", tour: "tour" };

  /** What a crew day of this type is charged as. */
  function rateTypeFor(dayType) {
    return dayType === "travel" || dayType === "day_off" ? dayType : "standard";
  }
  function priceOf(rates, rateId, type) {
    var r = rates[rateId], p = r ? r[type] : null;
    return p === null || p === undefined || p === "" ? null : Math.round(p);
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }

  /**
   * One column: { charged, uncharged, total }. A vehicle counts its tour once.
   * position: { id, rate, kind }. cells: { positionId: { "2027-03-01": value } },
   * a crew value already turned into its rate type. rates: { rateId: { standard, travel, day_off, tour } }.
   */
  function positionCharge(position, cells, rates) {
    var own = cells[position.id] || {}, days = Object.keys(own), out = { charged: 0, uncharged: 0, total: 0 };
    if (position.kind === "vehicle") {
      var tour = priceOf(rates, position.rate, "tour");
      if (!days.length) return out;
      if (tour === null) out.uncharged = days.length; else { out.charged = days.length; out.total = tour; }
      return out;
    }
    days.forEach(function (d) {
      var p = CREW_RATES.indexOf(own[d]) !== -1 ? priceOf(rates, position.rate, own[d]) : null;
      if (p === null) out.uncharged++; else { out.charged++; out.total += p; }
    });
    return out;
  }

  // "2 people × 4 days", or "3 people: 2 × 4 days, 1 × 2 days" when they are not all on the same days.
  function who(patterns) {
    var byLength = {}, people = 0;
    patterns.forEach(function (p) { byLength[p.days.length] = (byLength[p.days.length] || 0) + p.count; people += p.count; });
    var lengths = Object.keys(byLength).map(Number).sort(function (a, b) { return b - a; });
    var head = plural(people, "person", "people");
    if (lengths.length === 1) return head + " × " + plural(lengths[0], "day", "days");
    return head + ": " + lengths.map(function (n) { return byLength[n] + " × " + plural(n, "day", "days"); }).join(", ");
  }

  /**
   * The quote lines a set of columns implies, and the number of boxes not charged.
   * positions: [{ id, rate, kind, name, trackId, track }]. Returns { rows, uncharged }.
   * Crew: one row per schedule, role and rate type, quantity in person-days.
   * Vehicles: one row per schedule and vehicle type, quantity = vehicles with anything in their column.
   */
  function rowsFor(positions, cells, rates) {
    var crew = {}, vehicles = {}, uncharged = 0, rows = [];
    positions.forEach(function (p) {
      var own = cells[p.id] || {}, days = Object.keys(own).sort();
      if (p.kind === "vehicle") {
        if (!days.length) return;
        var vk = p.trackId + "|" + p.rate;
        var v = vehicles[vk] || (vehicles[vk] = { trackId: p.trackId, track: p.track, rate: p.rate, name: p.name, days: [], count: 0 });
        v.days = v.days.concat(days); v.count++;
        return;
      }
      var perType = {};
      days.forEach(function (d) { if (CREW_RATES.indexOf(own[d]) !== -1) (perType[own[d]] = perType[own[d]] || []).push(d); });
      Object.keys(perType).forEach(function (type) {
        if (priceOf(rates, p.rate, type) === null) { uncharged += perType[type].length; return; }
        var ck = p.trackId + "|" + p.rate + "|" + type;
        var g = crew[ck] || (crew[ck] = { trackId: p.trackId, track: p.track, rate: p.rate, name: p.name, type: type, patterns: {} });
        var pk = perType[type].join(",");
        g.patterns[pk] = (g.patterns[pk] || 0) + 1;
      });
    });
    function tagged(track, detail) { return track ? track + ": " + detail : detail; }
    function byTrackRate(a, b) { return (a.trackId - b.trackId) || (a.rate - b.rate) || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0); }

    Object.keys(crew).map(function (k) { return crew[k]; }).sort(byTrackRate).forEach(function (g) {
      var patterns = Object.keys(g.patterns).map(function (pk) { return { key: pk, days: pk.split(","), count: g.patterns[pk] }; });
      patterns.sort(function (a, b) { return (b.days.length - a.days.length) || (b.count - a.count) || (a.key < b.key ? -1 : 1); });
      var every = [], qty = 0, unit = priceOf(rates, g.rate, g.type);
      patterns.forEach(function (p) { every = every.concat(p.days); qty += p.days.length * p.count; });
      every.sort();
      rows.push({ key: "crew:" + g.trackId + ":" + g.rate + ":" + g.type, kind: "crew", rate: g.rate,
        description: g.type === "standard" ? g.name : g.name + ": " + RATE_LABEL[g.type], detail: tagged(g.track, who(patterns)),
        qty: qty, unit: unit, total: qty * unit, start: every[0], end: every[every.length - 1] });
    });
    Object.keys(vehicles).map(function (k) { return vehicles[k]; }).sort(function (a, b) { return (a.trackId - b.trackId) || (a.rate - b.rate); })
      .forEach(function (v) {
        var unit = priceOf(rates, v.rate, "tour");
        if (unit === null) { uncharged += v.days.length; return; }
        v.days.sort();
        rows.push({ key: "vehicle:" + v.trackId + ":" + v.rate, kind: "vehicle", rate: v.rate, description: v.name,
          detail: tagged(v.track, plural(v.count, "vehicle", "vehicles") + " for the tour"),
          qty: v.count, unit: unit, total: v.count * unit, start: v.days[0], end: v.days[v.days.length - 1] });
      });
    return { rows: rows, uncharged: uncharged };
  }

  /**
   * What writing `rows` would do to the lines the schedule made before.
   * existing: { key: { key, detail, qty, unit, start, end } }. A line's price is left
   * alone (a person may have changed it) unless `reprice`. Not used until stage 2.
   */
  function diff(rows, existing, reprice) {
    var out = [], seen = {};
    rows.forEach(function (row) {
      seen[row.key] = true;
      var before = existing[row.key];
      if (!before) { out.push({ action: "add", key: row.key, row: row, before: null }); return; }
      var same = before.qty === row.qty && before.start === row.start && before.end === row.end && (before.detail || "") === row.detail;
      if (reprice && before.unit !== row.unit) same = false;
      out.push({ action: same ? "same" : "change", key: row.key, row: row, before: before });
    });
    Object.keys(existing).forEach(function (key) {
      if (!seen[key]) out.push({ action: "remove", key: key, row: null, before: existing[key] });
    });
    return out;
  }

  /** Days folded into runs: consecutive dates of one type at one venue become { first, last, type, venue }. */
  function dayRuns(days) {
    var out = [];
    days.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; }).forEach(function (d) {
      var place = String(d.venue || "").trim() || null, last = out[out.length - 1];
      if (last && last.type === d.type && last.venue === place && addDays(last.last, 1) === d.date) { last.last = d.date; return; }
      out.push({ first: d.date, last: d.date, type: d.type, venue: place });
    });
    return out;
  }

  // ------------------------------------------------------------------- dates
  function toDate(iso) { var p = iso.split("-"); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function toIso(d) { return d.toISOString().slice(0, 10); }
  function addDays(iso, n) { var d = toDate(iso); d.setUTCDate(d.getUTCDate() + n); return toIso(d); }
  function isIso(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && toIso(toDate(s)) === s; }
  /** Every date from `from` to `to`, both included; [] when the range is backwards. */
  function dateRange(from, to) {
    var out = [];
    if (!isIso(from) || !isIso(to)) return out;
    for (var d = from; d <= to && out.length <= 1000; d = addDays(d, 1)) out.push(d);
    return out;
  }
  var WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function dayLabel(iso) { var d = toDate(iso); return WEEKDAYS[d.getUTCDay()] + " " + d.getUTCDate() + " " + MONTHS[d.getUTCMonth()]; }
  function isWeekend(iso) { var n = toDate(iso).getUTCDay(); return n === 0 || n === 6; }

  // ------------------------------------------------------------------- reading a pasted schedule
  var MONTH_NO = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  var MON = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
  var ORD = "(?:st|nd|rd|th)?";
  var DATE_RES = [
    { re: new RegExp("\\b(\\d{4})-(\\d{2})-(\\d{2})\\b", "gi"), read: function (m) { return { d: +m[3], m: +m[2], y: +m[1] }; } },
    // 3 Feb, 3rd February 2027, 3-5 Feb, 3 to 5 Feb 27, and a list of days: 4th & 5th April, 1, 2 and 4 May
    { re: new RegExp("\\b((?:\\d{1,2}" + ORD + "\\s*(?:,|&|\\+|and)\\s*)+)?(\\d{1,2})" + ORD + "(?:\\s*(?:-|–|—|to)\\s*(\\d{1,2})" + ORD + ")?\\s+(?:of\\s+)?" + MON + ",?(?:\\s+'?(\\d{4}|\\d{2})(?![\\d:.]))?", "gi"),
      read: function (m) { return { d: +m[2], d2: m[3] ? +m[3] : 0, m: MONTH_NO[m[4].toLowerCase()], y: m[5] ? +m[5] : 0, more: (m[1] || "").match(/\d{1,2}/g) || [] }; } },
    // Feb 3, February 3rd 2027, Feb 3-5
    { re: new RegExp("\\b" + MON + "\\s+(\\d{1,2})" + ORD + "(?![\\d:.])(?:\\s*(?:-|–|—)\\s*(\\d{1,2})" + ORD + "(?![\\d:.]))?(?:,?\\s+(\\d{4}))?", "gi"),
      read: function (m) { return { d: +m[2], d2: m[3] ? +m[3] : 0, m: MONTH_NO[m[1].toLowerCase()], y: m[4] ? +m[4] : 0 }; } },
    // 03/02/27, 3/2, 03.02.2027 (day first; a dot only counts with a year, so a time like 19.30 is not a date)
    { re: new RegExp("\\b(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?\\b(?![:.]\\d)|\\b(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4}|\\d{2})\\b", "gi"),
      read: function (m) { return m[1] ? { d: +m[1], m: +m[2], y: m[3] ? +m[3] : 0 } : { d: +m[4], m: +m[5], y: +m[6] }; } }
  ];
  var TYPE_WORDS = [
    ["travel", /\btravel|\bfly\b|\bflight|\bferry\b|drive day|\btransit\b|\breturns?\b/i], ["day_off", /day[\s-]?off|\boff\b|rest day|\bfree day/i],
    ["load_in", /load[\s-]?in|get[\s-]?in|fit[\s-]?up|\bbuild\b/i], ["load_out", /load[\s-]?out|get[\s-]?out|de-?rig|\bstrike\b/i],
    ["rehearsal", /rehears|production day|tech day/i], ["prep", /\bprep\b|warehouse/i]
  ];
  function datesIn(line) {
    var found = [];
    DATE_RES.forEach(function (def) {
      var m; def.re.lastIndex = 0;
      while ((m = def.re.exec(line))) {
        var v = def.read(m);
        if (v.m >= 1 && v.m <= 12 && v.d >= 1 && v.d <= 31 && !found.some(function (f) { return m.index < f.to && m.index + m[0].length > f.from; }))
          found.push({ from: m.index, to: m.index + m[0].length, v: v });
      }
    });
    return found.sort(function (a, b) { return a.from - b.from; });
  }
  /**
   * Reads a tour schedule pasted as text (an email, a spreadsheet, a PDF): one day or one run of days a line.
   * Returns { days: [{ date, t, venue, note }], skipped } with days in date order. `hint` (ISO) is roughly when
   * the tour is: a date with no year is taken as the first such date from two months before it, and the year
   * rolls over when the months run from December into January.
   */
  // What is left of a pasted line once the date is out, split into the place and the rest.
  // "Show 1, Barrowland Ballroom, Glasgow" gives venue "Barrowland Ballroom, Glasgow" and note "Show 1";
  // "Rehearsal (London)" gives venue "London"; "Manchester (show 1)" gives venue "Manchester", note "show 1";
  // "Day off, Leeds" gives venue "Leeds"; "Day off / travel to Glasgow" is all note.
  // A piece that starts with what the day is (show, prep, travel, doors...) or holds a time is not a place.
  var LABEL = /^(the\s+)?(show|gig|concert|tour|prep|rehears\w*|production\s+(rehears\w*|days?)|tech\s+(days?|rehears\w*)|day[\s-]?off|rest\s+day|free\s+day|travel\w*|fly\w*|flights?|ferry|drive\s+day|transit|(kit\s+)?returns?|load[\s-]?(in|out)|get[\s-]?(in|out)|fit[\s-]?up|build|de-?rig|de-?prep|strike|doors|(full\s+)?run[\s-]?through|sound\s?check|tbc|tba)\b/i;
  var PLAIN = /^(prep|rehearsals?|shows?|day[\s-]?off|travel|load[\s-]?in|load[\s-]?out)$/i;
  function splitPlace(rest) {
    var isLabel = function (x) { return LABEL.test(x) || /\b\d{1,2}[.:]\d{2}\b/.test(x); };
    var labels = [], places = [], inBrackets = [], extra = [];
    var main = String(rest || "").replace(/\(([^()]*)\)/g, function (m, x) { if (x.trim()) inBrackets.push(x.trim()); return " "; });
    main.split(/\s*[,;]\s*|\s+[-–—]\s+|:\s+/).forEach(function (seg) {
      seg = seg.replace(/^\s+|\s+$/g, "");
      if (!seg) return;
      var m;
      if (LABEL.test(seg)) {
        // "Prep at warehouse": the place follows "at".
        m = /^(.+?)\s+(?:at|@)\s+(.+)$/i.exec(seg);
        if (m && !isLabel(m[2])) { labels.push(m[1]); places.push(m[2]); } else labels.push(seg);
      } else {
        // "Birmingham doors 7.30": the place stops where the times start.
        m = /^(.+?)\s+((?:doors|curfew|sound\s?check|load[\s-]?in|load[\s-]?out)\b.*|\d{1,2}[.:]\d{2}\b.*)$/i.exec(seg);
        if (m) { places.push(m[1]); labels.push(m[2]); } else places.push(seg);
      }
    });
    inBrackets.forEach(function (x) {
      if (!isLabel(x) && !places.length && labels.length) places.push(x); else extra.push(x);
    });
    var said = labels.filter(function (x) { return !PLAIN.test(x); }).join(", ");
    var note = said ? said + (extra.length ? " (" + extra.join("; ") + ")" : "") : extra.join("; ");
    return { venue: places.join(", "), note: note };
  }

  function parseSchedule(text, hint) {
    var byDate = {}, skipped = 0, year = 0, last = "", from = isIso(hint) ? addDays(hint, -60) : "1970-01-01";
    function iso(y, m, d) { var s = y + "-" + ("0" + m).slice(-2) + "-" + ("0" + d).slice(-2); return isIso(s) ? s : ""; }
    function resolve(v) {
      var y = v.y ? (v.y < 100 ? 2000 + v.y : v.y) : 0, out;
      if (y) { year = y; return iso(y, v.m, v.d); }
      if (!year) { year = +from.slice(0, 4); if (iso(year, v.m, v.d) < from) year++; }
      out = iso(year, v.m, v.d);
      if (out && last && out < addDays(last, -31)) { year++; out = iso(year, v.m, v.d); }
      return out;
    }
    String(text || "").split(/\r?\n/).forEach(function (raw) {
      var line = raw.replace(/ /g, " "), found = datesIn(line);
      if (!line.trim()) return;
      if (!found.length) { skipped++; return; }
      var a = found[0], b = found[1], start, end, cut = a.to;
      start = resolve(a.v);
      if (!start) { skipped++; return; }
      end = start;
      if (a.v.d2) end = iso(+start.slice(0, 4), a.v.m, a.v.d2) || start;
      else if (b && /^\s*(-|–|—|to|until|thru|through)\s*$/i.test(line.slice(a.to, b.from))) { end = resolve(b.v) || start; cut = b.to; }
      if (end < start) end = start;
      var dates = dateRange(start, end).slice(0, 400);
      (a.v.more || []).forEach(function (n) { var x = iso(+start.slice(0, 4), a.v.m, +n); if (x && dates.indexOf(x) === -1) dates.push(x); });
      if (b && cut === a.to && /^\s*(&|\+|,|and)\s*$/i.test(line.slice(a.to, b.from))) {       // 4th April & 6th April
        var also = resolve(b.v); if (also && dates.indexOf(also) === -1) dates.push(also); cut = b.to;
      }
      dates.sort(); end = dates[dates.length - 1];
      last = end;
      var rest = (line.slice(0, a.from) + " " + line.slice(cut))
        .replace(/\b(mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)(day|sday|nesday|rsday|urday)?\b\.?,?/gi, " ")
        .replace(/[\t|]+/g, " - ").replace(/\s+/g, " ").replace(/^[\s\-–—:;,.*•>]+|[\s\-–—:;,]+$/g, "").replace(/(\s-\s)+/g, " - ");
      var type = rest ? "show" : "other";
      TYPE_WORDS.forEach(function (w) { if ((type === "show" || type === "other") && w[1].test(rest)) type = w[0]; });
      var place = splitPlace(rest), venue = place.venue, note = place.note;
      dates.forEach(function (d) {
        if (byDate[d]) { if (rest) byDate[d].note = (byDate[d].note ? byDate[d].note + "; " : "") + rest.slice(0, 120); return; }
        byDate[d] = { date: d, t: type, venue: venue.slice(0, 80), note: note.slice(0, 120) };
      });
    });
    return { days: Object.keys(byDate).sort().map(function (d) { byDate[d].note = byDate[d].note.slice(0, 120); return byDate[d]; }), skipped: skipped };
  }

  // ------------------------------------------------------------------- the plan
  // In memory: { v, rev, savedAt, savedBy, nextId, rates: [{ id, kind, name, active, labourId, prices }],
  //   tracks: [{ id, name, start, end, days: { iso: { t, venue, note } }, cols: [{ id, rate, label, cells: { iso: value } }] }] }
  function newPlan() {
    var plan = { v: 1, rev: 0, savedAt: "", savedBy: "", nextId: 1, rates: [], tracks: [] };
    DEFAULT_RATES.forEach(function (r) {
      plan.rates.push({ id: plan.nextId++, kind: r.kind, name: r.name, active: true, labourId: 0,
        prices: { standard: nz(r.prices.standard), travel: nz(r.prices.travel), day_off: nz(r.prices.day_off), tour: nz(r.prices.tour) } });
    });
    return plan;
  }
  function nz(v) { return v === undefined || v === null || v === "" ? null : v; }
  function rateOf(plan, id) { for (var i = 0; i < plan.rates.length; i++) if (plan.rates[i].id === id) return plan.rates[i]; return null; }
  // A schedule's crew columns as they are shown: by trade, then in the order they were added. Display only.
  function crewInOrder(plan, t) {
    return t.cols.map(function (c, i) { return { c: c, i: i, k: roleKey((rateOf(plan, c.rate) || {}).name) }; })
      .filter(function (x) { return (rateOf(plan, x.c.rate) || {}).kind === "crew"; })
      .sort(function (a, b) { return a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i; })
      .map(function (x) { return x.c; });
  }
  function columnCount(plan) { return plan.tracks.reduce(function (n, t) { return n + t.cols.length; }, 0); }

  /** Give a schedule a new range of dates: days outside it go, with their boxes; new days are "other". */
  function setRange(track, start, end) {
    var keep = {}, days = dateRange(start, end);
    days.forEach(function (d) { keep[d] = track.days[d] || { t: "other", venue: "", note: "" }; });
    track.cols.forEach(function (c) {
      Object.keys(c.cells).forEach(function (d) { if (!keep[d]) delete c.cells[d]; });
    });
    track.days = keep; track.start = start; track.end = end;
  }
  /** How many filled boxes and days a new range would remove. */
  function rangeLoss(track, start, end) {
    var days = 0, boxes = 0;
    Object.keys(track.days).forEach(function (d) { if (d < start || d > end) days++; });
    track.cols.forEach(function (c) { Object.keys(c.cells).forEach(function (d) { if (d < start || d > end) boxes++; }); });
    return { days: days, boxes: boxes };
  }
  /** Add `qty` columns for a rate row, numbered on from the ones the schedule has ("Audio Technician 3"). */
  // Sorting text for a role, so the same trade sits together whatever its grade: crew chiefs first, then each
  // trade by name with its grades in order (lead, senior, standard, junior).
  // "Audio Senior RF Technician" and "Audio Standard RF Technician" both file under "audio rf technician".
  var GRADES = [[/\b(chief|head|lead)\b/, 0], [/\bsenior\b/, 1], [/\b(standard|mid)\b/, 2], [/\b(junior|assistant|trainee)\b/, 3]];
  function roleKey(name) {
    var s = String(name == null ? "" : name).toLowerCase().replace(/\s+/g, " ").replace(/^ | $/g, ""), grade = 2, i;
    for (i = 0; i < GRADES.length; i++) if (GRADES[i][0].test(s)) { grade = GRADES[i][1]; break; }
    var trade = s.replace(/\b(chief|head|lead|senior|standard|mid|junior|assistant|trainee)\b/g, " ").replace(/\s+/g, " ").replace(/^ | $/g, "");
    return (/\bchief\b/.test(s) ? "0" : "1") + "|" + trade + "|" + grade + "|" + s;
  }
  function byRole(a, b) { var x = roleKey(a), y = roleKey(b); return x < y ? -1 : x > y ? 1 : 0; }

  function addColumns(plan, track, rateId, qty) {
    var rate = rateOf(plan, rateId), n = track.cols.filter(function (c) { return c.rate === rateId; }).length;
    for (var i = 0; i < qty; i++) track.cols.push({ id: plan.nextId++, rate: rateId, label: rate.name + " " + (++n), cells: {} });
  }
  /** One schedule as the calculations want it: crew boxes turned into the rate type of their day. */
  function chargeView(plan, track) {
    var positions = [], cells = {}, rates = {};
    plan.rates.forEach(function (r) { rates[r.id] = r.prices; });
    track.cols.forEach(function (c) {
      var rate = rateOf(plan, c.rate), own = {};
      Object.keys(c.cells).forEach(function (d) {
        if (!track.days[d]) return;
        own[d] = rate.kind === "crew" ? rateTypeFor(track.days[d].t) : c.cells[d];
        // A travel day or day off at the same price as a working day is the same line, not a second one.
        if (own[d] !== "standard" && rate.kind === "crew" && nz(rate.prices[own[d]]) !== null && rate.prices[own[d]] === rate.prices.standard) own[d] = "standard";
      });
      cells[c.id] = own;
      positions.push({ id: c.id, rate: c.rate, kind: rate.kind, name: rate.name, trackId: track.id, track: track.name });
    });
    return { positions: positions, cells: cells, rates: rates };
  }

  // Stored form: boxes as one character per day from the schedule's first date, days as short arrays.
  var PACK = { on: "1", load: "L", drive: "D", tip: "T", held: "H" }, UNPACK = { "1": "on", L: "load", D: "drive", T: "tip", H: "held" };
  function pack(plan) {
    return JSON.stringify({ v: 1, rev: plan.rev, savedAt: plan.savedAt, savedBy: plan.savedBy, nextId: plan.nextId, rates: plan.rates,
      tracks: plan.tracks.map(function (t) {
        var dates = dateRange(t.start, t.end);
        return { id: t.id, name: t.name, start: t.start, end: t.end,
          days: dates.map(function (d) { var x = t.days[d] || {}; return [x.t || "other", x.venue || "", x.note || ""]; }),
          cols: t.cols.map(function (c) {
            return { id: c.id, rate: c.rate, label: c.label,
              cells: dates.map(function (d) { return PACK[c.cells[d]] || "."; }).join("").replace(/\.+$/, "") };
          }) };
      }) });
  }
  function unpack(text) {
    var raw = typeof text === "string" ? JSON.parse(text) : text;
    if (!raw || raw.v !== 1 || !Array.isArray(raw.tracks) || !Array.isArray(raw.rates)) throw new Error("Not a schedule this version can read.");
    var plan = { v: 1, rev: raw.rev || 0, savedAt: raw.savedAt || "", savedBy: raw.savedBy || "", nextId: raw.nextId || 1, rates: raw.rates, tracks: [] };
    raw.tracks.forEach(function (t) {
      var dates = dateRange(t.start, t.end), track = { id: t.id, name: t.name, start: t.start, end: t.end, days: {}, cols: [] };
      dates.forEach(function (d, i) { var x = (t.days || [])[i] || []; track.days[d] = { t: x[0] || "other", venue: x[1] || "", note: x[2] || "" }; });
      (t.cols || []).forEach(function (c) {
        var cells = {}, s = String(c.cells || "");
        for (var i = 0; i < s.length && i < dates.length; i++) if (UNPACK[s.charAt(i)]) cells[dates[i]] = UNPACK[s.charAt(i)];
        track.cols.push({ id: c.id, rate: c.rate, label: c.label, cells: cells });
      });
      plan.tracks.push(track);
    });
    return plan;
  }

  // "450" gives 45000, "" gives null (not charged), anything else undefined (refused).
  function parseMoney(text) {
    var s = String(text === null || text === undefined ? "" : text).replace(/[£,\s]/g, "");
    if (s === "") return null;
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;
    return Math.round(parseFloat(s) * 100);
  }
  function money(pence) {
    if (pence === null || pence === undefined) return "";
    return "£" + (pence / 100).toLocaleString("en-GB", { minimumFractionDigits: pence % 100 ? 2 : 0, maximumFractionDigits: 2 });
  }

  var CALC = { rateTypeFor: rateTypeFor, positionCharge: positionCharge, rowsFor: rowsFor, diff: diff, dayRuns: dayRuns,
    dateRange: dateRange, addDays: addDays, setRange: setRange, rangeLoss: rangeLoss, addColumns: addColumns,
    chargeView: chargeView, roleKey: roleKey, byRole: byRole, parseSchedule: parseSchedule, newPlan: newPlan, pack: pack, unpack: unpack, parseMoney: parseMoney, money: money };
  if (typeof module !== "undefined" && module.exports) module.exports = CALC;
  if (typeof root.document === "undefined") return;       // under node: the calculations only

  // =================================================================== STORE
  var doc = root.document, LS = root.localStorage;

  // Which HireHop record the page is showing: { type: "project" | "job", id }.
  function pageContext() {
    var m = /\/(project|job)\.php$/i.exec(root.location.pathname), id = parseInt(new URLSearchParams(root.location.search).get("id"), 10);
    if (root.TPX_SCHEDULE_CONTEXT) return root.TPX_SCHEDULE_CONTEXT;       // the demo page
    return m && id > 0 ? { type: m[1].toLowerCase(), id: id } : null;
  }
  var API = {
    project: { read: "/php_functions/project_get_data.php", readKey: "id", save: "/php_functions/project_save.php", saveKey: "id", nameKey: "PROJECT_NAME" },
    job: { read: "/api/job_data.php", readKey: "job", save: "/api/save_job.php", saveKey: "job", nameKey: "JOB_NAME" }
  };
  function hh(method, url, params) {
    var body = new URLSearchParams(params), opts = { method: method, credentials: "same-origin" };
    if (method === "POST") { opts.body = body; opts.headers = { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }; }
    return root.fetch(method === "GET" ? url + "?" + body : url, opts).then(function (r) {
      if (r.status === 429) throw new Error("HireHop is busy (too many requests). Wait a minute and try again.");
      return r.json();
    }).then(function (data) {
      if (data && data.error !== undefined) throw new Error("HireHop refused: error " + data.error);
      return data;
    });
  }
  function readRecord(ctx) { var a = API[ctx.type], p = {}; p[a.readKey] = ctx.id; return hh("GET", a.read, p); }
  function customFields(rec) {
    var cf = rec && rec.CUSTOM_FIELDS;
    if (typeof cf === "string") { try { cf = JSON.parse(cf); } catch (e) { cf = null; } }
    return cf && typeof cf === "object" ? cf : {};
  }
  function fieldValue(rec, name) {
    var f = customFields(rec)[name];
    return f && typeof f === "object" ? String(f.value === undefined || f.value === null ? "" : f.value) : (f ? String(f) : "");
  }
  // Saves ONE custom field, sending only the record's id and that field.
  function saveField(ctx, name, value) {
    var a = API[ctx.type], p = {}, cf = {};
    cf[name] = { value: value, type: "text" };
    p[a.saveKey] = ctx.id; p.custom_fields = JSON.stringify(cf);
    return hh("POST", a.save, p);
  }
  function lsKey(ctx) { return "tpx_sched:" + ctx.type + ":" + ctx.id; }
  // Plans are kept on the job in HireHop for everyone. Only the demo page keeps them in the browser.
  function storeMode() { return root.TPX_SCHEDULE_CONTEXT ? "browser" : "hirehop"; }
  function userName() { var u = root.user || {}; return String(u.NAME || u.USER_NAME || u.name || u.USERNAME || ""); }

  // =================================================================== SUPPLYING LIST
  // Everything that touches a job's supplying list goes through one object, so the
  // demo page can stand in for HireHop. It offers:
  //   readOnly, lines() -> [{ node, listId, qty, unit, total, key, title }]  (money in pence)
  //   add(labourId, qty) -> node id      set(node, { qty, unit | null, key })
  //   remove([node])                     refresh()            labour() -> [{ id, name }]
  function wait(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }
  function hhError(code) {
    var t = root.lang && root.lang.error && root.lang.error[code];
    return "HireHop refused: " + (t ? String(t).replace(/<[^>]+>/g, " ") : "error " + code);
  }
  // The supplying list widget of this job page. HireHop builds it when the Supplying tab is first shown.
  function itemsWidget() {
    var $ = root.jQuery, found = null;
    if (!$) return null;
    $(".items_func_btn").each(function () {
      var data = $(this).parent().parent().data() || {};
      Object.keys(data).forEach(function (k) {
        var i = data[k];
        if (!found && i && typeof i === "object" && i.items_to_supply_tree && i.button_bar && i.options &&
          (i.options.doc_type == 1 || i.options.doc_type === undefined)) found = i;
      });
      if (found) return false;
    });
    return found;
  }
  function lineAdapter(inst) {
    var $ = root.jQuery, jobId = parseInt(inst.options.main_id, 10);
    function tree() { return inst.items_to_supply_tree.jstree(true); }
    function nodes() { return tree().get_json("#", { flat: true, no_state: true, no_li_attr: true, no_a_attr: true }); }
    function ajax(type, url, data) {
      return new Promise(function (res, rej) {
        $.ajax({ url: url, data: data, type: type, dataType: "json",
          success: function (d) { if (d && d.error !== undefined) rej(new Error(hhError(d.error))); else res(d); },
          error: function (x, t, e) { rej(new Error(x && x.status === 429 ? "HireHop is busy (too many requests). Wait a minute and try again." : "HireHop did not answer (" + (e || t) + ").")); } });
      });
    }
    function lines() {
      return nodes().filter(function (n) {
        return n.data && (+n.data.kind === 4 || +n.data.kind === 3) && String(n.type || "").indexOf("pull_") !== 0;
      }).map(function (n) {
        var d = n.data, m = parseFloat(d.MULTIPLIER) || 1, qty = parseFloat(d.qty !== undefined ? d.qty : d.QTY) || 0;
        return { node: n.id, listId: parseInt(d.LIST_ID, 10) || 0, qty: qty,
          unit: Math.round((parseFloat(d.UNIT_PRICE) || 0) * m * 100), total: Math.round((parseFloat(d.PRICE) || 0) * m * 100),
          start: String(d.START_DATE || "").slice(0, 10), end: String(d.END_DATE || "").slice(0, 10),
          memo: String(d.TECHNICAL || ""),
          key: fieldValue(d, CFG.lineField), title: String(d.title || d.TITLE || "").trim() || String(n.text || "").replace(/<[^>]+>/g, " ").trim() };
      });
    }
    function headingId(kind) {
      var have = {}, id = 0;
      nodes().forEach(function (n) {
        if (!n.data || +n.data.kind !== 0) return;
        var name = String(n.data.title || n.data.TITLE || "").trim() || String(n.text || "").replace(/<[^>]+>/g, " ").trim();
        if (!have[name.toLowerCase()]) have[name.toLowerCase()] = parseInt(n.data.ID, 10) || 0;
      });
      (CFG.headings[kind] || []).forEach(function (name) { if (!id) id = have[name.toLowerCase()] || 0; });
      return id;
    }
    function refresh() {
      return new Promise(function (res, rej) {
        var done = false, el$ = inst.items_to_supply_tree;
        var timer = setTimeout(function () { if (!done) { done = true; rej(new Error("The supplying list did not reload.")); } }, 20000);
        el$.one("refresh.jstree", function () { if (done) return; done = true; clearTimeout(timer); setTimeout(res, 300); });
        inst.refresh_items_tree();
      });
    }
    function r6(n) { return Math.round(n * 1e6) / 1e6; }
    return {
      readOnly: !!inst.options.read_only, lines: lines, refresh: refresh,
      group: parseInt((inst.options.job_data || {}).PRICE_GROUP, 10) || 0,          // the job's price group: 0, 1 or 2
      add: function (labourId, qty, kind) {
        var before = {};
        lines().forEach(function (l) { before[l.node] = true; });
        return ajax("post", "/php_functions/items_import.php", { job_id: jobId, archive_id: 0, sibling_id: 0, sibling_kind: 0,
          parent_id: headingId(kind), rows: [{ LABOUR_ID: labourId, QTY: qty }] })
          .then(refresh).then(function () {
            var made = lines().filter(function (l) { return !before[l.node] && l.listId === labourId && !l.key; })[0];
            if (!made) throw new Error("HireHop took the new line but it did not appear in the list. Check the list before trying again.");
            return made.node;
          });
      },
      // Uses HireHop's own edit and save, changing only quantity, price and our custom field in what it sends.
      set: function (node, v) {
        return new Promise(function (res, rej) {
          var orig = inst.save_item_params, called = false, done = false;
          var timer = setTimeout(function () { finish(new Error("HireHop did not answer.")); }, 25000);
          function finish(err) {
            if (done) return;
            done = true; clearTimeout(timer); delete inst.save_item_params; $(doc).off("ajaxComplete", onDone);
            if (err) rej(err); else setTimeout(res, 200);
          }
          function onDone(ev, xhr, st) {
            if (String(st && st.url).indexOf("items_save.php") === -1) return;
            var d = (xhr && xhr.responseJSON) || {};
            if (d.error !== undefined) finish(new Error(hhError(d.error)));
            else if (d.warning !== undefined && d.warning != 69 && d.warning != 79) {
              var w = new Error("HireHop asked a question about this line (" + d.warning + ") that the schedule cannot answer. Change the line in HireHop itself.");
              w.code = parseInt(d.warning, 10); finish(w);
            }
            else finish();
          }
          inst.save_item_params = function () {
            var p = orig.apply(inst, arguments), d = inst.item_edit_dlg.data("item_data") || {};
            var cur = parseFloat((inst.options.currency || {}).MULTIPLIER) || 1;
            var oldQty = parseFloat(d.qty !== undefined ? d.qty : d.QTY) || 0, cf = {}, had = p.custom_fields;
            called = true;
            if (typeof had === "string") { try { had = JSON.parse(had); } catch (e) { had = null; } }
            if (had && typeof had === "object") Object.keys(had).forEach(function (k) { cf[k] = had[k]; });
            cf[CFG.lineField] = { value: v.key, type: "text" };
            p.custom_fields = cf;
            p.qty = v.qty;
            // "memo" is the internal Labour item memo (the client note is "add", which is never touched). Our line
            // goes first; anything a person typed there stays underneath.
            if (v.memo) p.memo = v.memo + String(p.memo || "").split(/\r?\n/).filter(function (l) { return l.indexOf(CFG.memoTag) !== 0; })
              .map(function (l, i) { return (i === 0 && !l.trim() ? "" : "\n" + l); }).join("").replace(/\s+$/, "");
            // The line's start and end are the first and last day anyone on it works (whole days).
            if (v.start && v.end) { p.start = v.start + " 00:00"; p.end = v.end + " 23:59"; }
            // A labour line is "price per day x Multiplier", and a new line takes the job's whole charge period as its
            // Multiplier (59 on one job). The schedule's quantity is already person-days, so the Multiplier is set to 1
            // and the day price is sent as it is.
            if (v.unit !== null) { p.duration = 1; p.unit_price = r6(v.unit / 100 / cur); p.price = r6(v.unit / 100 * v.qty / cur); }
            else if (oldQty) p.price = r6((parseFloat(d.PRICE) || 0) / oldQty * v.qty);     // same price each, new quantity
            if (v.scale && v.unit !== null) { p.unit_price = r6(p.unit_price * v.scale); p.price = r6(p.price * v.scale); }
            return p;
          };
          $(doc).on("ajaxComplete", onDone);
          try {
            inst.item_editing_id = 0;
            tree().deselect_all(true); tree().select_node(node, true);
            inst.edit_item(true);
            if (inst.item_editing_id !== node) throw new Error("HireHop would not open the line for editing (is it locked?).");
          } catch (e) { finish(e); return; }
          // Opening a labour line makes HireHop fetch its charge multiplier; saving before that answer
          // arrives priced a line 59 times over. Wait until HireHop has gone quiet.
          var waited = 0;
          (function whenQuiet() {
            if (done) return;
            if (($.active > 0 || $("div.hh_overlay").is(":visible")) && waited < 8000) { waited += 150; setTimeout(whenQuiet, 150); return; }
            try {
              inst.save_item(v.ignore ? true : undefined);      // true = past the discount limit, as HireHop's own "save anyway" does
              if (!called) throw new Error("HireHop would not save the line. Open it in HireHop to see what it wants.");
            } catch (e) { finish(e); }
          })();
        });
      },
      remove: function (ids) {
        return ajax("post", "/php_functions/items_delete.php", { ids: ids.join(","), job: jobId, no_availability: 0 });
      },
      labour: function () {
        var out = [];
        function page(n) {
          return ajax("get", "/modules/services/list.php", { rows: 200, page: n, del: 0 }).then(function (d) {
            var rows = (d && (d.data || d.rows)) || (Array.isArray(d) ? d : []), heads = {};
            ((d && d.heads) || []).forEach(function (h) { heads[h.CATEGORY_ID] = h.NAME; });
            rows.forEach(function (r) {
              r = r.data && r.data.ID ? r.data : r;
              var crumbs = r.crumbs, cat = heads[r.CATEGORY_ID] || "";
              if (typeof crumbs === "string") { try { crumbs = JSON.parse(crumbs); } catch (e) { crumbs = null; } }
              if (Array.isArray(crumbs)) cat = crumbs.map(function (c) { return (c && (c.NAME || c.name || c.TITLE)) || (typeof c === "string" ? c : ""); }).join(" / ") || cat;
              if (parseInt(r.ID, 10) && (r.TITLE || r.NAME) && !(parseInt(r.STATUS, 10) > 0))
                out.push({ id: parseInt(r.ID, 10), name: String(r.TITLE || r.NAME), prices: r.PRICES, cat: String(cat) });
            });
            if (d && parseInt(d.total, 10) > n && n < 5) return wait(CFG.pace).then(function () { return page(n + 1); });
          });
        }
        return page(1).then(function () { return out; });
      }
    };
  }
  function adapter() {
    if (root.TPX_SCHEDULE_FAKE) return root.TPX_SCHEDULE_FAKE;         // the demo page
    var inst = itemsWidget();
    return inst ? lineAdapter(inst) : null;
  }

  // A labour item's price for a price group, in pence, from HireHop's PRICES field; null when it cannot be read.
  // The field's exact shape is not documented, so the usual shapes are all tried.
  function hhPrice(raw, group) {
    var p = raw, e, n;
    if (typeof p === "string") { try { p = JSON.parse(p); } catch (err) { return null; } }
    if (typeof p === "number") return Math.round(p * 100);
    if (!p || typeof p !== "object") return null;
    if (Array.isArray(p)) e = p[group];
    else { e = p[group] !== undefined ? p[group] : p["ABC".charAt(group)]; if (e === undefined) e = p[Object.keys(p)[group]]; }
    if (e && typeof e === "object") {
      var names = ["PRICE", "price", "UNIT_PRICE", "p", "amount", "value"], v;
      names.forEach(function (k) { if (v === undefined && e[k] !== undefined) v = e[k]; });
      e = v;
    }
    n = parseFloat(e);
    return isFinite(n) ? Math.round(n * 100) : null;
  }
  function labourItem(id) { return (S.labour || []).filter(function (l) { return l.id === id; })[0] || null; }
  // Crew is charged by the day; anything in a transport category (or named like a vehicle) is charged once a tour.
  function itemKind(item) {
    return /transport|vehicle|truck/i.test(item.cat || "") || (!item.cat && /truck|trailer|\bvan\b|artic|bike/i.test(item.name)) ? "vehicle" : "crew";
  }
  function itemPrice(item) { var p = hhPrice(item.prices, (S.x && S.x.group) || 0); return p === null ? 0 : p; }
  // The prices of a role or vehicle are always HireHop's: the item's price for this job's price group.
  function setPrices(rate, item) {
    var p = itemPrice(item), before = JSON.stringify(rate.prices) + rate.name;
    rate.name = item.name;
    rate.prices = rate.kind === "vehicle" ? { standard: null, travel: null, day_off: null, tour: p }
      : { standard: p, travel: Math.round(p * CFG.travelPct / 100), day_off: CFG.dayOffPct ? Math.round(p * CFG.dayOffPct / 100) : null, tour: null };
    return JSON.stringify(rate.prices) + rate.name !== before;
  }
  // The plan's own row for a labour item, made the first time the item is used.
  function rateForItem(item) {
    var rate = S.plan.rates.filter(function (r) { return r.labourId === item.id; })[0];
    if (!rate) { rate = { id: S.plan.nextId++, kind: itemKind(item), name: item.name, active: true, labourId: item.id, prices: {} }; S.plan.rates.push(rate); }
    setPrices(rate, item);
    return rate;
  }
  // Read HireHop's labour list once each time the schedule is opened, and bring the plan's prices up to it.
  function loadLabour() {
    if (!S.x || S.labour !== null) return;
    S.labour = [];
    S.x.labour().then(function (list) {
      if (!S) return;
      var n = 0;
      S.labour = list; S.labourRead = true;
      S.plan.rates.forEach(function (r) {
        var item = labourItem(r.labourId) || (!r.labourId && list.filter(function (l) { return l.name.toLowerCase() === r.name.toLowerCase(); })[0]);
        if (!item) return;
        if (!r.labourId) { r.labourId = item.id; n++; }
        if (setPrices(r, item)) n++;
      });
      if (n) changed();
      render();
    }).catch(function (e) { if (S) { S.labourRead = true; S.msg = "Could not read HireHop's labour list: " + e.message; render(); } });
  }

  // Every schedule's lines together, and what writing them would do to the job.
  function allRows(plan) {
    var rows = [], uncharged = 0;
    plan.tracks.forEach(function (t) {
      var v = chargeView(plan, t), o = rowsFor(v.positions, v.cells, v.rates);
      rows = rows.concat(o.rows); uncharged += o.uncharged;
    });
    return { rows: rows, uncharged: uncharged };
  }
  // [{ action: add | change | same | remove, row, before, unit, total, labourId }]; unit and total are what the line should end as.
  function memoFor(row) { return CFG.memoTag + row.detail; }
  function planSync(plan, X, reprice) {
    var have = {}, seen = {}, out = [];
    if (plan === undefined) { plan = S.plan; X = S.x; reprice = S.sync.reprice; }
    X.lines().forEach(function (l) { if (l.key) have[l.key] = l; });
    allRows(plan).rows.forEach(function (row) {
      var b = have[row.key], rate = rateOf(plan, row.rate);
      seen[row.key] = true;
      if (!b) { out.push({ action: "add", row: row, before: null, unit: row.unit, total: row.total, labourId: rate.labourId || 0, rateName: rate.name }); return; }
      var keep = !reprice && b.qty > 0;
      var total = keep ? Math.round(b.total / b.qty * row.qty) : row.total, unit = keep ? b.unit : row.unit;
      var same = b.qty === row.qty && Math.abs(b.total - total) <= 1 && (b.start || "") === row.start && (b.end || "") === row.end &&
        (b.memo === undefined || String(b.memo).split(/\r?\n/)[0] === memoFor(row));
      out.push({ action: same ? "same" : "change", row: row, before: b, unit: unit, total: total, keep: keep });
    });
    Object.keys(have).forEach(function (k) { if (!seen[k]) out.push({ action: "remove", row: null, before: have[k] }); });
    return out;
  }
  /** How many lines of the job are not what the plan says (a price changed on the job by hand does not count). */
  function outOfStep(plan, X) {
    return planSync(plan, X, false).filter(function (it) { return it.action !== "same"; }).length;
  }
  // The plan as last kept, for the mark on the job page's button while the pop-up is shut.
  var KEPT = { text: null };
  function keptPlan(ctx) {
    var text = (storeMode() === "hirehop" && KEPT.text) || (LS && LS.getItem(lsKey(ctx))) || "";
    try { return text ? unpack(text) : null; } catch (e) { return null; }
  }
  // Marks the Logistics Schedule button when the supplying list and the schedule have parted company.
  function markButton() {
    var $ = root.jQuery, b = $ && $("#tpxs_btn"), ctx = pageContext(), n = 0;
    if (!b || !b.length || !ctx || el) return;
    try { var plan = keptPlan(ctx), X = adapter(); if (plan && X && plan.tracks.length) n = outOfStep(plan, X); } catch (e) { n = 0; }
    if (b.data("tpxsN") === n) return;
    b.data("tpxsN", n).toggleClass("ui-state-highlight", n > 0)
      .attr("title", n ? "The supplying list is not the same as the schedule: " + plural(n, "line differs", "lines differ") + ". Open the schedule and press Supplying list." : "");
    if (b.button) b.button("option", "label", n ? "Logistics Schedule (" + n + " to update)" : "Logistics Schedule");
  }
  function runSync() {
    var X = S.x, sy = S.sync, items = planSync(), expect = {}, chain = Promise.resolve();
    function step(text, fn) {
      chain = chain.then(function () { sy.log.push(text + "…"); render(); return fn(); })
        .then(function () { sy.log[sy.log.indexOf(text + "…")] = text + ": done"; return wait(CFG.pace); });
    }
    // HireHop's warning 392 is "this discount is above your limit": ask once, then save past it as HireHop's own prompt would.
    function setLine(node, v, name, want) {
      return saveLine(node, v, name).then(function () { return wait(CFG.pace); }).then(X.refresh).then(function () {
        var l = X.lines().filter(function (x) { return x.node === node; })[0];
        if (!l || !(want > 0) || !(l.total > 0) || Math.abs(l.total - want) <= 1 || v.unit === null) return;
        v.scale = want / l.total;         // HireHop multiplied the price by something else than the line said: put it right once
        sy.log.push("  " + name + " came back as " + money(l.total) + ", correcting to " + money(want));
        return wait(CFG.pace).then(function () { return saveLine(node, v, name); });
      });
    }
    function saveLine(node, v, name) {
      v.ignore = !!sy.overDiscount;
      return X.set(node, v).catch(function (e) {
        if (e.code !== 392 || v.ignore) throw e;
        if (!root.confirm("HireHop says the price of “" + name + "” is a bigger discount off the labour item's own price than is normally allowed.\n\n" +
          "OK = save it anyway, for every line in this update.\nCancel = stop here.")) throw new Error("Stopped at HireHop's discount limit.");
        sy.overDiscount = true; v.ignore = true;
        return wait(CFG.pace).then(function () { return X.set(node, v); });
      });
    }
    sy.busy = true; sy.log = []; sy.result = null; sy.error = ""; sy.overDiscount = false;
    items.forEach(function (it) {
      if (it.action === "remove") return;
      expect[it.row.key] = { qty: it.row.qty, total: it.total, name: it.row.description, start: it.row.start, end: it.row.end };
      if (it.action === "add") step("Add " + it.row.description, function () {
        return X.add(it.labourId, it.row.qty, it.row.kind).then(function (node) {
          return wait(CFG.pace).then(function () { return setLine(node, { qty: it.row.qty, unit: it.row.unit, key: it.row.key, start: it.row.start, end: it.row.end, memo: memoFor(it.row) }, it.row.description, it.total); })
            .catch(function (e) {           // the line was added a moment ago and could not be finished: take it off again
              return wait(CFG.pace).then(function () { return X.remove([node]); }).then(
                function () { e.message += " The unfinished line was taken off the job again."; throw e; },
                function () { e.message += " An unfinished line (no price set) was left on the job: delete it by hand."; throw e; });
            });
        });
      });
      if (it.action === "change") step("Change " + it.row.description, function () {
        return setLine(it.before.node, { qty: it.row.qty, unit: it.keep ? null : it.row.unit, key: it.row.key, start: it.row.start, end: it.row.end, memo: memoFor(it.row) }, it.row.description, it.total);
      });
    });
    var gone = items.filter(function (it) { return it.action === "remove" && sy.remove[it.before.key]; });
    if (gone.length) step("Remove " + plural(gone.length, "line", "lines"), function () { return X.remove(gone.map(function (it) { return it.before.node; })); });
    chain.catch(function (e) { sy.error = e.message; sy.log = sy.log.map(function (l) { return /…$/.test(l) ? l.replace(/…$/, "") + ": STOPPED" : l; }); })
      .then(function () { return X.refresh().catch(function (e) { sy.error = sy.error || e.message; }); })
      .then(function () {
        var now = {};
        X.lines().forEach(function (l) { if (l.key) now[l.key] = l; });
        sy.result = Object.keys(expect).map(function (k) {
          var w = expect[k], l = now[k];
          var ok = !!l && l.qty === w.qty && Math.abs(l.total - w.total) <= 1, dated = !!l && l.start === w.start && l.end === w.end;
          if (ok && !dated) return { ok: false, text: w.name + ": quantity and total are right, but HireHop shows the dates " + (l.start || "none") + " to " + (l.end || "none") + "; the schedule wants " + w.start + " to " + w.end };
          return { ok: ok, text: w.name + ": " + (!l ? "not on the job" : ok ? "quantity " + l.qty + ", " + money(l.total) + ", " + dayLabel(w.start) + " to " + dayLabel(w.end) :
            "HireHop shows quantity " + l.qty + " and " + money(l.total) + "; the schedule wants " + w.qty + " and " + money(w.total)) };
        });
        sy.busy = false; sy.remove = {}; render();
      });
  }

  // =================================================================== SCREENS
  var S = null;       // { ctx, name, plan, trackId, tool, dirty, mode, loadedRev, view, wiz, msg, drag }
  var el = null;      // the overlay

  function esc(s) { return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function track() { for (var i = 0; i < S.plan.tracks.length; i++) if (S.plan.tracks[i].id === S.trackId) return S.plan.tracks[i]; return S.plan.tracks[0] || null; }
  function typeLabel(t) { for (var i = 0; i < DAY_TYPES.length; i++) if (DAY_TYPES[i][0] === t) return DAY_TYPES[i][1]; return "Other"; }
  function valueShort(v) { for (var i = 0; i < VEHICLE_VALUES.length; i++) if (VEHICLE_VALUES[i][0] === v) return VEHICLE_VALUES[i][2]; return ""; }
  function crewTone(dayType) { return dayType === "travel" ? "travel" : dayType === "day_off" ? "off" : "on"; }
  function typeSelect(value, attrs) {
    return "<select " + attrs + ">" + DAY_TYPES.map(function (t) { return '<option value="' + t[0] + '"' + (t[0] === value ? " selected" : "") + ">" + t[1] + "</option>"; }).join("") + "</select>";
  }

  function open() {
    var ctx = pageContext(), $ = root.jQuery;
    if (!ctx || el) return;
    S = { ctx: ctx, name: "", plan: null, trackId: 0, tool: "on", dirty: false, mode: storeMode(), loadedRev: 0, view: "loading", wiz: null, msg: "", drag: null,
      x: ctx.type === "job" ? adapter() : null, labour: null, sync: { reprice: false, remove: {}, busy: false, log: [], result: null, error: "" },
      dlg: !!($ && $.fn && $.fn.dialog) };
    if (!doc.getElementById("tpxs_css")) { var st = doc.createElement("style"); st.id = "tpxs_css"; st.textContent = CSS; doc.head.appendChild(st); }
    el = doc.createElement("div"); el.className = "tpxs " + (S.dlg ? "tpxs-dlg" : "tpxs-own"); doc.body.appendChild(el);
    el.addEventListener("click", onClick); el.addEventListener("change", onChange);
    el.addEventListener("input", function (ev) {              // the Find box above the labour list
      if (!ev.target.hasAttribute || !ev.target.hasAttribute("data-find")) return;
      var want = ev.target.value.trim().toLowerCase();
      Array.prototype.forEach.call(el.querySelectorAll(".tpxs-pick tbody tr"), function (tr) {
        tr.style.display = !want || tr.getAttribute("data-n").indexOf(want) !== -1 ? "" : "none"; });
    });
    el.addEventListener("mousedown", onDown); el.addEventListener("mouseover", onOver);
    doc.addEventListener("mouseup", onUp);
    if (S.dlg) $(el).dialog({ modal: true, title: "Logistics Schedule", width: Math.max(700, Math.min(root.innerWidth - 60, 1700)), height: Math.max(420, root.innerHeight - 60),
      beforeClose: function () { return mayClose(); }, close: function () { setTimeout(teardown, 0); } });
    render();
    load().then(function () { S.view = S.plan.tracks.length ? "matrix" : "empty"; render(); loadLabour(); })
      .catch(function (e) { S.plan = S.plan || newPlan(); S.view = S.plan.tracks.length ? "matrix" : "empty"; S.msg = "Could not read the schedule from HireHop: " + e.message; render(); });
  }
  function mayClose() {
    if (!S || S.sync.busy) return false;
    return !(S.dirty && S.mode === "hirehop" && !root.confirm("This schedule has changes that are not saved to HireHop. Close anyway?"));
  }
  function close() {
    if (S.dlg) { root.jQuery(el).dialog("close"); return; }        // beforeClose asks, close tears down
    if (mayClose()) teardown();
  }
  function teardown() {
    if (!el) return;
    doc.removeEventListener("mouseup", onUp);
    if (S && S.dlg) { try { root.jQuery(el).dialog("destroy"); } catch (e) { /* already gone */ } }
    if (el.parentNode) el.parentNode.removeChild(el);
    el = null; S = null;
    markButton();
  }

  function load() {
    var local = LS && LS.getItem(lsKey(S.ctx));
    if (S.mode === "browser") {
      S.plan = local ? unpack(local) : newPlan();
      if (!local && S.x) S.plan.rates = [];
      S.name = doc.title;
      return Promise.resolve();
    }
    return readRecord(S.ctx).then(function (rec) {
      var text = fieldValue(rec, CFG.field);
      KEPT.text = text;
      S.name = rec[API[S.ctx.type].nameKey] || doc.title;
      if (text) { S.plan = unpack(text); S.loadedRev = S.plan.rev; }
      else if (local) { S.plan = unpack(local); S.dirty = true; S.msg = "This schedule was kept in this browser. Press Save to put it in HireHop."; }
      else { S.plan = newPlan(); if (S.x) S.plan.rates = []; }
    });
  }
  // Every gesture ends here. In the browser store the plan is kept at once; in HireHop a person presses Save.
  function changed() {
    S.dirty = true;
    if (S.mode === "browser") { stamp(); LS.setItem(lsKey(S.ctx), pack(S.plan)); S.dirty = false; }
  }
  function stamp() { S.plan.rev++; S.plan.savedAt = new Date().toISOString(); S.plan.savedBy = userName(); }
  function save() {
    if (S.mode !== "hirehop" || S.saving) return;
    S.saving = true; S.msg = ""; render();
    readRecord(S.ctx).then(function (rec) {
      var text = fieldValue(rec, CFG.field), theirs = text ? unpack(text) : null;
      if (theirs && theirs.rev !== S.loadedRev && !root.confirm((theirs.savedBy || "Someone") + " saved this schedule" +
        (theirs.savedAt ? " at " + theirs.savedAt.slice(11, 16) + " on " + theirs.savedAt.slice(0, 10) : "") +
        " while you had it open.\n\nOK = replace theirs with yours.\nCancel = keep theirs (close and open the schedule again to see it).")) throw new Error("Not saved.");
      S.plan.rev = (theirs ? theirs.rev : S.plan.rev);
      stamp();
      return saveField(S.ctx, CFG.field, pack(S.plan));
    }).then(function () {
      S.loadedRev = S.plan.rev; S.dirty = false; S.saving = false; KEPT.text = pack(S.plan);
      if (LS) LS.removeItem(lsKey(S.ctx));
      render();
    }).catch(function (e) { S.saving = false; S.msg = e.message; render(); });
  }

  // ------------------------------------------------------------------- render
  function render() {
    if (!el) return;
    var body = S.view === "loading" ? '<p class="tpxs-pad">Loading…</p>' :
      S.view === "empty" ? viewEmpty() : S.view === "wizard" ? viewWizard() : S.view === "rates" ? viewRates() :
      S.view === "checks" ? viewChecks() : S.view === "lines" ? viewLines() : S.view === "overview" ? viewOverview() : S.view === "add" ? viewAdd() : S.view === "dates" ? viewDates() : viewMatrix();
    el.innerHTML = header() + (S.msg ? '<div class="tpxs-msg">' + esc(S.msg) + ' <button type="button" data-act="msg">Dismiss</button></div>' : "") +
      '<div class="tpxs-body">' + body + "</div>";
    if (S.dlg) dress();
  }
  // Inside a HireHop dialog the buttons and table heads take HireHop's own (jQuery UI) classes.
  function dress() {
    var $ = root.jQuery;
    $(el).find("button").not(".tpxs-x,.tpxs-link").addClass("ui-button ui-widget ui-state-default ui-corner-all")
      .filter(".tpxs-sel,.tpxs-primary").addClass("ui-state-active").end()
      .filter(":disabled").addClass("ui-state-disabled");
    $(el).find(".tpxs-m thead th, .tpxs-lines thead th").addClass("ui-state-default");
    $(el).dialog("option", "title", "Logistics Schedule: " + (S.ctx.type === "project" ? "project " : "job ") + S.ctx.id + (S.name ? " " + S.name : ""));
  }
  function header() {
    var kept = S.mode === "hirehop"
      ? (S.saving ? "Saving…" : S.dirty ? "Changes not saved" : "Saved in HireHop")
      : "Kept in this browser only";
    var tabs = S.plan && S.view !== "loading" ? (S.plan.tracks.length > 1 ? '<button type="button" class="tpxs-tab' + (S.view === "overview" ? " tpxs-sel" : "") +
      '" data-act="overview">Overview</button>' : "") + S.plan.tracks.map(function (t) {
      return '<button type="button" class="tpxs-tab' + (t.id === S.trackId && S.view === "matrix" ? " tpxs-sel" : "") + '" data-act="tab" data-id="' + t.id + '">' + esc(t.name) + "</button>";
    }).join("") + '<button type="button" class="tpxs-tab" data-act="wizard">+ Add a schedule</button>' : "";
    return '<div class="tpxs-head"><b class="tpxs-t">Logistics Schedule</b><span class="tpxs-dim tpxs-t">' + esc(S.ctx.type === "project" ? "Project " : "Job ") + S.ctx.id +
      (S.name ? " · " + esc(S.name) : "") + '</span><span class="tpxs-tabs">' + tabs + '</span><span class="tpxs-grow"></span>' +
      '<span class="tpxs-kept' + (S.mode === "hirehop" && S.dirty ? " tpxs-warn" : "") + '">' + kept + "</span>" +
      (S.mode === "hirehop" ? '<button type="button" data-act="save"' + (S.dirty && !S.saving ? ' class="tpxs-primary"' : " disabled") + ">Save</button>" : "") +
      (S.x && S.plan && S.plan.tracks.length ? '<button type="button" data-act="lines"' + (S.view === "lines" ? "" : ' class="tpxs-primary"') + ">Supplying list" + (S.view !== "lines" && stepCount() ? " (" + stepCount() + " to update)" : "") + "</button>" : "") +
      (S.x ? "" : '<button type="button" data-act="rates">Rates</button>') + '<button type="button" data-act="checks">Checks</button>' +
      '<button type="button" class="tpxs-t" data-act="close">Close</button></div>';
  }
  function stepCount() { try { return S.x && S.plan && !S.sync.busy ? outOfStep(S.plan, S.x) : 0; } catch (e) { return 0; } }
  function viewEmpty() {
    return '<div class="tpxs-pad"><h3>No schedule yet</h3><p>A schedule is the days of the tour down the side and the crew and vehicles needed across the top. ' +
      'The labour and transport lines are worked out from it.</p><button type="button" class="tpxs-primary" data-act="wizard">Set up a schedule</button></div>';
  }

  function viewMatrix() {
    var t = track(), plan = S.plan;
    if (!t) return viewEmpty();
    S.trackId = t.id;
    var dates = dateRange(t.start, t.end), view = chargeView(plan, t);
    var crew = crewInOrder(plan, t);
    var veh = t.cols.filter(function (c) { return rateOf(plan, c.rate).kind === "vehicle"; });
    var cols = crew.concat(veh), out = rowsFor(view.positions, view.cells, view.rates);

    var tools = '<div class="tpxs-tools"><span class="tpxs-dim">Paint:</span>' +
      tool("on", "On") + VEHICLE_VALUES.slice(1).map(function (v) { return tool(v[0], v[1] + " (vehicle)"); }).join("") + tool("clear", "Empty") +
      '<span class="tpxs-dim">Click or drag over the boxes. Click a filled box again to empty it.</span><span class="tpxs-grow"></span>' +
      '<button type="button" data-act="add">+ Crew or vehicle</button><button type="button" data-act="dates">Name and dates</button>' +
      '<button type="button" data-act="delTrack">Remove this schedule</button></div>';

    var h = '<table class="tpxs-m"><thead><tr><th rowspan="2">Day</th><th rowspan="2">Type</th><th rowspan="2" class="tpxs-wide">Venue</th><th rowspan="2" class="tpxs-wide">Note</th>' +
      (crew.length ? '<th class="tpxs-grp" colspan="' + crew.length + '">Crew</th>' : "") +
      (veh.length ? '<th class="tpxs-grp" colspan="' + veh.length + '">Transport</th>' : "") + '<th rowspan="2">That day</th></tr><tr>' +
      cols.map(function (c) {
        return '<th class="tpxs-col"><div><span>' + esc(c.label) + '</span></div><button type="button" class="tpxs-x" title="Remove ' + esc(c.label) + '" data-act="delCol" data-id="' + c.id + '">&times;</button></th>';
      }).join("") + "</tr></thead><tbody>";
    dates.forEach(function (d) {
      var day = t.days[d], heads = 0, trucks = 0;
      var cells = cols.map(function (c) {
        var v = c.cells[d], isCrew = rateOf(plan, c.rate).kind === "crew";
        if (v) { if (isCrew) heads++; else trucks++; }
        return '<td class="tpxs-c' + (v ? " tpxs-" + (isCrew ? crewTone(day.t) : "v-" + v) : "") + '" data-c="' + c.id + '">' + (v ? (isCrew ? "On" : valueShort(v)) : "") + "</td>";
      }).join("");
      h += '<tr data-d="' + d + '"' + (isWeekend(d) ? ' class="tpxs-we"' : "") + '><td class="tpxs-day">' + dayLabel(d) + "</td><td>" + typeSelect(day.t, 'data-f="t"') +
        '</td><td class="tpxs-wide"><input type="text" data-f="venue" maxlength="80" value="' + esc(day.venue) + '"></td><td class="tpxs-wide"><input type="text" data-f="note" maxlength="120" value="' + esc(day.note) + '"></td>' +
        cells + '<td class="tpxs-dim tpxs-sum">' + (heads ? heads + " crew" : "") + (heads && trucks ? " · " : "") + (trucks ? plural(trucks, "vehicle", "vehicles") : "") + "</td></tr>";
    });
    function foot(label, fn) {
      return '<tr><td colspan="4">' + label + "</td>" + cols.map(function (c) {
        return "<td>" + fn(positionCharge({ id: c.id, rate: c.rate, kind: rateOf(plan, c.rate).kind }, view.cells, view.rates), rateOf(plan, c.rate)) + "</td>";
      }).join("") + "<td></td></tr>";
    }
    h += "</tbody><tfoot>" + foot("Days charged", function (ch, rate) { return rate.kind === "vehicle" ? (ch.charged ? "tour" : "") : (ch.charged || ""); }) +
      foot("Price", function (ch) { return ch.total ? money(ch.total) : ""; }) + "</tfoot></table>";
    if (!cols.length) h += '<p class="tpxs-dim">No crew or vehicles on this schedule yet. Press “+ Crew or vehicle”.</p>';

    var total = out.rows.reduce(function (n, r) { return n + r.total; }, 0);
    var lines = '<h3>The quote lines this schedule makes</h3><p class="tpxs-dim">' + (S.x ? "Press Supplying list (top right) to put these on the job." : "Shown only: open the schedule from a job page to put them on its supplying list.") + '</p>' +
      (out.rows.length ? '<table class="tpxs-lines"><thead><tr><th>Description</th><th>Detail</th><th>Dates</th><th class="tpxs-n">Qty</th><th class="tpxs-n">Unit</th><th class="tpxs-n">Total</th></tr></thead><tbody>' +
        out.rows.map(function (r) {
          return "<tr><td>" + esc(r.description) + "</td><td>" + esc(r.detail) + "</td><td>" + dayLabel(r.start) + (r.end !== r.start ? " to " + dayLabel(r.end) : "") +
            '</td><td class="tpxs-n">' + r.qty + '</td><td class="tpxs-n">' + money(r.unit) + '</td><td class="tpxs-n">' + money(r.total) + "</td></tr>";
        }).join("") + '</tbody><tfoot><tr><td colspan="5">Total</td><td class="tpxs-n">' + money(total) + "</td></tr></tfoot></table>" : '<p class="tpxs-dim">Nothing charged yet.</p>') +
      (out.uncharged ? '<p class="tpxs-dim">' + plural(out.uncharged, "box is", "boxes are") + " not charged (no rate for that kind of day).</p>" : "");
    var off = stepCount();
    return (off ? '<div class="tpxs-step ui-state-highlight">The supplying list is not the same as this schedule: ' + plural(off, "line differs", "lines differ") +
      '. <button type="button" data-act="lines">See what would change</button></div>' : "") + tools + '<div class="tpxs-scroll">' + h + "</div>" + lines;
  }
  // Every schedule side by side on one run of days, to read only; the boxes are changed on each schedule's own tab.
  function viewOverview() {
    var plan = S.plan, tracks = plan.tracks, first = "", last = "";
    tracks.forEach(function (t) { if (!first || t.start < first) first = t.start; if (!last || t.end > last) last = t.end; });
    function colsOf(t) {
      return crewInOrder(plan, t).concat(t.cols.filter(function (c) { return rateOf(plan, c.rate).kind !== "crew"; }));
    }
    var h = '<table class="tpxs-m tpxs-ov"><thead><tr><th rowspan="2">Day</th>' + tracks.map(function (t) {
      return '<th class="tpxs-grp" colspan="' + (1 + t.cols.length) + '"><button type="button" class="tpxs-link" data-act="tab" data-id="' + t.id + '">' + esc(t.name) + "</button></th>";
    }).join("") + '<th rowspan="2">That day</th></tr><tr>' + tracks.map(function (t) {
      return "<th>Type and venue</th>" + colsOf(t).map(function (c) { return '<th class="tpxs-col"><div><span>' + esc(c.label) + "</span></div></th>"; }).join("");
    }).join("") + "</tr></thead><tbody>";
    dateRange(first, last).forEach(function (d) {
      var heads = 0, trucks = 0;
      h += "<tr" + (isWeekend(d) ? ' class="tpxs-we"' : "") + '><td class="tpxs-day">' + dayLabel(d) + "</td>" + tracks.map(function (t) {
        var day = t.days[d];
        if (!day) return '<td class="tpxs-out" colspan="' + (1 + t.cols.length) + '"></td>';
        return "<td>" + typeLabel(day.t) + (day.venue ? ' <span class="tpxs-dim">' + esc(day.venue) + "</span>" : "") + "</td>" + colsOf(t).map(function (c) {
          var v = c.cells[d], isCrew = rateOf(plan, c.rate).kind === "crew";
          if (v) { if (isCrew) heads++; else trucks++; }
          return '<td class="tpxs-o' + (v ? " tpxs-" + (isCrew ? crewTone(day.t) : "v-" + v) : "") + '">' + (v ? (isCrew ? "On" : valueShort(v)) : "") + "</td>";
        }).join("");
      }).join("") + '<td class="tpxs-dim tpxs-sum">' + (heads ? heads + " crew" : "") + (heads && trucks ? " · " : "") + (trucks ? plural(trucks, "vehicle", "vehicles") : "") + "</td></tr>";
    });
    h += "</tbody></table>";
    var all = allRows(plan), total = all.rows.reduce(function (n, r) { return n + r.total; }, 0);
    var lines = "<h3>The quote lines of every schedule</h3>" + (all.rows.length ? '<table class="tpxs-lines"><thead><tr><th>Description</th><th>Detail</th><th>Dates</th><th class="tpxs-n">Qty</th><th class="tpxs-n">Unit</th><th class="tpxs-n">Total</th></tr></thead><tbody>' +
      all.rows.map(function (r) {
        return "<tr><td>" + esc(r.description) + "</td><td>" + esc(r.detail) + "</td><td>" + dayLabel(r.start) + (r.end !== r.start ? " to " + dayLabel(r.end) : "") +
          '</td><td class="tpxs-n">' + r.qty + '</td><td class="tpxs-n">' + money(r.unit) + '</td><td class="tpxs-n">' + money(r.total) + "</td></tr>";
      }).join("") + '</tbody><tfoot><tr><td colspan="5">Total</td><td class="tpxs-n">' + money(total) + "</td></tr></tfoot></table>" : '<p class="tpxs-dim">Nothing charged yet.</p>');
    var off = stepCount();
    return (off ? '<div class="tpxs-step ui-state-highlight">The supplying list is not the same as the schedules: ' + plural(off, "line differs", "lines differ") +
      '. <button type="button" data-act="lines">See what would change</button></div>' : "") +
      '<p class="tpxs-dim">Every schedule together, to read. Press a schedule\'s name to change its boxes.</p><div class="tpxs-scroll">' + h + "</div>" + lines;
  }
  function tool(id, label) {
    return '<button type="button" class="tpxs-tool' + (S.tool === id ? " tpxs-sel" : "") + '" data-act="tool" data-id="' + id + '">' + label + "</button>";
  }

  // The wizard: (1) name and dates, (2) the days, (3) the crew and vehicles needed.
  function viewWizard() {
    var w = S.wiz, h = '<div class="tpxs-pad tpxs-form"><h3>New schedule: step ' + w.step + " of 3</h3>";
    if (w.step === 1) {
      h += '<label>Name <input type="text" data-w="name" maxlength="60" value="' + esc(w.name) + '" placeholder="Main tour"></label>' +
        '<label>First day <input type="date" data-w="start" value="' + esc(w.start) + '"></label>' +
        '<label>Last day <input type="date" data-w="end" value="' + esc(w.end) + '"></label>' +
        '<h3>Or paste a tour schedule</h3><p class="tpxs-dim">From an email, a spreadsheet or a PDF: one day (or one run of days) a line, such as “Tue 3 Feb – O2 Arena, London”, ' +
        '“04/02/27 Travel” or “5–7 Feb Manchester AO Arena”. The dates are worked out from it and you check every day on the next step. Leave the two dates above empty to take them from the text.</p>' +
        '<textarea data-w="paste" class="tpxs-paste" placeholder="Paste the schedule here">' + esc(w.paste || "") + "</textarea>";
    } else if (w.step === 2) {
      h += '<p class="tpxs-dim">Give each day a type and a venue. The arrow copies a day\'s type and venue to every day below it.</p><table class="tpxs-lines"><tbody>' +
        dateRange(w.start, w.end).map(function (d) {
          var day = w.days[d];
          return '<tr data-d="' + d + '"><td class="tpxs-day">' + dayLabel(d) + "</td><td>" + typeSelect(day.t, 'data-w="t"') +
            '</td><td><input type="text" data-w="venue" maxlength="80" placeholder="Venue" value="' + esc(day.venue) + '"></td>' +
            '<td><button type="button" data-act="fill" title="Copy this type and venue to the days below">&darr;</button></td></tr>';
        }).join("") + "</tbody></table>";
    } else {
      h += '<p class="tpxs-dim">How many of each are needed? They can be added to or removed later.</p>' + pickTable(w.qty);
    }
    return h + '<p class="tpxs-btns">' + (w.step > 1 ? '<button type="button" data-act="wizBack">Back</button>' : "") +
      '<button type="button" class="tpxs-primary" data-act="wizNext">' + (w.step === 3 ? "Make the schedule" : "Next") + "</button>" +
      '<button type="button" data-act="cancel">Cancel</button></p></div>';
  }
  function pickTable(qty) {
    if (S.x) {
      if (!S.labourRead) return '<p class="tpxs-dim">Reading the labour list from HireHop…</p>';
      var items = S.labour.map(function (l) { return { l: l, kind: itemKind(l) }; })
        .sort(function (a, b) { return a.kind !== b.kind ? (a.kind === "crew" ? -1 : 1) : CALC.byRole(a.l.name, b.l.name); });
      if (!items.length) return "<p><b>HireHop's Labour management list came back empty.</b></p>";
      return '<p><input type="search" data-find placeholder="Find a role or vehicle" autocomplete="off"></p>' +
        '<table class="tpxs-lines tpxs-pick"><thead><tr><th>From Labour management</th><th>Category</th><th>Charged</th><th class="tpxs-n">Price</th><th class="tpxs-n">Travel day</th><th>How many</th></tr></thead><tbody>' +
        items.map(function (x) {
          var p = itemPrice(x.l), crew = x.kind === "crew";
          return '<tr data-n="' + esc((x.l.name + " " + x.l.cat).toLowerCase()) + '"><td>' + esc(x.l.name) + "</td><td>" + esc(x.l.cat) + "</td><td>" + (crew ? "by the day" : "once a tour") +
            '</td><td class="tpxs-n">' + money(p) + '</td><td class="tpxs-n">' + (crew ? money(Math.round(p * CFG.travelPct / 100)) : "") +
            '</td><td><input type="number" min="0" max="50" data-q="L' + x.l.id + '" value="' + (qty["L" + x.l.id] || "") + '"></td></tr>';
        }).join("") + "</tbody></table>";
    }
    var rows = S.plan.rates.filter(function (r) { return r.active; });
    return '<table class="tpxs-lines"><thead><tr><th>Role or vehicle</th><th class="tpxs-n">Working day</th><th class="tpxs-n">Travel day</th><th class="tpxs-n">Tour</th><th>How many</th></tr></thead><tbody>' +
      rows.map(function (r) {
        return "<tr><td>" + esc(r.name) + '</td><td class="tpxs-n">' + money(r.prices.standard) + '</td><td class="tpxs-n">' + money(r.prices.travel) +
          '</td><td class="tpxs-n">' + money(r.prices.tour) + '</td><td><input type="number" min="0" max="50" data-q="' + r.id + '" value="' + (qty[r.id] || "") + '"></td></tr>';
      }).join("") + "</tbody></table>";
  }
  function viewAdd() {
    return '<div class="tpxs-pad tpxs-form"><h3>Add crew or vehicles to ' + esc(track().name) + "</h3>" + pickTable(S.wiz.qty) +
      '<p class="tpxs-btns"><button type="button" class="tpxs-primary" data-act="addDo">Add</button><button type="button" data-act="cancel">Cancel</button></p></div>';
  }
  function viewDates() {
    var t = track();
    return '<div class="tpxs-pad tpxs-form"><h3>Name and dates</h3><label>Name <input type="text" data-w="name" maxlength="60" value="' + esc(S.wiz.name) + '"></label>' +
      '<label>First day <input type="date" data-w="start" value="' + esc(S.wiz.start) + '"></label><label>Last day <input type="date" data-w="end" value="' + esc(S.wiz.end) + '"></label>' +
      '<p class="tpxs-dim">Now ' + dayLabel(t.start) + " to " + dayLabel(t.end) + ". Days left outside the new dates are removed with their boxes.</p>" +
      '<p class="tpxs-btns"><button type="button" class="tpxs-primary" data-act="datesDo">Set</button><button type="button" data-act="cancel">Cancel</button></p></div>';
  }
  // What the plan would do to the job's supplying list, and the button that does it.
  function viewLines() {
    var sy = S.sync, items = planSync(), label = { add: "Add", change: "Change", same: "No change", remove: "No longer in the schedule" };
    var needItem = items.filter(function (it) { return it.action === "add" && !it.labourId; }).map(function (it) { return it.rateName; })
      .filter(function (n, i, a) { return a.indexOf(n) === i; });
    var work = items.filter(function (it) { return it.action === "add" || it.action === "change" || (it.action === "remove" && sy.remove[it.before.key]); }).length;
    var total = items.reduce(function (n, it) { return n + (it.row ? it.total : 0); }, 0);
    var h = '<div class="tpxs-pad tpxs-wide"><h3>Supplying list for job ' + S.ctx.id + "</h3>" +
      '<p class="tpxs-dim">Nothing is written until you press the button. Lines you added to the job yourself are never touched.</p>';
    if (S.x.readOnly) h += "<p><b>This job is read only, so its supplying list cannot be changed.</b></p>";
    h += '<table class="tpxs-lines"><thead><tr><th>What happens</th><th>Line</th><th>Detail</th><th>Dates</th><th class="tpxs-n">Qty</th><th class="tpxs-n">Each</th><th class="tpxs-n">Total</th><th>On the job now</th></tr></thead><tbody>' +
      items.map(function (it) {
        var b = it.before, now = b ? b.qty + " × " + money(b.unit) + " = " + money(b.total) : "";
        if (it.action === "remove") return '<tr><td><label><input type="checkbox" data-s="remove" data-k="' + esc(b.key) + '"' + (sy.remove[b.key] ? " checked" : "") + (sy.busy ? " disabled" : "") +
          "> Remove</label></td><td>" + esc(b.title) + '</td><td class="tpxs-dim">' + label.remove + '</td><td></td><td></td><td></td><td></td><td>' + now + "</td></tr>";
        return '<tr class="tpxs-a-' + it.action + '"><td>' + label[it.action] + "</td><td>" + esc(it.row.description) + "</td><td>" + esc(it.row.detail) +
          (b && it.keep && b.unit !== it.row.unit ? ' <span class="tpxs-dim">(price on the job kept; Labour management says ' + money(it.row.unit) + ")</span>" : "") +
          "</td><td>" + dayLabel(it.row.start) + (it.row.end !== it.row.start ? " to " + dayLabel(it.row.end) : "") +
          '</td><td class="tpxs-n">' + it.row.qty + '</td><td class="tpxs-n">' + money(it.unit) + '</td><td class="tpxs-n">' + money(it.total) + "</td><td>" + now + "</td></tr>";
      }).join("") + '</tbody><tfoot><tr><td colspan="6">Total</td><td class="tpxs-n">' + money(total) + "</td><td></td></tr></tfoot></table>";
    if (!items.length) h += '<p class="tpxs-dim">The schedule charges nothing yet.</p>';
    h += '<p><label><input type="checkbox" data-s="reprice"' + (sy.reprice ? " checked" : "") + (sy.busy ? " disabled" : "") + "> Put the prices back to the Labour management prices (otherwise a price changed on the job is kept)</label></p>";
    if (needItem.length) h += "<p><b>" + esc(needItem.join(", ")) + " " + (needItem.length === 1 ? "is" : "are") + " not in HireHop's Labour management list. Remove those columns and add them again from the list.</b></p>";
    h += '<p class="tpxs-btns"><button type="button" class="tpxs-primary" data-act="syncRun"' + (sy.busy || S.x.readOnly || needItem.length || !work ? " disabled" : "") + ">" +
      (sy.busy ? "Working…" : work ? "Update the supplying list (" + plural(work, "line", "lines") + ")" : "Nothing to update") + '</button><button type="button" data-act="cancel"' + (sy.busy ? " disabled" : "") + ">Back to the schedule</button></p>";
    if (sy.log.length) h += '<ul class="tpxs-log">' + sy.log.map(function (l) { return "<li>" + esc(l) + "</li>"; }).join("") + "</ul>";
    if (sy.error) h += '<p class="tpxs-bad"><b>Stopped: ' + esc(sy.error) + "</b> What was done before this is on the job. The table above shows where things stand; press the button again to carry on.</p>";
    if (sy.result) h += "<h3>Checked against HireHop</h3><ul class=\"tpxs-log\">" + sy.result.map(function (r) {
      return '<li class="' + (r.ok ? "tpxs-good" : "tpxs-bad") + '">' + (r.ok ? "Right: " : "WRONG: ") + esc(r.text) + "</li>"; }).join("") + "</ul>";
    return h + "</div>";
  }
  function viewRates() {
    function price(r, type, on) {
      return '<td class="tpxs-n">' + (on ? '<input type="text" inputmode="decimal" data-r="' + r.id + '" data-p="' + type + '" value="' + (r.prices[type] === null ? "" : (r.prices[type] / 100)) + '">' : "") + "</td>";
    }
    return '<div class="tpxs-pad"><h3>Rates</h3><p class="tpxs-dim">These are this ' + S.ctx.type + "'s own copy, in pounds. A blank price means that kind of day is not charged. " +
      (S.x ? "Choosing a HireHop labour item takes that item's price from Labour management, for this job's price group; a travel day starts at half of it. You can still type over any price."
        : "New schedules start from the list in the plugin file, which holds placeholder figures.") + "</p>" +
      '<table class="tpxs-lines"><thead><tr><th>Kind</th><th>Name</th><th class="tpxs-n">Working day</th><th class="tpxs-n">Travel day</th><th class="tpxs-n">Day off</th><th class="tpxs-n">Tour</th>' + (S.x ? "<th>HireHop labour item</th>" : "") + '<th>In use</th></tr></thead><tbody>' +
      S.plan.rates.map(function (r) {
        var crew = r.kind === "crew";
        var item = !S.x ? "" : "<td>" + (S.labour && S.labour.length
          ? '<select data-r="' + r.id + '" data-p="labourId"><option value="0">Choose…</option>' + S.labour.map(function (l) {
              return '<option value="' + l.id + '"' + (l.id === r.labourId ? " selected" : "") + ">" + esc(l.name) + "</option>"; }).join("") +
            (r.labourId && !S.labour.some(function (l) { return l.id === r.labourId; }) ? '<option value="' + r.labourId + '" selected>Item ' + r.labourId + "</option>" : "") + "</select>"
          : '<input type="number" min="0" data-r="' + r.id + '" data-p="labourId" value="' + (r.labourId || "") + '" placeholder="Item ID">') + "</td>";
        return "<tr><td>" + (crew ? "Crew" : "Vehicle") + '</td><td><input type="text" maxlength="60" data-r="' + r.id + '" data-p="name" value="' + esc(r.name) + '"></td>' +
          price(r, "standard", crew) + price(r, "travel", crew) + price(r, "day_off", crew) + price(r, "tour", !crew) + item +
          '<td><input type="checkbox" data-r="' + r.id + '" data-p="active"' + (r.active ? " checked" : "") + "></td></tr>";
      }).join("") + '</tbody></table><p class="tpxs-btns"><button type="button" data-act="rateAdd" data-id="crew">+ Crew role</button>' +
      '<button type="button" data-act="rateAdd" data-id="vehicle">+ Vehicle</button>' +
      (S.x ? '<button type="button" data-act="ratesPull">Take the prices from HireHop again</button>' : "") + '<button type="button" class="tpxs-primary" data-act="cancel">Done</button></p></div>';
  }
  function viewChecks() {
    return '<div class="tpxs-pad"><h3>Checks</h3><p>A schedule is kept in a custom field on the job in HireHop. This check proves that saving one custom field ' +
      "leaves the rest of the " + S.ctx.type + " alone, and that a custom field is big enough.</p>" +
      "<p><b>Run this on a TEST " + S.ctx.type + " only.</b> It reads this " + S.ctx.type + ", saves a test field (" + CFG.checkField + ") of " + CFG.checkBytes.toLocaleString("en-GB") +
      " characters, reads it again, compares every other field, then empties the test field. Five HireHop calls.</p>" +
      '<p class="tpxs-btns"><button type="button" class="tpxs-primary" data-act="checkRun"' + (S.checking ? " disabled" : "") + ">Run the storage check on " + S.ctx.type + " " + S.ctx.id + "</button>" +
      '<button type="button" data-act="report">Page report only (no writes)</button>' +
      '<button type="button" data-act="cancel">Back</button></p>' +
      (S.report ? '<p class="tpxs-dim">Copy this and send it to whoever looks after the plugin.</p><textarea class="tpxs-report" readonly>' + esc(S.report) + "</textarea>" : "") + "</div>";
  }

  // ------------------------------------------------------------------- checks
  function pageReport() {
    var u = root.user || {}, lines = ["Schedule plugin " + CFG.version + " · " + root.location.pathname + " · " + S.ctx.type + " " + S.ctx.id,
      "doc_type: " + (typeof root.doc_type === "undefined" ? "(not set)" : root.doc_type),
      "widgets ($.custom): " + (root.jQuery && root.jQuery.custom ? Object.keys(root.jQuery.custom).join(", ") : "(none)"),
      "widgets on the page: " + pageWidgets().join(", "),
      "price group: " + (S.x ? S.x.group : "?") + " · first labour item PRICES: " + (S.labour && S.labour[0] ? JSON.stringify(S.labour[0].prices).slice(0, 300) : "(not read)"),
      "user fields: " + Object.keys(u).join(", "),
      "user: ID=" + (u.ID || u.id || "?") + " NAME=" + (userName() || "?") + " COMPANY=" + (u.COMPANY || u.COMPANY_NAME || u.COMPANY_ID || "?")];
    return lines;
  }
  // The jQuery UI widgets attached to elements of this page, with the element each is on.
  function pageWidgets() {
    var $ = root.jQuery, out = [];
    if (!$) return out;
    $("*").each(function () {
      var data = $(this).data(), node = this;
      Object.keys(data || {}).forEach(function (k) {
        if (data[k] && data[k].widgetName && /^custom/i.test(k) && out.length < 60)
          out.push(data[k].widgetName + "@" + node.tagName.toLowerCase() + (node.id ? "#" + node.id : ""));
      });
    });
    return out;
  }
  function runCheck() {
    if (!root.confirm("Run the storage check on " + S.ctx.type + " " + S.ctx.id + "?\n\nOnly do this on a TEST " + S.ctx.type + ": it saves the " + S.ctx.type + " to HireHop.")) return;
    var lines = pageReport(), before, probe = new Array(CFG.checkBytes + 1).join("x"), ok = true;
    function note(good, text) { if (!good) ok = false; lines.push((good ? "PASS  " : "FAIL  ") + text); }
    S.checking = true; S.report = "Running…"; render();
    readRecord(S.ctx).then(function (rec) {
      before = rec;
      lines.push("read: " + Object.keys(rec).length + " fields, " + Object.keys(customFields(rec)).length + " custom fields");
      return saveField(S.ctx, CFG.checkField, probe);
    }).then(function () { return readRecord(S.ctx); }).then(function (after) {
      var changed = [], cfA = customFields(before), cfB = customFields(after);
      Object.keys(before).forEach(function (k) {
        if (k !== "CUSTOM_FIELDS" && k !== "fields" && JSON.stringify(before[k]) !== JSON.stringify(after[k])) changed.push(k);
      });
      note(!changed.length, "the rest of the " + S.ctx.type + " is unchanged" + (changed.length ? " (CHANGED: " + changed.join(", ") + ")" : ""));
      var lost = Object.keys(cfA).filter(function (k) { return k !== CFG.checkField && JSON.stringify(cfA[k]) !== JSON.stringify(cfB[k]); });
      note(!lost.length, "the other custom fields are unchanged" + (lost.length ? " (CHANGED: " + lost.join(", ") + ")" : ""));
      var got = fieldValue(after, CFG.checkField).length;
      note(got === CFG.checkBytes, "a custom field holds " + CFG.checkBytes + " characters (read back " + got + ")");
      return saveField(S.ctx, CFG.checkField, "");
    }).then(function () { return readRecord(S.ctx); }).then(function (last) {
      note(fieldValue(last, CFG.checkField) === "", "the test field was emptied");
      lines.push(ok ? "RESULT: all passed." : "RESULT: not passed. Tell whoever looks after the plugin before relying on Save.");

    }).catch(function (e) { lines.push("STOPPED: " + e.message); })
      .then(function () { S.checking = false; S.report = lines.join("\n"); render(); });
  }

  // ------------------------------------------------------------------- gestures
  function onClick(ev) {
    var b = ev.target.closest("[data-act]");
    if (!b || b.disabled) return;
    var act = b.getAttribute("data-act"), id = b.getAttribute("data-id"), t = track();
    if (S.sync.busy) return;
    if (act === "close") return close();
    if (act === "msg") S.msg = "";
    else if (act === "save") return save();
    else if (act === "tab") { S.trackId = +id; S.view = "matrix"; }
    else if (act === "tool") S.tool = id;
    else if (act === "rates" || act === "checks" || act === "lines" || act === "overview") {
      if (S.sync.busy) return;
      S.view = act;
      if (act === "lines") { S.sync.log = []; S.sync.result = null; S.sync.error = ""; }
      }
    else if (act === "syncRun") {
      if (S.sync.busy || !root.confirm("Update the supplying list of job " + S.ctx.id + " now?")) return;
      return runSync();
    }
    else if (act === "cancel") S.view = S.plan.tracks.length ? "matrix" : "empty";
    else if (act === "wizard") {
      if (S.plan.tracks.length >= CFG.maxSchedules) S.msg = "A " + S.ctx.type + " holds up to " + CFG.maxSchedules + " schedules.";
      else { S.wiz = { step: 1, name: S.plan.tracks.length ? "" : "Main tour", start: "", end: "", days: {}, qty: {} }; S.view = "wizard"; }
    }
    else if (act === "wizBack") S.wiz.step--;
    else if (act === "wizNext") wizNext();
    else if (act === "fill") {
      var from = b.closest("tr").getAttribute("data-d"), src = S.wiz.days[from];
      Object.keys(S.wiz.days).forEach(function (d) { if (d > from) S.wiz.days[d] = { t: src.t, venue: src.venue, note: "" }; });
    }
    else if (act === "add") { S.wiz = { qty: {} }; S.view = "add"; }
    else if (act === "addDo") { if (addPicked(t, S.wiz.qty)) { changed(); S.view = "matrix"; } }
    else if (act === "dates") { S.wiz = { name: t.name, start: t.start, end: t.end }; S.view = "dates"; }
    else if (act === "datesDo") datesDo(t);
    else if (act === "delCol") {
      var col = t.cols.filter(function (c) { return c.id === +id; })[0], n = Object.keys(col.cells).length;
      if (n && !root.confirm("Remove " + col.label + " and its " + plural(n, "box", "boxes") + "?")) return;
      t.cols = t.cols.filter(function (c) { return c.id !== +id; }); changed();
    }
    else if (act === "delTrack") {
      if (!root.confirm("Remove the schedule “" + t.name + "”, with its days and boxes?")) return;
      S.plan.tracks = S.plan.tracks.filter(function (x) { return x.id !== t.id; });
      S.trackId = 0; S.view = S.plan.tracks.length ? "matrix" : "empty"; changed();
    }
    else if (act === "rateAdd") {
      S.plan.rates.push({ id: S.plan.nextId++, kind: id, name: id === "crew" ? "New role" : "New vehicle", active: true, labourId: 0,
        prices: { standard: null, travel: null, day_off: null, tour: null } }); changed();
    }
    else if (act === "ratesPull") {
      var took = 0;
      S.plan.rates.forEach(function (r) { var it = labourItem(r.labourId); if (it) { useItem(r, it); took++; } });
      S.msg = took ? "Prices taken from HireHop's Labour management for " + plural(took, "row", "rows") + "." : "No row has a HireHop labour item chosen yet.";
      changed();
    }
    else if (act === "checkRun") return runCheck();
    else if (act === "report") S.report = pageReport().join("\n");
    render();
  }
  function wizNext() {
    var w = S.wiz;
    if (w.step === 1) {
      var box = el.querySelector("textarea[data-w=paste]"), read = null;
      if (box) w.paste = box.value;
      if (!w.name.trim()) { S.msg = "Give the schedule a name."; return; }
      if (String(w.paste || "").trim()) {
        read = parseSchedule(w.paste, new Date().toISOString().slice(0, 10));
        if (!read.days.length) { S.msg = "No dates could be read from the pasted text. Each line needs a date, such as 3 Feb or 03/02/27."; return; }
        var first = read.days[0].date, lastDay = read.days[read.days.length - 1].date;
        w.start = isIso(w.start) && w.start < first ? w.start : first;
        w.end = isIso(w.end) && w.end > lastDay ? w.end : lastDay;
        w.days = {};
        read.days.forEach(function (x) { w.days[x.date] = { t: x.t, venue: x.venue, note: x.note }; });
      }
      var days = dateRange(w.start, w.end);
      if (!days.length) { S.msg = "Choose a first and last day, in that order."; return; }
      if (days.length > CFG.maxDays) { S.msg = "A schedule runs for at most " + CFG.maxDays + " days."; return; }
      var kept = {};
      days.forEach(function (d) { kept[d] = w.days[d] || { t: read ? "other" : "show", venue: "", note: "" }; });
      w.days = kept; w.step = 2;
      S.msg = !read ? "" : "Read " + plural(read.days.length, "day", "days") + " from the pasted text, " + dayLabel(w.start) + " to " + dayLabel(w.end) + " " + w.end.slice(0, 4) +
        (days.length > read.days.length ? ". " + plural(days.length - read.days.length, "day", "days") + " in between had no line and are marked Other" : "") +
        (read.skipped ? ". " + plural(read.skipped, "line", "lines") + " had no date and were left out" : "") + ". Check each day below.";
      w.paste = "";
    } else if (w.step === 2) w.step = 3;
    else {
      var t = { id: S.plan.nextId++, name: w.name.trim(), start: w.start, end: w.end, days: w.days, cols: [] };
      if (!addPicked(t, w.qty)) return;
      S.plan.tracks.push(t); S.trackId = t.id; S.view = "matrix"; changed();
    }
  }
  function addPicked(t, qty) {
    var want = Object.keys(qty).reduce(function (n, k) { return n + (qty[k] || 0); }, 0);
    if (columnCount(S.plan) + want > CFG.maxColumns) { S.msg = "At most " + CFG.maxColumns + " crew and vehicle columns in all."; return false; }
    Object.keys(qty).forEach(function (k) {
      if (!(qty[k] > 0)) return;
      if (k.charAt(0) !== "L") { addColumns(S.plan, t, +k, qty[k]); return; }
      var item = labourItem(+k.slice(1));
      if (item) addColumns(S.plan, t, rateForItem(item).id, qty[k]);
    });
    S.msg = ""; return true;
  }
  function datesDo(t) {
    var w = S.wiz, days = dateRange(w.start, w.end);
    if (!w.name.trim()) { S.msg = "Give the schedule a name."; return; }
    if (!days.length) { S.msg = "Choose a first and last day, in that order."; return; }
    if (days.length > CFG.maxDays) { S.msg = "A schedule runs for at most " + CFG.maxDays + " days."; return; }
    var loss = rangeLoss(t, w.start, w.end);
    if (loss.days && !root.confirm("This removes " + plural(loss.days, "day", "days") + (loss.boxes ? " and " + plural(loss.boxes, "filled box", "filled boxes") : "") + ". Go ahead?")) return;
    t.name = w.name.trim(); setRange(t, w.start, w.end);
    S.msg = ""; S.view = "matrix"; changed();
  }
  function onChange(ev) {
    var i = ev.target, w = S.wiz, row = i.closest("tr[data-d]"), d = row && row.getAttribute("data-d");
    if (i.hasAttribute("data-w")) {                                   // the wizard and the dates form
      var k = i.getAttribute("data-w");
      if (d) w.days[d][k] = i.value; else w[k] = i.value;
      return;
    }
    if (i.hasAttribute("data-q")) { w.qty[i.getAttribute("data-q")] = Math.max(0, Math.min(50, parseInt(i.value, 10) || 0)); return; }
    if (i.hasAttribute("data-f") && d) {                              // a day on the matrix
      var f = i.getAttribute("data-f");
      track().days[d][f] = i.value; changed();
      if (f === "t") render(); else if (S.mode === "hirehop") refreshHead();
      return;
    }
    if (i.hasAttribute("data-s")) {                                   // the supplying list screen
      if (i.getAttribute("data-s") === "reprice") S.sync.reprice = i.checked; else S.sync.remove[i.getAttribute("data-k")] = i.checked;
      render(); return;
    }
    if (i.hasAttribute("data-r")) {                                   // the rates grid
      var rate = rateOf(S.plan, +i.getAttribute("data-r")), p = i.getAttribute("data-p");
      if (p === "active") rate.active = i.checked;
      else if (p === "labourId") {
        var item = labourItem(parseInt(i.value, 10) || 0);
        if (item) useItem(rate, item); else rate.labourId = Math.max(0, parseInt(i.value, 10) || 0);
        changed(); render(); return;
      }
      else if (p === "name") { if (i.value.trim()) rate.name = i.value.trim(); }
      else {
        var v = parseMoney(i.value);
        if (v === undefined) { S.msg = "“" + i.value + "” is not a price. Use pounds, such as 450 or 237.50, or leave it blank."; render(); return; }
        rate.prices[p] = v;
      }
      changed(); if (S.mode === "hirehop") refreshHead();
    }
  }
  function refreshHead() { var h = el.querySelector(".tpxs-head"); if (h) h.outerHTML = header(); }

  // Painting: press on a box, drag to another, let go. Pressing a box that already holds the tool empties.
  function cellAt(node) {
    var td = node.closest && node.closest("td.tpxs-c");
    return td ? { col: +td.getAttribute("data-c"), day: td.parentNode.getAttribute("data-d") } : null;
  }
  function onDown(ev) {
    var at = cellAt(ev.target), t = at && track();
    if (!at || ev.button !== 0) return;
    var col = t.cols.filter(function (c) { return c.id === at.col; })[0];
    S.drag = { a: at, b: at, tool: S.tool !== "clear" && col.cells[at.day] === S.tool ? "clear" : S.tool };
    ev.preventDefault(); markDrag();
  }
  function onOver(ev) { var at = S && S.drag && cellAt(ev.target); if (at) { S.drag.b = at; markDrag(); } }
  function dragBox(t) {
    var ids = t.cols.map(function (c) { return c.id; }), g = S.drag;
    var crewFirst = t.cols.filter(function (c) { return rateOf(S.plan, c.rate).kind === "crew"; }).concat(t.cols.filter(function (c) { return rateOf(S.plan, c.rate).kind !== "crew"; }));
    ids = crewFirst.map(function (c) { return c.id; });
    var i1 = ids.indexOf(g.a.col), i2 = ids.indexOf(g.b.col);
    return { cols: crewFirst.slice(Math.min(i1, i2), Math.max(i1, i2) + 1), from: g.a.day < g.b.day ? g.a.day : g.b.day, to: g.a.day < g.b.day ? g.b.day : g.a.day };
  }
  function markDrag() {
    var box = dragBox(track()), ids = box.cols.map(function (c) { return c.id; });
    Array.prototype.forEach.call(el.querySelectorAll("td.tpxs-c"), function (td) {
      var d = td.parentNode.getAttribute("data-d");
      td.classList.toggle("tpxs-drag", ids.indexOf(+td.getAttribute("data-c")) !== -1 && d >= box.from && d <= box.to);
    });
  }
  function onUp() {
    if (!S || !S.drag) return;
    var t = track(), box = dragBox(t), tool = S.drag.tool, n = 0;
    S.drag = null;
    box.cols.forEach(function (c) {
      var isCrew = rateOf(S.plan, c.rate).kind === "crew";
      if (tool !== "clear" && tool !== "on" && isCrew) return;       // load, drive, tip and held are what only a vehicle does
      dateRange(box.from, box.to).forEach(function (d) {
        if (tool === "clear") { if (c.cells[d]) { delete c.cells[d]; n++; } }
        else if (c.cells[d] !== tool) { c.cells[d] = tool; n++; }
      });
    });
    if (n) changed();
    render();
  }

  // ------------------------------------------------------------------- look
  var CSS = [
    ".tpxs{position:fixed;inset:0;z-index:9000;background:#fff;color:#222;font:13px/1.35 Arial,Helvetica,sans-serif;display:flex;flex-direction:column}",
    ".tpxs *{box-sizing:border-box}",
    ".tpxs button,.tpxs select,.tpxs input{font:inherit;color:inherit}",
    ".tpxs-own button{border:1px solid #bbb;background:#f4f4f4;border-radius:3px;padding:4px 10px;cursor:pointer}",
    ".tpxs-own button:hover{background:#e8e8e8}.tpxs button:disabled{opacity:.5;cursor:default}",
    ".tpxs-own button.tpxs-primary{background:#333;border-color:#333;color:#fff}",
    ".tpxs-head{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid #ccc;background:#f7f7f7;flex-wrap:wrap}",
    ".tpxs-tabs{display:flex;gap:4px;margin-left:12px;flex-wrap:wrap}",
    ".tpxs-own button.tpxs-sel{background:#333;border-color:#333;color:#fff}",
    ".tpxs-grow{flex:1}.tpxs-dim{color:#666}.tpxs-kept{color:#666}.tpxs-kept.tpxs-warn{color:#a15c00;font-weight:bold}",
    ".tpxs-msg{background:#fff4d6;border-bottom:1px solid #e0c36a;padding:6px 12px}",
    ".tpxs-body{flex:1;overflow:auto;padding:10px 12px}",
    ".tpxs-pad{max-width:860px}.tpxs h3{margin:14px 0 6px;font-size:15px}",
    ".tpxs-form label{display:block;margin:8px 0}.tpxs-form label input{margin-left:8px}",
    ".tpxs-btns{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap}",
    ".tpxs-tools{display:flex;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap}",
    ".tpxs-scroll{overflow:auto;max-height:62vh;border:1px solid #ccc}",
    ".tpxs table{border-collapse:collapse}",
    ".tpxs-m th,.tpxs-m td{border:1px solid #ddd;padding:2px 5px;white-space:nowrap}",
    ".tpxs-m thead th{background:#f2f2f2;position:sticky;top:0;z-index:2;vertical-align:bottom}",
    ".tpxs-m thead tr:nth-child(2) th{top:22px}",
    ".tpxs-m th.tpxs-grp{height:22px;text-align:center}",
    ".tpxs-m th.tpxs-col{width:34px;min-width:34px;padding:3px 1px;text-align:center}",
    ".tpxs-m th.tpxs-col div{height:190px;display:flex;justify-content:center}",
    ".tpxs-m th.tpxs-col span{writing-mode:vertical-rl;transform:rotate(180deg);font-weight:normal;white-space:normal;max-height:190px;line-height:1.15;text-align:left;overflow:hidden}",
    ".tpxs button.tpxs-x{border:0;background:none;padding:0 3px;color:#999}.tpxs button.tpxs-x:hover{color:#b00;background:none}",
    ".tpxs-m td input[type=text]{border:1px solid transparent;background:transparent;width:150px;padding:2px 3px}",
    // Venue and Note are wide enough to read a venue and town; the crew boxes stay next to them, not at the far edge.
    ".tpxs-m td.tpxs-wide input[type=text]{width:300px}.tpxs-m td.tpxs-wide+td.tpxs-wide input[type=text]{width:230px}",
    ".tpxs-m td input[type=text]:hover,.tpxs-m td input[type=text]:focus{border-color:#bbb;background:#fff}",
    ".tpxs-m td select{border:1px solid transparent;background:transparent;padding:1px}",
    ".tpxs-m tr.tpxs-we td.tpxs-day{background:#f3f3f3}",
    ".tpxs-m td.tpxs-c{width:34px;min-width:34px;height:24px;text-align:center;cursor:cell;user-select:none;font-size:11px}",
    ".tpxs-m td.tpxs-on{background:#cfe8cf;color:#1d5a1d}.tpxs-m td.tpxs-travel{background:#cfe0f5;color:#1d4a80}.tpxs-m td.tpxs-off{background:#e2e2e2;color:#555}",
    ".tpxs-m td.tpxs-v-on{background:#cfe8cf;color:#1d5a1d}.tpxs-m td.tpxs-v-load,.tpxs-m td.tpxs-v-tip{background:#cfe0f5;color:#1d4a80}",
    ".tpxs-m td.tpxs-v-drive{background:#fbe3b5;color:#7a4a00}.tpxs-m td.tpxs-v-held{background:#e2e2e2;color:#555}",
    ".tpxs-m td.tpxs-drag{outline:2px solid #333;outline-offset:-2px}",
    ".tpxs-m tfoot td{background:#f7f7f7;text-align:center;font-size:11px;position:sticky;bottom:0}.tpxs-m tfoot tr:first-child td{bottom:21px}",
    ".tpxs-m tfoot td:first-child{text-align:right;font-size:13px}",
    ".tpxs-lines th,.tpxs-lines td{border-bottom:1px solid #ddd;padding:4px 10px 4px 0;text-align:left}",
    ".tpxs-lines .tpxs-n{text-align:right}.tpxs-lines tfoot td{font-weight:bold}",
    ".tpxs-lines input[type=text]{width:80px;padding:2px 4px;border:1px solid #bbb}.tpxs-lines input[data-p=name]{width:240px}.tpxs-lines input[type=number]{width:64px}",
    ".tpxs-report{width:100%;height:240px;font:12px/1.4 monospace}",
    ".tpxs-paste{width:100%;max-width:760px;height:180px;font:inherit;padding:5px;border:1px solid #bbb}",
    ".tpxs-pick td{padding-top:2px;padding-bottom:2px}.tpxs input[data-find]{width:260px;padding:3px 5px;border:1px solid #bbb}",
    ".tpxs-ov td.tpxs-o{width:30px;min-width:30px;height:24px;text-align:center;font-size:11px}.tpxs-ov td.tpxs-out{background:#f1f1f1}",
    ".tpxs-ov td.tpxs-on{background:#cfe8cf;color:#1d5a1d}.tpxs-ov td.tpxs-travel{background:#cfe0f5;color:#1d4a80}.tpxs-ov td.tpxs-off{background:#e2e2e2;color:#555}",
    ".tpxs-ov th.tpxs-grp{border-left:2px solid #999}.tpxs-ov thead tr:nth-child(2) th{top:26px}",
    ".tpxs button.tpxs-link{border:0;background:none;padding:0;font-weight:bold;text-decoration:underline;cursor:pointer;color:inherit}",
    ".tpxs-step{padding:6px 10px;margin-bottom:8px;border:1px solid #e0c36a;background:#fff4d6}",
    ".tpxs-wide{max-width:1100px}.tpxs-lines select{padding:2px;border:1px solid #bbb;max-width:260px}.tpxs-lines input[data-p=labourId]{width:90px}",
    ".tpxs-lines tr.tpxs-a-same td{color:#777}.tpxs-log{margin:8px 0;padding-left:18px}.tpxs-good{color:#1d5a1d}.tpxs-bad{color:#a00000}",
    ".tpxs.tpxs-dlg{position:static;inset:auto;z-index:auto;background:none;color:inherit;font:inherit;padding:0;overflow:hidden}",
    ".tpxs-dlg .tpxs-t{display:none}.tpxs-dlg .tpxs-tabs{margin-left:0}",
    ".tpxs-dlg .tpxs-head{background:none;border-bottom:1px solid #ccc;padding:6px 8px}",
    ".tpxs-dlg button{padding:4px 10px;cursor:pointer;font-weight:normal}.tpxs-dlg .tpxs-btns button{padding:6px 16px}",
    ".tpxs-dlg .tpxs-m thead th,.tpxs-dlg .tpxs-lines thead th{font-weight:normal}.tpxs-dlg .tpxs-lines thead th{padding:4px 10px 4px 6px}",
    ".tpxs-dlg .tpxs-scroll{max-height:none}.tpxs-dlg .tpxs-body{padding:8px}",
    "#tpxs_open{position:fixed;left:12px;bottom:12px;z-index:800}"
  ].join("\n");

  // ------------------------------------------------------------------- install
  // On a job page the button sits in the supplying list's own bar, after Menu. Anywhere
  // else (a project page, the demo, or a job page whose list never appears) it floats bottom left.
  function install() {
    var ctx = pageContext(), tries = 0;
    if (!ctx) return;
    function floating() {
      if (doc.getElementById("tpxs_open") || doc.getElementById("tpxs_btn")) return;
      var b = doc.createElement("button");
      b.id = "tpxs_open"; b.type = "button"; b.className = "ui-button ui-widget ui-state-default ui-corner-all"; b.textContent = "Logistics Schedule";
      b.addEventListener("click", function () { if (!el) open(); });
      doc.body.appendChild(b);
    }
    function inBar() {
      var $ = root.jQuery, inst = itemsWidget();
      if (doc.getElementById("tpxs_btn")) return true;
      if (!inst || !inst.button_bar || !inst.button_bar.length) return false;
      var b = $("<button>", { id: "tpxs_btn", type: "button", style: "min-width:190px; margin:0 0.5em;" }).appendTo(inst.button_bar);
      if (b.button) b.button({ icon: "ui-icon-calendar", label: "Logistics Schedule" }); else b.text("Logistics Schedule");
      b.on("click", function () { if (!el) open(); return false; });
      return true;
    }
    if (ctx.type !== "job" || root.TPX_SCHEDULE_FAKE || !root.jQuery) return floating();
    // HireHop builds the supplying list when its tab is first opened, so keep looking.
    (function look() {
      if (inBar()) {
        var f = doc.getElementById("tpxs_open"); if (f) f.parentNode.removeChild(f);
        // One read of the job for the kept plan (only when this browser keeps plans in HireHop), then a local check every few seconds.
        var ready = storeMode() === "hirehop" ? readRecord(ctx).then(function (rec) { KEPT.text = fieldValue(rec, CFG.field); }).catch(function () {}) : Promise.resolve();
        ready.then(function () { markButton(); setInterval(markButton, 4000); });
        return;
      }
      tries++;
      setTimeout(look, tries < 20 ? 500 : 1500);
    })();
  }
  root.TPX_SCHEDULE = { version: CFG.version, calc: CALC, open: open };
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", install); else install();

})(typeof window !== "undefined" ? window : globalThis);
