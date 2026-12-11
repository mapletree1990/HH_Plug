# HireHop plugins

Plugin files loaded by HireHop (Settings > Company Settings > Plugins).

- `triplex-transport-plugin.js`: Load & tip details on the Edit labour item popup.

Bump the `?v=` number on the plugin URL after every change.

## Schedule (`triplex-schedule-plugin.js`)

The crew and transport schedule . Adds a **Logistics Schedule** button
to the supplying-list bar of a HireHop job page (after Menu): days down the side, the crew and vehicles needed across
the top. **Supplying list** then shows what the plan would add, change or remove on the job and writes it when a
person presses the button.

- Each line the plugin makes carries its schedule key in the line custom field `tpx_sched_key`. A later update
  changes that line; a line a person added is never touched. A line no longer in the schedule is removed only when
  its Remove box is ticked. A price changed on the job is kept unless "Put the prices back" is ticked.
- There is no rates screen on a job: the roles and vehicles to choose from ARE HireHop's Labour management list, and
  each price is the item's price for the job's price group. Items in a transport category are charged once a tour,
  everything else by the day; a crew travel day is `travelPct` (100) % of the day price and, at full price, is counted on the same line as the
  working days; a day off likewise (`dayOffPct`, 100).
- When the supplying list is not what the schedule says, the button reads "Logistics Schedule (3 to update)" in
  HireHop's highlight colour, and the pop-up says so above the matrix. A price changed by hand on the job does not count.
- After saving each line it reloads the list and, if HireHop multiplied the price (it did once, by the job's 59-day
  charge period), corrects it once.
- New crew lines go under the job's "Labour" heading and vehicles under "Logistics" when the job has them, else at
  the top level. Each line is saved with HireHop's Multiplier at 1, so its price per day is the real day price and
  its quantity is person-days.
- How it writes (read from HireHop's `items.MAX.js`, **not yet run against HireHop**): add = `items_import.php`
  (LABOUR_ID + QTY, one line a call); edit = HireHop's own `edit_item(true)` + `save_item()` with quantity, price and
  the custom field put into the parameters it compiles; remove = `items_delete.php`. Then it reloads the list and
  checks every line's quantity and total, and says so line by line.
- The plan is kept on the job in HireHop, in the job custom field `tpx_schedule`, saved when a person presses Save
  (checked: saving one custom field leaves the rest of the job alone, and a field holds 40,000
  characters). Only the demo page keeps it in the browser.
- **Paste a tour schedule:** step 1 of a new schedule takes pasted text (an email, a spreadsheet), one day or run of
  days a line, in most UK date styles; `parseSchedule` works out the dates, venues and day types, and the person
  checks every day on step 2. Rules only, no AI: a line it cannot read a date from is left out and counted.
- Each line's internal **Labour item memo** starts with "Logistics Schedule: Main tour: 2 people × 12 days", so two
  lines for the same role from different schedules can be told apart; text a person typed in the memo stays underneath.
  The client item note is never written.
- With more than one schedule there is an **Overview** tab: every schedule side by side on one run of days, read only.
- Try it without HireHop: open `schedule-demo.html` (it has a pretend supplying list).
- Tests: `node --test tests/schedule-calc.test.js`
