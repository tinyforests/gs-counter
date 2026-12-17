# Counter photos and shop homepage

## Stock thumbnails

Open **Stock** to see the main photo beside each name. A camera outline
means the item still needs a photo. A small **2** or **3** shows the number
of photos in the gallery. A dash means the item is not listed online. An
exclamation mark means Counter could not display the preview.

Tap the thumbnail or item name to open the editor. Publishing updates the
thumbnail for every matching pot size. Botanical reference illustrations
stay on Plants of Place and do not count as studio photos. Use **Refresh
photos** to see changes made on another device without closing the editor.

## New sale

The same main photo appears beside each pictured item in the item list,
basket and payment summary. Tap the photo or name in the list to add the
item. Check the tag and pot size, as several sizes may share a photo.
Items without a photo remain available by name and tag.

## Shop homepage

In **Stock → Shop homepage**, pick **Objects**, **Books** or **Tools**.
Each panel shows the current picture. Use **Add image** or **Take photo**
and check the preview alongside the current picture. Keep the subject near
the centre so it fits the different screen crops. Tap **Publish photo** on the
first change or **Replace photo** for a subsequent change. Wait for the
confirmation, then reload the shop and check that slide.

This changes only the selected homepage photograph. The category link, colours,
copy, catalogue pictures, plant photos and inventory are independent.
The shop keeps the original picture visible until the replacement loads.

Apply `supabase/migrations/20261217002213_shop_hero_photos.sql` after the
product photo migration and origin binding. The three category keys are
`objects`, `books` and `tools`. Counter calls `store_get_hero_photos`,
`store_prepare_hero_photo` and `store_publish_hero_photo` with an immutable
JPEG in the public `shop-hero-photos` bucket. Before the first publication
the expected URL is null. `shop_hero_photos()` exposes only the category and
current published URL. Replaced files retain their original public URLs.
Run `supabase/tests/shop_hero_photos_readiness.sql` on staging only.

### Text and colours

In **Stock → Shop homepage**, tap **Edit text & colours** beneath the photo
for the slide you want. Check the live preview as you type. Keep the title
and button label. Clear the small heading, italic line, description or footnote
to hide it. Use plain text on one line in each field. The button still links to
the same collection.

Tap a swatch or enter a six-digit hex code such as `#3d4535`. The button
reverses the text and background colours. If the contrast is below 4.5 to 1,
tap **Use readable text colour** or choose another pair. Tap **Publish changes**
to update this slide, then reload the shop to check it. **Cancel** discards the
text and colour edits for this slide. Photo previews have their own controls.

If another steward has changed the slide, copy any wording you want to keep.
**Reload latest** replaces your draft with the published version. If the
connection drops, **Retry changes** checks the same revision and wording.
Drafts survive switching tabs in Counter until you reload or close the page.

Apply `supabase/migrations/20261217003854_shop_hero_content.sql` after the
homepage photo migration. Counter reads all three published slides from
`shop_hero_content()` when the first editor opens. An authorised steward
publishes one category using `store_publish_hero_content` with its current
revision and eight text and colour values. Run
`supabase/tests/shop_hero_content_readiness.sql` on staging only.

## Plants of Place

In **Stock → Plants**, tap a plant’s name. Under **Plants of Place photos**,
tap **Add image** to choose a file or **Take photo** to use the camera.
Review the preview, then tap **Publish photo**. This works from any pot size
in **All items** too. You can publish a photo without saving a stock change.

Go to **Stock → Plants → Needs photo** to find species without a studio photo.
The list includes all 340 current plant species regardless of stock. A botanical
reference on the website does not count as a studio photo. Check the full
scientific name, especially when species share the same common name.

Choose **Add image**, take or select an image and review it before publishing.
The first published photo becomes the cover for every pot size. The editor stays
open for **Photo 2** and **Photo 3**. Use **All species** to add another view
or replace one later. Existing references and credits remain available as a
fallback whenever no studio photo can be displayed. The next page load picks up
published changes. The public site never displays unpublished operations.

Apply `supabase/migrations/20261216234101_plant_species_photos.sql` after the
shop photo migrations. It uses the existing authorised steward check and
configured origin. The exact scientific name in the FMEG list identifies the
gallery independently of Counter item tags and sizes. When adding a taxon,
update the authoritative species list, Plants of Place and
`private.plant_photo_species` together. Check names before changing any link.

Counter reads `store_get_plant_photos`, reserves an immutable JPEG path with
`store_prepare_plant_photo`, then calls `store_publish_plant_photo` with
the same operation ID after upload to `plant-species-photos`. The public
`plant_species_gallery()` function returns only the scientific name and
ordered image URLs of published galleries with at least one image. As with
shop photos, uploaded objects have public URLs, including superseded images.
The staging readiness test `supabase/tests/plant_species_photos_readiness.sql`
checks the RPCs and rolls back without writing any image bytes.

## Gardener & Son shop

Apply `supabase/migrations/20261213062353_store_product_photos.sql` followed by
`supabase/migrations/20261216230116_store_product_gallery.sql` for up to three
photos on **published, active, non-plant store products**. Existing covers and
older upload operations keep their original position. The public catalogue
returns the cover as `image_url` and the ordered list as `image_urls`.

In **Stock → In stock · needs photo**, stewards see published items with a
positive count at this studio and no main photo. Tap **Add image**, then
**Add image** or **Take photo** and **Publish photo**. The count drops
after the first photo. The editor stays open for Photo 2 and Photo 3 until
the steward taps **Done with this item**. To add or replace shots later,
open the item under **All items → Shop photos**.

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
   `{item_id,image_url,image_url_2,image_url_3,published,eligible}`. Missing or ineligible items
   fail closed. Null lists up to 1,000 curated items; explicit lists have a 1,000
   ID limit.
2. Generate and retain one operation UUID for the selected product/photo.
   `store_prepare_product_photo(p_operation_id uuid,p_item_id uuid,
   p_expected_image_url text,p_content_type text,p_size_bytes bigint)` freezes
   the main photo's URL, actor, product, MIME and size. For extra shots call
   `store_prepare_gallery_photo` with the same arguments and `p_slot integer`
   set to 2 or 3. Pass the expected URL for that position or null for a new
   shot. Each preceding position must already have a photo.
3. Upload the selected file using the returned bucket/path and the signed-in
   Supabase client, with `upsert:false` and the returned MIME. No signed upload
   token is required. The client should decode/re-encode phone photos to a small
   JPEG before preparation; server limits also permit PNG/WebP up to 5 MiB.
4. Call `store_publish_product_photo(p_operation_id uuid)` with the same ID.
   It checks Storage owner, exact MIME/size and current product eligibility, then
   compares the selected position's URL with the frozen expected URL under a row
   lock. A stale edit fails instead of overwriting another steward's photo.

Prepare and publish return the same shape:

```text
operation_id, item_id, bucket, path, content_type, size_bytes, max_bytes,
expected_image_url, image_url, current_image_url, slot, uploaded,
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
npm test
```

The PGlite suite executes the real migration with a minimal Storage metadata
fixture. It covers access/grants, immutable paths, exact operation replay,
first-photo null CAS, competing replacements, superseded success, file metadata,
publication eligibility and unchanged inventory/history. It does **not** simulate
file bytes, MIME sniffing, CDN, CORS or the hosted Storage HTTP service.

`supabase/tests/store_product_photos_readiness.sql` and
`supabase/tests/store_product_gallery_readiness.sql` run on staging and end in
ROLLBACK. They probe grants, real RPC preparation/replay and missing-file denial
without creating a Storage object or changing a product. Before production,
complete a real hosted upload from the signed-in Counter, verify the image in
the public catalogue, and check that prices/stock stayed unchanged. Confirm an
unauthorised Storage upload is denied and HTTP MIME/size restrictions work.

References: [Storage access control](https://supabase.com/docs/guides/storage/security/access-control),
[creating buckets](https://supabase.com/docs/guides/storage/buckets/creating-buckets),
[standard uploads and immutable paths](https://supabase.com/docs/guides/storage/uploads/standard-uploads),
[Storage metadata](https://supabase.com/docs/guides/storage/schema/design).
