# Counter Reports

Open **Reports** in Counter after refreshing the app. The report defaults to the
last 30 calendar days at the current studio. Set **From**, **To** and **Studio**,
then apply the dates. Choose all studios to include Mont Albert history.

The report combines visitor counts, recorded sales and notes for the selected
period. Summaries can be grouped by day, week or month. Search and filter the
notes list to find past observations and requests. CSV downloads support review
outside Counter. A refresh reloads the applied period; background stock updates
do not discard report filters or half-typed searches.

## What the numbers mean

- From 12:25 pm Melbourne time on 17 December 2026, each completed in-studio
  sale counts one visitor, including a sale recorded as an invoice. A basket
  of several items still counts once. Online orders and reservations add
  nothing. Voiding the sale removes that visitor and restoring it brings
  them back. Earlier dates and sales keep their original manual counts.
- Use **+1** for each companion or visitor who leaves without buying.
  If you already tapped **+1** for a buyer, **−** undoes the most recent
  manual entry for that studio today. Two separate sales for the same
  customer count twice.
- Recorded sales exclude voided records. Invoice sales can be unpaid; these
  totals are not payment settlements or a refund-adjusted accounting report.
- New online shop purchases already have sales records. They are not counted a
  second time from the orders table. The sales-channel filter can separate them
  from in-studio activity; it does not filter visitor or note counts.
- Zero-activity dates mean no records, not proof that the studio was open.
- Plant website orders are separate. Old imported Notion daily takings remain
  in **Sales → Before the counter**, because they are not individual sales.
- Recorded amounts retain their historical values. Reports does not reconstruct
  GST for old sales.
- Notes status is its current status, not its status at the selected date.

## Data contract

`db.getReports({ from, to, studio })` returns `{ sales, visits, notes }` using
the existing app-field mapping. Both dates are inclusive `YYYY-MM-DD` calendar
dates; `studio` is a studio identifier or `all`.

Sales are selected by `created_ms` between Melbourne midnight on `from` and
Melbourne midnight after `to`. Their returned `day` is derived from that
timestamp in `Australia/Melbourne`, including daylight saving. This covers old
sales whose optional stored `day` is missing. Visits and notes use their
recorded date fields.

Automatic visitors are derived from recorded sales by sale ID. No additional
visit is written at checkout. The same rule applies to the front screen,
the headline visitor total, period summaries and summary CSV. The sales
channel filter leaves foot traffic unchanged.

Each table is read with the signed-in Supabase client under the existing steward
RLS policies. The query uses a fixed field projection, unchanged date/studio
filters on each page, ascending IDs and an exclusive last-ID cursor. It reads
until an empty page, including when a server row cap is smaller than the
requested page size. It does not use the Sales screen's latest-500 cache or the
Notes screen's latest-300 cache.

A failed page rejects the report; no partial totals are presented as complete.
Repeated or out-of-order cursor data is rejected. Independent table reads do
not create a transaction-wide snapshot during trading; reload after concurrent
activity when reconciling a period. Reports has no data-writing operations and
does not require a database migration or new grants.

## Verification

The report transport suite covers pagination past the old limits, lower server
page caps, date boundaries, studio filters, failures and read-only access.
The interface suite covers aggregation, voided and invoice records, notes
search, export safety and stale responses. Run the repository's full test
command before publication; it also checks the existing sale, inventory,
sign-in, order and photo flows.
