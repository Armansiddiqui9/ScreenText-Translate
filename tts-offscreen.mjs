/* ScreenText Translate: the neural voice engine (runs in the offscreen page, next to the OCR engine).
   Kokoro-82M, an open neural text-to-speech model, run on the GPU through WebGPU inside the browser. Nothing leaves the computer
   except the one-time download of the model files (from huggingface.co, once, then kept in the browser's cache).
   It only makes sound data: the page that is being read plays it (so it can pause, skip and follow along).

   Messages (all with target 'offscreen'):
     tts-status  -> { ok, state: 'none'|'loading'|'ready'|'error', progress 0-100, error, gpu, cached, mb }
     tts-load    -> starts the download / start-up (does not wait); watch it with tts-status
     tts-synth   { text, voice, speed } -> { ok, pcm: base64 of 16-bit samples, sr }
     tts-remove  -> forgets the model files (frees ~330 MB of disk) */
import { KokoroTTS, env } from './lib/tts/kokoro.web.js';

const BASE = chrome.runtime.getURL('lib/tts/');
env.wasmPaths = { mjs: BASE + 'ort-wasm-simd-threaded.jsep.mjs', wasm: BASE + 'ort-wasm-simd-threaded.jsep.wasm' };

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const MODEL_MB = 326;
let st = { state: 'none', progress: 0, error: '' };
let tts = null, loading = null, queue = Promise.resolve(), lastUse = 0;

const gpuOk = async () => { try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch (e) { return false; } };
const isCached = async () => {
  try { const c = await caches.open('transformers-cache'); return (await c.keys()).some((r) => /Kokoro-82M-v1\.0-ONNX\/resolve\/main\/onnx\/model\.onnx/.test(r.url)); } catch (e) { return false; }
};

function load() {
  if (tts) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    st = { state: 'loading', progress: 0, error: '' };
    if (!(await gpuOk())) throw new Error('This computer has no WebGPU graphics support, which the neural voice needs. Browser voices still work.');
    tts = await KokoroTTS.from_pretrained(MODEL, {
      dtype: 'fp32', device: 'webgpu',
      progress_callback: (p) => { // the model file is 99% of the download: its progress is the progress
        if (p && p.status === 'progress' && p.total > 5e7) st.progress = Math.min(99, Math.round((p.loaded / p.total) * 100));
      }
    });
    // the first run compiles the GPU programs (several seconds): pay for it now, not in the middle of a sentence
    await tts.generate('Ready.', { voice: 'af_heart' });
    st = { state: 'ready', progress: 100, error: '' };
  })().catch((e) => {
    tts = null;
    st = { state: 'error', progress: 0, error: String((e && e.message) || e) };
    throw e;
  }).finally(() => { loading = null; });
  loading.catch(() => {}); // the error is reported through tts-status
  return loading;
}

function pcm64(f32) {
  const i16 = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) { const s = Math.max(-1, Math.min(1, f32[i])); i16[i] = s < 0 ? s * 32768 : s * 32767; }
  const u8 = new Uint8Array(i16.buffer);
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}

// one sentence at a time (the GPU does one job at a time anyway); the caller asks a few ahead
function synth(text, voice, speed) {
  const job = queue.then(async () => {
    await load();
    lastUse = Date.now();
    const a = await tts.generate(String(text), { voice: voice || 'af_heart', speed: Math.min(2, Math.max(0.5, Number(speed) || 1)) });
    const d = a.audio;
    let peak = 0;
    for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (!(v <= peak)) peak = v; } // NaN-safe
    if (!(peak > 1e-4)) throw new Error('The voice produced no sound.');
    return { ok: true, pcm: pcm64(d), sr: a.sampling_rate };
  });
  queue = job.catch(() => {});
  return job;
}

// the offscreen page may be closed when it has been idle: not while the voice is loading or was used lately
globalThis.sttTtsBusy = () => !!loading || (st.state === 'ready' && Date.now() - lastUse < 10 * 60 * 1000);

chrome.runtime.onMessage.addListener((msg, _sender, send) => {
  if (!msg || msg.target !== 'offscreen' || typeof msg.type !== 'string' || !msg.type.startsWith('tts-')) return;
  (async () => {
    switch (msg.type) {
      case 'tts-status': return { ok: true, ...st, gpu: await gpuOk(), cached: await isCached(), mb: MODEL_MB };
      case 'tts-load': load(); return { ok: true };
      case 'tts-synth': return synth(msg.text, msg.voice, msg.speed);
      case 'tts-remove':
        tts = null; loading = null; st = { state: 'none', progress: 0, error: '' };
        try { await caches.delete('transformers-cache'); } catch (e) { /* nothing cached */ }
        return { ok: true };
      default: return { ok: false, error: 'unknown request' };
    }
  })().then(send, (e) => send({ ok: false, error: String((e && e.message) || e) }));
  return true;
});
