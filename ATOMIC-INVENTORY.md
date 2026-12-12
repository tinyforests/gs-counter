# Atomic Counter inventory

This is a staged, un-deployed foundation. The migration and new Counter assets must
be released together before the web store is enabled. No real payment processing
is added here: Square/card/cash remain records of payments taken separately.

Counter and the web store use `public.items` as physical inventory. The active
studio ID stays `hawthorn`; changing the display name never renames stored IDs.
Missing `stock.hawthorn` means uncounted. A normal Counter sale may sell an
uncounted item and records no stock effect. A web store must refuse uncounted items.

## Transactions

Entering the payment screen calls `counter_prepare_checkout(p_sale_id,p_sale)`
first. It validates the database price, locks item rows in UUID order and reserves
known stock before staff take payment. Replaying the same preparation never adds
another hold. Unknown stock stays unknown, and counting an unknown item is blocked
while it appears in an unfinished Counter checkout.

Choosing a payment method calls `counter_start_payment(p_sale_id,p_method)` before
staff use the separate reader. The state becomes `payment_pending`, and the quote
is frozen even if a catalogue price changes during payment. The screen explicitly
instructs staff to check for an existing payment before taking another one.

`counter_cancel_checkout(p_sale_id,p_no_payment_taken,p_reason)` releases a hold
before payment starts. Once payment may have started, it requires an explicit
no-payment acknowledgement and reconciliation reason after checking the reader or
bank. Unknown payments never expire automatically. `counter_get_checkout` and
`counter_pending_checkouts` allow authenticated staff to resume/reconcile after a
page reload, including recovery of a committed sale whose response was lost.
Only the checkout UUID is stored on the device; customer details stay private in
the database. The common reservation table protects the waiting counter basket
from the web store and other Counter devices.

`counter_record_sale(p_sale_id uuid,p_sale jsonb)` validates an authenticated
allowlisted steward, locks affected item rows in UUID order, validates quantities,
uses the price/name quote frozen during preparation, saves the sale and decrements
its reserved known stock in one transaction. A changed price is refused unless the request explicitly provides
`priceOverride:true` and a nonempty `overrideReason`; that override is auditable in
the immutable line. Ad hoc lines require `manual:true`. New sales use Auburn only.
The sale total is recomputed and must match the confirmed basket total.

The client retains one sale UUID across retry taps and recovers it after reload. The server saves the operation
request/result: replay returns the result; reuse with changed details is refused.
The data adapter retries an ambiguous transport failure with the exact same ID.

`stock_effects` records precisely which items were deducted. Void and restore use
`counter_set_sale_void(p_operation_id,p_sale_id,p_voided,p_expected_voided)` and
apply those effects atomically once. An item counted after an uncounted sale does
not gain phantom stock when that sale is voided. Historical sales lacking effect
records need deliberate reconciliation before void/restore. Online Square sales
must use the store refund/restock workflow, not the Counter void button.

`counter_adjust_stock(p_operation_id,p_item_id,p_studio,p_mode,p_value,p_expected,p_note)`
uses a server-side delta for receiving/removal. For an uncounted item the interface
asks for the total now on hand and uses a compare-and-set count. Counts only save
when current stock exactly matches the captured expected value (including null).

`counter_stocktake(p_operation_id,p_studio,p_counts)` takes an array of
`{itemId,mode:"count",value,expected}`. The expected values are captured at the start
of counting. All affected rows lock in UUID order and the entire stocktake rolls
back on one stale count. Movement history is written in the same transaction. Receiving/removal retain the
operation ID and original payload in device storage until a definitive result.
Both automatic retries and a later user retry reuse it after lost responses. Boot
reconciles pending adjustments, and the receive/remove actions retry an unresolved
operation before offering a new one. This also preserves the original null
expected count when an opening count was committed but its response was lost.
Resolved SDK errors with HTTP 5xx, 408 or status 0, and malformed successful
responses, are also uncertain. Atomic calls disable the SDK's internal retries
where supported, so the adapter observes each of its two attempts. An auth
denial after an uncertain attempt or reload cannot discard the saved operation;
sign in again and retry that same operation. Only a confirmed successful replay
clears an existing pending record; a definitive first-attempt rejection clears
a newly created record. Do not clear device storage to bypass uncertainty.

## Web reservations

The companion store uses `commerce_reservations` with one row per order/item:
`id`, `order_id`, `item_id`, `studio`, `quantity`, `status`, `created_at`, `expires_at`.
Statuses are `held`, `committed`, `released`. Held quantities reduce sellable stock
without changing physical stock. Counter refuses sales/counts below all held units.
A nominal expiry never releases a hold automatically: payment may be in flight.
The store must prove payment was cancelled/expired before releasing it.

All store reserve/finalise/release paths must lock the same item rows in UUID order
before changing reservations. `commerce_reserved_quantity(uuid,text)` is available
only to service-role code. No customer browser reads or writes reservations.

## Privileges and rollout

The **Store orders** tab uses the companion launch-operations migration
`20261209023820_store_launch_operations.sql`. It reads order snapshots through
`store_list_orders` and records confirmed ready-for-collection, collected or
dispatched states through `store_set_fulfilment`. Both RPCs enforce the existing
steward allowlist. No direct order-table access is granted. Addresses and contact
details are displayed only in this authenticated view and are not written to
device storage. Plant preorders remain separately listed under Stock.

Only paid orders have fulfilment actions. Each change is explicitly confirmed,
audited server-side and guarded by the previously displayed status. An uncertain
response retains the same operation UUID and tracking payload for retry; refresh
shows the authoritative status after a reload. The queue never charges, refunds,
restocks or sends customer emails. Staff must contact customers separately to
arrange collection. Views show up to 100 orders, oldest first, with a manual refresh.

### Holding an order before a refund or cancellation

The companion `20261212204718_store_fulfilment_holds.sql` migration must be deployed
with this Counter release. The queue requires the server's hold flag and version before showing
any fulfilment controls; an older backend leaves these controls unavailable.

1. For a paid order still being prepared or ready for collection, choose **Hold
   fulfilment**, enter a reason and confirm. Wait for the refreshed card to show
   **Fulfilment on hold**, the reason and steward before handling the cancellation
   or refund in Square. If the response is uncertain, retry the saved update or
   refresh; do not assume a hold was saved.
2. The held order stays visible, with no ready, collected or dispatched action.
   Contact the customer and handle any refund separately in Square. The hold
   itself does not refund, send email, change payment status or adjust stock.
3. Keep a cancelled/refunded order on hold. Do not falsely mark it collected or
   dispatched to clear the queue, and do not use Counter's sale-void action for a
   Square online order. If goods actually return to saleable stock, verify the
   quantity and record one stock adjustment with the order reference separately.
4. Use **Resume fulfilment** only after confirming that the order should still be
   supplied. Give the reason and confirm; this decision is audited too. The
   displayed hold version must still match, so an old resume request cannot clear
   a newer steward's hold. Reloads read the authoritative hold from the server;
   hold reasons and customer details are not saved in browser storage.

The on-duty store operator must check **Needs attention** and refresh it while
managing orders. Send order confirmation, collection readiness or dispatch and
tracking messages through the business mailbox separately. No automated store
notification or order email is implied by these controls. Launch still needs a
named owner for this routine and monitored payment reconciliation.

Private security-definer functions have fixed empty search paths and validate the
steward session. Public RPC wrappers are security-invoker. Customer fields and
private tables remain under existing steward RLS. Anonymous users can read only
the nonsensitive readiness response, not the inventory or operation ledger.

The migration revokes direct authenticated item stock updates, sales inserts/void
updates, and movement writes. Item creation permits metadata only; opening stock
uses the coordinator. Metadata edits and late receipt email edits keep working.
Old Counter tabs therefore fail closed instead of overwriting online stock.

1. Back up and inspect the production schema/grants, including any additional
   consumers of direct item/sale/movement writes. Apply in a separate test database
   first. Do not reapply old table-wide grants after this migration.
2. Apply `20261209005021_atomic_counter_inventory.sql` together with the companion
   store migration. The readiness row defaults to `enabled=false`.
3. Publish the matching Counter HTML/backend together; have all studio devices
   refresh and check signed-in sale, count, receiving, void and receipt behavior.
4. Reconcile known/unknown physical counts, pending holds and any historical sales
   requiring stock correction. Verify payment totals and store failure handling.
5. Only then enable the private coordinator configuration for the store. A missing
   or disabled readiness response must leave the public purchase button disabled.

`npm test` runs existing UI/auth/catalogue checks plus real PostgreSQL-function tests
in isolated PGlite. These cover rollback, replay, held reservations after expiry,
stocktake conflicts, unknown-stock semantics, privilege enforcement and denied
non-stewards. The UI test simulates a lost response after a committed sale and
verifies one sale plus an identical retry. Focused tests also lose both mutation
responses, retry after the displayed count changes, reload during an unknown
opening count, retain an operation through resolved HTTP errors and later auth
denials, and exercise the complete prepayment hold lifecycle. PGlite is a single-session test engine;
a hosted multi-session contention test remains a prelaunch requirement.
