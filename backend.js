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
    item_costs: { unitCost:"unit_cost", updatedAt:"updated_ms", updatedBy:"updated_by" },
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
      fulfilment:"fulfilment", pickupStudio:"pickup_studio", totalCents:"total_cents", status:"status",
      customerName:"customer_name", customerEmail:"customer_email", customerPhone:"customer_phone",
      shippingDetails:"shipping_details", paidAt:"paid_at", stripePaymentIntent:"stripe_payment_intent" },
    plant_cart_orders: { lineItems:"line_items",
      fulfilment:"fulfilment", pickupStudio:"pickup_studio", totalCents:"total_cents", status:"status",
      customerName:"customer_name", customerEmail:"customer_email", customerPhone:"customer_phone",
      shippingDetails:"shipping_details", paidAt:"paid_at", stripePaymentIntent:"stripe_payment_intent" },
  };
  const NUMERIC = new Set(["price","total","qty","before","after","netUnits","lowAt","itemCount","changed","createdAt","at","quantity","totalCents","unitCost","updatedAt"]);

  function toDoc(table, row){
    const m = MAPS[table], doc = { id: table === "daily_history" ? row.day : row.id };
    for (const k in m) {
      let v = row[m[k]];
      if (v === null || v === undefined) continue;
      if (NUMERIC.has(k)) v = Number(v);
      doc[k] = v;
    }
    if (table === "items" && !doc.stock) doc.stock = {};
    return doc;
  }
  function toRow(table, doc){
    const m = MAPS[table], row = {};
    for (const k in doc) { if (k === "id") { row.id = doc.id; continue; } if (m[k] !== undefined) row[m[k]] = doc[k]; }
    return row;
  }

  /* ---------- live collections ---------- */
  const cache = { item_costs: [], items: [], sales: [], movements: [], customers: [], daily_history: [], visits: [], notes: [], plant_online_orders: [], plant_cart_orders: [] };
  const subs  = { item_costs: [], items: [], sales: [], movements: [], customers: [], daily_history: [], visits: [], notes: [], plant_online_orders: [], plant_cart_orders: [] };
  const QUERY = {
    items:     q => q.order("sku", { ascending: true }).order("id", { ascending: true }),
    sales:     q => q.order("created_ms", { ascending: false }).limit(500),
    movements: q => q.order("at_ms", { ascending: false }).limit(100),
    customers: q => q.order("name", { ascending: true }).limit(1000),
    daily_history: q => q.order("day", { ascending: false }).limit(1000),
    visits: q => q.order("at_ms", { ascending: false }).limit(2000),
    notes:  q => q.order("at_ms", { ascending: false }).limit(300),
    plant_cart_orders: q => q.eq("status", "paid").eq("stripe_livemode", true).order("paid_at", { ascending: false }).limit(100),
    plant_online_orders: q => q.eq("status", "paid").eq("stripe_livemode", true).order("paid_at", { ascending: false }).limit(100),
  };
  const snapshot = table => ({ docs: cache[table].map(d => ({ id: d.id, data: () => d })) });

  const fetchVersions = {};
  const costFields = "id,unit_cost,updated_ms,updated_by";
  let costChannel = null, costEpoch = 0;
  const isCostAdmin = () => !!(steward?.id && steward?.email && steward.role === "admin");
  function clearPrivateCosts(revoked=false){
    costEpoch++;
    fetchVersions.item_costs = (fetchVersions.item_costs || 0) + 1;
    cache.item_costs = [];
    if (costChannel) { if (sb.removeChannel) sb.removeChannel(costChannel); else costChannel.unsubscribe?.(); costChannel = null; }
    subs.item_costs.forEach(s => s.cb(snapshot("item_costs")));
    if (revoked) window.dispatchEvent(new CustomEvent("gs-cost-access", {detail:{allowed:false}}));
  }
  function setSteward(next){
    const changed = steward?.id !== next?.id || steward?.email !== next?.email || steward?.role !== next?.role;
    if (changed) clearPrivateCosts(true);
    steward = next;
    window.GS_STEWARD = next;
    if (changed && isCostAdmin()) window.dispatchEvent(new CustomEvent("gs-cost-access", {detail:{allowed:true}}));
  }
  async function requireCostAdmin(){
    if (!isCostAdmin()) throw mkErr({message:"Only a signed-in admin can access item costs.",code:"42501"});
    const identity=steward.id, email=steward.email, epoch=costEpoch;
    let result;
    try { result=await sb.from("stewards").select("*").eq("email",email.toLowerCase()).maybeSingle(); }
    catch (_) { throw mkErr({message:"Could not verify cost access. Try again."}); }
    if (epoch!==costEpoch || identity!==steward?.id) throw mkErr({message:"Cost access changed. Sign in again.",code:"42501"});
    if (result.error) throw mkErr({message:"Could not verify cost access. Try again."});
    if (!result.data || result.data.role!=="admin") {
      setSteward(result.data ? {...steward,role:result.data.role || "steward"} : null);
      throw mkErr({message:"Only a signed-in admin can access item costs.",code:"42501"});
    }
    return epoch;
  }
  async function fetchCostRows(){
    const epoch=await requireCostAdmin(), rows=[]; let lastId=null;
    for (;;) {
      if (epoch!==costEpoch || !isCostAdmin()) throw mkErr({message:"Cost access changed.",code:"42501"});
      let query=sb.from("item_costs").select(costFields).order("id",{ascending:true}).limit(500);
      if (lastId) query=query.gt("id",lastId);
      const page=await query;
      if (page?.error) throw mkErr(page.error);
      if (!Array.isArray(page?.data)) throw new Error("Invalid item cost response");
      if (epoch!==costEpoch || !isCostAdmin()) throw mkErr({message:"Cost access changed.",code:"42501"});
      if (!page.data.length) { await requireCostAdmin(); return {data:rows,error:null}; }
      for (const row of page.data) {
        if (!row || typeof row.id!=="string" || !photoUuid.test(row.id)
          || (lastId && row.id.toLowerCase()<=lastId) || !reportNumeric(row.unit_cost)
          || Number(row.unit_cost)<0 || Number(row.unit_cost)>99999999.99) throw new Error("Invalid item cost response");
        lastId=row.id.toLowerCase();
        rows.push(Object.fromEntries(costFields.split(",").map(key=>[key,row[key]])));
      }
    }
  }
  function wireCostRealtime(){
    if (costChannel || !isCostAdmin() || !subs.item_costs.length) return;
    costChannel=sb.channel("gs-item_costs")
      .on("postgres_changes",{event:"*",schema:"public",table:"item_costs"},()=>{
        window.dispatchEvent(new CustomEvent("gs-costs-changed"));
        return refetch("item_costs");
      })
      .subscribe();
  }
  async function saveItemCost(id,value){
    const epoch=await requireCostAdmin();
    if (!photoUuid.test(id) || typeof value!=="number" || !Number.isFinite(value)
      || value<0 || value>99999999.99 || Math.abs(value*100-Math.round(value*100))>0.000001) {
      throw mkErr({message:"Enter a cost of zero or more, with at most two decimal places."});
    }
    const row=toRow("item_costs",{id,unitCost:value,updatedAt:Date.now(),updatedBy:steward.email});
    const result=await sb.from("item_costs").upsert(row,{onConflict:"id"}).select(costFields).single();
    if (result.error) throw mkErr(result.error);
    if (epoch!==costEpoch || !isCostAdmin()) throw mkErr({message:"Cost access changed.",code:"42501"});
    if (!result.data || result.data.id!==id || Number(result.data.unit_cost)!==value) throw new Error("Cost save could not be verified. Retry the same value.");
    await requireCostAdmin();
    await refetch("item_costs");
    window.dispatchEvent(new CustomEvent("gs-costs-changed"));
    return toDoc("item_costs",result.data);
  }
  async function fetchRows(table){
    if (table === "item_costs") return fetchCostRows();
    if (table !== "items") return await QUERY[table](sb.from(table).select("*"));
    // Keep each request below the Data API's row limit. Include archived items
    // so their tag numbers cannot be reused. Only publish a complete snapshot.
    const rows = [], pageSize = 500;
    for (let start = 0; ; start += pageSize) {
      const page = await QUERY.items(sb.from("items").select("*")).range(start, start + pageSize - 1);
      if (page.error || !Array.isArray(page.data)) return { data: null, error: page.error || new Error("Invalid item response") };
      rows.push(...page.data);
      if (page.data.length < pageSize) return { data: rows, error: null };
    }
  }
  async function refetch(table){
    if (table === "item_costs" && !isCostAdmin()) {
      clearPrivateCosts(true);
      subs.item_costs.forEach(s=>s.err?.(mkErr({message:"Only a signed-in admin can access item costs.",code:"42501"})));
      return false;
    }
    const version = fetchVersions[table] = (fetchVersions[table] || 0) + 1;
    let result;
    try { result = await fetchRows(table); }
    catch (error) { result = { data: null, error }; }
    if (fetchVersions[table] !== version) return;
    const { data, error } = result;
    // customers and daily_history only exist once migrate-notion.sql has been
    // run, and that import is optional — a missing table is not a failure, the
    // features that read it just stay empty.
    if (error || !Array.isArray(data)) {
      if (table === "item_costs") cache.item_costs = [];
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
    cache[table] = data.map(r => toDoc(table, r));
    if (table === "item_costs") wireCostRealtime();
    subs[table].forEach(s => s.cb(snapshot(table)));
    return true;
  }

  let wired = false, itemRefreshTimer;
  function wireRealtime(){
    if (wired) return; wired = true;
    for (const table of Object.keys(cache)) {
      if (table === 'plant_online_orders' || table === 'plant_cart_orders' || table === 'item_costs') continue; // costs get their own authenticated-admin channel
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
        if (table === "item_costs") return saveItemCost(id,doc.unitCost);
        const { error } = await sb.from(table).insert(Object.assign({ [pk]: id }, toRow(table, doc)));
        if (error) throw mkErr(error);
        await refetch(table);
      },
      async remove(){
        if (table === "item_costs") throw new Error("Item costs cannot be deleted here.");
        const { error } = await sb.from(table).delete().eq(pk, id);
        if (error) throw mkErr(error);
        await refetch(table);
      },
      async update(patch){
        if (table === "item_costs") return saveItemCost(id,patch.unitCost);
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
        if (table === "item_costs") throw new Error("Save the cost against its existing item ID.");
        const id = crypto.randomUUID();
        const { error } = await sb.from(table).insert(Object.assign({ id }, toRow(table, doc)));
        if (error) throw mkErr(error);
        await refetch(table);
        return { id };
      },
      onSnapshot(cb, err){
        if (table === "item_costs" && !isCostAdmin()) {
          err?.(mkErr({message:"Only a signed-in admin can access item costs.",code:"42501"}));
          return () => {};
        }
        subs[table].push({ cb, err });
        wireRealtime();
        refetch(table);
        return () => {
          subs[table] = subs[table].filter(s => s.cb !== cb);
          if (table === "item_costs" && !subs.item_costs.length) clearPrivateCosts();
        };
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
  function photoIntent(row,itemId,change){
    const extension = photoExtensions[change.blob.type];
    const path = `${itemId}/${change.operationId}.${extension}`;
    const url = `${CFG.SUPABASE_URL.replace(/\/$/,"")}/storage/v1/object/public/${photoBucket}/${path}`;
    if (!row || row.item_id !== itemId || row.operation_id !== change.operationId || row.bucket !== photoBucket
      || row.path !== path || row.image_url !== url || row.content_type !== change.blob.type
      || Number(row.size_bytes) !== change.blob.size || row.expected_image_url !== (change.expectedImageUrl || null)
      || !["prepared","published"].includes(row.status) || typeof row.uploaded !== "boolean"
      || !(row.current_image_url === null || typeof row.current_image_url === "string")) {
      throw photoError("Photo response could not be verified. Retry this photo.");
    }
    return row;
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
  const db = {
    collection,
    setItemCost: saveItemCost,
    async getItemCosts(){
      const result=await fetchCostRows();
      return result.data.map(row=>toDoc("item_costs",row));
    },
    // Inclusive Melbourne business dates. Sales: id/createdAt/day/studio,
    // customerName/lines/total/itemCount/method/note/voided. Visits: id/at/day/
    // studio. Notes: id/at/day/studio/body/kind/done/stewardEmail. Nullable fields
    // follow toDoc's existing omission convention. No customer contact details,
    // imported daily totals, cache changes or database writes are involved.
    async getReports(options={}){
      if(!options || typeof options!=="object" || Array.isArray(options))throw reportError("Choose a valid report date range and studio.","invalid_argument");
      const {from,to,studio="all",includeCosts=false}=options;
      if(!reportDateValid(from) || !reportDateValid(to) || from>to
        || typeof studio!=="string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(studio)){
        throw reportError("Choose a valid report date range and studio.","invalid_argument");
      }
      if(!steward?.id)throw reportError("Sign in to load reports.","invalid_argument");
      if(includeCosts && !isCostAdmin())throw reportError("Only a signed-in admin can access item costs.","invalid_argument");
      const epoch=costEpoch;
      const range={from,to,studio,start:reportBusinessDayStart(Date.parse(`${from}T00:00:00.000Z`)),
        end:reportBusinessDayStart(Date.parse(`${to}T00:00:00.000Z`)+86400000)};
      const [sales,visits,notes,costs]=await Promise.all([
        ...["sales","visits","notes"].map(table=>fetchReportTable(table,range)),
        includeCosts ? db.getItemCosts().then(itemCosts=>({itemCosts}),()=>({itemCosts:null,costError:"Costs could not be loaded. Reload the report after checking admin access and the item-cost migration."})) : null,
      ]);
      const result={sales,visits,notes};
      if(includeCosts && epoch===costEpoch && isCostAdmin()) Object.assign(result,costs);
      return result;
    },
    async getStoreProductPhoto(itemId){
      if(!photoUuid.test(itemId))throw photoError("Invalid product.");
      const rows=await photoRpc("store_get_product_photos",{p_item_ids:[itemId]});
      if(!Array.isArray(rows) || rows.length !== 1 || rows[0].item_id !== itemId
        || typeof rows[0].eligible !== "boolean")throw photoError("Photo details could not be verified. Try again.");
      const row=rows[0];
      return {itemId,eligible:row.eligible,imageUrl:row.image_url || null,published:row.published===true};
    },
    async publishStoreProductPhoto(itemId,change,onProgress=()=>{}){
      const blob=change?.blob;
      if(!photoUuid.test(itemId) || !photoUuid.test(change?.operationId || "") || !blob
        || !photoExtensions[blob.type] || !(blob.size>0 && blob.size<=5*1024*1024))throw photoError("Invalid photo. Choose a JPEG, PNG or WebP under 5 MB.");
      const args={p_operation_id:change.operationId,p_item_id:itemId,p_expected_image_url:change.expectedImageUrl || null,
        p_content_type:blob.type,p_size_bytes:blob.size};
      onProgress("preparing");
      let intent=photoIntent(await photoRpc("store_prepare_product_photo",args),itemId,change);
      if(intent.status!=="published" && !intent.uploaded){
        onProgress("uploading");
        let uploadError;
        try{
          const result=await sb.storage.from(photoBucket).upload(intent.path,blob,{contentType:blob.type,cacheControl:"31536000",upsert:false});
          uploadError=result?.error || (!result?.data ? new Error("Upload response could not be confirmed.") : null);
        }catch(e){uploadError=e;}
        if(uploadError){
          // The upload may have succeeded despite a lost reply. The same intent
          // checks the immutable object before any retry; never overwrite it.
          intent=photoIntent(await photoRpc("store_prepare_product_photo",args),itemId,change);
          if(!intent.uploaded && intent.status!=="published")throw photoError(uploadError);
        }
      }
      if(intent.status!=="published"){
        onProgress("publishing");
        intent=photoIntent(await photoRpc("store_publish_product_photo",{p_operation_id:change.operationId}),itemId,change);
        if(intent.status!=="published")throw photoError("Photo publication could not be confirmed. Retry this photo.");
      }
      return {itemId,eligible:true,imageUrl:intent.current_image_url,published:intent.product_published===true,
        superseded:intent.current_image_url!==intent.image_url};
    },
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
  let steward = null, authCheckVersion = 0;
  const ready = new Promise(resolve => { window.__gsReady = resolve; });

  function gate(html){
    let el = document.getElementById("gsGate");
    if (!el) { el = document.createElement("div"); el.id = "gsGate"; document.body.appendChild(el); }
    el.innerHTML = `<div class="gate-card">${html}</div>`;
    return el;
  }
  const closeGate = () => { const el = document.getElementById("gsGate"); if (el) el.remove(); };

  function askEmail(msg){
    gate(`
      <div class="brand">Gardener <em>&amp;</em> Son</div>
      <h1>The counter.</h1>
      <p class="lede">${msg || "Sign in with your studio email. We'll send a link — tap it on this device and you'll stay signed in."}</p>
      <label class="field"><span>Email</span><input class="big" id="gsEmail" type="email" inputmode="email" autocomplete="email" placeholder="you@gardenerandson.com"></label>
      <div class="actions"><button class="btn wide" id="gsSend">Send me a link</button></div>
      <p class="note" id="gsMsg"></p>`);
    const $e = document.getElementById("gsEmail"), $b = document.getElementById("gsSend"), $m = document.getElementById("gsMsg");
    const send = async () => {
      const email = $e.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { $m.textContent = "That email doesn't look right."; return; }
      $b.disabled = true; $b.textContent = "Sending…";
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin + window.location.pathname } });
      $b.disabled = false; $b.textContent = "Send me a link";
      $m.textContent = error ? ("Couldn't send it: " + error.message) : "Link requested. Allow a minute or two for delivery, then check your inbox and tap the link on this device.";
    };
    $b.onclick = send;
    $e.onkeydown = e => { if (e.key === "Enter") send(); };
    setTimeout(() => $e.focus(), 40);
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
    const version=++authCheckVersion;
    if (!session) { setSteward(null); askEmail(); return; }
    const { data, error } = await sb.from("stewards").select("*").eq("email", session.user.email.toLowerCase()).maybeSingle();
    if (version!==authCheckVersion) return; // a newer sign-out/account change wins
    if (error || !data) { setSteward(null); notAllowed(session.user.email); return; }
    setSteward({ id: session.user.id, email: session.user.email, name: data.name || "", role: data.role || "steward" });
    closeGate();
    window.__gsReady();
  }

  const openUntil = CFG.PUBLIC_ACCESS_UNTIL ? Date.parse(CFG.PUBLIC_ACCESS_UNTIL) : Infinity;
  const openMode = CFG.REQUIRE_SIGN_IN === false && Date.now() < openUntil;
  if (openMode) {
    if (Number.isFinite(openUntil)) setTimeout(() => location.reload(), Math.max(0, openUntil - Date.now()));
    // Open mode: no sign-in. The counter is whoever has the link.
    setSteward({ id: null, email: "", name: "", role: "admin" });
    window.__gsReady();
  } else {
    sb.auth.getSession().then(({ data }) => check(data.session));
    sb.auth.onAuthStateChange((event, session) => {
      if (["SIGNED_IN","TOKEN_REFRESHED","USER_UPDATED"].includes(event)) setTimeout(() => check(session), 0);
      if (event === "SIGNED_OUT") { authCheckVersion++; setSteward(null); location.reload(); }
    });
    document.addEventListener("visibilitychange",()=>{
      if(document.visibilityState==="visible" && isCostAdmin()) sb.auth.getSession().then(({data})=>check(data.session));
    });
  }

  const user = {
    id: async () => (steward ? steward.id : null),
    me: async () => steward,
    can: async () => true,          // the allow list and RLS decide; refused writes surface as errors
    canEdit: async () => isCostAdmin(),
    isOwner: async () => isCostAdmin(),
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
