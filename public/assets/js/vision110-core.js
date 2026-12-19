/* ═══════════════════════════════════════════════════════════════════════════
   1.10.0 — Riconoscimento per mano col palmo e inquadratura automatica.
   Lo usa il worker (vision110-worker.js); se nel worker non c'è WebGL (Firefox
   senza accelerazione grafica, macchine virtuali) vision110.js lo carica sulla
   pagina, come fanno sfondi ed effetti viso. Ogni compito carica solo il suo
   modello, la prima volta che serve.
   ═══════════════════════════════════════════════════════════════════════════ */
const IN_WORKER = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope; // eslint-disable-line no-undef
let bootP = null, vision = null, fileset = null, factory = null, base = '';
const made = {}; // compito → Promise<rilevatore>

// MediaPipe legge i fotogrammi con WebGL anche quando calcola su CPU: senza, non trova niente
function hasGL() {
  try {
    const ok = (t) => { const c = (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas')).getContext(t); c?.getExtension('WEBGL_lose_context')?.loseContext(); return !!c; };
    return ok('webgl2') || ok('webgl');
  } catch (_) { return false; }
}
function boot(b) {
  base = b;
  return bootP || (bootP = (async () => {
    if (!hasGL()) throw new Error('WebGL non disponibile' + (IN_WORKER ? ' nel worker' : ''));
    vision = await import(`${b}/mediapipe_tasks/vision_bundle.mjs`);
    if (IN_WORKER) {
      // nel worker a moduli serve la variante "module" del caricatore (Firefox non la prende da solo)
      factory = (await import(`${b}/mediapipe_tasks/wasm/vision_wasm_module_internal.js`)).default;
      fileset = await vision.FilesetResolver.forVisionTasks(`${b}/mediapipe_tasks/wasm`, true);
    } else fileset = await vision.FilesetResolver.forVisionTasks(`${b}/mediapipe_tasks/wasm`);
  })().catch((e) => { bootP = null; throw e; }));
}
function make(task) {
  return made[task] || (made[task] = (async () => {
    const face = task === 'face';
    const C = face ? vision.FaceDetector : vision.GestureRecognizer;
    const opts = (d) => ({
      // viso: modello «full range», trova il viso anche da lontano (lo «short range» solo da vicino)
      baseOptions: { modelAssetPath: `${base}/mediapipe_tasks/${face ? 'blaze_face_full_range.tflite' : 'gesture_recognizer.task'}`, delegate: d },
      runningMode: 'VIDEO',
      ...(face ? { minDetectionConfidence: 0.5 } : { numHands: 1 }),
      ...(IN_WORKER && d === 'GPU' && typeof OffscreenCanvas !== 'undefined' ? { canvas: new OffscreenCanvas(1, 1) } : {}),
    });
    const go = (d) => { if (factory) self.ModuleFactory = factory; return C.createFromOptions(fileset, opts(d)); }; // tasks-vision la azzera dopo ogni uso
    try { return await go('GPU'); } catch (_) { return await go('CPU'); }
  })().catch((e) => { made[task] = null; throw e; }));
}

export async function init(b, task) { await boot(b); await make(task); }
/** Un fotogramma → { box:[x,y,w,h] (0-1) } per il viso, { name, score } per il gesto. Chiude la bitmap. */
export async function run(task, bmp, ts) {
  const out = {};
  try {
    const d = await made[task];
    if (task === 'face') {
      const b = d.detectForVideo(bmp, ts)?.detections?.[0]?.boundingBox;
      if (b) out.box = [b.originX / bmp.width, b.originY / bmp.height, b.width / bmp.width, b.height / bmp.height];
    } else {
      const g = d.recognizeForVideo(bmp, ts)?.gestures?.[0]?.[0];
      if (g) { out.name = g.categoryName; out.score = g.score; }
    }
  } catch (_) { /* fotogramma saltato */ }
  try { bmp?.close?.(); } catch (_) { }
  return out;
}
