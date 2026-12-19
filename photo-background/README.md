# Counter photo processing

The browser requests these files only for the main photo of an Object. The photo stays on the device until a steward publishes the selected preview. For a change limited to frame.mjs, refresh both import URLs in product-photos.js with the first 12 characters of the file’s SHA-256 and refresh the script tag in index.html. For changes to the worker, model or runtime, version the whole directory and update its imports.

The module worker runs U²-NetP locally with ONNX Runtime Web. It predicts an outline from two 320 × 320 views. The canvas lights the original pixels from the upper left and projects the silhouette down and right across a clay background (#e6ceb9). Automatic and manually refined outlines use the same 1200 × 1500 frame. The upload endpoint receives only the steward's selected JPEG. A failed worker, slow connection, clipped edge or weak outline keeps the original view available.

## Third-party files in v1

- [U²-NetP](https://github.com/xuebinqin/U-2-Net) by Qin et al., Apache 2.0. See U2NET-LICENSE.txt. The [ONNX weights distributed by rembg](https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx) are unmodified. Their SHA-256 is checked in test/main-backdrop.test.js. See REMBG-LICENSE.txt.
- [ONNX Runtime Web 1.22.0](https://www.npmjs.com/package/onnxruntime-web/v/1.22.0) by Microsoft, MIT. The WebAssembly-only runtime, SIMD module and binary are from the npm distribution. A blank line in the module has been trimmed. See ORT-LICENSE.txt and ORT-ThirdPartyNotices.txt.
