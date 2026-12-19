'use strict';
/* ═══════════════════════════════════════════════════════════════════════════
   1.10.0 — Video di YouTube visto insieme
   ───────────────────────────────────────────────────────────────────────────
   Il video NON passa dal server: ognuno lo carica da YouTube nel suo browser,
   il server tiene solo lo stato (quale video, in riproduzione o in pausa, a
   che punto) e lo gira a tutti. Così tutti vedono lo stesso punto.
   • Chi condivide, e gli organizzatori, comandano play / pausa / salto.
   • Con la regola mediaControlAll (Impostazioni della chiamata → Stanza)
     comandano tutti.
   • Gli ospiti possono condividere solo se possono presentare lo schermo.
   • Uno alla volta. Quando chi l'ha condiviso esce, il video si chiude.
   (Il video dal computer passa invece come presentazione: vedi mediashare.js
   lato client.)
   ═══════════════════════════════════════════════════════════════════════════ */

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** Link di YouTube → { id, start } (start in secondi) oppure null. */
function parseYouTube(raw) {
  let u;
  try { u = new URL(String(raw || '').trim().slice(0, 400)); } catch (_) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let id = '';
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v') || '';
    else { const m = /^\/(?:shorts|embed|live|v)\/([^/?#]+)/.exec(u.pathname); if (m) id = m[1]; }
  }
  if (!ID_RE.test(id)) return null;
  const t = u.searchParams.get('t') || u.searchParams.get('start') || '';
  let start = 0;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(t);
  if (m) start = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
  return { id, start: Math.min(start, 86400) };
}

/** Stato da mandare ai client (posizione ricalcolata a ora). */
function view(room) {
  const m = room && room._media;
  if (!m) return null;
  const pos = m.playing ? m.t + (Date.now() - m.at) / 1000 : m.t;
  return { type: 'youtube', id: m.id, by: m.by, byName: m.byName, playing: m.playing, t: Math.max(0, pos), at: Date.now(), controlAll: !!room.rules?.mediaControlAll };
}

function bindSocket(socket, { io, room, peer, inRoom, isHost }) {
  let tokens = 10, last = Date.now();
  const take = () => { const now = Date.now(); tokens = Math.min(10, tokens + (now - last) / 1000 * 4); last = now; if (tokens < 1) return false; tokens--; return true; };
  const cbOf = (cb) => (typeof cb === 'function' ? cb : () => { });
  const send = (r, by) => io.to(r.id).emit('mediaShare', { state: view(r), by });

  socket.on('mediaStart', (d, cb) => {
    cb = cbOf(cb);
    if (!inRoom()) return cb({ error: 'Non in stanza' });
    if (!take()) return cb({ error: 'Troppe richieste' });
    const r = room(), me = peer();
    if (me.isGuest && !r.rules.guestScreenShare) return cb({ error: 'Condividere è riservato agli organizzatori' });
    const yt = parseYouTube(d && d.url);
    if (!yt) return cb({ error: 'Link di YouTube non valido' });
    if (r._media && r._media.by !== socket.id && me.isGuest) return cb({ error: `${r._media.byName} sta già condividendo un video` });
    r._media = { id: yt.id, by: socket.id, byName: me.displayName, playing: true, t: yt.start, at: Date.now() };
    send(r, me.displayName);
    cb({ ok: true });
  });

  socket.on('mediaCtl', (d, cb) => {
    cb = cbOf(cb);
    if (!inRoom() || !d || typeof d !== 'object') return cb({ error: 'Non in stanza' });
    if (!take()) return cb({ error: 'Troppe richieste' });
    const r = room(), m = r._media;
    if (!m) return cb({ error: 'Nessun video condiviso' });
    if (m.by !== socket.id && !isHost() && !r.rules.mediaControlAll) return cb({ error: 'Il video lo comanda chi l\'ha condiviso' });
    const cur = view(r).t;
    const t = Number.isFinite(d.t) ? Math.max(0, Math.min(d.t, 86400)) : cur;
    if (d.action === 'play') { m.playing = true; m.t = t; }
    else if (d.action === 'pause') { m.playing = false; m.t = t; }
    else if (d.action === 'seek') { m.t = t; }
    else return cb({ error: 'Comando non valido' });
    m.at = Date.now();
    send(r, peer().displayName);
    cb({ ok: true });
  });

  socket.on('mediaStop', (_d, cb) => {
    cb = cbOf(cb);
    if (!inRoom()) return cb({ error: 'Non in stanza' });
    const r = room();
    if (!r._media) return cb({ ok: true });
    if (r._media.by !== socket.id && !isHost()) return cb({ error: 'Può chiuderlo chi l\'ha condiviso o un organizzatore' });
    r._media = null;
    send(r, peer().displayName);
    cb({ ok: true });
  });
}

/** Chi l'aveva condiviso è uscito: il video si chiude per tutti. */
function peerLeft(io, room, socketId) {
  if (room && room._media && room._media.by === socketId) { room._media = null; io.to(room.id).emit('mediaShare', { state: null }); }
}

module.exports = { parseYouTube, view, bindSocket, peerLeft };
