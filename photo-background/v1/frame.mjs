// Match the book tile's 4:5 proportions, preserving the original object pixels.
const grounds = { objects:'#e6ceb9', tools:'#3d4535' };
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
  const tool = category === 'tools';
  const shape = silhouette(await segment(source, signal, tool), tool);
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
    pixels.data[i] = (pixels.data[i] - floor) * (tool ? 5 : 4.25);
  }
  cut.putImageData(pixels, 0, 0);
  return cut.canvas;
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
  const scale = Math.min(1080 / (right+1-left), 1200 / (bottom+1-top));
  const w = width * scale, h = height * scale;
  const out = canvas(1200, 1500);
  out.fillStyle = grounds[category]; out.fillRect(0, 0, 1200, 1500);
  out.imageSmoothingQuality = 'high';
  out.shadowColor = 'rgba(32, 29, 20, .20)';
  out.shadowBlur = 20; out.shadowOffsetX = 4; out.shadowOffsetY = 12;
  out.drawImage(cut.canvas, 600 - (left + right + 1) * scale / 2, 750 - (top + bottom + 1) * scale / 2, w, h);
  return out.canvas;
}
