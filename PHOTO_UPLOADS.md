# Store product photos — backend contract

The migration `supabase/migrations/20261213062353_store_product_photos.sql`
adds one-photo replacement for **already published, active, non-plant store
products**. It does not publish new items or alter prices, stock, orders or sales.
The Counter adapter and phone interface are separate files maintained by the
application owner.

## Deploy and bind the environment

Apply the migration to staging first. It depends on the existing Counter
`private` schema, `items`, `stewards`, `is_steward()`, and store `store_products`.
Both inspected projects have Storage `owner_id`, `metadata`, `archived_at` and
`is_delete_marker`. The migration refuses an existing `store-product-photos`
bucket so conflicting configuration cannot be silently adopted.

A deployment administrator must bind the one non-secret origin:

```sql
-- Use the exact URL for the database receiving this statement.
update private.store_photo_config
set public_origin = 'https://iclwvvoarpfmssntkavz.supabase.co'
where singleton;
```

Production uses `https://etusezzqkjvbyackadag.supabase.co`. Unbound configuration
refuses new preparations. Existing operations retain their frozen origin.
Never derive the origin from a request header or caller input. Add only the exact
production Storage origin/path needed by storefront and Counter image policies.
Keep service credentials out of the browser.

## RPC sequence

All public RPCs are invoker wrappers around restricted private definer functions.
Each read/write rechecks `auth.uid()`, the database steward allowlist, and a live
role of `admin` or `steward`. User metadata supplies no authority.

1. `store_get_product_photos(p_item_ids uuid[] default null)` returns an array of
   `{item_id,image_url,published,eligible}`. Requested missing or ineligible items
   fail closed. Null lists up to 1,000 curated items; explicit lists have a 1,000
   ID limit.
2. Generate and retain one operation UUID for the selected product/photo.
   `store_prepare_product_photo(p_operation_id uuid,p_item_id uuid,
   p_expected_image_url text,p_content_type text,p_size_bytes bigint)` freezes
   the current URL, actor, product, MIME and size. Pass null for no previous photo.
3. Upload the selected file using the returned bucket/path and the signed-in
   Supabase client, with `upsert:false` and the returned MIME. No signed upload
   token is required. The client should decode/re-encode phone photos to a small
   JPEG before preparation; server limits also permit PNG/WebP up to 5 MiB.
4. Call `store_publish_product_photo(p_operation_id uuid)` with the same ID.
   It checks Storage owner, exact MIME/size and current product eligibility, then
   compares the product's current URL with the frozen expected URL under a row
   lock. A stale edit fails instead of overwriting another steward's photo.

Prepare and publish return the same shape:

```text
operation_id, item_id, bucket, path, content_type, size_bytes, max_bytes,
expected_image_url, image_url, current_image_url, uploaded,
status: prepared|published, product_published
```

`image_url` is the immutable URL for this operation; `current_image_url` is the
product's present URL. An old successful operation can be superseded. Display
its current URL and do not put the old photo back. Exact replay returns status
before stale checks and never repeats publication. Changed payload/actor using
the same UUID is rejected. An uploaded object after a lost reply is reported by
`uploaded:true`, so retry publication without overwriting or uploading again.
If the object is still missing after a reload, staff must reselect the intended
file; never silently assign the pending operation to another product/photo.

Errors use SQLSTATE `42501` for unauthorised access, `22023` for invalid
input/ineligible items, `40001` for a changed current photo, and `55000` for an
unconfigured origin or missing upload. A missing upload can be retried; a stale
edit requires a refreshed product and explicit new operation.

## Permissions and retained files

The new public bucket serves anyone possessing an object URL, including an
uploaded orphan not linked to the catalogue. Confirm the intended product and
photo before starting its upload; it is not private draft storage.

Storage INSERT is allowed only for the caller's exact prepared path. No new
SELECT, UPDATE or DELETE policy is granted. Restrictive guards prevent
replacement/deletion in this bucket even if another broad policy exists.
Neither the worker nor the RPC deletes old or abandoned objects. The private
operation row retains the actor, expected/new URL, request and publication time.
A later administrator can design a reviewed cleanup process using the Storage
API; deleting a database metadata row does not delete its underlying file.

On `store_products`, authenticated table-level INSERT/UPDATE/DELETE are replaced
with INSERT on `item_id,category,slug,description,published,postable` and UPDATE
on `category,slug,description,published,postable`. Existing SELECT and steward RLS
remain. Direct image writes and delete/recreate are denied; service-role and
administrator privileges on the existing table are unchanged. New private
configuration/operation tables have RLS and no app-role grants. No existing
steward, inventory, payment or order policy is changed.

## Verification

```sh
cd test
node --test product-photos.test.js
```

The PGlite suite executes the real migration with a minimal Storage metadata
fixture. It covers access/grants, immutable paths, exact operation replay,
first-photo null CAS, competing replacements, superseded success, file metadata,
publication eligibility and unchanged inventory/history. It does **not** simulate
file bytes, MIME sniffing, CDN, CORS or the hosted Storage HTTP service.

`supabase/tests/store_product_photos_readiness.sql` is staging-bound and ends in
ROLLBACK. It probes grants, real RPC preparation/replay and missing-file denial
without creating a Storage object or changing a product. Before production,
complete a real hosted upload from the signed-in Counter, verify the image in
the public catalogue, and check that prices/stock stayed unchanged. Confirm an
unauthorised Storage upload is denied and HTTP MIME/size restrictions work.

References: [Storage access control](https://supabase.com/docs/guides/storage/security/access-control),
[creating buckets](https://supabase.com/docs/guides/storage/buckets/creating-buckets),
[standard uploads and immutable paths](https://supabase.com/docs/guides/storage/uploads/standard-uploads),
[Storage metadata](https://supabase.com/docs/guides/storage/schema/design).
