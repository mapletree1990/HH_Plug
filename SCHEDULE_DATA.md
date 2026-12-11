# Logistics Schedule: reading it from HireHop

For a project that builds quotes and needs the tour schedule a job holds: the day-by-day plan, and the
crew and transport lines it put on the job. Everything here is read only.

## Where the data is

| What | Call | Where in the answer |
|---|---|---|
| The plan: days, venues, who is on each day | `GET https://myhirehop.com/api/job_data.php?job=JOB&token=TOKEN` | `CUSTOM_FIELDS.tpx_schedule.value`, a JSON text (format below) |
| The priced lines the plan put on the job | `GET https://myhirehop.com/frames/items_to_supply_list.php?job=JOB&token=TOKEN` | Each entry of `items` whose `CUSTOM_FIELDS.tpx_sched_key` is set |
| Transport load and tip details | Same supplying-list call | On a transport line: `CUSTOM_FIELDS.tpx_load_tip` (JSON), `tpx_load` and `tpx_tip` (ready-made text) |

Notes on the calls:

- A job with no schedule has no `tpx_schedule` field, or an empty one. Treat both as "no schedule".
- A custom field arrives as `{ "value": ..., "type": ... }`. Some HireHop answers give `CUSTOM_FIELDS` as a JSON
  text instead of an object; parse it first if so.
- From inside a signed-in HireHop page (a plugin or a document), the same paths work without a token.
- HireHop allows 60 calls a minute and 3 a second per token. Read each job once and keep the answer.
- Never write to `tpx_schedule` or `tpx_sched_key`. The plugin is the only thing that saves them.

## The plan format (`tpx_schedule`, version 1)

```json
{
  "v": 1, "rev": 3, "savedAt": "2026-12-11T15:00:00.000Z", "savedBy": "A User", "nextId": 11,
  "rates": [
    {"id": 1, "kind": "crew", "name": "Audio Crew Chief", "active": true, "labourId": 0, "prices": {"standard": 30000, "travel": 15000, "day_off": null, "tour": null}},
    {"id": 3, "kind": "crew", "name": "Audio Technician", "active": true, "labourId": 0, "prices": {"standard": 20000, "travel": 10000, "day_off": null, "tour": null}},
    {"id": 4, "kind": "vehicle", "name": "Artic", "active": true, "labourId": 0, "prices": {"standard": null, "travel": null, "day_off": null, "tour": 100000}}
  ],
  "tracks": [
    { "id": 6, "name": "Main tour", "start": "2027-03-07", "end": "2027-03-10",
      "days": [
        ["travel", "", "Travel to Glasgow"],
        ["show", "Barrowland Ballroom, Glasgow", "Show 1"],
        ["show", "O2 City Hall, Newcastle", "Show 2"],
        ["day_off", "Leeds", ""]
      ],
      "cols": [
        {"id": 7, "rate": 1, "label": "Audio Crew Chief 1", "cells": "1111"},
        {"id": 8, "rate": 3, "label": "Audio Technician 1", "cells": "1111"},
        {"id": 9, "rate": 3, "label": "Audio Technician 2", "cells": ".11"},
        {"id": 10, "rate": 4, "label": "Artic 1", "cells": "D1"}
      ] }
  ]
}
```

| Field | Meaning |
|---|---|
| `v` | Format version. Only 1 exists. Refuse anything else. |
| `rev`, `savedAt`, `savedBy` | Save count, time of the last save (UTC, ISO 8601), and who saved it |
| `rates[]` | The roles and vehicles the plan uses. `kind` is `crew` or `vehicle`. `labourId` is the HireHop labour item. |
| `rates[].prices` | Pence, taken from HireHop when the plan was last opened: `standard`, `travel` and `day_off` per crew day, `tour` once per vehicle. `null` means not charged. The priced lines on the job are the truth for money, not these. |
| `tracks[]` | One per schedule on the job (for example "Main tour" and "London extras") |
| `tracks[].start`, `.end` | First and last day, `YYYY-MM-DD`, both included |
| `tracks[].days[]` | One entry per day from `start` to `end`, in order: `[type, venue, note]` |
| day `type` | `prep`, `load_in`, `rehearsal`, `show`, `load_out`, `travel`, `day_off` or `other` |
| `tracks[].cols[]` | One per crew position or vehicle. `rate` points at `rates[].id`. `label` is the name shown, such as "Audio Technician 2". |
| `cols[].cells` | One character per day from `start`. `.` or nothing = not on. Crew: `1` = on. Vehicles: `1` on tour, `L` load, `D` drive, `T` tip, `H` held. Trailing empty days are cut off, so the text can be shorter than the number of days. |

The venue is the place only ("Barrowland Ballroom, Glasgow"). The note holds the rest ("Show 1", "Doors 19.30")
and is often internal, so leave it off anything a client sees unless asked.

## The lines on the job

Each line the plan makes is a normal HireHop labour line with:

| Field | Value |
|---|---|
| `CUSTOM_FIELDS.tpx_sched_key` | `crew:<schedule id>:<rate id>:<charge type>` or `vehicle:<schedule id>:<rate id>`. Charge type is `standard`, `travel` or `day_off`. |
| Quantity | Crew: person-days. Vehicles: how many vehicles. |
| Multiplier | Always 1. The price is per day (crew) or per tour (vehicle). Line total = price x quantity. |
| Start and end | First and last day anyone in that role is on |
| Internal memo, first line | `Logistics Schedule: <schedule name>: <how it is made up>`, for example `Logistics Schedule: Main tour: 3 people: 2 x 12 days, 1 x 6 days` |

Travel days and days off are charged at the full day price, so they are counted into the role's one `standard`
line. A line is per schedule and role, not per person.

## Code: turn the plan into plain rows

Both give the same result: for each schedule, one row per day with the date, type, venue, note, and the crew
and vehicles on that day.

JavaScript:

```js
// Turns the text held in the job custom field tpx_schedule into plain rows.
function decodeSchedule(text) {
  var plan = typeof text === "string" ? JSON.parse(text) : text;
  if (!plan || plan.v !== 1) throw new Error("Not a version 1 schedule");
  var rates = {};
  (plan.rates || []).forEach(function (r) { rates[r.id] = r; });
  var CELL = { "1": "on", L: "load", D: "drive", T: "tip", H: "held" };
  return {
    savedAt: plan.savedAt, savedBy: plan.savedBy, rev: plan.rev,
    schedules: (plan.tracks || []).map(function (t) {
      var first = Date.UTC(+t.start.slice(0, 4), +t.start.slice(5, 7) - 1, +t.start.slice(8, 10));
      var count = Math.round((Date.UTC(+t.end.slice(0, 4), +t.end.slice(5, 7) - 1, +t.end.slice(8, 10)) - first) / 86400000) + 1;
      var days = [];
      for (var i = 0; i < count; i++) {
        var d = (t.days || [])[i] || [], crew = [], vehicles = [];
        (t.cols || []).forEach(function (c) {
          var v = CELL[String(c.cells || "").charAt(i)], r = rates[c.rate] || {};
          if (!v) return;
          if (r.kind === "vehicle") vehicles.push({ label: c.label, role: r.name, state: v });
          else crew.push({ label: c.label, role: r.name });
        });
        days.push({ date: new Date(first + i * 86400000).toISOString().slice(0, 10), type: d[0] || "other", venue: d[1] || "", note: d[2] || "",
          crew: crew, vehicles: vehicles });
      }
      return { id: t.id, name: t.name, start: t.start, end: t.end, days: days };
    })
  };
}
```

Python:

```python
import json
from datetime import date, timedelta

CELL = {"1": "on", "L": "load", "D": "drive", "T": "tip", "H": "held"}

def decode_schedule(text):
    """Turns the text held in the job custom field tpx_schedule into plain rows."""
    plan = json.loads(text) if isinstance(text, str) else text
    if not plan or plan.get("v") != 1:
        raise ValueError("Not a version 1 schedule")
    rates = {r["id"]: r for r in plan.get("rates", [])}
    schedules = []
    for t in plan.get("tracks", []):
        first, last = date.fromisoformat(t["start"]), date.fromisoformat(t["end"])
        days = []
        for i in range((last - first).days + 1):
            d = (t.get("days") or [])[i] if i < len(t.get("days") or []) else []
            crew, vehicles = [], []
            for c in t.get("cols", []):
                cells = c.get("cells") or ""
                v = CELL.get(cells[i]) if i < len(cells) else None
                if not v:
                    continue
                r = rates.get(c["rate"], {})
                if r.get("kind") == "vehicle":
                    vehicles.append({"label": c["label"], "role": r.get("name"), "state": v})
                else:
                    crew.append({"label": c["label"], "role": r.get("name")})
            days.append({"date": (first + timedelta(days=i)).isoformat(),
                         "type": (d[0] if len(d) > 0 else "") or "other",
                         "venue": d[1] if len(d) > 1 else "", "note": d[2] if len(d) > 2 else "",
                         "crew": crew, "vehicles": vehicles})
        schedules.append({"id": t["id"], "name": t["name"], "start": t["start"], "end": t["end"], "days": days})
    return {"savedAt": plan.get("savedAt"), "savedBy": plan.get("savedBy"), "rev": plan.get("rev"), "schedules": schedules}
```

Result for the example above (first two days):

```json
{
  "schedules": [
    {
      "name": "Main tour",
      "days": [
        {
          "date": "2027-03-07",
          "type": "travel",
          "venue": "",
          "note": "Travel to Glasgow",
          "crew": [
            {
              "label": "Audio Crew Chief 1",
              "role": "Audio Crew Chief"
            },
            {
              "label": "Audio Technician 1",
              "role": "Audio Technician"
            }
          ],
          "vehicles": [
            {
              "label": "Artic 1",
              "role": "Artic",
              "state": "drive"
            }
          ]
        },
        {
          "date": "2027-03-08",
          "type": "show",
          "venue": "Barrowland Ballroom, Glasgow",
          "note": "Show 1",
          "crew": [
            {
              "label": "Audio Crew Chief 1",
              "role": "Audio Crew Chief"
            },
            {
              "label": "Audio Technician 1",
              "role": "Audio Technician"
            },
            {
              "label": "Audio Technician 2",
              "role": "Audio Technician"
            }
          ],
          "vehicles": [
            {
              "label": "Artic 1",
              "role": "Artic",
              "state": "on"
            }
          ]
        }
      ]
    }
  ]
}
```

## A ready-made block for a HireHop document

`quote-schedule-snippet.html` in this folder is a block to paste into a HireHop document template. It prints
one table per schedule (date, day type, venue, crew count) and nothing when the job has no schedule. It reads
the plan through the document merge field `{{job.fields.tpx_schedule.value}}`.

## Not yet proven

- That `tpx_schedule` comes back from `job_data.php` with a token. It is proven from a signed-in browser.
- The merge field name the document block uses. If the block prints nothing on a job that has a schedule,
  that name is the first thing to check.
