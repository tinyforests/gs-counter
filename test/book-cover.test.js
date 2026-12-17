const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Minimal pixel canvas for exercising the real detection and resampling loops.
class Canvas {
  constructor(width = 0, height = 0) { this.width = width; this.height = height; }
  getContext() { return this; }
  createImageData(width, height) { return {width, height, data:new Uint8ClampedArray(width * height * 4)}; }
  getImageData() { return this.image; }
  drawImage(other) {
    assert.equal(this.width, other.width);
    assert.equal(this.height, other.height);
    this.image = other.image;
  }
  fillRect(x,y,w,h) {
    if (!this.image) this.image = this.createImageData(this.width, this.height);
    assert.equal(this.fillStyle, '#d8e1cb');
    for (let j = y; j < y+h; j++) for (let i = x; i < x+w; i++) {
      const p = 4 * (j * this.width + i);
      this.image.data[p] = 216; this.image.data[p+1] = 225;
      this.image.data[p+2] = 203; this.image.data[p+3] = 255;
    }
  }
  putImageData(image,x,y) {
    this.placed = {x,y,w:image.width,h:image.height};
    for (let j = 0; j < image.height; j++) {
      const start = j * 4 * image.width;
      this.image.data.set(image.data.subarray(start, start + 4 * image.width), 4 * ((y+j) * this.width + x));
    }
  }
  pixel(x,y) {const p = 4 * (y * this.width + x); return Array.from(this.image.data.slice(p,p+4));}
}

const sandbox = {window:{},document:{createElement(type) {assert.equal(type, 'canvas'); return new Canvas();}}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../product-photos.js'), 'utf8'), sandbox);
const {detect,render} = sandbox.window.GSBookCover;
const straight = [[60,48],[228,48],[228,300],[60,300]];
function photo(points = straight, ink = true) {
  const canvas = new Canvas(288,360);
  canvas.image = canvas.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const inside = points.length && points.every(([a,b], i) => {
      const [c,d] = points[(i+1)%4];
      return (c-a)*(y-b) >= (d-b)*(x-a);
    });
    const grain = Math.round(4 * Math.sin(x/3 + y/20));
    const table = [152+grain,103+grain,55+grain,255];
    const line = ink && ((x > 83 && x < 209 && y < 205 && y > 95 && y%12 < 4) || x === 130);
    canvas.image.data.set(inside ? line ? [16,18,12,255] : [55,102,180,255] : table, 4 * (y*canvas.width+x));
  }
  return canvas;
}
for (const [name, points] of [
  ['a cloth book with printed lines',straight],
  ['a skewed dust jacket',[[54,51],[216,46],[229,294],[46,305]]],
  ['a rotated book',[[81,31],[245,60],[201,309],[37,280]]]
]) {
  test('finds all four outer edges of ' + name, () => {
    const canvas = photo(points);
    const found = detect(canvas);
    assert.equal(found?.length,4);
    found.forEach(([x,y], i) => {
      const [u,v] = points[i];
      assert.ok(Math.hypot(x * canvas.width-u, y * canvas.height-v) < 5, JSON.stringify(found));
    });
  });
}
test('does not guess on an empty table, a partial cover or a tiny image', () => {
  assert.equal(detect(photo([])), null);
  assert.equal(detect(photo([[-16,32],[214,32],[214,301],[-16,301]],false)), null);
  assert.equal(detect(new Canvas(64,64)), null);
});
test('dense texture with no clear change in background does not trigger a crop', () => {
  const source = photo([]);
  let seed = 17;
  for (let i = 0; i < source.image.data.length; i += 4) {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    source.image.data.set([seed >>> 24, seed >>> 16 & 255, seed >>> 8 & 255, 255], i);
  }
  assert.equal(detect(source), null);
});
test('frames the original pixels at 80% height on sage and never modifies the source', () => {
  const canvas = photo(straight,false);
  const source = canvas.image.data.slice();
  const result = render(canvas, detect(canvas));
  assert.equal(result.width,1200); assert.equal(result.height,1500);
  assert.equal(result.placed.y,150); assert.equal(result.placed.h,1200);
  assert.ok(Math.abs(result.placed.w - 800) < 12);
  assert.ok(Math.abs(result.placed.x - 200) < 6);
  assert.deepEqual(result.pixel(20,20),[216,225,203,255]);
  assert.deepEqual(result.pixel(600,750),[55,102,180,255]);
  assert.deepEqual(canvas.image.data,source);
});
test('manual coordinates outside the photograph or crossing each other cannot produce an upload', () => {
  const source = photo();
  for (const points of [null, [], [[.1,.1],[.9,.9],[.9,.1],[.1,.9]],
    [[0,0],[1,0],[1,1],[1,1]], [[0,0],[1,0],[1,1],[0,NaN]], [[0,0],[1,0],[1,1],[0,1.2]]]) {
    assert.throws(() => render(source, points), /corners/);
  }
});
