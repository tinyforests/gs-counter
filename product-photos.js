/* Shop and Plants of Place photos. Selection is local until explicit publication. */
(() => {
  'use strict';
  const MAX_EDGE = 1600, MAX_BYTES = 1000000, MAX_INPUT_BYTES = 30 * 1024 * 1024;
  const states = new WeakMap();
  // Match the shop's built-in slides. Only a published override is sent as
  // the expected URL when replacing a photo. A default image is display-only.
  const homepage = new Map([
    ['objects', { name:'Objects', photo:'https://shop.gardenerandson.com/assets/editorial-stork.jpeg' }],
    ['books', { name:'Books', photo:'https://shop.gardenerandson.com/assets/editorial-garden-books.jpg' }],
    ['tools', { name:'Tools', photo:'https://etusezzqkjvbyackadag.supabase.co/storage/v1/object/public/store-product-photos/9c97b3ac-2d1d-516f-ac5a-65ce27f09712/8c8c0a7a-89b1-4680-8b70-49a558c4d261.jpg' }],
  ]);
  const error = (message, code = 'invalid_argument') => Object.assign(new Error(message), { code });

  function imageURL(value) {
    if (typeof value !== 'string' || !value) return '';
    try {
      const url = new URL(value, 'https://shop.gardenerandson.com/');
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch (_) { return ''; }
  }

  // Only the two published galleries and the shop's original assets supply
  // thumbnails. A botanical illustration and a homepage slide aren't covers.
  function coverURL(raw, kind) {
    const href = imageURL(raw);
    if (!href) return '';
    const url = new URL(href);
    if (url.search || url.hash) return '';
    if (kind === 'shop' && url.origin === 'https://shop.gardenerandson.com'
        && /^\/assets\/[\w.-]+\.(?:jpe?g|webp|png)$/i.test(url.pathname)) return href;
    const bucket = kind === 'plant' ? 'plant-species-photos' : 'store-product-photos';
    const prefix = '/storage/v1/object/public/' + bucket + '/';
    if (url.origin !== window.GS_CONFIG?.SUPABASE_URL?.replace(/\/$/, '') || !url.pathname.startsWith(prefix)) return '';
    const path = url.pathname.slice(prefix.length);
    return /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(jpe?g|png|webp)$/i.test(path) ? href : '';
  }

  function paintThumb(node, status, urls = []) {
    const kind = node.dataset.thumb;
    const src = urls.length && coverURL(urls[0], kind);
    if (urls.length && !src) status = 'error';
    node.dataset.state = status;
    node.replaceChildren();
    // At checkout the name and tag identify the item. Keep missing covers,
    // photo counts and upload status out of the steward's way.
    const decorative = node.getAttribute('aria-hidden') === 'true';
    if (decorative) {
      node.hidden = status !== 'photo';
      if (node.hidden) return;
    } else {
      const label = { pending:'Checking photo', empty:kind === 'plant' ? 'No studio photo' : 'No photo',
        unlisted:'Not listed online', error:'Photo unavailable', broken:'Photo saved, preview unavailable',
        photo:urls.length + (urls.length === 1 ? ' photo' : ' photos') }[status];
      node.title = label;
      node.setAttribute('aria-label', label);
      delete node.dataset.count;
    }
    if (status === 'empty') {
      node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h4l2-3h6l2 3h4v13H3Z"/><circle cx="12" cy="13" r="4"/></svg>';
    } else if (status === 'photo') {
      const img = new Image();
      img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
      img.onerror = () => { if (img.parentNode === node) paintThumb(node, 'broken'); };
      if (!decorative && urls.length > 1) node.dataset.count = String(urls.length);
      node.append(img);
      img.src = src;
    }
  }

  // Cache per Stock or Sale visit. The staff editor identifies each item by
  // UUID. Public plant covers are indexed by exact species and size instead.
  let stock = null;
  function resetThumbnails() { stock = null; }
  function paintGroup(group, id) {
    const lookup = group.kind === 'plant' ? group.nodes.get(id)?.[0]?.dataset.plantKey : id;
    const urls = group.edits.has(id) ? group.edits.get(id) : group.index?.get(lookup);
    const status = urls?.length ? 'photo' : urls === null ? 'unlisted' : urls ? 'empty'
      : group.failed ? 'error' : !group.index ? 'pending' : group.kind === 'plant' ? 'empty' : 'unlisted';
    for (const node of group.nodes.get(id) || []) paintThumb(node, status, urls || []);
  }
  function syncThumb(state) {
    if (state.hero || stock?.db !== state.db) return;
    const group = stock[state.plant ? 'plant' : 'shop'];
    const id = state.item.id;
    group.edits.set(id, state.current.eligible ? state.current.imageUrls.filter(Boolean) : null);
    paintGroup(group, id);
  }
  function mountThumbnails(root, db, queue, { decorative = false } = {}) {
    if (!db?.getStockPhotoIndex) return;
    const group = kind => ({ kind, nodes:new Map(), edits:new Map() });
    if (stock?.db !== db) stock = { db, plant:group('plant'), shop:group('shop') };
    const visit = stock;
    for (const g of [visit.plant, visit.shop]) g.nodes.clear();
    for (const node of root.querySelectorAll('[data-thumb]')) {
      if (decorative) node.setAttribute('aria-hidden', 'true');
      const g = visit[node.dataset.thumb], id = node.dataset.key;
      if (!g.nodes.has(id)) g.nodes.set(id, []);
      g.nodes.get(id).push(node);
      // The photography filters already fetched the exact current gallery.
      const row = queue?.rows?.get(id);
      if (row) g.edits.set(id, (row.imageUrls || [row.imageUrl]).filter(Boolean));
    }
    for (const g of [visit.plant, visit.shop]) {
      const paint = () => {
        if (stock !== visit) return;
        for (const id of g.nodes.keys()) paintGroup(g, id);
        const retry = root.querySelector('#refreshThumbs');
        if (retry) retry.textContent = [visit.plant, visit.shop].some(v=>v.failed && v.nodes.size) ? 'Retry photos' : 'Refresh photos';
      };
      paint();
      if (queue || !g.nodes.size || g.started) continue;
      g.started = true;
      db.getStockPhotoIndex(g.kind).then(index => { g.index = index; }, () => { g.failed = true; }).then(paint);
    }
  }

  async function resizeImage(file) {
    if (!file || !file.size || file.size > MAX_INPUT_BYTES) throw error('Choose a photo smaller than 30 MB.');
    const type = String(file.type || '').toLowerCase();
    if (!(type ? /^image\/(jpeg|png|webp|heic|heif)$/.test(type) : /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || ''))) {
      throw error('Choose a JPEG, PNG, WebP or phone photo.');
    }
    const source = URL.createObjectURL(file);
    const img = new Image();
    try {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(error('This phone could not open that photo. Try a JPEG or take another photo.'));
        img.src = source;
      });
      const width = img.naturalWidth, height = img.naturalHeight;
      if (!width || !height || width * height > 100000000) throw error('That photo is too large to prepare on this device. Choose a smaller image.');
      const canvas = document.createElement('canvas');
      let edge = MAX_EDGE;
      // Always draw a fresh JPEG: never upload the original file or its EXIF metadata.
      for (let pass = 0; pass < 5; pass++) {
        const scale = Math.min(1, edge / Math.max(width, height));
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext('2d');
        if (!context) throw error('Photo preparation is unavailable in this browser.');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        for (const quality of [0.88, 0.76, 0.64, 0.52]) {
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
          if (!blob || blob.type !== 'image/jpeg') throw error('Could not prepare this photo as a JPEG. Try another photo.');
          if (blob.size > 0 && blob.size <= MAX_BYTES) return { blob, width: canvas.width, height: canvas.height };
        }
        edge = Math.round(edge * 0.8);
      }
      throw error('Could not make that photo small enough. Try a simpler or smaller photo.');
    } finally { img.onload = img.onerror = null; URL.revokeObjectURL(source); }
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function discard(state) {
    if (state.draft) URL.revokeObjectURL(state.draft.url);
    state.draft = null;
  }
  function resultFor(state, result, slot) {
    if (!result || (state.hero ? result.category : result.itemId) !== state.item.id
        || (state.hero && slot && result.categoryId !== state.current.categoryId)
        || (state.plant && (slot || result.eligible) && (result.species !== state.item.scientificName || result.plantSize !== state.item.plantSize))
        || (state.plant && slot && result.speciesId !== state.current.speciesId)
        || typeof result.eligible !== 'boolean' || typeof result.published !== 'boolean'
        || (slot && (!state.plant && !state.hero && result.slot === undefined ? 1 : result.slot) !== slot)
        || (result.imageUrl !== null && result.imageUrl !== '' && !imageURL(result.imageUrl))) {
      throw error('Could not confirm the current shop photo.', 'unavailable');
    }
    // A publish response describes just its own position, including on a replay.
    // Leave the other positions untouched, even when replacing the main shot.
    const urls = slot ? state.current.imageUrls.slice() : result.imageUrls || [result.imageUrl, null, null];
    if (slot) urls[slot - 1] = result.imageUrl;
    if (!Array.isArray(urls) || urls.length !== 3 || urls.some(url => url != null && url !== '' && !imageURL(url))) {
      throw error('Could not confirm the current shop photos.', 'unavailable');
    }
    return { ...result, imageUrl: urls[0], imageUrls: urls, eligible: result.eligible && result.published === true };
  }
  const currentUrl = state => state.current.imageUrls[state.slot - 1];
  const slotName = slot => slot === 1 ? 'Main photo' : 'Photo ' + slot;
  async function load(state) {
    state.phase = 'loading'; state.message = 'Checking the current ' + state.subject + ' photo…'; draw(state);
    try {
      state.current = resultFor(state, await state.db[state.read](state.item.id));
      syncThumb(state);
      while (state.slot > 1 && !state.current.imageUrls[state.slot - 2]) state.slot--;
      state.phase = 'idle';
      state.message = state.current.eligible ? '' : state.hero
        ? 'This slide is unavailable. No homepage photos were changed.'
        : state.plant
        ? 'This plant and pot size are unavailable on Plants of Place. No photos were changed.'
        : 'Photos can be published only for existing active products in the shop. This item has not been changed.';
    } catch (_) {
      state.phase = 'load_error'; state.message = 'Could not check the ' + state.subject + ' photo. Check your connection and try again.';
    }
    draw(state);
  }
  async function select(state, input, slot) {
    const file = input.files && input.files[0]; input.value = '';
    if (!file || state.slot !== slot || !['idle', 'draft', 'invalid'].includes(state.phase)) return;
    state.phase = 'processing'; state.message = 'Preparing a smaller photo on this device…'; draw(state);
    try {
      const prepared = await api.resizeImage(file);
      if (!prepared || !prepared.blob || prepared.blob.type !== 'image/jpeg' || !prepared.blob.size || prepared.blob.size > MAX_BYTES) {
        throw error('Could not prepare a photo small enough to upload.');
      }
      discard(state);
      state.draft = { ...prepared, slot, url: URL.createObjectURL(prepared.blob), operationId: crypto.randomUUID(), expectedImageUrl: currentUrl(state) };
      state.phase = 'draft'; state.message = 'Preview only. Nothing has been uploaded yet.';
    } catch (failure) {
      state.phase = state.draft ? 'draft' : 'idle';
      state.message = failure.code === 'invalid_argument' ? failure.message : 'Could not prepare that photo. Try another photo.';
    }
    draw(state);
    if (state.phase === 'draft' && document.activeElement === document.body) state.host.querySelector('[data-photo-action="publish"]')?.focus();
  }
  async function publish(state) {
    if (!state.draft || !['draft', 'uncertain'].includes(state.phase)) return;
    const draft = state.draft;
    state.phase = 'publishing'; state.progress = null; state.message = 'Publishing photo. Keep this page open…'; draw(state);
    try {
      const result = resultFor(state, await state.db[state.write](state.item.id, {
        ...(state.hero ? { categoryId: state.current.categoryId } : {}),
        ...(state.plant ? { speciesId: state.current.speciesId, species: state.item.scientificName, plantSize: state.item.plantSize } : {}),
        slot: draft.slot, blob: draft.blob, operationId: draft.operationId, expectedImageUrl: draft.expectedImageUrl,
      }, value => {
        if (state.phase !== 'publishing') return;
        state.progress = typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;
        state.message = ({ preparing: 'Preparing the photo upload…', uploading: 'Uploading the photo…', publishing: 'Publishing the ' + state.subject + ' photo…' })[value] || 'Publishing photo. Keep this page open…';
        draw(state);
      }), draft.slot);
      state.current = result; syncThumb(state); discard(state); state.phase = 'idle';
      state.message = !result.published
        ? 'Your earlier photo was saved, but this item is no longer published on ' + state.site + '.'
        : result.superseded
        ? 'Your earlier photo was published, but another steward has since replaced it. The current photo is shown below.'
        : state.hero
        ? 'Photo published. Customers will see the new ' + state.item.name + ' photo when they next open the shop.'
        : 'Photo published to ' + state.site + '. Customers will see it when the catalogue next loads.';
      if (result.published && !state.hero) {
        const target = state.plant ? { species: state.item.scientificName, plantSize: state.item.plantSize } : {};
        window.dispatchEvent(new CustomEvent(state.plant ? 'gs-plant-photo-published' : 'gs-product-photo-published', {
          detail: { itemId: state.item.id, ...target, slot: draft.slot, imageUrl: result.imageUrls[draft.slot - 1] },
        }));
      }
    } catch (failure) {
      if (failure.code === 'conflict') {
        state.phase = 'conflict'; state.message = (state.hero ? 'This slide' : 'This listing or its photo') + ' changed while you were working. Reload the current photo, then choose again. Your photo has not replaced the newer one.';
      } else if (failure.code === 'invalid_argument' && !draft.uncertain) {
        state.phase = 'invalid'; state.message = 'The photo could not be published. Cancel this preview and choose another photo, or ask Tyson to check the ' + (state.hero ? 'slide.' : 'listing.');
      } else {
        draft.uncertain = true;
        state.phase = 'uncertain'; state.message = 'Could not confirm whether the photo was published. Retry this same photo to check the result; do not start another upload yet.';
      }
    }
    draw(state);
  }
  function draw(state) {
    const host = state.host;
    if (!host || !host.isConnected) return;
    host.replaceChildren(); host.className = 'product-photos';
    const title = state.hero ? state.item.name : state.plant ? 'Plants of Place photos' : 'Shop photos';
    host.setAttribute('aria-label', title);
    host.setAttribute('aria-busy', String(['loading', 'processing', 'publishing'].includes(state.phase)));
    host.append(element('h3', title));
    const size = state.plant && (window.GSPlantPicker?.formatLabel(state.item.plantSize) || state.item.plantSize);
    if (state.plant) host.append(element('strong', state.item.scientificName + ' · ' + size));
    const status = element('p', state.message, 'note'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); host.append(status);
    const actions = element('div', undefined, 'actions');
    function button(label, handler, disabled = false, name = '') {
      const b = element('button', label, 'btn ghost'); b.type = 'button'; b.disabled = disabled;
      if (name) b.dataset.photoAction = name;
      b.onclick = handler; actions.append(b); return b;
    }
    function preview(url, caption, parent = host) {
      const figure = element('figure'); const img = element('img');
      img.referrerPolicy = 'no-referrer'; img.alt = caption + ': ' + state.item.name;
      img.src = url; figure.append(img, element('figcaption', caption)); parent.append(figure);
    }
    if (state.phase === 'load_error') { button('Retry photo check', () => load(state), false, 'reload'); host.append(actions); return; }
    if (!state.current || !state.current.eligible || state.phase === 'loading') return;
    if (state.hero) {
      const images = element('div', undefined, 'homepage-images');
      preview(imageURL(currentUrl(state)) || homepage.get(state.item.id).photo, 'Current', images);
      if (state.draft) preview(state.draft.url, 'Preview', images);
      host.append(images);
      if (state.draft) host.append(element('p', 'Publishing changes only the ' + state.item.name + ' slide on the shop homepage.', 'note'));
    } else drawGallery(state, preview, size);
    drawActions(state, actions, button);
  }
  function drawGallery(state, preview, size) {
    const host = state.host, urls = state.current.imageUrls;
    const positions = element('div', undefined, 'filters');
    positions.setAttribute('role', 'group'); positions.setAttribute('aria-label', 'Choose a ' + state.subject + ' photo');
    for (let slot = 1; slot <= 3; slot++) {
      const filled = !!urls[slot - 1], waiting = slot > 1 && !urls[slot - 2];
      const control = element('button', slot === 1 ? 'Main' : slotName(slot), 'chip');
      control.type = 'button'; control.dataset.photoSlot = String(slot);
      control.setAttribute('aria-pressed', String(slot === state.slot));
      control.disabled = waiting || state.phase !== 'idle';
      control.style.cssText = 'min-height:54px;flex:1 1 0;padding:7px 4px;line-height:1.35';
      const detail = element('span', filled ? 'Published' : waiting ? 'Locked' : 'Add');
      detail.style.cssText = 'display:block;font-size:12px;opacity:.82';
      control.append(detail);
      control.onclick = () => {
        if (waiting || state.phase !== 'idle') return;
        state.slot = slot; state.message = ''; draw(state);
        host.querySelector('[data-photo-slot="' + slot + '"]')?.focus({ preventScroll: true });
      };
      positions.append(control);
    }
    host.append(positions);
    if (imageURL(currentUrl(state))) preview(imageURL(currentUrl(state)), slotName(state.slot) + ' on ' + state.site);
    if (state.draft) preview(state.draft.url, slotName(state.draft.slot) + ' preview');
    const tip = state.draft
      ? 'Publishing makes this photo public on ' + state.site + '. ' + (state.plant ? 'This change applies to ' + size + ' only.' : 'Only the selected photo changes.')
      : !urls[0] && state.plant ? 'Add the main photo for this size first. Other pot sizes have their own photos.'
      : !urls[0] ? 'Add the main photo first. This is the cover customers see in the shop.'
      : !currentUrl(state) ? 'Take or choose a photo for this view. The main photo stays on the cover.'
      : !urls[1] ? 'The main photo is the cover. Select Photo 2 to add another view.'
      : !urls[2] ? 'Select Photo 3 to add a third view. The main photo stays on the cover.'
      : 'Select a photo to replace it. The main photo is the cover.';
    host.append(element('p', tip, 'note'));
  }
  function drawActions(state, actions, button) {
    const host = state.host;
    if (state.phase === 'publishing') {
      const progress = element('progress'); progress.max = 100;
      progress.setAttribute('aria-label', 'Photo upload progress');
      if (state.progress !== null) progress.value = state.progress;
      host.append(progress);
    }
    const locked = ['loading', 'processing', 'publishing', 'uncertain', 'conflict'].includes(state.phase);
    // The normal file picker supports a photo library, files and the camera
    // on supported phones. Keep a direct camera shortcut beside it.
    const imageLabel = state.draft ? 'Choose again' : !state.hero && currentUrl(state) ? 'Change image' : 'Add image';
    for (const [label, camera] of [[imageLabel, false], ['Take photo', true]]) {
      const input = element('input'); input.type = 'file'; input.accept = 'image/*'; input.hidden = true;
      input.setAttribute('aria-label', label);
      if (camera) input.setAttribute('capture', 'environment');
      const slot = state.slot;
      input.onchange = () => select(state, input, slot); host.append(input);
      const control = button(label, () => input.click(), locked, camera ? 'camera' : 'library');
      if (!camera && !state.draft) control.className = 'btn';
    }
    if (state.draft) {
      if (state.phase === 'conflict') {
        button('Reload current photo', () => { discard(state); load(state); }, false, 'reload');
      } else {
        const publishLabel = state.phase === 'uncertain' ? 'Retry same photo' : currentUrl(state) ? 'Replace photo' : 'Publish photo';
        const b = button(publishLabel, () => publish(state), !['draft', 'uncertain'].includes(state.phase), 'publish'); b.className = 'btn';
        button('Cancel photo', () => { discard(state); state.phase = 'idle'; state.message = 'Photo preview cancelled. The current photo is unchanged.'; draw(state); }, locked, 'cancel');
      }
    }
    host.append(actions);
  }

  function mount(host, { item, hero, canWrite, db }) {
    if (!host) return;
    host.replaceChildren();
    // Partially identified plants must never reach the shop RPC.
    const plant = !!(item?.scientificName || item?.plantSize);
    if (hero !== undefined && (!homepage.has(hero) || item)) { host.hidden = true; return; }
    const read = hero ? 'getHeroPhoto' : plant ? 'getPlantPhoto' : 'getStoreProductPhoto';
    const write = hero ? 'publishHeroPhoto' : plant ? 'publishPlantPhoto' : 'publishStoreProductPhoto';
    if (hero) item = { id:hero, name:homepage.get(hero).name };
    if (!canWrite || !item?.id || item.archived || (plant && (!item.scientificName || !item.plantSize)) || !db
        || typeof db[read] !== 'function' || typeof db[write] !== 'function') { host.hidden = true; return; }
    host.hidden = false;
    const identity = plant ? JSON.stringify([item.id, item.scientificName, item.plantSize]) : (hero ? 'homepage:' : 'item:') + item.id;
    let items = states.get(db); if (!items) { items = new Map(); states.set(db, items); }
    // Reclaim completed editors; never discard a selected or uncertain upload.
    for (const [key, old] of items) {
      if (key !== identity && !old.draft && ['idle', 'load_error'].includes(old.phase)) items.delete(key);
    }
    let state = items.get(identity);
    if (!state) {
      state = { host, db, item, plant, hero, read, write, subject: hero ? 'homepage' : plant ? 'plant' : 'shop',
        site: hero ? 'the shop homepage' : plant ? 'Plants of Place' : 'the shop',
        slot: 1, phase: 'loading', message: '', current: null, draft: null };
      items.set(identity, state); load(state);
    } else {
      state.host = host; state.item = item;
      // Read fresh eligibility/current photo whenever an idle editor reopens.
      if (state.phase === 'idle' || state.phase === 'load_error') load(state); else draw(state);
    }
  }
  const api = { mount, mountThumbnails, resetThumbnails, resizeImage, MAX_EDGE, MAX_BYTES };
  window.GSProductPhotos = api;
})();
