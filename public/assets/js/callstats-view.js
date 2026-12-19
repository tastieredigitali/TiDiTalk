'use strict';
/**
 * 1.10.0 — Impostazioni → Qualità chiamate (solo amministratori).
 * Elenco delle chiamate con statistiche (server/callstats.js); aprendone una:
 * riepilogo per persona (collegamento, ricezione, perdite, ritardo, video
 * inviato, cosa lo limitava, giudizio) e quattro grafici nel tempo, una linea
 * per persona. Scarica in CSV (Excel) o i dati grezzi (JSON Lines).
 */
(function () {
  const T = (s) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(s) : s;
  const fmt = (s, ...a) => T(s).replace(/\{(\d)\}/g, (_, i) => (a[i] == null ? '' : a[i]));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const loc = () => window.I18n?.locale || undefined;
  const nf = (v, d = 0) => (v == null || !isFinite(v)) ? '—' : Number(v).toLocaleString(loc(), { maximumFractionDigits: d, minimumFractionDigits: 0 });
  const avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const max = (a) => a.length ? Math.max(...a) : null;
  const mode = (a) => { const m = new Map(); let b = null, n = 0; a.forEach(x => { if (!x) return; const c = (m.get(x) || 0) + 1; m.set(x, c); if (c > n) { n = c; b = x; } }); return b; };
  const SLOTS = 8;
  let root = null, calls = [], openId = null;

  async function load() {
    root = document.getElementById('csvRoot');
    if (!root) return;
    root.innerHTML = `<div class="hint">${T('Carico…')}</div>`;
    let data;
    try { data = await Tdt.api('/api/callstats'); } catch (e) { root.innerHTML = `<div class="alert alert-error">${esc(e.message)}</div>`; return; }
    calls = data.calls || [];
    const intro = document.getElementById('csvIntro');
    if (intro) intro.textContent = data.enabled
      ? fmt('Durante ogni chiamata ciascun partecipante manda un campione ogni 10 secondi: quanto invia e riceve, perdite, ritardo e tipo di collegamento. Si tengono {0} giorni.', data.days)
      : T('La raccolta è spenta (CALLSTATS=0 nel file .env): qui restano solo le chiamate già registrate.');
    if (!calls.length) { root.innerHTML = `<div class="empty">${T('Ancora nessuna chiamata con statistiche.')}</div>`; return; }
    root.innerHTML = `<div class="table-wrap"><table class="table csv-list"><thead><tr><th>${T('Quando')}</th><th>${T('Stanza')}</th><th>${T('Organizzatore')}</th><th>${T('Persone')}</th><th>${T('Dati')}</th><th></th></tr></thead><tbody>${calls.map(c => {
      const d = new Date(c.startedAt * 1000);
      const dur = c.endedAt ? Math.max(1, Math.round((c.endedAt - c.startedAt) / 60)) : null;
      return `<tr data-id="${c.id}"><td>${esc(d.toLocaleDateString(loc(), { day: 'numeric', month: 'short' }))} ${esc(d.toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' }))}${dur ? ` <span class="hint">· ${dur} min</span>` : ` <span class="badge badge-live">${T('In corso')}</span>`}</td><td translate="no">${esc(c.roomId || '—')}</td><td>${esc(c.hostName || '—')}</td><td>${c.participants.length || '—'}</td><td>${nf(c.bytes / 1024)} KB</td>
        <td class="csv-acts"><button class="btn btn-sm" data-act="open">${T('Apri')}</button><button class="btn btn-ghost btn-sm" data-act="raw">${T('Scarica')}</button><button class="btn btn-danger btn-sm" data-act="del">${T('Elimina')}</button></td></tr>`;
    }).join('')}</tbody></table></div><div id="csvDetail"></div>`;
    root.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => act(b.dataset.act, +b.closest('tr').dataset.id, b)));
    if (openId && calls.some(c => c.id === openId)) open(openId);
  }

  async function act(a, id, b) {
    if (a === 'open') return open(id);
    if (a === 'raw') return downloadRaw(id);
    if (a === 'del') {
      if (!confirm(T('Eliminare le statistiche di questa chiamata?'))) return;
      b.disabled = true;
      try { await Tdt.api(`/api/callstats/${id}`, { method: 'DELETE' }); if (openId === id) openId = null; load(); } catch (e) { Tdt.toast(e.message); b.disabled = false; }
    }
  }
  async function downloadRaw(id) {
    try {
      const r = await fetch(`/api/callstats/${id}?download=1`, { headers: { 'x-auth-token': Tdt.token() } });
      if (!r.ok) throw new Error(T('Non riesco a scaricare il file'));
      save(await r.blob(), `statistiche-chiamata-${id}.jsonl`);
    } catch (e) { Tdt.toast(e.message); }
  }
  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // ── una chiamata ────────────────────────────────────────────────────────────
  async function open(id) {
    openId = id;
    root.querySelectorAll('tr[data-id]').forEach(tr => tr.classList.toggle('on', +tr.dataset.id === id));
    const box = document.getElementById('csvDetail');
    box.innerHTML = `<div class="hint" style="margin-top:14px">${T('Carico…')}</div>`;
    let rows;
    try { rows = (await Tdt.api(`/api/callstats/${id}`)).rows || []; } catch (e) { box.innerHTML = `<div class="alert alert-error">${esc(e.message)}</div>`; return; }
    if (!rows.length) { box.innerHTML = `<div class="empty">${T('Nessun campione in questa chiamata.')}</div>`; return; }
    const c = calls.find(x => x.id === id) || {};
    const people = new Map();
    rows.forEach(r => { const k = r.n || '?'; if (!people.has(k)) people.set(k, []); people.get(k).push(r); });
    const names = [...people.keys()];
    const t0 = Math.min(...rows.map(r => r.t)), t1 = Math.max(...rows.map(r => r.t));
    const sum = names.map((n, i) => summary(n, people.get(n), i));
    const shown = names.slice(0, SLOTS);
    box.innerHTML = `
      <div class="csv-detail">
        <div class="csv-head"><div><h3 class="card-title">${esc(c.roomId || '')} · ${esc(new Date(t0).toLocaleString(loc(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }))}</h3>
          <div class="hint">${fmt('{0} campioni da {1} persone in {2} min', rows.length, names.length, Math.max(1, Math.round((t1 - t0) / 60000)))}</div></div>
          <div class="csv-acts"><button class="btn btn-ghost btn-sm" data-dl="csv">${T('Scarica CSV')}</button><button class="btn btn-ghost btn-sm" data-dl="raw">${T('Scarica dati grezzi')}</button></div></div>
        <div class="table-wrap"><table class="table csv-sum"><thead><tr>
          <th>${T('Persona')}</th><th>${T('Qualità')}</th><th>${T('Collegamento')}</th><th>${T('Riceve')}</th><th>${T('Perdite')}</th><th>${T('Ritardo')}</th><th>${T('Manda')}</th><th>${T('Limitato da')}</th></tr></thead>
          <tbody>${sum.map(s => `<tr>
            <td><span class="csv-key" style="--k:var(--series-${(s.i % SLOTS) + 1})"${s.i >= SLOTS ? ' data-off' : ''}></span><b translate="no">${esc(s.n)}</b>${s.g ? ` <span class="hint">${T('ospite')}</span>` : ''}<div class="hint" translate="no">${esc(s.ua || '')}</div></td>
            <td><span class="csv-q ${s.q}">${s.q === 'ok' ? '●' : s.q === 'mid' ? '▲' : '■'} ${T(s.q === 'ok' ? 'Buona' : s.q === 'mid' ? 'Media' : 'Scarsa')}</span></td>
            <td>${T(s.relay ? 'Tramite TURN' : 'Diretto')}${s.proto ? ` <span class="hint">${esc(s.proto.toUpperCase())}</span>` : ''}</td>
            <td>${nf(s.down)} kbit/s</td>
            <td>${nf(s.loss, 1)}% <span class="hint">${fmt('max {0}%', nf(s.lossMax, 1))}</span></td>
            <td>${nf(s.rtt)} ms <span class="hint">${fmt('max {0}', nf(s.rttMax))}</span></td>
            <td>${nf(s.up)} kbit/s${s.res ? ` <span class="hint">${esc(s.res)}${s.fps ? ' · ' + nf(s.fps) + ' fps' : ''}</span>` : ''}</td>
            <td>${s.lim ? `${T(s.lim === 'cpu' ? 'processore' : s.lim === 'bandwidth' ? 'banda' : s.lim)} <span class="hint">${nf(s.limPct)}%</span>` : '—'}</td>
          </tr>`).join('')}</tbody></table></div>
        ${names.length > SLOTS ? `<div class="hint">${fmt('Nei grafici le prime {0} persone; in tabella ci sono tutte.', SLOTS)}</div>` : ''}
        <div class="csv-legend" aria-hidden="true">${shown.map((n, i) => `<span><i style="background:var(--series-${i + 1})"></i>${esc(n)}</span>`).join('')}</div>
        <div class="csv-charts">
          ${chart('Riceve (kbit/s)', shown, people, t0, t1, r => r.down?.kbps, 0)}
          ${chart('Manda (kbit/s)', shown, people, t0, t1, r => (r.up?.a || 0) + (r.up?.v || 0) + (r.up?.s || 0), 0)}
          ${chart('Perdite in ricezione (%)', shown, people, t0, t1, r => r.down?.loss, 1)}
          ${chart('Ritardo andata e ritorno (ms)', shown, people, t0, t1, r => r.rtt, 0)}
        </div>
      </div>`;
    box.querySelector('[data-dl="csv"]').addEventListener('click', () => save(new Blob(['\ufeff' + csv(rows)], { type: 'text/csv;charset=utf-8' }), `statistiche-chiamata-${id}.csv`));
    box.querySelector('[data-dl="raw"]').addEventListener('click', () => downloadRaw(id));
    box.querySelectorAll('.csv-chart').forEach(hover);
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function summary(n, rs, i) {
    const pick = (f) => rs.map(f).filter(v => typeof v === 'number' && isFinite(v));
    const loss = pick(r => r.down?.loss), rtt = pick(r => r.rtt), lims = rs.map(r => r.up?.lim).filter(Boolean);
    const s = {
      n, i, g: rs.some(r => r.g), ua: mode(rs.map(r => r.ua)), relay: rs.some(r => r.relay), proto: mode(rs.map(r => r.proto)),
      down: avg(pick(r => r.down?.kbps)), loss: avg(loss), lossMax: max(loss), rtt: avg(rtt), rttMax: max(rtt),
      up: avg(pick(r => (r.up?.a || 0) + (r.up?.v || 0) + (r.up?.s || 0))), res: mode(rs.map(r => r.up?.res)), fps: avg(pick(r => r.up?.fps).filter(x => x > 0)),
      lim: mode(lims), limPct: rs.length ? lims.length * 100 / rs.length : 0,
    };
    s.q = (s.loss > 5 || s.rtt > 300) ? 'bad' : (s.loss > 2 || s.rtt > 150 || s.limPct > 30) ? 'mid' : 'ok';
    return s;
  }

  // grafico a linee: un asse, linee da 2px, griglia leggera, tooltip al passaggio
  const W = 560, H = 190, P = { l: 44, r: 10, t: 12, b: 24 };
  function chart(title, names, people, t0, t1, get, dec) {
    const series = names.map((n, i) => ({ n, i, pts: people.get(n).map(r => [r.t, get(r)]).filter(p => typeof p[1] === 'number' && isFinite(p[1])) }));
    const all = series.flatMap(s => s.pts.map(p => p[1]));
    const top = nice(Math.max(1, ...all));
    const X = (t) => P.l + (t1 > t0 ? (t - t0) / (t1 - t0) : 0.5) * (W - P.l - P.r);
    const Y = (v) => P.t + (1 - v / top) * (H - P.t - P.b);
    const ticks = [0, top / 2, top];
    const mins = Math.max(1, Math.round((t1 - t0) / 60000));
    const xt = [0, 0.5, 1].map(f => [P.l + f * (W - P.l - P.r), fmtClock(f * (t1 - t0))]);
    const paths = series.map(s => {
      if (!s.pts.length) return '';
      // un buco di più di 30 s (persona uscita e rientrata) spezza la linea
      let d = '', prev = null;
      s.pts.forEach(([t, v]) => { d += (prev == null || t - prev > 30000 ? 'M' : 'L') + X(t).toFixed(1) + ' ' + Y(v).toFixed(1); prev = t; });
      return `<path d="${d}" style="stroke:var(--series-${s.i + 1})"/>${s.pts.length === 1 ? `<circle cx="${X(s.pts[0][0])}" cy="${Y(s.pts[0][1])}" r="4" style="fill:var(--series-${s.i + 1})"/>` : ''}`;
    }).join('');
    const data = encodeURIComponent(JSON.stringify({ t0, t1, dec, s: series.map(s => ({ n: s.n, i: s.i, p: s.pts })) }));
    return `<figure class="csv-chart" data-c="${data}">
      <figcaption>${esc(T(title))}</figcaption>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(T(title))}">
        ${ticks.map(v => `<line class="g" x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="ax" x="${P.l - 6}" y="${Y(v) + 4}" text-anchor="end">${nf(v, v < 10 ? 1 : 0)}</text>`).join('')}
        ${xt.map(([x, l], k) => `<text class="ax" x="${x}" y="${H - 6}" text-anchor="${k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}">${l}</text>`).join('')}
        <g class="ln">${paths}</g>
        <line class="xh" x1="0" x2="0" y1="${P.t}" y2="${H - P.b}" visibility="hidden"/>
        <rect class="hit" x="${P.l}" y="0" width="${W - P.l - P.r}" height="${H}" fill="transparent"/>
      </svg>
      <div class="csv-tip" hidden></div>
    </figure>`;
    function fmtClock(ms) { const s = Math.round(ms / 1000); return mins >= 60 ? `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
  }
  function nice(v) { const p = Math.pow(10, Math.floor(Math.log10(v))); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; }
  function hover(fig) {
    const d = JSON.parse(decodeURIComponent(fig.dataset.c)), svg = fig.querySelector('svg'), xh = svg.querySelector('.xh'), tip = fig.querySelector('.csv-tip');
    const move = (e) => {
      const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * W;
      const f = Math.max(0, Math.min(1, (x - P.l) / (W - P.l - P.r))), t = d.t0 + f * (d.t1 - d.t0);
      const lines = d.s.map(s => { let best = null; s.p.forEach(p => { if (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p; }); return best && Math.abs(best[0] - t) < 15000 ? { n: s.n, i: s.i, v: best[1] } : null; }).filter(Boolean);
      if (!lines.length) { leave(); return; }
      xh.setAttribute('x1', x); xh.setAttribute('x2', x); xh.setAttribute('visibility', 'visible');
      tip.innerHTML = `<b>${new Date(t).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</b>` + lines.map(l => `<span><i style="background:var(--series-${l.i + 1})"></i>${esc(l.n)} <b>${nf(l.v, d.dec)}</b></span>`).join('');
      tip.hidden = false;
      const px = (x / W) * r.width;
      tip.style.left = Math.min(r.width - tip.offsetWidth - 4, Math.max(4, px + 12)) + 'px';
    };
    const leave = () => { xh.setAttribute('visibility', 'hidden'); tip.hidden = true; };
    svg.querySelector('.hit').addEventListener('pointermove', move);
    svg.querySelector('.hit').addEventListener('pointerleave', leave);
  }

  function csv(rows) {
    const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const num = (v) => (v == null || !isFinite(v)) ? '' : String(v).replace('.', ',');
    const head = ['Ora', 'Persona', 'Ospite', 'Browser', 'Riceve kbit/s', 'Perdite %', 'Jitter ms', 'Ritardo ms', 'Manda audio kbit/s', 'Manda video kbit/s', 'Manda schermo kbit/s', 'Risoluzione', 'fps', 'Limitato da', 'TURN', 'Protocollo'].map(h => q(T(h)));
    const out = [head.join(';')];
    rows.forEach(r => out.push([new Date(r.t).toLocaleString(loc()), r.n, r.g ? T('sì') : T('no'), r.ua, num(r.down?.kbps), num(r.down?.loss), num(r.down?.jit), num(r.rtt), num(r.up?.a), num(r.up?.v), num(r.up?.s), r.up?.res, num(r.up?.fps), r.up?.lim, r.relay ? T('sì') : T('no'), r.proto].map(q).join(';')));
    return out.join('\r\n');
  }

  document.addEventListener('click', (e) => { if (e.target.closest('button[data-tab="quality"]')) load(); });
  window.TdtCallStatsView = { load };
})();
