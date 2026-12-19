/* ═══════════════════════════════════════════════════════════════════════════
   1.10.0 — Worker per la mano col palmo e l'inquadratura automatica (vision110.js)
   Il lavoro vero è in vision110-core.js (lo stesso che gira sulla pagina se qui
   non c'è WebGL). Messaggi:
     → { type:'init', base, task:'face'|'gesture' }   ← { type:'ready', task } | { type:'error', task, message }
     → { type:'frame', task, id, bitmap, ts }           ← { type:'result', task, id, box?, name?, score? }
   ═══════════════════════════════════════════════════════════════════════════ */
import { init, run } from './vision110-core.js';

self.onmessage = async (e) => {
  const m = e.data || {};
  if (m.type === 'init') {
    try { await init(m.base, m.task); self.postMessage({ type: 'ready', task: m.task }); }
    catch (err) { self.postMessage({ type: 'error', task: m.task, message: String(err?.message || err) }); }
    return;
  }
  if (m.type === 'frame') self.postMessage({ type: 'result', task: m.task, id: m.id, ...(await run(m.task, m.bitmap, m.ts)) });
};
