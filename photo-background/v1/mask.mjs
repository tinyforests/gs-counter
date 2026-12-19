// Only the downsampled image reaches this worker. Model and runtime are
// served by Counter. No pixels, credentials or product details leave the device.
import * as ort from './ort.wasm.min.mjs';

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = new URL('./', import.meta.url).href;
const SIZE = 320, N = SIZE * SIZE;

// A second, mirrored view helps keep irregular edges such as pot feet.
async function predict(session, rgba) {
  const rgb = new Float32Array(N * 3);
  let peak = 1;
  for (let i = 0; i < rgba.length; i += 4) peak = Math.max(peak, rgba[i], rgba[i + 1], rgba[i + 2]);
  for (let p = 0; p < N; p++) {
    const i = 4 * p;
    rgb[p] = (rgba[i] / peak - 0.485) / 0.229;
    rgb[N + p] = (rgba[i + 1] / peak - 0.456) / 0.224;
    rgb[2 * N + p] = (rgba[i + 2] / peak - 0.406) / 0.225;
  }
  const output = session.outputNames[0];
  const tensor = new ort.Tensor('float32', rgb, [1,3,SIZE,SIZE]);
  const results = await session.run({[session.inputNames[0]]:tensor}, [output]);
  const mask = new Float32Array(results[output].data);
  if (mask.length !== N) throw new Error('Invalid response');
  return mask;
}

self.onmessage = async ({data: {rgba, mirrored, pad}}) => {
  try {
    if (rgba.length !== N * 4) throw new Error('Invalid preview dimensions');
    const session = await ort.InferenceSession.create(new URL('./u2netp.onnx', import.meta.url).href, {
      executionProviders:['wasm'], graphOptimizationLevel:'all',
    });
    const mask = await predict(session, rgba);
    const scale = (SIZE - 2*pad) / SIZE;
    const mirror = await predict(session, mirrored);
    for (let p = 0; p < N; p++) {
      const x = SIZE - 1 - pad - Math.floor(((p % SIZE) + .5) * scale);
      const y = pad + Math.floor((Math.floor(p / SIZE) + .5) * scale);
      const a = mask[p], b = mirror[y * SIZE + x];
      mask[p] = .25 * (a + b) + .5 * Math.max(a, b);
    }
    self.postMessage(mask, [mask.buffer]);
  } catch (_) {
    self.postMessage(null);
  }
};
