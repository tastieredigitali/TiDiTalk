'use strict';
/**
 * 1.10.0 — Condividi un video
 *
 * • «Presenta ▾» (la freccina accanto a Presenta; sul telefono in Altro):
 *   Schermo, finestra o scheda · Video o audio dal computer · Video di YouTube.
 * • Video/audio dal computer: il file si riproduce qui e parte come una
 *   presentazione (immagine + audio stereo, room.js → _produceScreenInner con
 *   _tdPendingScreen). Gli altri lo vedono e lo sentono come uno schermo
 *   condiviso. Chi presenta ha sul suo riquadro play/pausa, avanti/indietro,
 *   volume solo per sé e Ferma. Un file solo audio diventa un riquadro con
 *   titolo e barre del suono. L'audio passa da Web Audio: una copia agli altri,
 *   una alle tue casse (quelle scelte in riunione).
 * • YouTube: ognuno lo guarda da YouTube nel proprio browser; il server tiene in
 *   pari play, pausa e posizione (server/mediashare.js). Lo comandano chi l'ha
 *   condiviso e gli organizzatori, o tutti con la regola in Impostazioni della
 *   chiamata → Stanza. Il volume del video è di ognuno. Sul secondo schermo il
 *   video parte senza audio (l'audio c'è già sull'altro dispositivo).
 *
 * Server: mediaStart · mediaCtl · mediaStop → mediaShare { state, by }.
 * Agganci in room.js: bind(socket), load(res.media).
 */
(function () {
  const T = (s) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(s) : s;
  const fmt = (s, ...a) => T(s).replace(/\{(\d)\}/g, (_, i) => (a[i] == null ? '' : a[i]));
  const toast = (m, ms) => window.showToast?.(m, ms || 3000);
  const isHost = () => !!window.__isHostRole;
  const rules = () => window._tdRoomRules || {};
  const canPresent = () => isHost() || rules().guestScreenShare !== false;
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) { } },
  };
  const SVG = (p) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const I = {
    screen: SVG('<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>'),
    film: SVG('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>'),
    yt: SVG('<rect x="2.5" y="5" width="19" height="14" rx="4"/><path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor" stroke="none"/>'),
    play: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/></svg>',
    replay: SVG('<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/>'),
    vol: SVG('<path d="M11 5L6.5 9H3v6h3.5L11 19z"/><path d="M15.5 8.8a4.5 4.5 0 0 1 0 6.4M18.4 6a8.5 8.5 0 0 1 0 12"/>'),
    mute: SVG('<path d="M11 5L6.5 9H3v6h3.5L11 19z"/><path d="M22 9l-6 6M16 9l6 6"/>'),
    stop: SVG('<rect x="6" y="6" width="12" height="12" rx="2"/>'),
    close: SVG('<path d="M6 6l12 12M18 6L6 18"/>'),
    chev: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>',
  };
  const clock = (s) => {
    s = Math.max(0, Math.floor(Number(s) || 0));
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
  };
  const el = (tag, cls, attrs) => { const e = document.createElement(tag); if (cls) e.className = cls; if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const stop = (e) => e.stopPropagation();
  const hasRoom = () => typeof producers !== 'undefined' && typeof produceScreen === 'function'; // eslint-disable-line no-undef
  const sharing = () => hasRoom() && producers.has('screen'); // eslint-disable-line no-undef
  let socket = null;

  // ═══ Menu «Presenta ▾» ═════════════════════════════════════════════════════
  let menu = null;
  function buildUi() {
    const btn = document.getElementById('btnScreen');
    if (btn && !document.getElementById('btnScreenMore')) {
      const more = el('button', 'ctrl-btn-chevron tdt-ms-chev', { id: 'btnScreenMore', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
      more.dataset.tip = T('Cosa presentare: schermo, un video dal computer o di YouTube');
      more.setAttribute('aria-label', more.dataset.tip);
      more.innerHTML = I.chev;
      btn.after(more);
      more.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(more); });
    }
    const mm = document.getElementById('moreMenu');
    if (mm && !document.getElementById('btnShareVideo')) {
      const a = el('button', 'more-menu-item', { id: 'btnShareVideo', type: 'button' });
      a.innerHTML = `<span class="more-menu-ico">${I.film}</span><span>Condividi un video dal dispositivo</span>`;
      const b = el('button', 'more-menu-item', { id: 'btnShareYt', type: 'button' });
      b.innerHTML = `<span class="more-menu-ico">${I.yt}</span><span>Guardate insieme un video di YouTube</span>`;
      const after = document.getElementById('btnEffects');
      if (after) after.after(a, b); else mm.prepend(a, b);
      a.addEventListener('click', () => { window.closeMoreMenu?.(); pickFile(); });
      b.addEventListener('click', () => { window.closeMoreMenu?.(); askYouTube(); });
      if (!canCapture()) a.classList.add('hidden');
    }
    document.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target) && e.target.closest('#btnScreenMore') == null) closeMenu(); }, true);
    window.addEventListener('languagechange', () => { // lingua cambiata durante la riunione
      const m = document.getElementById('btnScreenMore');
      if (m) { m.dataset.tip = T('Cosa presentare: schermo, un video dal computer o di YouTube'); m.setAttribute('aria-label', m.dataset.tip); }
      paintYt(); paintFile();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu) { closeMenu(); document.getElementById('btnScreenMore')?.focus(); } });
  }
  function closeMenu() { if (!menu) return; menu.remove(); menu = null; document.getElementById('btnScreenMore')?.setAttribute('aria-expanded', 'false'); }
  function toggleMenu(anchor) {
    if (menu) { closeMenu(); return; }
    menu = el('div', 'tdt-ms-menu', { role: 'menu' });
    const add = (ico, title, sub, fn, extra) => {
      const b = el('button', 'tdt-ms-item' + (extra ? ' ' + extra : ''), { type: 'button', role: 'menuitem' });
      b.innerHTML = `<span class="tdt-ms-ico">${ico}</span><span class="tdt-ms-txt"><b></b><small></small></span>`;
      b.querySelector('b').textContent = T(title);
      b.querySelector('small').textContent = T(sub);
      b.addEventListener('click', () => { closeMenu(); fn(); });
      menu.appendChild(b);
    };
    const screenOn = sharing() && !file;
    add(I.screen, screenOn ? 'Cambia cosa presenti' : 'Schermo, finestra o scheda', 'Scegli tu cosa far vedere', presentScreen);
    if (canCapture()) add(I.film, file ? 'Cambia video o audio' : 'Video o audio dal computer', 'Lo vedono e lo sentono tutti; play e pausa li comandi tu', pickFile);
    add(I.yt, 'Video di YouTube', 'Ognuno lo guarda da YouTube, tutti allo stesso punto', askYouTube);
    if (sharing()) add(I.stop, file ? 'Ferma il video' : 'Ferma la presentazione', '', () => stopScreenShare(), 'danger'); // eslint-disable-line no-undef
    if (yt && canClose()) add(I.close, 'Chiudi il video di YouTube', '', closeYt, 'danger');
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect(), w = menu.offsetWidth;
    menu.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
    menu.style.bottom = (innerHeight - r.top + 10) + 'px';
    anchor.setAttribute('aria-expanded', 'true');
    menu.querySelector('button')?.focus();
  }
  async function presentScreen() {
    if (!hasRoom()) return;
    if (file || !sharing()) { if (sharing()) await stopScreenShare(); await produceScreen(); return; } // eslint-disable-line no-undef
    await window._tdRestartScreenShare?.();
  }

  // ═══ Video o audio dal computer ════════════════════════════════════════════
  let file = null, busy = false;
  function canCapture() {
    const p = HTMLMediaElement.prototype;
    return !!(p.captureStream || p.mozCaptureStream) && !!(window.AudioContext || window.webkitAudioContext);
  }
  function pickFile() {
    if (!canPresent()) { toast(T('Presentare è riservato agli organizzatori'), 3500); return; }
    if (!canCapture()) { toast(T('Da questo browser non si può mandare un video: usa Chrome, Edge o Firefox su un computer'), 4500); return; }
    const inp = el('input', '', { type: 'file', accept: 'video/*,audio/*,.mkv,.mov,.m4v,.mp4,.webm,.ogv,.mp3,.m4a,.aac,.wav,.ogg,.oga,.opus,.flac' });
    inp.style.display = 'none';
    inp.addEventListener('change', () => { const f = inp.files && inp.files[0]; inp.remove(); if (f) startFile(f); });
    document.body.appendChild(inp);
    inp.click();
  }
  const isAudioName = (f) => /^audio\//.test(f.type) || /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i.test(f.name);
  function waitMeta(v) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout')), 15000);
      v.addEventListener('loadedmetadata', () => { clearTimeout(t); res(); }, { once: true });
      v.addEventListener('error', () => { clearTimeout(t); rej(new Error('decode')); }, { once: true });
    });
  }
  function waitVideoTrack(stream, ms) {
    return new Promise((res) => {
      const got = () => stream.getVideoTracks()[0];
      if (got()) return res(got());
      const t = setTimeout(() => res(got() || null), ms);
      stream.addEventListener('addtrack', () => { if (got()) { clearTimeout(t); res(got()); } });
    });
  }
  async function startFile(f) {
    if (busy || !hasRoom()) return;
    busy = true;
    let v = null, ctx = null, url = '', card = null;
    try {
      if (sharing()) await stopScreenShare(); // eslint-disable-line no-undef
      url = URL.createObjectURL(f);
      v = el('video', 'tdt-ms-src', { playsinline: '', 'aria-hidden': 'true' });
      v.preload = 'auto';
      // ad anello: un video catturato che finisce chiude le sue tracce (e la presentazione per tutti);
      // quando ricomincia da capo lo si ferma all'inizio (vedi loopEnd)
      v.loop = true;
      v.src = url;
      document.body.appendChild(v); // fuori schermo ma nella pagina: alcuni browser non decodificano un video staccato
      await waitMeta(v);
      const picture = !isAudioName(f) && v.videoWidth > 0;
      // audio: una copia agli altri (dest), una alle tue casse col tuo volume (mon → <audio>)
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaElementSource(v);
      const dest = ctx.createMediaStreamDestination();
      const mon = ctx.createGain();
      const local = ctx.createMediaStreamDestination();
      const an = ctx.createAnalyser(); an.fftSize = 512; an.smoothingTimeConstant = .75;
      src.connect(dest); src.connect(an); src.connect(mon); mon.connect(local);
      const out = el('audio', 'tdt-ms-out', { 'aria-hidden': 'true' });
      out.srcObject = local.stream; out.autoplay = true;
      document.body.appendChild(out);
      window._tdmeetApplySink?.(out);
      let vtrack;
      if (picture) {
        // Firefox aggiunge la traccia video solo quando il video parte: lo si avvia e lo si ferma subito
        const cs = v.captureStream ? v.captureStream() : v.mozCaptureStream();
        mon.gain.value = 0;
        await v.play().catch(() => { });
        vtrack = await waitVideoTrack(cs, 4000);
        v.pause(); v.currentTime = 0;
        if (!vtrack) throw new Error('notrack');
      } else {
        card = audioCard(f, v, an);
        vtrack = card.canvas.captureStream(20).getVideoTracks()[0];
      }
      const stream = new MediaStream([vtrack, ...dest.stream.getAudioTracks()]);
      stream._tdtFile = true;
      window._tdPendingScreen = stream;
      await produceScreen(); // eslint-disable-line no-undef
      if (window._tdPendingScreen === stream) window._tdPendingScreen = null;
      if (!producers.has('screen')) throw new Error('produce'); // eslint-disable-line no-undef
      file = { f, v, url, ctx, mon, out, card, audio: dest.stream, ended: false, mySeek: false, last: 0 };
      watchEnd(file);
      recRefresh();
      setVol(+ls.get('tdt_ms_vol', '80'), ls.get('tdt_ms_mute', '0') === '1');
      mountFileBar();
      ctx.resume().catch(() => { }); // senza await: su alcuni Firefox senza uscita audio non si risolve mai
      out.play?.().catch(() => { });
      await v.play().catch(() => { toast(T('Premi ▶ per far partire il video'), 3000); });
      paintFile();
      toast(fmt('Stai condividendo «{0}»: gli altri lo vedono e lo sentono', f.name), 3500);
    } catch (e) {
      const m = String(e && e.message);
      if (m !== 'produce') toast(m === 'decode' || m === 'timeout' || m === 'notrack'
        ? fmt('«{0}» non si riesce a riprodurre nel browser: prova un MP4, WebM, MP3 o M4A', f.name)
        : T('Non è stato possibile condividere il video'), 4500);
      if (card) card.stop();
      try { v?.pause(); v?.removeAttribute('src'); v?.load?.(); v?.remove(); } catch (_) { }
      try { ctx?.close(); } catch (_) { }
      document.querySelectorAll('.tdt-ms-out').forEach(a => { if (!file || a !== file.out) { a.srcObject = null; a.remove(); } });
      if (url) URL.revokeObjectURL(url);
    } finally { busy = false; }
  }
  // fine del video: con loop il browser riparte da 0 da solo → lo si ferma lì, col tasto «Riparti»
  function watchEnd(x) {
    const v = x.v;
    const end = () => { if (file !== x || x.mySeek) return; v.pause(); x.ended = true; paintFile(); };
    v.addEventListener('seeking', () => { if (file === x && !x.mySeek && v.currentTime < 1 && x.last > 1) end(); });
    v.addEventListener('timeupdate', () => { if (file !== x) return; if (!x.mySeek && v.currentTime + 1 < x.last) end(); x.last = v.currentTime; });
    v.addEventListener('seeked', () => { x.mySeek = false; x.last = v.currentTime; });
    v.addEventListener('play', () => { x.ended = false; });
  }
  function seekTo(t) { if (!file) return; file.mySeek = true; file.ended = false; file.v.currentTime = t; file.last = t; }
  function cleanupFile() {
    const x = file; file = null;
    if (!x) return;
    try { x.v.pause(); x.v.removeAttribute('src'); x.v.load(); } catch (_) { }
    x.v.remove();
    try { x.out.srcObject = null; } catch (_) { }
    x.out.remove();
    x.card?.stop();
    try { x.ctx.close(); } catch (_) { }
    URL.revokeObjectURL(x.url);
    recRefresh();
  }
  // la propria registrazione in corso prende (o lascia) l'audio del video
  function recRefresh() { try { if (typeof recorder !== 'undefined') recorder?.refreshAudio?.(); } catch (_) { } } // eslint-disable-line no-undef
  function setVol(vol, muted) {
    if (!file) return;
    file.vol = Math.max(0, Math.min(100, vol)); file.muted = !!muted;
    file.mon.gain.value = file.muted ? 0 : file.vol / 100;
    ls.set('tdt_ms_vol', String(file.vol)); ls.set('tdt_ms_mute', file.muted ? '1' : '0');
  }
  // un file solo audio: riquadro con titolo, barre del suono e avanzamento
  function audioCard(f, v, an) {
    const canvas = el('canvas'); canvas.width = 1280; canvas.height = 720;
    const g = canvas.getContext('2d');
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue('--accent').trim() || '#7b5ea7';
    const font = css.getPropertyValue('--font-display').trim() || 'sans-serif';
    const title = f.name.replace(/\.[^.]+$/, '');
    const bins = new Uint8Array(an.frequencyBinCount);
    let shown = title;
    g.font = `600 54px ${font}`;
    while (g.measureText(shown).width > 1080 && shown.length > 4) shown = shown.slice(0, -2);
    if (shown !== title) shown = shown.trimEnd() + '…';
    const draw = () => {
      const bg = g.createLinearGradient(0, 0, 1280, 720);
      bg.addColorStop(0, '#121318'); bg.addColorStop(1, '#1f222b');
      g.fillStyle = bg; g.fillRect(0, 0, 1280, 720);
      an.getByteFrequencyData(bins);
      const n = 40, bw = 18, gap = 9, x0 = (1280 - n * (bw + gap) + gap) / 2;
      g.fillStyle = accent;
      for (let i = 0; i < n; i++) {
        // frequenze su scala logaritmica (come un equalizzatore): bassi a sinistra, acuti a destra
        const val = bins[Math.min(bins.length - 1, Math.round(Math.exp(Math.log(180) * i / (n - 1))))] / 255;
        const h = 14 + val * 240;
        g.globalAlpha = .35 + val * .65;
        g.beginPath(); g.roundRect ? g.roundRect(x0 + i * (bw + gap), 360 - h / 2, bw, h, 9) : g.rect(x0 + i * (bw + gap), 360 - h / 2, bw, h); g.fill();
      }
      g.globalAlpha = 1;
      g.fillStyle = '#ece7dc'; g.textAlign = 'center'; g.font = `600 54px ${font}`;
      g.fillText(shown, 640, 150);
      g.fillStyle = '#b3ad9f'; g.font = `500 30px ${font}`;
      g.fillText('♪ ' + clock(v.currentTime) + (isFinite(v.duration) ? ' / ' + clock(v.duration) : ''), 640, 590);
      const p = isFinite(v.duration) && v.duration ? v.currentTime / v.duration : 0;
      g.fillStyle = 'rgba(236,231,220,.14)'; g.fillRect(240, 630, 800, 8);
      g.fillStyle = accent; g.fillRect(240, 630, 800 * p, 8);
    };
    draw();
    const t = setInterval(draw, 50); // setInterval e non rAF: continua anche con la scheda in secondo piano
    return { canvas, stop() { clearInterval(t); } };
  }
  function mountFileBar() {
    const tile = document.querySelector('[data-peer-id="local-screen"]');
    if (!tile || !file) return;
    tile.classList.add('tdt-ms-tile');
    const bar = el('div', 'tdt-ms-bar', { 'data-i18n-skip': '', role: 'group' });
    bar.setAttribute('aria-label', T('Comandi del video che condividi'));
    bar.innerHTML = `
      <div class="tdt-ms-row">
        <button type="button" class="tdt-ms-b tdt-ms-play"></button>
        <span class="tdt-ms-time" translate="no">0:00</span>
        <input type="range" class="tdt-ms-seek" min="0" max="1000" step="1" value="0">
        <span class="tdt-ms-dur" translate="no"></span>
        <span class="tdt-ms-volw"><button type="button" class="tdt-ms-b tdt-ms-volb"></button><input type="range" class="tdt-ms-vol" min="0" max="100" step="1"></span>
        <button type="button" class="tdt-ms-b tdt-ms-stop">${I.stop}<span></span></button>
      </div>`;
    const q = (s) => bar.querySelector(s);
    q('.tdt-ms-seek').setAttribute('aria-label', T('Posizione nel video'));
    q('.tdt-ms-vol').setAttribute('aria-label', T('Volume solo per te'));
    q('.tdt-ms-vol').dataset.tip = T('Volume solo per te: gli altri lo sentono come sempre');
    q('.tdt-ms-stop span').textContent = T('Ferma');
    q('.tdt-ms-stop').setAttribute('aria-label', T('Smetti di condividere il video'));
    ['click', 'pointerdown', 'dblclick'].forEach(ev => bar.addEventListener(ev, stop));
    bar.addEventListener('keydown', stop);
    q('.tdt-ms-play').addEventListener('click', () => {
      if (!file) return;
      if (file.v.paused) { if (file.ended) seekTo(0); file.ctx.resume().catch(() => { }); file.v.play().catch(() => { }); }
      else file.v.pause();
    });
    let seeking = false;
    const seek = q('.tdt-ms-seek');
    seek.addEventListener('input', () => { seeking = true; if (file && isFinite(file.v.duration)) q('.tdt-ms-time').textContent = clock(seek.value / 1000 * file.v.duration); });
    seek.addEventListener('change', () => { seeking = false; if (file && isFinite(file.v.duration)) { seekTo(seek.value / 1000 * file.v.duration); paintFile(); } });
    const vol = q('.tdt-ms-vol');
    vol.value = file.vol;
    vol.addEventListener('input', () => { setVol(+vol.value, false); paintFile(); });
    q('.tdt-ms-volb').addEventListener('click', () => { setVol(file.muted && !file.vol ? 60 : file.vol, !file.muted); paintFile(); });
    q('.tdt-ms-stop').addEventListener('click', () => stopScreenShare()); // eslint-disable-line no-undef
    file.bar = bar; file.isSeeking = () => seeking;
    ['timeupdate', 'play', 'pause', 'ended', 'durationchange'].forEach(ev => file.v.addEventListener(ev, paintFile));
    tile.appendChild(bar);
    paintFile();
  }
  function paintFile() {
    if (!file || !file.bar) return;
    const { v, bar } = file, q = (s) => bar.querySelector(s);
    const ended = file.ended;
    const pb = q('.tdt-ms-play');
    pb.innerHTML = ended ? I.replay : (v.paused ? I.play : I.pause);
    const lab = T(ended ? 'Riparti dall\'inizio' : (v.paused ? 'Riproduci' : 'Pausa'));
    pb.setAttribute('aria-label', lab); pb.dataset.tip = lab;
    if (!file.isSeeking()) {
      q('.tdt-ms-time').textContent = clock(v.currentTime);
      if (isFinite(v.duration) && v.duration) q('.tdt-ms-seek').value = Math.round(v.currentTime / v.duration * 1000);
    }
    q('.tdt-ms-dur').textContent = isFinite(v.duration) ? clock(v.duration) : '';
    const vb = q('.tdt-ms-volb'), off = file.muted || !file.vol;
    vb.innerHTML = off ? I.mute : I.vol;
    const vl = T(off ? 'Riattiva l\'audio solo per te' : 'Togli l\'audio solo per te');
    vb.setAttribute('aria-label', vl); vb.dataset.tip = vl;
    const vr = q('.tdt-ms-vol'); if (document.activeElement !== vr) vr.value = file.muted ? 0 : file.vol;
  }
  document.addEventListener('td:screenshare', (e) => { if (e.detail && !e.detail.active && file) cleanupFile(); });

  // ═══ YouTube ═══════════════════════════════════════════════════════════════
  let yt = null; // { state, recvAt, tile, player, ready, timer, tick }
  let dlg = null;
  // sul secondo schermo il video parte senza audio (si sente già dall'altro dispositivo)
  let ss2Audio = false;
  const ytMuted = () => window._tdSecondScreen ? !ss2Audio : ls.get('tdt_yt_mute', '0') === '1';
  const ytToggleMute = () => { if (window._tdSecondScreen) ss2Audio = !ss2Audio; else ls.set('tdt_yt_mute', ytMuted() ? '0' : '1'); };
  const canCtl = () => !!yt && (yt.state.by === socket?.id || isHost() || !!yt.state.controlAll);
  const canClose = () => !!yt && (yt.state.by === socket?.id || isHost());
  const expected = () => yt ? yt.state.t + (yt.state.playing ? (performance.now() - yt.recvAt) / 1000 : 0) : 0;

  function askYouTube() {
    if (!canPresent()) { toast(T('Condividere è riservato agli organizzatori'), 3500); return; }
    if (dlg) { dlg.querySelector('input')?.focus(); return; }
    dlg = el('div', 'tdt-ms-back');
    dlg.innerHTML = `
      <form class="tdt-ms-dlg" role="dialog" aria-modal="true" aria-labelledby="tdtMsT" autocomplete="off">
        <div class="tdt-ms-dlg-ico">${I.yt}</div>
        <h3 id="tdtMsT">Guardate insieme un video di YouTube</h3>
        <p>Incolla il link del video: ognuno lo vede dal proprio browser, tutti allo stesso punto.</p>
        <input type="url" class="tdt-ms-url" placeholder="https://www.youtube.com/watch?v=…" required inputmode="url">
        <div class="tdt-ms-err" role="alert"></div>
        <div class="tdt-ms-acts">
          <button type="button" class="tdt-ms-btn ghost" data-act="no">Annulla</button>
          <button type="submit" class="tdt-ms-btn primary">Condividi il video</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector('form'), inp = dlg.querySelector('input'), err = dlg.querySelector('.tdt-ms-err');
    const close = () => { dlg?.remove(); dlg = null; };
    dlg.addEventListener('pointerdown', (e) => { if (e.target === dlg) close(); });
    dlg.querySelector('[data-act="no"]').addEventListener('click', close);
    form.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); });
    navigator.clipboard?.readText?.().then(t => { if (!inp.value && /youtu\.?be/i.test(t || '')) { inp.value = t.trim(); inp.select(); } }).catch(() => { });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const b = form.querySelector('[type="submit"]'); b.disabled = true; err.textContent = '';
      socket?.emit('mediaStart', { url: inp.value.trim() }, (r) => {
        b.disabled = false;
        if (r && r.error) { err.textContent = T(r.error); inp.focus(); return; }
        close();
      });
    });
    setTimeout(() => inp.focus(), 30);
  }
  function closeYt() { socket?.emit('mediaStop', {}, (r) => { if (r && r.error) toast(T(r.error), 3000); }); }

  function apply(st, by, live) {
    if (!st) {
      if (yt) { destroyYt(); if (live && by) toast(fmt('{0} ha chiuso il video di YouTube', by), 3000); }
      return;
    }
    const fresh = !yt || yt.state.id !== st.id;
    if (fresh) {
      if (yt) destroyYt();
      createYt(st);
      if (live && st.by !== socket?.id) toast(fmt('{0} condivide un video di YouTube', st.byName), 3500);
    }
    yt.state = st;
    yt.recvAt = performance.now();
    paintYt();
    syncYt();
  }
  function loadApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (loadApi.p) return loadApi.p;
    loadApi.p = new Promise((res, rej) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { try { prev?.(); } catch (_) { } res(); };
      const s = el('script'); s.src = 'https://www.youtube.com/iframe_api'; s.async = true;
      s.onerror = () => { loadApi.p = null; rej(new Error('api')); };
      document.head.appendChild(s);
      setTimeout(() => { if (!(window.YT && window.YT.Player)) { loadApi.p = null; rej(new Error('api')); } }, 15000);
    });
    return loadApi.p;
  }
  function createYt(st) {
    const tile = el('div', 'video-tile screenshare tdt-yt-tile');
    tile.dataset.peerId = 'yt-share';
    tile.innerHTML = `
      <div class="tdt-yt-frame"><div class="tdt-yt-player"></div></div>
      <div class="tdt-yt-shield"></div>
      <div class="tdt-yt-msg hidden" role="status"></div>
      <button type="button" class="tdt-yt-start hidden">${I.play}<span></span></button>
      <span class="tile-name-always" translate="no"></span>
      <div class="tdt-ms-bar tdt-yt-bar" data-i18n-skip="" role="group">
        <div class="tdt-ms-row">
          <button type="button" class="tdt-ms-b tdt-ms-play"></button>
          <span class="tdt-ms-time" translate="no">0:00</span>
          <input type="range" class="tdt-ms-seek" min="0" max="1000" step="1" value="0">
          <span class="tdt-yt-who"></span>
          <span class="tdt-ms-dur" translate="no"></span>
          <span class="tdt-ms-volw"><button type="button" class="tdt-ms-b tdt-ms-volb"></button><input type="range" class="tdt-ms-vol" min="0" max="100" step="1"></span>
          <button type="button" class="tdt-ms-b tdt-ms-stop">${I.close}<span></span></button>
        </div>
      </div>`;
    tile.querySelector('.tile-name-always').textContent = fmt('YouTube · condiviso da {0}', st.byName);
    const bar = tile.querySelector('.tdt-yt-bar'), q = (s) => bar.querySelector(s);
    bar.setAttribute('aria-label', T('Comandi del video di YouTube'));
    ['click', 'pointerdown', 'dblclick', 'keydown'].forEach(ev => bar.addEventListener(ev, stop));
    q('.tdt-ms-seek').setAttribute('aria-label', T('Posizione nel video'));
    q('.tdt-ms-vol').setAttribute('aria-label', T('Volume solo per te'));
    q('.tdt-ms-vol').dataset.tip = T('Volume solo per te');
    q('.tdt-ms-stop span').textContent = T('Chiudi');
    q('.tdt-ms-stop').setAttribute('aria-label', T('Chiudi il video di YouTube per tutti'));
    q('.tdt-ms-stop').dataset.tip = T('Chiudi il video per tutti');
    const startBtn = tile.querySelector('.tdt-yt-start');
    startBtn.querySelector('span').textContent = T('Tocca per far partire il video');
    ['click', 'pointerdown'].forEach(ev => startBtn.addEventListener(ev, stop));
    startBtn.addEventListener('click', () => {
      if (!yt?.ready) return;
      if (yt.mutedByBrowser) { yt.player.unMute(); yt.mutedByBrowser = false; applyVol(); }
      yt.player.playVideo();
      startBtn.classList.add('hidden');
    });
    q('.tdt-ms-play').addEventListener('click', () => {
      if (!yt || !canCtl()) return;
      const t = yt.ready ? yt.player.getCurrentTime() : expected();
      socket?.emit('mediaCtl', { action: yt.state.playing ? 'pause' : 'play', t: yt.ended ? 0 : t }, (r) => { if (r && r.error) toast(T(r.error), 3000); });
    });
    let seeking = false;
    const seek = q('.tdt-ms-seek');
    seek.addEventListener('input', () => { seeking = true; const d = yt?.ready ? yt.player.getDuration() : 0; if (d) q('.tdt-ms-time').textContent = clock(seek.value / 1000 * d); });
    seek.addEventListener('change', () => {
      seeking = false;
      const d = yt?.ready ? yt.player.getDuration() : 0;
      if (!d || !canCtl()) { paintYt(); return; }
      socket?.emit('mediaCtl', { action: 'seek', t: seek.value / 1000 * d }, (r) => { if (r && r.error) toast(T(r.error), 3000); });
    });
    const vol = q('.tdt-ms-vol');
    vol.addEventListener('input', () => { ls.set('tdt_yt_vol', vol.value); if (ytMuted()) ytToggleMute(); applyVol(); });
    q('.tdt-ms-volb').addEventListener('click', () => { ytToggleMute(); if (yt?.mutedByBrowser && !ytMuted()) yt.mutedByBrowser = false; applyVol(); });
    q('.tdt-ms-stop').addEventListener('click', closeYt);
    document.getElementById('videoGrid')?.prepend(tile);
    yt = { state: st, recvAt: performance.now(), tile, player: null, ready: false, isSeeking: () => seeking, n: 0 };
    try { updateGridLayout(); } catch (_) { } // eslint-disable-line no-undef
    const me = yt;
    loadApi().then(() => {
      if (yt !== me) return;
      // l'iframe lo crea qui: Tiditalk manda «Referrer-Policy: same-origin» e senza indirizzo di
      // provenienza YouTube rifiuta il video (errore 153). Si manda solo il sito, non la stanza.
      const qs = new URLSearchParams({ enablejsapi: '1', controls: '0', disablekb: '1', modestbranding: '1', rel: '0', playsinline: '1', iv_load_policy: '3', fs: '0', start: String(Math.floor(expected())), origin: location.origin });
      const f = el('iframe', 'tdt-yt-if', { src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(st.id)}?${qs}`, allow: 'autoplay; encrypted-media; picture-in-picture', referrerpolicy: 'strict-origin-when-cross-origin', title: T('Video di YouTube condiviso'), tabindex: '-1' });
      tile.querySelector('.tdt-yt-player').replaceWith(f);
      me.player = new YT.Player(f, {
        events: {
          onReady: () => { if (yt !== me) return; me.ready = true; applyVol(); syncYt(); paintYt(); },
          onStateChange: (e) => onYtState(me, e.data),
          onError: (e) => onYtError(me, e.data),
        },
      });
    }).catch(() => { if (yt === me) ytMsg(T('YouTube non risponde: forse è bloccato dalla rete che stai usando')); });
    me.timer = setInterval(() => {
      if (yt !== me) return;
      paintYt();
      if (me.ready && me.state.playing && ++me.n % 6 === 0) {
        const cur = me.player.getCurrentTime?.() || 0;
        if (Math.abs(cur - expected()) > 1.5) me.player.seekTo(expected(), true); // fuori sincrono di più di 1,5 s
      }
    }, 500);
  }
  function onYtState(me, s) {
    if (yt !== me || !window.YT) return;
    const P = YT.PlayerState;
    if (s === P.PLAYING) {
      me.ended = false;
      if (!me.mutedByBrowser) me.tile.querySelector('.tdt-yt-start').classList.add('hidden');
      if (!me.state.playing) me.player.pauseVideo(); // seekTo su un video mai partito lo avvia: qui si rimette in pausa
    }
    if (s === P.ENDED) {
      me.ended = true;
      if (me.state.playing && me.state.by === socket?.id) socket?.emit('mediaCtl', { action: 'pause', t: me.player.getDuration() || expected() });
    }
    paintYt();
  }
  // partenza bloccata dal browser: «tocca per far partire», o se è partito muto «tocca per sentire l'audio»
  function showStart(me) {
    if (yt !== me) return;
    const b = me.tile.querySelector('.tdt-yt-start'), playing = me.player.getPlayerState() === YT.PlayerState.PLAYING;
    if (playing && !me.mutedByBrowser) { b.classList.add('hidden'); return; }
    b.innerHTML = (playing ? I.vol : I.play) + '<span></span>';
    b.querySelector('span').textContent = T(playing ? 'Tocca per sentire l\'audio' : 'Tocca per far partire il video');
    b.classList.remove('hidden');
  }
  function onYtError(me, code) {
    if (yt !== me) return;
    const m = (code === 101 || code === 150) ? 'Chi ha caricato questo video non permette di guardarlo fuori da YouTube'
      : code === 100 ? 'Video non trovato: forse è privato o è stato tolto'
        : code === 5 ? 'Questo browser non riesce a riprodurre il video'
          : 'YouTube non riesce a mostrare questo video';
    ytMsg(T(m));
  }
  function ytMsg(text) {
    if (!yt) return;
    const m = yt.tile.querySelector('.tdt-yt-msg');
    m.textContent = text; m.classList.remove('hidden');
  }
  function applyVol() {
    if (!yt || !yt.ready) { paintYt(); return; }
    const v = +ls.get('tdt_yt_vol', '80'), muted = ytMuted();
    try { yt.player.setVolume(v); if (muted || !v) yt.player.mute(); else if (!yt.mutedByBrowser) yt.player.unMute(); } catch (_) { }
    if (!yt.mutedByBrowser && yt.player.getPlayerState?.() === YT.PlayerState.PLAYING) yt.tile.querySelector('.tdt-yt-start').classList.add('hidden');
    paintYt();
  }
  function syncYt() {
    if (!yt || !yt.ready || !window.YT) return;
    const p = yt.player, P = YT.PlayerState, want = expected();
    const cur = p.getCurrentTime() || 0, s = p.getPlayerState();
    if (yt.state.playing) {
      if (Math.abs(cur - want) > 1.2) p.seekTo(want, true);
      if (s !== P.PLAYING && s !== P.BUFFERING) p.playVideo();
      clearTimeout(yt.blockT);
      const me = yt;
      // il browser ha bloccato la partenza: prima si prova senza audio, poi si chiede un tocco
      me.blockT = setTimeout(() => {
        if (yt !== me || !me.state.playing) return;
        const st = me.player.getPlayerState();
        if (st === P.PLAYING || st === P.BUFFERING) return;
        if (!me.mutedByBrowser && !me.player.isMuted()) { me.mutedByBrowser = true; me.player.mute(); me.player.playVideo(); setTimeout(() => { if (yt === me) { syncYt(); showStart(me); } }, 1500); return; }
        showStart(me);
      }, 2500);
    } else {
      if (s === P.PLAYING || s === P.BUFFERING) p.pauseVideo();
      if (Math.abs(cur - want) > .5) p.seekTo(want, true);
    }
  }
  function paintYt() {
    if (!yt) return;
    const bar = yt.tile.querySelector('.tdt-yt-bar'), q = (s) => bar.querySelector(s);
    const ctl = canCtl(), d = yt.ready ? (yt.player.getDuration?.() || 0) : 0;
    const cur = yt.ready ? (yt.player.getCurrentTime?.() || 0) : expected();
    bar.classList.toggle('can-ctl', ctl);
    const pb = q('.tdt-ms-play');
    pb.hidden = !ctl;
    pb.innerHTML = yt.state.playing ? I.pause : (yt.ended ? I.replay : I.play);
    const lab = T(yt.state.playing ? 'Pausa per tutti' : 'Riproduci per tutti');
    pb.setAttribute('aria-label', lab); pb.dataset.tip = lab;
    const seek = q('.tdt-ms-seek');
    seek.hidden = !ctl;
    if (!yt.isSeeking()) {
      q('.tdt-ms-time').textContent = clock(cur);
      if (d) seek.value = Math.round(cur / d * 1000);
    }
    q('.tdt-ms-dur').textContent = d ? clock(d) : '';
    const who = q('.tdt-yt-who');
    who.hidden = ctl;
    who.textContent = fmt('Lo comanda {0}', yt.state.byName);
    const muted = ytMuted() || yt.mutedByBrowser, v = +ls.get('tdt_yt_vol', '80');
    const vb = q('.tdt-ms-volb'); vb.innerHTML = muted || !v ? I.mute : I.vol;
    const vl = T(muted || !v ? 'Riattiva l\'audio solo per te' : 'Togli l\'audio solo per te');
    vb.setAttribute('aria-label', vl); vb.dataset.tip = vl;
    const vr = q('.tdt-ms-vol'); if (document.activeElement !== vr) vr.value = muted ? 0 : v;
    q('.tdt-ms-stop').hidden = !canClose();
  }
  function destroyYt() {
    const x = yt; yt = null;
    if (!x) return;
    clearInterval(x.timer); clearTimeout(x.blockT);
    try { x.player?.destroy?.(); } catch (_) { }
    x.tile.remove();
    try { updateGridLayout(); } catch (_) { } // eslint-disable-line no-undef
  }

  // ═══ API ═══════════════════════════════════════════════════════════════════
  function bind(s) {
    socket = s;
    s.on('mediaShare', ({ state, by } = {}) => apply(state || null, by, true));
    s.on('roomRules', ({ rules: r } = {}) => {
      if (!yt || !r) return;
      const was = canCtl();
      yt.state.controlAll = !!r.mediaControlAll;
      paintYt();
      if (was !== canCtl()) toast(T(canCtl() ? 'Ora puoi comandare anche tu il video di YouTube' : 'Il video di YouTube ora lo comandano chi l\'ha condiviso e gli organizzatori'), 3500);
    });
  }
  function load(state) { apply(state || null, null, false); }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildUi); else buildUi();
  window.TdtMediaShare = { bind, load, pickFile, askYouTube, startFile, get yt() { return yt && { ...yt.state }; }, get file() { return !!file; }, fileAudio: () => file?.audio || null }; // fileAudio: l'audio del video per la propria registrazione
})();
