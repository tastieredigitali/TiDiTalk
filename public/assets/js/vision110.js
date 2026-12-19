'use strict';
/**
 * 1.10.0 — Mano col palmo e inquadratura automatica (tutto nel browser, niente esce dal dispositivo).
 *
 * • Alza la mano col palmo: tieni il palmo aperto verso la camera per un secondo
 *   e la mano si alza; rifallo e si abbassa. Mentre lo tieni, sul tuo riquadro
 *   si riempie un cerchietto. Si accende in Impostazioni della chiamata → Audio
 *   e video (spento di partenza: un saluto con la mano non deve alzarla).
 * • Inquadratura automatica: la camera ti segue. Trova il viso (MediaPipe
 *   Face Detector, ~230 KB) e ritaglia/ingrandisce l'immagine con movimenti
 *   morbidi; se esci dall'inquadratura torna piano a tutta la scena. Gli altri
 *   vedono l'immagine già inquadrata; nel tuo riquadro vedi lo stesso taglio.
 *   Si aggancia al produttore video (room.js → wrapVideo / hookProducer), così
 *   vale anche con sfondo o effetto viso e dopo ogni cambio di camera.
 * Il riconoscimento gira in un worker (vision110-worker.js → vision110-core.js; sulla pagina se nel worker manca WebGL) e usa i modelli
 * che scarica setup-mediapipe.sh (aggiornati con l'aggiornamento notturno).
 */
(function () {
  const T = (s) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(s) : s;
  const toast = (m, ms) => window.showToast?.(m, ms || 2500);
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) { } },
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ═══ Worker condiviso ══════════════════════════════════════════════════════
  let worker = null, nextId = 1;
  const ready = {}, pending = new Map(), waiters = {}, onPage = {};
  const BASE = () => location.origin + '/assets/vendor';
  // nel worker non c'è WebGL (Firefox senza accelerazione, macchine virtuali): si lavora sulla pagina
  async function pageFallback(task, err) {
    if (!/WebGL/i.test(String(err && err.message))) throw err;
    const core = await import('/assets/js/vision110-core.js');
    await core.init(BASE(), task);
    onPage[task] = core;
  }
  function ensure(task) {
    if (ready[task]) return ready[task];
    ready[task] = new Promise((res, rej) => {
      try {
        if (!worker) {
          worker = new Worker('/assets/js/vision110-worker.js', { type: 'module' });
          worker.onmessage = (e) => {
            const m = e.data || {};
            if (m.type === 'result') { const p = pending.get(m.id); if (p) { pending.delete(m.id); p(m); } return; }
            const w = waiters[m.task]; if (!w) return;
            delete waiters[m.task];
            if (m.type === 'ready') w.res(); else w.rej(new Error(m.message || 'errore'));
          };
          worker.onerror = (e) => { Object.values(waiters).forEach(w => w.rej(new Error(e.message || 'worker'))); };
        }
        waiters[task] = { res, rej };
        worker.postMessage({ type: 'init', base: BASE(), task });
      } catch (e) { rej(e); }
    }).catch((e) => pageFallback(task, e)).catch((e) => { ready[task] = null; throw e; });
    return ready[task];
  }
  let lastTs = 0;
  async function detect(task, video, width) {
    if (!video || video.readyState < 2 || !video.videoWidth) return null;
    const bmp = await createImageBitmap(video, { resizeWidth: width, resizeHeight: Math.round(width * video.videoHeight / video.videoWidth), resizeQuality: 'low' });
    const id = nextId++, ts = Math.max(performance.now(), lastTs + 1); lastTs = ts;
    if (onPage[task]) return onPage[task].run(task, bmp, ts);
    return new Promise((res) => {
      const to = setTimeout(() => { pending.delete(id); res(null); }, 3000);
      pending.set(id, (m) => { clearTimeout(to); res(m); });
      worker.postMessage({ type: 'frame', task, id, bitmap: bmp, ts }, [bmp]);
    });
  }
  const camOn = () => typeof camOff !== 'undefined' && !camOff; // eslint-disable-line no-undef

  // ═══ Mano col palmo ════════════════════════════════════════════════════════
  const PALM = { gesture: 'Open_Palm', hold: 1000, minScore: 0.6 };
  let palmOn = ls.get('tdt_palm', '0') === '1', palmBusy = false, since = 0, lastSeen = 0, latched = false, palmTimer = null, palmFail = false;
  function palmRing(frac) {
    const tile = document.getElementById('video-local')?.closest('.video-tile');
    let r = tile?.querySelector(':scope > .tdt-palm');
    if (frac == null) { r?.remove(); return; }
    if (!tile) return;
    if (!r) {
      r = document.createElement('div'); r.className = 'tdt-palm'; r.setAttribute('aria-hidden', 'true');
      r.innerHTML = '<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15.5" class="bg"/><circle cx="18" cy="18" r="15.5" class="fg"/></svg><span>✋</span>';
      tile.appendChild(r);
    }
    r.querySelector('.fg').style.strokeDashoffset = String(97.4 * (1 - clamp(frac, 0, 1)));
  }
  async function palmTick() {
    if (!palmOn || palmBusy || document.hidden || !camOn()) { if (!palmOn || !camOn()) palmRing(null); return; }
    palmBusy = true;
    try {
      await ensure('gesture');
      const r = await detect('gesture', document.getElementById('video-local'), 256);
      const now = performance.now();
      const isPalm = !!r && r.name === PALM.gesture && r.score >= PALM.minScore;
      if (isPalm) {
        lastSeen = now;
        if (!since) since = now;
        if (!latched) {
          palmRing((now - since) / PALM.hold);
          if (now - since >= PALM.hold) {
            latched = true; palmRing(null);
            const b = document.getElementById('btnHand'), was = !!b?.classList.contains('active');
            b?.click();
            toast(T(was ? 'Mano abbassata col palmo' : '✋ Mano alzata col palmo'), 2200);
          }
        }
      } else if (now - lastSeen > 450) { since = 0; latched = false; palmRing(null); } // serve togliere la mano prima di rifarlo
    } catch (e) {
      if (!palmFail) { palmFail = true; toast(T('La mano col palmo non funziona su questo browser'), 3500); console.warn('[palmo]', e); }
      setPalm(false);
    } finally { palmBusy = false; }
  }
  function setPalm(on) {
    palmOn = !!on; ls.set('tdt_palm', palmOn ? '1' : '0');
    clearInterval(palmTimer); palmTimer = null; since = 0; latched = false; palmRing(null);
    if (palmOn) { palmFail = false; palmTimer = setInterval(palmTick, 300); }
  }

  // ═══ Inquadratura automatica ═══════════════════════════════════════════════
  let frameOn = ls.get('tdt_frame', '0') === '1', proc = null;
  const FULL = { x: 0, y: 0, w: 1, h: 1 };
  function makeProc(src) {
    const st = src.getSettings?.() || {};
    const video = document.createElement('video');
    video.className = 'tdt-fr-src'; video.muted = true; video.playsInline = true; video.autoplay = true;
    video.srcObject = new MediaStream([src]);
    // fuori dalla pagina: Chrome dà a un <video> mostrato piccolo i fotogrammi già rimpiccioliti
    video.play?.().catch(() => { });
    const canvas = document.createElement('canvas');
    canvas.width = st.width || 1280; canvas.height = st.height || 720;
    const g = canvas.getContext('2d', { alpha: false });
    const out = canvas.captureStream(Math.min(30, st.frameRate || 30)).getVideoTracks()[0];
    const p = { src, video, canvas, g, out, crop: { ...FULL }, target: { ...FULL }, lastFace: 0, busy: false };
    const draw = () => {
      const vw = video.videoWidth, vh = video.videoHeight;
      if (video.readyState < 2 || !vw) return;
      if (canvas.width !== vw || canvas.height !== vh) { canvas.width = vw; canvas.height = vh; } // la camera ha cambiato risoluzione
      const c = p.crop, t = p.target;
      for (const k of ['x', 'y', 'w', 'h']) c[k] += (t[k] - c[k]) * 0.07; // movimento morbido (~0,5 s)
      g.drawImage(video, c.x * vw, c.y * vh, c.w * vw, c.h * vh, 0, 0, vw, vh);
      preview(c);
    };
    // TdtTicker: continua a disegnare anche con la scheda in secondo piano (gli altri non ti vedono fermo)
    p.ticker = window.TdtTicker ? window.TdtTicker.start(draw, 33) : (() => { const i = setInterval(draw, 33); return { stop: () => clearInterval(i) }; })();
    p.det = setInterval(() => findFace(p), 250);
    // la camera vera si ferma (staccata, presa da un'altra app): la stanza deve saperlo come prima,
    // ma il produttore ora manda il ritaglio, che non finisce mai → si gira l'avviso «trackended»
    src.addEventListener('ended', () => {
      if (proc !== p || p.byUs) return;
      const prod = typeof producers !== 'undefined' ? producers.get('video') : null; // eslint-disable-line no-undef
      if (typeof localCamTrack !== 'undefined' && src === localCamTrack) { try { prod?.emit?.('trackended'); } catch (_) { } } // eslint-disable-line no-undef
    });
    return p;
  }
  async function findFace(p) {
    if (p.busy || proc !== p) return;
    const prod = typeof producers !== 'undefined' ? producers.get('video') : null; // eslint-disable-line no-undef
    if (prod?.paused) return; // camera spenta: niente lavoro
    p.busy = true;
    try {
      await ensure('face');
      const r = await detect('face', p.video, 320);
      if (proc !== p) return;
      const now = performance.now();
      if (r && r.box) {
        p.lastFace = now;
        const [bx, by, bw, bh] = r.box;
        const ch = clamp(bh / 0.38, 1 / 2.2, 1);           // il viso occupa circa un terzo dell'altezza, zoom massimo 2,2×
        const cx = bx + bw / 2, cy = by + bh / 2 + ch * 0.08; // un po' di aria sopra la testa
        const nx = clamp(cx - ch / 2, 0, 1 - ch), ny = clamp(cy - ch / 2, 0, 1 - ch);
        const t = p.target;
        // zona morta: piccoli movimenti della testa non fanno ballare l'immagine
        if (Math.abs(t.x - nx) > 0.03 || Math.abs(t.y - ny) > 0.03 || Math.abs(t.w - ch) > 0.05) p.target = { x: nx, y: ny, w: ch, h: ch };
      } else if (now - p.lastFace > 2500) p.target = { ...FULL };
    } catch (e) {
      console.warn('[inquadratura]', e);
      if (proc === p) { toast(T('L\'inquadratura automatica non funziona su questo browser'), 3500); setFrame(false); }
    } finally { p.busy = false; }
  }
  function stopProc() {
    const p = proc; proc = null;
    if (!p) return;
    clearInterval(p.det); p.ticker?.stop?.();
    try { p.video.pause(); p.video.srcObject = null; } catch (_) { }
    preview(null);
  }
  // anteprima nel tuo riquadro: stesso taglio con un ingrandimento CSS (niente secondo disegno)
  function preview(c) {
    const v = document.getElementById('video-local');
    if (!v) return;
    if (!c || c.w > 0.995) { v.style.scale = ''; v.style.translate = ''; return; }
    const z = 1 / c.w, cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    const mirrored = /scaleX\(-1\)/.test(v.style.transform || '');
    v.style.scale = z.toFixed(3);
    v.style.translate = `${(((mirrored ? cx - 0.5 : 0.5 - cx)) * z * 100).toFixed(2)}% ${((0.5 - cy) * z * 100).toFixed(2)}%`;
  }
  /** La traccia che va al produttore video: inquadrata se l'inquadratura è accesa. */
  function wrapVideo(track) {
    if (!frameOn || !track || track.kind !== 'video') return track;
    if (proc && (proc.out === track || proc.src === track) && proc.out.readyState === 'live') return proc.out;
    if (track.readyState !== 'live') return track;
    stopProc();
    proc = makeProc(track);
    return proc.out;
  }
  // mediasoup ferma la traccia che sostituisce: col ritaglio le tracce «vere» non passano più da lui,
  // quindi qui si fa lo stesso a mano (la sorgente vecchia si ferma quando la stanza la cambia)
  function stopSrc(x) { if (!x) return; x.byUs = true; try { if (x.src.readyState === 'live') x.src.stop(); } catch (_) { } }
  /** Ogni cambio di traccia del produttore video passa dall'inquadratura. */
  function hookProducer(p) {
    if (!p || p._tdtHooked) return;
    p._tdtHooked = true;
    const orig = p.replaceTrack.bind(p);
    p._tdtOrigReplace = orig;
    p.replaceTrack = async (o = {}) => {
      const prev = proc;
      const t = o.track ? wrapVideo(o.track) : o.track;
      if (!t) stopProc();
      // si passa dalla sorgente al suo ritaglio: la sorgente non va fermata, ci serve
      const keep = !!(proc && p.track === proc.src);
      const st0 = p._stopTracks;
      if (keep) p._stopTracks = false;
      try { return await orig({ ...o, track: t }); }
      finally {
        if (keep) p._stopTracks = st0;
        if (prev && prev !== proc && prev.src !== o.track && st0 !== false) stopSrc(prev);
      }
    };
    p.observer?.on?.('close', () => { if (proc) { const x = proc; stopProc(); if (p._stopTracks !== false) stopSrc(x); } });
  }
  async function setFrame(on) {
    frameOn = !!on; ls.set('tdt_frame', frameOn ? '1' : '0');
    const p = typeof producers !== 'undefined' ? producers.get('video') : null; // eslint-disable-line no-undef
    if (frameOn) {
      if (p && !p.closed && p.track && p.track.readyState === 'live') { hookProducer(p); await p.replaceTrack({ track: p.track }); }
    } else if (proc) {
      const src = proc.src;
      stopProc();
      // torna la sorgente: mediasoup ferma il ritaglio (che è nostro)
      if (p && !p.closed && src.readyState === 'live') await (p._tdtOrigReplace || p.replaceTrack.bind(p))({ track: src });
    }
  }

  // ═══ Impostazioni della chiamata ═══════════════════════════════════════════
  function hookSettings() {
    const CS = window.TdtCallSettings;
    if (!CS || !CS.extend) return;
    CS.extend('av', (body, { sw, T: t }) => {
      const g = document.createElement('div');
      g.className = 'cs-group';
      g.innerHTML = `
        ${sw('csFrame', t('Inquadratura automatica'), frameOn, t('La camera ti segue: tiene il viso al centro e si avvicina un po\'. Gli altri vedono l\'immagine già inquadrata.'))}
        ${sw('csPalm', t('Alza la mano col palmo aperto'), palmOn, t('Tieni il palmo aperto verso la camera per un secondo: la mano si alza; rifallo per abbassarla. Tutto resta sul tuo dispositivo.'))}`;
      g.querySelector('#csFrame').addEventListener('change', async (e) => { e.target.disabled = true; try { await setFrame(e.target.checked); } finally { e.target.disabled = false; } });
      g.querySelector('#csPalm').addEventListener('change', (e) => setPalm(e.target.checked));
      body.appendChild(g);
    }, [['Inquadratura automatica', '#csFrame', 'inquadratura segui viso zoom auto framing centra'], ['Alza la mano col palmo aperto', '#csPalm', 'mano palmo gesto alza abbassa hand raise gesture']]);
  }

  function init() { hookSettings(); if (palmOn) setPalm(true); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.TdtVision = { wrapVideo, hookProducer, setFrame, setPalm, PALM, get framing() { return proc ? { ...proc.crop, target: { ...proc.target }, size: [proc.video.videoWidth, proc.video.videoHeight], source: proc.src.label } : null; }, get palm() { return palmOn; } };
})();
