'use strict';

require('dotenv').config({ quiet: true });

const express = require('express');
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cors = require('cors');
const { Server } = require('socket.io');
const mediasoup = require('mediasoup');
const uuidv4 = () => crypto.randomUUID(); // ex-uuid: ora nativo Node (crypto)

const config = require('./config');
const Room = require('./Room');
const activities = require('./activities'); // 1.8.0: Timer e Domande
const connlog = require('./connlog');
const updateCheck = require('./update-check');
const db = require('./db');
const { sendInvite, sendRaw, getSmtpStatus } = require('./mailer');
const { t: i18nT, locale: defaultLocale, normalizeLanguage } = require('./i18n');
const { syncUsersFromEnv } = require('./users-env');
const brand = require('./brand');
const org = require('./org'); // 1.8.0: termina per tutti, messaggio in sala d'attesa, secondo schermo
const pinall = require('./pinall'); // 1.8.3: menu ⋮ sul riquadro (fissa per tutti, silenzia, sala d'attesa)
const hands = require('./hands');         // 1.8.0: mani alzate in coda
const reactions = require('./reactions'); // 1.8.0: reazioni in barra (emoji con tonalità)
const chat = require('./chat');           // 1.8.2: chat con fissati, reazioni, risposte, «sta scrivendo»
const roompass = require('./roompass');   // 1.10.0: password della stanza
const roomfiles = require('./roomfiles'); // 1.10.0: file nella chat
const mediashare = require('./mediashare'); // 1.10.0: video di YouTube visto insieme
const callstats = require('./callstats'); // 1.10.0: statistiche di qualità delle chiamate
const gifs = require('./gifs');           // 1.10.0: GIF (emoji animate in locale)
const bcrypt = require('bcryptjs');

// ⭐ Safety net: log invece di crashare il processo su errori asincroni inattesi.
// Mediasoup ritorna Promise da rtpObserver.removeProducer/addProducer e altri metodi:
// se il producer è già stato chiuso (es. race su disconnect/cleanup), rejecta con
// "Producer not found" → senza handler, Node ≥15 termina il processo.
// Loggare e continuare è la scelta giusta: la stanza si autoripara al prossimo evento.
process.on('unhandledRejection', (reason, promise) => {
  console.error('[unhandledRejection]', reason?.message || reason);
  // Niente process.exit: vogliamo che il server resti vivo per le altre stanze.
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err?.message || err, err?.stack);
  // Anche qui: log + continua. Errori veri (memoria esaurita, ecc.) il SO ci penserà.
});

// ─── Auth helpers ─────────────────────────────────────────────────────────────
// Gli utenti stanno SOLO nel DB (bcrypt). Si creano da Impostazioni → Utenti o
// con USERS in .env (users-env.js). Il vecchio fallback SHA256 hardcoded è rimosso:
// tutti gli utenti esistenti erano già stati migrati a bcrypt.
const _DUMMY_HASH = bcrypt.hashSync('timing-equalizer', 10);
async function verifyUserPassword(username, password) {
  if (!username || !password) return null;
  const dbUser = db.getUser(String(username).toLowerCase());
  if (!dbUser) {
    // confronto finto: stesso tempo di risposta con utente inesistente (anti user-enumeration)
    await bcrypt.compare(String(password), _DUMMY_HASH).catch(() => false);
    return null;
  }
  try {
    const ok = await bcrypt.compare(String(password), dbUser.password_hash);
    return ok ? { ok: true, displayName: dbUser.display_name || dbUser.username, role: dbUser.role || 'host' } : null;
  } catch (_) { return null; }
}

function getDisplayName(username) {
  if (!username) return username;
  const dbUser = db.getUser(String(username).toLowerCase());
  return (dbUser && dbUser.display_name) || username;
}

// ⭐ FIX BUG A: helper base64url (URL-safe, no /,+,=) e ri-padding per decode.
// I token vecchi erano in base64 standard → contenevano '/','+','=' → quando finivano
// in URL `/join/TOKEN` rompevano il routing Express in alcuni client email (Outlook
// percent-encoda diversamente da Gmail), generando 404 / redirect alla home / token
// non verificabili. Soluzione standard: base64url RFC 4648 §5.
// La verify accetta sia il nuovo formato che il vecchio per non invalidare token già emessi.
function _b64urlEncode(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function _b64urlDecode(s) {
  // Accetta sia base64url (-,_) che base64 standard (+,/) per retrocompat
  let str = String(s).replace(/-/g, '+').replace(/_/g, '/');
  // Ri-padding
  while (str.length % 4) str += '=';
  return Buffer.from(str, 'base64');
}

function generateToken(username, extra = {}) {
  const payload = JSON.stringify({ username, ...extra, exp: Math.floor(Date.now() / 1000) + config.auth.tokenExpiresSec });
  const b64 = _b64urlEncode(Buffer.from(payload));
  const sig = crypto.createHmac('sha256', config.server.secret).update(b64).digest('hex');
  return `${b64}.${sig}`;
}

function verifyToken(token) {
  if (!token) return null;
  try {
    const [b64, sig] = String(token).split('.');
    if (!b64 || !sig) return null;
    const expected = crypto.createHmac('sha256', config.server.secret).update(b64).digest('hex');
    // Confronto constant-time per impedire timing attacks
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'))) return null;
    const payload = JSON.parse(_b64urlDecode(b64).toString());
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}

// Token guest (non richiede username registrato, solo roomId valido)
function generateGuestToken(roomId, expHours) {
  if (!expHours) expHours = config.auth.guestTokenDefaultHours;
  const payload = JSON.stringify({ guest: true, roomId, exp: Math.floor(Date.now() / 1000) + expHours * 3600 });
  const b64 = _b64urlEncode(Buffer.from(payload));
  const sig = crypto.createHmac('sha256', config.server.secret).update(b64).digest('hex');
  return `${b64}.${sig}`;
}

function verifyGuestToken(token) {
  const payload = verifyToken(token);
  return payload?.guest === true ? payload : null;
}

function _reqToken(req) { return req.headers['x-auth-token'] || req.query.token; }

// ⭐ R12: oltre alla firma, l'utente deve ESISTERE ancora nel DB (prima un utente
// eliminato restava dentro fino alla scadenza del token, 8 ore).
function authMiddleware(req, res, next) {
  const payload = verifyToken(_reqToken(req));
  if (!payload || payload.guest) return res.status(401).json({ error: 'Non autorizzato' });
  const u = db.getUser(payload.username);
  if (!u) return res.status(401).json({ error: 'Utente non più valido' });
  req.user = { username: u.username, displayName: u.display_name || u.username, role: u.role || 'host', source: u.source || 'ui' };
  next();
}

function adminMiddleware(req, res, next) {
  authMiddleware(req, res, () => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Serve un account amministratore' });
    next();
  });
}

// ─── Rate limit login ─────────────────────────────────────────────────────────

function getClientIp(req) {
  // ⭐ FIX R11: prima si prendeva il PRIMO valore di X-Forwarded-For, che è
  // quello scritto dal client → chiunque poteva aggirare il rate limit login
  // mandando un XFF diverso a ogni tentativo. Ora Express risolve l'IP reale
  // fidandosi SOLO dei proxy in TRUST_PROXY (default: reti private = NPMplus).
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function checkLoginRateLimit(ip) {
  const max = config.auth.loginMaxAttempts;
  const win = config.auth.loginLockoutMin;
  const n = db.countRecentFailedLogins(ip, win);
  if (n >= max) {
    const err = new Error(`Troppi tentativi di login. Riprova tra ${win} minuti.`);
    err.status = 429;
    throw err;
  }
}

// ─── Express ──────────────────────────────────────────────────────────────────

const app = express();
// ⭐ FIX R11: proxy fidati per X-Forwarded-For (NPMplus sta su rete privata).
// Override con TRUST_PROXY=<ip/cidr,...> o TRUST_PROXY=false se esposto diretto.
{
  const tp = (process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal').trim();
  app.set('trust proxy', tp === 'false' ? false : tp.split(',').map(x => x.trim()).filter(Boolean));
}

// CORS: origins da env CORS_ORIGINS, wildcard solo se non configurato (sviluppo)
const _corsOrigins = config.server.corsOrigins;
if (_corsOrigins.length > 0) {
  app.use(cors({
    origin: function (origin, cb) {
      // Permetti richieste senza origin (mobile apps, curl, server-to-server)
      if (!origin) return cb(null, true);
      if (_corsOrigins.includes(origin)) return cb(null, true);
      return cb(new Error('Origin non permessa: ' + origin));
    },
    credentials: true,
  }));
} else {
  console.warn('[CORS] CORS_ORIGINS non configurato — CORS aperto (ok solo in sviluppo)');
  app.use(cors());
}
// 1.8.9: niente corpi compressi (gzip/deflate/brotli). Nessun client di Tiditalk li
// manda, e decomprimere dati di chiunque è la strada della falla Brotli di Node
// (CVE-2026-111497, ottobre 2026): con inflate:false body-parser li rifiuta (415)
// senza aprirli, qualunque sia la versione di Node.
app.use(express.json({ inflate: false }));

// Serve mediasoup-client dal bundle compilato in build
// 1.9.1: tolto il ripiego sulla CDN (mediasoup-client 3.7.19 del 2021, e i pacchetti nuovi
// quel file non ce l'hanno più): con Docker il bundle c'è sempre, senza si fa con
// «npm run bundle-client» nella cartella server.
app.get('/assets/js/mediasoup-client.min.js', (req, res) => {
  const p = path.join(__dirname, '../public/assets/js/mediasoup-client.min.js');
  if (fs.existsSync(p)) return res.sendFile(p);
  res.status(503).type('text/plain').send('mediasoup-client.min.js mancante: ricostruisci con Docker oppure lancia «npm run bundle-client» nella cartella server');
});

// ⭐ FIX ordine middleware: il nosniff su /assets/uploads era registrato DOPO
// express.static → static serviva i file prima e l'header non veniva MAI
// applicato. Deve stare PRIMA della static.
app.use('/assets/uploads', (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

// Le pagine HTML passano SOLO dalle route (brand iniettato): niente .html statici diretti
app.use((req, res, next) => {
  if (/\.html?$/i.test(req.path)) return res.status(404).end();
  next();
});
app.use(express.static(path.join(__dirname, '../public'), { index: false }));
const PUBLIC_DIR = path.join(__dirname, '../public');
const sendPage = (res, file, extraHead = '') => brand.sendPage(res, path.join(PUBLIC_DIR, file), db, config, extraHead);

// ── Pagine ────────────────────────────────────────────────────────────────────
app.get('/', (req, res) => sendPage(res, 'login.html'));
app.get('/home', (req, res) => sendPage(res, 'index.html'));
app.get('/schedule', (req, res) => sendPage(res, 'schedule.html'));
app.get('/room/:id', (req, res) => sendPage(res, 'room.html'));
app.get('/screen-window', (req, res) => sendPage(res, 'screen.html')); // 1.8.2: schermo condiviso in una finestra separata
app.get('/settings', (req, res) => sendPage(res, 'settings.html'));
// Pagina di fine chiamata per gli ospiti (contenuti dal pannello Impostazioni → Fine chiamata)
app.get('/bye', (req, res) => sendPage(res, 'bye.html'));
app.get('/join/:token', (req, res) => {
  const payload = verifyGuestToken(req.params.token);

  if (!payload) {
    const b = brand.getBrand(db, config);
    return res.status(400).send(`<!DOCTYPE html>
<html lang="it"><head><meta charset="UTF-8"><title>Link non valido · ${brand.esc(b.platformName)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f5f6f8;color:#16181d}div{text-align:center;padding:24px}h2{font-weight:500;margin:0 0 8px}p{color:#565c67;margin:0}</style>
</head><body><div><h2>Questo link non è valido o è scaduto</h2><p>Chiedi a chi ti ha invitato un nuovo link.</p></div></body></html>`);
  }

  const roomId = payload.roomId;
  const b = brand.getBrand(db, config);
  const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  const pageUrl = `${baseUrl}/join/${req.params.token}`;
  const imageUrl = /^https?:/i.test(b.logoUrl) ? b.logoUrl : `${baseUrl}${b.logoUrl}`;
  const E = brand.esc;
  const ogTags = `
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${E(pageUrl)}" />
    <meta property="og:title" content="Sei invitato a una riunione · ${E(b.platformName)}" />
    <meta property="og:description" content="Entra nella stanza ${E(roomId)} su ${E(b.platformName)}." />
    <meta property="og:image" content="${E(imageUrl)}" />
    <meta property="og:site_name" content="${E(b.platformName)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="Sei invitato a una riunione · ${E(b.platformName)}" />
    <meta name="twitter:description" content="Entra nella stanza ${E(roomId)} su ${E(b.platformName)}." />
    <meta name="twitter:image" content="${E(imageUrl)}" />`;
  sendPage(res, 'guest.html', ogTags);
});

// ── Auth API ──────────────────────────────────────────────────────────────────
app.post('/api/login', async (req, res) => {
  const ip = getClientIp(req);
  try {
    checkLoginRateLimit(ip);
  } catch (e) {
    return res.status(e.status || 429).json({ error: e.message });
  }

  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Credenziali mancanti' });

  const result = await verifyUserPassword(username, password);
  if (!result) {
    db.recordLoginAttempt(ip, username, false);
    return res.status(401).json({ error: 'Credenziali errate' });
  }
  db.recordLoginAttempt(ip, username, true);
  const uname = username.toLowerCase();
  res.json({ token: generateToken(uname), displayName: result.displayName, role: result.role, expiresIn: config.auth.tokenExpiresSec });
});

app.get('/api/auth/verify', (req, res) => {
  const token = req.headers['x-auth-token'] || req.query.token;
  const payload = verifyToken(token);
  const u = payload && !payload.guest ? db.getUser(payload.username) : null;
  if (!u) return res.status(401).json({ valid: false });
  res.json({ valid: true, username: u.username, displayName: u.display_name || u.username, role: u.role || 'host' });
});

// ── Cambio password / nome dell'utente corrente ──────────────────────────────
app.post('/api/auth/change-password', authMiddleware, async (req, res) => {
  try {
    const { old_password, new_password } = req.body || {};
    if (!old_password || !new_password) return res.status(400).json({ error: 'Password attuale e nuova obbligatorie' });
    if (String(new_password).length < 8) return res.status(400).json({ error: 'Password troppo corta (min 8 caratteri)' });
    if (_envLocked(req.user.username)) return res.status(409).json({ error: 'Utente gestito da .env (USERS_MODE=sync): cambia la password lì' });
    const result = await verifyUserPassword(req.user.username, old_password);
    if (!result) return res.status(400).json({ error: 'Password attuale errata' }); // 400, non 401: il 401 nel browser vuol dire «sessione scaduta» e butta fuori
    db.updateUser(req.user.username, { passwordHash: await bcrypt.hash(String(new_password), 12) });
    res.json({ ok: true });
  } catch (e) {
    console.error('[change-password]', e);
    res.status(500).json({ error: 'Errore interno' });
  }
});

// ── Gestione utenti (solo admin) ──────────────────────────────────────────────
// Utenti "env" in USERS_MODE=sync sono in sola lettura: .env è la fonte di verità.
let _envUsers = { mode: 'create', envUsernames: new Set() };
const _envLocked = (username) => _envUsers.mode === 'sync' && _envUsers.envUsernames.has(String(username).toLowerCase());
const _USERNAME_RE = /^[a-z0-9_.\-]{2,40}$/;
const _cleanRole = (r) => (r === 'admin' ? 'admin' : 'host');

app.get('/api/users', adminMiddleware, (req, res) => {
  res.json({
    mode: _envUsers.mode,
    users: db.listUsers().map(u => ({ ...u, locked: _envLocked(u.username), me: u.username === req.user.username })),
  });
});

app.post('/api/users', adminMiddleware, async (req, res) => {
  try {
    const { username, password, display_name, role } = req.body || {};
    const uname = String(username || '').toLowerCase().trim();
    if (!_USERNAME_RE.test(uname)) return res.status(400).json({ error: 'Username non valido (2-40 caratteri: a-z 0-9 _ - .)' });
    if (!password || String(password).length < 8) return res.status(400).json({ error: 'Password troppo corta (min 8 caratteri)' });
    if (db.getUser(uname)) return res.status(400).json({ error: 'Utente già esistente' });
    db.createUser({
      username: uname, passwordHash: await bcrypt.hash(String(password), 12),
      displayName: _safeStr(display_name, 50).trim() || uname, role: _cleanRole(role), source: 'ui',
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('[create user]', e);
    res.status(500).json({ error: 'Errore interno' });
  }
});

app.put('/api/users/:username', adminMiddleware, async (req, res) => {
  try {
    const uname = String(req.params.username).toLowerCase().trim();
    const existing = db.getUser(uname);
    if (!existing) return res.status(404).json({ error: 'Utente non trovato' });
    if (_envLocked(uname)) return res.status(409).json({ error: 'Utente gestito da .env (USERS_MODE=sync): modificalo lì' });
    const { password, display_name, role } = req.body || {};
    const upd = {};
    if (password) {
      if (String(password).length < 8) return res.status(400).json({ error: 'Password troppo corta (min 8 caratteri)' });
      upd.passwordHash = await bcrypt.hash(String(password), 12);
    }
    if (display_name !== undefined) upd.displayName = _safeStr(display_name, 50).trim() || uname;
    if (role !== undefined) {
      const r = _cleanRole(role);
      if (existing.role === 'admin' && r !== 'admin' && db.countAdmins() <= 1) return res.status(400).json({ error: 'Deve restare almeno un amministratore' });
      upd.role = r;
    }
    db.updateUser(uname, upd);
    res.json({ ok: true });
  } catch (e) {
    console.error('[update user]', e);
    res.status(500).json({ error: 'Errore interno' });
  }
});

app.delete('/api/users/:username', adminMiddleware, (req, res) => {
  const uname = String(req.params.username).toLowerCase().trim();
  if (req.user.username === uname) return res.status(400).json({ error: 'Non puoi eliminare il tuo stesso utente' });
  const u = db.getUser(uname);
  if (!u) return res.status(404).json({ error: 'Utente non trovato' });
  if (_envLocked(uname)) return res.status(409).json({ error: 'Utente gestito da .env (USERS_MODE=sync): rimuovilo da lì' });
  if (u.role === 'admin' && db.countAdmins() <= 1) return res.status(400).json({ error: 'Deve restare almeno un amministratore' });
  db.deleteUser(uname);
  res.json({ ok: true });
});

// ── Stanze API ────────────────────────────────────────────────────────────────
app.post('/api/room', authMiddleware, (req, res) => {
  const { roomName } = req.body || {};

  let roomId;
  if (roomName && roomName.trim()) {
    // Sanifica: uppercase, spazi→trattino, solo A-Z 0-9 -, max 32 char
    roomId = roomName.trim()
      .toUpperCase()
      .replace(/\s+/g, '-')
      .replace(/[^A-Z0-9\-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32);
  }
  // Fallback a UUID se il nome risulta vuoto dopo la sanitizzazione
  if (!roomId) roomId = uuidv4().split('-')[0].toUpperCase();

  res.json({ roomId, url: `/room/${roomId}` });
});

app.get('/api/room/:roomId', authMiddleware, (req, res) => {
  const room = rooms.get(req.params.roomId);
  if (!room) return res.status(404).json({ error: 'Stanza non trovata' });
  res.json(room.toJSON());
});

// Genera link invito guest per una stanza
app.post('/api/room/:roomId/invite', authMiddleware, (req, res) => {
  const { roomId } = req.params;
  const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;

  // ⭐ FIX schedule-link: se la stanza ha una meeting associata, riusa il
  // guest_token persistito invece di generarne uno nuovo a ogni click.
  // Prima ogni click di "Copia link" sul pannello pianifica produceva un token
  // diverso da quello mandato in email → confusione e durate incoerenti.
  // Per stanze ad-hoc senza meeting, comportamento invariato (genera token nuovo 48h).
  const meeting = db.getMeetingByRoomId(roomId);
  // ⭐ 1.5.2: il token salvato va verificato — se la riunione è passata da
  // giorni (riaperta da "Recenti") era SCADUTO e "Copia link" dava un link morto
  if (meeting && meeting.guest_token && verifyGuestToken(meeting.guest_token)) {
    return res.json({ url: `${baseUrl}/join/${meeting.guest_token}`, token: meeting.guest_token, persisted: true });
  }

  const token = generateGuestToken(roomId, 48);
  if (meeting) { try { db.setMeetingGuestToken(meeting.id, token); } catch (_) { } }
  res.json({ url: `${baseUrl}/join/${token}`, token, persisted: !!meeting });
});

// Verifica token guest (usato da guest.html)
app.get('/api/guest/verify/:token', (req, res) => {
  const payload = verifyGuestToken(req.params.token);
  if (!payload) return res.status(400).json({ valid: false, error: 'Token non valido o scaduto' });

  // ⭐ Countdown pre-riunione: se la stanza ha una meeting pianificata associata,
  // esponi titolo/orario/durata (nessun dato sensibile: niente invitees/notes).
  // guest.html mostra la pagina countdown finché mancano >10 min all'inizio.
  let meeting = null;
  try {
    const m = db.getMeetingByRoomId(payload.roomId);
    if (m) meeting = { title: m.title, scheduled_at: m.scheduled_at, duration_min: m.duration_min };
  } catch (e) { /* nessuna meeting associata: stanza ad-hoc */ }

  // ⭐ Sblocco anticipato: se un HOST è già in stanza, il guest può entrare
  // anche prima dei 10 min (countdown.js lo controlla al load e in polling).
  let hostInRoom = false;
  try {
    const r = rooms.get(payload.roomId);
    hostInRoom = !!r && [...r.peers.values()].some(p => !p.isGuest);
  } catch (e) { /* ignore */ }

  res.json({ valid: true, roomId: payload.roomId, meeting, hostInRoom, serverNow: Math.floor(Date.now() / 1000) });
});

// ⭐ FIX R11: normalizza e valida la lista invitati (max 50, formato email base)
const _EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
function _cleanInvitees(list) {
  if (!Array.isArray(list)) return [];
  const out = new Set();
  for (const e of list) {
    const v = String(e || '').trim().toLowerCase();
    if (v.length <= 254 && _EMAIL_RE.test(v)) out.add(v);
    if (out.size >= 50) break;
  }
  return [...out];
}

// ── Riunioni recenti (registro) ───────────────────────────────────────────────
app.get('/api/rooms/recent', authMiddleware, (req, res) => {
  const list = db.recentRooms(req.user.username, parseInt(req.query.limit) || 12).map(r => {
    const m = db.getMeetingByRoomId(r.roomId);
    return { ...r, title: m ? m.title : '', live: rooms.has(r.roomId) && !r.endedAt, liveCount: rooms.get(r.roomId)?.peers.size || 0 };
  });
  res.json(list);
});
app.delete('/api/rooms/recent/:id', authMiddleware, (req, res) => {
  const id = parseInt(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'id non valido' });
  res.json({ ok: db.hideRecentRoom(id, req.user.username) });
});

// ── Meetings API ──────────────────────────────────────────────────────────────
app.get('/api/meetings', authMiddleware, (req, res) => {
  res.json(db.getMeetings().map(m => ({ ...m, password: db.getRoomPassword(m.room_id) || '' }))); // 1.10.0
});

// Email invitati usate in precedenza (distinte, ordinate per frequenza)
app.get('/api/invitees', authMiddleware, (req, res) => {
  try {
    const freq = new Map();
    for (const m of db.getAllMeetings()) {
      for (const e of (m.invitees || [])) {
        const email = String(e).trim().toLowerCase();
        if (email.includes('@')) freq.set(email, (freq.get(email) || 0) + 1);
      }
    }
    const list = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([e]) => e);
    res.json(list);
  } catch (e) {
    res.json([]);
  }
});

app.post('/api/meetings', authMiddleware, async (req, res) => {
  try {
    const payload = { username: req.user.username };
    const displayName = req.user.displayName;
    const uiLanguage = normalizeLanguage(req.get('x-ui-language') || defaultLocale);

    const { title, scheduled_at, notes = '' } = req.body || {};
    if (!title || !scheduled_at) return res.status(400).json({ error: 'title e scheduled_at obbligatori' });
    if (isNaN(new Date(scheduled_at).getTime())) return res.status(400).json({ error: 'scheduled_at non valido' });
    if (new Date(scheduled_at).getTime() < Date.now() - 5 * 60000) return res.status(400).json({ error: 'La data della riunione è nel passato' });
    // ⭐ FIX R11: invitati validati (prima qualsiasi stringa finiva a nodemailer)
    const invitees = _cleanInvitees(req.body.invitees);
    const duration_min = Math.max(5, Math.min(1440, parseInt(req.body.duration_min, 10) || 60));
    const password = roompass.clean(req.body.password); // 1.10.0: password della stanza (facoltativa)
    if (password === null) return res.status(400).json({ error: `La password deve avere da ${roompass.MIN} a ${roompass.MAX} caratteri` });

    const roomId = uuidv4().split('-')[0].toUpperCase();
    const meetId = uuidv4();
    const baseUrl = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;

    // ⭐ FIX schedule-link: genera UN guest_token stabile per la meeting,
    // condiviso da tutte le email guest e dal pulsante "Copia link" del pannello.
    // Durata = fino a fine meeting + 24h di buffer, minimo 72h.
    // Prima ogni email aveva un token diverso (72h), ogni click su "Copia link"
    // ne generava ancora uno nuovo (48h) → confusione totale + durate incoerenti.
    const scheduledTs = Math.floor(new Date(scheduled_at).getTime() / 1000);
    const endTs = scheduledTs + duration_min * 60;
    const nowTs = Math.floor(Date.now() / 1000);
    const hoursUntilEndPlus24 = Math.ceil((endTs + 24 * 3600 - nowTs) / 3600);
    const tokenHours = Math.max(72, hoursUntilEndPlus24);
    const sharedGuestToken = generateGuestToken(roomId, tokenHours);

    const meeting = db.createMeeting({
      id: meetId, title, room_id: roomId,
      created_by: payload.username,
      scheduled_at: scheduledTs,
      duration_min, invitees, notes,
      guest_token: sharedGuestToken,   // ⭐ persistito una volta sola
    });
    if (password) { db.setRoomPassword(roomId, password, payload.username); meeting.password = password; }

    // ⭐ FIX BUG B v3 — regola definitiva: TUTTI gli invitati sono GUEST.
    // Nessuna euristica su username/dominio: chiunque venga inserito tra gli
    // invitati riceve SEMPRE il link guest /join/<token> (con countdown).
    // L'UNICA email host (link /room/ diretto) è quella di conferma inviata
    // a HOST_NOTIFY_EMAIL (se impostata) qui sotto.
    // ⭐ 1.5.2: invii in parallelo (prima uno alla volta: con molti invitati la
    // richiesta durava minuti e il proxy rispondeva 504 a riunione già creata)
    const inviteUrl = `${baseUrl}/join/${sharedGuestToken}`;
    const emailResults = await Promise.all(invitees.map(async (email) => {
      try {
        await sendInvite({ to: email, meeting, guestUrl: inviteUrl, hostName: displayName, isHost: false, language: uiLanguage });
        console.log(`[meetings] invito guest → ${email}`);
        return { email, sent: true };
      } catch (err) {
        console.error('[mailer]', email, err.message);
        return { email, sent: false, error: err.message };
      }
    }));

    const hostUrl = `${baseUrl}/room/${roomId}`;
    // ⭐ L'email host arriva SOLO a questo indirizzo, sempre.
    // HOST_NOTIFY_EMAIL facoltativa: se vuota, nessuna email host.
    const hostEmail = (process.env.HOST_NOTIFY_EMAIL || '').trim();
    if (hostEmail) {
      try { await sendInvite({ to: hostEmail, meeting, guestUrl: hostUrl, hostName: displayName, isHost: true, language: uiLanguage }); } catch (e) { console.error('[mailer host]', e.message); }
    }

    res.json({ meeting, hostUrl, emailResults });
  } catch (err) {
    console.error('[meetings POST]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/meetings/:id', authMiddleware, (req, res) => {
  const id = req.params.id;
  // Utente autenticato = admin, può eliminare qualsiasi meeting
  // Leggo created_by dal record per passare il filtro della prepared statement
  let createdBy = 'external', roomOf = '';
  try {
    if (typeof db.getMeeting === 'function') {
      const m = db.getMeeting(id);
      if (m && m.created_by) createdBy = m.created_by;
      if (m) roomOf = m.room_id;
    }
  } catch (e) { }
  const deleted = db.deleteMeeting(id, createdBy);
  if (deleted && roomOf && !db.getMeetingByRoomId(roomOf)) db.setRoomPassword(roomOf, ''); // 1.10.0
  deleted ? res.json({ deleted: true }) : res.status(404).json({ error: 'Meeting non trovato' });
});

app.put('/api/meetings/:id', authMiddleware, async (req, res) => {
  const { title, scheduled_at, notes = '' } = req.body || {};
  const ts = new Date(scheduled_at).getTime();
  if (!title || isNaN(ts)) return res.status(400).json({ error: 'title e scheduled_at validi obbligatori' });
  // come la DELETE: l'utente loggato può modificare qualsiasi riunione
  let createdBy = req.user.username;
  try { const m = db.getMeeting(req.params.id); if (m && m.created_by) createdBy = m.created_by; } catch (_) { }
  // 1.10.0: password della stanza (campo assente = resta com'è; vuoto = tolta)
  const password = req.body.password === undefined ? undefined : roompass.clean(req.body.password);
  if (password === null) return res.status(400).json({ error: `La password deve avere da ${roompass.MIN} a ${roompass.MAX} caratteri` });
  const updated = db.updateMeeting({
    id: req.params.id, created_by: createdBy,
    title, scheduled_at: Math.floor(ts / 1000),
    duration_min: Math.max(5, Math.min(1440, parseInt(req.body.duration_min, 10) || 60)),
    invitees: _cleanInvitees(req.body.invitees), notes,
  });
  if (updated && password !== undefined) db.setRoomPassword(updated.room_id, password, req.user.username);
  updated ? res.json({ ...updated, password: db.getRoomPassword(updated.room_id) || '' }) : res.status(404).json({ error: 'Meeting non trovato' });
});

// ── Settings ─────────────────────────────────────────────────────────────────
// Diagnostica connessioni (host): tdConnLog() dalla console in stanza
app.get('/api/connlog', authMiddleware, (req, res) => {
  res.json({ events: connlog.list({ room: req.query.room, peer: req.query.peer, limit: req.query.limit }) });
});

// Pubblico (no auth): solo dati non sensibili
// ── Stato del servizio (usato da aggiorna-tutto.sh e da eventuali monitor) ──────
// Nessun dato sensibile: solo se è vivo, da quanto, quante stanze e quante
// persone collegate in questo momento (serve a NON aggiornare durante una call).
app.get('/api/health', (req, res) => {
  let peers = 0;
  try { for (const room of rooms.values()) peers += room.peers?.size || 0; } catch (_) { }
  let version = '';
  try { version = require('./package.json').version || ''; } catch (_) { }
  res.json({
    ok: true,
    uptime: Math.round(process.uptime()),
    rooms: (() => { try { return rooms.size; } catch (_) { return 0; } })(),
    peers,
    version,
  });
});

app.get('/api/settings/public', (req, res) => {
  const all = brand.getPublicSettings(db, config);
  res.json(all);
});

// Completo (admin): categorie modificabili + stato di sistema in sola lettura (.env)
app.get('/api/settings', adminMiddleware, (req, res) => {
  const pub = brand.getPublicSettings(db, config);
  res.json({
    ...pub,
    system: {
      appNameEnv: config.brand.appName,
      baseUrl: process.env.BASE_URL || '',
      smtp: getSmtpStatus(),
      turn: { host: (config.mediasoup.webRtcTransportOptions.iceServers[0]?.urls || '').replace(/^stun:/, ''), auth: !!(process.env.TURN_USER && process.env.TURN_PASSWORD) },
      announcedIp: process.env.ANNOUNCED_IP || '',
      hostNotifyEmail: process.env.HOST_NOTIFY_EMAIL || '',
      usersMode: _envUsers.mode,
      version: (() => { try { return require('./package.json').version; } catch { return ''; } })(),
    },
  });
});

app.post('/api/settings/:category', adminMiddleware, (req, res) => {
  try {
    const saved = brand.saveCategory(db, req.params.category, req.body || {});
    res.json({ ok: true, saved });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Test invio email (SMTP da .env)
app.post('/api/settings/smtp/test', adminMiddleware, async (req, res) => {
  const to = String((req.body || {}).to || '').trim();
  if (!_EMAIL_RE.test(to.toLowerCase())) return res.status(400).json({ error: 'Email destinatario non valida' });
  try {
    const b = brand.getBrand(db, config);
    const language = normalizeLanguage(req.get('x-ui-language') || defaultLocale);
    const tr = value => i18nT(value, language);
    await sendRaw({
      to, subject: tr('Email di prova · {0}').replace('{0}', b.platformName),
      text: tr('Se leggi questo messaggio, la configurazione SMTP funziona.'),
      html: `<p>${brand.esc(tr('Se leggi questo messaggio, la configurazione SMTP di {0} funziona.').replace('{0}', b.platformName))}</p>`,
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('[smtp test]', e);
    res.status(500).json({ error: e.message });
  }
});

// ── Upload file (logo, background custom) ────────────────────────────────────
const UPLOAD_DIR = path.join(__dirname, '../public/assets/uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// .svg rimosso dalla whitelist: gli SVG possono contenere <script> e sarebbero
// serviti da express.static → XSS stored nel dominio della videochat.
const ALLOWED_UPLOAD_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp']);
const VIDEO_UPLOAD_EXTS = new Set(['mp4', 'webm']); // 1.9.0: sfondi animati (solo kind 'background')

// ⭐ FIX: `type: '*/*'` NON basta — se il browser manda il file senza header
// Content-Type (succede con fetch + ArrayBuffer) body-parser salta il parsing e
// il body arriva vuoto. Con `type: () => true` il corpo viene sempre letto.
app.post('/api/upload/:kind', authMiddleware, express.raw({ type: () => true, limit: '8mb', inflate: false }), (req, res) => {
  const { kind } = req.params;  // 'logo' | 'favicon' | 'background' | 'byebg' (sfondo pagina fine chiamata) | 'contact' (foto contatto)
  if (!['logo', 'favicon', 'background', 'byebg', 'contact', 'byelogo'].includes(kind)) return res.status(400).json({ error: 'kind non valido' });
  if (kind !== 'background' && req.user.role !== 'admin') return res.status(403).json({ error: 'Serve un account amministratore' });
  const ext = String(req.query.ext || 'png').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4);
  const isVideoExt = kind === 'background' && VIDEO_UPLOAD_EXTS.has(ext);
  if (!ALLOWED_UPLOAD_EXTS.has(ext) && !isVideoExt) return res.status(400).json({ error: kind === 'background' ? 'Formato non supportato (png/jpg/jpeg/webp, oppure video mp4/webm)' : 'Formato non supportato (png/jpg/jpeg/webp)' });

  // Body può arrivare come Buffer (express.raw) oppure oggetto vuoto {} se il client non imposta content-type
  const body = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0) {
    return res.status(400).json({ error: 'File vuoto o non ricevuto: riprova a selezionarlo' });
  }
  // ⭐ R12: verifica i magic bytes (prima bastava rinominare un file qualsiasi)
  const sig = body.subarray(0, 12);
  const isPng = sig[0] === 0x89 && sig[1] === 0x50 && sig[2] === 0x4E && sig[3] === 0x47;
  const isJpg = sig[0] === 0xFF && sig[1] === 0xD8 && sig[2] === 0xFF;
  const isWebp = sig.toString('ascii', 0, 4) === 'RIFF' && sig.toString('ascii', 8, 12) === 'WEBP';
  // 1.9.0: video per gli sfondi animati — mp4 ('ftyp' al byte 4), webm (EBML 1A 45 DF A3)
  const isMp4 = sig.toString('ascii', 4, 8) === 'ftyp';
  const isWebm = sig[0] === 0x1A && sig[1] === 0x45 && sig[2] === 0xDF && sig[3] === 0xA3;
  const okSig = (ext === 'png' && isPng) || ((ext === 'jpg' || ext === 'jpeg') && isJpg) || (ext === 'webp' && isWebp)
    || (isVideoExt && ((ext === 'mp4' && isMp4) || (ext === 'webm' && isWebm)));
  if (!okSig) return res.status(400).json({ error: 'Il contenuto del file non corrisponde a ' + (isVideoExt ? 'un video ' : 'un\'immagine ') + ext });

  // Filename con random crypto-safe (Date.now() era prevedibile → enumeration)
  const rand = crypto.randomBytes(8).toString('hex');
  const filename = `${kind}-${rand}.${ext}`;
  const fullPath = path.join(UPLOAD_DIR, filename);
  fs.writeFileSync(fullPath, body);
  res.json({ url: `/assets/uploads/${filename}` });
});

// ── Feedback di fine chiamata (stelle + commento dalla pagina /bye) ─────────
const _fbRecent = new Map(); // ip → ts ultimi invii (anti-spam: max 5 ogni 10 minuti per IP, 60/min in totale)
let _fbGlobal = [];
setInterval(() => {                      // pulizia: niente crescita infinita della mappa
  const now = Date.now();
  for (const [ip, list] of _fbRecent) { const l = list.filter(t => now - t < 600000); if (l.length) _fbRecent.set(ip, l); else _fbRecent.delete(ip); }
  _fbGlobal = _fbGlobal.filter(t => now - t < 60000);
}, 60000).unref();
app.post('/api/feedback', (req, res) => {
  try {
    if (!brand.getBye(db).askRating) return res.status(403).json({ error: 'Valutazioni disattivate' });
    // IPv6: un singolo utente ha un intero /64 → si limita per prefisso
    const rawIp = String(req.ip || 'x');
    const ip = rawIp.includes(':') ? rawIp.split(':').slice(0, 4).join(':') : rawIp;
    const now = Date.now();
    _fbGlobal = _fbGlobal.filter(t => now - t < 60000);
    if (_fbGlobal.length >= 60) return res.status(429).json({ error: 'Troppi invii, riprova più tardi' });
    const list = (_fbRecent.get(ip) || []).filter(t => now - t < 600000);
    if (list.length >= 5) return res.status(429).json({ error: 'Troppi invii, riprova più tardi' });
    list.push(now); _fbRecent.set(ip, list); _fbGlobal.push(now);
    const b = req.body || {};
    const stars = Math.round(Number(b.stars));
    if (!(stars >= 1 && stars <= 5)) return res.status(400).json({ error: 'Voto non valido' });
    db.addFeedback({
      roomId: _safeStr(b.roomId, 64), name: _safeStr(b.name, 60), host: _safeStr(b.host, 60),
      stars, comment: _safeStr(b.comment, 500), durationSec: Math.max(0, Math.min(86400, Number(b.durationSec) || 0)),
    });
    res.json({ ok: true });
  } catch (e) { console.error('[feedback]', e); res.status(500).json({ error: 'Errore interno' }); }
});
app.get('/api/feedback', adminMiddleware, (req, res) => {
  res.json({ feedback: db.listFeedback(200) });
});
app.delete('/api/feedback/:id', adminMiddleware, (req, res) => {
  db.deleteFeedback(Number(req.params.id)); res.json({ ok: true });
});

// ── Lista background disponibili (preset + uploaded) ─────────────────────────
app.get('/api/backgrounds', (req, res) => {
  const presets = [];
  const bgDir = path.join(__dirname, '../public/assets/backgrounds');
  if (fs.existsSync(bgDir)) {
    // 1.6.0: ordine per nome ("01-…", "02-…" prima, il numero non si vede
    // nell'etichetta) e miniatura da thumbs/<nome>.jpg se c'è: il pannello
    // carica quella, la foto intera solo quando la si sceglie
    const files = fs.readdirSync(bgDir)
      .filter(f => /\.(jpg|jpeg|png|webp|svg)$/i.test(f))
      .sort((a, b) => a.localeCompare(b, 'it', { numeric: true, sensitivity: 'base' }));
    for (const f of files) {
      const base = f.replace(/\.\w+$/, '');
      const label = base.replace(/^\d+[-_ ]+/, '').replace(/[-_]/g, ' ');
      const item = { url: `/assets/backgrounds/${f}`, label: label.charAt(0).toUpperCase() + label.slice(1) };
      if (fs.existsSync(path.join(bgDir, 'thumbs', base + '.jpg'))) item.thumb = `/assets/backgrounds/thumbs/${base}.jpg`;
      presets.push(item);
    }
  }

  const uploads = [];
  if (fs.existsSync(UPLOAD_DIR)) {
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      if (f.startsWith('background-') && /\.(jpg|jpeg|png|webp|svg)$/i.test(f)) {
        uploads.push({ url: `/assets/uploads/${f}`, label: 'Personalizzato' });
      } else if (f.startsWith('background-') && /\.(mp4|webm)$/i.test(f)) {
        uploads.push({ url: `/assets/uploads/${f}`, label: 'Video', video: true }); // 1.9.0
      }
    }
  }
  res.json({ presets, uploads });
});

// ─── External API (integrazione CRM calendario) ──────────────────────────────
const externalApi = require('./external-api');
externalApi.install(app, { generateGuestToken, config, db });

// ─── HTTP/HTTPS ───────────────────────────────────────────────────────────────
let server;
const sslKey = process.env.SSL_KEY;
const sslCert = process.env.SSL_CERT;
if (sslKey && sslCert && fs.existsSync(sslKey) && fs.existsSync(sslCert)) {
  server = https.createServer({ key: fs.readFileSync(sslKey), cert: fs.readFileSync(sslCert) }, app);
  console.log('[Meet] HTTPS');
} else {
  server = http.createServer(app);
  console.log('[Meet] HTTP (usa reverse proxy HTTPS)');
}
// 1.10.0: file in chat fino a 1 GB (e oltre, dal .env) → niente tetto di 5 minuti a richiesta (Node lo mette di serie);
// il caricamento fermo si chiude da sé (roomfiles.js), le intestazioni hanno ancora il loro limite
server.requestTimeout = 0;

const io = new Server(server, {
  cors: {
    origin: _corsOrigins.length > 0 ? _corsOrigins : '*',
    credentials: _corsOrigins.length > 0,
  },
  transports: ['websocket'],
  // ⭐ FIX BUG 14: aumenta buffer Socket.IO (default 1MB era troppo basso per
  // disegni pesanti / bulk events). 5MB è un buon compromesso (MiroTalk usa 10MB).
  maxHttpBufferSize: 5e6,
  // ⭐ Ping più frequente per rilevare disconnessioni mobile/background più velocemente
  pingTimeout: 30000,   // ⭐ 20s→30s: su mobile un buco di 20-30s è comune; il socket moriva prima del recupero ICE (35s)
  pingInterval: 15000,  // default 25000 → ridotto a 15s
});

// ─── Stato globale ────────────────────────────────────────────────────────────
const workers = [];
let workerIndex = 0;
const rooms = new Map();
org.installHttp(app, { rooms, verifyToken, verifyGuestToken, db });
roomfiles.install(app, { rooms, secret: config.server.secret, voterKeyOf: (room, sid) => room.voterKey(sid) }); // 1.10.0
callstats.install(app, { adminMiddleware, db }); // 1.10.0

// ─── mediasoup Workers ────────────────────────────────────────────────────────
async function createWorkers() {
  const { numWorkers, workerSettings } = config.mediasoup;
  for (let i = 0; i < numWorkers; i++) {
    const worker = await mediasoup.createWorker(workerSettings);
    // ⭐ FIX BUG 10: worker.on('died') prima chiamava `createWorkers()` che
    // RICREAVA TUTTI i 4 worker (push su array senza pulire), lasciando le stanze
    // attive sul worker morto orfane e raddoppiando i processi a ogni morte.
    // Il pattern corretto (anche di MiroTalk) è: log + uscita pulita, lascia che
    // Docker (restart: unless-stopped) ricrei il container fresco.
    worker.on('died', (err) => {
      console.error(`[Meet mediasoup] Worker ${worker.pid} morto:`, err?.message || err);
      console.error('[Meet mediasoup] Riavvio container in 3 secondi...');
      setTimeout(() => process.exit(1), 3000);
    });
    workers.push(worker);
    console.log(`[Meet mediasoup] Worker ${i + 1}/${numWorkers} (pid: ${worker.pid})`);
  }
}
function getNextWorker() { const w = workers[workerIndex]; workerIndex = (workerIndex + 1) % workers.length; return w; }

// ⭐ FIX BUG 11+12: validators per socket events (anti-injection, anti-DoS-by-payload).
// Tutti gli input dai socket vengono normalizzati e tagliati prima dell'uso.
const _isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const _safeStr = (v, max = 200) => {
  if (typeof v !== 'string') return '';
  // Strip null bytes e taglio
  return v.replace(/\u0000/g, '').slice(0, max);
};
const _safeBool = (v) => v === true || v === 1 || v === 'true';
// 1.9.0 — caratteri invisibili e di controllo della direzione del testo (RLO, LRI…):
// servivano a camuffare un nome («Mario» uguale a un altro con uno spazio invisibile)
// o a girare al contrario il testo di un messaggio. Via da nomi e chat.
const _BAD_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const _cleanName = (v) => String(v == null ? '' : v).replace(_BAD_CHARS, '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').slice(0, 50).trim();
// stesso nome per una persona: maiuscole, accenti e spazi non contano
const _nameKey = (v) => _cleanName(v).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ');
// Whitelist di tipi validi per mediaState
const _MEDIA_STATE_TYPES = new Set(['audio', 'video']);
const _MEDIA_TYPES = new Set(['audio', 'video', 'screen', 'screen-audio']);
const _roomPolicy = () => brand.getRoomPolicy(db);

// ⭐ FIX BUG 13: rate-limiter per-socket events.
// Senza questo, un client malevolo (o un bug client) può flood-are un evento
// migliaia di volte al secondo, intasando il server e tutti i peer.
// Token bucket semplice: ogni evento consuma 1 token, refill al ratio configurato.
function makeRateLimiter(capacity, refillPerSec) {
  return {
    tokens: capacity,
    last: Date.now(),
    capacity,
    refillPerSec,
    take() {
      const now = Date.now();
      const elapsed = (now - this.last) / 1000;
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSec);
      this.last = now;
      if (this.tokens < 1) return false;
      this.tokens -= 1;
      return true;
    }
  };
}

// ⭐ FIX race: due joinRoom simultanei sulla stessa stanza (2 persone cliccano
// il link nello stesso istante) passavano entrambi il check rooms.has() e
// creavano DUE router: la seconda Room sovrascriveva la prima nella Map →
// il primo peer restava su un router orfano, isolato da tutti.
// Pattern: promise pendente condivisa — il secondo chiamante attende la stessa.
const _pendingRooms = new Map();
// Chiude la stanza e registra la fine nel registro riunioni
// ⭐ 1.5.1 — i biglietti degli ospiti sopravvivono 90 s alla chiusura della
// stanza: quando l'organizzatore esce e l'ultimo ospite ricarica la pagina, per
// un attimo la stanza è vuota e viene distrutta; senza questo l'ospite al
// rientro avrebbe perso il biglietto e sarebbe ripassato dalla sala d'attesa.
const _ticketGrace = new Map(); // roomId → { tickets, ts }
function _destroyRoom(room) {
  if (room.tickets && room.tickets.size) _ticketGrace.set(room.id, { tickets: room.tickets, ts: Date.now() });
  try { db.endRoomLog(room.logId, room.peakPeers, room.seenNames); } catch (_) { }
  roomfiles.drop(room.id); // 1.10.0: i file della chat finiscono con la riunione
  try { room.close(); } catch (_) { }
  if (rooms.get(room.id) === room) rooms.delete(room.id); // mai togliere una stanza NUOVA con lo stesso codice
}
// Avvisa gli organizzatori di chi aspetta in sala d'attesa
function _lobbyNotifyHosts(room) {
  const waiting = room.lobbyWaiting();
  for (const sid of room.hostSocketIds()) io.to(sid).emit('lobbyUpdate', { waiting, rules: room.rules });
  org.lobbyPositions(io, room); // 1.8.0: posto in coda e messaggio a chi aspetta
}

async function getOrCreateRoom(roomId) {
  if (rooms.has(roomId)) return rooms.get(roomId);
  if (_pendingRooms.has(roomId)) return _pendingRooms.get(roomId);
  const promise = _createRoom(roomId).finally(() => _pendingRooms.delete(roomId));
  _pendingRooms.set(roomId, promise);
  return promise;
}
async function _createRoom(roomId) {
  const router = await getNextWorker().createRouter(config.mediasoup.routerOptions);
  const room = new Room(roomId, router);
  room.logId = db.startRoomLog(roomId);
  // regole della stanza: partono dai default del pannello, gli organizzatori
  // possono cambiarle al volo dal pannello Impostazioni della chiamata
  const pol = _roomPolicy();
  room.rules = { waitingRoom: pol.waitingRoom, locked: false, guestScreenShare: pol.guestScreenShare, annotateAll: pol.annotateAll, mediaControlAll: false };
  const g = _ticketGrace.get(roomId); _ticketGrace.delete(roomId);
  if (g && Date.now() - g.ts < 90000) room.tickets = g.tickets;
  for (const [k, v] of _ticketGrace) if (Date.now() - v.ts > 90000) _ticketGrace.delete(k);
  room.onBroadcast = (event, data) => io.to(roomId).emit(event, data);
  room.onEmitTo = (socketId, event, data) => io.to(socketId).emit(event, data);
  rooms.set(roomId, room);
  console.log(`[Meet room] Creata: ${roomId}`);

  // ⭐ FIX BUG 9: aggancia gli eventi audioLevelObserver per dominant-speaker detection.
  // L'observer è creato dentro Room.constructor in modo asincrono, quindi aspettiamo
  // che sia pronto. Notifica tutti i client della stanza con eventi 'activeSpeaker'
  // e 'speakerSilence', che sostituiscono il polling consumer.getStats() lato client.
  // Prima si pollava ogni 50 ms finché l'observer non c'era: se la creazione
  // falliva o la stanza veniva chiusa subito, il timer girava per sempre e
  // teneva viva la Room in memoria.
  const _attachAlo = () => {
    if (!room.audioLevelObserver || room.audioLevelObserver.closed) return;
    room.audioLevelObserver.on('volumes', (volumes) => {
      if (!volumes || !volumes.length) return;
      const { producer, volume } = volumes[0];  // dominant speaker (maxEntries: 1)
      const peer = room.getPeerByProducerId(producer.id);
      if (!peer) return;
      io.to(room.id).emit('activeSpeaker', { peerId: peer.id, volume });
    });
    room.audioLevelObserver.on('silence', () => {
      io.to(room.id).emit('speakerSilence');
    });
  };
  (room.aloReady || Promise.resolve()).then(_attachAlo).catch(() => { });

  return room;
}

// ─── Socket.io Signaling ──────────────────────────────────────────────────────
io.on('connection', (socket) => {
  let currentRoom = null;
  let currentPeer = null;
  // ⭐ FIX R11: un guest rimesso in lobby (ultimo host uscito) conservava
  // currentPeer nella closure → poteva ancora mandare chat, disegni, reazioni
  // e aprire consumer. Ora ogni handler verifica che il peer sia DAVVERO in stanza.
  const _inRoom = () => !!(currentRoom && currentPeer && currentRoom.peers.get(socket.id) === currentPeer);

  // ⭐ FIX BUG 13: rate limiters per-socket.
  // Ogni socket ha i suoi bucket — limita il flood senza penalizzare gli altri peer.
  // Capacità = burst breve, refillPerSec = sostenibile.
  const _rl = {
    diag: makeRateLimiter(10, 1),    // diagnostica connessione (net/ice/visibility): 10 burst, 1/s
    mdiag: makeRateLimiter(30, 2),   // diagnostica audio lato client (1.5.1): una riga per partecipante al join
    chat: makeRateLimiter(10, 2),    // chat: max 10 burst, 2 msg/s sostenuti
    wb: makeRateLimiter(80, 40),   // annotazioni: burst 80, 40 msg/s (disegno fluido)
    ptr: makeRateLimiter(40, 30),  // puntatore laser: 30 pos/s
    media: makeRateLimiter(20, 5),    // mediaState/handRaise: 20 burst, 5/s
    reaction: makeRateLimiter(8, 2),     // reactions: 8 burst, 2/s (1.8.0: la barra resta aperta, si clicca di seguito)
    poll: makeRateLimiter(10, 2),        // sondaggi: voti/creazione/chiusura
    cons: makeRateLimiter(60, 20),       // 1.10.0: pausa/ripresa dei video che non si vedono
  };
  const _checkRl = (bucket, eventName) => {
    if (!_rl[bucket].take()) {
      console.warn(`[ratelimit] socket=${socket.id} event=${eventName} bucket=${bucket} drop`);
      return false;
    }
    return true;
  };

  // ── Diagnostica connessione inviata dal client (vedi connlog.js) ──────────
  const _diagPeer = () => currentPeer?.displayName || socket.id;
  let _lastNet = null; // ultima rete del dispositivo comunicata dal browser (per la vista organizzatore)
  socket.on('clientNetInfo', (d) => {
    if (!_checkRl('diag', 'clientNetInfo') || !currentRoom || !d || typeof d !== 'object') return;
    const c = d.conn || {};
    _lastNet = { type: _safeStr(String(c.effectiveType || c.type || ''), 10) || null, down: Number.isFinite(c.downlink) ? c.downlink : null, rtt: Number.isFinite(c.rtt) ? c.rtt : null, save: !!c.saveData };
    if (currentPeer) currentPeer.netInfo = _lastNet;
    connlog.log(currentRoom.id, _diagPeer(), 'net', {
      why: String(d.why || '').slice(0, 20), online: d.online,
      type: c.type, eff: c.effectiveType, downMbps: c.downlink, rttMs: c.rtt, saveData: c.saveData,
    });
  });
  socket.on('clientIceState', (d) => {
    if (!_checkRl('diag', 'clientIceState') || !currentRoom || !d || typeof d !== 'object') return;
    connlog.log(currentRoom.id, _diagPeer(), 'client-ice', { transport: String(d.label || '').slice(0, 20), state: String(d.state || '').slice(0, 20) });
  });
  // ⭐ 1.5.1 — audio visto dal browser di chi ascolta. Prima queste cose stavano
  // solo nella console dell'ospite (tdJoinReport) e dal server non si capiva
  // perché uno "entra e non sente": ora finiscono nei log [CONN] come 'audio'.
  //   join          riepilogo a ingresso completato (n stream ricevuti, audio)
  //   play-ok       audio di <from> partito (retries = tentativi serviti)
  //   play-blocked  il browser blocca la riproduzione: serve un tocco (banner)
  //   unblocked     l'utente ha toccato e l'audio è partito
  //   unblock-failed tocco ricevuto ma qualche audio resta fermo
  //   no-data       stream audio di <from> creato ma senza dati dopo 8 s
  //   consume-error ricezione dello stream di <from> fallita
  //   sink-error    altoparlante scelto non utilizzabile (setSinkId)
  const _MEDIA_DIAG = new Set(['join', 'play-ok', 'play-blocked', 'unblocked', 'unblock-failed', 'no-data', 'consume-error', 'sink-error']);
  socket.on('clientMedia', (d) => {
    if (!_isPlainObject(d) || !_MEDIA_DIAG.has(d.ev) || !currentRoom || !_checkRl('mdiag', 'clientMedia')) return;
    const num = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(9999, Math.round(v))) : undefined);
    connlog.log(currentRoom.id, _diagPeer(), 'audio', {
      ev: d.ev,
      from: _safeStr(d.from, 50) || undefined,
      kind: d.kind === 'video' || d.kind === 'audio' ? d.kind : undefined,
      err: _safeStr(d.err, 80) || undefined,
      n: num(d.n), audio: num(d.audio), retries: num(d.retries), ms: num(d.ms),
    });
  });
  // 1.8.6 — effetti 3D visti dal browser: grafica 3D rifiutata da Chrome,
  // effetto non partito, grafica persa e ripresa. Finiscono nei log [CONN] come
  // 'fx3d' (docker logs tdt-app | grep fx3d): prima non si vedeva il perché.
  const _FX_DIAG = new Set(['unsupported', 'recovered', 'error', 'retry-ok', 'context-lost', 'context-back']);
  socket.on('clientFx', (d) => {
    if (!_isPlainObject(d) || !_FX_DIAG.has(d.ev) || !currentRoom || !_checkRl('mdiag', 'clientFx')) return;
    const num = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(99999, Math.round(v))) : undefined);
    connlog.log(currentRoom.id, _diagPeer(), 'fx3d', {
      ev: d.ev,
      effect: _safeStr(d.effect, 60) || undefined,
      err: _safeStr(d.err, 160) || undefined,
      gl: _safeStr(d.gl, 120) || undefined,
      tries: num(d.tries), ms: num(d.ms),
      hidden: d.hidden === true ? true : undefined,
    });
  });
  // ⭐ 1.5.1 — rete di tutti i partecipanti (solo organizzatori), per la
  // finestra "Rete e qualità": il client la chiede ogni 2 s finché è aperta.
  socket.on('roomNetStats', async (_d, callback) => {
    if (typeof callback !== 'function') return;
    if (!_inRoom() || currentPeer.isGuest) return callback({ error: 'Solo gli organizzatori' });
    if (!_checkRl('diag', 'roomNetStats')) return callback({ error: 'Troppe richieste' });
    try {
      const peers = await Promise.race([currentRoom.roomNetSnapshot(), new Promise(r => setTimeout(() => r(null), 1500))]);
      callback({ peers: peers || [], self: socket.id });
    } catch (e) { callback({ error: e.message }); }
  });
  socket.on('clientVisibility', (d) => {
    if (!_checkRl('diag', 'clientVisibility') || !currentRoom || !d || typeof d !== 'object') return;
    connlog.log(currentRoom.id, _diagPeer(), 'visibility', { state: String(d.state || '').slice(0, 10), note: d.state === 'hidden' ? 'app in background / schermo bloccato' : undefined });
  });

  // ⭐ 1.5.1 — stessa scheda del browser rientrata (ricarica dopo una caduta di
  // rete): la connessione vecchia è morta ma il server se ne accorge solo al
  // ping timeout (fino a ~45 s) → nel frattempo doppione in griglia o in sala
  // d'attesa. La chiudiamo subito. Va chiamata DOPO aver registrato il socket
  // nuovo (peer o lobby): così la stanza non risulta mai vuota e non viene
  // distrutta dal disconnect del vecchio. Il tabId non esce mai dal server.
  const _dropStaleTab = (room, tabId, isGuest, username) => {
    if (!tabId) return [];
    const stale = [];
    for (const [id, e] of room.lobby) if (id !== socket.id && isGuest && e.tabId === tabId) stale.push(id);
    for (const [id, p] of room.peers) {
      if (id === socket.id || p.tabId !== tabId || p.isGuest !== isGuest) continue;
      if (!isGuest && p.username !== username) continue;
      stale.push(id);
    }
    for (const id of stale) {
      // se quella scheda è ancora viva (es. scheda duplicata) le diciamo perché
      // viene chiusa, invece di lasciarla su "Connessione persa, riprovo…"
      io.to(id).emit('sessionReplaced');
      io.in(id).disconnectSockets(true);
    }
    // 1.5.8: ritorna gli id chiusi. Il loro 'disconnect' toglie il peer dalla
    // stanza solo dopo un await (statistiche per il log): nel frattempo
    // l'elenco "chi c'è già" mandato a chi rientra li conteneva ancora e il
    // suo browser mostrava se stesso due volte (il riquadro vecchio restava).
    return stale;
  };

  socket.on('joinRoom', async ({ roomId, displayName, token, guestToken, audioMuted, videoOff, admitTicket, tabId, secondScreen, roomPassword } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!roomId || !displayName) throw new Error('roomId e displayName obbligatori');
      tabId = /^[A-Za-z0-9_-]{8,64}$/.test(String(tabId || '')) ? String(tabId) : null;
      admitTicket = /^[A-Za-z0-9_-]{16,64}$/.test(String(admitTicket || '')) ? String(admitTicket) : null;

      // Limiti lunghezza input (anti-flood)
      roomId = String(roomId).slice(0, 64);
      displayName = _cleanName(displayName); // 1.9.0: niente caratteri invisibili / di direzione
      if (!displayName) throw new Error('displayName non valido');

      // Sanitizza roomId: solo A-Z 0-9 -
      if (!/^[A-Z0-9\-]+$/i.test(roomId)) throw new Error('roomId non valido');

      // Verifica auth: utente registrato O guest con token valido
      let isGuest = false, username = '';
      if (guestToken) {
        const gp = verifyGuestToken(guestToken);
        if (!gp || gp.roomId !== roomId) return callback({ error: 'AUTH_REQUIRED', message: 'Token guest non valido' });
        isGuest = true;
      } else {
        const payload = verifyToken(token);
        if (!payload || payload.guest) return callback({ error: 'AUTH_REQUIRED', message: 'Sessione scaduta' });
        username = String(payload.username || '');
      }

      // Cap numero totale stanze attive (anti-DoS)
      const MAX_ACTIVE_ROOMS = parseInt(process.env.MAX_ACTIVE_ROOMS || '100');
      if (!rooms.has(roomId) && rooms.size >= MAX_ACTIVE_ROOMS) {
        throw new Error('Limite stanze attive raggiunto, riprova più tardi');
      }

      const room = await getOrCreateRoom(roomId);
      // 1.5.2: stesso socket che entra in un'ALTRA stanza → esce dalla prima
      // (prima restava un peer fantasma e quella stanza non si chiudeva mai)
      if (currentRoom && currentRoom !== room) {
        const old = currentRoom;
        if (old.hasInLobby(socket.id)) old.removeFromLobby(socket.id);
        const p = old.removePeer(socket.id);
        if (p) { socket.leave(old.id); socket.to(old.id).emit('peerLeft', { peerId: socket.id, displayName: p.displayName }); }
        _lobbyNotifyHosts(old);
        if (old.isFullyEmpty()) _destroyRoom(old);
        currentRoom = null; currentPeer = null;
      }
      // Il client può essersi disconnesso mentre la stanza veniva creata: senza
      // questo controllo si registrava un peer fantasma (stanza mai vuota →
      // router mediasoup mai chiuso, e un host fantasma faceva saltare la lobby)
      if (socket.disconnected) {
        if (room.isFullyEmpty()) _destroyRoom(room);
        throw new Error('Connessione chiusa durante l\'ingresso');
      }

      // ── LOBBY: guest senza host in stanza → in attesa ──────────────────────
      // Strict: il guest non può entrare nemmeno come peer finché non c'è
      // almeno un utente loggato (host) in stanza. Niente transport, niente
      // producer, niente consumer. Il client mostrerà l'overlay di attesa.
      // ⭐ 1.5.1 — ospite già fatto entrare in questa riunione (ricarica, caduta
      // di rete, organizzatore uscito e rientrato): non ripassa dalla sala
      // d'attesa e rientra anche se nel frattempo la stanza è stata bloccata.
      const ticketOk = isGuest && room.hasTicket(admitTicket);

      // 1.8.0: riunione appena terminata per tutti: non si rientra
      if (org.isEnding(room)) return callback({ error: 'MEETING_ENDED', message: 'La riunione è terminata' });
      // 1.9.0: un ospite non può presentarsi col nome di un organizzatore che è in stanza
      if (isGuest) {
        const k = _nameKey(displayName);
        for (const p of room.peers.values()) {
          if (!p.isGuest && p.id !== socket.id && _nameKey(p.displayName) === k) {
            if (room.isFullyEmpty()) _destroyRoom(room);
            return callback({ error: 'NAME_TAKEN', message: 'Questo nome è già usato da un organizzatore della riunione: aggiungi il cognome o un\'iniziale' });
          }
        }
      }
      // 1.10.0: password della stanza (solo ospiti; chi ha già il biglietto è già passato di qui)
      if (isGuest && !ticketOk) {
        const pwErr = roompass.check(db, roomId, roomPassword, connlog.clientIp(socket));
        if (pwErr) {
          if (room.isFullyEmpty()) _destroyRoom(room);
          return callback({ error: pwErr, message: pwErr === 'PASSWORD_WAIT' ? 'Troppi tentativi sbagliati: riprova tra qualche minuto' : undefined });
        }
      }
      secondScreen = secondScreen === true;

      if (isGuest && !room.hasHost()) {
        room.addToLobby(socket.id, displayName, 'nohost', { tabId, ticketOk, secondScreen });
        currentRoom = room;
        _dropStaleTab(room, tabId, true, '');
        // currentPeer resta null finché non viene effettivamente ammesso
        // ⭐ FIX R11: NIENTE socket.join qui. Prima il guest in lobby era nella
        // room socket.io e riceveva chat, reazioni, disegni e activeSpeaker della
        // riunione senza essere stato ammesso. Il cleanup usa currentRoom, non la room.
        console.log(`[Meet lobby] ${displayName} → lobby ${roomId} (no host)`);
        return callback({
          waitingForHost: true,
          roomId,
          peerId: socket.id,
          isGuest: true,
        });
      }

      // ── STANZA BLOCCATA: nessun ospite nuovo entra (chi era già ammesso sì)
      const _sentBack = isGuest && pinall.mustWait(room, tabId, displayName, socket.id); // 1.8.3: rimandato in sala d'attesa
      if (isGuest && room.rules.locked && !room.admitted.has(socket.id) && !ticketOk && !_sentBack) {
        if (room.isFullyEmpty()) _destroyRoom(room);
        return callback({ error: 'ROOM_LOCKED', message: 'La stanza è bloccata dall\'organizzatore' });
      }

      // ── SALA D'ATTESA: l'ospite aspetta che un organizzatore lo ammetta ────
      // Come Google Meet. Gli utenti registrati entrano sempre direttamente.
      if (isGuest && (room.rules.waitingRoom || _sentBack) && !room.admitted.has(socket.id) && !ticketOk) {
        room.addToLobby(socket.id, displayName, 'admit', { tabId, secondScreen });
        currentRoom = room;
        _dropStaleTab(room, tabId, true, '');
        _lobbyNotifyHosts(room);
        console.log(`[Meet lobby] ${displayName} → sala d'attesa ${roomId}`);
        return callback({ waitingForHost: true, waitingForAdmit: true, roomId, peerId: socket.id, isGuest: true });
      }

      // ⭐ FIX ghost-peer: se questo socket era in lobby (guest ammesso dopo
      // 'hostAvailable'), va RIMOSSO dalla lobby prima di diventare peer.
      // Senza questo, alla disconnessione l'handler 'disconnect' vedeva
      // hasInLobby()===true e faceva return anticipato SENZA removePeer →
      // tile fantasma per tutti, producer orfani, stanza mai eliminata.
      // 1.5.2: stanza piena → errore PRIMA di toglierlo dalla lobby (altrimenti
      // restava "in attesa" nella scheda degli organizzatori senza poter entrare)
      if (!room.peers.has(socket.id) && room.peers.size >= room.maxPeers) throw new Error('Stanza piena (max 20)');
      const _wasInLobby = room.hasInLobby(socket.id);
      room.removeFromLobby(socket.id);

      const peer = room.addPeer(socket.id, displayName, isGuest);
      if (_wasInLobby && isGuest) _lobbyNotifyHosts(room);
      // ⭐ FIX entrata-muto: registra lo stato iniziale comunicato dal client,
      // così il broadcast peerJoined porta l'icona mute corretta agli altri peer.
      peer.audioMuted = _safeBool(audioMuted);
      peer.videoOff = _safeBool(videoOff);
      // 1.8.0: secondo schermo → niente microfono né camera (lo fa rispettare anche 'produce')
      if (secondScreen) { peer.secondScreen = true; peer.audioMuted = true; peer.videoOff = true; }
      currentRoom = room; currentPeer = peer;
      peer.username = username;
      peer.tabId = tabId;
      // biglietto: chi l'aveva lo tiene, gli altri ospiti lo ricevono ora
      if (isGuest) peer.admitTicket = ticketOk ? admitTicket : room.issueTicket(displayName);
      socket.join(roomId);
      socket.to(roomId).emit('peerJoined', peer.toJSON());
      const _staleIds = _dropStaleTab(room, tabId, isGuest, username);
      const _replaced = _staleIds.length;
      if (_replaced || ticketOk) connlog.log(roomId, displayName, 'rejoin', { replacedOld: _replaced || undefined, ticket: ticketOk || undefined });
      if (!isGuest) {
        if (!room.seenUsers.size) db.setRoomLogHost(room.logId, username, displayName);
        if (!room.seenUsers.has(username)) { room.seenUsers.add(username); db.addRoomLogUser(room.logId, username); }
      }
      db.touchRoomLog(room.logId, room.peakPeers, room.seenNames);
      console.log(`[Meet room] ${displayName}${isGuest ? ' (guest)' : ''} → ${roomId}`);
      peer.joinedAt = Date.now();
      peer.ip = connlog.clientIp(socket);
      peer.ua = connlog.summarizeUA(socket.handshake.headers['user-agent']);
      if (_lastNet) peer.netInfo = _lastNet;
      connlog.log(roomId, displayName, 'join', { guest: isGuest, ip: peer.ip, ...peer.ua });

      // ── Se è entrato un HOST e ci sono guest in lobby → li sblocca ─────────
      if (!isGuest && room.lobby.size > 0) {
        let freed = 0;
        for (const [lobbySocketId, e] of room.lobby) {
          if (e.reason !== 'nohost') continue;
          if (room.rules.waitingRoom && !room.admitted.has(lobbySocketId) && !e.ticketOk) {
            // c'è la sala d'attesa: ora tocca all'organizzatore ammetterlo
            e.reason = 'admit'; e.since = Date.now();
            io.to(lobbySocketId).emit('lobbyWaitAdmit', { roomId });
          } else {
            io.to(lobbySocketId).emit('hostAvailable', { roomId }); freed++;
          }
        }
        console.log(`[Meet lobby] host ${displayName} entrato: ${freed} ospiti sbloccati, ${room.lobbyWaiting().length} in sala d'attesa`);
      }
      if (!isGuest) _lobbyNotifyHosts(room);

      callback({
        roomId, peerId: socket.id, isGuest,
        routerRtpCapabilities: room.router.rtpCapabilities,
        peers: room.getPeersData(socket.id).filter(p => !_staleIds.includes(p.id)),
        chatHistory: chat.history(room, socket.id), // 1.10.0: i privati solo a chi li ha scritti o ricevuti
        chat: chat.snapshot(room, socket.id), // 1.8.2: fissati e reazioni per chi entra in ritardo
        serverNow: Date.now(), // 1.8.0: per «da quanto è alzata la mano» con l'orologio del server
        polls: room.pollsSnapshot(socket.id),
        activities: activities.snapshot(room, socket.id),
        annotations: room.annotationsSnapshot(),
        annOpen: Object.fromEntries(room.annOpen),
        policy: _roomPolicy(),
        rules: room.rules,
        lobby: isGuest ? [] : room.lobbyWaiting(),
        isHostRole: !isGuest,
        admitTicket: isGuest ? peer.admitTicket : undefined,
        // 1.10.0
        quizBoard: room.quizBoard(),
        roomPassword: isGuest ? undefined : db.getRoomPassword(roomId),
        uploadKey: roomfiles.uploadKey(roomId, socket.id), fileMaxMb: roomfiles.MAX_MB,
        media: mediashare.view(room),
        callstats: callstats.ENABLED,
      });
      pinall.afterJoin(socket, room); // 1.8.3: fissati per tutti a chi entra in ritardo
    } catch (err) { callback({ error: err.message }); }
  });

  // ── Sala d'attesa: ammetti / rifiuta (solo organizzatori) ────────────────
  const _isHost = () => _inRoom() && !currentPeer.isGuest;
  org.bindSocket(socket, { io, room: () => currentRoom, peer: () => currentPeer, inRoom: _inRoom, isHost: _isHost });
  pinall.bindSocket(socket, { io, room: () => currentRoom, peer: () => currentPeer, isHost: _isHost });
  socket.on('lobbyAdmit', ({ peerId, all } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    if (!_isHost()) return callback({ error: 'Solo gli organizzatori' });
    const ids = all ? currentRoom.lobbyWaiting().map(w => w.peerId) : [String(peerId || '')];
    let n = 0;
    for (const id of ids) {
      const e = currentRoom.lobby.get(id);
      if (!e || e.reason !== 'admit') continue;
      currentRoom.admitted.add(id);
      // fuori subito dalla lista degli organizzatori: prima restava 'admit'
      // finché il client dell'ospite non rientrava, e la scheda chiedeva di
      // ammetterlo una seconda volta
      e.reason = 'admitted';
      io.to(id).emit('hostAvailable', { roomId: currentRoom.id });
      n++;
    }
    _lobbyNotifyHosts(currentRoom);
    callback({ ok: true, admitted: n });
  });
  socket.on('lobbyDeny', ({ peerId } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    if (!_isHost()) return callback({ error: 'Solo gli organizzatori' });
    const id = String(peerId || '');
    const e = currentRoom.lobby.get(id);
    if (e) {
      currentRoom.removeFromLobby(id);
      io.to(id).emit('admitDenied', { roomId: currentRoom.id });
      // lo stacchiamo: il suo handler 'disconnect' non lo trova più in lobby e non fa nulla
      io.in(id).disconnectSockets(true);
    }
    _lobbyNotifyHosts(currentRoom);
    callback({ ok: true });
  });

  // ── Regole della stanza modificabili al volo (solo organizzatori) ────────
  socket.on('roomRules', (data = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    if (!_isHost()) return callback({ error: 'Solo gli organizzatori' });
    const r = currentRoom.rules;
    if (typeof data.waitingRoom === 'boolean') r.waitingRoom = data.waitingRoom;
    if (typeof data.locked === 'boolean') r.locked = data.locked;
    if (typeof data.guestScreenShare === 'boolean') r.guestScreenShare = data.guestScreenShare;
    if (typeof data.annotateAll === 'boolean') r.annotateAll = data.annotateAll;
    if (typeof data.mediaControlAll === 'boolean') { r.mediaControlAll = data.mediaControlAll; if (currentRoom._media) io.to(currentRoom.id).emit('mediaShare', { state: mediashare.view(currentRoom) }); }
    // sala d'attesa spenta → chi stava aspettando entra subito
    if (!r.waitingRoom) {
      for (const w of currentRoom.lobbyWaiting()) {
        currentRoom.admitted.add(w.peerId);
        const e = currentRoom.lobby.get(w.peerId); if (e) e.reason = 'admitted';
        io.to(w.peerId).emit('hostAvailable', { roomId: currentRoom.id });
      }
    }
    io.to(currentRoom.id).emit('roomRules', { rules: r, by: currentPeer.displayName });
    _lobbyNotifyHosts(currentRoom);
    callback({ ok: true, rules: r });
  });

  // ── Moderazione: silenzia tutti / rimuovi partecipante ───────────────────
  socket.on('muteAll', (_d, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    if (!_isHost()) return callback({ error: 'Solo gli organizzatori' });
    socket.to(currentRoom.id).emit('forceMute', { by: currentPeer.displayName });
    callback({ ok: true });
  });
  // 1.9.0: spegni la videocamera a tutti (come «silenzia tutti»: ognuno la può riaccendere)
  socket.on('videoOffAll', (_d, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    if (!_isHost()) return callback({ error: 'Solo gli organizzatori' });
    if (!_checkRl('media', 'videoOffAll')) return callback({ error: 'Troppe richieste' });
    socket.to(currentRoom.id).emit('forceVideoOff', { by: currentPeer.displayName });
    callback({ ok: true });
  });
  socket.on('kickPeer', ({ peerId } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    if (!_isHost()) return callback({ error: 'Solo gli organizzatori' });
    const id = String(peerId || '');
    const target = currentRoom.peers.get(id);
    if (!target) return callback({ error: 'Partecipante non trovato' });
    if (!target.isGuest) return callback({ error: 'Non puoi rimuovere un altro organizzatore' });
    // chi viene rimosso perde il biglietto: se ricarica, ripassa dalla sala d'attesa
    currentRoom.revokeTicket(target.admitTicket);
    currentRoom.admitted.delete(id);
    // 1.9.0: e per tutta la riunione rientra solo se un organizzatore lo ammette,
    // anche con la sala d'attesa spenta e anche da un'altra scheda con lo stesso nome
    pinall.markBack(currentRoom, target.tabId, target.displayName, true);
    io.to(id).emit('kicked', { by: currentPeer.displayName });
    setTimeout(() => io.in(id).disconnectSockets(true), 400);
    callback({ ok: true });
  });

  socket.on('createWebRtcTransport', async ({ direction, isScreenShare = false } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_inRoom()) throw new Error('Non in stanza');
      const { transport, params } = await currentRoom.createWebRtcTransport(socket.id, isScreenShare);
      transport.appData = { direction };
      // Passa iceServers al client (mediasoup non li include automaticamente)
      const opts = isScreenShare
        ? config.mediasoup.screenShareTransportOptions
        : config.mediasoup.webRtcTransportOptions;
      callback({ params: { ...params, iceServers: opts.iceServers || [] } });
    } catch (err) { callback({ error: err.message }); }
  });

  socket.on('connectWebRtcTransport', async ({ transportId, dtlsParameters } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      const t = currentRoom?.getTransport(socket.id, transportId);
      if (!t) throw new Error('Transport non trovato');
      await t.connect({ dtlsParameters });
      callback({ connected: true });
    } catch (err) { callback({ error: err.message }); }
  });

  // ⭐ FIX BUG 5: restartIce per recovery automatico su disconnect transport.
  // Il client lo chiama quando rileva connectionstatechange === 'disconnected' o 'failed'.
  socket.on('restartIce', async ({ transportId } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_inRoom()) throw new Error('Non in stanza');
      const iceParameters = await currentRoom.restartIce(socket.id, transportId);
      callback({ iceParameters });
    } catch (err) {
      console.warn(`[restartIce] socket=${socket.id} transport=${transportId}:`, err.message);
      callback({ error: err.message });
    }
  });

  // ⭐ FIX R11: a fine screen share il client chiude il suo transport dedicato.
  // Prima restava aperto lato server (fino al timeout ICE 35s) → porte RTC
  // e memoria sprecate a ogni condivisione.
  socket.on('closeTransport', ({ transportId } = {}, callback) => {
    try {
      if (!_inRoom()) throw new Error('Non in stanza');
      const t = currentRoom.getTransport(socket.id, _safeStr(transportId, 64));
      if (t && !t.closed) t.close();
      callback?.({ closed: true });
    } catch (err) { callback?.({ error: err.message }); }
  });

  socket.on('produce', async ({ transportId, kind, rtpParameters, appData } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_inRoom()) throw new Error('Non in stanza');
      // ⭐ R12: appData ridotto al solo mediaType (whitelist). Prima l'oggetto del
      // client veniva rigirato a tutti i peer così com'era.
      const mt = _isPlainObject(appData) && _MEDIA_TYPES.has(appData.mediaType) ? appData.mediaType : (kind === 'audio' ? 'audio' : 'video');
      if (org.refuseProduce(currentPeer, mt)) throw new Error('Un secondo schermo non trasmette microfono né videocamera: premi «Torna in chiamata»');
      if ((mt === 'screen' || mt === 'screen-audio') && currentPeer.isGuest && !currentRoom.rules.guestScreenShare) {
        throw new Error('La condivisione schermo è riservata agli organizzatori');
      }
      const producer = await currentRoom.createProducer(socket.id, transportId, rtpParameters, kind, { mediaType: mt });
      if (mt === 'screen') {
        // stato iniziale "disegno aperto a tutti" dalla policy stanza (modificabile live)
        const open = !!currentRoom.rules.annotateAll;
        currentRoom.annOpen.set(socket.id, open);
        io.to(currentRoom.id).emit('annOpen', { sid: socket.id, open });
      }
      socket.to(currentRoom.id).emit('newProducer', {
        producerId: producer.id, peerId: socket.id,
        displayName: currentPeer.displayName, kind: producer.kind, appData: producer.appData,
        // ⭐ FIX mute-fantasma: allega lo stato REALE di mic/camera. L'avvio dello
        // screen share genera una raffica di eventi socket che può far droppare
        // 'peerMediaState' dal rate limiter, lasciando il condivisore "mutato"
        // per gli altri. Così ogni newProducer riallinea l'icona.
        audioMuted: currentPeer.audioMuted, videoOff: currentPeer.videoOff,
      });
      callback({ producerId: producer.id });
    } catch (err) { callback({ error: err.message }); }
  });

  socket.on('consume', async ({ producerId, producerPeerId, rtpCapabilities } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_inRoom()) throw new Error('Non in stanza');
      const { consumer, params } = await currentRoom.createConsumer(socket.id, producerPeerId, producerId, rtpCapabilities);
      callback({ params });
    } catch (err) { callback({ error: err.message }); }
  });

  // 1.10.0: video di una persona che sullo schermo non si vede (oltre il massimo,
  // nascosta, fuori vista): il client lo mette in pausa, il server smette di mandarlo
  socket.on('pauseConsumer', async ({ consumerId } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_checkRl('cons', 'pauseConsumer')) throw new Error('Troppe richieste');
      const consumer = currentPeer?.consumers.get(consumerId);
      if (!consumer || consumer.kind !== 'video') throw new Error('Consumer non trovato');
      if (!consumer.paused) await consumer.pause();
      callback({ paused: true });
    } catch (err) { callback({ error: err.message }); }
  });

  socket.on('resumeConsumer', async ({ consumerId } = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      const consumer = currentPeer?.consumers.get(consumerId);
      if (!consumer) throw new Error('Consumer non trovato');
      await consumer.resume();
      callback({ resumed: true });
    } catch (err) { callback({ error: err.message }); }
  });

  // ⭐ ROUND 5: layer adattivo (equivalente "manuale" dell'adaptiveStream di LiveKit).
  // Il client chiede lo spatial/temporal layer in base al ruolo del tile nel layout:
  //   relatore/main → spatial 2 (1080p) | griglia → spatial 1 (540p) | miniatura → spatial 0 (270p)
  // Fire-and-forget lato client (callback opzionale). Su consumer non-simulcast
  // (es. screen share = single layer) skippa senza errore. Input clampato 0..2
  // per evitare che un client mandi indici fuori range.
  socket.on('setConsumerLayers', async ({ consumerId, spatialLayer, temporalLayer } = {}, callback) => {
    try {
      const consumer = currentPeer?.consumers.get(consumerId);
      if (!consumer) { callback?.({ error: 'Consumer non trovato' }); return; }
      // setPreferredLayers ha senso solo su simulcast/svc; su 'simple' è no-op → skip
      if (consumer.kind !== 'video' || consumer.type === 'simple') { callback?.({ skipped: true }); return; }
      if (!Number.isInteger(spatialLayer)) { callback?.({ skipped: true }); return; }
      const sl = Math.max(0, Math.min(2, spatialLayer));
      const tl = Number.isInteger(temporalLayer) ? Math.max(0, Math.min(2, temporalLayer)) : 2;
      await consumer.setPreferredLayers({ spatialLayer: sl, temporalLayer: tl });
      callback?.({ ok: true, spatialLayer: sl, temporalLayer: tl });
    } catch (err) { callback?.({ error: err.message }); }
  });

  socket.on('closeProducer', ({ producerId } = {}, callback) => {
    try {
      // Salva mediaType prima di chiudere (serve ai client per distinguere screen da camera)
      const _mediaType = currentPeer?.producers.get(producerId)?.appData?.mediaType;
      if (!_inRoom()) throw new Error('Non in stanza');
      currentRoom.closeProducer(socket.id, producerId);
      socket.to(currentRoom.id).emit('producerClosed', { producerId, peerId: socket.id, mediaType: _mediaType });
      callback?.({ closed: true });
    } catch (err) { callback?.({ error: err.message }); }
  });

  // ⭐ FIX mute-decoupling: pausa/resume del producer SERVER-side (pattern MiroTalk).
  // Mettendo in pausa il producer sul server, mediasoup pausa automaticamente tutti i
  // consumer e notifica i client via 'producerpause'/'producerresume'. Lo stato mute
  // diventa autoritativo a livello media, non più dipendente dall'evento UI 'mediaState'
  // (che può essere droppato dal rate limiter o da congestione socket).
  socket.on('pauseProducer', async ({ producerId } = {}, callback) => {
    try {
      const producer = currentPeer?.producers.get(producerId);
      if (!producer) throw new Error('Producer non trovato');
      if (!producer.paused) await producer.pause();
      // Verità lato server anche per getPeersData (icona corretta ai late-join)
      if (producer.kind === 'audio' && producer.appData?.mediaType === 'audio') currentPeer.audioMuted = true;
      if (producer.kind === 'video' && producer.appData?.mediaType === 'video') currentPeer.videoOff = true;
      callback?.({ paused: true });
    } catch (err) { callback?.({ error: err.message }); }
  });

  socket.on('resumeProducer', async ({ producerId } = {}, callback) => {
    try {
      const producer = currentPeer?.producers.get(producerId);
      if (!producer) throw new Error('Producer non trovato');
      if (producer.paused) await producer.resume();
      if (producer.kind === 'audio' && producer.appData?.mediaType === 'audio') currentPeer.audioMuted = false;
      if (producer.kind === 'video' && producer.appData?.mediaType === 'video') currentPeer.videoOff = false;
      callback?.({ resumed: true });
    } catch (err) { callback?.({ error: err.message }); }
  });

  socket.on('mediaState', ({ type, status } = {}) => {
    if (!_inRoom()) return;
    // ⭐ FIX BUG 12: whitelist type, coerci status a bool. Senza, un client può
    // mandare type:'__proto__' (prototype pollution) o oggetti annidati.
    if (!_MEDIA_STATE_TYPES.has(type)) return;
    if (!_checkRl('media', 'mediaState')) return;
    const s = _safeBool(status);
    if (type === 'audio') currentPeer.audioMuted = s;
    if (type === 'video') currentPeer.videoOff = s;
    socket.to(currentRoom.id).emit('peerMediaState', { peerId: socket.id, type, status: s });
  });

  socket.on('handRaise', ({ raised } = {}) => {
    if (!_inRoom()) return;
    if (!_checkRl('media', 'handRaise')) return;
    // 1.8.0: coda in ordine d'arrivo (ora del server), niente abbassamento fisso dopo 10 s
    hands.raise(io, currentRoom, currentPeer, _safeBool(raised));
  });
  hands.bind(socket, { io, room: () => currentRoom, peer: () => currentPeer, inRoom: _inRoom, take: () => _checkRl('media', 'handLower') });

  socket.on('reaction', ({ emoji } = {}) => {
    if (!_inRoom()) return;
    if (!_checkRl('reaction', 'reaction')) return;
    // 1.8.0: solo emoji vere (anche con tonalità della pelle); il nome lo mette il server
    const e = reactions.validEmoji(emoji);
    if (!e) return;
    io.to(currentRoom.id).emit('peerReaction', { peerId: socket.id, displayName: currentPeer.displayName, emoji: e });
  });

  // ── Sondaggi ─────────────────────────────────────────────────────────────
  // Creare/chiudere/eliminare: organizzatori (non ospiti). Votare: tutti.
  // Il voto dell'interessato viaggia solo verso di lui (myVote); agli altri
  // arrivano conteggi e, se il sondaggio non è anonimo, i nomi.
  const _pollBroadcast = (poll) => {
    const sockets = io.sockets.adapter.rooms.get(currentRoom.id) || new Set();
    for (const sid of sockets) io.to(sid).emit('pollUpdate', { poll: currentRoom.pollView(poll, sid) });
  };
  socket.on('pollCreate', (d = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_inRoom() || !_isPlainObject(d)) throw new Error('Non in stanza');
      if (currentPeer.isGuest) throw new Error('Solo gli organizzatori possono creare sondaggi');
      if (!_checkRl('poll', 'pollCreate')) throw new Error('Troppe richieste');
      const question = _safeStr(d.question, 200);
      const options = (Array.isArray(d.options) ? d.options : []).slice(0, 12).map(o => _safeStr(o, 80)).filter(Boolean).slice(0, 10);
      if (!question) throw new Error('Scrivi la domanda');
      if (options.length < 2) throw new Error('Servono almeno due opzioni');
      // 1.10.0: quiz → serve la risposta giusta (indice fra le opzioni)
      const quiz = _safeBool(d.quiz);
      const correct = quiz ? String(d.correct ?? '') : null;
      if (quiz && !(/^\d{1,2}$/.test(correct) && +correct < options.length)) throw new Error('Scegli la risposta giusta');
      const poll = currentRoom.createPoll({ question, options, anonymous: _safeBool(d.anonymous), quiz, correct }, currentPeer);
      _pollBroadcast(poll);
      callback({ ok: true, id: poll.id });
    } catch (err) { callback({ error: err.message }); }
  });
  socket.on('pollVote', (d = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_inRoom() || !_isPlainObject(d)) throw new Error('Non in stanza');
      if (!_checkRl('poll', 'pollVote')) throw new Error('Troppe richieste');
      const poll = currentRoom.votePoll(_safeStr(d.pollId, 20), socket.id, _safeStr(d.optionId, 4), currentPeer.displayName);
      if (!poll) throw new Error('Sondaggio chiuso o non trovato');
      _pollBroadcast(poll);
      callback({ ok: true });
    } catch (err) { callback({ error: err.message }); }
  });
  socket.on('pollClose', (d = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_inRoom() || !_isPlainObject(d)) throw new Error('Non in stanza');
      if (currentPeer.isGuest) throw new Error('Solo gli organizzatori possono chiudere un sondaggio');
      if (!_checkRl('poll', 'pollClose')) throw new Error('Troppe richieste');
      const poll = currentRoom.closePoll(_safeStr(d.pollId, 20));
      if (!poll) throw new Error('Sondaggio non trovato');
      _pollBroadcast(poll);
      callback({ ok: true });
    } catch (err) { callback({ error: err.message }); }
  });
  socket.on('pollDelete', (d = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_inRoom() || !_isPlainObject(d)) throw new Error('Non in stanza');
      if (currentPeer.isGuest) throw new Error('Solo gli organizzatori possono eliminare un sondaggio');
      if (!_checkRl('poll', 'pollDelete')) throw new Error('Troppe richieste');
      const id = _safeStr(d.pollId, 20);
      const wasQuiz = !!currentRoom.getPoll(id)?.revealed;
      if (!currentRoom.deletePoll(id)) throw new Error('Sondaggio non trovato');
      io.to(currentRoom.id).emit('pollDeleted', { pollId: id });
      if (wasQuiz) io.to(currentRoom.id).emit('quizBoard', currentRoom.quizBoard());
      callback({ ok: true });
    } catch (err) { callback({ error: err.message }); }
  });
  // 1.10.0: quiz → rivela la risposta giusta (chiude anche la votazione) e aggiorna la classifica
  socket.on('pollReveal', (d = {}, callback) => {
    if (typeof callback !== 'function') callback = () => { };
    try {
      if (!_inRoom() || !_isPlainObject(d)) throw new Error('Non in stanza');
      if (currentPeer.isGuest) throw new Error('Solo gli organizzatori possono rivelare la risposta');
      if (!_checkRl('poll', 'pollReveal')) throw new Error('Troppe richieste');
      const poll = currentRoom.revealPoll(_safeStr(d.pollId, 20));
      if (!poll) throw new Error('Quiz non trovato');
      _pollBroadcast(poll);
      io.to(currentRoom.id).emit('quizBoard', currentRoom.quizBoard());
      callback({ ok: true });
    } catch (err) { callback({ error: err.message }); }
  });

  // 1.8.0 — Timer e Domande (server/activities.js)
  activities.bind(io, socket, { inRoom: _inRoom, room: () => currentRoom, peer: () => currentPeer });

  const _chat = chat.bind(io, socket, { inRoom: _inRoom, room: () => currentRoom, peer: () => currentPeer }); // 1.8.2
  // 1.10.0: privati (to), GIF della libreria locale (type 'gif') e file caricati (type 'file')
  socket.on('chatMessage', ({ message, type = 'text', replyTo, to, fileId } = {}, callback) => {
    const cb = typeof callback === 'function' ? callback : () => { };
    if (!_inRoom()) return cb({ error: 'Non in stanza' });
    if (!_checkRl('chat', 'chatMessage')) return cb({ error: 'Stai scrivendo troppo in fretta' });
    let target = null;
    if (to != null && to !== '') {
      target = currentRoom.peers.get(_safeStr(String(to), 40));
      if (!target || target.id === socket.id) return cb({ error: 'Questa persona non è più nella riunione' });
    }
    let text = '', kind = 'text', file = null;
    if (type === 'gif') {
      text = gifs.valid(message);
      if (!text) return cb({ error: 'GIF non trovata' });
      kind = 'gif';
    } else if (type === 'file') {
      const f = roomfiles.get(currentRoom, _safeStr(String(fileId || ''), 20));
      if (!f || f.sent || f.by !== currentRoom.voterKey(socket.id)) return cb({ error: 'File non trovato: caricalo di nuovo' });
      f.sent = true;
      text = f.name; kind = 'file'; file = roomfiles.publicInfo(currentRoom.id, f);
    } else {
      // ⭐ FIX BUG 11+12: niente 'system' finti né oggetti enormi
      text = _safeStr(message, 2000).replace(_BAD_CHARS, '').trim(); // 1.9.0: niente testo girato al contrario / invisibile
      if (!text) return cb({ error: 'Il messaggio è vuoto' });
    }
    const msg = currentRoom.addChatMessage(socket.id, currentPeer.displayName, text, kind);
    if (file) msg.file = file;
    _chat.onMessage(msg, { replyTo, to: target }); // citazione dalla cronologia del server, poi l'invio
    cb({ ok: true, id: msg.id });
  });
  roompass.bindSocket(socket, { io, db, room: () => currentRoom, peer: () => currentPeer, isHost: () => _inRoom() && !currentPeer.isGuest }); // 1.10.0
  mediashare.bindSocket(socket, { io, room: () => currentRoom, peer: () => currentPeer, inRoom: _inRoom, isHost: () => _inRoom() && !currentPeer.isGuest }); // 1.10.0
  callstats.bindSocket(socket, { room: () => currentRoom, peer: () => currentPeer, inRoom: _inRoom }); // 1.10.0
  // 1.10.0: GIF sul proprio riquadro per qualche secondo (reazioni)
  socket.on('gifReaction', ({ gif } = {}) => {
    if (!_inRoom() || !_checkRl('reaction', 'gifReaction')) return;
    const g = gifs.valid(gif);
    if (g) io.to(currentRoom.id).emit('peerGif', { peerId: socket.id, displayName: currentPeer.displayName, gif: g });
  });

  // ── Annotazioni sullo schermo condiviso ───────────────────────────────────
  // Superficie: sid = socket id di chi sta condividendo lo schermo.
  // Permessi: chi presenta + organizzatori; gli ospiti solo se chi presenta
  // (o un organizzatore) ha aperto il disegno a tutti.
  const _ANN_TOOLS = new Set(['pen', 'hl', 'arrow', 'rect', 'ellipse', 'text']);
  const _annSid = (sid) => (typeof sid === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(sid) ? sid : null);
  const _canDraw = (sid) => {
    if (!_inRoom() || !sid) return false;
    const owner = currentRoom.peers.get(sid);
    if (!owner || !owner.isScreenSharing) return false;
    if (sid === socket.id || !currentPeer.isGuest) return true;
    return currentRoom.annOpen.get(sid) === true;
  };
  const _canManage = (sid) => _inRoom() && sid && (sid === socket.id || !currentPeer.isGuest);

  socket.on('annDraw', (st) => {
    if (!_isPlainObject(st) || !_checkRl('wb', 'annDraw')) return;
    const sid = _annSid(st.sid);
    if (!_canDraw(sid)) return;
    if (!_ANN_TOOLS.has(st.tool)) return;
    if (!Array.isArray(st.pts) || !st.pts.length || st.pts.length > 1200) return;
    const pts = [];
    for (const p of st.pts) {
      if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
      pts.push([Math.max(-0.1, Math.min(1.1, +p[0].toFixed(4))), Math.max(-0.1, Math.min(1.1, +p[1].toFixed(4)))]);
    }
    const clean = {
      sid, id: _safeStr(st.id, 24) || crypto.randomBytes(6).toString('hex'),
      tool: st.tool,
      color: /^#[0-9a-f]{6}$/i.test(st.color) ? st.color : '#f0a44b',
      w: Math.max(1, Math.min(60, Number(st.w) || 4)),
      pts, live: st.live === true, append: st.append === true,
      peerId: socket.id, name: currentPeer.displayName,
    };
    if (st.tool === 'text') {
      // testo: un solo punto (angolo in alto a sinistra) + contenuto, max 300 caratteri / 12 righe
      if (typeof st.text !== 'string' || st.text.length > 2000) return;   // niente regex su megabyte
      const text = String(st.text == null ? '' : st.text).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').split('\n').slice(0, 12).join('\n').slice(0, 300).trimEnd();
      if (!text.trim()) return;
      clean.text = text; clean.pts = [pts[0]]; clean.live = false; clean.append = false;
    }
    if (!clean.live) currentRoom.addAnnotation(clean);
    socket.to(currentRoom.id).emit('annDraw', clean);
  });

  socket.on('annPointer', (d) => {
    if (!_isPlainObject(d) || !_checkRl('ptr', 'annPointer')) return;
    const sid = _annSid(d.sid);
    if (!_canDraw(sid)) return;
    const hide = d.hide === true;
    if (!hide && (!Number.isFinite(d.x) || !Number.isFinite(d.y))) return;
    socket.volatile.to(currentRoom.id).emit('annPointer', {
      sid, peerId: socket.id, name: currentPeer.displayName, hide,
      x: hide ? 0 : Math.max(0, Math.min(1, d.x)), y: hide ? 0 : Math.max(0, Math.min(1, d.y)),
      color: /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#f0a44b',
    });
  });

  // gomma: cancella un singolo tratto (il proprio, oppure qualsiasi se si può gestire la superficie)
  socket.on('annErase', (d) => {
    if (!_isPlainObject(d) || !_checkRl('wb', 'annErase')) return;
    const sid = _annSid(d.sid);
    if (!_canDraw(sid)) return;
    const id = _safeStr(d.id, 24); if (!id) return;
    const owner = _safeStr(d.peerId, 40) || socket.id;
    if (owner !== socket.id && !_canManage(sid)) return;
    if (currentRoom.removeAnnotation(sid, id, owner)) {
      // delta, non l'intera superficie: con disegni grandi il re-invio completo a
      // ogni colpo di gomma era un moltiplicatore di banda/memoria
      io.to(currentRoom.id).emit('annErased', { sid, id, peerId: owner });
    }
  });

  socket.on('annUndo', (d) => {
    if (!_isPlainObject(d) || !_checkRl('wb', 'annUndo')) return;
    const sid = _annSid(d.sid);
    if (!_inRoom() || !sid) return;
    const undone = currentRoom.undoAnnotation(sid, socket.id);
    if (undone) io.to(currentRoom.id).emit('annErased', { sid, id: undone.id, peerId: socket.id });
  });

  socket.on('annClear', (d) => {
    if (!_isPlainObject(d) || !_checkRl('wb', 'annClear')) return;
    const sid = _annSid(d.sid);
    if (!_canManage(sid)) return;
    currentRoom.clearAnnotations(sid);
    io.to(currentRoom.id).emit('annSync', { sid, strokes: [], by: currentPeer.displayName });
  });

  socket.on('annSetOpen', (d) => {
    if (!_isPlainObject(d) || !_checkRl('media', 'annSetOpen')) return;
    const sid = _annSid(d.sid);
    if (!sid || !_canManage(sid)) return;
    const open = _safeBool(d.open);
    currentRoom.annOpen.set(sid, open);
    io.to(currentRoom.id).emit('annOpen', { sid, open, by: currentPeer.displayName });
  });

  // ── Disconnect ─────────────────────────────────────────────────────────────
  socket.on('disconnect', async (reason) => {
    if (!currentRoom) return;

    // ⭐ Diagnostica cadute: reason socket.io spiegata + durata + snapshot
    // stats dei transport/producer (packet loss, jitter, relay TURN) PRIMA
    // che removePeer li chiuda. Vedi connlog.js.
    if (currentPeer && !currentRoom.hasInLobby(socket.id)) {
      const durSec = currentPeer.joinedAt ? Math.round((Date.now() - currentPeer.joinedAt) / 1000) : undefined;
      let snap = null;
      try { snap = await Promise.race([currentRoom.peerStatsSnapshot(socket.id), new Promise(r => setTimeout(() => r(null), 800))]); } catch (e) { /* ignore */ }
      connlog.log(currentRoom.id, currentPeer.displayName, 'leave', {
        reason, meaning: connlog.explainReason(reason), durationSec: durSec,
        transports: snap?.transports, producers: snap?.producers,
      });
    }

    // Se era in lobby (mai ammesso come peer)
    if (currentRoom.hasInLobby(socket.id)) {
      currentRoom.removeFromLobby(socket.id);
      currentRoom.admitted.delete(socket.id);
      _lobbyNotifyHosts(currentRoom);
      console.log(`[Meet lobby] socket ${socket.id} uscito dalla lobby di ${currentRoom.id}`);
      if (currentRoom.isFullyEmpty()) {
        console.log(`[Meet room] ${currentRoom.id} vuota (lobby), eliminata`);
        _destroyRoom(currentRoom);
      }
      currentRoom = null; currentPeer = null;
      return;
    }

    // Era peer normale
    const wasHost = currentPeer && !currentPeer.isGuest;
    const peer = currentRoom.removePeer(socket.id);
    currentRoom.admitted.delete(socket.id);
    mediashare.peerLeft(io, currentRoom, socket.id); // 1.10.0
    db.touchRoomLog(currentRoom.logId, currentRoom.peakPeers, currentRoom.seenNames);
    if (peer) socket.to(currentRoom.id).emit('peerLeft', { peerId: socket.id, displayName: peer.displayName });

    // Se era l'ULTIMO host → caccia tutti i guest in lobby
    if (wasHost && !currentRoom.hasHost() && currentRoom.peers.size > 0) {
      const evicted = currentRoom.evictGuestsToLobby();
      console.log(`[Meet lobby] ultimo host uscito da ${currentRoom.id}, ${evicted.length} guest rimessi in lobby`);
      for (const m of evicted) {
        mediashare.peerLeft(io, currentRoom, m.socketId); // 1.10.0
        // Notifica il guest: chiuderà i propri media e mostrerà overlay
        io.to(m.socketId).emit('hostLeft');
        // ⭐ FIX R11: fuori dalla room socket.io → niente più broadcast al guest in lobby
        io.in(m.socketId).socketsLeave(currentRoom.id);
        // E avvisa gli altri peer rimasti che questo è "uscito" (per pulire UI)
        socket.to(currentRoom.id).emit('peerLeft', { peerId: m.socketId, displayName: m.displayName });
      }
    }

    if (currentRoom.isFullyEmpty()) {
      console.log(`[Meet room] ${currentRoom.id} vuota, eliminata`);
      _destroyRoom(currentRoom);
    }
    currentRoom = null; currentPeer = null;
  });
});

// ─── Avvio ────────────────────────────────────────────────────────────────────
(async () => {
  try {
    _envUsers = await syncUsersFromEnv(db);
  } catch (e) { console.error('[users-env] errore:', e.message); }
  if (db.listUsers().length === 0) {
    console.warn('════════════════════════════════════════════════════════════════');
    console.warn('[auth] NESSUN UTENTE nel database: nessuno può accedere.');
    console.warn('       Imposta USERS=nome:password:Nome:admin in .env e riavvia.');
    console.warn('════════════════════════════════════════════════════════════════');
  }
  // ── Gestore errori finale: risposta JSON senza stack trace (es. JSON malformato, CORS rifiutato) ──
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error('[http]', err);
    res.status(status).json({ error: status >= 500 ? 'Errore interno' : (err.message || 'Richiesta non valida') });
  });
  await createWorkers();
  server.listen(config.server.port, () => console.log(`[Meet] Porta ${config.server.port}`));

  // 1.10.0: arresto pulito (docker stop / aggiornamento): prima si avvisano tutti
  // («il server si riavvia, rientri da solo»), poi si esce. I biglietti firmati
  // fanno rientrare gli ospiti senza ripassare dalla sala d'attesa.
  let _stopping = false;
  const _graceful = (sig) => {
    if (_stopping) return; _stopping = true;
    console.log(`[Meet] ${sig}: avviso ${io.engine.clientsCount} connessioni del riavvio ed esco`);
    try { io.emit('serverRestart', { at: Date.now() }); } catch (_) { }
    setTimeout(() => process.exit(0), 1200).unref();
  };
  process.on('SIGTERM', () => _graceful('SIGTERM'));
  process.on('SIGINT', () => _graceful('SIGINT'));

updateCheck.schedule(); // segnalazione aggiornamenti (spenta di default, vedi UPDATE_CHECK)
})();