'use strict';
/* ═══════════════════════════════════════════════════════════════════════════
   1.10.0 — File nella chat
   ───────────────────────────────────────────────────────────────────────────
   • Chi è in stanza carica un file (POST con la chiave avuta all'ingresso),
     poi lo manda in chat come messaggio di tipo 'file' (index.js / chat.js).
   • Il file resta sul server finché la stanza esiste: quando si chiude (o il
     messaggio viene eliminato) il file sparisce. All'avvio la cartella si
     svuota (dopo un riavvio le stanze di prima non esistono più).
   • Si scarica solo con il link firmato che c'è nel messaggio. Sempre come
     allegato; le immagini vere (controllate dai primi byte) anche in anteprima,
     con un CSP che non fa girare niente.
   ═══════════════════════════════════════════════════════════════════════════ */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream');

const DIR = path.join(process.env.DB_DIR || path.join(__dirname, '../data'), 'room-files');
const MAX_MB = Math.max(1, parseInt(process.env.CHAT_FILE_MAX_MB || '1024', 10) || 1024);             // 1 GB a file
const ROOM_MAX_MB = Math.max(MAX_MB, parseInt(process.env.CHAT_FILES_ROOM_MAX_MB || '10240', 10) || 10240); // 10 GB a riunione
const MIN_FREE = Math.max(0, parseInt(process.env.CHAT_FILES_MIN_FREE_MB || '2048', 10) || 0) * 1048576;   // spazio che resta sempre libero sul disco
let pending = 0; // byte dei caricamenti in corso (tutte le stanze)
const sizeLabel = (mb) => mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB`.replace('.', ',') : `${mb} MB`;
/** Byte liberi sul disco dei file (null se il sistema non lo dice). */
function freeBytes() { try { const st = fs.statfsSync(DIR); return Number(st.bavail) * Number(st.bsize); } catch (_) { return null; } }
const ROOM_MAX_FILES = 200;
const IMG = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }
try { fs.mkdirSync(DIR, { recursive: true }); } catch (_) { }

let SECRET = '';
const sig = (...parts) => crypto.createHmac('sha256', SECRET).update(parts.join('|')).digest('base64url').slice(0, 32);
const eq = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const roomDir = (roomId) => path.join(DIR, roomId);
const files = (room) => room._files || (room._files = new Map());

/** Nome sicuro: niente percorsi, niente caratteri di controllo, al massimo 120 caratteri. */
function cleanName(n) {
  const s = String(n || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim();
  const out = s.replace(/^\.+/, '').slice(-120);
  return out || 'file';
}
function imageType(head) {
  if (head.length < 12) return null;
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47) return 'png';
  if (head[0] === 0xFF && head[1] === 0xD8 && head[2] === 0xFF) return 'jpg';
  if (head.toString('ascii', 0, 6) === 'GIF87a' || head.toString('ascii', 0, 6) === 'GIF89a') return 'gif';
  if (head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Chiave di caricamento data all'ingresso: vale per quel socket in quella stanza. */
const uploadKey = (roomId, socketId) => sig('up', roomId, socketId);
/** Dati del file per il messaggio di chat (link firmato compreso). */
function publicInfo(roomId, f) {
  const k = sig('dl', roomId, f.id);
  return { id: f.id, name: f.name, size: f.size, image: f.image ? true : undefined, url: `/api/room-files/${roomId}/${f.id}?k=${k}` }; // niente nome nel percorso: «.html» lo bloccherebbe
}
function get(room, id) { return room && room._files ? room._files.get(String(id)) || null : null; }
function remove(room, id) {
  const f = get(room, id); if (!f) return;
  room._files.delete(f.id);
  fs.rm(f.path, { force: true }, () => { });
}
function drop(roomId) {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(String(roomId))) return;
  fs.rm(roomDir(roomId), { recursive: true, force: true }, () => { });
}

function install(app, { rooms, secret, voterKeyOf }) {
  SECRET = secret;

  app.post('/api/room-files/:roomId', (req, res) => {
    // rifiuto: si chiude la connessione, così il browser smette di spedire (e non si mescola con la richiesta dopo)
    const fail = (code, error) => { res.set('Connection', 'close'); req.resume(); res.status(code).json({ error }); };
    const check = req.query.check === '1'; // 1.10.0: «ci sta?» prima di spedire un file grosso
    const roomId = String(req.params.roomId || '');
    const sid = String(req.query.sid || '');
    const room = rooms.get(roomId);
    if (!room || !/^[A-Za-z0-9_-]{1,40}$/.test(sid) || !eq(String(req.query.k || ''), uploadKey(roomId, sid))) return fail(403, 'Non puoi caricare file in questa stanza');
    const peer = room.peers.get(sid);
    if (!peer) return fail(403, 'Non sei più nella riunione');
    if (peer._uploading) return fail(429, 'Aspetta che finisca il caricamento in corso');
    const declared = parseInt((check ? req.query.size : req.headers['content-length']) || '0', 10);
    const max = MAX_MB * 1024 * 1024;
    if (!declared) return fail(400, 'File vuoto');
    if (declared > max) return fail(413, `Il file è troppo grande: al massimo ${sizeLabel(MAX_MB)}`);
    const list = files(room);
    let used = room._filesPending || 0; for (const f of list.values()) used += f.size;
    if (list.size >= ROOM_MAX_FILES || used + declared > ROOM_MAX_MB * 1024 * 1024) return fail(413, 'Spazio per i file di questa riunione esaurito');
    // un disco pieno fermerebbe anche il database: resta sempre libero almeno MIN_FREE
    const free = freeBytes();
    if (free != null && free - pending - declared < MIN_FREE) return fail(507, 'Sul server non c\'è abbastanza spazio per questo file');
    if (check) return res.json({ ok: true });

    const id = crypto.randomBytes(9).toString('base64url');
    try { fs.mkdirSync(roomDir(roomId), { recursive: true }); } catch (_) { }
    const file = path.join(roomDir(roomId), id);
    const out = fs.createWriteStream(file, { flags: 'wx' });
    let size = 0, head = Buffer.alloc(0), done = false;
    peer._uploading = true;
    pending += declared; room._filesPending = (room._filesPending || 0) + declared;
    req.setTimeout(120000, () => { finish(408, { error: 'Caricamento fermo da troppo tempo' }); req.destroy(); }); // fermo 2 minuti = connessione persa
    const finish = (code, body) => {
      if (done) return; done = true;
      peer._uploading = false;
      pending -= declared; room._filesPending -= declared;
      if (code !== 200) { out.destroy(); fs.rm(file, { force: true }, () => { }); }
      if (!res.headersSent) res.status(code).json(body);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16)]);
      if (size > max || size > declared) { finish(413, { error: `Il file è troppo grande: al massimo ${sizeLabel(MAX_MB)}` }); req.destroy(); return; }
      if (!out.write(chunk)) { req.pause(); out.once('drain', () => req.resume()); }
    });
    req.on('end', () => out.end());
    req.on('aborted', () => finish(400, { error: 'Caricamento interrotto' }));
    req.on('error', () => finish(400, { error: 'Caricamento interrotto' }));
    out.on('error', () => finish(500, { error: 'Non riesco a salvare il file' }));
    out.on('finish', () => {
      if (done) return;
      // la stanza può essersi chiusa (o la persona uscita) durante il caricamento
      if (rooms.get(roomId) !== room || !room.peers.get(sid)) return finish(410, { error: 'La riunione è finita' });
      if (size !== declared) return finish(400, { error: 'Caricamento incompleto' });
      const f = { id, name: cleanName(req.query.name), size, image: imageType(head), path: file, by: voterKeyOf(room, sid), at: Date.now() };
      list.set(id, f);
      finish(200, publicInfo(roomId, f));
    });
  });

  app.get('/api/room-files/:roomId/:fileId', (req, res) => {
    const roomId = String(req.params.roomId || ''), id = String(req.params.fileId || '');
    const f = get(rooms.get(roomId), id);
    if (!f || !eq(String(req.query.k || ''), sig('dl', roomId, id))) return res.status(404).type('text/plain').send('File non più disponibile: la riunione è finita o il file è stato eliminato');
    const inline = req.query.view === '1' && f.image;
    res.setHeader('Content-Type', inline ? IMG[f.image] : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; sandbox");
    res.setHeader('Cache-Control', 'no-store'); // eliminato dalla chat = non più scaricabile, nemmeno dalla cache
    res.setHeader('Content-Length', f.size);
    // pipeline e non pipe: se lo scaricamento si interrompe il file si chiude, altrimenti un file
    // eliminato resterebbe aperto e continuerebbe a occupare il disco fino al riavvio
    pipeline(fs.createReadStream(f.path), res, () => { });
  });
}

module.exports = { install, uploadKey, publicInfo, get, remove, drop, cleanName, MAX_MB };
