# G&S Counter — engineering notes

For whoever works on this next, including an AI agent. The README covers deploying it; this covers how it works and where the traps are.

## Shape of it

A single static page, no build step, no framework, no package.json. Three script files load in order:

```
supabase-js (CDN)  →  config.js  →  backend.js  →  index.html's inline <script>
```

| File | Owns |
|---|---|
| `config.js` | Supabase credentials, studio list. The only file that differs between environments. |
| `backend.js` | Data layer, auth gate. Talks to Postgres. Knows nothing about the UI. |
| `index.html` | All UI and business logic, in one inline script. Knows nothing about Supabase. |
| `schema.sql` | Tables, allow list, RLS policies, realtime. Idempotent — safe to re-run. |

That separation is deliberate: the app was originally built on a different backend and ported by replacing `backend.js` alone. Keep it that way. If you find yourself importing `supabase` inside `index.html`, stop and add a method to the data layer instead.

### The data-layer interface

`backend.js` exposes exactly one global the app uses:

```js
const db        = await claude.use("db");         // Firestore-shaped document store
const user      = await claude.use("user");       // who's signed in
const downloads = await claude.use("downloads");  // save a file
```

The name is a leftover from where this app started, and it's load-bearing — `index.html` calls it in several places. Renaming it means touching both files; there's no other reason to.

`claude.use()` does not resolve until a steward is signed in and on the allow list. That's the whole access gate: the app's `boot()` awaits it, so no UI beyond the sign-in screen renders for anyone who isn't allowed in.

**`db` methods** (a deliberate subset of the Firestore API):

```js
db.collection("items").onSnapshot(cb, errCb)   // live, returns unsubscribe
db.collection("items").add({...})              // → {id}
db.collection("sales").doc().set({...})         // insert with a client-made uuid
db.doc("items/" + id).update({...})            // partial update
```

`orderBy()` and `limit()` exist but are no-ops — ordering and limits are fixed per table in `backend.js`'s `QUERY` map (items by sku then ID ascending, fetched in pages of 500; sales by time descending, 500; movements by time descending, 100). The app calls them for historical reasons. If you need the sales book to go past 500 rows, raise it there, not in the app.

There is no `delete`. Items are archived (`archived: true`) and sales are voided (`voided: true`). Nothing is ever removed, which is what makes the sales book trustworthy at BAS time.

## Data model

Three tables. The app speaks camelCase documents; Postgres uses snake_case columns. The translation lives in `MAPS` at the top of `backend.js` and nowhere else.

| App field | Column | Notes |
|---|---|---|
| `createdAt` / `at` | `created_ms` / `at_ms` | `Date.now()` integers, not timestamps — the app sorts and formats them directly |
| `lowAt` | `low_at` | low-stock alert threshold |
| `customerName` | `customer_name` | |
| `scientificName` | `scientific_name` | Exact taxon on plant items; also retained in new sale line snapshots |
| `plantSize` | `plant_size` | Stable format IDs `tubestock` / `14cm` for the new picker |
| `itemCount` | `item_count` | |
| `stewardId` | `steward_id` | auth uid |
| `netUnits` | `net_units` | |

**Adding a field is a four-line change:** column in `schema.sql`, entry in the relevant `MAPS` block, add it to `NUMERIC` if it's a number, then use it in `index.html`. Miss the `MAPS` entry and the field silently vanishes on write — `toRow()` drops anything it doesn't recognise. That silence is the single most likely way to lose data here.

### Stock

Stock is a JSONB column on `items`, keyed by studio id:

```json
{ "mont-albert": 12, "hawthorn": 3 }
```

A missing key means *not tracked at this studio* (`onHand()` returns `null`), which is different from zero and renders as "—". An item with no key still sells; a stocktake is what starts tracking it.

Stock changes now go through the atomic coordinator described in
[ATOMIC-INVENTORY.md](ATOMIC-INVENTORY.md). Sales and their known-stock effects
commit together; receiving uses server deltas and counts use compare-and-set
snapshots. Direct stock patching is refused by the data layer and SQL grants.
The same row locks protect held web reservations. Deploy the migration and both
Counter assets together before enabling web sales.

### Tag numbers

`nextNumber()` returns max existing number + 1, zero-padded to three. It reads `S.usedNumbers`, which is built from **all** item rows including archived ones, so retiring an item doesn't free its number and old handwritten tags can't collide with new stock. A unique partial index on `items.sku` is the backstop.

## Auth

**Launch configuration:** `REQUIRE_SIGN_IN: false` with `PUBLIC_ACCESS_UNTIL: "2026-10-20T13:00:00Z"`. The approved public read/write window ends at midnight after October 20 in Melbourne. The launch migration gives `anon` and `authenticated` access until that timestamp, while retaining the existing steward policies. The page reloads at expiry and falls back to steward sign-in. The Apps Script worker described in `mailer/README.md` sends sign-in links.

Magic link (Supabase OTP), then an allow-list check against the `stewards` table. Two layers, and both matter:

1. **The gate in `backend.js`** — cosmetic. It stops the UI rendering.
2. **RLS in `schema.sql`** — real. Every policy on every table calls `is_steward()`, which matches the JWT's email against `stewards`. A `security definer` function, so it reads the table regardless of the caller's own policies.

This is why the anon key is safe in a public repo. Without a session whose email is in `stewards`, every query returns zero rows and every write is refused. If you ever add a table, **add its policies in the same migration** — RLS defaults to deny-all once enabled, but a table created without `enable row level security` is wide open to anyone with the anon key.

`role` is `steward` or `admin`. Both roles keep the existing sale and stock
permissions. `item_costs` is separate: RLS requires an authenticated admin, and
the adapter also gates reads, writes and its dedicated realtime channel.
`canEdit()`/`isOwner()` require a real authenticated admin rather than open mode.
The invoker `is_admin()` helper reads the existing steward SELECT policy, avoiding
a new security-definer endpoint.

Costs map `unitCost`, `updatedAt`, `updatedBy` to `unit_cost`, `updated_ms`,
`updated_by`. `db.setItemCost(itemId, unitCost)` validates a nonnegative two-decimal
number and upserts by existing item ID, returning a verified row. Writes never
touch item metadata, sales, stock or cost snapshots. The single current cost
deliberately revalues past estimated margins. Keyset pagination ends only on an
empty page, so a smaller Data API cap cannot silently omit costs.

Every cost fetch/save rechecks the current steward role; auth refresh and a
returning visible tab recheck it too. Downgrade/sign-out clears private caches,
draft inputs and report costs, removes the cost channel, and invalidates pending
responses. An already delivered value cannot be recalled from a previously
authorised admin; RLS rejects later unauthorised requests. No private costs are
stored in localStorage or sent through the ordinary report request. Reports must
explicitly request `includeCosts:true`, which is refused for other roles.

## Realtime

Each table has a Supabase channel; changes trigger a **full refetch** of that table. Item events are debounced for 100ms to combine bulk catalogue imports. Items load in ordered pages of 500 to avoid the Data API row cap; a failed page keeps the previous complete snapshot. Newer refreshes supersede older ones. Sales still load the latest 500 rows.

`safeRender()` in `index.html` guards against live updates wiping a steward's half-typed input: while someone is on the name, contact, payment or stocktake screen, incoming data updates the header only, not the form. Any new screen with text inputs needs adding to that check.

## Testing

```bash
cd test && npm install && node counter.test.js && node gate.test.js
```

`counter.test.js` runs the app in jsdom against a stub Supabase that enforces the behaviour the real one does — filtered updates, unique constraints, duplicate keys — and walks a full shift: add item, sale by tag number, payment, stocktake, receiving, per-studio isolation, void-restores-stock, CSV. `gate.test.js` checks the three sign-in states.

The stub matters. The one real bug found during the port (stock updates sent without their row filter) only surfaced because the stub refuses an unfiltered `update()`, the way Postgres would with RLS. **If you loosen the stub to make a test pass, you've broken the test, not fixed the code.**

## Known limits

- **Square is not connected.** Recording a sale as Square records the fact; the reader takes the payment separately. Reconcile monthly against Square's own report. Connecting it properly needs a server-side OAuth flow, which this architecture has nowhere to put.
- **Item metadata remains last writer wins.** Stock and sale/void operations use the atomic coordinator; stale counts fail instead of overwriting later activity.
- **Sales book caps at 500 rows, movements at 100.** Raise in `QUERY`.
- **Customer contacts are readable by allowlisted stewards.** Name, phone, email sit in `sales`. Narrowing that is an RLS policy on `sales`, not a UI change.
- **Receipts are `mailto:`, not sent mail.** `openReceipt()` builds a plain-text receipt and clicks a hidden anchor, so the iPad's Mail app opens with it written out and the steward presses send. It goes from whichever account that device uses, and nothing is recorded about whether it was actually sent. Automated sending from `hello@gardenerandson.com` needs a Supabase Edge Function plus an email provider (Resend, Postmark) with SPF and DKIM on the domain — a server-side API key, so it cannot live in this static page. Worth doing once the counter is bedded in; not worth blocking a first day on.
- **Closing a studio** means moving it from `STUDIOS` to `PAST_STUDIOS` in
  `config.js`, never deleting it: `studioName()` reads both, so historical rows
  keep their name. With one studio left the picker is skipped, the device is set
  automatically, and a device still holding a closed studio moves itself across
  on next load.
- **Studio ids are permanent.** They're stored on every sale and as stock keys. Renaming `mont-albert` orphans history. Change the display `name` freely; never the `id`.
- **Deleting a steward** from the allow list revokes access on their next request, but their existing session's JWT stays valid until it expires (an hour by default).

## Common changes

**Add a studio** — add to `STUDIOS` in `config.js`. Nothing else; stock keys and sale rows are created on demand.

**Add a payment method** — add to `METHODS` in `index.html`. The id is stored raw on the sale, so pick it once and keep it.

**Change the brand** — the palette and type live in `:root` custom properties at the top of `index.html`, mirroring the G&S design standard. Dark mode is defined twice, under `prefers-color-scheme` and under `[data-theme="dark"]`; change both.

**Change the receipt wording** — `receiptText()` in `index.html`. It's plain text at a fixed 42-column width; `row(left, right)` handles the alignment.

**Push Notion the daily totals** — `sales` is queryable by `day`; sum `total` where `voided = false`. No code here does it yet.

## Who recorded what

Each sale stores `steward_id` (the auth uuid) and `steward_email`. The page
shows the email, shortened to a first name for `@gardenerandson.com`
addresses and left in full otherwise, so an unexpected sender is visible
rather than quietly prettified. The header names whoever the device is
signed in as, so nobody records a shift under someone else's login.

Attribution only works while `REQUIRE_SIGN_IN` is true. Sales recorded in
open mode carry no steward at all and the book says so plainly rather than
guessing. The three sales from October and early November are in that state
and cannot be attributed after the fact.

Shared logins defeat this. `hello@` and `montalbert@` exist for the studio
devices, but a sale recorded under either tells you the till, not the person.

## The day strip

Under the sale flow's first step sit the three things a steward does on a quiet
day: count who came in, note what was asked for, sign someone up to the
newsletter. It lives there rather than behind a nav tab so it is one tap from
opening the app, and below the name field so a sale is never slowed down.

`visits` holds one row per tap, not a running total. Two iPads incrementing a
shared count would be last-writer-wins and would lose taps; rows cannot
collide. Undo deletes the newest row for that studio and day.

`notes` carry a `kind` of `note` or `request` and a `done` flag. Open requests
surface as a count on the front page button so a follow-up is not forgotten.

Newsletter sign-ups set `newsletter`, `newsletter_at` and `source` on the
`customers` row rather than living in a list of their own, so somebody who
buys and subscribes is one person, not two. An existing customer is flagged
rather than duplicated, matched on email first and then on name.
`newsletter_at` is the consent timestamp.

The name step is deliberately NOT in `safeRender`'s typing guard: it restores
its value and focus on every render, and the day strip has to repaint when the
other device records something.

## Stock and items are one screen

They were two (Stock for counts, Items for names and prices) and that meant
editing a price in one place and its count in another. Now one list: number,
name, price, on hand, with `+`/`−` for quick receiving, and tapping an item
opens an editor for all of it including the count. A hand-edited count writes a
movement row the same way receiving does, so the history stays honest.

The list carries ~190 items, so it has a search box. A search in progress does
NOT freeze the list — `safeRender` repaints and restores the caret instead,
because a steward checking stock on the shop floor needs live numbers more than
they need an undisturbed text field.

## Adding something that isn't on the list

Both adders sit **above** their list, not below it: "Something not on the list"
on the sale step, "Add a new item" on Stock. Below, a steward had to scroll
past every item in the studio to reach either — mid-sale with a customer
waiting, or with a new piece in their hand. Both open themselves when a search
matches nothing, which is the moment they're wanted. `counter.test.js` and
`single-studio.test.js` assert the order and the auto-open so they can't drift
back down the page.

Its two inputs are in `safeRender`'s typing guard. A half-typed one-off item
can't be restored from state the way a search box can, so a live update from
the other device holds its repaint instead of wiping the field. The search
boxes (`#scan`, `#itemFind`) take the opposite treatment deliberately: they
repaint and put the caret back, because a steward checking stock needs live
numbers more than an undisturbed field.

## Width

`.wrap` is a 640px reading column; `renderChrome` adds `.wide` (1180px) on the
Stock and Sales screens, which are tables rather than prose. Item rows are a
grid: stacked on a phone, five aligned columns from 820px up, with the name
column allowed to wrap rather than clip so a long botanical name stays readable.
The narrow layout spans the price row across both left columns deliberately —
otherwise it widens the number column and pushes the name away from its number.

## How the site is published

Pages **serves the `gh-pages` branch**, not an Actions artifact. The workflow
runs the tests, assembles `_site`, and force-pushes it to `gh-pages` as a
one-commit snapshot. The branch is output, never edited by hand; the history
lives on `main`.

It was an artifact deploy until 5 Dec 2026, when `actions/deploy-pages` failed
five times in a row on GitHub's side: a valid 26 KB artifact uploaded and
accepted, the deployment created, then `waiting → queued → in_progress →
failure` in 32 seconds with no error text ("Deployment failed, try again
later"). The workflow was byte-identical to the one that had succeeded two days
earlier, so nothing in this repo caused it. Switching Source to **Deploy from a
branch → `gh-pages` / root** published the same files in 16 seconds.

If Source is ever switched back to GitHub Actions, restore the
`configure-pages` / `upload-pages-artifact` / `deploy-pages` steps in the same
commit. Otherwise the workflow keeps pushing a branch nobody serves, every run
goes green, and the site silently stops updating.

### If a deploy fails

A branch deploy either pushes or it doesn't, so read the workflow log first.

**Do not use "Re-run failed jobs"** on a run from the artifact era. That re-ran
the build as well, uploading a second artifact named `github-pages` into the
same run, so the next attempt failed differently: "Multiple artifacts named
github-pages … Artifact count is 2." Push a commit (an empty one is fine) so a
clean run starts instead:

```bash
git commit --allow-empty -m "Redeploy" && git push
```

A deploy that succeeded but seems to have changed nothing is usually a cached
`index.html` in the browser. Hard-refresh before investigating.

## Online plant carts

The private paid-preorder list reads both historical `plant_online_orders` and
new `plant_cart_orders` snapshots, filtered to paid live payments, merged by
payment date and capped at 100 orders. Cart `line_items` retain snake_case
immutable line snapshots inside the `lineItems` document field. They are
read-only in Counter and never create in-studio sales or physical stock.
Refresh fetches both tables; failure of either keeps existing visible records
and shows an error independently of the other table.
