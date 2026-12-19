'use strict';
/* ═══════════════════════════════════════════════════════════════════════════
   1.10.0 — Statistiche di qualità delle chiamate
   ───────────────────────────────────────────────────────────────────────────
   Ogni browser in stanza manda ogni 10 secondi un riassunto delle sue
   statistiche WebRTC (banda in uscita e in entrata, perdita, ritardo, jitter,
   risoluzione, percorso diretto o TURN). Si salvano in
   data/callstats/<id riunione>.jsonl, una riga per campione.
   Il pannello (Impostazioni → Qualità chiamate) le mostra in grafici per
   persona e le fa scaricare. Si tengono CALLSTATS_DAYS giorni (30).
   CALLSTATS=0 in .env spegne la raccolta.
   ═══════════════════════════════════════════════════════════════════════════ */
const fs = require('fs');
const { pipeline } = require('stream');
const path = require('path');

const ENABLED = process.env.CALLSTATS !== '0';
const DIR = path.join(process.env.DB_DIR || path.join(__dirname, '../data'), 'callstats');
const DAYS = Math.max(1, Math.min(365, parseInt(process.env.CALLSTATS_DAYS || '30', 10) || 30));
const FILE_MAX = 20 * 1024 * 1024; // per riunione

try { fs.mkdirSync(DIR, { recursive: true }); } catch (_) { }
function prune() {
  const old = Date.now() - DAYS * 86400000;
  fs.readdir(DIR, (err, list) => {
    if (err) return;
    for (const f of list) {
      const p = path.join(DIR, f);
      fs.stat(p, (e, st) => { if (!e && st.mtimeMs < old) fs.rm(p, { force: true }, () => { }); });
    }
  });
}
prune();
setInterval(prune, 6 * 3600000).unref();

const fileOf = (logId) => path.join(DIR, `${parseInt(logId, 10)}.jsonl`);
const num = (v, max) => (Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v * 10) / 10)) : undefined);
const str = (v, max) => (typeof v === 'string' ? v.replace(/[^\w .:x/-]/g, '').slice(0, max) : undefined);

/** Campione dal browser → riga pulita (solo numeri e poche parole note). */
function clean(d) {
  if (!d || typeof d !== 'object') return null;
  const up = d.up && typeof d.up === 'object' ? d.up : {}, down = d.down && typeof d.down === 'object' ? d.down : {};
  const row = {
    up: { a: num(up.a, 1e5), v: num(up.v, 1e5), s: num(up.s, 1e5), res: str(up.res, 12), fps: num(up.fps, 240), lim: str(up.lim, 12) },
    down: { kbps: num(down.kbps, 1e6), loss: num(down.loss, 100), jit: num(down.jit, 1e4) },
    rtt: num(d.rtt, 1e5), relay: d.relay === true ? true : undefined, proto: str(d.proto, 4),
    peers: Array.isArray(d.peers) ? d.peers.slice(0, 25).map(p => p && typeof p === 'object' ? {
      n: typeof p.n === 'string' ? p.n.replace(/[\u0000-\u001f]/g, '').slice(0, 50) : '',
      kbps: num(p.kbps, 1e5), loss: num(p.loss, 100), fps: num(p.fps, 240), res: str(p.res, 12),
    } : null).filter(Boolean) : undefined,
  };
  return row;
}

/** Socket 'callStats' (al massimo un campione ogni 4 secondi). */
function bindSocket(socket, { room, peer, inRoom }) {
  let last = 0;
  socket.on('callStats', (d) => {
    if (!ENABLED || !inRoom()) return;
    const now = Date.now();
    if (now - last < 4000) return;
    last = now;
    const r = room(), me = peer();
    if (!r.logId) return;
    const row = clean(d && d.s);
    if (!row) return;
    const line = JSON.stringify({ t: now, n: me.displayName, g: me.isGuest ? 1 : 0, ua: me.ua ? `${me.ua.browser || ''} ${me.ua.os || ''}`.trim().slice(0, 40) : undefined, ...row }) + '\n';
    const f = fileOf(r.logId);
    fs.stat(f, (e, st) => { if (!e && st.size > FILE_MAX) return; fs.appendFile(f, line, () => { }); });
  });
}

/** API per il pannello (solo amministratori). */
function install(app, { adminMiddleware, db }) {
  app.get('/api/callstats', adminMiddleware, (req, res) => {
    let files = [];
    try { files = fs.readdirSync(DIR).filter(f => /^\d+\.jsonl$/.test(f)); } catch (_) { }
    const out = [];
    for (const f of files) {
      const id = parseInt(f, 10);
      let st; try { st = fs.statSync(path.join(DIR, f)); } catch (_) { continue; }
      const log = db.getRoomLog ? db.getRoomLog(id) : null;
      out.push({ id, roomId: log?.roomId || '', startedAt: log?.startedAt || Math.floor(st.birthtimeMs / 1000), endedAt: log?.endedAt || null, hostName: log?.hostName || '', participants: log?.participants || [], bytes: st.size, updatedAt: Math.floor(st.mtimeMs / 1000) });
    }
    out.sort((a, b) => b.startedAt - a.startedAt);
    res.json({ enabled: ENABLED, days: DAYS, calls: out.slice(0, 200) });
  });
  app.get('/api/callstats/:id', adminMiddleware, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: 'id non valido' });
    const f = fileOf(id);
    if (!fs.existsSync(f)) return res.status(404).json({ error: 'Statistiche non trovate' });
    if (req.query.download === '1') {
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="statistiche-chiamata-${id}.jsonl"`);
      return pipeline(fs.createReadStream(f), res, () => { }); // scaricamento interrotto: il file si chiude
    }
    const rows = [];
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) { if (!line) continue; try { rows.push(JSON.parse(line)); } catch (_) { } }
    res.json({ id, rows });
  });
  app.delete('/api/callstats/:id', adminMiddleware, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (Number.isFinite(id)) fs.rm(fileOf(id), { force: true }, () => { });
    res.json({ ok: true });
  });
}

module.exports = { ENABLED, bindSocket, install, clean };
