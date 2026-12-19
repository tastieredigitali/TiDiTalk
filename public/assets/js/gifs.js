'use strict';
/* ═══════════════════════════════════════════════════════════════════════════
   1.10.0 — GIF: emoji animate (Noto Animated Emoji di Google, CC BY 4.0)
   ───────────────────────────────────────────────────────────────────────────
   Libreria tutta in locale (setup-gifs.sh → /assets/vendor/gifs, aggiornata
   ogni notte): elenco api.json, un'animazione Lottie <codice>.json e
   un'immagine ferma <codice>.svg per ognuna, riproduttore lottie_light.
   • open(anchor, { onPick, title }) — selettore con ricerca (nelle 4 lingue
     dell'app grazie ai nomi delle emoji di vendor/emoji), categorie, recenti;
     passando sopra una casella l'animazione parte.
   • render(el, codice, { loop }) — anima dentro un elemento (in chat si ferma
     quando esce dalla vista, per non pesare).
   • bind(socket) — GIF sul riquadro di chi la manda ('peerGif'), 5 secondi.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  const BASE = '/assets/vendor/gifs/';
  const T = (s) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(s) : s;
  const RECENT_KEY = 'tdt_gif_recent';
  const TILE_MS = 5000;
  const CATS = [
    ['Smileys and emotions', 'Faccine', '1f600'], ['People', 'Persone', '1f44b'], ['Animals and nature', 'Animali e natura', '1f431'],
    ['Food and drink', 'Cibo', '1f355'], ['Travel and places', 'Viaggi', '1f680'], ['Activities and events', 'Feste e attività', '1f389'],
    ['Objects', 'Oggetti', '1f4a1'], ['Symbols', 'Simboli', '2764_fe0f'], ['Flags', 'Bandiere', '1f3c1'],
  ];

  let icons = null, loading = null, names = null, namesLang = null, lottieP = null;
  const jsonCache = new Map();
  const el = (tag, cls, attrs) => { const n = document.createElement(tag); if (cls) n.className = cls; if (attrs) for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };
  const charOf = (code) => { try { return String.fromCodePoint(...code.split('_').map(h => parseInt(h, 16))); } catch (_) { return ''; } };
  const bare = (s) => String(s || '').replace(/\uFE0F/g, '');
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const lang = () => { const l = window.I18n?.locale || 'it'; return ['it', 'en', 'fr', 'de'].includes(l) ? l : 'en'; };

  // ── dati ─────────────────────────────────────────────────────────────────
  function load() {
    if (icons) return Promise.resolve(icons);
    if (!loading) loading = fetch(BASE + 'api.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(d => {
      icons = (d.icons || []).filter(i => /^[0-9a-f_]+$/.test(i.codepoint || '')).map(i => ({
        code: i.codepoint, cat: (i.categories || [])[0] || '', pop: i.popularity || 0,
        tags: (i.tags || []).map(t => String(t).replace(/:/g, ' ').replace(/[-_]/g, ' ')).join(' '),
      })).sort((a, b) => b.pop - a.pop);
      return icons;
    }).catch(e => { loading = null; throw e; });
    return loading;
  }
  // nomi delle emoji nella lingua dell'app (stessi file della barra reazioni)
  function loadNames() {
    const l = lang();
    if (names && namesLang === l) return Promise.resolve(names);
    return Promise.all([l, 'en'].filter((x, i, a) => a.indexOf(x) === i).map(x => fetch(`/assets/vendor/emoji/emoji-${x}.json`).then(r => r.ok ? r.json() : []).catch(() => [])))
      .then(lists => {
        const m = new Map();
        for (const list of lists) for (const r of list || []) { const k = bare(r[0]); m.set(k, (m.get(k) || '') + ' ' + r[2] + ' ' + (r[3] || '')); }
        names = m; namesLang = l; return m;
      });
  }
  function lottie() {
    if (window.lottie) return Promise.resolve(window.lottie);
    if (!lottieP) lottieP = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = BASE + 'lottie_light.min.js';
      s.onload = () => window.lottie ? res(window.lottie) : rej(new Error('lottie'));
      s.onerror = () => { lottieP = null; rej(new Error('lottie')); };
      document.head.appendChild(s);
    });
    return lottieP;
  }
  function anim(code) {
    if (jsonCache.has(code)) return jsonCache.get(code);
    const p = fetch(BASE + code + '.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
    p.catch(() => jsonCache.delete(code));
    jsonCache.set(code, p);
    if (jsonCache.size > 120) jsonCache.delete(jsonCache.keys().next().value);
    return p;
  }

  // ── animazione dentro un elemento ────────────────────────────────────────
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((es) => es.forEach(e => {
    const a = e.target._tdtGif; if (!a) return;
    if (e.isIntersecting) a.play(); else a.pause();
  }), { rootMargin: '60px' }) : null;
  function render(box, code, opts = {}) {
    if (!box || !code) return;
    box.classList.add('tdt-gif');
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', opts.label || ('GIF ' + charOf(code)));
    const still = el('img', 'tdt-gif-still', { src: BASE + code + '.svg', alt: '', draggable: 'false' });
    still.onerror = () => { still.remove(); box.classList.add('tdt-gif-missing'); box.textContent = charOf(code) || '🎞'; };
    box.appendChild(still);
    Promise.all([lottie(), anim(code)]).then(([L, data]) => {
      if (!box.isConnected && !opts.detached) return;
      const a = L.loadAnimation({ container: box, renderer: 'svg', loop: opts.loop !== false, autoplay: true, animationData: JSON.parse(JSON.stringify(data)) });
      a.addEventListener('DOMLoaded', () => still.remove());
      box._tdtGif = a;
      if (io && opts.observe !== false) io.observe(box);
    }).catch(() => { /* resta l'immagine ferma */ });
  }
  function destroy(box) { if (!box) return; try { io?.unobserve(box); box._tdtGif?.destroy(); } catch (_) { } box._tdtGif = null; }

  // ── selettore ────────────────────────────────────────────────────────────
  let pick = null, onPick = null, anchorEl = null, curCat = 'recent', hoverA = null;
  function recent() { try { const r = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(r) ? r.filter(x => /^[0-9a-f_]+$/.test(x)).slice(0, 24) : []; } catch (_) { return []; } }
  function pushRecent(code) { const r = recent().filter(x => x !== code); r.unshift(code); try { localStorage.setItem(RECENT_KEY, JSON.stringify(r.slice(0, 24))); } catch (_) { } }

  function build() {
    pick = el('div', 'tdt-gpick hidden', { role: 'dialog', 'aria-label': T('GIF') });
    pick.innerHTML = `
      <div class="tdt-gpick-head"><span class="tdt-gpick-title"></span><button type="button" class="tdt-gpick-x" aria-label="${T('Chiudi')}" data-tip="${T('Chiudi')}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="tdt-gpick-search"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg><input type="search" autocomplete="off" spellcheck="false"></div>
      <div class="tdt-gpick-tabs" role="tablist"></div>
      <div class="tdt-gpick-body"></div>
      <div class="tdt-gpick-foot" translate="no">Noto Emoji · Google · CC BY 4.0</div>`;
    const inp = pick.querySelector('input');
    inp.placeholder = T('Cerca una GIF');
    inp.setAttribute('aria-label', T('Cerca una GIF'));
    let t = null;
    inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(renderBody, 120); });
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close(true); } if (e.key === 'Enter') { e.preventDefault(); pick.querySelector('.tdt-gpick-cell')?.click(); } });
    pick.querySelector('.tdt-gpick-x').addEventListener('click', () => close(true));
    const tabs = pick.querySelector('.tdt-gpick-tabs');
    [['recent', 'Recenti', '1f552'], ...CATS.map(c => [c[0], c[1], c[2]])].forEach(([id, label, code]) => {
      const b = el('button', 'tdt-gpick-tab', { type: 'button', role: 'tab', 'data-cat': id, 'aria-label': T(label), 'data-tip': T(label) });
      const img = el('img', '', { src: BASE + code + '.svg', alt: '', draggable: 'false' });
      img.onerror = () => { img.remove(); b.textContent = charOf(code); };
      b.appendChild(img);
      tabs.appendChild(b);
    });
    tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; curCat = b.dataset.cat; inp.value = ''; renderBody(); });
    const body = pick.querySelector('.tdt-gpick-body');
    body.addEventListener('click', (e) => {
      const c = e.target.closest('.tdt-gpick-cell'); if (!c) return;
      pushRecent(c.dataset.code);
      const f = onPick; close(false);
      try { f && f(c.dataset.code); } catch (_) { }
    });
    // anteprima animata al passaggio (una alla volta)
    body.addEventListener('pointerover', (e) => {
      const c = e.target.closest('.tdt-gpick-cell'); if (!c || c._live) return;
      body.querySelectorAll('.tdt-gpick-cell.live').forEach(x => { destroy(x._live); x._live?.remove(); x._live = null; x.classList.remove('live'); });
      const box = el('span', 'tdt-gpick-live'); c.appendChild(box); c._live = box; c.classList.add('live');
      render(box, c.dataset.code, { observe: false });
    });
    pick.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.appendChild(pick);
    document.addEventListener('pointerdown', (e) => {
      if (!pick || pick.classList.contains('hidden')) return;
      if (pick.contains(e.target) || (anchorEl && anchorEl.contains(e.target))) return;
      close(false);
    }, true);
    window.addEventListener('resize', place);
  }
  function cellOf(code, label) {
    const b = el('button', 'tdt-gpick-cell', { type: 'button', 'data-code': code, 'aria-label': label || charOf(code) });
    const img = el('img', '', { src: BASE + code + '.svg', alt: '', loading: 'lazy', draggable: 'false' });
    img.onerror = () => b.remove();
    b.appendChild(img);
    return b;
  }
  function renderBody() {
    const body = pick.querySelector('.tdt-gpick-body');
    pick.querySelectorAll('.tdt-gpick-tab').forEach(b => b.classList.toggle('on', b.dataset.cat === curCat));
    body.textContent = '';
    if (!icons) { body.appendChild(Object.assign(el('div', 'tdt-gpick-msg'), { textContent: T('Carico le GIF…') })); return; }
    const q = norm(pick.querySelector('input').value.trim());
    let list;
    if (q) {
      const words = q.split(/\s+/).filter(Boolean);
      list = icons.filter(i => {
        const hay = norm(i.tags + ' ' + (names?.get(bare(charOf(i.code))) || ''));
        return words.every(w => hay.includes(w));
      }).slice(0, 120);
    } else if (curCat === 'recent') {
      const r = recent();
      list = r.length ? r.map(code => icons.find(i => i.code === code)).filter(Boolean) : icons.slice(0, 48);
    } else list = icons.filter(i => i.cat === curCat);
    if (!list.length) { body.appendChild(Object.assign(el('div', 'tdt-gpick-msg'), { textContent: T('Nessuna GIF trovata') })); return; }
    const grid = el('div', 'tdt-gpick-grid');
    for (const i of list) grid.appendChild(cellOf(i.code, (names?.get(bare(charOf(i.code))) || '').trim().split('  ')[0] || i.tags));
    body.appendChild(grid);
    body.scrollTop = 0;
  }
  function place() {
    if (!pick || pick.classList.contains('hidden')) return;
    const phone = window.matchMedia('(max-width: 640px)').matches;
    pick.classList.toggle('tdt-gpick-sheet', phone);
    if (phone || !anchorEl) { pick.style.left = pick.style.top = pick.style.bottom = ''; return; }
    const r = anchorEl.getBoundingClientRect();
    const w = pick.offsetWidth, h = pick.offsetHeight;
    let left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
    let top = r.top - h - 10;
    if (top < 8) top = Math.min(window.innerHeight - h - 8, r.bottom + 10);
    pick.style.left = left + 'px'; pick.style.top = Math.max(8, top) + 'px'; pick.style.bottom = '';
  }
  function open(anchor, opts = {}) {
    if (!pick) build();
    anchorEl = anchor || null; onPick = opts.onPick || null;
    pick.querySelector('.tdt-gpick-title').textContent = T(opts.title || 'GIF');
    pick.classList.remove('hidden');
    anchorEl?.setAttribute('aria-expanded', 'true');
    curCat = 'recent';
    renderBody(); place();
    Promise.all([load(), loadNames()]).then(() => { if (!pick.classList.contains('hidden')) { renderBody(); place(); } })
      .catch(() => { const body = pick.querySelector('.tdt-gpick-body'); body.textContent = ''; body.appendChild(Object.assign(el('div', 'tdt-gpick-msg'), { textContent: T('Le GIF non sono installate su questo server (setup-gifs.sh)') })); });
    if (!window.matchMedia('(pointer: coarse)').matches) setTimeout(() => pick.querySelector('input')?.focus({ preventScroll: true }), 30);
  }
  function close(focusBack) {
    if (!pick || pick.classList.contains('hidden')) return;
    pick.classList.add('hidden');
    pick.querySelectorAll('.tdt-gpick-cell.live').forEach(x => { destroy(x._live); x._live?.remove(); x._live = null; x.classList.remove('live'); });
    anchorEl?.setAttribute('aria-expanded', 'false');
    if (focusBack && anchorEl?.isConnected) anchorEl.focus();
    anchorEl = null; onPick = null;
  }
  const isOpen = () => !!pick && !pick.classList.contains('hidden');
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) { e.stopPropagation(); close(true); } }, true);

  // ── GIF sul riquadro di chi la manda ─────────────────────────────────────
  function tileOf(peerId, socket) {
    if (socket && peerId === socket.id) return document.querySelector('.video-tile.local');
    return document.querySelector(`.video-tile[data-peer-id="${CSS.escape(String(peerId))}"]`);
  }
  function showOnTile(peerId, name, code, socket) {
    let t = tileOf(peerId, socket);
    const visible = t && t.getClientRects().length && !t.classList.contains('lv-out');
    let box;
    if (visible) {
      t.querySelector(':scope > .tdt-gif-tile')?.remove();
      box = el('div', 'tdt-gif-tile', { 'aria-hidden': 'true' });
      t.appendChild(box);
    } else {
      // riquadro non in vista (oltre il massimo, nascosto): la GIF compare in basso a sinistra col nome
      box = el('div', 'tdt-gif-tile tdt-gif-float', { 'aria-hidden': 'true' });
      document.body.appendChild(box);
    }
    const anim = el('div', 'tdt-gif-anim'); box.appendChild(anim);
    const who = el('span', 'tdt-gif-who', { translate: 'no' }); who.textContent = name; box.appendChild(who);
    render(anim, code, { observe: false });
    requestAnimationFrame(() => box.classList.add('on'));
    setTimeout(() => { box.classList.remove('on'); setTimeout(() => { destroy(anim); box.remove(); }, 400); }, TILE_MS);
  }
  function bind(socket) {
    socket.on('peerGif', ({ peerId, displayName, gif } = {}) => {
      if (typeof gif !== 'string' || !/^[0-9a-f_]+$/.test(gif)) return;
      showOnTile(peerId, socket && peerId === socket.id ? T('Tu') : String(displayName || '').slice(0, 50), gif, socket);
      try { window.sounds?.reaction?.('🎉'); } catch (_) { }
    });
  }

  window.TdtGif = { open, close, isOpen, render, destroy, bind, load, charOf };
})();
