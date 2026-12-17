/* Local cover framing. A photo is only a candidate if it has four long,
   continuous edges making a plausible book. No network or image synthesis. */
(() => {
  'use strict';
  const PROXY_EDGE = 380;
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  // Orient both searches the same way. For a vertical edge the position along
  // the line is y, and the distance across it is x. Swap those for horizontal.
  function scan(image, vertical) {
    const {data, width, height} = image;
    const across = vertical ? width : height, along = vertical ? height : width;
    const step = vertical ? 4 : 4 * width, stride = vertical ? 4 * width : 4;
    const edges = new Float32Array(across * along);
    for (let y = 0; y < along; y++) {
      for (let x = 2; x < across - 2; x++) {
        const i = y * stride + x * step;
        let contrast = 0;
        for (let c = i; c < i + 3; c++) {
          const delta = data[c + step] + data[c + 2 * step] - data[c - step] - data[c - 2 * step];
          contrast = Math.max(contrast, Math.abs(delta));
        }
        // Cap high contrast so small lettering doesn't outweigh a cloth spine.
        edges[y * across + x] = Math.min(1, Math.max(0, (contrast - 12) / 72));
      }
    }

    // Vote for the most continuous lines on either side of the centre.
    const candidates = [[], []];
    const votes = new Float32Array(across);
    for (let k = -18; k <= 18; k++) {
      const slope = k / 50;
      votes.fill(0);
      let samples = 0;
      for (let y = Math.floor(along * .28); y < along * .72; y += 2) {
        samples++;
        const offset = Math.round((y - along / 2) * slope);
        const begin = Math.max(1, 2 - offset), end = Math.min(across - 1, across - 2 - offset);
        const start = y * across + offset;
        for (let x = begin; x < end; x++) votes[x] += edges[start + x];
      }
      for (let x = 2; x < across - 2; x++) {
        const radius = Math.abs(x / across - .5);
        if (radius < .09 || votes[x] < .25 * samples || votes[x] < votes[x - 1] || votes[x] <= votes[x + 1]) continue;
        const score = votes[x] / samples + .4 * radius;
        candidates[Number(x > across / 2)].push({slope, x, score});
      }
    }
    const sides = candidates.map(lines => {
      const chosen = [];
      for (const line of lines.sort((a, b) => b.score - a.score)) {
        if (chosen.some(l => Math.abs(l.x - line.x) < 5 && Math.abs(l.slope - line.slope) < .09)) continue;
        chosen.push(line);
        if (chosen.length === 8) break;
      }
      return chosen;
    });
    const pairs = [];
    for (const a of sides[0]) for (const b of sides[1]) {
      if (Math.abs(a.slope - b.slope) < .2 && b.x - a.x > across * .31) pairs.push([a, b]);
    }
    function support(p, q) {
      const n = 44;
      let sum = 0;
      for (let j = 0; j < n; j++) {
        const t = (j + .5) / n;
        const x = Math.round((1 - t) * p[0] + t * q[0]), y = Math.round((1 - t) * p[1] + t * q[1]);
        const i = vertical ? y * across + x : x * across + y;
        sum += Math.max(edges[i - 1], edges[i], edges[i + 1]);
      }
      return sum / n;
    }
    return {pairs, support};
  }

  function corners(image) {
    const {width, height} = image;
    const vertical = scan(image, true), horizontal = scan(image, false);
    function meet(a, b) {
      const x = (a.x - width / 2 + (b.x - height / 2) * a.slope) / (1 - a.slope * b.slope);
      return [x + width / 2, b.x + x * b.slope];
    }
    let result = null, best = 0;
    for (const [l, r] of vertical.pairs) for (const [t, b] of horizontal.pairs) {
      const skew = Math.abs(l.slope + r.slope + t.slope + b.slope) / 2;
      if (skew > .18) continue;
      const w = (r.x - l.x) / width, h = (b.x - t.x) / height;
      const ratio = w * width / (h * height);
      if (ratio < .4 || ratio > 1.3 || w * h < .16) continue;
      const shape = [meet(l,t), meet(r,t), meet(r,b), meet(l,b)];
      if (shape.some(([x,y]) => x < 2 || y < 2 || x > width - 3 || y > height - 3)) continue;
      const [tl, tr, br, bl] = shape;
      const sides = [vertical.support(tl,bl), vertical.support(tr,br), horizontal.support(tl,tr), horizontal.support(bl,br)];
      if (Math.min(...sides) < .38) continue;
      const mean = sides.reduce((s, x) => s + x, 0) / 4;
      if (mean < .62) continue;
      const offCentre = Math.abs((l.x + r.x) / width - 1) + Math.abs((t.x + b.x) / height - 1);
      // Favour the outside of the jacket over its inset artwork or a border.
      const score = mean + .34 * (w + h) - .18 * offCentre - .4 * skew;
      if (score > best) { best = score; result = shape; }
    }
    return result;
  }

  // Resolve the small proxy's rounding errors at the original resolution.
  // Use medians so a torn corner, a shadow or a printed rule near one edge
  // cannot move that whole edge. A positive offset points into the book.
  function refine(image, shape) {
    const {width, height, data} = image;
    const scale = Math.max(width, height) / PROXY_EDGE;
    const radius = Math.ceil(4 * scale), gap = Math.max(1, Math.round(.65 * scale));
    const median = a => a.sort((x,y) => x-y)[Math.floor(a.length / 2)];
    const shifts = shape.map(([x,y], i) => {
      const [u,v] = shape[(i+1)%4];
      const dx = u - x, dy = v - y;
      const length = Math.hypot(dx,dy);
      const nx = -dy / length, ny = dx / length;
      const samples = [];
      for (let n = 0; n < 48; n++) {
        const t = .06 + .88 * n / 47;
        const a = x + t * dx, b = y + t * dy;
        let best = 22, offset = 0;
        for (let r = -radius; r <= radius; r++) {
          const x1 = Math.floor(a + nx * (r-gap)), y1 = Math.floor(b + ny * (r-gap));
          const x2 = Math.floor(a + nx * (r+gap)), y2 = Math.floor(b + ny * (r+gap));
          if (x1 < 0 || x2 < 0 || x1 >= width || x2 >= width || y1 < 0 || y2 < 0 || y1 >= height || y2 >= height) continue;
          const j = 4 * (width * y1 + x1), k = 4 * (width * y2 + x2);
          const delta = Math.max(Math.abs(data[j] - data[k]), Math.abs(data[j+1] - data[k+1]), Math.abs(data[j+2] - data[k+2]));
          const score = delta * (1 - .35 * Math.abs(r) / radius);
          if (score > best) { best = score; offset = r; }
        }
        samples.push(offset);
      }
      const slope = median(samples.slice(0,24).map((s,j) => (samples[j+24] - s) * 47 / (24 * .88)));
      const centre = median(samples.map((s,j) => s - slope * (.88 * j / 47 - .44))) + .55 * scale;
      const shift = t => {
        const amount = Math.min(radius, Math.max(-radius, centre + t * slope));
        return [nx * amount, ny * amount];
      };
      return [shift(-.5), shift(.5)];
    });
    return shape.map(([x,y],i) => {
      const [dx,dy] = shifts[i][0], [ex,ey] = shifts[(i+3)%4][1];
      return [(x+dx+ex)/width, (y+dy+ey)/height];
    });
  }

  // Texture alone can resemble a rectangle. Check for a sustained change
  // across the proposed edge that is stronger than the surrounding surface.
  function distinctEdges({width, height, data}, points) {
    const gap = Math.max(2, Math.max(width, height) / 180);
    const shape = points.map(([x,y]) => [x * width, y * height]);
    const scores = shape.map(([x,y], i) => {
      const [u,v] = shape[(i+1)%4], dx = u-x, dy = v-y, length = Math.hypot(dx,dy);
      const nx = -dy * gap / length, ny = dx * gap / length;
      let strong = 0;
      for (let j = 0; j < 64; j++) {
        const t = .05 + .90 * j / 63;
        const index = r => {
          const a = Math.floor(x + dx * t + nx * r), b = Math.floor(y + dy * t + ny * r);
          return a < 0 || b < 0 || a >= width || b >= height ? -1 : 4 * (a + width * b);
        };
        const outer = index(-3), near = index(-1.15), inner = index(.8);
        if (outer < 0 || near < 0 || inner < 0) continue;
        let edge = 0, background = 0;
        for (let c = 0; c < 3; c++) {
          edge = Math.max(edge, Math.abs(data[inner+c] - data[near+c]));
          background = Math.max(background, Math.abs(data[outer+c] - data[near+c]));
        }
        if (edge > 20 && edge > 1.8 * background) strong++;
      }
      return strong / 64;
    });
    return Math.min(...scores) > .18 && scores.reduce((n,s) => n+s,0) > 2.4;
  }

  // The surrounding UI can use the same ordered corners for manual adjustment.
  // Normalised [x,y] pairs are clockwise, starting with the top left corner.
  function detect(canvas) {
    const {width, height} = canvas;
    if (Math.min(width,height) < 100) return null;
    const scale = Math.min(1, PROXY_EDGE / Math.max(width, height));
    const small = document.createElement('canvas');
    small.width = Math.round(width * scale); small.height = Math.round(height * scale);
    const context = small.getContext('2d', {willReadFrequently:true});
    context.drawImage(canvas, 0, 0, small.width, small.height);
    const shape = corners(context.getImageData(0, 0, small.width, small.height));
    if (!shape) return null;
    const scaled = shape.map(([x,y]) => [(x + .5) * width / small.width, (y + .5) * height / small.height]);
    const image = canvas.getContext('2d').getImageData(0, 0, width, height);
    const points = refine(image, scaled);
    return points.every(p => p.every(v => v >= 0 && v <= 1)) && distinctEdges(image, points) ? points : null;
  }

  function render(canvas, points) {
    const {width, height} = canvas;
    if (!Array.isArray(points) || points.length !== 4 || points.some(p => !Array.isArray(p) || p.length !== 2 ||
        p.some(n => !Number.isFinite(n) || n < 0 || n > 1))) throw new Error('Check the four corners of the cover.');
    const p = points.map(([x,y]) => [x * (width - 1), y * (height - 1)]);
    for (let i = 0; i < 4; i++) {
      const a = p[i], b = p[(i+1)%4], c = p[(i+2)%4];
      if ((b[0]-a[0]) * (c[1]-b[1]) - (b[1]-a[1]) * (c[0]-b[0]) < .01 * width * height)
        throw new Error('Check the four corners of the cover.');
    }
    const [tl,tr,br,bl] = p;
    const ratio = (distance(tl,tr) + distance(bl,br)) / (distance(tl,bl) + distance(tr,br));
    // Match the shop's 4:5 frames. Allow a wider jacket to fit within 90%
    // of the frame width instead of clipping its sides or stretching it.
    const h = Math.round(Math.min(1200, 1080 / ratio)), w = Math.round(h * ratio);
    const out = document.createElement('canvas');
    out.width = 1200; out.height = 1500;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#d8e1cb';
    ctx.fillRect(0, 0, out.width, out.height);
    const left = Math.round((out.width - w)/2), top = Math.round((out.height - h)/2);
    ctx.shadowColor = 'rgba(35,42,23,.21)';
    ctx.shadowOffsetX = 4; ctx.shadowOffsetY = 12; ctx.shadowBlur = 20;
    ctx.fillRect(left, top, w, h);

    // Resample directly from the photograph. Interpolating both edge positions
    // on each row takes out camera tilt without rebuilding letters or artwork.
    const source = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    const cover = ctx.createImageData(w, h);
    const stride = width * 4;
    for (let j = 0; j < h; j++) {
      const v = (j + .5) / h;
      const x0 = tl[0] + v * (bl[0] - tl[0]), y0 = tl[1] + v * (bl[1] - tl[1]);
      const dx = (tr[0] + v * (br[0] - tr[0]) - x0) / w, dy = (tr[1] + v * (br[1] - tr[1]) - y0) / w;
      for (let i = 0; i < w; i++) {
        const x = x0 + (i + .5) * dx, y = y0 + (i + .5) * dy;
        const ix = Math.floor(x), iy = Math.floor(y);
        const fx = x - ix, fy = y - iy;
        const src = 4 * (iy * width + ix), dest = 4 * (j * w + i);
        for (let c = 0; c < 3; c++) {
          const k = src + c;
          cover.data[dest + c] = (1 - fy) * ((1 - fx) * source[k] + fx * source[k+4]) +
            fy * ((1 - fx) * source[k+stride] + fx * source[k+stride+4]);
        }
        cover.data[dest + 3] = 255;
      }
    }
    ctx.putImageData(cover, left, top);
    return out;
  }
  window.GSBookCover = {detect, render};
})();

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

  const licencePaths = {
    'cc-by-3.0-au':'licenses/by/3.0/au/', 'cc-by-3.0':'licenses/by/3.0/',
    'cc-by':'licenses/by/4.0/', 'cc-by-sa':'licenses/by-sa/4.0/', cc0:'publicdomain/zero/1.0/',
  };
  function botanicalReference(photo) {
    if (typeof photo?.url !== 'string' || typeof photo.attribution !== 'string') return;
    const { url, license, attribution } = photo;
    let small = url, source, sourceURL;
    if (Object.hasOwn(photo, 'ala_id')) {
      const id = photo.ala_id;
      if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
          || !['cc-by-3.0-au','cc-by-3.0','cc-by','cc0'].includes(license)) return;
      if (url !== 'https://plantsofplace.com/media/botanical/' + id + '.jpg') return;
      source = 'Atlas of Living Australia';
      sourceURL = 'https://images.ala.org.au/image/' + id;
    } else {
      const match = /^https:\/\/inaturalist-open-data\.s3\.amazonaws\.com\/photos\/([1-9]\d*)\/medium\.(jpe?g)$/i.exec(url);
      if (!match || !Number.isSafeInteger(photo.photo_id) || String(photo.photo_id) !== match[1]
          || !['cc-by','cc-by-sa','cc0'].includes(license)) return;
      small = url.replace('/medium.', '/small.');
      source = 'iNaturalist';
      sourceURL = 'https://www.inaturalist.org/photos/' + photo.photo_id;
    }
    const licence = license.toUpperCase().replaceAll('-', ' ');
    const note = typeof photo.note === 'string' ? photo.note.trim() : '';
    return { url, small, source, sourceURL, licenceURL:'https://creativecommons.org/' + licencePaths[license],
      credit:attribution + ' · ' + licence + (note ? ' · ' + note : '') };
  }

  // Share the public catalogue's exact species keys. No stock or staff data
  // travels to Plants of Place, including when the steward searches by tag.
  let referenceRequest;
  function loadReferences() {
    if (!window.fetch) return Promise.resolve(new Map());
    if (!referenceRequest) referenceRequest = (async () => {
      const index = new Map();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const response = await window.fetch('https://plantsofplace.com/data/plant-images.json', {
          credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal:controller.signal,
        });
        if (!response.ok) return index;
        const { photos } = await response.json();
        for (const [name, photo] of Object.entries(photos || {})) {
          const reference = botanicalReference(photo);
          if (reference) index.set(name, reference);
        }
      } catch (_) { /* Offline: continue using the size-specific studio albums. */ }
      finally { clearTimeout(timer); }
      return index;
    })();
    return referenceRequest;
  }

  // Validate studio uploads separately from the public reference index.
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

  function paintThumb(node, status, urls = [], reference) {
    const kind = node.dataset.thumb;
    const src = reference?.small || (urls.length && coverURL(urls[0], kind));
    const fallback = status;
    if (reference) status = 'photo';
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
        photo:reference ? 'Botanical reference · ' + reference.credit
          : urls.length + (urls.length === 1 ? ' photo' : ' photos') }[status];
      node.title = label;
      node.setAttribute('aria-label', label);
      delete node.dataset.count;
    }
    if (status === 'empty') {
      node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h4l2-3h6l2 3h4v13H3Z"/><circle cx="12" cy="13" r="4"/></svg>';
    } else if (status === 'photo') {
      const img = new Image();
      img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
      img.onerror = () => {
        if (img.parentNode !== node) return;
        if (reference && img.src !== reference.url) img.src = reference.url;
        else if (reference && urls.length) paintThumb(node, fallback, urls);
        else paintThumb(node, 'broken');
      };
      if (!decorative && urls.length > 1) node.dataset.count = String(urls.length);
      node.append(img);
      img.src = src;
    }
  }

  // Cache per Stock or Sale visit. The staff editor identifies each item by
  // UUID. Public plant covers are indexed by exact species and size instead.
  let stock = null;
  function resetThumbnails() { stock = null; referenceRequest = null; }
  function paintGroup(group, id) {
    const nodes = group.nodes.get(id);
    if (!nodes) return;
    const lookup = group.kind === 'plant' ? nodes[0].dataset.plantKey : id;
    const reference = group.references?.get(nodes[0].dataset.species);
    const urls = group.edits.has(id) ? group.edits.get(id) : group.index?.get(lookup);
    const status = urls?.length ? 'photo' : urls === null ? 'unlisted' : urls ? 'empty'
      : group.failed ? 'error' : !group.index ? 'pending' : group.kind === 'plant' ? 'empty' : 'unlisted';
    for (const node of nodes) {
      if (group.loadingReferences) paintThumb(node, 'pending');
      else paintThumb(node, status, urls || [], reference);
    }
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
      if (g.kind === 'plant' && g.nodes.size && !g.references && !g.loadingReferences) {
        g.loadingReferences = true;
        loadReferences().then(index => {
          g.references = index;
          g.loadingReferences = false;
          paint();
        });
      }
      paint();
      if (queue || !g.nodes.size || g.started) continue;
      g.started = true;
      db.getStockPhotoIndex(g.kind).then(index => { g.index = index; }, () => { g.failed = true; }).then(paint);
    }
  }

  async function jpeg(canvas) {
    for (const quality of [0.88, 0.76, 0.64, 0.52]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob || blob.type !== 'image/jpeg') throw error('Could not prepare this photo as a JPEG. Try another photo.');
      if (blob.size > 0 && blob.size <= MAX_BYTES) return { blob, width: canvas.width, height: canvas.height };
    }
    return null;
  }

  async function prepareBook(source, original) {
    // Preserve a metadata-free alternative for open pages and detail shots.
    // Only the selected version is ever sent to the normal upload endpoint.
    const book = { original, framed: null, points: null };
    if (window.GSBookCover) {
      try {
        book.points = window.GSBookCover.detect(source);
        if (book.points) book.framed = await jpeg(window.GSBookCover.render(source, book.points));
      } catch (_) { /* An unreadable edge must never prevent a normal upload. */ }
    }
    return { ...(book.framed || original), book };
  }

  async function prepareBackdrop(source, original, category, signal) {
    const backdrop = { original, category, framed:null };
    const unchanged = () => ({ ...original, backdrop });
    if (signal?.aborted) return unchanged();
    try {
      const module = import('./photo-background/v1/frame.mjs?v=d9900e40e469');
      const { getMask, render } = signal ? await Promise.race([module, new Promise(resolve => {
        signal.addEventListener('abort', () => resolve({}), {once:true});
      })]) : await module;
      if (signal?.aborted) return unchanged();
      const mask = await getMask(source, category, signal);
      if (!mask || signal?.aborted) return unchanged();
      const output = render(source, category, mask);
      const framed = output && await jpeg(output);
      if (!framed || signal?.aborted) return unchanged();
      // Keep drafts lightweight when several editors are open. Only the
      // current JPEG can ever be submitted by the existing publish action.
      backdrop.mask = await new Promise(resolve => mask.toBlob(resolve, 'image/png'));
      backdrop.framed = framed;
      return { ...framed, backdrop };
    } catch (_) { return unchanged(); }
  }

  async function resizeImage(file, frameBook = false, category = null, signal) {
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
        const context = canvas.getContext('2d', {willReadFrequently:frameBook});
        if (!context) throw error('Photo preparation is unavailable in this browser.');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        const prepared = await jpeg(canvas);
        if (prepared) {
          if (frameBook) return await prepareBook(canvas, prepared);
          if (category === 'objects' || category === 'tools') return await prepareBackdrop(canvas, prepared, category, signal);
          return prepared;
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
  const isBook = state => !state.hero && !state.plant && state.current?.category === 'books';
  const mainBackdrop = (state, slot) => !state.hero && !state.plant && slot === 1
    && ['objects', 'tools'].includes(state.current?.category) ? state.current.category : null;
  const colourName = category => category === 'objects' ? 'clay' : 'green';
  function previewMessage(draft) {
    if (draft.backdrop) {
      const { original, framed, category } = draft.backdrop;
      if (!framed) return 'Original photo ready. For a cut-out, try one item on a plain surface with space all around it.';
      return draft.blob === original.blob ? 'Original photo selected. The background will stay as photographed.'
        : 'Main photo on ' + colourName(category) + '. Check the edges before publishing.';
    }
    if (!draft.book) return 'Preview only. Nothing has been uploaded yet.';
    if (!draft.book.framed) return window.GSBookCover
      ? 'We couldn’t find all four edges. Set the corners, retake the photo or use this full view.'
      : 'Cover framing is unavailable. Refresh Counter to try again, or use this full view.';
    return draft.blob === draft.book.framed.blob
      ? 'Cover preview on sage. Check the edges and lettering before publishing.'
      : 'Full photo preview. The sage frame will not be applied.';
  }
  function switchPreview(state, version) {
    const draft = state.draft;
    // Never change the bytes bound to an existing publication attempt.
    if (!draft || draft.uncertain || !['draft', 'adjusting', 'refining'].includes(state.phase)) return;
    const url = URL.createObjectURL(version.blob);
    URL.revokeObjectURL(draft.url);
    Object.assign(draft, version, {url, operationId:crypto.randomUUID()});
    state.phase = 'draft';
    state.message = previewMessage(draft);
    draw(state);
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
    return { ...result, category: slot ? state.current.category : result.category,
      imageUrl: urls[0], imageUrls: urls, eligible: result.eligible && result.published === true };
  }
  const currentUrl = state => state.current.imageUrls[state.slot - 1];
  const slotName = slot => slot === 1 ? 'Main photo' : 'Photo ' + slot;
  async function load(state) {
    state.phase = 'loading'; state.message = 'Checking the current ' + state.subject + ' photo…'; draw(state);
    if (state.plant) loadReferences().then(index => {
      state.reference = index.get(state.item.scientificName);
      if (state.reference && state.phase === 'idle') draw(state);
    });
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
    const category = mainBackdrop(state, slot);
    state.processor = category && window.AbortController ? new AbortController() : null;
    const timer = state.processor && setTimeout(() => state.processor?.abort(), 40000);
    state.phase = 'processing';
    state.message = category ? 'Separating the item from its background on this device. The first preview can take a little longer…'
      : isBook(state) ? 'Finding the cover edges on this device…' : 'Preparing a smaller photo on this device…';
    draw(state);
    try {
      const prepared = await api.resizeImage(file, isBook(state), category, state.processor?.signal);
      if (!prepared || !prepared.blob || prepared.blob.type !== 'image/jpeg' || !prepared.blob.size || prepared.blob.size > MAX_BYTES) {
        throw error('Could not prepare a photo small enough to upload.');
      }
      discard(state);
      state.draft = { ...prepared, slot, url: URL.createObjectURL(prepared.blob), operationId: crypto.randomUUID(), expectedImageUrl: currentUrl(state) };
      state.phase = 'draft'; state.message = previewMessage(state.draft);
    } catch (failure) {
      state.phase = state.draft ? 'draft' : 'idle';
      state.message = failure.code === 'invalid_argument' ? failure.message : 'Could not prepare that photo. Try another photo.';
    }
    clearTimeout(timer);
    state.processor = null;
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
        : state.plant
        ? 'Photo published to Plants of Place for this size. The botanical reference is shown when available.'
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
      return figure;
    }
    if (state.phase === 'load_error') { button('Retry photo check', () => load(state), false, 'reload'); host.append(actions); return; }
    if (!state.current || !state.current.eligible || state.phase === 'loading') return;
    if (state.phase === 'refining') {
      refineBackdrop(state, host, status);
      return;
    }
    if (state.phase === 'adjusting') {
      adjustCover(state, button, status);
      host.append(actions);
      return;
    }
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
    if (state.reference) {
      const ref = state.reference;
      const figure = preview(ref.url, 'Botanical reference · ' + ref.credit);
      const source = element('a', ref.source);
      source.href = ref.sourceURL;
      const licence = element('a', 'Licence');
      licence.href = ref.licenceURL;
      for (const link of [source, licence]) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
      figure.querySelector('figcaption').append(' · ', source, ' · ', licence);
      host.append(element('p', 'Studio photos · ' + size, 'note'));
    }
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
    if (isBook(state) && state.phase === 'idle') {
      host.append(element('p', 'For a sage background, photograph one closed book from above. Leave a strip of plain tabletop around all four edges.', 'note'));
    }
    if (mainBackdrop(state, state.slot) && state.phase === 'idle') {
      host.append(element('p', 'For a ' + colourName(state.current.category) + ' background, photograph one item on a plain surface with space around it. Photos 2 and 3 keep their original backgrounds.', 'note'));
    }
    if (imageURL(currentUrl(state)) && !state.draft?.backdrop) preview(imageURL(currentUrl(state)), slotName(state.slot) + (state.reference ? ' · ' + size : ' on ' + state.site));
    if (state.draft) preview(state.draft.url, slotName(state.draft.slot) + ' preview');
    const tip = state.draft
      ? 'Publishing makes this photo public on ' + state.site + '. ' + (state.plant ? 'This change applies to ' + size + ' only.' : 'Only the selected photo changes.')
      : state.reference ? 'Studio photos are saved for this size. The botanical reference stays on Plants of Place and in Counter.'
      : !urls[0] && state.plant ? 'Add the main photo for this size first. Other pot sizes have their own photos.'
      : !urls[0] ? 'Add the main photo first. This is the cover customers see in the shop.'
      : !currentUrl(state) ? 'Take or choose a photo for this view. The main photo stays on the cover.'
      : !urls[1] ? 'The main photo is the cover. Select Photo 2 to add another view.'
      : !urls[2] ? 'Select Photo 3 to add a third view. The main photo stays on the cover.'
      : 'Select a photo to replace it. The main photo is the cover.';
    host.append(element('p', tip, 'note'));
  }
  // Only used when a steward asks to correct an edge or framing is uncertain.
  // Keep the previous preview intact until all four corners are accepted.
  function adjustCover(state, button, status) {
    const {book} = state.draft, {original} = book;
    const corners = (book.points || [[.17,.1],[.83,.1],[.83,.9],[.17,.9]]).map(pair => [...pair]);
    const stage = element('div', undefined, 'book-corners');
    stage.style.aspectRatio = original.width + ' / ' + original.height;
    stage.style.maxWidth = Math.min(440, 480 * original.width / original.height) + 'px';
    const img = element('img');
    img.alt = 'Set cover edges for ' + state.item.name;
    img.draggable = false;
    const url = URL.createObjectURL(original.blob);
    img.onload = () => { URL.revokeObjectURL(url); apply.disabled = false; };
    img.onerror = () => { URL.revokeObjectURL(url); status.textContent = 'Could not open this photo. Return to the preview and choose another.'; };
    const ns = 'http://www.w3.org/2000/svg';
    const overlay = document.createElementNS(ns, 'svg'), outline = document.createElementNS(ns, 'polygon');
    overlay.setAttribute('viewBox', '0 0 100 100');
    overlay.setAttribute('preserveAspectRatio', 'none');
    overlay.setAttribute('aria-hidden', 'true');
    outline.setAttribute('vector-effect', 'non-scaling-stroke');
    overlay.append(outline);
    stage.append(img, overlay);
    state.host.append(stage);
    const clamp = n => Math.min(1, Math.max(0, n));
    ['Top left','Top right','Bottom right','Bottom left'].forEach((label, i) => {
      const handle = element('button');
      handle.type = 'button';
      handle.setAttribute('aria-label', label + ' corner');
      function place(x,y) {
        corners[i] = [clamp(x),clamp(y)];
        handle.style.left = 100 * corners[i][0] + '%';
        handle.style.top = 100 * corners[i][1] + '%';
        outline.setAttribute('points', corners.map(([x,y])=>[100*x,100*y].join(',')).join(' '));
      }
      place(...corners[i]);
      handle.onpointerdown = e => { handle.setPointerCapture(e.pointerId); };
      handle.onpointermove = e => {
        if (!handle.hasPointerCapture(e.pointerId)) return;
        const rect = stage.getBoundingClientRect();
        place((e.clientX - rect.left)/rect.width, (e.clientY - rect.top)/rect.height);
      };
      handle.onkeydown = e => {
        const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
        if (!delta) return;
        e.preventDefault();
        const step = e.shiftKey ? .025 : .003;
        place(corners[i][0] + delta[0]*step, corners[i][1] + delta[1]*step);
      };
      stage.append(handle);
    });
    const apply = button('Preview crop', async () => {
      if (apply.disabled || state.phase !== 'adjusting') return;
      apply.disabled = cancel.disabled = true;
      try {
        const source = element('canvas');
        source.width = original.width; source.height = original.height;
        source.getContext('2d', {willReadFrequently:true}).drawImage(img,0,0);
        const points = corners.map(pair=>[...pair]);
        const framed = await jpeg(window.GSBookCover.render(source, points));
        if (!framed) throw error('Try a smaller photo.');
        if (state.phase !== 'adjusting' || state.draft?.book !== book) return;
        book.points = points; book.framed = framed;
        switchPreview(state, framed);
      } catch (_) {
        status.textContent = 'Check all four corners. Keep them in order without crossing the edges.';
        apply.disabled = cancel.disabled = false;
      }
    }, true, 'apply-frame');
    apply.className = 'btn';
    const cancel = button('Back to preview', () => {
      state.phase = 'draft'; state.message = previewMessage(state.draft); draw(state);
    }, false, 'cancel-frame');
    img.src = url;
  }
  async function refineBackdrop(state, host, status) {
    const draft = state.draft, { backdrop } = draft;
    const active = () => state.phase === 'refining' && state.draft === draft && state.host === host && host.contains(status);
    const cancel = () => {
      if (!active()) return;
      state.phase = 'draft'; state.message = previewMessage(draft); draw(state);
    };
    try {
      const [{ mountRefiner }, { render }, source, mask] = await Promise.all([
        import('./photo-background/v1/refine.mjs'), import('./photo-background/v1/frame.mjs?v=d9900e40e469'),
        decodeCanvas(backdrop.original.blob), decodeCanvas(backdrop.mask),
      ]);
      if (!active()) return;
      status.textContent = 'Brush over the faint photo to restore missing parts or erase the background.';
      mountRefiner({host, source, mask, category:backdrop.category, onCancel:cancel, onApply:async next => {
        const output = render(source, backdrop.category, next);
        const framed = output && await jpeg(output);
        const saved = framed && await new Promise(resolve => next.toBlob(resolve, 'image/png'));
        if (!saved) throw new Error('Check the outline and try again.');
        if (!active()) return;
        Object.assign(backdrop, { framed, mask:saved });
        switchPreview(state, framed);
      }});
    } catch (_) {
      if (!active()) return;
      state.phase = 'draft'; state.message = 'Could not open the edge editor. Your preview is unchanged.'; draw(state);
    }
  }

  async function decodeCanvas(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const canvas = element('canvas'); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      return canvas;
    } finally { URL.revokeObjectURL(url); }
  }

  function drawActions(state, actions, button) {
    const host = state.host;
    if (state.phase === 'processing' && state.processor) {
      const skip = button('Use original', () => {
        skip.disabled = true;
        state.processor?.abort();
      }, false, 'skip-backdrop');
    }
    if (state.phase === 'draft' && state.draft?.backdrop?.framed) {
      const {original, framed, category, mask} = state.draft.backdrop;
      const showingFrame = state.draft.blob === framed.blob;
      button(showingFrame ? 'Use original' : 'Use ' + colourName(category) + ' background',
        () => switchPreview(state, showingFrame ? original : framed), false, 'toggle-backdrop');
      if (showingFrame && mask) button('Refine edges', () => {
        state.phase = 'refining'; state.message = 'Opening the edge editor…'; draw(state);
      }, false, 'refine-backdrop');
    }
    if (state.phase === 'draft' && state.draft?.book && window.GSBookCover) {
      const {original, framed} = state.draft.book;
      const showingFrame = framed && state.draft.blob === framed.blob;
      if (framed) button(showingFrame ? 'Use original' : 'Use sage frame',
        () => switchPreview(state, showingFrame ? original : framed), false, 'toggle-frame');
      button(framed ? 'Adjust corners' : 'Set corners', () => {
        state.phase = 'adjusting';
        state.message = 'Drag each marker to a corner of the book. You can also use the arrow keys.';
        draw(state);
      }, false, 'corners');
    }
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
