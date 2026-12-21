/* G&S Counter — Supabase backend.
   Presents the same small interface the app was written against
   (window.claude.use("db" | "user" | "downloads")), backed by Postgres.
   Nothing resolves until a steward is signed in and on the allow list. */
(() => {
  const CFG = window.GS_CONFIG || {};
  if (!CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY ||
      /YOUR-PROJECT-REF/.test(CFG.SUPABASE_URL) || /YOUR-ANON-KEY/.test(CFG.SUPABASE_ANON_KEY)) {
    const showSetup = () => {
      const el = document.createElement("div");
      el.id = "gsGate";
      el.innerHTML = '<div class="gate-card"><div class="brand">Gardener <em>&amp;</em> Son</div><h1>The counter.</h1><p class="lede">Setup required. The studio database has not been connected yet.</p><p class="note">Sales and stock will be available once the Supabase connection and steward access are configured.</p></div>';
      document.body.appendChild(el);
    };
    if (document.body) showSetup(); else document.addEventListener("DOMContentLoaded", showSetup, { once: true });
    window.claude = { use: () => new Promise(() => {}) };
    return;
  }
  const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  window.GS_SB = sb;

  /* ---------- row <-> doc mapping ---------- */
  // appField: columnName
  const MAPS = {
    items: { name:"name", price:"price", sku:"sku", lowAt:"low_at", archived:"archived", stock:"stock", createdAt:"created_ms", scientificName:"scientific_name", plantSize:"plant_size" },
    sales: { createdAt:"created_ms", day:"day", studio:"studio", customerName:"customer_name", phone:"phone", email:"email",
             lines:"lines", itemCount:"item_count", total:"total", method:"method", note:"note", stewardId:"steward_id", stewardEmail:"steward_email", voided:"voided" },
    movements: { at:"at_ms", studio:"studio", by:"by_steward", type:"type", itemId:"item_id", name:"name", qty:"qty",
                 before:"before_qty", after:"after_qty", note:"note", changed:"changed", netUnits:"net_units", detail:"detail" },
    customers: { name:"name", email:"email", phone:"phone", note:"note", fromNotion:"from_notion",
                 shopKnown:"shop_known", since:"since", newsletter:"newsletter",
                 newsletterAt:"newsletter_at", source:"source" },
    daily_history: { day:"day", studio:"studio", total:"total", dayType:"day_type", source:"source" },
    visits: { at:"at_ms", day:"day", studio:"studio", stewardEmail:"steward_email" },
    notes:  { at:"at_ms", day:"day", studio:"studio", body:"body", kind:"kind", done:"done", stewardEmail:"steward_email" },
    plant_online_orders: { scientificName:"scientific_name", plantSize:"plant_size", quantity:"quantity",
      stripeLivemode:"stripe_livemode",
      fulfilment:"fulfilment", pickupStudio:"pickup_studio", totalCents:"total_cents", status:"status",
      customerName:"customer_name", customerEmail:"customer_email", customerPhone:"customer_phone",
      shippingDetails:"shipping_details", paidAt:"paid_at", stripePaymentIntent:"stripe_payment_intent" },
    plant_cart_orders: { lineItems:"line_items",
      stripeLivemode:"stripe_livemode",
      fulfilment:"fulfilment", pickupStudio:"pickup_studio", totalCents:"total_cents", status:"status",
      customerName:"customer_name", customerEmail:"customer_email", customerPhone:"customer_phone",
      shippingDetails:"shipping_details", paidAt:"paid_at", stripePaymentIntent:"stripe_payment_intent" },
  };
  const NUMERIC = new Set(["price","total","qty","before","after","netUnits","lowAt","itemCount","changed","createdAt","at","quantity","totalCents"]);

  // The listing is read-only metadata, deliberately outside MAPS so it can
  // never become a column on an items insert or update. The unique item_id
  // usually embeds as an object, but also accept a to-many representation.
  function itemCategory(row, previousBooks){
    const relation = row.store_products;
    if (row.scientific_name || relation === null || (Array.isArray(relation) && !relation.length)) return;
    const listing = Array.isArray(relation) ? (relation.length === 1 ? relation[0] : null) : relation;
    if (listing?.item_id === row.id && ["books","objects","tools"].includes(listing?.category)) return listing.category;
    // Missing or malformed embed, distinct from a verified unlisted item.
    // Never change a known book's price entry mode on an incomplete read.
    return previousBooks?.has(row.id) ? "books" : "unknown";
  }
  function toDoc(table, row, previousBooks){
    const m = MAPS[table], doc = { id: table === "daily_history" ? row.day : row.id };
    for (const k in m) {
      let v = row[m[k]];
      if (v === null || v === undefined) continue;
      if (NUMERIC.has(k)) v = Number(v);
      doc[k] = v;
    }
    if (table === "items") {
      if (!doc.stock) doc.stock = {};
      const category = itemCategory(row, previousBooks);
      if (category) doc.shopCategory = category;
    }
    return doc;
  }
  function toRow(table, doc){
    const m = MAPS[table], row = {};
    for (const k in doc) { if (k === "id") { row.id = doc.id; continue; } if (m[k] !== undefined) row[m[k]] = doc[k]; }
    return row;
  }

  /* ---------- live collections ---------- */
  const cache = { items: [], sales: [], movements: [], customers: [], daily_history: [], visits: [], notes: [], plant_online_orders: [], plant_cart_orders: [] };
  const subs  = { items: [], sales: [], movements: [], customers: [], daily_history: [], visits: [], notes: [], plant_online_orders: [], plant_cart_orders: [] };
  const QUERY = {
    items:     q => q.order("sku", { ascending: true }).order("id", { ascending: true }),
    sales:     q => q.order("created_ms", { ascending: false }).order("id", { ascending: false }).limit(500),
    movements: q => q.order("at_ms", { ascending: false }).limit(100),
    customers: q => q.order("name", { ascending: true }).limit(1000),
    daily_history: q => q.order("day", { ascending: false }).limit(1000),
    visits: q => q.order("at_ms", { ascending: false }).order("id", { ascending: false }).limit(2000),
    notes:  q => q.order("at_ms", { ascending: false }).limit(300),
    plant_cart_orders: q => q.eq("status", "paid").eq("stripe_livemode", true).order("paid_at", { ascending: false }).limit(100),
    plant_online_orders: q => q.eq("status", "paid").eq("stripe_livemode", true).order("paid_at", { ascending: false }).limit(100),
  };
  const snapshot = table => ({ docs: cache[table].map(d => ({ id: d.id, data: () => d })) });

  const fetchVersions = {};
  async function fetchActivity(table,version){
    const page = () => QUERY[table](sb.from(table).select("*"));
    const first = await page();
    // The Data API can cap our 2,000-visit request at 1,000. Keep the normal
    // history window unless a full page ends within today's Melbourne date.
    const cap = table === "sales" ? 500 : 1000;
    if(first.error || !Array.isArray(first.data) || first.data.length < cap)return first;
    const field = table === "sales" ? "created_ms" : "at_ms";
    const today = reportBusinessDate(Date.now());
    const start = reportBusinessDayStart(today.ordinal);
    const oldest = first.data[first.data.length-1];
    if(Number(oldest[field]) < start && !(table === "visits" && oldest.day === today.day))return first;

    // Continue strictly before (timestamp, UUID). New records cannot shift
    // the page boundary. A failed or stale read never publishes a partial day.
    const rows = [], seen = new Set();
    let batch = first, time = Infinity, id;
    while(fetchVersions[table] === version){
      if(batch.error || !Array.isArray(batch.data))return batch;
      for(const row of batch.data){
        const ms = Number(row[field]);
        if(!Number.isSafeInteger(ms) || !photoUuid.test(row.id) || seen.has(row.id)
          || ms > time || (ms === time && row.id >= id))throw new Error("Invalid activity page");
        rows.push(row); seen.add(row.id); time = ms; id = row.id;
      }
      if(batch.data.length < cap)return { data: rows, error: null };
      const next = page().or(`${field}.lt.${time},and(${field}.eq.${time},id.lt.${id})`);
      batch = await (table === "sales" ? next.gte(field,start) : next.eq("day",today.day));
    }
    return { data: null, error: new Error("Superseded activity snapshot") };
  }
  async function fetchRows(table,version){
    if (table === "sales" || table === "visits") return fetchActivity(table,version);
    if (table !== "items") return await QUERY[table](sb.from(table).select("*"));
    // Keep each request below the Data API's row limit. Include archived items
    // so their tag numbers cannot be reused. Only publish a complete snapshot.
    const rows = [], pageSize = 500;
    for (let start = 0; ; start += pageSize) {
      // Left embed on every page, including unpublished listings and items
      // without a listing. Neither prices nor categories depend on photos.
      const page = await QUERY.items(sb.from("items").select("*,store_products(item_id,category)")).range(start, start + pageSize - 1);
      if (page.error || !Array.isArray(page.data)) return { data: null, error: page.error || new Error("Invalid item response") };
      rows.push(...page.data);
      if (page.data.length < pageSize) return { data: rows, error: null };
    }
  }
  async function refetch(table){
    const version = fetchVersions[table] = (fetchVersions[table] || 0) + 1;
    let result;
    try { result = await fetchRows(table,version); }
    catch (error) { result = { data: null, error }; }
    if (fetchVersions[table] !== version) return;
    const { data, error } = result;
    // customers and daily_history only exist once migrate-notion.sql has been
    // run, and that import is optional — a missing table is not a failure, the
    // features that read it just stay empty.
    if (error || !Array.isArray(data)) {
      const optional = table === "customers" || table === "daily_history";
      const missing = error && (error.code === "42P01" || error.code === "PGRST205" ||
        /does not exist|could not find.*table/i.test(error.message || ""));
      if (optional && (missing || !error)) {
        cache[table] = [];
        subs[table].forEach(s => s.cb(snapshot(table)));
      } else {
        subs[table].forEach(s => s.err && s.err(error || new Error("Invalid table response")));
      }
      return false;
    }
    const previousBooks = table === "items" ? new Set(cache.items.filter(i => i.shopCategory === "books").map(i => i.id)) : null;
    cache[table] = data.map(r => toDoc(table, r, previousBooks));
    subs[table].forEach(s => s.cb(snapshot(table)));
    return true;
  }

  let wired = false, itemRefreshTimer;
  function wireRealtime(){
    if (wired) return; wired = true;
    for (const table of Object.keys(cache)) {
      if (table === 'plant_online_orders' || table === 'plant_cart_orders') continue; // private read-only records, refreshed on demand
      sb.channel("gs-" + table)
        .on("postgres_changes", { event: "*", schema: "public", table }, () => {
          if (table !== "items") return refetch(table);
          // A catalogue import emits many row events; refresh it once per burst.
          clearTimeout(itemRefreshTimer);
          itemRefreshTimer = setTimeout(() => refetch(table), 100);
        })
        .subscribe();
    }
  }

  function mkErr(error){
    const msg = String((error && error.message) || error || "");
    let code = "unknown";
    if (/row-level security|permission|denied/i.test(msg)) code = "invalid_argument";
    else if (/fetch|network|timeout/i.test(msg)) code = "unavailable";
    else if (/stock|price|sale.*changed|already used|Legacy sale|checkout|payment|reserved|reconcil/i.test(msg)) code = "conflict";
    const e = new Error(msg); e.code = code; e.databaseCode = error?.code; return e;
  }

  function docRef(table, id){
    const pk = table === "daily_history" ? "day" : "id";
    return {
      id,
      async set(doc){
        const { error } = await sb.from(table).insert(Object.assign({ [pk]: id }, toRow(table, doc)));
        if (error) throw mkErr(error);
        await refetch(table);
      },
      async remove(){
        const { error } = await sb.from(table).delete().eq(pk, id);
        if (error) throw mkErr(error);
        await refetch(table);
      },
      async update(patch){
        const row = toRow(table, patch);
        // Never fall back to an absolute cached write: online reservations and
        // Counter sales share the server's locked inventory coordinator.
        if (table === "items" && patch.stock) throw new Error("Use the atomic stock coordinator");
        if (table === "sales" && Object.prototype.hasOwnProperty.call(patch,"voided")) throw new Error("Use the atomic void coordinator");
        const { error } = await sb.from(table).update(row).eq(pk, id);
        if (error) throw mkErr(error);
        await refetch(table);
      },
    };
  }

  function collection(table){
    const api = {
      orderBy(){ return api; },   // ordering is fixed per table above
      limit(){ return api; },
      async refresh(){ await refetch(table); },
      doc(id){ return docRef(table, id || crypto.randomUUID()); },
      async add(doc){
        const id = crypto.randomUUID();
        const { error } = await sb.from(table).insert(Object.assign({ id }, toRow(table, doc)));
        if (error) throw mkErr(error);
        await refetch(table);
        return { id };
      },
      onSnapshot(cb, err){
        subs[table].push({ cb, err });
        wireRealtime();
        refetch(table);
        return () => { subs[table] = subs[table].filter(s => s.cb !== cb); };
      },
    };
    return api;
  }

  async function atomicRpc(name, args, tables){
    let data, uncertain=false;
    for (let attempt=0; attempt<2; attempt++) {
      try {
        let result;
        try {
          const request=sb.rpc(name, args);
          // Keep every attempt visible here: a hidden SDK retry could replace
          // an ambiguous response with an auth error after the write committed.
          result=await (typeof request.retry === "function" ? request.retry(false) : request);
        }
        catch(error) { const e = new Error(String(error?.message || error)); e.code="unavailable"; throw e; }
        const status=result?.status;
        const ambiguous=!result || status===0 || status===408 || (status>=500 && status<600)
          || (result.error && status>=200 && status<300);
        if (result?.error || ambiguous) {
          const e=mkErr(result?.error || "The operation response could not be confirmed");
          if(ambiguous)e.code="unavailable";
          throw e;
        }
        data = result.data; break;
      } catch(error) {
        const e = error && error.code ? error : mkErr(error);
        if(e.code === "unavailable")uncertain=true;
        // Reuse the operation ID after an ambiguous transport failure.
        if (e.code === "unavailable" && attempt === 0) continue;
        // A later denial cannot establish whether the earlier attempt committed.
        if(uncertain)e.code="unavailable";
        throw e;
      }
    }
    // A refresh failure must not turn a committed transaction into a retry.
    const refreshed = await Promise.allSettled(tables.map(table => refetch(table)));
    if (refreshed.some(r=>r.status === "rejected" || r.value === false)) {
      setTimeout(()=>window.dispatchEvent(new CustomEvent("gs-cache-stale")),0);
    }
    return data;
  }
  const stockPendingKey = "gs-pending-stock-operations-v1";
  let pendingStock = {};
  try { pendingStock = JSON.parse(localStorage.getItem(stockPendingKey) || "{}"); } catch (_) {}
  function savePendingStock(){ localStorage.setItem(stockPendingKey,JSON.stringify(pendingStock)); }
  async function pendingStockChange(args){
    if(args.p_mode === "delta") args.p_expected=null;
    const key=args.p_item_id, fingerprint=JSON.stringify({...args,p_operation_id:null});
    const prior=pendingStock[key];
    if (prior && prior.fingerprint!==fingerprint) throw mkErr("A previous stock change is awaiting confirmation. Refresh to retry the saved change before another adjustment.");
    if (!prior) {
      pendingStock[key]={fingerprint,args};
      try { savePendingStock(); } catch(e) { delete pendingStock[key]; throw new Error("This browser cannot retain the stock change safely. Enable local storage first."); }
    }
    try {
      const result=await atomicRpc("counter_adjust_stock",pendingStock[key].args,["items","movements"]);
      delete pendingStock[key]; try{savePendingStock();}catch(e){console.warn("Saved stock; pending marker could not be cleared",e);} return result;
    } catch(e) {
      // Existing persisted operations may already have committed, including if
      // this browser reloaded before seeing a reply. Keep their ID until success.
      if(prior)e.code="unavailable";
      if(e.code!=="unavailable") {delete pendingStock[key];savePendingStock();}
      throw e;
    }
  }
  const photoBucket = "store-product-photos";
  const plantPhotoBucket = "plant-species-photos";
  const heroPhotoBucket = "shop-hero-photos";
  const heroCategories = ["objects","books","tools"];
  const photoExtensions = {"image/jpeg":"jpg", "image/png":"png", "image/webp":"webp"};
  const photoUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function photoError(error){
    const e = new Error(String(error?.message || error || "Photo could not be confirmed. Retry this photo."));
    e.code = error?.code === "unavailable" ? "unavailable"
      : error?.databaseCode === "40001" || /changed|conflict|expired/i.test(e.message) ? "conflict"
      : ["22023","42501"].includes(error?.databaseCode) || /permission|denied|steward|not eligible|not available|not been added|invalid|unsupported|too large|size|type|does not match|different request|not found|choose an? /i.test(e.message) ? "invalid_argument"
      : "unavailable";
    return e;
  }
  async function photoRpc(name,args){
    try { return await atomicRpc(name,args,[]); }
    catch(e){ throw photoError(e); }
  }
  function validHeroUrl(url,categoryId){
    if (url===null) return true;
    const prefix=CFG.SUPABASE_URL.replace(/\/$/,"")+"/storage/v1/object/public/"+heroPhotoBucket+"/"+categoryId+"/";
    return typeof url==="string" && url.startsWith(prefix) && url.endsWith(".jpg") && photoUuid.test(url.slice(prefix.length,-4));
  }
  function photoIntent(row,itemId,change,kind){
    const plant=kind==="plant", hero=kind==="hero";
    const extension = photoExtensions[change.blob.type];
    const bucket = hero ? heroPhotoBucket : plant ? plantPhotoBucket : photoBucket;
    const path = `${hero ? change.categoryId : plant ? change.speciesId : itemId}/${change.operationId}.${extension}`;
    const url = `${CFG.SUPABASE_URL.replace(/\/$/,"")}/storage/v1/object/public/${bucket}/${path}`;
    const targetMatches = hero ? row?.category === itemId && row.category_id === change.categoryId
      : row?.item_id === itemId && (!plant || (row.species_id === change.speciesId
        && row.species === change.species && row.plant_size === change.plantSize));
    if (!targetMatches || (hero && (!validHeroUrl(row.current_image_url,change.categoryId)
        || (row.status==="published" && row.product_published && !row.current_image_url)))
      || row.operation_id !== change.operationId || row.bucket !== bucket
      || (kind==="product" && row.slot === undefined ? 1 : row.slot) !== change.slot
      || row.path !== path || row.image_url !== url || row.content_type !== change.blob.type
      || Number(row.size_bytes) !== change.blob.size || row.expected_image_url !== (change.expectedImageUrl || null)
      || !["prepared","published"].includes(row.status) || typeof row.uploaded !== "boolean"
      || typeof row.product_published !== "boolean"
      || !(row.current_image_url === null || typeof row.current_image_url === "string")) {
      throw photoError("Photo response could not be verified. Retry this photo.");
    }
    return row;
  }

  // The RPC may return rows in any order. A missing or malformed row must
  // never make an existing product look as though it needs a new photograph.
  function validPlantPair(species,size){
    return typeof species==="string" && !!species.trim() && species===species.trim()
      && species.length<=300 && (size==="14cm" || size==="tubestock");
  }
  async function getPhotos(itemIds,plant){
    if(!Array.isArray(itemIds) || itemIds.some(id=>typeof id!=="string" || !photoUuid.test(id))){
      throw photoError("Invalid product selection.");
    }
    const ids=[...new Set(itemIds)], photos=new Map();
    for(let start=0;start<ids.length;start+=200){
      const batch=ids.slice(start,start+200), pending=new Set(batch);
      const rows=await photoRpc(plant ? "store_get_plant_size_photos" : "store_get_product_photos",{p_item_ids:batch});
      const invalid=()=>photoError("Photo details could not be verified. Try again.");
      if(!Array.isArray(rows) || rows.length!==batch.length)throw invalid();
      for(const row of rows){
        const id=row?.item_id;
        if(!pending.delete(id) || typeof row.eligible!=="boolean" || typeof row.published!=="boolean")throw invalid();
        // Main-only responses from the previous deployment are still readable.
        const legacy=!plant && row.image_url_2===undefined && row.image_url_3===undefined;
        const imageUrls=[row.image_url,legacy?null:row.image_url_2,legacy?null:row.image_url_3];
        if(imageUrls.some(url=>url!==null && typeof url!=="string"))throw invalid();
        // The gallery UUID belongs to exactly one plant size. Hidden rows
        // can retain this identity. Unknown item IDs have no gallery.
        if(plant && ((row.species_id===null ? row.eligible || row.published || row.species!==null || row.plant_size!==null
          : !photoUuid.test(row.species_id) || !validPlantPair(row.species,row.plant_size))
          || imageUrls.some((url,index)=>url!==null && (!row.eligible || !row.published || !url || (index>0 && !imageUrls[index-1])))))throw invalid();
        const identity=plant ? {itemId:id,species:row.species,plantSize:row.plant_size,speciesId:row.species_id} : {itemId:id};
        photos.set(id,{...identity,eligible:row.eligible,published:row.published,
          imageUrl:imageUrls[0] || null,imageUrls:imageUrls.map(url=>url || null)});
      }
    }
    return ids.map(id=>photos.get(id));
  }
  // Read only public gallery fields, separately from the stock subscription
  // and the steward-only upload checks. Include items with no count or stock.
  async function getStockPhotoIndex(kind){
    if(!steward?.id)throw photoError("Sign in to view stock photos.");
    const index=new Map();
    const invalid=()=>photoError("Could not verify stock photos.");
    function add(id,urls){
      if((kind==="shop" && (typeof id!=="string" || !photoUuid.test(id))) || index.has(id) || !Array.isArray(urls) || urls.length>3
          || urls.some((url,i)=>url!==null && (typeof url!=="string" || !url || (i>0 && !urls[i-1]))))throw invalid();
      index.set(id,urls.filter(Boolean));
    }
    if(kind==="plant"){
      const rows=await photoRpc("plant_size_gallery",{});
      if(!Array.isArray(rows))throw invalid();
      for(const row of rows){
        if(!validPlantPair(row?.scientific_name,row?.plant_size))throw invalid();
        add(JSON.stringify([row.scientific_name,row.plant_size]),row.image_urls);
      }
    }else if(kind==="shop"){
      const size=500;
      for(let start=0;;){
        const page=await sb.from("store_products")
          .select("item_id,image_url,image_url_2,image_url_3",{count:"exact"})
          .eq("published",true).order("item_id",{ascending:true}).range(start,start+size-1);
        if(page?.error || !Array.isArray(page?.data))throw invalid();
        for(const row of page.data)add(row.item_id,[row.image_url,row.image_url_2,row.image_url_3]);
        start+=page.data.length;
        if(page.count==null ? page.data.length<size : start>=page.count)break;
        if(!page.data.length)throw invalid();
      }
    }else throw invalid();
    return index;
  }

  // Coalesce the three simultaneous homepage reads. Refresh after a conflict
  // or when reopening the page, with no long-lived copy of the current URLs.
  let heroRequest = null;
  async function getHeroPhoto(category){
    if(!heroCategories.includes(category))throw photoError("Invalid homepage category.");
    if(!heroRequest)heroRequest=photoRpc("store_get_hero_photos",{p_categories:heroCategories})
      .finally(()=>{heroRequest=null;});
    const rows=await heroRequest;
    const matches=Array.isArray(rows) ? rows.filter(r=>r?.category===category) : [];
    const row=matches[0];
    if(matches.length!==1 || !photoUuid.test(row.category_id)
        || rows.some(r=>r!==row && r?.category_id===row.category_id)
        || typeof row.eligible!=="boolean" || typeof row.published!=="boolean"
        || !validHeroUrl(row.image_url,row.category_id)){
      throw photoError("Homepage photo details could not be verified. Try again.");
    }
    return {category,categoryId:row.category_id,imageUrl:row.image_url,eligible:row.eligible,published:row.published};
  }
  async function publishPhoto(itemId,change,onProgress=()=>{},kind="product"){
    const plant=kind==="plant", hero=kind==="hero";
    const blob=change?.blob, slot=change?.slot===undefined ? 1 : change.slot;
    if(![1,2,3].includes(slot) || (hero && slot!==1))throw photoError("Invalid photo position.");
    change={...change,slot};
    if(hero && (!heroCategories.includes(itemId) || !photoUuid.test(change.categoryId)
        || blob?.type!=="image/jpeg" || !validHeroUrl(change.expectedImageUrl,change.categoryId))){
      throw photoError("Invalid homepage photo. Check the slide and choose a JPEG.");
    }
    if((!hero && (typeof itemId!=="string" || !photoUuid.test(itemId))) || (plant && (!photoUuid.test(change.speciesId)
      || !validPlantPair(change.species,change.plantSize) || blob?.type!=="image/jpeg"))
      || !photoUuid.test(change?.operationId || "") || !blob
      || !photoExtensions[blob.type] || !(blob.size>0 && blob.size<=5*1024*1024)){
      throw photoError(plant ? "Invalid plant photo. Choose a JPEG under 5 MB." : "Invalid photo. Choose a JPEG, PNG or WebP under 5 MB.");
    }
    const args={p_operation_id:change.operationId,p_expected_image_url:change.expectedImageUrl || null,
      p_content_type:blob.type,p_size_bytes:blob.size};
    const prepare=hero ? "store_prepare_hero_photo" : plant ? "store_prepare_plant_size_photo"
      : slot===1 ? "store_prepare_product_photo" : "store_prepare_gallery_photo";
    args[hero ? "p_category" : "p_item_id"]=itemId;
    if(plant || slot!==1)args.p_slot=slot;
    onProgress("preparing");
    let intent=photoIntent(await photoRpc(prepare,args),itemId,change,kind);
    if(intent.status!=="published" && !intent.uploaded){
      onProgress("uploading");
      let uploadError;
      try{
        const result=await sb.storage.from(intent.bucket).upload(intent.path,blob,{contentType:blob.type,cacheControl:"31536000",upsert:false});
        uploadError=result?.error || (!result?.data ? new Error("Upload response could not be confirmed.") : null);
      }catch(e){uploadError=e;}
      if(uploadError){
        // The upload may have succeeded despite a lost reply. The same intent
        // checks the immutable object before any retry; never overwrite it.
        intent=photoIntent(await photoRpc(prepare,args),itemId,change,kind);
        if(!intent.uploaded && intent.status!=="published")throw photoError(uploadError);
      }
    }
    if(intent.status!=="published"){
      onProgress("publishing");
      const publish=hero ? "store_publish_hero_photo" : plant ? "store_publish_plant_photo" : "store_publish_product_photo";
      intent=photoIntent(await photoRpc(publish,{p_operation_id:change.operationId}),itemId,change,kind);
      if(intent.status!=="published")throw photoError("Photo publication could not be confirmed. Retry this photo.");
    }
    const identity=hero ? {category:itemId,categoryId:change.categoryId}
      : plant ? {itemId,species:change.species,plantSize:change.plantSize,speciesId:change.speciesId} : {itemId};
    return {...identity,slot,eligible:true,imageUrl:intent.current_image_url,published:intent.product_published===true,
      superseded:intent.current_image_url!==intent.image_url};
  }

  // Only these fields are editable. Photos, destinations and category IDs
  // belong to separate workflows and never enter this payload.
  const heroFields = [
    {key:"eyebrow",label:"Small heading",max:45},
    {key:"title",label:"Title",max:32,required:true},
    {key:"emphasis",label:"Italic line",max:32},
    {key:"description",label:"Description",max:220},
    {key:"button_label",label:"Button label",max:28,required:true},
    {key:"footnote",label:"Footnote",max:60},
  ];
  const heroKeys = [...heroFields.map(f=>f.key),"background","foreground"];
  const heroHex = value=>typeof value==="string" && /^#[0-9a-f]{6}$/i.test(value);
  function heroContrast(a,b){
    if(!heroHex(a) || !heroHex(b))return 0;
    const luminance=hex=>{
      const rgb=[1,3,5].map(start=>parseInt(hex.slice(start,start+2),16)/255)
        .map(x=>x<=0.04045 ? x/12.92 : ((x+0.055)/1.055)**2.4);
      return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
    };
    const x=luminance(a),y=luminance(b);
    return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
  }
  function heroIssue(values){
    if(!values || Object.keys(values).length!==heroKeys.length || !heroKeys.every(k=>typeof values[k]==="string")){
      return "Check the text and colours for this slide.";
    }
    for(const {key,label,max,required} of heroFields){
      const value=values[key];
      if(required && !value.trim())return label+" is required.";
      if(Array.from(value).length>max)return label+" must be "+max+" characters or fewer.";
      if(/[<>\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value))return label+" must be one line of plain text without angle brackets.";
    }
    const ratio=heroContrast(values.background,values.foreground);
    if(!ratio)return "Enter both colours as six-digit hex codes, like #3d4535.";
    return ratio<4.5 ? "Use more contrast between the text and background. The minimum is 4.5 to 1." : "";
  }
  window.GSHeroContent={fields:heroFields,keys:heroKeys,hex:heroHex,contrast:heroContrast,issue:heroIssue};
  function heroError(code){
    return Object.assign(new Error("Could not confirm the shop homepage content."),{code});
  }
  function validHeroRevision(n){return Number.isInteger(n) && n>=0 && n<=2147483647;}
  function readHeroRow(row){
    if(!row || !heroCategories.includes(row.category) || !validHeroRevision(row.revision))throw heroError("unavailable");
    const {category,revision,...values}=row;
    if(heroIssue(values))throw heroError("unavailable");
    return {category,revision,...values};
  }
  async function getHeroContent(){
    const rows=await atomicRpc("shop_hero_content",{},[]);
    if(!Array.isArray(rows) || rows.length!==heroCategories.length)throw heroError("unavailable");
    const checked=rows.map(readHeroRow);
    if(new Set(checked.map(row=>row.category)).size!==heroCategories.length)throw heroError("unavailable");
    return checked;
  }
  const canEditHeroContent=()=>!!steward?.id && ["admin","steward"].includes(steward.role);
  async function publishHeroContent(category,expectedRevision,content){
    if(!canEditHeroContent())throw heroError("permission");
    if(!heroCategories.includes(category) || !validHeroRevision(expectedRevision) || heroIssue(content)){
      throw heroError("invalid_argument");
    }
    const values={...content,background:content.background.toLowerCase(),foreground:content.foreground.toLowerCase()};
    let rows;
    try {
      // Reusing the same revision and values after a lost reply is safe. The
      // RPC accepts an exact replay without publishing another revision.
      rows=await atomicRpc("store_publish_hero_content",{
        p_category:category,p_expected_revision:expectedRevision,p_content:values,
      },[]);
    } catch(e) {
      if(e.databaseCode==="40001" || /HERO_CONTENT_CONFLICT/.test(e.message))throw heroError("conflict");
      if(e.code!=="unavailable" && e.databaseCode==="42501")throw heroError("permission");
      if(e.code!=="unavailable" && e.databaseCode==="22023")throw heroError("invalid_argument");
      throw heroError("unavailable");
    }
    if(!Array.isArray(rows) || rows.length!==1)throw heroError("unavailable");
    const saved=readHeroRow(rows[0]);
    if(saved.category!==category || ![expectedRevision,expectedRevision+1].includes(saved.revision)
        || !heroKeys.every(key=>saved[key]===values[key]))throw heroError("unavailable");
    return saved;
  }

  /* ---------- complete, read-only reports ---------- */
  const reportFields = {
    sales: ["id","created_ms","day","studio","customer_name","lines","total","item_count","method","note","voided"],
    visits: ["id","at_ms","day","studio"],
    notes: ["id","at_ms","day","studio","body","kind","done","steward_email"],
  };
  const reportDayFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone:"Australia/Melbourne", calendar:"gregory", numberingSystem:"latn",
    year:"numeric", month:"2-digit", day:"2-digit", era:"short",
  });
  function reportError(message, code="unavailable"){
    const error=new Error(message); error.code=code; return error;
  }
  function reportDateValid(day){
    if(typeof day!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith("0000"))return false;
    const date=new Date(`${day}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10)===day;
  }
  function reportBusinessDate(timestamp){
    const parts=Object.fromEntries(reportDayFormatter.formatToParts(timestamp).map(p=>[p.type,p.value]));
    const year=parts.era==="BC" ? 1-Number(parts.year) : Number(parts.year);
    const date=new Date(0); date.setUTCFullYear(year,Number(parts.month)-1,Number(parts.day));
    date.setUTCHours(0,0,0,0);
    return {ordinal:date.getTime(), day:`${String(year).padStart(4,"0")}-${parts.month}-${parts.day}`};
  }
  function reportBusinessDayStart(utcDate){
    // Find the first millisecond of this Melbourne date, rather than assuming
    // a fixed UTC offset or a 24-hour day. This also covers DST transitions.
    let low=utcDate-36*3600000, high=utcDate+36*3600000;
    while(low<high){
      const mid=low+Math.floor((high-low)/2);
      if(reportBusinessDate(mid).ordinal<utcDate)low=mid+1; else high=mid;
    }
    return low;
  }
  function reportNumeric(value){
    return (typeof value==="number" || (typeof value==="string" && /^-?\d+(?:\.\d+)?$/.test(value))) && Number.isFinite(Number(value));
  }
  function reportRowValid(table,row,range,lastId){
    if(!row || typeof row!=="object" || Array.isArray(row)
      || reportFields[table].some(key=>!Object.prototype.hasOwnProperty.call(row,key))
      || typeof row.id!=="string" || !photoUuid.test(row.id)
      || (lastId && row.id.toLowerCase()<=lastId)
      || !(typeof row.studio==="string" || (table==="notes" && row.studio===null))
      || (range.studio!=="all" && row.studio!==range.studio))return false;
    const timestamp=row[table==="sales" ? "created_ms" : "at_ms"];
    if(!reportNumeric(timestamp) || !Number.isSafeInteger(Number(timestamp)))return false;
    if(table==="sales"){
      return Number(timestamp)>=range.start && Number(timestamp)<range.end
        && typeof row.customer_name==="string" && typeof row.method==="string"
        && (row.note===null || typeof row.note==="string") && typeof row.voided==="boolean"
        && reportNumeric(row.total) && reportNumeric(row.item_count) && Number.isSafeInteger(Number(row.item_count))
        && Array.isArray(row.lines) && row.lines.every(line=>line && typeof line==="object" && !Array.isArray(line));
    }
    if(!reportDateValid(row.day) || row.day<range.from || row.day>range.to)return false;
    return table==="visits" || (typeof row.body==="string" && typeof row.kind==="string" && typeof row.done==="boolean"
      && (row.steward_email===null || typeof row.steward_email==="string"));
  }
  async function fetchReportTable(table,range){
    const rows=[]; let lastId=null;
    for(;;){
      let query=sb.from(table).select(reportFields[table].join(",")).order("id",{ascending:true}).limit(500);
      query=table==="sales" ? query.gte("created_ms",range.start).lt("created_ms",range.end)
        : query.gte("day",range.from).lte("day",range.to);
      if(range.studio!=="all")query=query.eq("studio",range.studio);
      if(lastId)query=query.gt("id",lastId);
      let page;
      try { page=await query; } catch(error){ throw reportError(`Reports could not load ${table}: ${String(error?.message || error)}`); }
      if(page?.error)throw mkErr(page.error);
      if(!page || !Array.isArray(page.data))throw reportError(`Reports received an invalid ${table} page. Try again.`);
      if(page.data.length===0)return rows;
      for(const row of page.data){
        if(!reportRowValid(table,row,range,lastId))throw reportError(`Reports could not verify a ${table} page. Try again.`);
        lastId=row.id.toLowerCase();
        // Keep this separate from the live cache, and exclude any unexpected
        // response columns as well as omitting contacts from the SELECT itself.
        const selected=Object.fromEntries(reportFields[table].map(key=>[key,row[key]]));
        if(table==="sales")selected.day=reportBusinessDate(Number(row.created_ms)).day;
        rows.push(toDoc(table,selected));
      }
      // An API row cap may be lower than 500. Only an empty page ends the query.
    }
  }
  // These RPCs return delivery state, never message bodies or recipients.
  // The server resolves the customer and checks the paid order again.
  function canManagePlantMail(){
    return !!steward?.id && ["admin","steward"].includes(steward.role);
  }
  const plantMailIdentity = (type,id) => ["single","cart"].includes(type) && typeof id==="string" && photoUuid.test(id);
  function plantMailRow(row){
    const valid = entry => entry===null || (
      entry?.state==="sent"
        ? typeof entry.sent_at==="string" && Number.isFinite(Date.parse(entry.sent_at))
        : ["pending","leased","review"].includes(entry?.state) && entry.sent_at===null
    );
    if(!plantMailIdentity(row?.order_type,row?.order_id) || typeof row.can_notify!=="boolean" ||
        !valid(row.thanks) || !valid(row.ready)) throw new Error("Unverified plant email status");
    return row;
  }
  async function plantMailStatus(){
    if(!canManagePlantMail()) throw new Error("Sign in to check plant email status");
    const rows=await atomicRpc("plant_mail_status",{},[]);
    if(!Array.isArray(rows)) throw new Error("Plant email status unavailable");
    const seen=new Set();
    return rows.map(value=>{
      const row=plantMailRow(value);
      const key=row.order_type+":"+row.order_id;
      if(seen.has(key)) throw new Error("Ambiguous plant email status");
      seen.add(key);
      return row;
    });
  }
  async function notifyPlantReady(type,id){
    if(!canManagePlantMail() || !plantMailIdentity(type,id)) throw new Error("Check the plant order");
    // Do not retry a send on an uncertain reply. Read the queue instead.
    const request=sb.rpc("plant_notify_ready",{p_order_type:type,p_order_id:id});
    const result=await (typeof request.retry==="function" ? request.retry(false) : request);
    if(result?.error || (result?.status!=null && !(result.status>=200 && result.status<300)))
      throw new Error("Plant email not confirmed");
    const row=plantMailRow(result?.data);
    if(row.order_type!==type || row.order_id!==id || !row.ready)
      throw new Error("Plant email not confirmed");
    return row;
  }
  const db = {
    canManagePlantMail, plantMailStatus, notifyPlantReady,
    collection,
    async setNoteDone(id, done){
      const before = cache.notes.find(n => n.id === id);
      if (!before || typeof done !== "boolean" || before.done !== !done) throw new Error("Note changed");
      try {
        // Only change the state shown on the button. PostgREST can accept an
        // update matching zero rows, so require the actual saved row back.
        const {data,error} = await sb.from("notes").update({done}).eq("id",id).eq("done",!done)
          .select("id,done").single();
        if (error || data?.id !== id || data.done !== done) throw mkErr(error || "Note update unconfirmed");
        // A newer realtime snapshot takes precedence over a delayed response.
        if (cache.notes.includes(before)) {
          before.done = done;
          subs.notes.forEach(s => s.cb(snapshot("notes")));
        }
      } finally {
        // Also reconcile conflicts and lost responses, without retrying a write.
        await refetch("notes");
      }
    },
    // Inclusive Melbourne business dates. Sales: id/createdAt/day/studio,
    // customerName/lines/total/itemCount/method/note/voided. Visits: id/at/day/
    // studio. Notes: id/at/day/studio/body/kind/done/stewardEmail. Nullable fields
    // follow toDoc's existing omission convention. No customer contact details,
    // imported daily totals, cache changes or database writes are involved.
    async getReports(options={}){
      if(!options || typeof options!=="object" || Array.isArray(options))throw reportError("Choose a valid report date range and studio.","invalid_argument");
      const {from,to,studio="all"}=options;
      if(!reportDateValid(from) || !reportDateValid(to) || from>to
        || typeof studio!=="string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(studio)){
        throw reportError("Choose a valid report date range and studio.","invalid_argument");
      }
      if(!steward?.id)throw reportError("Sign in to load reports.","invalid_argument");
      const range={from,to,studio,start:reportBusinessDayStart(Date.parse(`${from}T00:00:00.000Z`)),
        end:reportBusinessDayStart(Date.parse(`${to}T00:00:00.000Z`)+86400000)};
      const [sales,visits,notes]=await Promise.all(["sales","visits","notes"].map(table=>fetchReportTable(table,range)));
      return {sales,visits,notes};
    },
    // A shop choice creates both records in one transaction. Retrying a
    // lost response uses the same UUID and cannot republish an existing item.
    async createShopItem({ name, price, sku, category } = {}){
      if (!steward?.id || typeof name !== "string" || !name.trim() || Array.from(name.trim()).length>200
        || typeof sku !== "string" || !/^[0-9]{3,10}$/.test(sku) || Number(sku)===0
        || !Number.isFinite(price) || price<=0 || price>=100000000 || Math.round(price*100)/100!==price
        || !["objects","books","tools"].includes(category)) {
        throw mkErr("Check the item name, tag, shop category and price.");
      }
      const id=crypto.randomUUID();
      const result=await atomicRpc("counter_create_shop_item",{
        p_id:id, p_name:name.trim(), p_price:price, p_sku:sku, p_category:category
      },["items"]);
      if(result?.id!==id || result.category!==category || result.published!==true)
        throw mkErr("Could not confirm the shop listing. Check Stock before trying again.");
      return {id};
    },
    getStockPhotoIndex,
    getStoreProductPhotos: ids=>getPhotos(ids,false),
    async getStoreProductPhoto(itemId){
      const [photo]=await getPhotos([itemId],false);
      if(!photo.eligible || !photo.published)return photo;
      // The SKU and title are editable. Use the published shop category,
      // fetched only for the item being edited, never for each thumbnail.
      const {data,error}=await sb.from("store_products").select("item_id,category")
        .eq("item_id",itemId).eq("published",true).maybeSingle();
      if(error || data?.item_id!==itemId || typeof data.category!=="string" || !data.category)
        throw photoError("Could not verify this shop category. Try again.");
      return {...photo,category:data.category};
    },
    publishStoreProductPhoto: (id,change,progress)=>publishPhoto(id,change,progress,"product"),
    getPlantPhotos: ids=>getPhotos(ids,true),
    async getPlantPhoto(id){return (await getPhotos([id],true))[0];},
    publishPlantPhoto: (id,change,progress)=>publishPhoto(id,change,progress,"plant"),
    getHeroPhoto,
    publishHeroPhoto: (category,change,progress)=>publishPhoto(category,change,progress,"hero"),
    canEditHeroContent, getHeroContent, publishHeroContent,
    async listStoreOrders(filter){
      const rows=await atomicRpc("store_list_orders",{p_filter:filter},[]);
      if(!Array.isArray(rows)) throw new Error("The order list could not be verified. Refresh before preparing an order.");
      return rows;
    },
    async setStoreFulfilment(change){
      return atomicRpc("store_set_fulfilment",{
        p_operation_id:change.operationId,p_order_id:change.orderId,p_expected:change.expected,
        p_state:change.state,p_tracking:change.tracking || null
      },[]);
    },
    async setStoreFulfilmentHold(change){
      return atomicRpc("store_set_fulfilment_hold",{
        p_operation_id:change.operationId,p_order_id:change.orderId,
        p_expected_hold:change.expectedHold,p_expected_fulfilment:change.expected,
        p_hold:change.hold,p_reason:change.reason,
        p_expected_hold_version:change.expectedHoldVersion
      },[]);
    },
    async retryStockChange(itemId){
      return pendingStock[itemId] ? pendingStockChange(pendingStock[itemId].args) : null;
    },
    async reconcileStockChanges(){
      for(const entry of Object.values(pendingStock)) {
        try{await pendingStockChange(entry.args);}catch(e){if(e.code === "unavailable") throw e;}
      }
    },
    async prepareCheckout(id,sale){return atomicRpc("counter_prepare_checkout",{p_sale_id:id,p_sale:sale},[]);},
    async startPayment(id,method){return atomicRpc("counter_start_payment",{p_sale_id:id,p_method:method},[]);},
    async cancelCheckout(id,noPayment,reason){return atomicRpc("counter_cancel_checkout",{p_sale_id:id,p_no_payment_taken:!!noPayment,p_reason:reason||""},["items"]);},
    async pendingCheckouts(){return atomicRpc("counter_pending_checkouts",{},[]);},
    async getCheckout(id){
      const result=await atomicRpc("counter_get_checkout",{p_sale_id:id},[]);
      if(result && result.sale) result.sale=toDoc("sales",result.sale);
      return result;
    },
    async recordSale(id, sale){
      const row = await atomicRpc("counter_record_sale", { p_sale_id:id, p_sale:sale }, ["items","sales"]);
      return toDoc("sales", row);
    },
    async setSaleVoided(operationId, saleId, voided, expected){
      const row = await atomicRpc("counter_set_sale_void", {p_operation_id:operationId,p_sale_id:saleId,p_voided:voided,p_expected_voided:expected}, ["items","sales"]);
      return toDoc("sales", row);
    },
    async adjustStock(operationId, itemId, studio, mode, value, expected, note){
      return pendingStockChange({p_operation_id:operationId,p_item_id:itemId,p_studio:studio,p_mode:mode,p_value:value,p_expected:expected,p_note:note||""});
    },
    async stocktake(operationId, studio, counts){
      return atomicRpc("counter_stocktake", {p_operation_id:operationId,p_studio:studio,p_counts:counts}, ["items","movements"]);
    },
    doc(path){ const i = path.indexOf("/"); return docRef(path.slice(0, i), path.slice(i + 1)); },
  };

  const downloads = {
    async save({ filename, data }){
      const blob = new Blob([data], { type: filename.endsWith(".csv") ? "text/csv" : "text/plain" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = filename; document.body.appendChild(a); a.click();
      a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    },
  };

  /* ---------- sign-in gate ---------- */
  let steward = null;
  const ready = new Promise(resolve => { window.__gsReady = resolve; });

  function gate(html){
    let el = document.getElementById("gsGate");
    if (!el) { el = document.createElement("div"); el.id = "gsGate"; document.body.appendChild(el); }
    el.innerHTML = `<div class="gate-card">${html}</div>`;
    return el;
  }
  const closeGate = () => { const el = document.getElementById("gsGate"); if (el) el.remove(); };

  function askEmail(msg, presetEmail){
    gate(`
      <div class="brand">Gardener <em>&amp;</em> Son</div>
      <h1>The counter.</h1>
      <p class="lede">${msg || "Sign in with your studio email. We'll email you a sign-in code — type it here and this device stays signed in."}</p>
      <label class="field"><span>Email</span><input class="big" id="gsEmail" type="email" inputmode="email" autocomplete="email" placeholder="you@gardenerandson.com"></label>
      <div class="actions"><button class="btn wide" id="gsSend">Email me a code</button></div>
      <p class="note" id="gsMsg"></p>`);
    const $e = document.getElementById("gsEmail"), $b = document.getElementById("gsSend"), $m = document.getElementById("gsMsg");
    if (presetEmail) $e.value = presetEmail;
    const send = async () => {
      const email = $e.value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { $m.textContent = "That email doesn't look right."; return; }
      $b.disabled = true; $b.textContent = "Sending…";
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin + window.location.pathname } });
      $b.disabled = false; $b.textContent = "Email me a code";
      if (error) { $m.textContent = "Couldn't send it: " + error.message; return; }
      askCode(email);
    };
    $b.onclick = send;
    $e.onkeydown = e => { if (e.key === "Enter") send(); };
    setTimeout(() => $e.focus(), 40);
  }

  // Code entry. The code works whichever device the email is opened on; the
  // link in the same email still works too, but only on the device that taps
  // it first — which is what kept failing on 15 Dec.
  function askCode(email){
    gate(`
      <div class="brand">Gardener <em>&amp;</em> Son</div>
      <h1>Check your email.</h1>
      <p class="lede">We've sent a code to <strong>${email.replace(/[&<>"']/g, "")}</strong>. It can take a minute or two — check spam if it isn't there.</p>
      <label class="field"><span>Code</span><input class="big" id="gsCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="12345678" style="letter-spacing:.3em;font-variant-numeric:tabular-nums"></label>
      <div class="actions"><button class="btn wide" id="gsVerify">Sign in</button></div>
      <p class="note" id="gsMsg"></p>
      <div class="actions"><button class="btn ghost wide" id="gsBack">Send a new code</button></div>`);
    const $c = document.getElementById("gsCode"), $v = document.getElementById("gsVerify"), $m = document.getElementById("gsMsg");
    const verify = async () => {
      if ($v.disabled) return;
      const token = $c.value.replace(/\D/g, "");
      if (token.length < 6) { $m.textContent = "Type the whole code from the email."; return; }
      $v.disabled = true; $v.textContent = "Checking…";
      const { error } = await sb.auth.verifyOtp({ email, token, type: "email" });
      $v.disabled = false; $v.textContent = "Sign in";
      if (error) {
        $m.textContent = /expired|invalid/i.test(error.message)
          ? "That code didn't work. Use the newest email — asking again cancels the earlier code."
          : "Couldn't sign in: " + error.message;
        return;
      }
      // onAuthStateChange("SIGNED_IN") runs check() and closes the gate.
    };
    $v.onclick = verify;
    $c.onkeydown = e => { if (e.key === "Enter") verify(); };
    // Supabase is set to 8-digit codes; submit once a full code is in.
    $c.oninput = () => { if ($c.value.replace(/\D/g, "").length === 8) verify(); };
    document.getElementById("gsBack").onclick = () => askEmail(null, email);
    setTimeout(() => $c.focus(), 40);
  }

  function notAllowed(email){
    gate(`
      <div class="brand">Gardener <em>&amp;</em> Son</div>
      <h1>Not on the list.</h1>
      <p class="lede">${email} isn't set up as a steward yet. Ask Tyson to add it, then sign in again.</p>
      <div class="actions"><button class="btn ghost wide" id="gsOut">Use a different email</button></div>`);
    document.getElementById("gsOut").onclick = async () => { await sb.auth.signOut(); askEmail(); };
  }

  async function check(session){
    if (!session) { askEmail(); return; }
    const { data, error } = await sb.from("stewards").select("*").eq("email", session.user.email.toLowerCase()).maybeSingle();
    if (error || !data) { notAllowed(session.user.email); return; }
    steward = { id: session.user.id, email: session.user.email, name: data.name || "", role: data.role || "steward" };
    window.GS_STEWARD = steward;
    closeGate();
    window.__gsReady();
  }

  const openUntil = CFG.PUBLIC_ACCESS_UNTIL ? Date.parse(CFG.PUBLIC_ACCESS_UNTIL) : Infinity;
  const openMode = CFG.REQUIRE_SIGN_IN === false && Date.now() < openUntil;
  if (openMode) {
    if (Number.isFinite(openUntil)) setTimeout(() => location.reload(), Math.max(0, openUntil - Date.now()));
    // Open mode: no sign-in. The counter is whoever has the link.
    steward = { id: null, email: "", name: "", role: "admin" };
    window.GS_STEWARD = steward;
    window.__gsReady();
  } else {
    sb.auth.getSession().then(({ data }) => check(data.session));
    sb.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN") setTimeout(() => check(session), 0);
      if (event === "SIGNED_OUT") { steward = null; location.reload(); }
    });
  }

  const user = {
    id: async () => (steward ? steward.id : null),
    me: async () => steward,
    can: async () => true,          // the allow list and RLS decide; refused writes surface as errors
    canEdit: async () => steward && steward.role === "admin",
    isOwner: async () => steward && steward.role === "admin",
  };

  window.claude = {
    use: async name => {
      await ready;
      return name === "db" ? db : name === "user" ? user : name === "downloads" ? downloads : null;
    },
  };

  window.GS_SIGN_OUT = () => sb.auth.signOut();
  window.GS_OPEN_MODE = openMode;
})();
