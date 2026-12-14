/* Read-only Counter reports. The adapter supplies complete date-range snapshots. */
(() => {
  'use strict';
  const states = new WeakMap(), PAGE = 50, DAY = 86400000, ZONE = 'Australia/Melbourne';
  const dateParts = new Intl.DateTimeFormat('en-AU', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
  const timeFormat = new Intl.DateTimeFormat('en-AU', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' });
  const money = cents => (cents / 100).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' });
  function today() {
    const parts = Object.fromEntries(dateParts.formatToParts(new Date()).map(p => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }
  function ordinal(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return NaN;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date.getTime() / DAY : NaN;
  }
  const iso = day => new Date(day * DAY).toISOString().slice(0, 10);
  const shift = (day, amount) => iso(ordinal(day) + amount);
  function dateLabel(day) {
    return new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(ordinal(day) * DAY));
  }
  function stamp(row, property) {
    const at = Number(row[property]);
    return dateLabel(row.day) + (Number.isFinite(at) && at > 0 ? ' · ' + timeFormat.format(new Date(at)) : '');
  }
  function preset(name) {
    const to = today();
    return { to, from: name === 'today' ? to : name === 'year' ? to.slice(0, 4) + '-01-01' : shift(to, name === 'week' ? -6 : -29) };
  }
  function validRange(range) { return Number.isFinite(ordinal(range.from)) && Number.isFinite(ordinal(range.to)) && range.from <= range.to; }
  const sameRange = (a, b) => a && b && a.from === b.from && a.to === b.to && a.studio === b.studio;
  const cents = value => Math.round(Number(value) * 100);
  const validCost = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 99999999.99;
  function unitMargin(price, cost) {
    if (!validCost(cost) || typeof price !== 'number' || !Number.isFinite(price) || price < 0) return null;
    const revenue = cents(price) / 110, margin = revenue - cost;
    return { revenue, margin, percentage: revenue > 0 ? margin / revenue * 100 : null };
  }
  // Current replacement costs value historical sales; these are not sale-time
  // COGS snapshots. Keep uncosted revenue out of BOTH margin and its denominator.
  function marginSummary(sales, costs) {
    const byId = new Map((costs || []).filter(c => c && validCost(c.unitCost)).map(c => [c.id, c.unitCost]));
    const items = new Map();
    let gross = 0, costCents = 0, recordedGross = 0, missingLines = 0, missingUnits = 0, invalidLines = 0, unmatchedSales = 0, unmatchedGross = 0, negativeSales = 0;
    for (const sale of sales) {
      if (sale.voided) continue;
      const recorded=cents(sale.total);
      if(recorded<0){negativeSales++;continue;}
      recordedGross += recorded;
      let lineGross = 0, valid=true;
      const lines=sale.lines||[];
      for (const line of lines) {
        if (typeof line.qty !== 'number' || !Number.isFinite(line.qty) || line.qty <= 0
          || typeof line.price !== 'number' || !Number.isFinite(line.price) || line.price < 0) { invalidLines++;valid=false;continue; }
        lineGross+=Math.round(cents(line.price)*line.qty);
      }
      // A legacy discount, shipping charge or corrupt total cannot be assigned
      // to items reliably. Exclude the WHOLE sale instead of inflating margin.
      if(!valid||lineGross!==recorded){unmatchedSales++;unmatchedGross+=recorded;continue;}
      for (const line of lines) {
        const amount = Math.round(cents(line.price) * line.qty);
        const key = line.itemId || 'unlinked:' + String(line.name || 'Item');
        let item = items.get(key);
        if (!item) { item = { id: key, name: String(line.name || 'Item'), quantity: 0, gross: 0, costCents: 0, hasCost: byId.has(line.itemId) }; items.set(key, item); }
        item.quantity += line.qty; item.gross += amount;
        if (!byId.has(line.itemId)) { missingLines++; missingUnits += line.qty; continue; }
        const cost = Math.round(cents(byId.get(line.itemId)) * line.qty);
        item.costCents += cost; gross += amount; costCents += cost;
      }
    }
    const revenue = gross / 110, cost = costCents / 100, margin = revenue - cost;
    return { revenue, cost, margin, percentage: revenue > 0 ? margin / revenue * 100 : null,
      coverage: recordedGross > 0 ? gross / recordedGross * 100 : null,
      missingLines, missingUnits, invalidLines, unmatchedSales, unmatchedRevenue:unmatchedGross/110, negativeSales,
      items: [...items.values()].sort((a,b) => a.name.localeCompare(b.name)).map(item => {
        const revenue = item.gross / 110, cost = item.costCents / 100;
        return { ...item, revenue, cost: item.hasCost ? cost : null, margin: item.hasCost ? revenue - cost : null,
          percentage: item.hasCost && revenue > 0 ? (revenue - cost) / revenue * 100 : null };
      }) };
  }
  const online = sale => sale.method === 'square-online';
  function method(value) {
    return ({ square: 'Square', card: 'Card', cash: 'Cash', invoice: 'Invoice — pay later', transfer: 'Bank transfer', stripe: 'Stripe', 'square-online': 'Square online' })[value] || String(value || 'Not recorded');
  }
  function normalise(data, range) {
    const result = {};
    for (const table of ['sales', 'visits', 'notes']) {
      if (!data || !Array.isArray(data[table])) throw Error('Incomplete report');
      const seen = new Set();
      result[table] = data[table].filter(row => {
        if (!row || typeof row.id !== 'string' || !Number.isFinite(ordinal(row.day)) || seen.has(row.id)) throw Error('Invalid report record');
        seen.add(row.id);
        if (table === 'sales' && (typeof row.total !== 'number' || !Number.isFinite(row.total) || !Number.isSafeInteger(cents(row.total)) || !Array.isArray(row.lines))) throw Error('Invalid sale record');
        return row.day >= range.from && row.day <= range.to && (range.studio === 'all' || row.studio === range.studio);
      }).map(row => ({ ...row }));
    }
    result.sales.sort((a,b) => b.day.localeCompare(a.day) || Number(b.createdAt) - Number(a.createdAt));
    result.notes.sort((a,b) => b.day.localeCompare(a.day) || Number(b.at) - Number(a.at));
    if (Array.isArray(data.itemCosts)) result.itemCosts = data.itemCosts.map(c => ({ id:c.id, unitCost:c.unitCost }));
    else result.itemCosts = null;
    result.costError = typeof data.costError === 'string' ? data.costError : '';
    return result;
  }
  function filteredSales(state) { return state.data.sales.filter(s => state.channel === 'all' || (state.channel === 'online') === online(s)); }
  function filteredNotes(state) {
    const query = state.notesSearch.trim().toLocaleLowerCase();
    return state.data.notes.filter(n => (!query || [n.body, n.stewardEmail].join(' ').toLocaleLowerCase().includes(query))
      && (state.noteType === 'all' || n.kind === state.noteType)
      && (state.noteStatus === 'all' || (state.noteStatus === 'done') === (n.done === true)));
  }
  function summaries(state, sales) {
    const from = ordinal(state.applied.from), to = ordinal(state.applied.to), groups = [], byDay = new Map();
    for (let day = from; day <= to;) {
      let end = day;
      if (state.group === 'week') end = day + 6 - ((new Date(day * DAY).getUTCDay() + 6) % 7);
      if (state.group === 'month') {
        const d = new Date(day * DAY); d.setUTCMonth(d.getUTCMonth() + 1, 0); end = d.getTime() / DAY;
      }
      end = Math.min(end, to);
      const row = { from: iso(day), to: iso(end), visitors: 0, sales: 0, amount: 0, notes: 0 };
      groups.push(row);
      for (let n = day; n <= end; n++) byDay.set(iso(n), row);
      day = end + 1;
    }
    for (const visit of state.data.visits) byDay.get(visit.day).visitors++;
    for (const note of state.data.notes) byDay.get(note.day).notes++;
    for (const sale of sales) if (!sale.voided) {
      const group = byDay.get(sale.day); group.sales++; group.amount += cents(sale.total);
      if (!Number.isSafeInteger(group.amount)) throw Error('Report total is too large');
    }
    return groups;
  }
  function csvCell(value) {
    let text = String(value ?? '');
    if (/^\s*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }
  const csv = rows => '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  function el(tag, text, className) {
    const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node;
  }
  function button(text, action, key) {
    const node = el('button', text, 'btn ghost'); node.type = 'button'; node.onclick = action; if (key) node.dataset.reportAction = key; return node;
  }
  function field(label, control) { const node = el('label', undefined, 'field'); node.append(el('span', label), control); return node; }
  function select(state, name, entries, action) {
    const control = el('select'); control.name = name;
    entries.forEach(([value, text]) => { const option = el('option', text); option.value = value; control.append(option); });
    control.value = state[name]; control.onchange = () => action(control.value); return control;
  }
  function studioName(state, id) { return id === 'all' ? 'All studios' : state.studios.find(s => s.id === id)?.name || id || 'Studio not recorded'; }
  function scope(state) { return `${dateLabel(state.applied.from)} – ${dateLabel(state.applied.to)} · ${studioName(state, state.applied.studio)}`; }
  function injectStyles() {
    if (document.getElementById('gsReportsStyles')) return;
    const style = el('style'); style.id = 'gsReportsStyles'; style.textContent = `
      .gs-reports{overflow-wrap:anywhere}.gs-reports [hidden]{display:none!important}.gs-reports h1{margin-top:24px}.gs-reports h2{margin-top:28px}
      .gs-reports .reports-filters{display:flex;gap:12px;flex-wrap:wrap;align-items:end;margin:16px 0}
      .gs-reports .field{flex:1 1 160px;margin:0}.gs-reports label span{display:block;margin-bottom:5px}
      .gs-reports input,.gs-reports select{width:100%;min-height:48px;padding:10px;border:1px solid var(--line);background:var(--panel);color:var(--ink);font:inherit}
      .gs-reports button{min-height:48px}.gs-reports :focus-visible{outline:3px solid var(--accent);outline-offset:3px}
      .gs-reports .reports-presets,.gs-reports .reports-actions{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
      .gs-reports .reports-totals{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px;margin:20px 0}
      .gs-reports .reports-totals div{padding:14px;background:var(--panel)}.gs-reports .reports-totals strong{display:block;font-size:25px;font-family:var(--mono);overflow-wrap:anywhere}
      .gs-reports .reports-totals span{display:block;font-size:14px}.gs-reports .reports-table{overflow-x:auto;max-width:100%}
      .gs-reports table{width:100%;border-collapse:collapse;min-width:580px}.gs-reports th,.gs-reports td{text-align:right;padding:12px 10px;border-bottom:1px solid var(--line)}
      .gs-reports th:first-child,.gs-reports td:first-child{text-align:left}.gs-reports caption{text-align:left;margin-bottom:10px}
      .gs-reports .reports-record{padding:16px;background:var(--panel);border:1px solid var(--line);margin:12px 0}
      .gs-reports .reports-record h3{font:inherit;font-weight:500;margin:0 0 8px}.gs-reports .reports-record p{margin:8px 0;white-space:pre-wrap}
      .gs-reports [data-report-status]{padding:12px 0}.gs-reports [data-report-status][data-error=true]{color:var(--danger);font-weight:500}
      .gs-reports .reports-empty{padding:14px;background:var(--panel)}.gs-reports .note{font-size:14px;color:var(--ink-soft)}
      @media(max-width:480px){.gs-reports .reports-filters .field{flex-basis:100%}.gs-reports .reports-presets .btn{flex:1 1 40%;padding:10px}.gs-reports .reports-totals{grid-template-columns:1fr 1fr}}
    `; document.head.append(style);
  }
  async function fetchReport(state, range) {
    if (!validRange(range)) { state.error = 'Choose valid From and To dates, with From on or before To.'; draw(state); return; }
    if (state.loading && sameRange(state.requested, range)) return;
    const generation = ++state.generation;
    const costGeneration = state.costGeneration;
    state.requested = { ...range }; state.loading = true; state.error = ''; state.exportMessage = ''; draw(state);
    try {
      const response = await state.db.getReports({ ...range, ...(state.canViewCosts ? {includeCosts:true} : {}) });
      if (generation !== state.generation) return;
      const data = normalise(response, range);
      if (costGeneration !== state.costGeneration) {
        data.itemCosts = null;
        data.costError = 'Costs changed. Reload the report to update the margin estimate.';
      }
      state.data = data; state.applied = { ...range }; state.loadedAt = Date.now();
      state.summaryLimit = state.salesLimit = state.notesLimit = state.marginLimit = PAGE;
    } catch (_) {
      if (generation !== state.generation) return;
      state.error = 'Could not load a complete report. Check your connection and try Apply dates again.';
    } finally {
      if (generation === state.generation) { state.loading = false; draw(state); }
    }
  }
  async function download(state, kind, groups, sales, notes) {
    if (!state.downloads?.save || !state.data) return;
    let rows;
    if (kind === 'summary') rows = [['From','To','Studio','Sales channel','Visitors','Recorded sales','Recorded amount AUD','Notes'], ...groups.map(g => [g.from,g.to,studioName(state,state.applied.studio),state.channel,g.visitors,g.sales,(g.amount/100).toFixed(2),g.notes])];
    if (kind === 'sales') rows = [['Date','Time Melbourne','Studio','Customer','Items','Quantity','Recorded amount AUD','Method','Sale note','Voided'], ...sales.map(s => [s.day,Number(s.createdAt)>0?timeFormat.format(new Date(Number(s.createdAt))):'',studioName(state,s.studio),s.customerName,(s.lines||[]).map(l=>`${l.name}${l.qty>1?' ×'+l.qty:''}`).join('; '),s.itemCount,(cents(s.total)/100).toFixed(2),method(s.method),s.note,s.voided?'yes':'no'])];
    if (kind === 'notes') rows = [['Date','Time Melbourne','Studio','Type','Status','Note','Recorded by'], ...notes.map(n => [n.day,Number(n.at)>0?timeFormat.format(new Date(Number(n.at))):'',studioName(state,n.studio),n.kind,n.done?'done':'open',n.body,n.stewardEmail])];
    try {
      await state.downloads.save({ filename: `gs-report-${kind}-${state.applied.from}-to-${state.applied.to}.csv`, data: csv(rows) });
      state.exportMessage = `${kind[0].toUpperCase()+kind.slice(1)} CSV prepared from all matching records, including rows not yet shown.`;
    } catch (_) { state.exportMessage = 'Could not save the CSV. Try the download again.'; }
    draw(state);
  }
  function draw(state) {
    const host = state.host; if (!host?.isConnected) return;
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    const focusName = focused?.name, cursor = focused?.selectionStart;
    host.replaceChildren(); host.className = 'gs-reports'; host.setAttribute('aria-busy', String(state.loading));
    host.append(el('h1', 'Reports'), el('p', 'Counter-recorded activity, including new shop online sales, with inclusive dates in Australia/Melbourne. Separate plant-website orders are not included. Imported historic daily takings remain under Sales → Before the counter and are not added to these totals.', 'note'));
    const presets = el('div', undefined, 'reports-presets');
    for (const [key, label] of [['today','Today'],['week','7 days'],['month','30 days'],['year','This year']]) {
      presets.append(button(label, () => { Object.assign(state.draft, preset(key)); draw(state); }, 'preset-'+key));
    }
    host.append(presets);
    const form = el('form'), fields = el('div', undefined, 'reports-filters');
    for (const [name, label] of [['from','From'],['to','To']]) {
      const input = el('input'); input.type = 'date'; input.name = name; input.required = true; input.value = state.draft[name];
      input.oninput = () => { state.draft[name] = input.value; }; fields.append(field(label, input));
    }
    const studio = el('select'); studio.name = 'studio';
    for (const s of [{id:'all',name:'All studios'},...state.studios]) { const option=el('option',s.name);option.value=s.id;studio.append(option); }
    studio.value=state.draft.studio;studio.onchange=()=>{state.draft.studio=studio.value};fields.append(field('Studio',studio));
    const apply = button('Apply dates', () => {}, 'apply');apply.type='submit';apply.className='btn';fields.append(apply);form.append(fields);
    form.onsubmit = event => { event.preventDefault(); fetchReport(state, { ...state.draft }); }; host.append(form);
    const actions=el('div',undefined,'reports-actions'),reload=button('Reload report',()=>fetchReport(state,{...(state.applied||state.draft)}),'reload');reload.disabled=state.loading;actions.append(reload);host.append(actions);
    const status=el('p',state.loading?'Loading the complete selected range…':state.error||state.exportMessage||'','note');status.dataset.reportStatus='';status.dataset.error=String(!!state.error);status.setAttribute('role',state.error?'alert':'status');status.setAttribute('aria-live','polite');host.append(status);
    if (!state.data) { if (!state.loading && !state.error) host.append(el('p','Apply dates to load a report.')); return; }
    const showScope=el('p',(state.loading||state.error?'Previously loaded report: ':'Showing: ')+scope(state),'note');showScope.dataset.reportScope='';host.append(showScope);
    if (!sameRange(state.draft,state.applied)) host.append(el('p','The date or studio selection above has not yet replaced this report. Select Apply dates to use it.','note'));
    const controls=el('div',undefined,'reports-filters');
    controls.append(field('Summary grouping',select(state,'group',[['day','Daily'],['week','Weekly — Monday start'],['month','Monthly']],value=>{state.group=value;state.summaryLimit=PAGE;draw(state)})));
    controls.append(field('Sales channel',select(state,'channel',[['all','All sales'],['studio','In studio'],['online','Online store']],value=>{state.channel=value;state.salesLimit=PAGE;draw(state)})));host.append(controls);
    const sales=filteredSales(state),live=sales.filter(s=>!s.voided),notes=filteredNotes(state),groups=summaries(state,sales);
    const total=live.reduce((sum,s)=>sum+cents(s.total),0),invoices=live.filter(s=>s.method==='invoice');
    const totals=el('div',undefined,'reports-totals');
    for (const [key,value,label] of [['visitors',state.data.visits.length,'Visitors recorded'],['sales',live.length,'Recorded sales'],['amount',money(total),'Recorded amount · AUD'],['notes',state.data.notes.length,'Notes & requests']]) {
      const card=el('div');card.dataset.reportTotal=key;card.append(el('strong',String(value)),el('span',label));totals.append(card);
    }
    host.append(totals,el('p',`Visitor counts are manual entries. The sales-channel filter affects sales only; notes search and filters do not change these totals. Voided sales are excluded from amounts and counts.${invoices.length?' Includes '+invoices.length+' invoice record'+(invoices.length===1?'':'s')+' totalling '+money(invoices.reduce((sum,s)=>sum+cents(s.total),0))+'. Invoices are pay later; they do not confirm payment was collected.':''} Recorded amounts are not a reconciliation of cash collected, payments or refunds.`,'note'));
    const sections=el('div',undefined,'reports-actions');sections.setAttribute('role','group');sections.setAttribute('aria-label','Report details');
    for(const [key,label] of [['summary','Summary'],['sales','Sales'],['notes','Notes']]){
      const b=button(label,()=>{state.section=key;draw(state)},'section-'+key);b.setAttribute('aria-pressed',String(state.section===key));b.setAttribute('aria-controls','gsReportSection-'+key);sections.append(b);
    }
    host.append(sections);
    const sectionHosts={};for(const key of ['summary','sales','notes']){const section=el('section');section.id='gsReportSection-'+key;section.dataset.reportSection=key;section.hidden=state.section!==key;sectionHosts[key]=section;host.append(section)}
    const summaryHost=sectionHosts.summary,salesHost=sectionHosts.sales,notesHost=sectionHosts.notes;
    summaryHost.append(el('h2','Activity summary'),el('p','Zero means no records were logged; it does not show whether the studio was open.','note'));
    const wrap=el('div',undefined,'reports-table');wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label','Activity summary table; scroll horizontally on small screens');
    const period=state.group==='day'?'day':state.group==='week'?'week':'month';
    const table=el('table');table.dataset.reportSummary='';table.append(el('caption',`${scope(state)} · ${groups.length} ${period}${groups.length===1?'':'s'}, including zero-activity periods`));
    const head=el('thead'),tr=el('tr');for(const name of ['Date','Visitors','Sales','Recorded amount','Notes']){const th=el('th',name);th.scope='col';tr.append(th)}head.append(tr);table.append(head);
    const body=el('tbody');for(const g of groups.slice(0,state.summaryLimit)){const row=el('tr');for(const value of [g.from===g.to?dateLabel(g.from):dateLabel(g.from)+' – '+dateLabel(g.to),g.visitors,g.sales,money(g.amount),g.notes])row.append(el('td',String(value)));body.append(row)}table.append(body);wrap.append(table);summaryHost.append(wrap);
    more(summaryHost,state,'summary',groups.length);
    if(state.downloads?.save)summaryHost.append(button('Download summary CSV',()=>download(state,'summary',groups,sales,notes),'csv-summary'));
    if(state.canViewCosts) drawMargins(summaryHost,state,live,groups);
    salesHost.append(el('h2','Individual sales'),el('p',`${sales.length} matching records, including ${sales.length-live.length} voided. Dates and times are Melbourne time.`,'note'));
    const saleList=el('div');saleList.dataset.reportSales='';
    for(const s of sales.slice(0,state.salesLimit)){
      const article=el('article',undefined,'reports-record');article.append(el('h3',`${stamp(s,'createdAt')} · ${s.customerName||'Customer not recorded'}`));
      article.append(el('p',`${studioName(state,s.studio)} · ${method(s.method)} · ${money(cents(s.total))}${s.voided?' · Voided — excluded from totals':''}`));
      article.append(el('p',(s.lines||[]).map(l=>`${l.qty||1} × ${l.name||'Item'}`).join(', ')));
      if(s.note)article.append(el('p','Sale note: '+s.note));saleList.append(article);
    }
    if(!sales.length)saleList.append(el('p','No sales match this range and channel.','reports-empty'));salesHost.append(saleList);more(salesHost,state,'sales',sales.length);
    if(state.downloads?.save)salesHost.append(button('Download sales CSV',()=>download(state,'sales',groups,sales,notes),'csv-sales'));
    notesHost.append(el('h2','Notes & requests'),el('p','Only notes and requests recorded within the applied dates and studio are shown. Open requests from earlier dates are not included. Search and filters below affect this list and its CSV only.','note'));
    const noteControls=el('div',undefined,'reports-filters'),search=el('input');search.type='search';search.name='notesSearch';search.value=state.notesSearch;search.placeholder='Text or recorded by';search.oninput=()=>{state.notesSearch=search.value;state.notesLimit=PAGE;draw(state)};
    noteControls.append(field('Search notes',search),field('Type',select(state,'noteType',[['all','All types'],['note','Notes'],['request','Requests']],value=>{state.noteType=value;state.notesLimit=PAGE;draw(state)})),field('Status',select(state,'noteStatus',[['all','All statuses'],['open','Open'],['done','Done']],value=>{state.noteStatus=value;state.notesLimit=PAGE;draw(state)})));notesHost.append(noteControls);
    notesHost.append(el('p',`${notes.length} matching of ${state.data.notes.length} notes and requests in this range.`,'note'));
    const noteList=el('div');noteList.dataset.reportNotes='';
    for(const n of notes.slice(0,state.notesLimit)){const article=el('article',undefined,'reports-record');article.append(el('h3',`${stamp(n,'at')} · ${n.kind==='request'?'Request':'Note'} · ${n.done?'Done':'Open'}`),el('p',n.body||''),el('p',`${studioName(state,n.studio)}${n.stewardEmail?' · '+n.stewardEmail:''}`,'note'));noteList.append(article)}
    if(!notes.length)noteList.append(el('p','No notes match these dates and filters.','reports-empty'));notesHost.append(noteList);more(notesHost,state,'notes',notes.length);
    if(state.downloads?.save)notesHost.append(button('Download notes CSV',()=>download(state,'notes',groups,sales,notes),'csv-notes'));
    if(focusName){const next=host.querySelector(`[name="${focusName}"]`);if(next){next.focus();if(typeof cursor==='number'&&next.type==='search')next.setSelectionRange(cursor,cursor)}}
  }
  function more(host,state,kind,total){
    const shown=Math.min(state[kind+'Limit'],total);host.append(el('p',`Showing ${shown} of ${total}. ${kind==='margin'?'Totals include every matching item.':'Totals and CSV include every matching record.'}`,'note'));
    if(shown<total)host.append(button('Show 50 more',()=>{state[kind+'Limit']+=PAGE;draw(state)},'more-'+kind));
  }
  function drawMargins(host,state,sales,groups){
    const section=el('section');section.dataset.reportMargins='';host.append(section);
    section.append(el('h2','Retail margin · admin only'));
    if(!Array.isArray(state.data.itemCosts)){
      section.append(el('p',state.data.costError || 'Costs are unavailable. Reload the report to check them.','reports-empty'));return;
    }
    const costs=state.data.itemCosts, summary=marginSummary(sales,costs);
    const dollars=value=>value===null?'—':money(value*100), percent=value=>value===null?'—':value.toFixed(1)+'%';
    section.append(el('p','Estimated at current item costs, ex GST. Saved selling prices include 10% GST. Changing a cost changes the estimate for past periods; this is not historical accounting COGS. Separate plant-website orders, payment fees, overheads and staff costs are not included.','note'));
    const cards=el('div',undefined,'reports-totals');
    for(const [key,value,label] of [['cost',dollars(summary.cost),'Cost of goods · costed lines'],['margin',dollars(summary.margin),'Gross margin · costed lines'],['percentage',percent(summary.percentage),'Margin on costed revenue'],['coverage',percent(summary.coverage),'Recorded revenue with a cost']]){
      const card=el('div');card.dataset.marginTotal=key;card.append(el('strong',value),el('span',label));cards.append(card);
    }
    section.append(cards,el('p',`${summary.missingLines} sale line${summary.missingLines===1?'':'s'} (${summary.missingUnits} units) have no cost and are excluded from margin. Missing costs are never treated as zero.${summary.unmatchedSales?' '+summary.unmatchedSales+' sales ('+dollars(summary.unmatchedRevenue)+' recorded ex GST) have invalid lines or totals that differ from their item lines; those entire sales are excluded from margin and item totals.':''}${summary.negativeSales?' '+summary.negativeSales+' negative/refund records are excluded from this estimate and revenue coverage; reconcile refunds separately.':''}`,'note'));
    function table(label,headers,rows,key){
      const wrap=el('div',undefined,'reports-table');wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label',label+'; scroll horizontally on small screens');
      const table=el('table');table.dataset.marginTable=key;table.append(el('caption',label));const head=el('thead'),tr=el('tr');headers.forEach(text=>{const th=el('th',text);th.scope='col';tr.append(th)});head.append(tr);table.append(head);
      const body=el('tbody');rows.forEach(values=>{const row=el('tr');values.forEach(value=>row.append(el('td',String(value))));body.append(row)});table.append(body);wrap.append(table);section.append(wrap);
    }
    table('Margin by period',['Period','Costed revenue ex GST','Cost of goods','Gross margin','Margin %','No-cost lines'],groups.slice(0,state.summaryLimit).map(g=>{
      const m=marginSummary(sales.filter(s=>s.day>=g.from&&s.day<=g.to),costs);
      return [g.from===g.to?dateLabel(g.from):dateLabel(g.from)+' – '+dateLabel(g.to),dollars(m.revenue),dollars(m.cost),dollars(m.margin),percent(m.percentage),m.missingLines];
    }),'period');
    table('Margin by item',['Item','Units','Revenue ex GST','Cost of goods','Gross margin','Margin %'],summary.items.slice(0,state.marginLimit).map(i=>[i.name,i.quantity,dollars(i.revenue),i.hasCost?dollars(i.cost):'No cost',i.hasCost?dollars(i.margin):'Excluded',percent(i.percentage)]),'item');
    more(section,state,'margin',summary.items.length);
  }
  function mount(host,{db,studios=[],currentStudio,downloads,canViewCosts=false}) {
    if(!host)return;injectStyles();
    if(!db||typeof db.getReports!=='function'){host.replaceChildren(el('p','Reports are not available in this version of Counter. Refresh the page or ask Tyson for help.'));return}
    let state=states.get(db);
    if(!state){const dates=preset('month');state={host,db,studios,downloads,canViewCosts,draft:{...dates,studio:currentStudio||'all'},applied:null,requested:null,data:null,loading:false,generation:0,costGeneration:0,error:'',exportMessage:'',group:'day',channel:'all',section:'summary',notesSearch:'',noteType:'all',noteStatus:'all',summaryLimit:PAGE,salesLimit:PAGE,notesLimit:PAGE,marginLimit:PAGE};states.set(db,state);
      window.addEventListener('gs-cost-access',event=>{
        if(event.detail?.allowed)return;
        state.canViewCosts=false;state.generation++;state.loading=false;
        if(state.data){state.data.itemCosts=null;state.data.costError='';}draw(state);
      });
      window.addEventListener('gs-costs-changed',()=>{
        state.costGeneration++;
        if(state.data){state.data.itemCosts=null;state.data.costError='Costs changed. Reload the report to update the margin estimate.';}draw(state);
      });
      fetchReport(state,{...state.draft});
    }
    else{const changed=state.canViewCosts!==canViewCosts;state.host=host;state.studios=studios;state.downloads=downloads;state.canViewCosts=canViewCosts;if(!canViewCosts&&state.data)state.data.itemCosts=null;if(changed&&canViewCosts)fetchReport(state,{...(state.applied||state.draft)});else draw(state)}
  }
  window.GSReports={mount,unitMargin,marginSummary};
})();
