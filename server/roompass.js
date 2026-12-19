'use strict';
/* ═══════════════════════════════════════════════════════════════════════════
   1.10.0 — Password della stanza
   ───────────────────────────────────────────────────────────────────────────
   • Gli organizzatori la mettono, la cambiano o la tolgono dalla stanza
     (Impostazioni della chiamata → Stanza), dalla pianificazione o dall'API.
   • Gli ospiti la scrivono prima di entrare; chi è già stato ammesso (biglietto)
     non la riscrive. Gli organizzatori non la scrivono mai.
   • Resta nel database: vale anche dopo un riavvio e quando la stanza si riapre.
   • Tentativi sbagliati limitati per indirizzo e stanza (anti indovinelli).
   ═══════════════════════════════════════════════════════════════════════════ */
const crypto = require('crypto');

const MIN = 4, MAX = 64;
const WRONG_MAX = 8;                 // tentativi sbagliati…
const WRONG_WINDOW = 10 * 60 * 1000; // …ogni 10 minuti per indirizzo e stanza
const _wrong = new Map();            // 'ip|stanza' → [ts]
setInterval(() => {
  const now = Date.now();
  for (const [k, l] of _wrong) { const f = l.filter(t => now - t < WRONG_WINDOW); if (f.length) _wrong.set(k, f); else _wrong.delete(k); }
}, 60000).unref();

/** Pulisce quello che arriva dal client: '' = nessuna password; null = non valida. */
function clean(v) {
  if (v == null || v === '') return '';
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim();
  if (!s) return '';
  return s.length >= MIN && s.length <= MAX ? s : null;
}
const same = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

/** joinRoom di un ospite: null se può entrare, altrimenti il codice d'errore. */
function check(db, roomId, given, ip) {
  const pw = db.getRoomPassword(roomId);
  if (!pw) return null;
  if (typeof given !== 'string' || !given) return 'PASSWORD_REQUIRED';
  const k = ip + '|' + roomId;
  const list = (_wrong.get(k) || []).filter(t => Date.now() - t < WRONG_WINDOW);
  if (list.length >= WRONG_MAX) return 'PASSWORD_WAIT';
  if (same(given.trim(), pw)) return null;
  list.push(Date.now()); _wrong.set(k, list);
  return 'PASSWORD_WRONG';
}

/** Socket: 'roomPassword' { password } (solo organizzatori). Avvisa gli altri organizzatori. */
function bindSocket(socket, { io, db, room, peer, isHost }) {
  let last = 0;
  socket.on('roomPassword', (d, cb) => {
    cb = typeof cb === 'function' ? cb : () => { };
    if (!isHost()) return cb({ error: 'Solo gli organizzatori' });
    if (Date.now() - last < 800) return cb({ error: 'Troppe richieste, riprova tra poco' });
    last = Date.now();
    const pw = clean(d && d.password);
    if (pw === null) return cb({ error: `La password deve avere da ${MIN} a ${MAX} caratteri` });
    const r = room(), me = peer();
    db.setRoomPassword(r.id, pw, me.username || me.displayName);
    for (const sid of r.hostSocketIds()) io.to(sid).emit('roomPasswordInfo', { password: pw, by: me.displayName });
    cb({ ok: true, password: pw });
  });
}

module.exports = { clean, check, bindSocket, MIN, MAX };
