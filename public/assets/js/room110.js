'use strict';
/**
 * 1.10.0 — Stanza: volumi, video non visibili in pausa, sfondo della riunione.
 *
 * • Volumi (solo per te): ⋮ sul riquadro di una persona → «Volume» e, se sta
 *   presentando con l'audio, «Audio della sua presentazione». In Impostazioni
 *   della chiamata → Audio e video il «Volume della riunione» generale.
 *   Ogni volume resta salvato col nome della persona. La registrazione resta
 *   al volume originale. Agganci: room.js chiama apply(key, <audio>) ogni volta
 *   che crea o ricrea l'audio di qualcuno; tilemenu183.js chiama menuRows().
 * • Video non visibili: un riquadro fuori vista da più di 2 secondi (scorrendo
 *   la fila, nascosto da Vista, scheda in secondo piano) viene messo in pausa
 *   sul server, così non scarica niente; riparte appena torna in vista (il
 *   server chiede subito un fotogramma intero). Mai mentre registri, con la
 *   finestra mobile aperta o se la camera di quella persona si vede dentro la
 *   sua presentazione. Si spegne in Impostazioni → Aspetto.
 * • Sfondo della riunione: sei sfondi pronti o una tua immagine dietro i
 *   riquadri (Impostazioni → Aspetto). Solo per te, resta per le prossime
 *   riunioni su questo dispositivo.
 * • Password della stanza: richiesta agli ospiti, impostata dagli
 *   organizzatori (Impostazioni → Stanza); il tasto invito la copia col link.
 * • Statistiche di qualità: un campione ogni 10 s al server (se CALLSTATS ≠ 0).
 */
(function () {
  const T = (s) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(s) : s;
  const fmt = (s, ...a) => T(s).replace(/\{(\d)\}/g, (_, i) => (a[i] == null ? '' : a[i]));
  const toast = (m, ms) => window.showToast?.(m, ms || 2800);
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (_) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (_) { } },
  };
  const peersMap = () => (typeof peers !== 'undefined' ? peers : new Map()); // eslint-disable-line no-undef
  const audios = () => window._tdmeetPeerAudios || new Map();
  const clamp = (v) => Math.max(0, Math.min(100, Math.round(+v || 0)));

  // ═══ Volumi ════════════════════════════════════════════════════════════════
  let vol = { people: {}, screen: {}, master: 100 };
  try { vol = Object.assign(vol, JSON.parse(ls.get('tdt_vol', '{}')) || {}); } catch (_) { }
  const saveVol = () => ls.set('tdt_vol', JSON.stringify(vol));
  const nameOf = (peerId) => peersMap().get(peerId)?.displayName || '';
  const split = (key) => { const scr = /-screen$/.test(key); return { scr, id: scr ? key.slice(0, -7) : key }; };
  function levelOf(key) {
    const { scr, id } = split(key), n = nameOf(id);
    const v = (scr ? vol.screen : vol.people)[n];
    return v == null ? 100 : clamp(v);
  }
  function apply(key, a) {
    a = a || audios().get(key);
    if (!a) return;
    try { a.volume = (levelOf(key) / 100) * (clamp(vol.master) / 100); } catch (_) { }
  }
  const applyAll = () => audios().forEach((a, k) => apply(k, a));
  function setLevel(key, v) {
    const { scr, id } = split(key), n = nameOf(id);
    if (!n) return;
    const map = scr ? vol.screen : vol.people;
    v = clamp(v);
    if (v === 100) delete map[n]; else map[n] = v;
    saveVol(); apply(key); apply(id + (scr ? '' : '-screen'));
  }
  function setMaster(v) { vol.master = clamp(v); saveVol(); applyAll(); }

  const SPK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6.5 9H3v6h3.5L11 19z"/><path d="M15.5 8.8a4.5 4.5 0 0 1 0 6.4M18.4 6a8.5 8.5 0 0 1 0 12"/></svg>';
  const SCR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
  function slider(key, label, ico) {
    const row = document.createElement('div');
    row.className = 'tm-vol';
    row.innerHTML = `${ico}<span class="tm-vol-body"><span class="tm-vol-top"><span class="tm-vol-lbl"></span><b class="tm-vol-n"></b></span><input type="range" min="0" max="100" step="5"></span>`;
    row.querySelector('.tm-vol-lbl').textContent = T(label);
    const r = row.querySelector('input'), n = row.querySelector('.tm-vol-n');
    r.value = levelOf(key);
    r.setAttribute('aria-label', fmt('{0}: volume solo per te', nameOf(split(key).id)) + ' — ' + T(label));
    const paint = () => { n.textContent = r.value + '%'; r.style.setProperty('--p', r.value + '%'); };
    paint();
    r.addEventListener('input', () => { setLevel(key, r.value); paint(); });
    ['click', 'pointerdown'].forEach(ev => row.addEventListener(ev, (e) => e.stopPropagation()));
    return row;
  }
  /** Righe del menu ⋮ di una persona (tilemenu183.js). */
  function menuRows(tid) {
    if (!tid || tid === 'local' || !peersMap().has(tid)) return null;
    const f = document.createDocumentFragment();
    const sep = document.createElement('div'); sep.className = 'tm-sep'; sep.setAttribute('role', 'separator');
    f.appendChild(sep);
    f.appendChild(slider(tid, 'Volume solo per te', SPK));
    if (audios().has(tid + '-screen')) f.appendChild(slider(tid + '-screen', 'Audio della sua presentazione', SCR));
    return f;
  }

  // ═══ Video non visibili in pausa ═══════════════════════════════════════════
  const PAUSE_AFTER = 2000;
  const hiddenSince = new Map(), pausedByUs = new Set();
  const visOn = () => ls.get('tdt_vispause', '1') !== '0';
  const sock = () => window._tdSocket;
  function onScreen(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.05;
  }
  const tileOf = (c) => {
    const pid = c.appData?.producerPeerId;
    return c.appData?.mediaType === 'screen'
      ? document.querySelector(`[data-peer-id="${CSS.escape(pid + '-screen')}"]`)
      : document.getElementById('video-' + pid)?.closest('.video-tile');
  };
  // camera di chi presenta mostrata dentro lo schermo condiviso (screencam.js)
  function camShown(pid) {
    const v = document.getElementById('video-' + pid);
    if (!v || !v.srcObject) return false;
    return [...document.querySelectorAll('.tsc-cam video')].some(x => x.srcObject === v.srcObject && onScreen(x.closest('.tsc-cam')));
  }
  function keepAll() {
    return !visOn()
      || (typeof isRecording !== 'undefined' && isRecording) // eslint-disable-line no-undef
      || !!window.documentPictureInPicture?.window;
  }
  function tick() {
    if (typeof consumers === 'undefined') return; // eslint-disable-line no-undef
    const s = sock(); if (!s || !s.connected) return;
    const now = Date.now(), keep = keepAll(), tabOn = document.visibilityState === 'visible';
    for (const c of consumers.values()) { // eslint-disable-line no-undef
      if (c.kind !== 'video' || c.closed) continue;
      const seen = keep || (tabOn && (onScreen(tileOf(c)) || (c.appData?.mediaType !== 'screen' && camShown(c.appData?.producerPeerId))));
      if (seen) {
        hiddenSince.delete(c.id);
        if (pausedByUs.delete(c.id)) s.emit('resumeConsumer', { consumerId: c.id }, () => { });
        continue;
      }
      if (!hiddenSince.has(c.id)) { hiddenSince.set(c.id, now); continue; }
      if (!pausedByUs.has(c.id) && now - hiddenSince.get(c.id) >= PAUSE_AFTER) {
        pausedByUs.add(c.id);
        s.emit('pauseConsumer', { consumerId: c.id }, (r) => { if (r && r.error) pausedByUs.delete(c.id); });
      }
    }
    for (const id of [...pausedByUs]) if (!consumers.has(id)) pausedByUs.delete(id); // eslint-disable-line no-undef
    for (const id of [...hiddenSince.keys()]) if (!consumers.has(id)) hiddenSince.delete(id); // eslint-disable-line no-undef
  }
  let soon = 0;
  const tickSoon = () => { if (soon) return; soon = setTimeout(() => { soon = 0; tick(); }, 120); };
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', tickSoon);
  document.addEventListener('scroll', tickSoon, true);
  window.addEventListener('resize', tickSoon);
  // il socket si ricollega: il server ha consumer nuovi, quelli in pausa non ci sono più
  const resetPaused = () => { pausedByUs.clear(); hiddenSince.clear(); };

  // ═══ Sfondo della riunione (dietro i riquadri) ══════════════════════════════
  const BG = [
    ['none', 'Quello della piattaforma'],
    ['aurora', 'Aurora'], ['tramonto', 'Tramonto'], ['oceano', 'Oceano'],
    ['bosco', 'Bosco'], ['notte', 'Notte stellata'], ['sabbia', 'Sabbia'],
  ];
  const bgNow = () => ls.get('tdt_room_bg', 'none');
  function paintBg() {
    const v = bgNow();
    let el = document.getElementById('tdtRoomBg');
    if (v === 'none') { el?.remove(); document.body.classList.remove('tdt-has-roombg'); return; }
    if (!el) { el = document.createElement('div'); el.id = 'tdtRoomBg'; el.setAttribute('aria-hidden', 'true'); document.body.prepend(el); }
    if (v === 'image') {
      const img = ls.get('tdt_room_bg_img', '');
      if (!img) { ls.set('tdt_room_bg', 'none'); paintBg(); return; }
      el.dataset.rbg = 'image';
      el.style.backgroundImage = `url("${img}")`;
    } else { el.dataset.rbg = v; el.style.backgroundImage = ''; }
    document.body.classList.add('tdt-has-roombg');
  }
  function setBg(v) { ls.set('tdt_room_bg', v); paintBg(); }
  // una tua immagine: ridotta a 1920 px e salvata sul dispositivo
  async function pickBgImage(done) {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.addEventListener('change', async () => {
      const f = inp.files && inp.files[0]; inp.remove();
      if (!f) return;
      try {
        const bmp = await createImageBitmap(f);
        const k = Math.min(1, 1920 / bmp.width, 1080 / bmp.height);
        const c = document.createElement('canvas');
        c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        bmp.close?.();
        let url = c.toDataURL('image/jpeg', .82);
        if (!ls.set('tdt_room_bg_img', url)) { url = c.toDataURL('image/jpeg', .6); if (!ls.set('tdt_room_bg_img', url)) throw new Error('quota'); }
        setBg('image');
        done?.();
      } catch (e) {
        toast(T(String(e && e.message) === 'quota' ? 'Immagine troppo pesante per essere salvata su questo dispositivo' : 'Questa immagine non si riesce ad aprire'), 4000);
      }
    });
    inp.click();
  }

  // ═══ Impostazioni della chiamata ═══════════════════════════════════════════
  function hookSettings() {
    const CS = window.TdtCallSettings;
    if (!CS || !CS.extend) return;
    CS.extend('av', (body, { T: t }) => {
      const g = document.createElement('div');
      g.className = 'cs-group';
      g.innerHTML = `<div class="cs-field"><label for="csMasterVol">${t('Volume della riunione')}</label>
        <div class="cs-range-row"><input type="range" id="csMasterVol" min="0" max="100" step="5" class="cs-range"><b class="cs-range-n"></b></div>
        <small class="cs-hint">${t('Solo per te: alza o abbassa tutti insieme. Il volume di una persona si cambia dal ⋮ sul suo riquadro.')}</small></div>`;
      const r = g.querySelector('input'), n = g.querySelector('.cs-range-n');
      r.value = clamp(vol.master);
      const paint = () => { n.textContent = r.value + '%'; r.style.setProperty('--p', r.value + '%'); };
      paint();
      r.addEventListener('input', () => { setMaster(r.value); paint(); });
      body.appendChild(g);
    }, [['Volume della riunione', '#csMasterVol', 'volume casse audio generale altoparlante tutti']]);
    CS.extend('look', (body, { sw, T: t, rerender }) => {
      const g = document.createElement('div');
      g.className = 'cs-group';
      const cur = bgNow();
      g.innerHTML = `<div class="cs-group-title">${t('Sfondo della riunione')}</div>
        <div class="cs-bgs" id="csRoomBg" role="radiogroup" aria-label="${t('Sfondo della riunione')}">
          ${BG.map(([k, l]) => `<button type="button" class="cs-bg ${cur === k ? 'on' : ''}" data-v="${k}" role="radio" aria-checked="${cur === k}"><span class="cs-bg-sw" data-rbg="${k}"></span><span>${t(l)}</span></button>`).join('')}
          <button type="button" class="cs-bg ${cur === 'image' ? 'on' : ''}" data-v="image" role="radio" aria-checked="${cur === 'image'}"><span class="cs-bg-sw" data-rbg="image"></span><span>${t(cur === 'image' ? 'La tua immagine' : 'Una tua immagine…')}</span></button>
        </div>
        <small class="cs-hint">${t('Solo per te, dietro i riquadri. Resta per le prossime riunioni su questo dispositivo.')}</small>
        ${cur === 'image' ? `<button type="button" class="cs-btn" id="csRoomBgNew">🖼 <span>${t('Scegli un\'altra immagine')}</span></button>` : ''}
        ${sw('csVisPause', t('Metti in pausa i video che non vedi'), visOn(), t('I riquadri fuori vista (fila che scorre, scheda in secondo piano) non scaricano video finché non tornano in vista: meno banda e meno lavoro per il computer.'))}`;
      const img = ls.get('tdt_room_bg_img', '');
      const sw0 = g.querySelector('.cs-bg-sw[data-rbg="image"]');
      if (img) sw0.style.backgroundImage = `url("${img}")`;
      g.querySelector('#csRoomBg').addEventListener('click', (e) => {
        const b = e.target.closest('[data-v]'); if (!b) return;
        if (b.dataset.v === 'image' && (cur !== 'image' || !img)) { pickBgImage(rerender); return; }
        setBg(b.dataset.v); rerender();
      });
      g.querySelector('#csRoomBgNew')?.addEventListener('click', () => pickBgImage(rerender));
      g.querySelector('#csVisPause').addEventListener('change', (e) => { ls.set('tdt_vispause', e.target.checked ? '1' : '0'); tick(); });
      body.appendChild(g);
    }, [['Sfondo della riunione', '#csRoomBg', 'sfondo background immagine colore wallpaper griglia'], ['Metti in pausa i video che non vedi', '#csVisPause', 'pausa video banda risparmio nascosti']]);
  }

  // ═══ Password della stanza ══════════════════════════════════════════════════
  // Ospite: la password si chiede quando il server la vuole (PASSWORD_REQUIRED /
  // PASSWORD_WRONG); resta nella scheda (sessionStorage) per i rientri. Un link
  // con #pwd=… la porta già compilata. Organizzatori: Impostazioni → Stanza.
  const pwKey = () => 'tdt_rpw_' + (typeof ROOM_ID !== 'undefined' ? ROOM_ID : location.pathname.split('/').pop()); // eslint-disable-line no-undef
  function storedPassword() {
    try {
      const h = /(?:^|[#&])pwd=([^&]+)/.exec(location.hash);
      if (h) { const v = decodeURIComponent(h[1]); sessionStorage.setItem(pwKey(), v); history.replaceState(null, '', location.pathname + location.search); return v; }
      return sessionStorage.getItem(pwKey()) || '';
    } catch (_) { return ''; }
  }
  /** Chiede la password (Promise<string|null>: null = esce). */
  function askPassword(wrong) {
    return new Promise((res) => {
      document.querySelector('.tdt-pw-back')?.remove();
      const back = document.createElement('div');
      back.className = 'tdt-ms-back tdt-pw-back';
      back.innerHTML = `<form class="tdt-ms-dlg tdt-pw-dlg" role="dialog" aria-modal="true" aria-labelledby="tdtPwT" autocomplete="off">
          <div class="tdt-ms-dlg-ico tdt-pw-ico"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></svg></div>
          <h3 id="tdtPwT">${T('Questa riunione ha una password')}</h3>
          <p>${T('La trovi nell\'invito che ti hanno mandato, sotto il link.')}</p>
          <div class="tdt-pw-row"><input type="password" class="tdt-ms-url tdt-pw-in" required minlength="1" maxlength="64" autocapitalize="off" spellcheck="false" aria-label="${T('Password della riunione')}" placeholder="${T('Password')}"><button type="button" class="tdt-pw-eye" aria-label="${T('Mostra la password')}" aria-pressed="false"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg></button></div>
          <div class="tdt-ms-err" role="alert">${wrong ? T('Password sbagliata: controlla e riprova') : ''}</div>
          <div class="tdt-ms-acts">
            <button type="button" class="tdt-ms-btn ghost" data-act="no">${T('Annulla')}</button>
            <button type="submit" class="tdt-ms-btn primary">${T('Entra')}</button>
          </div>
        </form>`;
      document.body.appendChild(back);
      const inp = back.querySelector('input'), eye = back.querySelector('.tdt-pw-eye');
      const done = (v) => { back.remove(); res(v); };
      eye.addEventListener('click', () => { const show = inp.type === 'password'; inp.type = show ? 'text' : 'password'; eye.setAttribute('aria-pressed', String(show)); eye.setAttribute('aria-label', T(show ? 'Nascondi la password' : 'Mostra la password')); inp.focus(); });
      back.querySelector('[data-act="no"]').addEventListener('click', () => done(null));
      back.querySelector('form').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') done(null); });
      back.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const v = inp.value.trim(); if (!v) return; try { sessionStorage.setItem(pwKey(), v); } catch (_) { } done(v); });
      setTimeout(() => inp.focus(), 30);
    });
  }
  // organizzatori: password attuale (dal server all'ingresso e a ogni modifica)
  let roomPw = '';
  function setRoomPw(v, by) {
    const was = roomPw; roomPw = v || ''; window._tdRoomPassword = roomPw;
    if (by && was !== roomPw && by !== (typeof DISPLAY_NAME !== 'undefined' ? DISPLAY_NAME : '')) toast(fmt(roomPw ? '{0} ha impostato la password della stanza' : '{0} ha tolto la password della stanza', by), 3500); // eslint-disable-line no-undef
    if (window.TdtCallSettings?.isOpen && window.TdtCallSettings.section === 'room') window.TdtCallSettings.open?.('room');
  }
  function hookPasswordSettings() {
    window.TdtCallSettings?.extend?.('room', (body, { T: t, isHost, rerender }) => {
      if (!isHost()) return;
      const g = document.createElement('div');
      g.className = 'cs-group';
      g.innerHTML = `<div class="cs-group-title">${t('Password della stanza')}</div>
        <div class="cs-pw-row"><input type="text" id="csRoomPw" class="cs-select cs-pw-in" maxlength="64" autocomplete="off" spellcheck="false" placeholder="${t('Nessuna password')}"><button type="button" class="cs-btn cs-btn-accent" id="csRoomPwSave"></button></div>
        <div class="cs-row" id="csRoomPwActs"></div>
        <small class="cs-hint">${t('Gli ospiti la devono scrivere per entrare; tu e gli altri utenti registrati entrate senza. Vale anche per le prossime riunioni con questo codice, finché non la togli.')}</small>`;
      const inp = g.querySelector('#csRoomPw'), save = g.querySelector('#csRoomPwSave'), acts = g.querySelector('#csRoomPwActs');
      inp.value = roomPw;
      const paint = () => {
        const v = inp.value.trim();
        save.textContent = t(roomPw ? 'Cambia' : 'Imposta');
        save.disabled = !v || v === roomPw;
        acts.innerHTML = roomPw ? `<button type="button" class="cs-btn" id="csRoomPwCopy">🔗 <span>${t('Copia link e password')}</span></button><button type="button" class="cs-btn" id="csRoomPwDel">🔓 <span>${t('Togli la password')}</span></button>` : '';
        acts.querySelector('#csRoomPwCopy')?.addEventListener('click', () => { window.TdtCallSettings?.close?.(); document.getElementById('btnCopyLink')?.click(); });
        acts.querySelector('#csRoomPwDel')?.addEventListener('click', () => send(''));
      };
      const send = (v) => {
        save.disabled = true;
        window._tdSocket?.emit('roomPassword', { password: v }, (r) => {
          if (r && r.error) { toast(T(r.error), 3500); paint(); return; }
          setRoomPw(r.password || '', null);
          toast(T(r.password ? 'Password impostata: gli ospiti la dovranno scrivere per entrare' : 'Password tolta'), 3000);
          rerender();
        });
      };
      inp.addEventListener('input', paint);
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !save.disabled) { e.preventDefault(); send(inp.value.trim()); } });
      save.addEventListener('click', () => send(inp.value.trim()));
      paint();
      body.querySelector('.cs-group')?.after(g);
    }, [['Password della stanza', '#csRoomPw', 'password codice protezione accesso lucchetto passcode']]);
  }

  // ═══ Statistiche di qualità della chiamata (server/callstats.js) ═══════════
  // Un campione ogni 10 secondi: quanto mandi e ricevi, perdite, ritardo, tipo di
  // collegamento e, per ogni persona, la qualità del suo video da te. Le guarda
  // l'amministratore in Impostazioni → Qualità chiamate.
  let csOn = false, csTimer = null;
  const prevB = new Map(); // chiave → { bytes, t, lost, recv }
  function rate(key, bytes, now) {
    const p = prevB.get(key); prevB.set(key, { bytes, t: now });
    if (!p || now <= p.t || bytes < p.bytes) return 0;
    return Math.round((bytes - p.bytes) * 8 / (now - p.t)); // kbit/s (ms → *1000/1000)
  }
  function lossOf(key, lost, recv) {
    const k = key + '#l', p = prevB.get(k); prevB.set(k, { lost, recv });
    if (!p) return 0;
    const dl = Math.max(0, lost - p.lost), dr = Math.max(0, recv - p.recv);
    return dl + dr ? Math.round(dl * 1000 / (dl + dr)) / 10 : 0;
  }
  async function stats(tr) { try { return tr && !tr.closed ? await tr.getStats() : null; } catch (_) { return null; } }
  async function sample() {
    const s = window._tdSocket;
    if (!csOn || !s || !s.connected || typeof sendTransport === 'undefined') return; // eslint-disable-line no-undef
    const now = performance.now(), row = { up: {}, down: {}, peers: [] };
    const st = await stats(sendTransport); // eslint-disable-line no-undef
    if (st) {
      let a = 0, v = 0, best = null, lim = '';
      st.forEach(r => {
        if (r.type !== 'outbound-rtp') return;
        if (r.kind === 'audio') a += r.bytesSent || 0;
        else { v += r.bytesSent || 0; if (r.frameWidth && (!best || r.frameWidth > best.frameWidth)) best = r; if (r.qualityLimitationReason && r.qualityLimitationReason !== 'none') lim = r.qualityLimitationReason; }
      });
      row.up.a = rate('ua', a, now); row.up.v = rate('uv', v, now);
      if (best) { row.up.res = best.frameWidth + 'x' + best.frameHeight; row.up.fps = Math.round(best.framesPerSecond || 0); }
      if (lim) row.up.lim = lim;
      st.forEach(r => {
        if (r.type !== 'candidate-pair' || !(r.nominated || r.selected) || r.state !== 'succeeded') return;
        if (r.currentRoundTripTime != null) row.rtt = Math.round(r.currentRoundTripTime * 1000);
        const lc = st.get(r.localCandidateId);
        if (lc) { if (lc.candidateType === 'relay') row.relay = true; row.proto = String(lc.relayProtocol || lc.protocol || '').slice(0, 4); }
      });
    }
    const ss = await stats(typeof _screenTransport !== 'undefined' ? _screenTransport : null); // eslint-disable-line no-undef
    if (ss) { let b = 0; ss.forEach(r => { if (r.type === 'outbound-rtp') b += r.bytesSent || 0; }); row.up.s = rate('us', b, now); }
    const rs = await stats(typeof recvTransport !== 'undefined' ? recvTransport : null); // eslint-disable-line no-undef
    if (rs) {
      let b = 0, lost = 0, recv = 0, jit = 0, nj = 0;
      rs.forEach(r => {
        if (r.type !== 'inbound-rtp') return;
        b += r.bytesReceived || 0; lost += r.packetsLost || 0; recv += r.packetsReceived || 0;
        if (r.kind === 'audio' && r.jitter != null) { jit += r.jitter; nj++; }
      });
      row.down.kbps = rate('dn', b, now); row.down.loss = lossOf('dn', lost, recv);
      if (nj) row.down.jit = Math.round(jit / nj * 1000);
    }
    if (typeof consumers !== 'undefined') { // eslint-disable-line no-undef
      for (const c of consumers.values()) { // eslint-disable-line no-undef
        if (c.kind !== 'video' || c.closed || c.appData?.mediaType === 'screen') continue;
        const cs = await stats(c); if (!cs) continue;
        let b = 0, lost = 0, recv = 0, fps = 0, res = '';
        cs.forEach(r => { if (r.type === 'inbound-rtp') { b += r.bytesReceived || 0; lost += r.packetsLost || 0; recv += r.packetsReceived || 0; fps = Math.round(r.framesPerSecond || 0); if (r.frameWidth) res = r.frameWidth + 'x' + r.frameHeight; } });
        row.peers.push({ n: nameOf(c.appData?.producerPeerId), kbps: rate('c' + c.id, b, now), loss: lossOf('c' + c.id, lost, recv), fps, res });
      }
    }
    s.emit('callStats', { s: row });
  }
  function startStats(on) {
    csOn = !!on; clearInterval(csTimer); csTimer = null; prevB.clear();
    if (csOn) { sample(); csTimer = setInterval(sample, 10000); }
  }

  /** Dati dall'ingresso nella stanza (room.js joinRoom). */
  function joined(res) {
    if (!res) return;
    setRoomPw(res.roomPassword || '', null);
    startStats(res.callstats);
  }
  function bind(sock) {
    sock.on('roomPasswordInfo', ({ password, by } = {}) => setRoomPw(password || '', by));
  }

  function init() { paintBg(); hookSettings(); hookPasswordSettings(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.TdtRoom110 = { apply, applyAll, menuRows, levelOf, setLevel, setMaster, tick, resetPaused, setBg, storedPassword, askPassword, joined, bind, sample, get paused() { return [...pausedByUs]; }, get password() { return roomPw; } };
})();
