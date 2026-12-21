# G&S Counter

**Access:** steward sign-in, no expiry. Stewards sign in once per iPad with a emailed sign-in code (8 digits) (the email also carries a link, which only works on the device that taps it first) and stay signed in; only emails in the `stewards` table can read or write anything. The old time-bounded soft-launch policies were removed on 3 December 2026 — they had been extended five times and kept taking the counter down silently when they lapsed. Nothing expires now.

Studio sales and stock for Gardener & Son.

- Live site: https://counter.gardenerandson.com/ (DNS: CNAME `counter` -> `tinyforests.github.io`)
- Also serves at https://tinyforests.github.io/gs-counter/, which redirects once the custom domain is live
- Public source: https://github.com/tinyforests/gs-counter
- Local checkout: `/Users/tyson/Projects/gs-counter`
- Supabase project: `etusezzqkjvbyackadag` (Sydney)
- Initial steward/admin: `tyson@gardenerandson.com`

## Run locally

```sh
python3 -m http.server 8080
```

Open http://localhost:8080. Authentication redirects must be allowlisted in Supabase; local development is not configured for email login by default.

## Deploy

Push to `main`. The Pages workflow runs the supplied Counter tests, packages only `index.html`, `backend.js`, `config.js`, `plant-species.js`, `plant-picker.js`, `.nojekyll` and `CNAME`, then force-pushes that tree to the `gh-pages` branch, which Pages serves. Source, SQL and mailer files are never published.

`gh-pages` is build output — don't commit to it by hand; it is overwritten on every deploy. Pages **Source** must stay on **Deploy from a branch → `gh-pages` / root**; see [ARCHITECTURE.md](ARCHITECTURE.md#how-the-site-is-published) for why it isn't the Actions artifact deploy.

```sh
git add .
git commit -m "Describe your change"
git push
```

No framework or build step is needed. `config.js` contains a public publishable key, not a service-role credential. Outside the temporary launch window, database row-level security restricts access to allowlisted stewards. GitHub Pages itself is publicly reachable.

## Sign-in emails

A private Supabase outbox feeds a Google Apps Script worker every minute. See [mailer/README.md](mailer/README.md). Allow a minute or two for delivery. MailApp acceptance is not confirmation of inbox delivery; the previous inbox-delivery issue still needs Workspace delivery-log investigation.

To add staff, insert their lower-case email into `public.stewards` in Supabase. Never put the mailer token or a service-role key in this repo. `schema.sql` is the original counter database schema; `mailer/schema.sql` adds the email queue. Both have already been applied to the connected project. The worker credential hash is configured separately, not committed.

## Checks

```sh
cd test
npm ci --ignore-scripts
npm test
```

The jsdom exercises print observed behavior and assert key receipt and sign-in outcomes; failures exit nonzero. The mailer was separately checked against PostgreSQL/PGlite and a simulated Apps Script runtime during setup.

## Dogfood limits

- Square is recorded as a payment method; the app does not charge Square.
- Sales and stock changes use the staged atomic coordinator. See [ATOMIC-INVENTORY.md](ATOMIC-INVENTORY.md) for migration and coordinated rollout; do not deploy the frontend alone.
- Sales book reads the latest 500 rows, movements the latest 100.
- Allowlisted stewards can read customer contact details. The admin label does not implement separate database permissions.
- Signing in has been verified through a sent-email copy; arrival in the requested inbox still needs tracing.

Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing the data mapping or stock behavior. The live custom domain is `counter.gardenerandson.com`.

## Tag prices and checkout

In **Stock** and **New sale**, choose the item type before entering a price.
Check the price label and the full amount shown below the field.

| Item | What to enter | What the customer pays |
| --- | --- | --- |
| Book | Choose **Books** and enter the final price including GST | A $30 book costs $30 |
| Plant | Choose **Add a new plant** and enter the final price including GST | $4.40 for tubestock or $22 for a 14 cm pot at the standard price |
| Object, tool or general **Counter only** item | Enter the price before GST | An $80 item costs $88 including $8 GST |

For a book sold once without saving a listing, select **One-off book** in
**New sale**. To save and publish it, tick **Save it to the item list too**
and choose **Books** instead. When editing an existing item, Counter uses
the linked shop category or plant details to label the price field.

Show the full price including GST on the studio tag. If you also give the
price before GST, make the full price at least as prominent. Take the
**Total incl GST** at checkout.

The catalogue, sale lines and reservations keep their GST-inclusive values.
Counter calculates the GST component once on the final sale amount, rounded
to the nearest cent. The subtotal can differ by a cent from adding rounded
unit prices. Editing a name or count preserves the original retail price.

## Plants of Place species in Counter

Choose **Add a new plant** in **New sale** or **Stock** to search the
Plants of Place picker with all 340 production FMEG taxa.
Scientific qualifiers and subspecies are preserved. The ecological list does
not assert that a plant is on hand.

Choosing a format fills in the standard price including GST. **Tubestock is
$4.40** and **a 14 cm pot is $22**. Staff can adjust the final price before
saving. The 14 cm pots are for Auburn collection only. Tubestock can be
posted at **$13.95 including GST per order**. All 340 taxa may be
preordered online. Counter continues to record the in-studio payment method
separately. It does not charge online payments or calculate postage.

A selected plant requires a format and a price above zero. Saving it creates a
normal Counter item with a tag number and its exact scientific name/format.
Selecting that same scientific name and format again reuses the existing item
and its saved price. Stock remains untracked until staff count it. No existing
products, names, prices or stock are changed by this feature; the legacy
`Bulbine Lily 14cm` record is not silently linked to a botanical taxon.

Deploy the additive migration
`supabase/migrations/20261208205538_fmeg_plant_identity.sql` **before** the new
static page. It adds two nullable identity columns and guards active botanical
variants against duplicate entries, missing sizes and nonpositive prices.
Existing legacy items are unaffected. It does not change RLS or grant public
access. Then deploy the page and both `plant-species.js` and `plant-picker.js`;
the Pages workflow includes these assets.

To refresh the catalogue from a newly exported FMEG inventory:

```sh
node scripts/sync-fmeg-species.mjs /absolute/path/fmeg-email-species.json
```

This updates `data/fmeg-species.json` and the generated browser bundle. It never
creates database products or stock.

Stock has **All items** and **Plants** filters. Search accepts botanical names,
common names, formats and tag numbers. The item loader retrieves every page,
including archived tags, and keeps its last complete snapshot if a later page
fails.

To put the full catalogue directly in Stock, generate the data-only seed with
`node scripts/build-fmeg-plant-seed.mjs`, then review
`scripts/seed-fmeg-plants.sql`. Deploy the paginated items loader before applying
the seed: 388 existing rows plus 680 plant variants exceed the default 1,000-row
API limit. The seed adds each of the 340 taxa in both formats, with the confirmed
GST-inclusive prices and `stock: {}`. They display **not counted** until staff
enter real quantities; no opening stock or preorder stock is invented.

The seed locks item writes while allocating unused numeric tags after the
highest existing tag, including archived items. Stable UUIDs and exact botanical
name/format matching make it repeatable: existing prices, stock, names and
archived state stay untouched. An archived exact variant is skipped, not
reactivated. Common-name similarities do not link legacy products. UUID identity
collisions abort, and a before/after hash assertion aborts the transaction if any
pre-existing row changes. Keep the returned audit with the deployment record.
`npm test` runs the generated SQL against isolated PGlite to check both formats,
idempotency, legacy preservation, duplicate/archive handling and rollback guards.

The Stock screen's **Paid plant preorders** section reads the latest 100 paid
`plant_online_orders` and `plant_cart_orders` records from the companion Plants of Place backend.
It shows plant, size, quantity, the final payment total including GST, customer contact, and delivery or
Auburn collection details. Press **Refresh preorders** to fetch newer records.

### Email a customer when plants are ready

1. Open **Home → Open plant preorders** or **Stock → Paid plant preorders**.
2. Check that every plant in the collection order is ready at Auburn. The
   automatic thank-you for new payments already asks customers to wait.
3. Choose **Send collection notice**, check the name, email and order, then
   choose **Send collection email**. Cancel if any detail needs checking.
4. Counter shows the email status and checks it for one minute. Use **Refresh
   preorders** to check again. If a message needs review, ask the studio
   to check Sent mail and the delivery record before contacting the customer.

The email tells the customer the whole order is ready to collect at
140 Auburn Road, Hawthorn. Each order can receive one collection notice.
Older paid pickup orders are eligible even if their thank-you was sent by
hand. Postal orders only get the automatic thank-you. A notice leaves the
order, collection status and stock unchanged.

The companion mail migration exposes delivery state and a collection request
to signed-in stewards. The server retrieves the recipient from the paid
order. Counter has no direct write access to preorders or the mail queue.

Online plant preorder records remain separate from Counter sales and stock.
The staged atomic stock coordinator replaces cached absolute writes before the
new objects store connects to live stock; see [ATOMIC-INVENTORY.md](ATOMIC-INVENTORY.md).

## October 19 update

Customer names are required. The contact step asks for email first; phone and email remain optional. After a sale, staff can open a receipt in their mail app, copy its text, or add an email and save it onto the sale. Active sales can have a receipt opened again from the sales book. These actions prepare an email for manual sending; they do not send automatically. For the October 20 launch, sign-in is temporarily bypassed and public database access is enabled until 00:00 Wednesday 21 October 2026 (Melbourne). Both the page and database enforce this expiry automatically. Anyone can read and change sales, stock and customer contacts during this approved launch window. Receipt buttons open a draft in the device mail app; staff still press Send.

The launch policy migration is `migrations/20261019_launch_access.sql`. The original steward policies remain active underneath it. No scheduled agent or automation is required for expiry. Reload an already-open device after deployment.

## October 20 Notion integration

The customer list supplies name suggestions and contact prefill. Suggestions with an email skip the contact step; phone-only records ask for email. Sales add new customers and fill missing details. Daily takings remain in `daily_history`, separate from real sale rows. The imported history and all existing sales were assigned to Mont Albert at Tyson’s request on October 20. Historical averages may include atypical entries; review the source logs before interpreting them. The counter comparison covers days with recorded sales, not all studio opening days.

Only the schema migration is tracked under `migrations/20261020_customer_history_schema.sql`. The Notion export, data-bearing SQL and import generator are private local files under the ignored `private-import/` directory. Do not commit them or paste real contacts into tests.

Customer lookup is approved for public access until 00:00 Wednesday 21 October 2026 (Melbourne), matching the launch window. Outside that window only allowlisted stewards can read or update customer records. The history table is read-only to the app. Its studio was assigned to Mont Albert at Tyson’s request; this assignment is separate from the original Notion data.

### Square catalogue import

On 22 October 2026, 152 active products and their standard prices were imported
from the Square CSV export dated 15 April 2026. Historical stock counts were
excluded; stock starts untracked. Square's blank SKUs remain blank counter tag
numbers. Descriptions and online-sale prices are not used by the counter.

`python3 scripts/import-square.py /path/to/square.csv > import.sql` prepares a
transactional import for Supabase. Stable UUIDs derived from Square variation
tokens prevent duplicates when rerunning the same export. Existing rows, edited
prices and stock are preserved. The initial migration is
`migrations/20261022_square_products.sql`.

The fresh Square export downloaded on 22 October 2026 (filename stamped
`2026-10-21-2107`) replaces the April catalogue: 189 current products, 39 added,
five prices changed, and two April entries archived. Stock and tag numbers stay
unchanged. `scripts/import-square.py export.csv --update` updates product names
and prices while preserving stock and tag numbers. Missing products require
explicit archival, as recorded in `20261022_square_catalogue_refresh.sql`.

At Tyson's request, the latest Square export's explicit stock quantities are
assigned to Mont Albert (both Square locations combined): six tracked products,
14 units. Blank quantities remain untracked. See
`migrations/20261022_square_stock_mont_albert.sql`.

One-off inventory default: on 22 October, untracked active products were set to
one unit at Mont Albert. Explicit Square counts were retained. EVC Tee, Japanese
Hand-Forged Garden Shears and Toyo Cantilever Toolbox are repeatable products;
they retain their existing count or remain untracked pending a stocktake.

### Customer purchase history

The item-selection screen includes a Customer history panel: non-voided counter
sales show their saved date, studio, item names, quantities and actual line
prices. Each new sale already stores the buyer's name/contact details together
with immutable item-name/price snapshots and item IDs in `sales.lines`.

On 22 October 2026, 19 sourced Notion customer/item relationships for 11 customers
were added to their customer notes, with source URLs and linked visit dates.
Staff/test records were excluded. Those relationships do not reliably establish
item-level dates, quantities, payments or actual paid prices, so they are labelled
as linked items and kept out of sales totals and stock movements. Daily takings
remain separate. Original evidence and the pre-import customer-note backup are
in ignored `private-import/`; personal histories are never committed here.

## Custom domain

`CNAME` holds `counter.gardenerandson.com`, and `.github/workflows/pages.yml`
copies it into `_site`. Both are needed: the published tree is what Pages
serves, so a `CNAME` left only in the repo root is never published and the
custom domain reverts on the next deploy. If the domain stops resolving, check
that `cp CNAME _site/` is still in the workflow before touching DNS.

The main site (`tinyforests/gardenerandson`) holds `www.gardenerandson.com` on
the same GitHub account. One hostname per repo, so these don't collide.
