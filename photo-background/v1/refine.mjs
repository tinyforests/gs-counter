// Keep brush strokes in source coordinates, independent of the displayed size.
export function mountRefiner({host, source, mask, category, onApply, onCancel}) {
  const {width:w, height:h} = source;
  const edge = Math.min(w, h);
  const editor = document.createElement('div');
  editor.innerHTML = `
    <div class="filters" role="group" aria-label="Edit edges">
      <button type="button" class="chip" aria-pressed="true">Restore</button>
      <button type="button" class="chip" aria-pressed="false">Erase</button>
      <button type="button" class="chip" disabled>Undo</button>
      <button type="button" class="chip" disabled>Reset</button>
    </div>
    <label class="row note">Brush size
      <input type="range" min="1" max="25" value="6" style="min-width:0;flex:1;height:44px;accent-color:var(--accent)">
    </label>
    <div style="margin:auto;position:relative;overflow:hidden">
      <canvas tabindex="0" style="display:block;width:100%;touch-action:none;cursor:crosshair;user-select:none"
        aria-label="Photo brush. Move with the arrow keys. Hold Shift for larger steps. Press Space to paint."></canvas>
      <span hidden aria-hidden="true" style="position:absolute;pointer-events:none;transform:translate(-50%,-50%);aspect-ratio:1;border:1px solid white;box-shadow:0 0 0 1px black;border-radius:50%"></span>
    </div>
    <p class="note" role="status"></p>
    <div class="actions">
      <button type="button" class="btn ghost">Cancel</button>
      <button type="button" class="btn">Preview changes</button>
    </div>`;
  const [restore, erase, undo, reset, cancel, apply] = editor.querySelectorAll('button');
  const slider = editor.querySelector('input'), ring = editor.querySelector('span');
  const status = editor.querySelector('[role=status]'), view = editor.querySelector('canvas');
  view.parentElement.style.maxWidth = `min(540px, ${60 * w / h}svh)`;
  view.style.background = category === 'tools' ? '#3d4535' : '#e6ceb9';
  view.width = w; view.height = h;
  const display = view.getContext('2d');
  const strokes = [];
  let base = mask, erasing = false, busy = false, pointer = null, frame = 0;
  let x = w / 2, y = h / 2;
  const diameter = () => edge * Number(slider.value) / 100;
  function cursor() {
    ring.hidden = false;
    ring.style.left = 100 * x / w + '%';
    ring.style.top = 100 * y / h + '%';
    ring.style.width = 100 * diameter() / w + '%';
  }
  function brush(ctx, stroke) {
    ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = stroke.size;
    ctx.stroke(stroke.path);
  }
  function drawMask(ctx) {
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(base, 0, 0);
    for (const stroke of strokes) brush(ctx, stroke);
  }
  function redraw() {
    undo.disabled = busy || !strokes.length;
    reset.disabled = busy || (!strokes.length && base === mask);
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      drawMask(display);
      display.globalCompositeOperation = 'source-in';
      display.drawImage(source, 0, 0);
      display.globalCompositeOperation = 'destination-over';
      display.globalAlpha = .2;
      display.drawImage(source, 0, 0);
      display.globalAlpha = 1;
    });
  }
  function start() {
    // Keep the latest 24 strokes. Flatten older strokes onto a private copy.
    if (strokes.length === 24) {
      if (base === mask) {
        base = mask.cloneNode();
        base.getContext('2d').drawImage(mask, 0, 0);
      }
      brush(base.getContext('2d'), strokes.shift());
    }
    const path = new Path2D();
    path.moveTo(x, y);
    path.lineTo(x + .001, y);
    strokes.push({path, size:diameter(), erase:erasing});
    status.textContent = '';
    redraw();
  }
  function locate(event) {
    const rect = view.getBoundingClientRect();
    x = (event.clientX - rect.left) * w / rect.width;
    y = (event.clientY - rect.top) * h / rect.height;
    cursor();
  }
  view.onpointerdown = event => {
    if (busy || pointer !== null || event.button !== 0) return;
    view.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    locate(event); start();
  };
  view.onpointermove = event => {
    if (busy || (pointer !== null && pointer !== event.pointerId)) return;
    locate(event);
    if (pointer !== null) { strokes.at(-1).path.lineTo(x, y); redraw(); }
  };
  view.onpointerup = view.onpointercancel = view.onlostpointercapture = event => {
    if (pointer === event.pointerId) { pointer = null; ring.hidden = true; }
  };
  view.onpointerleave = view.onblur = () => { ring.hidden = true; };
  view.onfocus = slider.oninput = cursor;
  view.onkeydown = event => {
    if (busy || pointer !== null) return;
    const delta = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]}[event.key];
    if (delta) {
      const step = edge * (event.shiftKey ? .03 : .003);
      x = Math.min(w, Math.max(0, x + delta[0] * step));
      y = Math.min(h, Math.max(0, y + delta[1] * step));
    } else if (event.key === ' ' || event.key === 'Enter') start();
    else return;
    event.preventDefault(); cursor();
  };
  restore.onclick = erase.onclick = event => {
    erasing = event.currentTarget === erase;
    restore.setAttribute('aria-pressed', String(!erasing));
    erase.setAttribute('aria-pressed', String(erasing));
  };
  undo.onclick = () => { if (pointer === null) { strokes.pop(); redraw(); } };
  reset.onclick = () => { if (pointer === null) { strokes.length = 0; base = mask; redraw(); } };
  cancel.onclick = () => onCancel();
  apply.onclick = async () => {
    if (pointer !== null || busy) return;
    busy = true;
    for (const control of editor.querySelectorAll('button,input')) control.disabled = true;
    status.textContent = 'Preparing preview…';
    try {
      const result = mask.cloneNode();
      drawMask(result.getContext('2d'));
      await onApply(result);
    } catch {
      busy = false;
      for (const control of editor.querySelectorAll('button,input')) control.disabled = false;
      status.textContent = 'Could not prepare this preview. Check the edges and try again.';
      redraw();
    }
  };
  host.append(editor);
  redraw();
}
