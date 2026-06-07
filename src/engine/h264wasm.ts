/**
 * h264wasm — software H.264 encoder (openh264, via h264-mp4-encoder).
 *
 * WHY: Many Chromium builds (notably Linux/headless, and the user's environment)
 * ship NO H.264/AVC *encoder* for WebCodecs, so mediabunny can only re-encode to
 * WebM (VP9/Opus) — which WhatsApp and many apps reject. This wraps a pure-WASM
 * openh264 encoder so we can produce a genuine H.264 stream on ANY browser, with
 * NO native encoder and NO ffmpeg. It encodes frame-by-frame (streaming), so it
 * never holds the whole uncompressed video in memory.
 *
 * The package ships an awkward "var HME = …" webpack-global web build, so instead
 * of importing it as a module we inject it as a classic <script> (its URL comes
 * from Vite's `?url`, and the WASM is base64-inlined in that file, so there's
 * nothing else to serve). It then exposes `window.HME.createH264MP4Encoder`.
 *
 * It outputs a complete *video-only* MP4 (openh264 + a tiny built-in muxer). The
 * caller (Exporter) demuxes those H.264 packets with mediabunny and re-muxes them
 * alongside an AAC audio track — so the encode happens exactly once.
 */

// Vite returns just the asset URL here; the 1.7 MB script itself is only fetched
// when we actually inject it (lazily, on first MP4 export needing software H.264).
import h264ScriptUrl from 'h264-mp4-encoder/embuild/dist/h264-mp4-encoder.web.js?url';

interface HMEEncoder {
  outputFilename: string;
  width: number;
  height: number;
  frameRate: number;
  kbps: number;
  speed: number;
  quantizationParameter: number;
  groupOfPictures: number;
  initialize(): void;
  addFrameRgba(buf: Uint8Array): void;
  finalize(): void;
  delete(): void;
  FS: { readFile(path: string): Uint8Array };
}

interface HMEGlobal {
  createH264MP4Encoder(): Promise<HMEEncoder>;
}

let _loadPromise: Promise<HMEGlobal> | null = null;

function loadHME(): Promise<HMEGlobal> {
  const w = globalThis as unknown as { HME?: HMEGlobal };
  if (w.HME) return Promise.resolve(w.HME);
  if (_loadPromise) return _loadPromise;
  _loadPromise = new Promise<HMEGlobal>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = h264ScriptUrl as string;
    script.onload = () => {
      if (w.HME) resolve(w.HME);
      else reject(new Error('h264-mp4-encoder loaded but did not expose HME'));
    };
    script.onerror = () => { _loadPromise = null; reject(new Error('Failed to load the H.264 software encoder')); };
    document.head.appendChild(script);
  });
  return _loadPromise;
}

/** True once the software encoder can be (or has been) loaded. Always true in a DOM. */
export function softwareH264Available(): boolean {
  return typeof document !== 'undefined';
}

export interface RawH264Encoder {
  /** Width/height the encoder was actually configured with (both forced even). */
  readonly width: number;
  readonly height: number;
  /** Add one composited frame. `rgba` length must be width*height*4. */
  addFrame(rgba: Uint8Array): void;
  /** Finish encoding and return the video-only H.264 MP4 bytes. Frees the encoder. */
  finish(): Uint8Array;
  /** Free the encoder without producing output (cancellation). */
  cancel(): void;
}

/**
 * Create a software H.264 encoder. openh264 requires even dimensions, so width and
 * height are floored to the nearest even number (exposed back via `.width/.height`
 * so the caller can size its canvas to match).
 */
export async function createRawH264Encoder(
  width: number,
  height: number,
  frameRate: number,
  kbps: number,
): Promise<RawH264Encoder> {
  const hme = await loadHME();
  const enc = await hme.createH264MP4Encoder();
  const w = Math.max(2, width & ~1);
  const h = Math.max(2, height & ~1);
  enc.width = w;
  enc.height = h;
  enc.frameRate = Math.max(1, Math.round(frameRate));
  enc.kbps = Math.max(1, Math.round(kbps));
  enc.speed = 4;           // openh264 0=best…10=fastest; 4 ≈ x264 "veryfast"
  enc.groupOfPictures = Math.max(1, Math.round(frameRate * 2)); // ~2 s keyframe interval
  enc.initialize();

  let done = false;
  return {
    width: w,
    height: h,
    addFrame(rgba: Uint8Array) {
      if (done) throw new Error('encoder already finished');
      enc.addFrameRgba(rgba);
    },
    finish(): Uint8Array {
      done = true;
      enc.finalize();
      const out = enc.FS.readFile(enc.outputFilename);
      // Copy out of the WASM heap before we free it.
      const bytes = out.slice();
      enc.delete();
      return bytes;
    },
    cancel() {
      if (done) return;
      done = true;
      try { enc.delete(); } catch { /* already gone */ }
    },
  };
}
