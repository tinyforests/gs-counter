// Match the book tile's 4:5 proportions, preserving the original object pixels.
const grounds = { objects:'#e6ceb9' };
const size = 320;

function canvas(width, height, read = false) {
  const node = document.createElement('canvas');
  node.width = width; node.height = height;
  return node.getContext('2d', {willReadFrequently:read});
}

function segment(source, signal, tool) {
  const view = canvas(size, size, true);
  view.drawImage(source, 0, 0, size, size);
  const rgba = view.getImageData(0, 0, size, size).data;
  // Full resolution in both views keeps the thin parts of a tool aligned.
  // For broader objects the second scale helps recover small feet and rims.
  const pad = tool ? 0 : 10;
  view.fillStyle = '#898477';
  view.fillRect(0, 0, size, size);
  view.translate(size, 0); view.scale(-1, 1);
  view.drawImage(source, pad, pad, size - 2*pad, size - 2*pad);
  const mirrored = view.getImageData(0, 0, size, size).data;
  return new Promise(resolve => {
    if (signal?.aborted) return resolve(null);
    const worker = new Worker(new URL('./mask.mjs', import.meta.url), {type:'module'});
    const stop = () => finish(null);
    const timer = setTimeout(stop, 35000);
    function finish(mask) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      worker.terminate();
      resolve(mask);
    }
    signal?.addEventListener('abort', stop, {once:true});
    worker.onmessage = event => finish(event.data);
    worker.onmessageerror = worker.onerror = stop;
    try { worker.postMessage({rgba, mirrored, pad}, [rgba.buffer, mirrored.buffer]); } catch (_) { stop(); }
  });
}

// A cropped-off subject, an indistinct silhouette or an almost empty frame
// should fall back to the original photo.
export function silhouette(mask, tool = false) {
  if (!mask || mask.length !== size * size) return null;
  let max = -Infinity, min = Infinity;
  for (const value of mask) {
    min = Math.min(min, value); max = Math.max(max, value);
  }
  if (!(max > .55 && max - min > .45)) return null;
  let left = size, top = size, right = 0, bottom = 0, area = 0, strong = 0;
  const alpha = new Uint8ClampedArray(mask.length);
  for (let i = 0; i < mask.length; i++) {
    const v = (mask[i] - min) / (max - min);
    alpha[i] = v * 255;
    if (v < (tool ? .4 : .29)) continue;
    const x = i % size, y = Math.floor(i / size);
    left = Math.min(x, left); right = Math.max(x, right);
    top = Math.min(y, top); bottom = Math.max(y, bottom);
    area++;
    if (v > (tool ? .82 : .86)) strong++;
  }
  if (left < 2 || top < 2 || right > size - 3 || bottom > size - 3 ||
      area < mask.length * .012 || area > mask.length * .87 || strong < .5 * area) return null;
  // Ignore isolated specks, without filling holes in handles or blades.
  const floor = tool ? 89 : 48;
  const seen = new Uint8Array(alpha.length), queue = new Int32Array(alpha.length);
  for (let i = 0; i < alpha.length; i++) {
    if (seen[i] || alpha[i] <= floor) continue;
    let count = 1;
    queue[0] = i; seen[i] = 1;
    for (let j = 0; j < count; j++) {
      const p = queue[j];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const q = p + dy*size + dx;
        if (alpha[q] > floor && !seen[q] && Math.abs(q%size - p%size) <= 1) {
          seen[q] = 1; queue[count++] = q;
        }
      }
    }
    if (count < Math.max(20, area * (tool ? .02 : .0015))) {
      for (let j = 0; j < count; j++) alpha[queue[j]] = 0;
    }
  }
  return {alpha, floor};
}

export async function getMask(source, category, signal) {
  if (!Object.hasOwn(grounds, category)) return null;
  const shape = silhouette(await segment(source, signal, false));
  if (!shape || signal?.aborted) return null;
  const {alpha, floor} = shape;
  const small = canvas(size, size), image = small.createImageData(size, size);
  for (let i = 0; i < alpha.length; i++) image.data[4*i+3] = alpha[i];
  small.putImageData(image, 0, 0);
  const {width, height} = source;
  const cut = canvas(width, height, true);
  cut.drawImage(small.canvas, 0, 0, width, height);
  const pixels = cut.getImageData(0, 0, width, height);
  for (let i = 3; i < pixels.data.length; i += 4) {
    pixels.data[i] = (pixels.data[i] - floor) * 4.25;
  }
  cut.putImageData(pixels, 0, 0);
  return cut.canvas;
}

// The principal light comes from the upper left. Estimate the roll-off at
// edges from coverage at two scales. Use a small map and interpolate it so
// lighting stays smooth without a full-size depth map on the steward's phone.
function lightMap(cut, box) {
  const side = 128, stride = side + 1;
  const {left, top, w, h} = box;
  const small = canvas(side, side, true);
  small.drawImage(cut.canvas, left, top, w, h, 0, 0, side, side);
  const px = small.getImageData(0, 0, side, side).data;
  const map = new Float32Array(stride * stride);
  const coverage = (x,y) => x<0 || x>=side || y<0 || y>=side ? 0 : px[4*(y*side+x)+3]/255;
  for (let y=0; y<=side; y++) for (let x=0; x<=side; x++) {
    const t = Math.max(0, Math.min(1, (x + .46*y)/side - .18));
    let gain = .73 - 1.13*t*t*(3 - 2*t);
    for (const d of [2, 5, 10, 17]) {
      gain += .043*(coverage(x+d,y)-coverage(x-d,y) +
        coverage(x,y+d)-coverage(x,y-d) +
        coverage(x+d,y+d)-coverage(x-d,y-d));
    }
    map[y*stride+x] = gain;
  }
  return (x,y) => {
    const u=x*side/w, v=y*side/h;
    const row=Math.floor(v)*stride+Math.floor(u), a=u%1, b=v%1;
    return (1-b)*((1-a)*map[row]+a*map[row+1]) +
      b*((1-a)*map[row+stride]+a*map[row+stride+1]);
  };
}

// Lift midtones towards the key light while protecting white paint and
// metal reflections. Never apply these adjustments to the category ground.
function lightSubject(cut, box) {
  const {left, top, w, h} = box;
  const light = lightMap(cut, box);
  const image = cut.getImageData(left,top,w,h), p = image.data;
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    const i=4*(y*w+x);
    if (!p[i+3]) continue;
    const luma=(.21*p[i]+.72*p[i+1]+.07*p[i+2])/255;
    const peak=Math.max(p[i],p[i+1],p[i+2])/255;
    const gain=light(x,y);
    const exposure=gain > 0 ? gain*(1-peak*peak)/(1+1.6*peak*peak) : gain*(.65+.35*luma);
    const contrast=.27*(luma-.39)*(1-peak);
    const lift=1+exposure+contrast;
    p[i] *= lift + .084*Math.abs(exposure);
    p[i+1] *= lift;
    p[i+2] *= lift - .132*Math.abs(exposure);
  }
  cut.putImageData(image,left,top);
}

// Work out a single frame for the item and its shadow, allowing more room
// for upright objects.
export function placement(w,h) {
  const shift = Math.min(h * .37, w * .64);
  const stretch = .91;
  const scale = Math.min(1170/h, 1080/Math.max(w, w*stretch+shift));
  const width=w*scale, height=h*scale, offset=shift*scale;
  const extra=Math.max(0,offset-(1-stretch)*width);
  return {x:(1200-width-extra)/2, y:(1500-height)/2, width, height, offset, stretch};
}

// Project the silhouette onto the sweep behind the piece and then back
// across the ground to meet the base. Preserve gaps within the silhouette.
// Use a shared alpha layer so the two parts never double the shadow density.
function castShadow(out, mask, box, pos) {
  const {left,top,w,h}=box;
  const {x,y,width,height,offset,stretch}=pos;
  const shadow=canvas(600,750);
  shadow.scale(.5,.5);
  shadow.translate(x,y);
  const bend = .82, wallEnd = .885;
  shadow.drawImage(mask,left,top,w,h*bend,offset,.23*height,stretch*width,(wallEnd-.23)*height);
  // At the base every contact point needs to meet its own shadow,
  // including widely spaced feet. Interpolate both sides of the sweep.
  const floor=(1-wallEnd)*height;
  const rows=Math.ceil(floor/2);
  for (let row=0; row<rows; row++) {
    const t=row/rows;
    const reach=(1-t)*(1-t*t);
    const from=top+h*(bend+(1-bend)*t);
    shadow.drawImage(mask,left,from,w,h*(1-bend)/rows,
      offset*reach,wallEnd*height+floor*t-.5,
      width*(1-(1-stretch)*reach),floor/rows+.5);
  }
  // Offset the source outside the output canvas so only the coloured
  // shadow falls on the page. This also works on phones without ctx.filter.
  out.save();
  out.shadowOffsetX=1800;
  out.shadowColor='rgba(49,17,0,.72)';
  out.shadowBlur=12;
  out.drawImage(shadow.canvas,-1800,0,1200,1500);
  out.restore();
  shadow.canvas.width=0;
}

// Use the same framing for automatic masks and the steward's corrections.
export function render(source, category, mask) {
  const {width, height} = source;
  if (!Object.hasOwn(grounds, category) || width !== mask.width || height !== mask.height) return null;
  const cut = canvas(width, height, true);
  cut.drawImage(mask, 0, 0);
  const pixels = cut.getImageData(0, 0, width, height).data;
  let left=width, top=height, right=0, bottom=0, area=0;
  for (let i=0; i<width*height; i++) {
    if (pixels[4*i+3] < 96) continue;
    const x=i%width, y=Math.floor(i/width);
    left=Math.min(x,left); top=Math.min(y,top);
    right=Math.max(x,right); bottom=Math.max(y,bottom);
    area++;
  }
  if (area < width*height*.005) return null;
  cut.globalCompositeOperation = 'source-in';
  cut.drawImage(source, 0, 0);
  const box = {left,top,w:right+1-left,h:bottom+1-top};
  lightSubject(cut, box);
  const pos = placement(box.w,box.h);
  const out = canvas(1200, 1500);
  out.fillStyle = grounds[category]; out.fillRect(0, 0, 1200, 1500);
  out.imageSmoothingQuality = 'high';
  castShadow(out, mask, box, pos);
  out.shadowColor='rgba(25,18,8,.31)';
  out.shadowBlur=10; out.shadowOffsetX=3; out.shadowOffsetY=6;
  out.drawImage(cut.canvas, left, top, box.w, box.h, pos.x, pos.y, pos.width, pos.height);
  cut.canvas.width=0;
  return out.canvas;
}
