'use strict';

// ─── Join trace: logging mirato per diagnosticare problemi reali di join ───────
// Ogni tappa del join (prejoin, transport, produce, consume, play) viene loggata in
// console con prefisso [JOIN] E salvata in un ring buffer. Quando un utente ha un
// problema, basta che apra la console e lanci tdJoinReport() per avere tutto lo storico.
window._tdJoinTrace = [];
function _jlog(tag, data) {
  const e = { t: new Date().toISOString().slice(11, 23), tag, ...(data || {}) };
  window._tdJoinTrace.push(e);
  if (window._tdJoinTrace.length > 300) window._tdJoinTrace.shift();
  console.log('[JOIN]', tag, data || '');
}
window.tdJoinReport = function () {
  console.table(window._tdJoinTrace);
  return window._tdJoinTrace;
};

// ─── 1.5.1: diagnostica audio verso il server (log [CONN] evento 'audio') ────
// Cosa succede all'audio nel browser di chi ascolta: prima si vedeva solo nella
// sua console, ora finisce anche in `docker logs tdt-app | grep CONN`.
function _mediaDiag(ev, data) {
  try { if (socket?.connected) socket.emit('clientMedia', { ev, ...(data || {}) }); } catch (_) { }
}

// ─── 1.5.1: id della scheda + biglietto dell'ospite ──────────────────────────
// tdt_tab resta uguale finché la scheda è aperta (anche se la pagina si
// ricarica): il server lo usa per chiudere subito la connessione vecchia della
// stessa scheda dopo una caduta di rete, invece di lasciare un doppione.
// Il biglietto (tdt_admit_<stanza>) lo dà il server all'ospite già entrato:
// ricaricando o dopo una caduta rientra senza ripassare dalla sala d'attesa.
function _tabId() {
  try {
    let t = sessionStorage.getItem('tdt_tab');
    if (!t || !/^[A-Za-z0-9_-]{8,64}$/.test(t)) {
      const rnd = (window.crypto && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : (Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2));
      t = rnd.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
      sessionStorage.setItem('tdt_tab', t);
    }
    return t;
  } catch (_) { return null; }
}
const _ticketKey = () => 'tdt_admit_' + ROOM_ID;

// ─── 1.5.1: rientro automatico dopo una ricarica "di servizio" ───────────────
// (connessione caduta e tornata, organizzatore uscito). Prima di ricaricare si
// salvano nome, microfono/videocamera e dispositivi: al giro dopo si rientra
// senza rifare il prejoin (prima toccava rifarlo, e l'ospite ripassava anche
// dalla sala d'attesa).
function _saveRejoin(why) {
  const dev = (t) => { try { return t && t.readyState === 'live' ? (t.getSettings().deviceId || '') : ''; } catch (_) { return ''; } };
  try {
    sessionStorage.setItem('tdt_rejoin', JSON.stringify({
      roomId: ROOM_ID, ts: Date.now(), why,
      name: DISPLAY_NAME,
      mic: !micMuted, cam: !camOff,
      audioId: dev(window._localMicTrack || localMicTrack) || window._tdmeetSelectedAudio || '',
      videoId: dev(window._localCamTrack || localCamTrack) || window._tdmeetSelectedVideo || '',
      speakerId: window._tdmeetSpeakerId || '',
      ss: !!window._tdSecondScreen, // 1.8.0: si rientra come secondo schermo
    }));
  } catch (_) { }
}
function _takeRejoin() {
  let rj = null;
  try { rj = JSON.parse(sessionStorage.getItem('tdt_rejoin') || 'null'); sessionStorage.removeItem('tdt_rejoin'); } catch (_) { }
  if (!rj || rj.roomId !== ROOM_ID || !rj.ts || Date.now() - rj.ts > 120000) return null;
  return rj;
}

// ─── Parametri URL ────────────────────────────────────────────────────────────
const params = new URLSearchParams(window.location.search);
const ROOM_ID = window.location.pathname.split('/').pop();
let DISPLAY_NAME_DEFAULT = localStorage.getItem('vc_displayName') || params.get('name') || '';

// ─── Stato globale ────────────────────────────────────────────────────────────
let device, socket, sendTransport, recvTransport;
let DISPLAY_NAME = DISPLAY_NAME_DEFAULT || 'Anonimo';

const producers = new Map();
const consumers = new Map();
// sorgenti statistiche per il monitor di rete (netmon.js)
window._tdNetSources = () => (sendTransport || recvTransport) ? { sendTransport, recvTransport, producers, consumers, peerName: (id) => peers.get(id)?.displayName } : null;
const peers = new Map();
// ⭐ FIX entrata-muto: stato mic/cam a scope modulo, condiviso tra init (prejoin)
// e i toggle in bindControls. Prima bindControls li ridichiarava a false → entrando
// muti il primo click sul mic/camera invertiva lo stato sbagliato (due click per smutare).
let micMuted = false;
let camOff = false;
const peerTiles = new Map();
window._tdPeers = peers;                       // 1.8.0: hands.js (nomi nella coda delle mani)
window._tdDisplayName = () => DISPLAY_NAME;
// 1.5.8: partecipanti usciti mentre si entrava (vedi joinRoom): non vanno
// ricreati dall'elenco "chi c'è già" arrivato prima della loro uscita
const _gonePeers = new Set();
const peerStreams = new Map();

let audioContext;
const speakingStates = new Map();
const speakingTimers = new Map();
// Esponi speakingStates globalmente per ParticipantList
window._speakingStates = speakingStates;
// ⭐ 1.6.0: quanto resta acceso il bordo di chi parla dopo l'ultima parola
const SPEAK_HOLD_MS = 1200;
const _lastSpeakAt = new Map();

let callStartTime = Date.now();
let timerInterval;
let unreadCount = 0;
let chatOpen = false;

let rawCamStream = null;

let recorder = null;
Object.defineProperty(window, 'recorder', { get: () => recorder }); // devices.js aggiorna il mix audio dopo un cambio mic
let isRecording = false;

let localMicTrack, localCamTrack;
// Esposti globalmente per DeviceSelector
Object.defineProperty(window, '_localMicTrack', { get: () => localMicTrack, set: v => localMicTrack = v });
Object.defineProperty(window, '_localCamTrack', { get: () => localCamTrack, set: v => localCamTrack = v });

// Moduli aggiuntivi
let sounds = null;
Object.defineProperty(window, 'sounds', { get: () => sounds }); // ptt.js rispetta il mute dei suoni
let participantList = null;
let prejoin = null;
let deviceSelector = null;
let annotator = null; // disegno sullo schermo condiviso (annotate.js)
let faceEffects = null;
// Getter live per accesso cross-file (es. devices.js controlla se un effetto è attivo)
Object.defineProperty(window, 'faceEffects', { get: () => faceEffects, configurable: true });
let _currentFaceEffectId = null; // Track effetto viso attivo per save/restore
let _currentStyle = null; // Color style attivo (indipendente dall'effetto viso)
let pinnedPeerId = null;  // null = auto-layout

// ─── Init ─────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', async () => {
  // Verifica auth — redirect al login se token mancante, SALVO guest token valido
  const _token = localStorage.getItem('tdmeet_token');
  let _guestToken = sessionStorage.getItem('tdmeet_guest_token');
  // ⭐ 1.5.2: un vecchio link ospite aperto in questa scheda non deve vincere sul
  // login dell'organizzatore (prima: entrava come ospite, o veniva sloggato se
  // il token ospite era di un'altra stanza)
  if (_token && _guestToken) {
    let gRoom = null;
    try { gRoom = JSON.parse(atob(_guestToken.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))).roomId; } catch (_) { }
    if (gRoom !== ROOM_ID) { sessionStorage.removeItem('tdmeet_guest_token'); _guestToken = null; }
  }

  if (!_token && !_guestToken) {
    // Conserva la destinazione (es. /room/ABCD123) per il post-login
    const next = encodeURIComponent(window.location.pathname);
    window.location.href = '/?next=' + next;
    return;
  }
  // Guest: nascondi link invito subito e dopo render
  if (_guestToken) {
    const _hl = () => { const el = document.getElementById('btnCopyLink'); if (el) el.style.display = 'none'; };
    _hl(); setTimeout(_hl, 300); setTimeout(_hl, 1500);
  }

  if (_token) {
    try {
      const _r = await fetch('/api/auth/verify', { headers: { 'x-auth-token': _token } });
      if (_r.status === 401) {
        localStorage.removeItem('tdmeet_token');
        if (!_guestToken) {
          const next = encodeURIComponent(window.location.pathname);
          window.location.href = '/?next=' + next;
          return;
        }
      }
      if (_r.ok) { const _u = await _r.json(); if (!DISPLAY_NAME_DEFAULT && _u.displayName) { DISPLAY_NAME_DEFAULT = _u.displayName; localStorage.setItem('vc_displayName', _u.displayName); } }
    } catch { /* errore di rete, continua comunque */ }
  }

  sounds = new SoundManager();
  deviceSelector = new DeviceSelector();
  window._deviceSelector = deviceSelector;
  participantList = new ParticipantList();
  prejoin = new PreJoin();

  document.getElementById('roomIdDisplay').textContent = ROOM_ID;
  document.title = `${ROOM_ID} · ${window.__BRAND?.branding?.platformName || document.title.split('·').pop().trim()}`;

  startClock();
  bindControls();
  updateSoundIcon();

  // Mostra loading, poi pre-join gestirà il resto
  document.getElementById('loadingScreen').classList.remove('hidden');

  try {
    // ── 1. Pre-join screen ────────────────────────────────────────────────────
    // Utenti registrati che arrivano dalla home con i dispositivi già
    // controllati: si entra direttamente, senza ripetere il prejoin.
    let pjResult = null;
    // Rientro dopo una caduta di rete / organizzatore uscito: niente prejoin
    // (vale anche per gli ospiti; se i dispositivi non partono → prejoin normale)
    const _rj = _takeRejoin();
    if (_rj) {
      setLoading('Rientro nella riunione…');
      pjResult = (_rj.ss && window.TdtOrg) ? window.TdtOrg.ssResult(_rj.name || DISPLAY_NAME_DEFAULT) : await prejoin.quick(ROOM_ID, _rj.name || DISPLAY_NAME_DEFAULT, _rj); // 1.8.0: secondo schermo
      _jlog('rejoin', { why: _rj.why, ok: !!pjResult });
    }
    if (!pjResult && !_guestToken) {
      let pref = null;
      try { pref = JSON.parse(sessionStorage.getItem('tdt_home_pref') || 'null'); } catch (_) { }
      if (pref && pref.secondScreen === true && pref.roomId === ROOM_ID && window.TdtOrg) { // 1.8.3: dalla home come secondo schermo (niente dispositivi)
        sessionStorage.removeItem('tdt_home_pref');
        pjResult = window.TdtOrg.ssResult(pref.name || DISPLAY_NAME_DEFAULT || 'Anonimo');
      } else if (pref && pref.checked && pref.roomId === ROOM_ID) {
        sessionStorage.removeItem('tdt_home_pref');
        setLoading('Preparo microfono e videocamera…');
        pjResult = await prejoin.quick(ROOM_ID, pref.name || DISPLAY_NAME_DEFAULT, pref);
      }
    }
    if (!pjResult) pjResult = await prejoin.show(ROOM_ID, DISPLAY_NAME_DEFAULT);
    DISPLAY_NAME = pjResult.displayName;
    window._tdSecondScreen = !!pjResult.secondScreen; // 1.8.0 (org.js)

    // Usa lo stream dalla pre-join (già acquisito, non riacquistare)
    rawCamStream = pjResult.stream;
    localMicTrack = rawCamStream?.getAudioTracks()[0] || null;
    localCamTrack = rawCamStream?.getVideoTracks()[0] || null;

    // FIX: esponi i track e gli ID device scelti per gli altri moduli (devices.js, fallback produceAudio)
    window._localMicTrack = localMicTrack;
    window._localCamTrack = localCamTrack;
    window._tdmeetSelectedAudio = pjResult.audioDeviceId || null;
    window._tdmeetSelectedVideo = pjResult.videoDeviceId || null;
    // ⭐ risoluzione con cui la camera è partita: è quella a cui tornare dopo
    // effetti e sfondi (prima si ripiegava su 1280×720, o peggio sul default
    // del browser, e il video restava più sgranato di come era partito)
    try {
      const s0 = localCamTrack?.getSettings?.() || {};
      if (s0.width) window._camPreferred = { width: s0.width, height: s0.height, deviceId: s0.deviceId, frameRate: s0.frameRate };
    } catch (_) { }

    // ⭐ Speaker scelto nel prejoin → applica a tutti gli audio remoti che verranno creati
    if (pjResult.speakerDeviceId) {
      window._tdmeetSpeakerId = pjResult.speakerDeviceId;
    }

    // ⭐ Hot-plug device: se l'utente collega/scollega cuffie/mic in corsa, aggiorna automaticamente
    setupDeviceChangeWatcher();

    // Sanity check: se il prejoin ha restituito uno stream senza audio track,
    // avvisa l'utente (succede se l'utente ha negato il permesso al microfono)
    if (!localMicTrack && !pjResult.micMuted) {
      console.warn('[init] prejoin senza audio track — produceAudio userà fallback getUserMedia');
    }

    // Sincronizza stato mute/cam dalla pre-join (variabili a scope modulo)
    micMuted = pjResult.micMuted;
    camOff = pjResult.camOff;
    _jlog('prejoin', {
      micMuted, camOff,
      hasAudioTrack: !!localMicTrack,
      hasVideoTrack: !!localCamTrack,
      micLabel: localMicTrack?.label || null,
    });

    // Mostra loading
    document.getElementById('loadingScreen').classList.remove('hidden');
    setLoading('Connessione al server...');

    // ── 2. Socket + Join ──────────────────────────────────────────────────────
    await initSocket();
    setLoading('Configurazione media...');
    annotator = new Annotator(socket);
    window._annotator = annotator;

    // FIX: cattura il risultato di joinRoom (prima non veniva salvato → res undefined)
    const joinRes = await joinRoom(micMuted, camOff);
    if (joinRes && joinRes.error === 'NAME_TAKEN') return; // 1.9.0: si ricarica e torna al pre-ingresso

    // ── LOBBY: server ha risposto "waitingForHost" ────────────────────────────
    // Il guest è in lobby server-side. Niente transport/producer creati.
    // Mostra overlay e ascolta hostAvailable per riemettere joinRoom.
    if (joinRes && joinRes.waitingForHost) {
      hideLoading();
      showGuestWaitOverlay(joinRes.waitingForAdmit ? 'admit' : 'host');
      socket.on('lobbyWaitAdmit', () => setGuestWaitMode('admit'));

      // Ascolta evento server "host arrivato": completa il join
      const onHostAvailable = async () => {
        console.log('[lobby] host arrivato, completo il join');
        try {
          hideGuestWaitOverlay();
          setLoading('Ingresso in stanza...');
          document.getElementById('loadingScreen').classList.remove('hidden');
          const res2 = await joinRoom(micMuted, camOff);
          if (res2 && res2.error === 'NAME_TAKEN') return; // 1.9.0: torna al pre-ingresso
          if (res2 && res2.error) throw new Error(res2.error);
          if (res2 && res2.waitingForHost) {
            // l'host è uscito subito: torna in attesa e riarma l'ascolto
            hideLoading(); showGuestWaitOverlay(res2.waitingForAdmit ? 'admit' : 'host');
            socket.once('hostAvailable', onHostAvailable);
            return;
          }
          if (micMuted) startMuteWarningDetection();
          if (micMuted) {
            document.getElementById('btnMic').classList.add('off');
            document.querySelector('#btnMic .icon-on').classList.add('hidden');
            document.querySelector('#btnMic .icon-off').classList.remove('hidden');
            setTileMuted('local', true);
          }
          if (camOff) {
            document.getElementById('btnCamera').classList.add('off');
            document.querySelector('#btnCamera .icon-on').classList.add('hidden');
            document.querySelector('#btnCamera .icon-off').classList.remove('hidden');
          }
          startCallTimer(); startMicHealthWatchdog();
          hideLoading();
          setTimeout(() => startTour(false), 900);
          deviceSelector?.init(producers, rawCamStream);
          window.TdtOrg?.afterJoin?.();
          showToast?.('✅ L\'host è entrato. Buona riunione!', 4000);
        } catch (e) {
          console.error('[lobby join retry]', e);
          setLoading('Errore: ' + e.message);
        }
      };
      socket.once('hostAvailable', onHostAvailable);

      // Ritorna senza fare il setup mediasoup (lo fa hostAvailable)
      return;
    }

    // Aggiorna UI pulsanti se mic/cam già spenti dalla pre-join
    if (micMuted) {
      document.getElementById('btnMic').classList.add('off');
      document.querySelector('#btnMic .icon-on').classList.add('hidden');
      document.querySelector('#btnMic .icon-off').classList.remove('hidden');
      setTileMuted('local', true);
    }
    if (camOff) {
      document.getElementById('btnCamera').classList.add('off');
      document.querySelector('#btnCamera .icon-on').classList.add('hidden');
      document.querySelector('#btnCamera .icon-off').classList.remove('hidden');
    }

    // ⭐ Se l'utente è entrato già muto, avvia la detection "stai parlando ma sei muto"
    if (micMuted) startMuteWarningDetection();

    startCallTimer(); startMicHealthWatchdog();
    hideLoading();
    setTimeout(() => startTour(false), 900);

    // Inizializza device selector con riferimenti a producers e stream
    deviceSelector?.init(producers, rawCamStream);
    window.TdtOrg?.afterJoin?.();

  } catch (err) {
    console.error('[init]', err);
    setLoading('Errore: ' + err.message);
  }
});

// ⭐ 1.5.2: ricarica "di servizio" (riconnessione, organizzatore uscito). Se si
// sta registrando, prima SALVA il file: prima il reload faceva scattare la
// conferma del browser e la registrazione andava persa in ogni caso.
async function _reloadForRejoin(before) {
  if (isRecording) {
    try { await stopRecording(); } catch (_) { }
    await new Promise(r => setTimeout(r, 800));
  }
  _leaving = true; // niente conferma "stai registrando", niente banner "riprovo"
  try { before?.(); } catch (_) { }
  setTimeout(() => location.reload(), 1200);
}

// ─── 1.5.4: casse (uscita audio) silenziabili a parte ─────────────────────────
// Silenzia SOLO quello che arriva dagli altri (voci e audio dello schermo
// condiviso). Microfono, registrazione e suoni di notifica non cambiano.
let _spkMuted = false;
window._tdIsSpkMuted = () => _spkMuted;
function _setSpkMuted(v) {
  _spkMuted = !!v;
  if (window._tdmeetPeerAudios) for (const [, a] of window._tdmeetPeerAudios) { if (a) a.muted = _spkMuted; }
  const b = document.getElementById('btnSpeaker');
  if (b) {
    b.classList.toggle('off', _spkMuted);
    b.querySelector('.icon-on')?.classList.toggle('hidden', _spkMuted);
    b.querySelector('.icon-off')?.classList.toggle('hidden', !_spkMuted);
  }
  _jlog('speaker', { muted: _spkMuted });
}
window._tdSetSpkMuted = _setSpkMuted;

// Ricollega l'audio degli altri all'uscita giusta e fa ripartire chi si è
// fermato: serve quando cambiano i dispositivi (cuffie Bluetooth che passano
// in modalità telefono, cuffie staccate/ricollegate, uscita sparita).
async function _reapplyRemoteAudio() {
  if (!window._tdmeetPeerAudios) return;
  for (const [, a] of window._tdmeetPeerAudios) {
    if (!a || !a.srcObject) continue;
    try { await window._tdmeetApplySink?.(a); } catch (_) { }
    a.muted = _spkMuted;
    if (a.paused) a.play().catch(() => { });
  }
}
window._tdReapplyRemoteAudio = _reapplyRemoteAudio;

// Ricollegamento "forte": nuovi elementi <audio> sugli stessi flussi. È il
// pulsante "Non senti niente? Ricollega l'audio" del popup uscita: serve quando
// il browser ha perso la sua uscita (es. cuffie Bluetooth passate in modalità
// telefono mentre suonava altro) e l'audio arriva ma non esce dalle casse.
function _reattachRemoteAudio() {
  if (!window._tdmeetPeerAudios) return 0;
  let n = 0;
  for (const [key, old] of [...window._tdmeetPeerAudios]) {
    const st = old?.srcObject; if (!st) continue;
    const a = new Audio();
    a.srcObject = st; a.autoplay = true; a.playsInline = true;
    a.style.cssText = 'position:absolute;width:0;height:0;opacity:0;pointer-events:none;';
    a.dataset.peerId = key; a.dataset.tdmeetRemote = '1'; a.muted = _spkMuted;
    document.body.appendChild(a);
    window._tdmeetPeerAudios.set(key, a);
    window.TdtRoom110?.apply(key, a); // 1.10.0: il volume scelto resta
    try { old.pause(); old.srcObject = null; old.remove(); } catch (_) { }
    Promise.resolve(window._tdmeetApplySink?.(a)).finally(() => a.play().catch(() => showAudioUnblockBanner()));
    n++;
  }
  recorder?.refreshAudio?.();
  _jlog('audio ricollegato', { n });
  return n;
}
window._tdReattachRemoteAudio = _reattachRemoteAudio;

// ─── Guest wait overlay ───────────────────────────────────────────────────────
function showGuestWaitOverlay(mode = 'host') {
  if (document.getElementById('guestWaitOverlay')) { setGuestWaitMode(mode); return; }
  // Crea overlay bloccante sopra tutta la UI
  const overlay = document.createElement('div');
  overlay.id = 'guestWaitOverlay';
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:9999',
    'background:color-mix(in srgb, var(--bg, #121318) 94%, transparent)',
    'backdrop-filter:blur(10px)',
    '-webkit-backdrop-filter:blur(10px)',
    'display:flex',
    'flex-direction:column',
    'align-items:center',
    'justify-content:center',
    'gap:20px',
    'color:var(--paper, #fff)',
    'font-family:inherit',
    'padding:24px',
    'text-align:center',
  ].join(';');

  overlay.innerHTML = `
    <style>
      @keyframes _gwSpin { to { transform: rotate(360deg); } }
      #guestWaitOverlay > canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
      #guestWaitOverlay .gw-card {
        position: relative; z-index: 1;
        display: flex; flex-direction: column; align-items: center; gap: 14px;
        background: var(--ink-2, #1a1d25); color: var(--paper, #ece7dc);
        border: 1px solid var(--hair-2, rgba(255,255,255,.14)); border-radius: 22px;
        padding: 30px 32px 26px; max-width: 380px; width: 100%;
        box-shadow: var(--shadow-2, 0 24px 60px -20px rgba(0,0,0,.75));
      }
      #guestWaitOverlay .gw-spinner {
        width: 52px; height: 52px;
        border: 3px solid var(--hair-2, rgba(255,255,255,0.12));
        border-top-color: var(--accent, #e8913a);
        border-radius: 50%;
        animation: _gwSpin 1s linear infinite;
        flex-shrink: 0; margin-bottom: 4px;
      }
      #guestWaitOverlay .gw-title {
        font-family: var(--font-display, inherit); font-size: 21px; font-weight: 600; letter-spacing: -0.2px;
      }
      #guestWaitOverlay .gw-sub {
        font-size: 14px; color: var(--paper-2, rgba(255,255,255,0.6));
        max-width: 300px; line-height: 1.5;
      }
      #guestWaitOverlay .gw-leave {
        margin-top: 8px;
        padding: 10px 22px;
        background: transparent;
        border: 1px solid var(--hair-2, rgba(255,255,255,0.15));
        border-radius: 999px;
        color: var(--paper-2, rgba(255,255,255,0.7));
        font: inherit; font-size: 13.5px; font-weight: 600;
        cursor: pointer;
        transition: background 0.2s, color .2s;
      }
      #guestWaitOverlay .gw-leave:hover { background: var(--hair, rgba(255,255,255,0.08)); color: var(--paper, #fff); }
    </style>
    <canvas class="bg-shapes-local" aria-hidden="true"></canvas>
    <div class="gw-card">
      <div class="gw-spinner"></div>
      <div class="gw-title" id="gwTitle">Aspettiamo l'organizzatore</div>
      <div class="gw-sub" id="gwSub">Entrerai automaticamente appena si collega. Non serve ricaricare la pagina.</div>
      <button class="gw-leave" id="gwBtnLeave">Abbandona</button>
    </div>
  `;

  document.body.appendChild(overlay);
  try { window.TdtShapes?.mount(overlay.querySelector('canvas'), 'wait'); } catch (_) { }
  setGuestWaitMode(mode);

  // Pulsante abbandona nell'overlay
  document.getElementById('gwBtnLeave').addEventListener('click', () => {
    rawCamStream?.getTracks().forEach(t => t.stop());
    socket?.disconnect();
    window.location.href = '/';
  });

  // Niente polling: l'overlay viene rimosso da hideGuestWaitOverlay()
  // chiamato esplicitamente dall'handler 'hostAvailable' o da hostLeft → reload.
}

// 'host' = nessun organizzatore collegato · 'admit' = sala d'attesa, serve l'ok dell'organizzatore
function setGuestWaitMode(mode) {
  const t = document.getElementById('gwTitle'), su = document.getElementById('gwSub');
  if (!t || !su) return;
  const T = (x) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(x) : x;
  if (mode === 'admit') {
    t.textContent = T('Sei in sala d\'attesa');
    su.textContent = T('L\'organizzatore ha ricevuto la tua richiesta: entrerai appena ti fa passare. Non serve ricaricare la pagina.');
  } else {
    t.textContent = T('Aspettiamo l\'organizzatore');
    su.textContent = T('Entrerai automaticamente appena si collega. Non serve ricaricare la pagina.');
  }
  window.TdtOrg?.onWait?.(mode); // 1.8.0: posto in coda e messaggio dell'organizzatore
}

// Schermata finale per chi non viene fatto entrare o viene rimosso
function showGuestStopScreen(title, sub) {
  _leaving = true;
  try { rawCamStream?.getTracks().forEach(t => t.stop()); } catch { }
  try { socket?.disconnect(); } catch { }
  hideLoading();
  const T = (x) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(x) : x;
  document.getElementById('guestWaitOverlay')?.remove();
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;inset:0;z-index:99999;background:var(--bg,#121318);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:var(--text,#fff);font-family:inherit;text-align:center;padding:24px;';
  el.innerHTML = `<div style="font-size:44px">🚪</div><div style="font-size:21px;font-weight:700"></div><div style="font-size:14px;opacity:.65;max-width:320px;line-height:1.5"></div><button class="gw-leave" style="margin-top:14px;padding:10px 20px;border-radius:999px;border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;cursor:pointer"></button>`;
  el.children[1].textContent = T(title); el.children[2].textContent = T(sub); el.children[3].textContent = T('Chiudi');
  el.children[3].addEventListener('click', () => { window.location.href = _isGuestUser() ? _byeDestination() : '/home'; });
  document.body.appendChild(el);
}

function hideGuestWaitOverlay() {
  const overlay = document.getElementById('guestWaitOverlay');
  if (!overlay) return;
  overlay.style.transition = 'opacity 0.4s';
  overlay.style.opacity = '0';
  setTimeout(() => overlay.remove(), 420);
}

// ─── UI helpers ───────────────────────────────────────────────────────────────
function setLoading(t) { document.getElementById('loadingText').textContent = t; }
function hideLoading() { document.getElementById('loadingScreen').classList.add('hidden'); }

function startClock() {
  const el = document.getElementById('clock');
  const tick = () => el.textContent = new Date().toLocaleTimeString(I18n.locale, { hour: '2-digit', minute: '2-digit' });
  tick(); setInterval(tick, 30000);
}
function startCallTimer() {
  callStartTime = Date.now();
  const el = document.getElementById('callTimer');
  timerInterval = setInterval(() => {
    const s = Math.floor((Date.now() - callStartTime) / 1000);
    el.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }, 1000);
}
function updatePeerCount() {
  const n = peers.size + 1;
  document.getElementById('peerCount').textContent = n === 1 ? '1 partecipante' : `${n} partecipanti`;
}
function refreshParticipants() {
  participantList.refresh(peers, DISPLAY_NAME, 'local', speakingStates);
}
function showToast(msg, duration = 3500) {
  const c = document.getElementById('toastContainer');
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg; c.appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, duration);
}
function updateSoundIcon() {
  document.getElementById('soundOnIcon').classList.toggle('hidden', sounds.muted);
  document.getElementById('soundOffIcon').classList.toggle('hidden', !sounds.muted);
}

// ─── Video Tile ───────────────────────────────────────────────────────────────
// 1.8.0: solo lettere e cifre — «Giuseppe (Sciarra)» → GS, non «G(»
function getInitialsPlain(n) { return String(n || '').split(/\s+/).map(w => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).slice(0, 2).map(w => Array.from(w)[0]).join('').toUpperCase() || '?'; }
function getInitials(n) { return escapeHtml(getInitialsPlain(n)); }
function getAvatarColor(id) {
  const cols = ['#1a73e8', '#34a853', '#9c27b0', '#ff5722', '#00bcd4', '#e91e63', '#ff9800', '#607d8b'];
  let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % cols.length;
  return cols[Math.abs(h)];
}

/** Marca il riquadro quando il video è verticale (telefono in portrait):
 *  senza questo il ritaglio "cover" mostrava solo una fetta della persona. */
function _watchAspect(videoEl, tile) {
  if (!videoEl || !tile) return;
  if (videoEl._tdAspectWatched) { videoEl._tdAspectWatched(); return; }
  const update = () => {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return;
    tile.classList.toggle('is-portrait', videoEl.videoHeight > videoEl.videoWidth * 1.05);
  };
  videoEl._tdAspectWatched = update;
  videoEl.addEventListener('resize', update);
  videoEl.addEventListener('loadedmetadata', update);
  update();
  setTimeout(update, 800);
}

function createTile(peerId, displayName, isLocal = false) {
  // ⭐ 1.5.8: un partecipante annunciato due volte (arrivo + elenco del join)
  // creava due riquadri; il primo restava orfano per sempre (doppione)
  const _existing = peerTiles.get(peerId);
  if (_existing && _existing.isConnected) return _existing;
  // ⭐ FIX R11 (XSS): il nome arriva da QUALSIASI partecipante (anche guest) e
  // finiva crudo in innerHTML → un nome tipo <img onerror=...> eseguiva JS nel
  // browser dell'host (con accesso al token in localStorage).
  const safeName = escapeHtml(displayName);
  const tile = document.createElement('div');
  tile.className = 'video-tile' + (isLocal ? ' local' : '');
  tile.dataset.peerId = peerId;
  tile.innerHTML = `
    <video id="video-${peerId}" autoplay playsinline muted></video>
    <div class="avatar" id="avatar-${peerId}">
      <div class="avatar-circle" id="avatarCircle-${peerId}" style="background:${getAvatarColor(peerId)}">${getInitials(displayName)}</div>
      <span class="avatar-name">${safeName}</span>
    </div>
    <span class="tile-name-always" translate="no">${safeName}</span>
    <div class="tile-mute-badge" id="muteBadge-${peerId}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="1" y1="1" x2="23" y2="23"/>
        <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/>
        <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/>
        <line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>
      </svg>
    </div>
    ${isLocal ? `<button type="button" class="tile-fx-btn" data-tip="Sfondi ed effetti" aria-label="Sfondi ed effetti"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.7 4.6L18 9l-4.3 1.4L12 15l-1.7-4.6L6 9l4.3-1.4z"/><path d="M18 14l.9 2.3L21 17l-2.1.7L18 20l-.9-2.3L15 17l2.1-.7z"/></svg></button>` : ''}
    <div class="tile-hand-badge" id="handBadge-${peerId}">✋</div>
    <div class="tile-netq" id="netq-${peerId}" ${isLocal ? 'data-level="3"' : ''} title="Qualità connessione — passa sopra per le statistiche"><i></i><i></i><i></i></div>
    <div class="speaking-eq" id="speakEq-${peerId}"><div class="eq-up"></div><div class="eq-down"></div></div>
    ${isLocal ? '' : `<button class="tile-rotate-btn" id="rotBtn-${peerId}" title="Ruota video (utile se il guest mobile è capovolto)">↻</button>`}`;
  peerTiles.set(peerId, tile);
  window.TdtTiles183?.tile(tile, peerId); // 1.8.3: indicatore voce e colore dell'avatar
  window.TdtTileMenu?.tile(tile, peerId); // 1.8.3: menu ⋮ sul riquadro
  tile.querySelector('.tile-fx-btn')?.addEventListener('click', (e) => { e.stopPropagation(); toggleFxPanel('bg'); });
  document.getElementById('videoGrid').appendChild(tile);
  _watchAspect(tile.querySelector('video'), tile);

  // ⭐ Bottone rotazione manuale: cicla 0° → 90° → 180° → 270° → mirror → 0°
  if (!isLocal) {
    const rotBtn = tile.querySelector('.tile-rotate-btn');
    rotBtn?.addEventListener('click', (e) => { e.stopPropagation(); cycleVideoRotation(peerId); });
  }

  // Riapplica eventuale rotazione salvata (per session) o ricevuta
  const savedRot = window._videoRotations?.get(peerId);
  if (savedRot != null) applyVideoRotation(peerId, savedRot);

  updateGridLayout();
  tile.classList.add('tile-entering');
  setTimeout(() => tile.classList.remove('tile-entering'), 300);
  return tile;
}

function removeTile(peerId) {
  const t = peerTiles.get(peerId); if (!t) return;
  t.style.animation = 'tile-enter 0.2s ease reverse forwards';
  setTimeout(() => { t.remove(); peerTiles.delete(peerId); updateGridLayout(); }, 200);
}
function updateGridLayout() {
  const g = document.getElementById('videoGrid');
  // ⭐ Pin legacy disabilitato: niente più layout a colonna che si sovrapponeva
  g.dataset.pinned = 'false';
  g.querySelectorAll('.video-tile').forEach(t => t.classList.remove('pinned-main', 'pinned-self'));

  // ⭐ 1.8.0: pannello Vista (layout.js) — nasconde/sposta riquadri e sceglie la vista
  window.TdtLayout?.before(g);

  // applySpotlight ripulisce PRIMA gli strip (rimuove .spotlight-strip e li riporta
  // nella griglia), poi decide spotlight vs griglia. In spotlight setta lui data-count.
  applySpotlight();

  // ⭐ FIX conteggio: in vista griglia calcolo data-count QUI, DOPO applySpotlight,
  // quando i tile sono già stati ripuliti dalla classe spotlight-strip. Prima lo
  // calcolavo all'inizio, ma uscendo dallo spotlight i tile avevano ancora .spotlight-strip
  // → contava 1 invece di 2 → CSS metteva 1 colonna → tile impilati.
  if (g.dataset.spotlight !== 'true') {
    g.dataset.count = Math.min(g.querySelectorAll('.video-tile:not(.spotlight-strip):not(.lv-out)').length, 20);
    // click su un tile → vista relatore con quel peer grande (il "tieni grande" di Meet)
    g.querySelectorAll('.video-tile').forEach(t => {
      t.onclick = () => window.togglePin(t.dataset.peerId);
    });
  }

  // riflette lo stato reale (auto o forzato) sul bottone Layout
  const _bl = document.getElementById('btnLayout');
  if (_bl) _bl.classList.toggle('active', g.dataset.spotlight === 'true');

  fitGridToViewport(); // riquadri dimensionati sullo spazio reale
  scheduleLayerUpdate(); // ⭐ ROUND 5: ricalcola i preferred layers dopo ogni cambio layout
  window.TdtLayout?.after(g);
}

/* ── Vista griglia: i riquadri si adattano allo spazio disponibile ─────────
   Il CSS da solo non ci riesce: con righe "auto" i riquadri 16:9 prendono
   l'altezza dalla larghezza e, su una finestra bassa, l'ultima fila finiva
   tagliata sotto la barra. Qui si calcola per ogni numero di colonne quanto
   può essere grande un riquadro 16:9 senza uscire né in larghezza né in
   altezza, e si sceglie la combinazione con i riquadri più grandi. Tutti i
   riquadri hanno la stessa misura, l'ultima fila incompleta resta centrata,
   il nome in basso resta sempre visibile. */
const _FIT_RATIO = 16 / 9;
let _fitRaf = 0;

function _clearGridFit(g) {
  if (!g || !g.dataset.fitted) return;
  ['display', 'flex-wrap', 'justify-content', 'align-content', 'align-items', 'grid-template-columns', 'grid-auto-rows'].forEach(p => g.style.removeProperty(p));
  g.querySelectorAll('.video-tile[data-fit]').forEach(t => {
    t.style.removeProperty('width'); t.style.removeProperty('height');
    t.style.removeProperty('max-width'); t.style.removeProperty('max-height');
    t.style.removeProperty('flex'); t.style.removeProperty('aspect-ratio');
    delete t.dataset.fit;
  });
  delete g.dataset.fitted;
}

// ⭐ 1.6.0 — fila delle persone sopra la presentazione. Riquadri 16:9 larghi
// quanto basta a starci tutti; con poche persone non superano ~1/4 dell'altezza,
// con tante si rimpiccioliscono fino a una misura minima e poi la fila scorre.
function _fitScreenStrip(g) {
  const col = g.querySelector('.spotlight-col');
  if (!col) return;
  const tiles = [...col.querySelectorAll(':scope > .video-tile')];
  if (!tiles.length) return;
  const phone = window.innerWidth <= 640;
  const gap = phone ? 6 : 8;
  const W = col.clientWidth || g.clientWidth;
  const H = g.clientHeight;
  const maxH = Math.max(phone ? 64 : 84, Math.min(H * (phone ? .18 : .26), phone ? 110 : 230));
  const minW = phone ? 104 : 120;
  let w = Math.floor((W - gap * (tiles.length - 1)) / tiles.length);
  let h = Math.floor(w * 9 / 16);
  if (h > maxH) { h = Math.floor(maxH); w = Math.floor(h * 16 / 9); }
  if (w < minW) { w = minW; h = Math.floor(w * 9 / 16); }
  tiles.forEach(t => {
    t.style.setProperty('width', w + 'px', 'important');
    t.style.setProperty('height', h + 'px', 'important');
    t.style.setProperty('flex', `0 0 ${w}px`, 'important');
    t.dataset.stripFit = '1';
  });
  // altezza dal contenuto: se la fila scorre, la barra di scorrimento si
  // aggiunge sotto invece di tagliare i riquadri
  col.style.setProperty('height', 'auto', 'important');
  col.style.setProperty('gap', gap + 'px', 'important');
  // l'iniziale (chi ha la camera spenta) in proporzione al riquadro
  // fila bassa: nome più piccolo e iniziale più in alto, così non si coprono
  const xs = h < 90;
  col.dataset.size = xs ? 'xs' : '';
  col.style.setProperty('--strip-av', Math.round(Math.min(h * (xs ? .42 : .5), 64)) + 'px');
  // rotellina del mouse: la fila scorre di lato
  if (!col._stripWheel) {
    col._stripWheel = true;
    col.addEventListener('wheel', (e) => {
      if (col.scrollWidth <= col.clientWidth + 1 || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      col.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
  }
}
function _clearStripFit(g) {
  g.querySelectorAll('.video-tile[data-strip-fit]').forEach(t => {
    t.style.removeProperty('width'); t.style.removeProperty('height'); t.style.removeProperty('flex');
    delete t.dataset.stripFit;
  });
  const col = g.querySelector('.spotlight-col');
  if (col) { col.style.removeProperty('height'); col.style.removeProperty('gap'); col.style.removeProperty('--strip-av'); delete col.dataset.size; }
}

function fitGridToViewport() {
  const g = document.getElementById('videoGrid');
  if (!g) return;
  if (g.dataset.spotlight === 'true' && g.dataset.screen === 'true') _fitScreenStrip(g); else _clearStripFit(g);
  const isGrid = g.dataset.spotlight !== 'true' && g.dataset.pinned !== 'true';
  // telefono: si usa sempre la vista relatore, ha già il suo layout
  if (!isGrid || window.innerWidth <= 820) { _clearGridFit(g); return; }

  const tiles = [...g.querySelectorAll(':scope > .video-tile:not(.lv-out)')].filter(t => getComputedStyle(t).display !== 'none');
  const n = tiles.length;
  if (!n) { _clearGridFit(g); return; }

  const cs = getComputedStyle(g);
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const gap = parseFloat(cs.columnGap) || 10;
  const rgap = parseFloat(cs.rowGap) || gap;
  const W = g.clientWidth - padX;
  const H = g.clientHeight - padY;
  if (W <= 0 || H <= 0) return;

  let best = { w: 0, cols: 1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const byWidth = (W - gap * (cols - 1)) / cols;
    const byHeight = ((H - rgap * (rows - 1)) / rows) * _FIT_RATIO;
    const w = Math.floor(Math.min(byWidth, byHeight));
    if (w > best.w) best = { w, cols };
  }
  const w = Math.max(120, best.w);
  const h = Math.floor(w / _FIT_RATIO);

  // flex invece di grid: così l'ultima fila incompleta si centra da sola
  g.style.setProperty('display', 'flex', 'important');
  g.style.setProperty('flex-wrap', 'wrap', 'important');
  g.style.setProperty('justify-content', 'center', 'important');
  g.style.setProperty('align-content', 'center', 'important');
  g.style.setProperty('align-items', 'center', 'important');
  tiles.forEach(t => {
    t.style.setProperty('width', w + 'px', 'important');
    t.style.setProperty('height', h + 'px', 'important');
    t.style.setProperty('max-width', w + 'px', 'important');
    t.style.setProperty('max-height', h + 'px', 'important');
    t.style.setProperty('flex', `0 0 ${w}px`, 'important');
    t.style.setProperty('aspect-ratio', 'auto', 'important');
    t.dataset.fit = '1';
  });
  g.dataset.fitted = '1';
}

function _scheduleGridFit() {
  cancelAnimationFrame(_fitRaf);
  _fitRaf = requestAnimationFrame(fitGridToViewport);
}
window.addEventListener('resize', _scheduleGridFit);
document.addEventListener('DOMContentLoaded', () => {
  const g = document.getElementById('videoGrid');
  if (!g || !window.ResizeObserver) return;
  new ResizeObserver(_scheduleGridFit).observe(g);
  // tile che entrano/escono (anche fuori da updateGridLayout)
  new MutationObserver(_scheduleGridFit).observe(g, { childList: true });
});

/* ── Layout spotlight ─────────────────────────────────────────────────── */
let _spotlightMode = true;
let _spotlightOverride = null; // ⭐ null=auto (griglia ≤4, spotlight >4); true=forza barra laterale; false=forza griglia
let _spotlightPeer = null;
let _userSetLayout = true; // spotlight sempre attivo

/* ── ROUND 5: layer adattivo (adaptiveStream "manuale") ───────────────────────
 * Regola lo spatial layer di ogni consumer video remoto in base al ruolo del suo
 * tile nel layout corrente, così da non tirare 540p per 8 miniature e da alzare
 * il relatore a 1080p. Equivalente di ciò che LiveKit/plugNmeet fa in automatico.
 *  - .spotlight-main  → spatial 2 / temporal 2   (relatore: 1080p piena)
 *  - .spotlight-strip → spatial 0 / temporal 1   (miniatura: 270p, fps ridotto)
 *  - griglia (no spotlight) → spatial 1 / temporal 2 (540p)
 *  - cam spenta / tile assente → spatial 0 / temporal 1 (minimo)
 * Fire-and-forget verso il server (socket.emit senza await). Cache per-consumer
 * per non rimandare lo stesso layer a ogni re-render del layout. */
const _lastSentLayers = new Map(); // consumerId → "sl:tl"
let _layerUpdateTimer = null;

/* ── ROUND 5: tetto per-ricevente in base a DEVICE + RETE ──────────────────────
 * Il size-based qui sotto guarda solo quanto è grande il tile. Ma chiedere un
 * 1080p su un dispositivo scarso significa fargli DECODIFICARE 1080p → CPU a fuoco
 * (la banda la gestisce già mediasoup, la CPU no). Quindi calcoliamo un tetto
 * massimo di spatial layer per QUESTO client e ci clampiamo sopra.
 *   - saveData / 2g            → 0 (270p max)
 *   - 3g / downlink < 1.5Mbps  → 1 (540p max)
 *   - ≤2 core CPU o ≤2GB RAM   → 1 (decodifica 1080p troppo pesante)
 *   - mobile                   → 1 (schermo piccolo + risparmio batteria/dati)
 *   - tutto il resto           → 2 (1080p ok)
 * Nota: Safari/Firefox non espongono navigator.connection → in dubbio NON penalizza. */
let _maxSpatial = 2;
// ⭐ Risparmio dati: override manuale (persistito) che forza il layer minimo.
// Pensato per chi ha rete scarsa (mobile in campagna, hotspot): ~200-300 kbps
// in ricezione invece di 2-4 Mbps. Toggle nel menu ⋮ → "Risparmio dati".
let _dataSaver = false;
try { _dataSaver = localStorage.getItem('tdmeet_datasaver') === '1'; } catch (e) { /* ignore */ }

function _computeMaxSpatial() {
  if (_dataSaver) return 0; // ⭐ override manuale: sempre 270p
  let cap = 2;
  try {
    const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (c) {
      if (c.saveData === true) cap = 0;
      const et = c.effectiveType || '';
      if (et === 'slow-2g' || et === '2g') cap = 0;
      else if (et === '3g') cap = Math.min(cap, 1);
      if (typeof c.downlink === 'number' && c.downlink > 0) {
        if (c.downlink < 0.6) cap = 0;
        else if (c.downlink < 1.5) cap = Math.min(cap, 1);
      }
    }
    const cores = navigator.hardwareConcurrency;
    if (typeof cores === 'number' && cores > 0 && cores <= 2) cap = Math.min(cap, 1);
    const mem = navigator.deviceMemory;
    if (typeof mem === 'number' && mem > 0 && mem <= 2) cap = Math.min(cap, 1);
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) cap = Math.min(cap, 1);
  } catch { /* in dubbio lascia 2 */ }
  return cap;
}
_maxSpatial = _computeMaxSpatial();
// Ricalcola se la rete cambia (4g↔3g, attivazione risparmio dati) e riapplica
try {
  const _conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  _conn?.addEventListener?.('change', () => {
    const nv = _computeMaxSpatial();
    if (nv !== _maxSpatial) { _maxSpatial = nv; _lastSentLayers.clear(); scheduleLayerUpdate(); }
  });
} catch {}

/* ── layer adattivo per DIMENSIONE REALE del tile (clampato dal tetto) ─────────
 * Come Meet/Zoom: la risoluzione segue quanto è grande il riquadro. Pochi → tile
 * grandi → 1080p. Tanti → piccole → scala giù. Il risultato viene poi tagliato da
 * _maxSpatial per non sovraccaricare dispositivi/reti deboli. */
function _desiredLayerForTile(tile, videoOff) {
  // 1.9.0: camera dentro lo schermo condiviso (screencam.js) → qualità per la sua finestrella
  const _inScreen = !videoOff && tile && window.TdtScreenCam?.boxFor?.(tile.dataset.peerId);
  if (videoOff || !tile || (tile.classList.contains('lv-hide') && !_inScreen)) return { sl: 0, tl: 1 };
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = ((_inScreen ? _inScreen.clientWidth : tile.clientWidth) || 0) * dpr;
  let sl, tl;
  if (w <= 0)        { sl = 1; tl = 2; }   // non ancora misurabile → media di sicurezza
  else if (w >= 850) { sl = 2; tl = 2; }   // riquadro grande → 1080p
  else if (w >= 420) { sl = 1; tl = 2; }   // riquadro medio → 540p
  else               { sl = 0; tl = 1; }   // miniatura → 270p
  sl = Math.min(sl, _maxSpatial);          // ⭐ tetto device/rete
  if (sl === 0) tl = Math.min(tl, 1);      // a 270p anche meno fps, alleggerisce
  return { sl, tl };
}

function updatePreferredLayers() {
  if (!socket || !device?.loaded) return;
  consumers.forEach((c) => {
    if (c.kind !== 'video') return;
    if (c.appData?.mediaType === 'screen') return; // screen = single layer → niente da fare
    const peerId = c.appData?.producerPeerId;
    if (!peerId) return;
    const tile = document.querySelector(`.video-tile[data-peer-id="${peerId}"]`);
    const { sl, tl } = _desiredLayerForTile(tile, peers.get(peerId)?.videoOff);
    const key = `${sl}:${tl}`;
    if (_lastSentLayers.get(c.id) === key) return; // già impostato → no spam
    _lastSentLayers.set(c.id, key);
    socket.emit('setConsumerLayers', { consumerId: c.id, spatialLayer: sl, temporalLayer: tl });
  });
}

// Debounce: il layout può rifire a raffica (resize, join/leave, toggle pin)
function scheduleLayerUpdate() {
  clearTimeout(_layerUpdateTimer);
  _layerUpdateTimer = setTimeout(updatePreferredLayers, 250);
}

function applySpotlight() {
  const grid = document.getElementById('videoGrid');

  // Rimuovi col precedente e ripristina tiles nel grid
  const oldCol = grid.querySelector('.spotlight-col');
  if (oldCol) { Array.from(oldCol.children).forEach(c => grid.appendChild(c)); oldCol.remove(); }

  const tiles = Array.from(grid.querySelectorAll('.video-tile:not(.lv-out)')); // 1.8.0: .lv-out = tolti dal pannello Vista
  tiles.forEach(t => {
    t.classList.remove('spotlight-main', 'spotlight-strip');
    if (t.classList.contains('local')) t.style.cssText = ''; // rimuovi PiP fixed residuo
    t.onclick = null;
  });
  grid.removeAttribute('data-spotlight');
  grid.removeAttribute('data-screen');

  const hasScreen = tiles.some(t => t.classList.contains('screenshare'));
  const peopleTiles = tiles.filter(t => !t.classList.contains('screenshare'));
  const isMobile = window.matchMedia('(max-width: 640px)').matches;
  // ⭐ Mobile: sempre vista relatore (main + filmstrip orizzontale, come prima) —
  // la griglia a colonne sarebbe troppo stretta in verticale. Lo screen share forza
  // sempre lo spotlight. Desktop: override manuale (bottone Layout) o auto (griglia ≤4).
  const autoSpotlight = peopleTiles.length > 4;
  const wantSpotlight = (hasScreen || (isMobile && !window.TdtLayout?.phoneGrid()))
    ? true
    : (_spotlightOverride !== null ? _spotlightOverride : autoSpotlight);
  const shouldSpotlight = _spotlightMode && wantSpotlight;
  if (!shouldSpotlight) return;

  grid.dataset.spotlight = 'true';
  // ⭐ 1.6.0: con una presentazione le persone vanno in fila SOPRA lo schermo
  // condiviso (come Meet), riquadri sempre più piccoli quante più persone ci sono
  if (hasScreen) grid.dataset.screen = 'true';

  // Main: se l'utente ha scelto un peer (anche local) usalo,
  // altrimenti auto: screenshare > remote > primo disponibile
  let main = _spotlightPeer
    ? grid.querySelector(`[data-peer-id="${_spotlightPeer}"]`)
    : null;
  if (!main) main = tiles.find(t => t.classList.contains('screenshare'));
  if (!main) main = tiles.find(t => !t.classList.contains('local') && t.dataset.peerId);
  if (!main) main = tiles.find(t => t.dataset.peerId) || tiles[0];
  if (!main) return;

  main.classList.add('spotlight-main');
  // click sul tile grande → toggle (a ≤4 torna alla griglia; a >4 resta spotlight)
  main.onclick = () => window.togglePin(main.dataset.peerId);

  // Strip: tutti tranne main — click su qualsiasi strip (anche locale) → diventa main
  const strips = tiles.filter(t => t !== main);
  const col = document.createElement('div');
  col.className = 'spotlight-col';
  strips.forEach(t => {
    t.classList.add('spotlight-strip');
    col.appendChild(t);
    t.onclick = () => { _spotlightPeer = t.dataset.peerId; applySpotlight(); scheduleLayerUpdate?.(); };
  });

  // Appendi col DOPO il main nel DOM → main a sinistra, strip a destra
  grid.appendChild(col);

  // FIX: aggiorna data-count in base ai tile non-strip effettivi
  // evita che le regole CSS PiP (data-count="2") scattino con dati stale
  grid.dataset.count = Math.min(
    grid.querySelectorAll('.video-tile:not(.spotlight-strip):not(.lv-out)').length, 20
  );
}

window.togglePin = function (peerId) {
  // ⭐ "Pin/ingrandisci" ora usa il sistema spotlight (vista relatore con questo peer
  // come main). Il vecchio layout data-pinned (flex column) è stato rimosso perché
  // con 3+ persone impilava i tile a tutta larghezza e si sovrapponevano.
  if (_spotlightOverride === true && _spotlightPeer === peerId) {
    _spotlightOverride = null; _spotlightPeer = null; // de-pin → torna ad auto (griglia/relatore)
  } else {
    _spotlightOverride = true; _spotlightPeer = peerId;
  }
  updateGridLayout();
};

// Click sul tile locale → mette locale grande (relatore)
window.toggleLocalPin = function () { window.togglePin('local'); };

function setTileVideo(peerId, stream, hasVideo) {
  const _t = peerTiles.get(peerId);
  if (_t) _watchAspect(_t.querySelector('video'), _t);
  const v = document.getElementById(`video-${peerId}`);
  const a = document.getElementById(`avatar-${peerId}`);
  if (!v || !a) return;
  if (hasVideo && stream) {
    v.srcObject = stream; v.style.display = 'block'; a.style.display = 'none';
    // ⭐ FIX Safari/iOS "non vede gli altri": autoplay del video remoto spesso non
    // parte da solo dopo aver assegnato srcObject. Il video è muted (l'audio è su un
    // <audio> separato), quindi play() è sempre permesso dalle policy autoplay.
    v.muted = true;
    v.play?.().catch(() => { });
  } else {
    v.style.display = 'none'; a.style.display = 'flex';
  }
  window.TdtLayout?.videoChanged(peerId, hasVideo);
}
function setTileMuted(peerId, muted) { document.getElementById(`muteBadge-${peerId}`)?.classList.toggle('visible', muted); }
function setTileHand(peerId, raised) { document.getElementById(`handBadge-${peerId}`)?.classList.toggle('visible', raised); }
function setSpeaking(peerId, speaking) {
  if (speakingStates.get(peerId) === speaking) return;
  speakingStates.set(peerId, speaking);

  const el = document.getElementById(`speakEq-${peerId}`);
  if (el) el.classList.toggle('active', speaking);

  // Applica anche al tile stesso (classe .speaking sul container)
  // così possiamo usare box-shadow / border / qualsiasi effetto visibile
  const tile = peerTiles.get(peerId);
  if (tile) tile.classList.toggle('is-speaking', speaking);
  // Tile locale
  if (peerId === 'local') {
    const localTile = document.querySelector('.video-tile.local');
    if (localTile) localTile.classList.toggle('is-speaking', speaking);
  }

  window.TdtLayout?.speaking(peerId, speaking);
  window.TdtTiles183?.speaking(peerId, speaking); // 1.8.3: barrette che seguono il volume
  if (speaking) console.log('[speaking] ▶ ACTIVE', peerId);
}

// ─── Media locale ─────────────────────────────────────────────────────────────
function initLocalMedia(micMuted, camOff) {
  createTile('local', DISPLAY_NAME, true);

  const v = document.getElementById('video-local');
  if (rawCamStream && !camOff) {
    v.srcObject = rawCamStream;
    v.muted = true; // locale sempre muto (anti-echo) → autoplay garantito
    v.style.display = 'block';
    document.getElementById('avatar-local').style.display = 'none';
    v.play?.().catch(() => { });
  } else {
    v.style.display = 'none';
    document.getElementById('avatar-local').style.display = 'flex';
  }
  // specchio del proprio video: si può spegnere dal pannello Impostazioni
  let _mir = true; try { _mir = localStorage.getItem('tdt_mirror') !== '0'; } catch (_) { }
  v.style.transform = _mir ? 'scaleX(-1)' : 'none';

  initSpeakingDetection();
  refreshParticipants();
}

let _speakingRafId = null;
let _speakingSrcNode = null;   // ⭐ FIX leak: ref per disconnettere a ogni reinit
let _speakingAnalyser = null;
async function initSpeakingDetection() {
  if (!rawCamStream) {
    console.warn('[speaking] no rawCamStream');
    return;
  }
  try {
    if (_speakingRafId) { cancelAnimationFrame(_speakingRafId); _speakingRafId = null; }
    // ⭐ FIX leak: disconnetti i nodi della sessione precedente (switch mic / recovery)
    // altrimenti source+analyser restano agganciati all'AudioContext per sempre.
    try { _speakingSrcNode?.disconnect(); } catch { }
    try { _speakingAnalyser?.disconnect(); } catch { }
    _speakingSrcNode = null; _speakingAnalyser = null;

    if (!audioContext) {
      audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    // Resume con await — senza await può restare suspended per decine di ms
    if (audioContext.state === 'suspended') {
      try { await audioContext.resume(); } catch { }
    }
    console.log('[speaking] audioContext state:', audioContext.state);

    const audioTracks = rawCamStream.getAudioTracks();
    if (audioTracks.length === 0) {
      console.warn('[speaking] no audio tracks in rawCamStream');
      return;
    }

    const audioOnly = new MediaStream([audioTracks[0]]);
    const a = audioContext.createAnalyser();
    a.fftSize = 512;
    a.smoothingTimeConstant = 0.4;
    _speakingSrcNode = audioContext.createMediaStreamSource(audioOnly);
    _speakingSrcNode.connect(a);
    _speakingAnalyser = a;

    const data = new Uint8Array(a.frequencyBinCount);
    let _logCount = 0;
    // ⭐ 1.6.0: niente sfarfallio. Prima il bordo seguiva il livello fotogramma
    // per fotogramma e si spegneva in ogni pausa fra le sillabe. Ora si accende
    // dopo ~80 ms di voce (un clic non basta; misurati in tempo, non in
    // fotogrammi, così funziona anche su un PC lento), poi ogni suono lo tiene
    // acceso e si spegne dopo SPEAK_HOLD_MS di silenzio, come su Meet.
    let _loudMs = 0, _lastLoud = 0, _lastFrame = 0;
    const check = () => {
      a.getByteFrequencyData(data);
      const avg = data.slice(0, 64).reduce((s, b) => s + b, 0) / 64;
      window.TdtTiles183?.volLocal(avg); // 1.8.3: solo memorizza il livello
      // Log il valore ogni ~1s per i primi 10 secondi (debug)
      _logCount++;
      if (_logCount % 60 === 0 && _logCount < 600) {
        console.log('[speaking local] avg =', avg.toFixed(1), '(threshold 20)');
      }
      const now = performance.now();
      const dt = _lastFrame ? Math.min(now - _lastFrame, 250) : 16;
      _lastFrame = now;
      const loud = avg > 20;
      _loudMs = loud ? Math.min(_loudMs + dt, 300) : Math.max(_loudMs - dt, 0);
      const on = _lastLoud > 0 && now - _lastLoud < SPEAK_HOLD_MS;
      if (loud && (on || _loudMs >= 80)) _lastLoud = now;
      setSpeaking('local', _lastLoud > 0 && now - _lastLoud < SPEAK_HOLD_MS);
      _speakingRafId = requestAnimationFrame(check);
    };
    check();
    console.log('[speaking] local detector started, track:', audioTracks[0].label);
  } catch (e) { console.warn('[speaking]', e); }
}
window._reinitSpeakingDetection = initSpeakingDetection;

// Auto-unblock al primo (e ogni) gesture nella stanza: risveglia l'AudioContext E
// ritenta il play() su tutti i media remoti. Su iOS Safari il play() ha bisogno di
// un gesture; ascoltiamo pointerdown/touchstart/keydown/click (non solo click) perché
// su mobile un tap non sempre genera un evento 'click' (pattern preso da MiroTalk).
// ⭐ 1.5.1: i play() partono tutti SUBITO dentro il gesto (su iOS dopo un await
// il gesto non vale più); se il banner "audio bloccato" è aperto, a tentativi
// finiti si controlla se l'audio è ripartito davvero.
function _tdUnblockMedia() {
  if (audioContext && audioContext.state === 'suspended') {
    audioContext.resume().catch(() => { });
  }
  const tries = [];
  if (window._tdmeetPeerAudios) {
    for (const [, a] of window._tdmeetPeerAudios) {
      if (a && a.srcObject && a.paused) { const p = a.play(); if (p) { p.catch(() => { }); tries.push(p); } }
    }
  }
  document.querySelectorAll('video').forEach(v => {
    if (v.srcObject && v.paused) v.play().catch(() => { });
  });
  if (_audioUnblockShown) _afterUnblockTry(tries);
}
['pointerdown', 'touchstart', 'keydown', 'click'].forEach(ev =>
  document.addEventListener(ev, _tdUnblockMedia, { capture: true, passive: true })
);

// ─── Socket.io ────────────────────────────────────────────────────────────────
let _wasDisconnected = false; // true dopo una caduta socket → reload in arrivo (usato anche da _doIceRestart)
async function initSocket() {
  return new Promise((resolve, reject) => {
    // ⭐ FIX BUG 16: configurazione robusta per reconnection.
    // Default socket.io ha già reconnection on, ma con backoff piuttosto aggressivo.
    socket = io({
      transports: ['websocket'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 10000,
    });
    window._tdmeetSocket = socket; // accesso cross-file (es. devices.js)
    socket.on('connect', resolve);
    socket.on('connect_error', reject);

    // ⭐ FIX BUG 16: feedback all'utente quando la rete WebSocket cade/torna.
    // Senza, l'utente non capiva perché non riceveva più chat o eventi peerJoined.
    let _reconnectToast = null;

    socket.on('disconnect', (reason) => {
      console.warn('[socket] disconnesso:', reason);
      if (_leaving) return; // uscita voluta (o rimozione/rifiuto): niente banner "riprovo"
      _wasDisconnected = true;
      // 1.9.0: scheda al centro (prima una pillola rossa in alto) — cosa succede, i
      // tentativi, cosa controllare e «Ricarica ora». Resta fino al ritorno.
      _reconnectToast?.remove();
      _reconnectToast = _reconnectCard();
      document.body.appendChild(_reconnectToast);
    });

    // 1.10.0: il server si riavvia (aggiornamento): la scheda di riconnessione lo dice
    // e si rientra da soli appena torna (gli ospiti senza ripassare dalla sala d'attesa)
    socket.on('serverRestart', () => { window._tdServerRestart = Date.now(); _reconnectToast?._setAttempt?.(_reconnectToast._attempt || 0); });

    socket.io.on('reconnect', (attempt) => {
      console.log('[socket] riconnesso dopo', attempt, 'tentativi');
      _reconnectToast?.remove();
      _reconnectToast = null;
      // Se la disconnessione è stata lunga, il server ci ha già rimosso dalla stanza:
      // serve un page reload per ri-joinare con un nuovo peerId, transport, producer.
      // (un re-join in-place richiederebbe ricostruire tutto lo stato mediasoup,
      // che è 10x più complicato del semplice reload).
      if (_wasDisconnected) {
        showToast?.('🔄 Riconnessione completata, ricarico la stanza…', 2000);
        _saveRejoin('reconnect'); // ⭐ 1.5.1: si rientra senza prejoin né sala d'attesa
        _reloadForRejoin();
      }
    });

    socket.io.on('reconnect_attempt', (attempt) => {
      if (_reconnectToast) _reconnectToast._setAttempt?.(attempt);
    });

    // ⭐ Indicatore qualità rete: il server manda il livello (3=buona 2=media
  // 1=scarsa) calcolato dagli score mediasoup dei producer del peer (uplink).
  socket.on('peerNetQuality', ({ peerId, level }) => {
    const el = document.getElementById(`netq-${peerId === socket.id ? 'local' : peerId}`);
    if (!el) return;
    el.dataset.level = level;
    el.title = level === 3 ? 'Connessione buona' : level === 2 ? 'Connessione instabile' : 'Connessione scarsa';
  });

  socket.on('peerJoined', (peer) => {
      peers.set(peer.id, peer);
      if (!peer.secondScreen) createTile(peer.id, peer.displayName); // 1.8.0: il secondo schermo non ha riquadro
      // ⭐ FIX entrata-muto: rifletti subito lo stato mute/video del nuovo peer
      setTileMuted(peer.id, peer.audioMuted);
      if (peer.handRaised) setTileHand(peer.id, true);
      // ⭐ FIX race: se 'newProducer' è arrivato PRIMA di 'peerJoined' (raro ma possibile),
      // il video era stato consumato e salvato in peerStreams ma setTileVideo era fallito
      // perché il tile non esisteva ancora. Ora che il tile c'è, lo ri-attacchiamo.
      const cached = peerStreams.get(peer.id);
      if (cached?.video && !peer.videoOff) setTileVideo(peer.id, cached.video, true);
      _jlog('peerJoined', { peer: peer.id, name: peer.displayName, audioMuted: peer.audioMuted, videoOff: peer.videoOff, hadCachedVideo: !!cached?.video });
      updatePeerCount();
      refreshParticipants();
      if (!window.TdtNotify?.peer('join', peer.id, peer.displayName)) showToast(`${peer.displayName} è entrato nella riunione`); // 1.8.2: notifiche in basso a sinistra
      sounds.join();
      recorder?.refreshAudio();
    });

    socket.on('peerLeft', ({ peerId, displayName }) => {
      _gonePeers.add(peerId);
      // FIX: rimuovi anche l'<audio> remoto dal DOM, non solo dalla Map
      const remoteAudio = window._tdmeetPeerAudios?.get(peerId);
      if (remoteAudio) {
        try { remoteAudio.pause(); remoteAudio.srcObject = null; remoteAudio.remove(); } catch { }
      }
      window._tdmeetPeerAudios?.delete(peerId);
      // ⭐ FIX screen-audio: rimuovi anche l'eventuale audio schermo del peer uscito
      const remoteScreenAudio = window._tdmeetPeerAudios?.get(`${peerId}-screen`);
      if (remoteScreenAudio) {
        try { remoteScreenAudio.pause(); remoteScreenAudio.srcObject = null; remoteScreenAudio.remove(); } catch { }
      }
      window._tdmeetPeerAudios?.delete(`${peerId}-screen`);
      peerStreams.delete(`${peerId}-screen`);
      annotator?.detach(peerId);
      document.querySelector(`[data-peer-id="${peerId}-screen"]`)?.remove();
      peers.delete(peerId);
      // Cleanup speaking detector interval
      if (typeof _remoteSpeakingIntervals !== 'undefined') {
        const iid = _remoteSpeakingIntervals.get(peerId);
        if (iid) { clearInterval(iid); _remoteSpeakingIntervals.delete(peerId); }
      }
      if (_spotlightPeer === peerId || _spotlightPeer === `${peerId}-screen`) _spotlightPeer = null; // pin su chi è uscito
      removeTile(peerId);
      peerStreams.delete(peerId);
      consumers.forEach((c, id) => {
        if (c.appData?.producerPeerId !== peerId) return;
        try { c.close(); } catch { }
        consumers.delete(id);
        if (c.appData?.producerId) _consumedProducers.delete(c.appData.producerId);
        if (typeof _lastSentLayers !== 'undefined') _lastSentLayers.delete(id);
      });
      recorder?.refreshAudio?.();
      speakingStates.delete(peerId);
      clearTimeout(speakingTimers.get(peerId)); speakingTimers.delete(peerId);
      updatePeerCount();
      refreshParticipants();
      if (!window.TdtNotify?.peer('leave', peerId, displayName)) showToast(`${displayName} ha lasciato la riunione`);
      sounds.leave();
    });

    // ── LOBBY: l'ultimo host è uscito, server ci ha rimesso in lobby ─────────
    // Reload pulito: tornerà nel prejoin → joinRoom → server risponde
    // waitingForHost → overlay. Più semplice e robusto del teardown manuale.
    socket.on('hostLeft', async () => {
      if (window.TdtOrg?.ended) return; // 1.8.0: riunione terminata per tutti, si va già alla pagina di fine
      // Se nel pannello è scelta la pagina di fine chiamata, l'ospite ci va
      // invece di tornare in sala d'attesa.
      const bye = _publicSettings?.bye || window.__BRAND?.bye;
      if (bye && bye.enabled !== false && bye.onHostLeft !== 'wait') {
        _leaving = true;
        if (isRecording) { try { await stopRecording(); } catch (_) { } await new Promise(r => setTimeout(r, 600)); }
        const dest = _byeDestination();
        try { rawCamStream?.getTracks().forEach(t => t.stop()); } catch { }
        try { socket?.disconnect(); } catch { }
        window.location.href = dest;
        return;
      }
      _saveRejoin('host-left'); // ⭐ 1.5.1: dopo il reload si aspetta senza rifare il prejoin
      // Notifica visiva prima del reload
      const msg = document.createElement('div');
      msg.style.cssText = 'position:fixed;inset:0;z-index:99999;background:var(--bg,#121318);display:flex;align-items:center;justify-content:center;color:#fff;font-family:inherit;font-size:16px;text-align:center;padding:24px;';
      msg.textContent = 'L\'host ha lasciato la riunione. Verrai rimesso in attesa…';
      document.body.appendChild(msg);
      _reloadForRejoin(() => { try { rawCamStream?.getTracks().forEach(t => t.stop()); } catch { } try { socket?.disconnect(); } catch { } });
    });

    // ── Sala d'attesa / moderazione ──────────────────────────────────────────
    socket.on('lobbyUpdate', ({ waiting, rules }) => { if (rules) window._tdRoomRules = rules; window.TdtLobby?.update(waiting || [], rules); });
    socket.on('roomRules', ({ rules, by }) => {
      const prev = window._tdRoomRules || {};
      window._tdRoomRules = rules;
      window.TdtCallSettings?.onRules(rules);
      _applyPolicyUi();
      if (prev.locked !== rules.locked) showToast(rules.locked ? `🔒 ${by} ha bloccato la stanza` : `🔓 ${by} ha sbloccato la stanza`);
      if (prev.waitingRoom !== rules.waitingRoom && window.__isHostRole) showToast(rules.waitingRoom ? `🚪 Sala d'attesa attivata da ${by}` : `🚪 Sala d'attesa disattivata da ${by}`);
    });
    socket.on('admitDenied', () => showGuestStopScreen('Non sei stato ammesso', 'L\'organizzatore non ti ha fatto entrare in questa riunione.'));
    // ⭐ 1.5.1: la stessa scheda è rientrata da un'altra connessione (o la
    // scheda è stata duplicata): questa viene chiusa dal server
    socket.on('sessionReplaced', () => showGuestStopScreen('Riunione aperta altrove', 'Questa riunione è stata riaperta in un\'altra scheda o finestra: qui la chiudiamo.'));
    socket.on('kicked', ({ by }) => {
      try { sessionStorage.removeItem(_ticketKey()); } catch (_) { } // il server l'ha già revocato
      showGuestStopScreen('Sei stato rimosso dalla riunione', (by || 'L\'organizzatore') + ' ti ha rimosso dalla riunione.');
    });
    socket.on('forceMute', ({ by }) => {
      // 1.8.0: già "muto" nell'interfaccia → si controlla comunque che la traccia sia spenta davvero
      if (window._tdIsMicMuted?.()) { _enforceMicState(); return; }
      try { window._tdSetMicMuted?.(true); } catch (_) { }
      showToast(`🔇 ${by || 'L\'organizzatore'} ha silenziato tutti`, 3500);
    });

    // 1.9.0: un organizzatore ha spento le videocamere di tutti (si può riaccendere)
    socket.on('forceVideoOff', ({ by } = {}) => {
      if (camOff) return;
      document.getElementById('btnCamera')?.click();
      showToast(`📷 ${by || 'L\'organizzatore'} ha spento le videocamere di tutti: puoi riaccenderla quando vuoi`, 4500);
    });

    socket.on('peerMediaState', ({ peerId, type, status }) => {
      const peer = peers.get(peerId); if (!peer) return;
      if (type === 'audio') { peer.audioMuted = status; setTileMuted(peerId, status); }
      if (type === 'video') { peer.videoOff = status; setTileVideo(peerId, (peerStreams.get(peerId) || {}).video, !status); }
      refreshParticipants();
    });

    socket.on('peerHandRaise', ({ peerId, displayName, raised }) => {
      if (peerId === socket.id) { document.getElementById('btnHand').classList.toggle('active', raised); }
      const peer = peers.get(peerId); if (peer) peer.handRaised = raised;
      setTileHand(peerId === socket.id ? 'local' : peerId, raised);
      if (peerId === socket.id) window._setHandRaised?.(raised);
      refreshParticipants();
      // 1.8.0: niente avviso per ogni mano (si impilavano): c'è l'avviso «N mani alzate» di hands.js
    });

    window.TdtReact?.bind(socket); // 1.8.0: reazioni col nome lungo il bordo sinistro e sul riquadro
    window.TdtHands?.bind(socket); // 1.8.0: mani alzate in coda
    window.TdtChat?.bind(socket); // 1.8.2: fissati, reazioni, risposte, «sta scrivendo»
    window.TdtGif?.bind(socket);  // 1.10.0: GIF sul riquadro
    window.TdtMediaShare?.bind(socket); // 1.10.0: video dal computer e YouTube
    window.TdtRoom110?.bind(socket);    // 1.10.0: password della stanza
    window.TdtPolls?.bind(socket);
    window.TDTActivities?.bind(socket); // 1.8.0: timer e domande
    window._tdSocket = socket;
    window.TdtLobby?.bind(socket);
    window.TdtOrg?.bind(socket); // 1.8.0: termina per tutti, sala d'attesa, secondo schermo
    window.TdtTileMenu?.bind(socket); // 1.8.3: menu ⋮ sul riquadro e nella lista Persone
    window.TdtCallSettings?.bind(socket);

    socket.on('newProducer', async ({ producerId, peerId, kind, appData, audioMuted, videoOff }) => {
      _jlog('newProducer', { peer: peerId, kind, tileExists: !!document.getElementById(`video-${peerId}`) });
      // ⭐ FIX mute-fantasma: riallinea mic/camera con lo stato autoritativo del
      // server (vedi server/index.js). Copre il caso in cui 'peerMediaState' è
      // stato droppato dal rate limiter durante l'avvio dello screen share.
      const _pr = peers.get(peerId);
      if (_pr && audioMuted !== undefined) { _pr.audioMuted = audioMuted; setTileMuted(peerId, audioMuted); }
      if (_pr && videoOff !== undefined) { _pr.videoOff = videoOff; }
      if (_pr) refreshParticipants();
      await consume(producerId, peerId, kind, appData);
    });

    // ⭐ FIX mute-fantasma: stato REALE del producer inoltrato dal server
    // (mediasoup-client non emette producerpause/resume: erano codice morto).
    // GUARD su mediaType: 'screen-audio' NON deve toccare l'icona del microfono,
    // 'screen' non deve toccare il video della camera.
    socket.on('consumerProducerState', ({ peerId, kind, mediaType, paused }) => {
      const pr = peers.get(peerId);
      if (kind === 'audio' && mediaType === 'audio') {
        if (pr) pr.audioMuted = paused;
        setTileMuted(peerId, paused); refreshParticipants();
      } else if (kind === 'video' && mediaType === 'video') {
        if (pr) pr.videoOff = paused;
        setTileVideo(peerId, paused ? null : (peerStreams.get(peerId) || {}).video, !paused);
        refreshParticipants();
      }
    });

    socket.on('producerClosed', ({ producerId, peerId, mediaType }) => {
      _closedProducers.add(producerId);
      _consumedProducers.delete(producerId); // libera per un eventuale ri-consume futuro
      // ⭐ FIX screen-audio: rimuovi l'<audio> dello schermo quando la condivisione finisce
      if (mediaType === 'screen-audio') {
        const sa = window._tdmeetPeerAudios?.get(`${peerId}-screen`);
        if (sa) { try { sa.pause(); sa.srcObject = null; sa.remove(); } catch { } }
        window._tdmeetPeerAudios?.delete(`${peerId}-screen`);
        peerStreams.delete(`${peerId}-screen`);
      }
      if (mediaType === 'audio') {
        const ma = window._tdmeetPeerAudios?.get(peerId);
        if (ma) { try { ma.pause(); ma.srcObject = null; ma.remove(); } catch { } }
        window._tdmeetPeerAudios?.delete(peerId);
      }
      consumers.forEach((c, id) => {
        if (c.producerId !== producerId) return;
        c.close(); consumers.delete(id);
        // Nasconde il video camera SOLO se è il producer camera a chiudersi,
        // NON quando è lo screen share (altrimenti la camera scompare dopo ogni condivisione)
        if (c.kind === 'video' && mediaType !== 'screen') {
          document.getElementById(`video-${peerId}`)?.style.setProperty('display', 'none');
          document.getElementById(`avatar-${peerId}`)?.style.setProperty('display', 'flex');
        }
      });
      // ⭐ FIX: prima il tile dello schermo veniva tolto per QUALSIASI producer del
      // presentatore (es. cuffie staccate → producer audio chiuso → tutti perdevano
      // lo schermo condiviso ancora attivo).
      if (mediaType === 'screen') {
        const _ss = document.querySelector(`[data-peer-id="${peerId}-screen"]`) || document.querySelector(`[data-peer-id="${peerId}"].screenshare`);
        if (_ss) { annotator?.detach(peerId); _ss.remove(); updateGridLayout(); }
      }
    });

    socket.on('chatMessage', (msg) => {
      appendChatMessage(msg);
      if (!chatOpen && msg.peerId !== socket.id) { // 1.8.2: la propria risposta dalla notifica non conta come non letta
        unreadCount++;
        updateChatBadge();
        sounds.chat();
        window.TdtNotify?.chat(msg); // 1.8.2: anteprima con «Rispondi…» in basso a sinistra
      }
    });

    // ⭐ FIX BUG 9: dominant speaker server-side via audioLevelObserver.
    // Sostituisce il polling consumer.getStats() ogni 100ms per ogni peer (drain CPU
    // pesante su mobile con 5+ partecipanti). Ora arriva un singolo evento dal server
    // ~ogni 200ms che dice chi sta parlando.
    socket.on('activeSpeaker', ({ peerId, volume }) => {
      // volume è in dBov: -127..0 (ma con threshold -65 lato server, qui arriva sempre voce)
      // ⭐ 1.6.0: il bordo resta acceso per SPEAK_HOLD_MS dall'ultimo segnale di
      // voce (prima 800 ms, e ogni pausa fra le parole lo spegneva: sfarfallava)
      _lastSpeakAt.set(peerId, Date.now());
      window.TdtTiles183?.volDb(peerId, volume); // 1.8.3
      setSpeaking(peerId, true);
      clearTimeout(speakingTimers.get(peerId));
      speakingTimers.set(peerId, setTimeout(() => setSpeaking(peerId, false), SPEAK_HOLD_MS));
    });

    socket.on('speakerSilence', () => {
      // Il server lo manda a ogni pausa fra le parole: spegnere subito faceva
      // sfarfallare il bordo. Si spegne solo chi tace da almeno SPEAK_HOLD_MS
      // (rete di sicurezza: di norma ci pensano già i timer di 'activeSpeaker').
      setTimeout(() => {
        peers.forEach((_, peerId) => {
          if (speakingStates.get(peerId) && Date.now() - (_lastSpeakAt.get(peerId) || 0) >= SPEAK_HOLD_MS) setSpeaking(peerId, false);
        });
      }, SPEAK_HOLD_MS);
    });

    socket.on('error', ({ message }) => showToast('Errore: ' + message));
  });
}

// 1.9.0 — «Connessione persa»: scheda al centro con i tentativi e «Ricarica ora»
function _reconnectCard() {
  const T = (x) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(x) : x;
  const el = document.createElement('div');
  el.className = 'tdt-reconnect';
  el.setAttribute('role', 'alertdialog');
  el.setAttribute('aria-live', 'assertive');
  el.innerHTML = `<div class="tdt-rc-card">
      <div class="tdt-rc-ring" aria-hidden="true"><span></span><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8.8a15 15 0 0 1 19 0"/><path d="M5.6 12.4a10 10 0 0 1 12.8 0"/><path d="M8.8 15.9a5 5 0 0 1 6.4 0"/><circle cx="12" cy="19.2" r="1" fill="currentColor"/></svg></div>
      <div class="tdt-rc-title"></div>
      <div class="tdt-rc-text"></div>
      <div class="tdt-rc-hint"></div>
      <button type="button" class="tdt-rc-btn"></button>
    </div>`;
  const title = el.querySelector('.tdt-rc-title'), text = el.querySelector('.tdt-rc-text'), hint = el.querySelector('.tdt-rc-hint');
  const paint = (attempt) => {
    el._attempt = attempt;
    const off = navigator.onLine === false;
    const upd = !off && window._tdServerRestart && Date.now() - window._tdServerRestart < 600000; // 1.10.0
    el.classList.toggle('tdt-rc-update', !!upd);
    title.textContent = T(off ? 'Sei senza rete' : upd ? 'Aggiornamento in corso' : 'Connessione persa');
    text.textContent = upd ? T('Il server si sta riavviando: aspetto che torni…') : attempt ? T('Riprovo da solo… tentativo {0}').replace('{0}', attempt) : T('Riprovo da solo…');
    hint.textContent = T(off ? 'Controlla il Wi-Fi o i dati del telefono: appena torna la rete rientri nella riunione da solo.' : upd ? 'Rientri nella riunione da solo appena è pronto, di solito entro un minuto: non serve fare niente.' : 'Di solito torna in pochi secondi. Se non succede, controlla la rete o ricarica la pagina.');
  };
  paint(0);
  el._setAttempt = paint;
  const onNet = () => paint(el._attempt || 0);
  window.addEventListener('online', onNet); window.addEventListener('offline', onNet);
  const btn = el.querySelector('.tdt-rc-btn');
  btn.textContent = T('Ricarica ora');
  btn.addEventListener('click', () => { try { _saveRejoin('reconnect'); } catch (_) { } location.reload(); });
  const rm = el.remove.bind(el);
  el.remove = () => { window.removeEventListener('online', onNet); window.removeEventListener('offline', onNet); el.classList.add('out'); setTimeout(rm, 220); };
  return el;
}

// ─── Join Room ────────────────────────────────────────────────────────────────
async function joinRoom(micMuted = false, camOff = false) {
  const authToken = localStorage.getItem('tdmeet_token');
  const guestToken = sessionStorage.getItem('tdmeet_guest_token');
  const _t0 = Date.now();
  const joinPayload = { roomId: ROOM_ID, displayName: DISPLAY_NAME, audioMuted: micMuted, videoOff: camOff, tabId: _tabId() };
  if (guestToken) {
    joinPayload.guestToken = guestToken;
    try { const tk = sessionStorage.getItem(_ticketKey()); if (tk) joinPayload.admitTicket = tk; } catch (_) { }
    const pw = window.TdtRoom110?.storedPassword?.(); if (pw) joinPayload.roomPassword = pw; // 1.10.0: password della stanza
  }
  else joinPayload.token = authToken;
  if (window._tdSecondScreen) joinPayload.secondScreen = true;

  const res = await socketEmit('joinRoom', joinPayload);
  if (res.error === 'AUTH_REQUIRED') {
    localStorage.removeItem('tdmeet_token');
    sessionStorage.removeItem('tdmeet_guest_token');
    window.location.href = '/';
    return res;
  }
  if (res.error === 'MEETING_ENDED') { showGuestStopScreen('La riunione è terminata', 'L\'organizzatore ha chiuso la riunione per tutti.'); return res; }
  if (res.error === 'ROOM_LOCKED') { showGuestStopScreen('Stanza bloccata', res.message || 'L\'organizzatore ha bloccato l\'ingresso di nuovi partecipanti.'); return res; }
  // 1.9.0: nome di un organizzatore → si torna al pre-ingresso, che dice di cambiarlo
  if (res.error === 'NAME_TAKEN') { showToast(res.message || 'Questo nome è già usato: cambialo', 5000); setTimeout(() => location.reload(), 1600); return res; }
  // 1.10.0: password della stanza → la si chiede e si riprova; «Esci» chiude qui
  if ((res.error === 'PASSWORD_REQUIRED' || res.error === 'PASSWORD_WRONG') && window.TdtRoom110?.askPassword) {
    const pw = await window.TdtRoom110.askPassword(res.error === 'PASSWORD_WRONG');
    if (pw == null) { showGuestStopScreen('Non sei entrato', 'Per entrare in questa riunione serve la password: la trovi nell\'invito.'); return { error: res.error }; }
    return joinRoom(micMuted, camOff);
  }
  if (res.error === 'PASSWORD_WAIT') { showGuestStopScreen('Troppi tentativi', res.message || 'Troppi tentativi sbagliati: riprova tra qualche minuto.'); return res; }
  if (res.error) throw new Error(res.error);

  // ── LOBBY: server dice di aspettare l'host. Niente setup mediasoup. ──────
  // Il caller (init) mostra l'overlay e ascolta 'hostAvailable' per ritentare.
  if (res.waitingForHost) return res;
  // ⭐ 1.5.1: biglietto dell'ospite entrato → dopo una caduta si rientra diretti
  if (res.admitTicket) { try { sessionStorage.setItem(_ticketKey(), res.admitTicket); } catch (_) { } }
  window.__tdtUpload = res.uploadKey ? { key: res.uploadKey, max: res.fileMaxMb || 25 } : null; // 1.10.0: file in chat

  _startConnDiag(); // ⭐ diagnostica rete + wake lock (idempotente)

  device = new mediasoupClient.Device();

  // ⭐ FIX ROTAZIONE VIDEO (iPad/iPhone in landscape):
  // Rimuoviamo l'estensione header RTP "video-orientation" (CVO) dalle capabilities prima di caricare il device.
  // Senza CVO negoziato, il browser sender (Safari iOS) applica direttamente la rotazione al frame trasmesso
  // invece di trasmettere il frame raw + un bit metadata che Firefox poi ignora.
  // Risultato: TUTTI i receiver (Chrome, Firefox, Safari) vedono il video sempre dritto.
  // Soluzione presa da MiroTalk SFU (RoomClient.js).
  const routerCaps = res.routerRtpCapabilities;
  if (routerCaps && Array.isArray(routerCaps.headerExtensions)) {
    routerCaps.headerExtensions = routerCaps.headerExtensions.filter(
      (ext) => ext.uri !== 'urn:3gpp:video-orientation'
    );
  }
  await device.load({ routerRtpCapabilities: routerCaps });

  await createSendTransport();
  await createRecvTransport();
  _jlog('transports', { send: sendTransport?.id?.slice(0, 8), recv: recvTransport?.id?.slice(0, 8), existingPeers: res.peers.length });

  // Crea tile locale con stato corretto da pre-join
  initLocalMedia(micMuted, camOff);

  // ⭐ 1.5.8: fra la risposta del server e questo punto passano i caricamenti
  // qui sopra (anche secondi su rete lenta): chi è uscito nel frattempo non va
  // ricreato, e la propria connessione vecchia non è mai un altro partecipante
  res.peers = (res.peers || []).filter(p => p && p.id !== socket.id && !_gonePeers.has(p.id));

  // Aggiungi peer esistenti
  res.peers.forEach((peer) => {
    peers.set(peer.id, peer);
    if (!peer.secondScreen) createTile(peer.id, peer.displayName);
    // ⭐ FIX: applica TUTTO lo stato iniziale del peer, non solo il mute.
    // Prima la mano alzata di chi era già in stanza non si vedeva entrando,
    // e lo stato "camera spenta" non veniva forzato (restava video vuoto).
    setTileMuted(peer.id, peer.audioMuted);
    setTileHand(peer.id, peer.handRaised);
    if (peer.videoOff) setTileVideo(peer.id, null, false);
  });
  updatePeerCount();
  refreshParticipants();
  window.TdtHands?.load(res.peers, res.serverNow); // 1.8.0: coda delle mani in ordine d'arrivo
  res.chatHistory.forEach(appendChatMessage);
  window.TdtPolls?.load(res.polls || []);
  window.TdtPolls?.setBoard?.(res.quizBoard); // 1.10.0: classifica dei quiz già rivelati
  window.TdtMediaShare?.load(res.media);      // 1.10.0: video di YouTube già in corso
  window.TdtRoom110?.joined(res);             // 1.10.0: password (organizzatori) e statistiche di qualità
  // Disegni già presenti sugli schermi condivisi + regole della stanza
  window.__policy = res.policy || window.__BRAND?.rooms || {};
  window.__isHostRole = !!res.isHostRole;
  window.TdtChat?.load(res.chat || null); // 1.8.2: fissati e reazioni per chi entra in ritardo
  window.TDTActivities?.load(res.activities || null); // 1.8.0: timer in corso e domande per chi entra tardi
  window._tdRoomRules = res.rules || null;
  window.TdtLobby?.load(res.lobby || [], res.rules || null);
  window.TdtCallSettings?.onRules(res.rules || null);
  if (annotator) { annotator.setSelf(socket.id, res.isHostRole); annotator.loadSnapshot(res.annotations, res.annOpen); }
  _applyPolicyUi();

  // Produce audio e video
  if (!micMuted) await produceAudio();
  if (!camOff) await produceVideo();
  _jlog('produced', { audioProducer: !!producers.get('audio'), videoProducer: !!producers.get('video') });

  // Consuma producer esistenti
  for (const peer of res.peers) {
    for (const prod of peer.producers || []) {
      await consume(prod.id, peer.id, prod.kind, prod.appData);
    }
  }
  await _drainPendingConsumes();
  _jlog('joinComplete', { consumers: consumers.size, pendingDrained: true });
  _mountRoomShapes();
  _initControlsBarFit();
  let _nAudio = 0; consumers.forEach((c) => { if (c.kind === 'audio') _nAudio++; });
  _mediaDiag('join', { n: consumers.size, audio: _nAudio, ms: Date.now() - _t0 });
}

// ⭐ 1.6.0: sfondo a forme animate sotto la chiamata (dietro a tutto)
function _mountRoomShapes() {
  const c = document.querySelector('canvas.bg-shapes-room');
  if (!c || c._tdShapes || !window.TdtShapes) return;
  document.body.classList.add('room-shapes');
  window.TdtShapes.mount(c, 'room');
}

// ⭐ 1.6.0: se i tasti della barra non ci stanno (telefono stretto con
// "Presenta" e "Disegna" insieme) si stringono un po' (.cc-tight) invece di
// uscire dallo schermo. Si ricontrolla quando un tasto compare o sparisce.
function _fitControlsBar() {
  const cc = document.querySelector('.controls-bar .controls-center');
  if (!cc) return;
  cc.classList.remove('cc-tight');
  if (window.innerWidth > 820) return;
  const kids = [...cc.children].filter(k => k.offsetParent !== null);
  if (!kids.length) return;
  const r = cc.getBoundingClientRect();
  const a = kids[0].getBoundingClientRect().left, b = kids[kids.length - 1].getBoundingClientRect().right;
  if (a < r.left + 3 || b > r.right - 3 || cc.scrollWidth > cc.clientWidth + 1) cc.classList.add('cc-tight');
}
let _ccFitInit = false, _ccFitRaf = 0;
function _initControlsBarFit() {
  if (_ccFitInit) return;
  const cc = document.querySelector('.controls-bar .controls-center');
  if (!cc) return;
  _ccFitInit = true;
  const later = () => { cancelAnimationFrame(_ccFitRaf); _ccFitRaf = requestAnimationFrame(_fitControlsBar); };
  window.addEventListener('resize', later);
  new MutationObserver((muts) => { if (muts.some(m => m.target !== cc)) later(); })
    .observe(cc, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
  later();
}

// ─── Transports ──────────────────────────────────────────────────────────────
// ⭐ FIX audit: ICE restart con debounce. Su 'failed' restart immediato; su
// 'disconnected' aspetta 3s e restarta SOLO se ancora disconnesso (un 'disconnected'
// transitorio — blip wifi, switch rete — spesso si auto-recupera senza renegoziare).
const _iceRestartTimers = new WeakMap();
async function _doIceRestart(transport, label) {
  // ⭐ Se il socket è caduto, alla riconnessione la pagina viene ricaricata:
  // i transport attuali sono già morti lato server (peer rimosso) e chiedere
  // restartIce produce solo "[restartIce] ... Non in stanza" nei log.
  if (_wasDisconnected || !socket?.connected) {
    console.log(`[${label}] ICE restart saltato: socket caduto, reload in arrivo`);
    return;
  }
  try {
    const r = await socketEmit('restartIce', { transportId: transport.id });
    if (r.error) throw new Error(r.error);
    await transport.restartIce({ iceParameters: r.iceParameters });
    console.log(`[${label}] ICE restart OK`);
  } catch (e) { console.warn(`[${label}] ICE restart fallito:`, e?.message || e); }
}
function _handleIceState(transport, label, state) {
  console.log(`[${label}] connectionstate:`, state);
  // ⭐ Diagnostica: il server logga lo stato ICE visto dal CLIENT (vedi connlog.js)
  try { if (socket?.connected) socket.emit('clientIceState', { label, state }); } catch (e) { /* ignore */ }
  const prev = _iceRestartTimers.get(transport);
  if (prev) { clearTimeout(prev); _iceRestartTimers.delete(transport); }
  if (state === 'failed') {
    _doIceRestart(transport, label);
  } else if (state === 'disconnected') {
    const t = setTimeout(() => {
      _iceRestartTimers.delete(transport);
      if (transport.connectionState === 'disconnected') _doIceRestart(transport, label);
    }, 3000);
    _iceRestartTimers.set(transport, t);
  }
}

async function createSendTransport() {
  const { params, error } = await socketEmit('createWebRtcTransport', { direction: 'send' });
  if (error) throw new Error(error);
  const { iceServers, ...transportParams } = params;
  sendTransport = device.createSendTransport({ ...transportParams, iceServers });
  sendTransport.on('connect', async ({ dtlsParameters }, cb, eb) => {
    const r = await socketEmit('connectWebRtcTransport', { transportId: sendTransport.id, dtlsParameters });
    r.error ? eb(new Error(r.error)) : cb();
  });
  sendTransport.on('produce', async ({ kind, rtpParameters, appData }, cb, eb) => {
    const r = await socketEmit('produce', { transportId: sendTransport.id, kind, rtpParameters, appData });
    r.error ? eb(new Error(r.error)) : cb({ id: r.producerId });
  });
  // ⭐ FIX BUG 5: ICE restart automatico su disconnect.
  // Quando la rete fluttua (switch wifi/4G, galleria, vpn riconnect), il transport
  // va in 'disconnected'. Senza restartIce la connessione muore e l'utente deve
  // ri-joinare. Con restartIce mediasoup chiede nuovi ICE candidates al server e
  // ricostruisce la connettività in modo trasparente.
  sendTransport.on('connectionstatechange', (state) => _handleIceState(sendTransport, 'sendTransport', state));
}

async function createRecvTransport() {
  const { params, error } = await socketEmit('createWebRtcTransport', { direction: 'recv' });
  if (error) throw new Error(error);
  const { iceServers, ...transportParams } = params;
  recvTransport = device.createRecvTransport({ ...transportParams, iceServers });
  recvTransport.on('connect', async ({ dtlsParameters }, cb, eb) => {
    const r = await socketEmit('connectWebRtcTransport', { transportId: recvTransport.id, dtlsParameters });
    r.error ? eb(new Error(r.error)) : cb();
  });
  // ⭐ FIX BUG 5: stesso ICE restart sul recv transport.
  recvTransport.on('connectionstatechange', (state) => _handleIceState(recvTransport, 'recvTransport', state));
}

// ─── Producers ───────────────────────────────────────────────────────────────
// getUserMedia audio con fallback: se il microfono scelto non esiste più
// (cuffia USB/Bluetooth staccata) il vincolo `deviceId: {exact}` fallisce per
// sempre → si passa al microfono predefinito e si azzera la selezione.
async function _getMicStream(deviceId) {
  const build = (id) => window._tdmeetBuildAudioConstraints
    ? window._tdmeetBuildAudioConstraints(id)
    : { echoCancellation: window._tdmeetAec ? window._tdmeetAec() : true, noiseSuppression: true, autoGainControl: true };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: build(deviceId) });
  } catch (e) {
    const n = e?.name || '';
    if (!deviceId || !(n === 'OverconstrainedError' || n === 'NotFoundError' || n === 'ConstraintNotSatisfiedError')) throw e;
    console.warn('[mic] dispositivo scelto non disponibile, passo al predefinito:', n);
    window._tdmeetSelectedAudio = null;
    try { localStorage.removeItem('vc_audioId'); } catch { }
    return await navigator.mediaDevices.getUserMedia({ audio: build(null) });
  }
}

// Track audio da trasmettere: quello pulito da RNNoise se l'utente l'ha
// attivato (devices.js → interruttore "Riduzione rumore avanzata"), altrimenti
// il microfono raw. In caso di errore si trasmette il raw e si avvisa.
async function _outgoingMicTrack() {
  const N = window.TdtNoise;
  if (!N || !localMicTrack) return localMicTrack;
  if (!N.enabled && !N.wanted()) return localMicTrack;
  try { return await N.enable(localMicTrack); }
  catch (e) { console.warn('[rnnoise]', e); N.setWanted(false); showToast?.('Riduzione rumore avanzata non disponibile su questo browser', 3500); return localMicTrack; }
}

// ⭐ 1.5.4: la riduzione rumore aspetta che il browser sblocchi il motore audio
// (primo tocco sulla pagina); intanto si trasmette il microfono normale. Appena
// il motore parte, il producer passa al microfono filtrato.
document.addEventListener('tdt:rnnoise-running', async () => {
  const p = producers.get('audio'), N = window.TdtNoise;
  if (!p || p.closed || !N?.enabled || !N.outputTrack) return;
  try { await p.replaceTrack({ track: N.outputTrack }); _jlog('rnnoise attivo', {}); }
  catch (e) { console.warn('[rnnoise] passaggio al microfono filtrato fallito', e); }
});

let _audioProducing = null; // lock: più entry-point (bottone, Riprova, recovery) non devono creare due producer
async function produceAudio() {
  if (_audioProducing) return _audioProducing;
  _audioProducing = _produceAudioInner().finally(() => { _audioProducing = null; });
  return _audioProducing;
}
async function _produceAudioInner() {
  const existing = producers.get('audio');
  if (existing && !existing.closed) {
    if (existing.track && existing.track.readyState !== 'ended') return; // già in trasmissione
    closeProducer('audio'); // producer con track morto: lo si ricrea pulito
  }
  // FIX: se non abbiamo un mic track valido (prejoin con stream senza audio,
  // track ended dopo getUserMedia, ecc.), tenta un getUserMedia di fallback
  // invece di entrare silenziosi senza nessun avviso all'utente.
  if (!localMicTrack || localMicTrack.readyState === 'ended') {
    console.warn('[produceAudio] mic track mancante o ended, fallback getUserMedia');
    try {
      const audioDeviceId = window._tdmeetSelectedAudio || (prejoin && prejoin.selectedAudio);
      const fallback = await _getMicStream(audioDeviceId);
      const track = fallback.getAudioTracks()[0];
      if (!track) throw new Error('Nessun audio track ottenuto dal fallback');
      localMicTrack = track;
      window._localMicTrack = track;
      track.enabled = !micMuted;
      // Aggiungi al rawCamStream così speaking detection e device switch funzionano
      // (1.5.2: se al prejoin non c'era nessuno stream lo creiamo qui, altrimenti
      // registrazione e indicatore "sta parlando" non vedevano il microfono)
      if (!rawCamStream) { rawCamStream = new MediaStream(); if (deviceSelector) deviceSelector.rawStream = rawCamStream; }
      rawCamStream.getAudioTracks().forEach(t => { try { t.stop(); rawCamStream.removeTrack(t); } catch { } });
      rawCamStream.addTrack(track);
      window._reinitSpeakingDetection?.();
      recorder?.refreshAudio?.();
      showToast?.('Microfono attivato');
    } catch (e) {
      console.error('[produceAudio] fallback fallito', e);
      setMicError("Permesso negato o microfono occupato. Premi “Riprova” dopo aver concesso l'accesso.");
      // pannello con i passaggi giusti (bloccato dal browser / dal sistema / occupato)
      window.PermBanner?.fromError(e, { onRetry: async () => { await produceAudio(); return !!producers.get('audio'); } });
      return;
    }
  }
  if (!localMicTrack) { setMicError('Nessun microfono rilevato.'); return; }
  let p;
  try {
    p = await sendTransport.produce({
      track: await _outgoingMicTrack(),
      codecOptions: {
        opusStereo: false,    // mono: dimezza la banda senza perdere qualità voce
        opusDtx: true,        // Discontinuous Transmission: non trasmette quando sei in silenzio
        opusFec: true,        // Forward Error Correction: recupera pacchetti persi
        opusNack: true,       // richiedi ritrasmissione pacchetti persi
        opusMaxPlaybackRate: 48000,
      },
      appData: { mediaType: 'audio' },
      // i track audio li fermiamo noi (cambio mic, recovery, uscita): con il default
      // replaceTrack/close fermerebbero il mic raw, che è anche la sorgente di RNNoise
      stopTracks: false,
    });
  } catch (e) {
    console.error('[produceAudio] produce fallito', e);
    setMicError('Errore di trasmissione audio. Premi “Riprova”.');
    return;
  }
  producers.set('audio', p);
  // ⭐ 1.5.2: se nel frattempo l'utente è muto (permesso concesso dopo, "Riprova"
  // dal banner) il producer nasce in pausa: prima gli altri lo sentivano mentre
  // tutti, lui compreso, vedevano l'icona del muto
  if (micMuted) { try { p.pause(); socket?.emit('pauseProducer', { producerId: p.id }); } catch (_) { } }
  if (localMicTrack) localMicTrack.enabled = !micMuted;
  clearMicError(); // audio in trasmissione: rimuovi eventuale banner d'errore
  _jlog('produceAudio OK', { producerId: p.id?.slice(0, 8), track: localMicTrack?.label, muted: micMuted });
  p.on('transportclose', () => producers.delete('audio'));
  // ⭐ Auto-recovery: se il mic muore (cuffie staccate, app rubato il device, ecc.) prova a riprenderlo
  p.on('trackended', async () => {
    console.warn('[produceAudio] trackended → tento recovery automatico');
    closeProducer('audio');
    showToast('Microfono disconnesso — provo a riconnettere…', 2000);
    // Aspetta che il sistema rilasci il device, poi retry
    await new Promise(r => setTimeout(r, 800));
    try {
      const s = await _getMicStream(window._tdmeetSelectedAudio);
      const newTrack = s.getAudioTracks()[0];
      if (!newTrack) throw new Error('no track');
      // Sostituisci nel rawCamStream
      rawCamStream?.getAudioTracks().forEach(t => { try { t.stop(); rawCamStream.removeTrack(t); } catch { } });
      rawCamStream?.addTrack(newTrack);
      localMicTrack = newTrack;
      window._localMicTrack = newTrack;
      newTrack.enabled = !micMuted; // 1.5.2: da muti, il nuovo track resta muto (registrazione, "sta parlando")
      // Riproduci e ri-inizializza speaking detection
      window._reinitSpeakingDetection?.();
      recorder?.refreshAudio?.();
      if (micMuted) startMuteWarningDetection();
      // Se non eravamo in mute, ricrea il producer
      const wasMuted = micMuted;
      if (!wasMuted && device?.loaded && sendTransport) {
        await produceAudio();
        showToast('✅ Microfono riconnesso', 2500);
      }
    } catch (e) {
      console.error('[produceAudio recovery]', e);
      setMicError('Microfono perso. Ricollega il dispositivo e premi “Riprova”.');
    }
  });
}

// Track video da trasmettere: canvas dell'effetto viso o dello sfondo se
// attivi, altrimenti la camera raw. Prima produceVideo mandava SEMPRE il raw:
// entrando con camera spenta, attivando la sfocatura e poi accendendo la camera
// gli altri vedevano la stanza NON sfocata mentre il bottone diceva "sfondo attivo".
function _currentOutgoingVideoTrack() {
  const live = t => t && t.readyState === 'live' ? t : null;
  return live(faceEffects?.outputStream?.getVideoTracks()[0])
      || live(backgroundEffect?.outputStream?.getVideoTracks()[0])
      || live(localCamTrack);      // 1.5.8: un track terminato non si trasmette (prima sì → errore e "Riprova" a vuoto)
}

// ⭐ 1.5.8 — videocamera presa da un'altra app (FaceTime, Zoom, Teams…) e poi
// rilasciata. Il browser chiude o ammutolisce il flusso della camera; prima,
// riaccendendo dalla barra, si riprovava a trasmettere il flusso morto: errore,
// e "Riprova" falliva sempre finché non si ricaricava la pagina.
// La camera "vera". Con sfondo o effetto viso attivo NON è localCamTrack: quando
// il producer passa al canvas dell'effetto, mediasoup chiude il track sostituito
// (localCamTrack risulta 'ended' per progetto) e l'effetto lavora su una sua copia.
function _camSourceTrack() {
  if (_hasVideoEffect()) {
    const c = (backgroundEffect && _bgCurrentType && _bgCurrentType !== 'none') ? backgroundEffect._sourceTrackClone : faceEffects?._sourceTrackClone;
    if (c) return c;
  }
  return localCamTrack;
}
function _camLive() { const t = _camSourceTrack(); return !!(t && t.readyState === 'live' && !t.muted); }
async function _reopenRawCamera(deviceId) {
  const vid = deviceId || _camSourceTrack()?.getSettings?.()?.deviceId || localCamTrack?.getSettings?.()?.deviceId || _camHealth.deviceId || window._tdmeetSelectedVideo || (prejoin && prejoin.selectedVideo) || null;
  const cons = (typeof window._tdmeetBuildVideoConstraints === 'function')
    ? { video: window._tdmeetBuildVideoConstraints(vid) }
    : { video: vid ? { deviceId: { ideal: vid }, width: { ideal: 1280 }, height: { ideal: 720 } } : { width: { ideal: 1280 }, height: { ideal: 720 } } };
  const ns = await navigator.mediaDevices.getUserMedia(cons);
  const nt = ns.getVideoTracks()[0];
  if (!nt) throw new Error('no track');
  if (!rawCamStream) { rawCamStream = new MediaStream(); if (deviceSelector) deviceSelector.rawStream = rawCamStream; }
  rawCamStream.getVideoTracks().forEach(t => { try { t.stop(); rawCamStream.removeTrack(t); } catch (_) { } });
  rawCamStream.addTrack(nt);
  try { nt.contentHint = 'motion'; } catch (_) { }
  localCamTrack = nt;
  _watchCamEnd(nt);
  return nt;
}
// Sfondo / effetti viso lavorano su una COPIA del flusso della camera: morta la
// camera, la copia è morta e il canvas resta fermo sull'ultima immagine. Si
// ricostruiscono dalla camera riaperta (così non esce mai il video senza sfondo).
async function _rebuildEffectsFromRaw() {
  try {
    if (backgroundEffect && _bgCurrentType && _bgCurrentType !== 'none') {
      const t = _bgCurrentType, u = _bgCurrentUrl;
      try { backgroundEffect.stop(); } catch (_) { }
      backgroundEffect = null;
      await _applyBackgroundImpl(t, u);
    } else if (faceEffects && (_currentFaceEffectId || _currentStyle)) {
      const fx = _currentFaceEffectId, st = _currentStyle;
      try { faceEffects.stop(); } catch (_) { }
      faceEffects = null;
      if (st) await _applyStyleImpl(st);
      if (fx) await _applyFaceEffectImpl(fx);
    }
  } catch (e) { console.warn('[camera] effetto non ricostruito', e?.message || e); }
}
function _hasVideoEffect() {
  return !!((backgroundEffect && _bgCurrentType && _bgCurrentType !== 'none') || (faceEffects && (_currentFaceEffectId || _currentStyle)));
}
// Chiude i flussi della camera rimasti appesi (muti/bloccati): se restano aperti
// il browser riusa la stessa sorgente bloccata per la richiesta nuova.
function _stopCamSources() {
  try { rawCamStream?.getVideoTracks().forEach(t => { try { t.stop(); } catch (_) { } }); } catch (_) { }
  try { backgroundEffect?._sourceTrackClone?.stop(); } catch (_) { }
  try { faceEffects?._sourceTrackClone?.stop(); } catch (_) { }
}
// Riaccensione dalla barra con il producer ancora in piedi (in pausa).
async function _reviveCamera(p) {
  if (_camLive()) return true;
  const did = _camHealth.deviceId;
  try {
    _stopCamSources();
    const nt = await _reopenRawCamera(did);
    if (_hasVideoEffect()) await _rebuildEffectsFromRaw();     // rimette lui il canvas nel producer
    else if (p && !p.closed) await p.replaceTrack({ track: nt });
    _camHealth.mutedSince = 0; window.PermBanner?.notice('camMuted', false);
    console.log('[camera] riaperta dopo blocco:', nt.getSettings?.());
    return true;
  } catch (e) {
    console.warn('[camera] riapertura fallita', e?.name || e);
    setCamError('La videocamera è ancora usata da un\'altra app (FaceTime, Zoom…). Torna da sola appena è libera, oppure premi "Riprova".');
    _camAutoStart(did);
    return false;
  }
}

// ⭐ 1.5.8 — RITORNO AUTOMATICO della videocamera. Persa per una causa esterna
// (FaceTime/Zoom l'hanno presa, cavo staccato) mentre era accesa: si riprova da
// soli ogni 3 s (dopo 2 minuti ogni 10 s), solo a pagina visibile, sempre sulla
// STESSA camera (mai un'altra al suo posto). Appena è libera torna in onda, con
// sfondo/effetto se c'era. Pulsante e "Riprova" restano utilizzabili; spegnendo
// la camera di proposito i tentativi si fermano.
const _camAuto = { on: false, busy: false, timer: null, since: 0, deviceId: null, bound: false };
function _camAutoStart(deviceId) {
  _camAuto.deviceId = deviceId || _camAuto.deviceId || _camHealth.deviceId || null;
  if (!_camAuto.on) { _camAuto.on = true; _camAuto.since = Date.now(); }
  if (!_camAuto.bound) {
    _camAuto.bound = true;
    document.addEventListener('visibilitychange', () => { if (_camAuto.on && document.visibilityState === 'visible') _autoCamTry(); });
    navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (_camAuto.on) setTimeout(_autoCamTry, 800); });
  }
  _camAutoSchedule();
}
function _camAutoStop() { _camAuto.on = false; clearTimeout(_camAuto.timer); _camAuto.timer = null; }
function _camAutoSchedule() {
  clearTimeout(_camAuto.timer);
  if (!_camAuto.on) return;
  const wait = Date.now() - _camAuto.since < 120000 ? 3000 : 10000;
  _camAuto.timer = setTimeout(async () => { await _autoCamTry(); _camAutoSchedule(); }, wait);
}
function _camUiOn() {
  document.getElementById('btnCamera')?.classList.remove('off');
  document.querySelector('#btnCamera .icon-on')?.classList.remove('hidden');
  document.querySelector('#btnCamera .icon-off')?.classList.add('hidden');
  setTileVideo('local', rawCamStream, true);
  _restoreLocalVideo();
  socket?.emit('mediaState', { type: 'video', status: false });
  try { refreshParticipants(); } catch (_) { }
  clearCamError();
}
async function _autoCamTry() {
  if (!_camAuto.on || _camAuto.busy) return;
  if (!camOff) { _camAutoStop(); return; }                       // già tornata (pulsante o "Riprova")
  if (_leaving || document.visibilityState !== 'visible' || !socket?.connected || !device?.loaded || !sendTransport) return;
  if (document.getElementById('btnCamera')?.disabled) return;    // l'utente sta già usando il pulsante
  _camAuto.busy = true;
  try {
    let nt;
    try { nt = await _reopenRawCamera(_camAuto.deviceId); }
    catch (_) { return; }                                         // ancora occupata: si riprova dopo
    await new Promise(r => setTimeout(r, 600));
    if (nt.readyState !== 'live' || nt.muted) {
      // aperta ma non manda immagini: si chiude tutto, così il prossimo tentativo riparte pulito
      _stopCamSources(); try { rawCamStream?.removeTrack(nt); } catch (_) { }
      return;
    }
    if (!_camAuto.on || !camOff) return;                          // nel frattempo l'utente ha fatto da sé
    if (_hasVideoEffect()) await _rebuildEffectsFromRaw();
    const p = producers.get('video');
    camOff = false;
    if (p && !p.closed) {
      if (!_hasVideoEffect()) await p.replaceTrack({ track: nt });
      p.resume(); socket?.emit('resumeProducer', { producerId: p.id });
    } else {
      await produceVideo({ quiet: true });
      if (!producers.get('video')) { camOff = true; return; }
    }
    try { faceEffects?.setPaused?.(false); backgroundEffect?.setPaused?.(false); } catch (_) { }
    _camUiOn();
    _camAutoStop();
    showToast('Videocamera di nuovo attiva');
    console.log('[camera] tornata da sola:', nt.getSettings?.());
  } catch (e) {
    console.warn('[camera] ritorno automatico', e?.message || e);
  } finally { _camAuto.busy = false; }
}

// Anteprima locale coerente con quello che si trasmette (effetto / sfondo / raw).
function _restoreLocalVideo() {
  const _lv = document.getElementById('video-local');
  if (!_lv || !rawCamStream) return;
  const _camIsOff = document.getElementById('btnCamera')?.classList.contains('off');
  if (_camIsOff) return;
  const _av = document.getElementById('avatar-local');
  const t = _currentOutgoingVideoTrack();
  if (t && t !== localCamTrack) _lv.srcObject = new MediaStream([t]);
  else _lv.srcObject = rawCamStream;
  _lv.style.display = 'block';
  if (_av) _av.style.display = 'none';
}
window._tdRestoreLocalVideo = _restoreLocalVideo;

async function produceVideo(opts = {}) {
  let track = _currentOutgoingVideoTrack();
  // ⭐ 1.5.2: nessun track vivo (camera negata al prejoin, poi consentita;
  // camera staccata e ricollegata): prima "Riprova" falliva per sempre, ora
  // si riapre la camera come fa già il microfono.
  // ⭐ 1.5.8: anche quando c'è ma è morto o muto (camera presa da FaceTime e
  // poi rilasciata), e con sfondo/effetto attivo si ricostruisce dalla camera nuova
  if (!track || !_camLive()) {
    try {
      const nt = await _reopenRawCamera();
      if (_hasVideoEffect()) await _rebuildEffectsFromRaw();
      track = _currentOutgoingVideoTrack() || nt;
    } catch (e) {
      console.warn('[produceVideo] camera non disponibile', e?.name || e);
      if (opts.quiet) return;                                     // tentativo automatico: niente pannelli
      setCamError('Nessuna videocamera rilevata.');
      window.PermBanner?.fromError?.(e, { onRetry: async () => { await produceVideo(); return !!producers.get('video'); } });
      return;
    }
  }
  track = window.TdtVision?.wrapVideo(track) || track; // 1.10.0: inquadratura automatica (se accesa)
  let p;
  try {
    p = await sendTransport.produce({
      track,
      // Simulcast 3 layer con resilienza su banda scarsa.
      // r0 = base (270p, 150 kbps) - sopravvive anche su 3G debole
      // r1 = medio (540p, 600 kbps) - standard
      // r2 = alto (1080p, 2 Mbps) - qualità max se rete buona
      // ⭐ FIX BUG 7: scalabilityMode L1T3 (sintassi standard SVC per simulcast classico
      // VP8/H264: 1 spatial layer, 3 temporal layer). Prima usavo S1T3 che è una
      // sintassi non standard — funziona ma alcuni handler mediasoup-client (Firefox 120+)
      // emettono warning e in casi rari ricadono su L1T1 azzerando i temporal layer.
      encodings: [
        { rid: 'r0', maxBitrate: 150000, scaleResolutionDownBy: 4, scalabilityMode: 'L1T3' },
        { rid: 'r1', maxBitrate: 600000, scaleResolutionDownBy: 2, scalabilityMode: 'L1T3' },
        { rid: 'r2', maxBitrate: 2000000, scaleResolutionDownBy: 1, scalabilityMode: 'L1T3' },
      ],
      codecOptions: {
        videoGoogleStartBitrate: 400,    // parte conservativo, sale se la rete regge
        videoGoogleMinBitrate: 100,      // non scende sotto 100 kbps
        videoGoogleMaxBitrate: 2500,     // cap superiore 2.5 Mbps per 1080p
      },
      appData: { mediaType: 'video' },
    });
  } catch (e) {
    console.error('[produceVideo] produce fallito', e);
    setCamError('Errore di trasmissione video. Premi “Riprova”.');
    return;
  }
  producers.set('video', p);
  window.TdtVision?.hookProducer(p); // 1.10.0: anche i cambi di camera ed effetto passano dall'inquadratura
  clearCamError();
  _jlog('produceVideo OK', { producerId: p.id?.slice(0, 8) });
  p.on('transportclose', () => producers.delete('video'));
  p.on('trackended', () => _onCamEnded());
}

// Camera terminata (staccata, o presa da un'altra app): producer chiuso e
// pulsante spento; riaccendendo si riapre la camera (vedi produceVideo).
function _onCamEnded() {
  if (!producers.get('video') && camOff) return;   // già gestita
  const _did = _camHealth.deviceId;
  {
    closeProducer('video'); showToast('Camera disconnessa');
    setCamError('La videocamera si è fermata: forse la sta usando un\'altra app (FaceTime, Zoom…) o è stata staccata. Torna da sola appena è libera, oppure premi "Riprova".');
    _camAutoStart(_did);
    window.PermBanner?.notice('camMuted', false);
    // 1.5.2: UI e altri allineati (prima il bottone restava "acceso" a camera morta)
    if (!camOff) {
      camOff = true;
      socket?.emit('mediaState', { type: 'video', status: true });
      const b = document.getElementById('btnCamera'); b?.classList.add('off');
      document.querySelector('#btnCamera .icon-on')?.classList.add('hidden');
      document.querySelector('#btnCamera .icon-off')?.classList.remove('hidden');
      setTileVideo('local', rawCamStream, false);
      refreshParticipants();
    }
  }
}

async function produceScreen() {
  if (_screenStarting || producers.has('screen')) return;
  _screenStarting = true;
  try { await _produceScreenInner(); }
  finally { _screenStarting = false; }
}
let _screenStarting = false;
let _screenTransport = null;

async function _produceScreenInner() {
  // 1.10.0: un video/audio dal computer arriva già pronto (mediashare.js) → niente selettore dello schermo
  const _file = window._tdPendingScreen?._tdtFile ? window._tdPendingScreen : null;
  if (!_file && !navigator.mediaDevices?.getDisplayMedia) {
    showToast('Questo dispositivo non permette di condividere lo schermo dal browser. Usa un computer.', 4500);
    return;
  }
  if (!socket?.connected || !device?.loaded) return; // 1.5.2: non ancora in stanza
  let screenStream;
  try {
    // Safari: con vincoli di risoluzione cattura a bassa qualità (schermo
    // sfocato per tutti) → si lascia la risoluzione nativa del browser.
    const _isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);
    // 1.8.0: «Entra e presenta» — lo schermo è stato scelto nel pre-ingresso (gesto dell'utente)
    const _pre = window._tdPendingScreen; window._tdPendingScreen = null;
    screenStream = (_pre && _pre.getVideoTracks()[0]?.readyState === 'live') ? _pre : await navigator.mediaDevices.getDisplayMedia(_isSafari ? { video: true, audio: true } : {
      // cursor:'always' → il mouse del relatore è sempre nel video condiviso
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 15 }, cursor: 'always' },
      ...(window.TdtScreenAudio?.captureOpts() || { audio: true }), // 1.8.7: audio di scheda/sistema senza filtri da voce
    });
  } catch { showToast('Condivisione schermo annullata'); return; }

  // ⭐ FIX R11: prima effetti/sfondo venivano spenti PRIMA del selettore del
  // browser → se l'utente annullava, restavano spenti per sempre. Ora solo
  // dopo che la cattura è partita davvero.
  window._savedFaceEffectId = _currentFaceEffectId || null;
  window._savedBgType = (_bgCurrentType && _bgCurrentType !== 'none') ? _bgCurrentType : null;
  window._savedBgUrl = window._savedBgType ? _bgCurrentUrl : null;
  if (window._savedFaceEffectId) {
    try { await applyFaceEffect('none'); } catch (e) { console.warn('[screen] off faceEffect fallito', e); }
  }
  if (window._savedBgType) {
    try { await applyBackground('none', null); } catch (e) { console.warn('[screen] off bg fallito', e); }
  }

  const screenTrack = screenStream.getVideoTracks()[0];
  // Suggerisce all'encoder di privilegiare nitidezza del testo sulla fluidità (1.10.0: per un video la fluidità)
  try { if ('contentHint' in screenTrack) screenTrack.contentHint = _file ? 'motion' : 'detail'; } catch { }
  window._tdScreenStream = screenStream;
  const { params, error } = await socketEmit('createWebRtcTransport', { direction: 'send', isScreenShare: true });
  if (error) {
    // ⭐ FIX R11: senza stop il browser continuava a catturare lo schermo
    try { screenStream.getTracks().forEach(t => t.stop()); } catch { }
    window._tdScreenStream = null;
    await _restoreSavedEffects();
    showToast('Errore condivisione schermo'); return;
  }

  // FIX: stesso destructuring iceServers del transport normale, altrimenti mediasoup ignora i STUN/TURN
  const { iceServers: ssIceServers, ...ssTransportParams } = params;
  const st = device.createSendTransport({ ...ssTransportParams, iceServers: ssIceServers });
  _screenTransport = st;
  st.on('connect', async ({ dtlsParameters }, cb, eb) => {
    const r = await socketEmit('connectWebRtcTransport', { transportId: st.id, dtlsParameters });
    r.error ? eb(new Error(r.error)) : cb();
  });
  st.on('produce', async ({ kind, rtpParameters, appData }, cb, eb) => {
    const r = await socketEmit('produce', { transportId: st.id, kind, rtpParameters, appData });
    r.error ? eb(new Error(r.error)) : cb({ id: r.producerId });
  });
  // ⭐ FIX BUG 5: ICE restart anche sul transport dello screen share. Senza, una
  // breve interruzione di rete durante una presentazione interrompeva la condivisione
  // permanentemente (lo user doveva ri-condividere manualmente).
  st.on('connectionstatechange', (state) => _handleIceState(st, 'screenTransport', state));

  let sp;
  try {
    sp = await st.produce({ track: screenTrack, appData: { mediaType: 'screen' } });
  } catch (e) {
    console.error('[screen] produce fallito', e);
    try { screenStream.getTracks().forEach(t => t.stop()); } catch { }
    window._tdScreenStream = null;
    _closeScreenTransport();
    await _restoreSavedEffects();
    showToast(/riservata/i.test(e?.message || '') ? e.message : 'Non è stato possibile avviare la condivisione dello schermo', 4000); return;
  }
  producers.set('screen', sp);

  // ⭐ FIX: produci anche l'audio dello schermo (tab/sistema) se presente.
  // Prima era catturato con audio:true ma mai trasmesso → condivisioni con audio mute.
  // stereo + no DTX perché è audio di sistema, non voce. NON viene agganciato all'ALO
  // server-side (filtra su mediaType==='audio') quindi non genera falsi "sta parlando".
  const screenAudioTrack = screenStream.getAudioTracks()[0];
  if (screenAudioTrack) {
    try {
      const sap = await st.produce({
        track: screenAudioTrack,
        codecOptions: { opusStereo: true, opusDtx: false },
        appData: { mediaType: 'screen-audio' },
      });
      producers.set('screen-audio', sap);
    } catch (e) { console.warn('[screen] produce audio schermo fallito', e?.message); }
  }
  document.getElementById('btnScreen').classList.add('active');
  document.dispatchEvent(new CustomEvent('td:screenshare', { detail: { active: true, file: !!_file } }));
  if (!_file) window.TdtScreenAudio?.started(screenStream, !!producers.get('screen-audio')); // 1.8.7 (1.10.0: non per i video dal computer)

  // ⭐ FIX mute-fantasma: dopo la raffica di eventi dello screen share, riafferma
  // lo stato REALE di mic e camera. Se un 'peerMediaState' precedente è stato
  // droppato dal rate limiter, gli altri ci vedevano mutati finché non
  // toccavamo il microfono.
  socket?.emit('mediaState', { type: 'audio', status: micMuted });
  socket?.emit('mediaState', { type: 'video', status: camOff });

  const screenTile = document.createElement('div');
  screenTile.className = 'video-tile screenshare local';
  screenTile.dataset.peerId = 'local-screen';
  screenTile.innerHTML = `<video autoplay muted playsinline style="object-fit:contain;background:#000;transform:none;"></video><span class="tile-name-always">${_file ? 'Il tuo video' : 'Il tuo schermo'}</span>`;
  // FIX: new MediaStream([track]) evita il bug Chrome schermo nero in anteprima locale
  screenTile.querySelector('video').srcObject = new MediaStream([screenTrack]);
  document.getElementById('videoGrid').prepend(screenTile);
  // Metti lo screen share come main spotlight automaticamente
  _spotlightPeer = 'local-screen';
  updateGridLayout();
  annotator?.attach(socket.id, screenTile, screenTile.querySelector('video'), { ownerName: DISPLAY_NAME });
  if (!_file && !localStorage.getItem('tdt_present_hint')) {
    localStorage.setItem('tdt_present_hint', '1');
    showToast('Stai presentando. Premi "Disegna" per evidenziare o usare il puntatore laser.', 5000);
  }

  screenTrack.addEventListener('ended', () => stopScreenShare());
  sp.on('transportclose', () => stopScreenShare({ transportGone: true }));
}

// 1.8.7: audio della presentazione da un dispositivo d'ingresso (es. BlackHole sul
// Mac per far sentire DaVinci o un programma): stesso canale dell'audio dello
// schermo, stereo e senza i filtri pensati per la voce
window._tdSetScreenAudioTrack = async function (track) {
  if (!_screenTransport || !producers.has('screen')) throw new Error('Prima avvia la presentazione');
  if (producers.has('screen-audio')) closeProducer('screen-audio');
  const sap = await _screenTransport.produce({ track, codecOptions: { opusStereo: true, opusDtx: false }, appData: { mediaType: 'screen-audio' } });
  producers.set('screen-audio', sap);
  return true;
};
// «Presenta di nuovo con l'audio»: prima si sceglie cosa presentare (finché vale il clic),
// poi si ferma la presentazione vecchia e parte la nuova con lo schermo scelto
// (_tdPendingScreen, come «Entra e presenta»). Se si annulla la scelta, quella in corso resta.
window._tdRestartScreenShare = async function () {
  let st = null;
  try {
    // stessi vincoli di _produceScreenInner (Safari: risoluzione nativa)
    const _isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);
    st = await navigator.mediaDevices.getDisplayMedia(_isSafari ? { video: true, audio: true } : {
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 15 }, cursor: 'always' },
      ...(window.TdtScreenAudio?.captureOpts() || { audio: true }),
    });
  } catch { showToast('Condivisione schermo annullata'); return; }
  await stopScreenShare();
  window._tdPendingScreen = st;
  await produceScreen();
  if (window._tdPendingScreen === st) { window._tdPendingScreen = null; try { st.getTracks().forEach(t => t.stop()); } catch { } }
};

// ⭐ FIX R11: UN solo percorso di stop. Prima c'erano 3 copie divergenti
// (pulsante, 'ended' del browser, transportclose): il pulsante ripristinava la
// camera RAW ignorando sfondo/effetto, e il transport dedicato restava aperto.
let _screenStopping = false;
async function stopScreenShare({ transportGone = false } = {}) {
  if (_screenStopping) return;
  if (!producers.has('screen') && !window._tdScreenStream && !document.querySelector('[data-peer-id="local-screen"]')) return;
  _screenStopping = true;
  try {
    if (transportGone) { producers.delete('screen'); producers.delete('screen-audio'); }
    else {
      closeProducer('screen');
      if (producers.has('screen-audio')) closeProducer('screen-audio');
    }
    try { window._tdScreenStream?.getTracks().forEach(t => t.stop()); } catch { }
    window._tdScreenStream = null;
    window.TdtScreenAudio?.stopped(); // 1.8.7: audio da un dispositivo (es. BlackHole) e avvisi
    _closeScreenTransport();
    if (socket?.id) annotator?.detach(socket.id);
    document.querySelector('[data-peer-id="local-screen"]')?.remove();
    if (_spotlightPeer === 'local-screen') _spotlightPeer = null; // non buttare via un pin manuale precedente
    updateGridLayout();
    window._tdRestoreLocalVideo?.();
    document.getElementById('btnScreen')?.classList.remove('active');
    document.dispatchEvent(new CustomEvent('td:screenshare', { detail: { active: false } }));
    if (socket?.connected) {
      socket.emit('mediaState', { type: 'audio', status: micMuted });
      socket.emit('mediaState', { type: 'video', status: camOff });
    }
    await _restoreSavedEffects();
  } finally { _screenStopping = false; }
}

function _closeScreenTransport() {
  const t = _screenTransport; _screenTransport = null;
  if (!t) return;
  try { if (socket?.connected) socket.emit('closeTransport', { transportId: t.id }); } catch { }
  try { if (!t.closed) t.close(); } catch { }
}

async function _restoreSavedEffects() {
  if (window._savedFaceEffectId) {
    const id = window._savedFaceEffectId; window._savedFaceEffectId = null;
    try { await applyFaceEffect(id); } catch (e) { console.warn('[screen] restore faceEffect', e); }
  }
  if (window._savedBgType) {
    const t = window._savedBgType, u = window._savedBgUrl;
    window._savedBgType = null; window._savedBgUrl = null;
    try { await applyBackground(t, u); } catch (e) { console.warn('[screen] restore bg', e); }
  }
}

function closeProducer(label) {
  const p = producers.get(label); if (!p) return;
  socket.emit('closeProducer', { producerId: p.id });
  p.close(); producers.delete(label);
}

// ─── Consumers ───────────────────────────────────────────────────────────────
// ⭐ FIX race "audio/video doppio": un producer può arrivare sia nella risposta di
// join sia via 'newProducer' → senza guard si creano due consumer sullo stesso
// producer. Il Set agisce da lock sincrono (add PRIMA di qualsiasi await).
const _consumedProducers = new Set();
// ⭐ 1.5.8: producer chiusi. Se la chiusura arriva MENTRE lo si sta ricevendo
// (consume in corso), prima il consumer nasceva dopo e restava orfano: video
// fermo/nero nel riquadro e un flusso morto in più (camera che va e torna).
const _closedProducers = new Set();
// ⭐ FIX race al join: il server ci mette nella stanza PRIMA che il client abbia
// caricato il device e creato il recv transport. Un 'newProducer' arrivato in
// quella finestra veniva scartato per sempre (peer senza audio/video finché non
// ri-produceva). Ora si accoda e si consuma appena i transport sono pronti.
const _pendingConsumes = [];
async function _drainPendingConsumes() {
  while (_pendingConsumes.length) {
    const c = _pendingConsumes.shift();
    try { await consume(c.producerId, c.peerId, c.kind, c.appData); } catch (e) { console.warn('[consume pending]', e); }
  }
}
async function consume(producerId, peerId, kind, appData) {
  if (!device?.loaded || !recvTransport) {
    if (!_pendingConsumes.some(c => c.producerId === producerId)) _pendingConsumes.push({ producerId, peerId, kind, appData });
    return;
  }
  if (_consumedProducers.has(producerId)) return;
  _consumedProducers.add(producerId);

  const _fromName = () => (peers.get(peerId)?.displayName || '?') + (appData?.mediaType === 'screen-audio' || appData?.mediaType === 'screen' ? ' (schermo)' : '');
  const { params, error } = await socketEmit('consume', {
    producerId, producerPeerId: peerId, rtpCapabilities: device.rtpCapabilities,
  });
  if (error) {
    _consumedProducers.delete(producerId); console.error('[consume]', error);
    _mediaDiag('consume-error', { from: _fromName(), kind, err: String(error) });
    return;
  }
  if (_closedProducers.has(producerId)) { _consumedProducers.delete(producerId); return; } // chiuso nel frattempo

  let consumer;
  try {
    consumer = await recvTransport.consume(params);
  } catch (e) {
    _consumedProducers.delete(producerId);
    console.error('[consume] recvTransport.consume fallito', e);
    _mediaDiag('consume-error', { from: _fromName(), kind, err: e?.name || e?.message || 'consume' });
    return;
  }
  consumer.appData = { ...(consumer.appData || {}), producerId, producerPeerId: peerId, kind, mediaType: appData?.mediaType };
  consumers.set(consumer.id, consumer);
  await socketEmit('resumeConsumer', { consumerId: consumer.id });
  // chiuso mentre si collegava: niente consumer orfano né riquadro con un video morto
  if (_closedProducers.has(producerId)) {
    try { consumer.close(); } catch (_) { }
    consumers.delete(consumer.id); _consumedProducers.delete(producerId);
    return;
  }

  const stream = new MediaStream([consumer.track]);

  if (appData?.mediaType === 'screen') {
    _jlog('consume screen', { peer: peerId });
    let st = document.querySelector(`[data-peer-id="${peerId}-screen"]`);
    if (!st) {
      st = document.createElement('div');
      st.className = 'video-tile screenshare';
      st.dataset.peerId = `${peerId}-screen`;
      const name = peers.get(peerId)?.displayName || 'Partecipante';
      st.innerHTML = `<video autoplay playsinline muted style="object-fit:contain;background:#000;transform:none;"></video><span class="tile-name-always">Schermo di ${escapeHtml(name)}</span>`;
      document.getElementById('videoGrid').prepend(st);
      updateGridLayout();
      annotator?.attach(peerId, st, st.querySelector('video'), { ownerName: name });
      showToast(`${name} sta presentando lo schermo`, 2600);
    }
    const _sv = st.querySelector('video');
    _sv.srcObject = stream;
    _sv.muted = true;
    _sv.play?.().catch(() => { });
  } else if (kind === 'video') {
    const s = peerStreams.get(peerId) || {}; s.video = stream; peerStreams.set(peerId, s);
    const tileExists = !!document.getElementById(`video-${peerId}`);
    if (!peers.get(peerId)?.videoOff) setTileVideo(peerId, stream, true);
    _jlog('consume video', { peer: peerId, tileExists, videoOff: peers.get(peerId)?.videoOff });
    scheduleLayerUpdate(); // ⭐ ROUND 5: assegna subito il layer giusto al nuovo tile
  } else if (kind === 'audio') {
    // ⭐ FIX screen-audio: chiave distinta così l'audio dello schermo NON sovrascrive
    // l'<audio> del microfono dello stesso peer (entrambi devono suonare).
    const isScreenAudio = appData?.mediaType === 'screen-audio';
    const audioKey = isScreenAudio ? `${peerId}-screen` : peerId;
    const s = peerStreams.get(audioKey) || {}; s.audio = stream; peerStreams.set(audioKey, s);
    // ⭐ FIX R11: se il peer ri-produce (cambio mic, ri-attivazione) il vecchio
    // <audio> restava nel DOM e nella Map veniva solo sovrascritto → audio doppio/leak.
    const _oldAudio = window._tdmeetPeerAudios?.get(audioKey);
    if (_oldAudio) { try { _oldAudio.pause(); _oldAudio.srcObject = null; _oldAudio.remove(); } catch { } }
    const audio = new Audio();
    audio.srcObject = stream;
    audio.autoplay = true;
    audio.playsInline = true;
    // FIX: appendi al DOM (nascosto). I detached HTMLAudioElement su Safari e
    // su Chrome con autoplay restrittivo possono non riprodurre, e setSinkId
    // a volte fallisce silenziosamente. Attaccarli al body risolve entrambi.
    // ⭐ FIX iOS: NON usare display:none — iOS può rifiutarsi di riprodurre media
    // fuori dal render tree. Lo teniamo renderizzato ma invisibile e a costo zero.
    audio.style.cssText = 'position:absolute;width:0;height:0;opacity:0;pointer-events:none;';
    audio.dataset.peerId = audioKey;
    audio.dataset.tdmeetRemote = '1';
    audio.muted = _spkMuted; // 1.5.4: casse silenziate a parte (il microfono non c'entra)
    document.body.appendChild(audio);

    if (!window._tdmeetPeerAudios) window._tdmeetPeerAudios = new Map();
    window._tdmeetPeerAudios.set(audioKey, audio);
    window.TdtRoom110?.apply(audioKey, audio); // 1.10.0: volume scelto per questa persona e volume generale

    // ⭐ FIX Safari: applica speakerId se supportato (Chrome/Edge; Safari ignora)
    // 1.5.4: uscita scelta (o quella di sistema); se il dispositivo non c'è più
    // si torna a quella di sistema invece di restare muti
    window._tdmeetApplySink?.(audio).then((ok) => { if (!ok) _mediaDiag('sink-error', { from: _fromName(), err: 'fallback-sistema' }); });

    // ⭐ FIX Safari "non sento": Safari spesso NON emette 'loadedmetadata' per i
    // MediaStream remoti → se ci affidiamo solo a quell'evento, play() non parte mai.
    // Proviamo subito + su più eventi (idempotente) + retry temporizzati. Come ultima
    // spiaggia ri-attacchiamo lo stream (pattern preso da Jitsi AudioTrack).
    let _played = false;
    let _retries = 0;
    let _okSent = false;
    const _playedOk = () => {
      _played = true;
      if (_okSent) return; _okSent = true;
      _jlog('audio play OK', { peer: peerId, retries: _retries });
      _mediaDiag('play-ok', { from: _fromName(), retries: _retries });
      _checkAudioUnblocked();
    };
    // partito anche dopo (tocco dell'utente sul banner, retry): lo registriamo una volta
    audio.addEventListener('playing', _playedOk);
    const tryPlay = () => {
      if (_played) return;
      audio.play().then(_playedOk).catch((err) => {
        if (_retries === 0) {
          console.warn('[consume audio] play() bloccato — banner unblock', err?.name);
          _jlog('audio play BLOCKED', { peer: peerId, error: err?.name });
          _mediaDiag('play-blocked', { from: _fromName(), err: err?.name });
          showAudioUnblockBanner();
        }
        if (_retries < 3) {
          _retries++;
          setTimeout(tryPlay, 1000);
        } else if (!_played) {
          // Retry esauriti: ri-attacca lo stream e ritenta una volta
          _jlog('audio play reattach', { peer: peerId });
          try { audio.srcObject = stream; audio.play().then(() => { _played = true; }).catch(() => { }); } catch { }
        }
      });
    };
    tryPlay();
    audio.addEventListener('loadedmetadata', tryPlay, { once: true });
    audio.addEventListener('canplay', tryPlay, { once: true });
    // Se l'elemento va in errore, ri-attacca lo stream (pattern Jitsi _errorHandler)
    audio.addEventListener('error', () => {
      try { audio.srcObject = stream; audio.play().catch(() => { }); } catch { }
    });
    recorder?.refreshAudio();

    // ⭐ 1.5.1: l'audio arriva davvero? Dopo 8 s lo stream di chi non è muto deve
    // aver ricevuto dati. Se è a zero il problema è rete/ricezione, non il browser
    // (che invece si vede da 'play-blocked'): finisce nei log del server.
    const _consAt = Date.now();
    setTimeout(async () => {
      if (consumer.closed) return;
      if (!isScreenAudio && peers.get(peerId)?.audioMuted) return;
      try {
        const rep = await consumer.getStats();
        let bytes = 0;
        rep.forEach((s) => { if (s.type === 'inbound-rtp') bytes += (s.bytesReceived || 0); });
        if (bytes === 0) {
          _jlog('audio NO DATA', { peer: peerId });
          _mediaDiag('no-data', { from: _fromName(), ms: Date.now() - _consAt });
        }
      } catch (_) { }
    }, 8000);
  }

  // NB: gli eventi 'producerpause'/'producerresume' NON esistono su mediasoup-client
  // (solo sul Consumer server-side): il riallineamento autoritativo dell'icona mute
  // arriva ora dall'evento socket 'consumerProducerState' inoltrato dal server.


  consumer.on('transportclose', () => {
    consumers.delete(consumer.id);
    _consumedProducers.delete(consumer.appData?.producerId);
    _lastSentLayers.delete(consumer.id); // ⭐ ROUND 5
  });
}

const _remoteSpeakingRafs = new Map();
const _remoteSpeakingIntervals = new Map();
async function initRemoteSpeaking(peerId, stream, audioElement = null, consumer = null) {
  // ⭐ FIX BUG 9: speaking detection ora arriva dal server via 'activeSpeaker' / 'speakerSilence'
  // (vedi audioLevelObserver in Room.js). Niente più consumer.getStats() polling lato client,
  // niente più Web Audio analyser su stream remoti — tutto centralizzato sul SFU.
  // Questa funzione resta come no-op per compatibilità con i call site esistenti, e per
  // poter eventualmente attivare un fallback in futuro.
  return;
}

// ─── Recording ────────────────────────────────────────────────────────────────
function getRecorderVideoElements() {
  const elements = [];
  // 1.5.2: camera spenta (propria o altrui) → avatar, non un riquadro nero o
  // l'ultimo fotogramma congelato (il <video> nascosto tiene ancora lo stream)
  const vis = (v) => v && v.srcObject && v.style.display !== 'none' ? v : null;
  // 1.9.0: camere messe dentro lo schermo di chi presenta (screencam.js): non si ripetono nella griglia
  const _camIn = new Map();
  document.querySelectorAll('.video-tile.screenshare').forEach(tile => { const c = window.TdtScreenCam?.recordCam?.(tile); if (c) _camIn.set(c.id, c); });
  const lv = document.getElementById('video-local');
  if (lv && !_camIn.has('local')) elements.push({ videoEl: camOff ? null : vis(lv), label: DISPLAY_NAME + ' (Tu)' });
  peers.forEach((peer, peerId) => {
    const v = document.getElementById(`video-${peerId}`);
    if (v && !_camIn.has(peerId)) elements.push({ videoEl: peer.videoOff ? null : vis(v), label: peer.displayName });
  });
  // ⭐ Schermi condivisi: passo anche il "sid" della superficie, così il
  // registratore ci disegna sopra annotazioni e puntatore laser. Niente
  // ritaglio (contain): in registrazione lo schermo si deve vedere intero.
  document.querySelectorAll('.video-tile.screenshare').forEach(tile => {
    const el = tile.querySelector('video');
    if (!el || !el.srcObject) return;
    const pid = tile.dataset.peerId || '';
    const sid = pid === 'local-screen' ? socket?.id : pid.replace(/-screen$/, '');
    const who = pid === 'local-screen' ? DISPLAY_NAME : (peers.get(sid)?.displayName || '');
    elements.push({ videoEl: el, label: who ? `Schermo di ${who}` : 'Schermo condiviso', sid, contain: true, cam: window.TdtScreenCam?.recordCam?.(tile) || null });
  });
  return elements;
}
function getRecorderAudioStreams() {
  const streams = [];
  if (rawCamStream) { const s = new MediaStream(rawCamStream.getAudioTracks()); if (s.getAudioTracks().length > 0) streams.push(s); }
  peerStreams.forEach(s => { if (s.audio) streams.push(s.audio); });
  const fa = window.TdtMediaShare?.fileAudio?.(); if (fa) streams.push(fa); // 1.10.0: il video che condividi tu non passa dalle tue casse
  return streams;
}
async function startRecording() {
  if (isRecording || !window.MediaRecorder) return;
  recorder = new ClientRecorder();
  recorder.connect(getRecorderVideoElements, getRecorderAudioStreams);
  try {
    const mimeType = await recorder.start();
    isRecording = true;
    document.getElementById('btnRecord').classList.add('recording');
    document.getElementById('btnRecord').querySelector('.ctrl-label').textContent = 'Stop';
    document.getElementById('recIndicator').classList.add('visible');
    sounds.recStart();
    if (!window.TdtNotify?.rec('start')) showToast('⏺ Registrazione avviata');
    console.log('[recorder] codec:', mimeType);
  } catch (err) { console.error('[recorder]', err); showToast('Errore: ' + err.message); recorder = null; }
}
async function stopRecording() {
  if (!isRecording || !recorder) return;
  const r = recorder; recorder = null; isRecording = false;
  document.getElementById('btnRecord').classList.remove('recording');
  document.getElementById('btnRecord').querySelector('.ctrl-label').textContent = 'Registra';
  document.getElementById('recIndicator').classList.remove('visible');
  const _ntf = window.TdtNotify?.rec('stop'); // 1.8.2: scheda in basso a sinistra
  if (!_ntf) showToast('Salvataggio della registrazione…', 2000);
  await r.stop();            // aspetta che il file sia consegnato al download
  if (_ntf) _ntf.saved(); else showToast('Registrazione salvata ✓ — download in corso');
}

// ─── Uscita dalla stanza (con conferma; se si registra, prima salva) ─────────
// Gli ospiti finiscono sulla pagina di fine chiamata (/bye, o un URL esterno
// scelto nel pannello); organizzatori e utenti registrati tornano alla home.
function _isGuestUser() {
  return !!sessionStorage.getItem('tdmeet_guest_token') || window.__isHostRole === false;
}
function _byeDestination() {
  const bye = _publicSettings?.bye || window.__BRAND?.bye;
  // organizzatori e utenti registrati: direttamente alla home (prima '/' →
  // pagina di login → redirect alla home: due caricamenti di pagina di fila)
  if (!_isGuestUser()) return '/home';
  if (!bye || bye.enabled === false) return '/';
  // dati per la pagina (nome, host, durata, partecipanti) — niente nell'URL
  try {
    const hostPeer = [...peers.values()].find(p => p && p.isGuest === false);
    const everyone = [DISPLAY_NAME, ...[...peers.values()].map(p => p?.displayName)].filter(Boolean);
    sessionStorage.setItem('tdt_bye', JSON.stringify({
      name: DISPLAY_NAME, host: hostPeer?.displayName || '', roomId: ROOM_ID,
      durationSec: callStartTime ? Math.round((Date.now() - callStartTime) / 1000) : 0,
      participants: [...new Set(everyone)].slice(0, 12),
    }));
  } catch { }
  if (bye.mode === 'redirect' && /^https?:\/\//i.test(bye.redirectUrl || '')) return bye.redirectUrl;
  return '/bye';
}
function _leaveNow() {
  // risposta immediata al clic: mentre la pagina successiva si carica la
  // stanza non deve sembrare ancora attiva (prima veniva da cliccare due volte)
  _showLeavingOverlay();
  clearInterval(timerInterval);
  const dest = _byeDestination();
  try { rawCamStream?.getTracks().forEach(t => t.stop()); } catch { }
  try { socket?.disconnect(); } catch { }
  window.location.href = dest;
}
function _showLeavingOverlay() {
  if (document.getElementById('leavingOverlay')) return;
  const T = (x) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(x) : x;
  const o = document.createElement('div');
  o.id = 'leavingOverlay';
  o.className = 'leaving-overlay';
  o.innerHTML = '<div class="leaving-spinner"></div><div class="leaving-text"></div>';
  o.querySelector('.leaving-text').textContent = T('Stai uscendo dalla riunione…');
  document.body.appendChild(o);
  document.getElementById('btnLeave')?.setAttribute('disabled', '');
}
let _leaving = false;
function openLeaveDialog() {
  if (_leaving) return;
  let m = document.getElementById('leaveModal');
  if (!m) {
    m = document.createElement('div');
    m.id = 'leaveModal';
    m.className = 'leave-modal hidden';
    m.innerHTML = `
      <div class="leave-card" role="dialog" aria-modal="true" aria-labelledby="leaveTitle">
        <h3 id="leaveTitle">Vuoi uscire dalla riunione?</h3>
        <p class="leave-sub" id="leaveSub"></p>
        <div class="leave-actions">
          <button type="button" class="leave-btn leave-btn-ghost" id="leaveCancel">Resta</button>
          <button type="button" class="leave-btn leave-btn-danger" id="leaveOk">Esci</button>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', (e) => { if (e.target === m) closeLeaveDialog(); });
    m.querySelector('#leaveCancel').addEventListener('click', closeLeaveDialog);
    m.querySelector('#leaveOk').addEventListener('click', async () => {
      if (_leaving) return;
      _leaving = true;
      const ok = m.querySelector('#leaveOk');
      if (isRecording) {
        ok.disabled = true; ok.textContent = I18n?.t ? I18n.t('Salvo la registrazione…') : 'Salvo la registrazione…';
        try { await stopRecording(); } catch (_) { }
        await new Promise(r => setTimeout(r, 600)); // lascia partire il download prima di cambiare pagina
      }
      _leaveNow();
    });
  }
  const sub = m.querySelector('#leaveSub');
  const ok = m.querySelector('#leaveOk');
  ok.disabled = false;
  if (isRecording) {
    sub.textContent = 'Stai registrando: la registrazione viene salvata sul tuo computer prima di uscire.';
    ok.textContent = 'Salva ed esci';
  } else {
    sub.textContent = 'Potrai rientrare con lo stesso link.';
    ok.textContent = 'Esci';
  }
  m.classList.remove('hidden');
  requestAnimationFrame(() => m.classList.add('visible'));
  ok.focus();
}
function closeLeaveDialog() {
  const m = document.getElementById('leaveModal'); if (!m) return;
  m.classList.remove('visible');
  setTimeout(() => m.classList.add('hidden'), 180);
}

// ─── 1.8.0: microfono — lo stato mostrato è quello vero ──────────────────────
// Da muti: traccia del microfono, traccia trasmessa (anche quella di RNNoise) e
// producer devono essere TUTTI spenti. Chiamata a ogni cambio e ogni secondo dal
// controllo di salute: se qualcosa è rimasto acceso (Firefox, cambio microfono
// a metà, ripristino automatico) lo si spegne.
function _enforceMicState() {
  if (!micMuted) return;
  try { if (localMicTrack && localMicTrack.enabled) localMicTrack.enabled = false; } catch (_) { }
  const p = producers.get('audio');
  if (!p || p.closed) return;
  try { if (p.track && p.track.enabled) p.track.enabled = false; } catch (_) { }
  if (!p.paused) { try { p.pause(); socket?.emit('pauseProducer', { producerId: p.id }); } catch (_) { } }
}
function _micReallyOn() {
  const p = producers.get('audio');
  return !!(p && !p.closed && !p.paused && p.track && p.track.readyState === 'live' && p.track.enabled);
}

// ─── Controlli ────────────────────────────────────────────────────────────────
function bindControls() {
  let _micToggling = false;
  // Imposta il microfono (muto/attivo). Usato dal bottone e dal push-to-talk.
  // Ritorna una Promise che si risolve a fine operazione; se è già in corso
  // un cambio, la richiesta viene accodata (il PTT fa press/release rapidi).
  let _micQueue = Promise.resolve();
  const setMicMuted = (next) => {
    const run = () => _setMicMutedImpl(next);
    _micQueue = _micQueue.then(run, run);
    return _micQueue;
  };
  window._tdSetMicMuted = setMicMuted;
  window._tdIsMicMuted = () => micMuted;
  const _setMicMutedImpl = async (next) => {
    if (_micToggling) return;
    if (!next && window.TdtOrg?.blockMedia?.('mic')) return; // 1.8.0: secondo schermo
    if (!!next === micMuted) { _enforceMicState(); return; }
    _micToggling = true;
    const btn = document.getElementById('btnMic');
    btn.disabled = true;
    try {
      micMuted = !!next;
      // ⭐ 1.8.0 FIX «Silenzia tutti» su Firefox: prima qui si ASPETTAVA
      // audioContext.resume(). Senza un gesto dell'utente (silenziamento
      // arrivato dall'organizzatore) su Firefox resume() può non tornare mai:
      // micMuted era già true (tasto e lista "muto") ma traccia e producer
      // restavano accesi. Ora il contesto si risveglia in sottofondo e lo stato
      // del microfono si applica subito.
      if (audioContext && audioContext.state === 'suspended') audioContext.resume().catch(() => { });
      if (localMicTrack) localMicTrack.enabled = !micMuted;
      const p = producers.get('audio');
      let voluntaryMute = false;
      if (p && !p.closed) {
        if (micMuted) { p.pause();  socket?.emit('pauseProducer',  { producerId: p.id }); }
        else          { p.resume(); socket?.emit('resumeProducer', { producerId: p.id }); }
        voluntaryMute = micMuted; // mute reale di un producer attivo
      } else if (!micMuted && device?.loaded && sendTransport) {
        // ⭐ FIX BUG 15: aspetta produceAudio. Se fallisce, ripristina lo stato muto
        // e riallinea il bottone (prima rimaneva in stato 'unmuted' silenzioso).
        try {
          await produceAudio();
          // produceAudio mostra già il banner d'errore se fallisce.
          if (!producers.get('audio')) {
            console.warn('[btnMic] produceAudio non ha creato il producer');
            micMuted = true; // resta "muto" ma il banner d'errore resta visibile
          }
        } catch (e) {
          console.error('[btnMic] produceAudio failed:', e);
          micMuted = true;
        }
      }
      // il tasto segue lo stato REALE della traccia: se non trasmette davvero risulta muto
      _enforceMicState();
      if (!micMuted && !_micReallyOn()) micMuted = true;
      socket?.emit('mediaState', { type: 'audio', status: micMuted });
      // Rimuovi il banner SOLO se è un mute volontario di un mic funzionante,
      // NON se micMuted=true è il fallback di un unmute fallito (lì il banner resta).
      if (voluntaryMute) clearMicError();
      btn.classList.toggle('off', micMuted);
      document.querySelector('#btnMic .icon-on').classList.toggle('hidden', micMuted);
      document.querySelector('#btnMic .icon-off').classList.toggle('hidden', !micMuted);
      setTileMuted('local', micMuted);
      refreshParticipants();
      if (micMuted) startMuteWarningDetection();
      else { stopMuteWarningDetection(); hideMuteWarning(); }
    } finally {
      btn.disabled = false;
      _micToggling = false;
    }
  };
  // ⭐ FIX BUG 15: previeni doppi click rapidi che creano producer duplicati
  // (gestito dal lock dentro _setMicMutedImpl + coda).
  document.getElementById('btnMic').addEventListener('click', () => { if (!_micToggling) setMicMuted(!micMuted); });
  // 1.5.4: casse (uscita audio) con il loro pulsante, indipendenti dal microfono
  document.getElementById('btnSpeaker')?.addEventListener('click', () => {
    if (_spkMuted && window.TdtOrg?.blockMedia?.('spk')) return;
    _setSpkMuted(!_spkMuted);
    showToast(_spkMuted ? '🔇 Casse silenziate: non senti gli altri. Il microfono resta com\'è' : '🔊 Casse riattivate', 2600);
  });

  let _camToggling = false;
  document.getElementById('btnCamera').addEventListener('click', async () => {
    // ⭐ FIX BUG 15: stessa protezione per la camera (anche se più rara la double-click qui)
    if (_camToggling || _camAuto.busy) return;    // 1.5.8: un tentativo automatico è in corso
    if (camOff && window.TdtOrg?.blockMedia?.('cam')) return; // 1.8.0: secondo schermo
    _camToggling = true;
    const btn = document.getElementById('btnCamera');
    btn.disabled = true;
    try {
      camOff = !camOff;
      if (localCamTrack) localCamTrack.enabled = !camOff;
      // con effetto/sfondo attivo la pipeline lavora su un clone della camera:
      // va messa in pausa, altrimenti MediaPipe gira a pieno regime a camera spenta
      try { faceEffects?.setPaused?.(camOff); backgroundEffect?.setPaused?.(camOff); } catch (_) { }
      const p = producers.get('video');
      let voluntaryOff = false;
      if (p) {
        if (camOff) { p.pause();  socket?.emit('pauseProducer',  { producerId: p.id }); voluntaryOff = true; _camAutoStop(); }
        // 1.5.8: camera presa da un'altra app nel frattempo → si riapre prima di riprendere
        else if (!_camLive() && !(await _reviveCamera(p))) {
          camOff = true;
          try { faceEffects?.setPaused?.(true); backgroundEffect?.setPaused?.(true); } catch (_) { }
        }
        else { if (localCamTrack) localCamTrack.enabled = true; p.resume(); socket?.emit('resumeProducer', { producerId: p.id }); clearCamError(); }
      } else if (!camOff && device?.loaded && sendTransport) {
        try {
          await produceVideo();
          if (!producers.get('video')) {
            console.warn('[btnCamera] produceVideo non ha creato il producer');
            camOff = true; // resta spenta ma il banner d'errore resta visibile
          }
        } catch (e) {
          console.error('[btnCamera] produceVideo failed:', e);
          camOff = true;
        }
      }
      socket?.emit('mediaState', { type: 'video', status: camOff });
      if (voluntaryOff) clearCamError();
      btn.classList.toggle('off', camOff);
      document.querySelector('#btnCamera .icon-on').classList.toggle('hidden', camOff);
      document.querySelector('#btnCamera .icon-off').classList.toggle('hidden', !camOff);
      // anteprima: effetto/sfondo se attivi, non il raw (prima riaccendendo la
      // camera "io mi vedevo senza sfondo, gli altri con")
      setTileVideo('local', rawCamStream, !camOff);
      if (!camOff) _restoreLocalVideo();
    } finally {
      btn.disabled = false;
      _camToggling = false;
    }
  });

  document.getElementById('btnScreen').addEventListener('click', async () => {
    if (producers.has('screen')) await stopScreenShare();
    else await produceScreen();
  });

  // Esci: conferma solo se si sta registrando (per salvare il file prima); altrimenti si esce subito
  // 1.8.0: l'organizzatore sceglie fra «Esci solo tu» e «Termina la riunione per tutti» (org.js)
  document.getElementById('btnLeave').addEventListener('click', () => { if (window.TdtOrg?.onLeaveClick?.()) return; if (isRecording) openLeaveDialog(); else if (!_leaving) { _leaving = true; _leaveNow(); } });
  // chiusura della scheda mentre si registra: il browser chiede conferma
  window.addEventListener('beforeunload', (e) => {
    if (isRecording && !_leaving) { e.preventDefault(); e.returnValue = ''; }
  });

  document.getElementById('btnRecord').addEventListener('click', () => { isRecording ? stopRecording() : startRecording(); });

  // Partecipanti
  document.getElementById('btnParticipants').addEventListener('click', () => { if (!participantList.open && _fxOpen) closeFxPanel(); participantList.toggle(); });
  document.getElementById('btnCloseParticipants').addEventListener('click', () => participantList.toggle());

  let handRaised = false;
  let _handAutoLowerTimer = null;
  window._setHandRaised = (v) => { handRaised = !!v; if (!v) clearTimeout(_handAutoLowerTimer); };
  // 1.5.2: stato locale per la lista partecipanti (prima mostrava sempre mic e camera accesi)
  window._tdLocalState = () => ({ audioMuted: micMuted, videoOff: camOff, handRaised });
  document.getElementById('btnHand').addEventListener('click', () => {
    handRaised = !handRaised;
    socket?.emit('handRaise', { raised: handRaised });
    // 1.8.0: niente più abbassamento fisso dopo 10 s — si abbassa dopo che hai
    // parlato ~4 s (hands.js) o la abbassa un organizzatore
  });

  // ⭐ Bottone Layout: flippa tra vista griglia e vista relatore (main + barra laterale)
  // a qualsiasi numero di partecipanti. Lo screen share resta sempre in spotlight.
  document.getElementById('btnLayout')?.addEventListener('click', () => {
    if (window.TdtLayout) return; // 1.8.0: il tasto apre il pannello Vista (layout.js)
    const g = document.getElementById('videoGrid');
    const isSpotlightNow = g.dataset.spotlight === 'true';
    _spotlightOverride = !isSpotlightNow; // forza l'opposto della vista attuale
    if (!_spotlightOverride) _spotlightPeer = null; // tornando a griglia, dimentica la selezione
    updateGridLayout();
    showToast(_spotlightOverride ? 'Vista relatore' : 'Vista griglia', 1500);
  });

  // ⭐ Re-valuta il layout al cambio dimensione/orientamento (rotazione telefono,
  // attraversamento breakpoint mobile↔desktop). Debounce per non sfarfallare.
  // Su mobile il bottone Layout è inutile (vista relatore forzata): lo nasconde.
  let _layoutResizeT = null;
  const _onLayoutResize = () => {
    clearTimeout(_layoutResizeT);
    _layoutResizeT = setTimeout(() => {
      const bl = document.getElementById('btnLayout');
      if (bl && !window.TdtLayout) bl.style.display = window.matchMedia('(max-width: 640px)').matches ? 'none' : '';
      updateGridLayout();
    }, 200);
  };
  window.addEventListener('resize', _onLayoutResize);
  window.addEventListener('orientationchange', _onLayoutResize);
  _onLayoutResize();

  // 1.8.0: il tasto Reazioni apre la barra di reactbar.js (9 reazioni, tonalità, +)

  document.getElementById('btnChat').addEventListener('click', toggleChat);
  document.getElementById('btnCloseChat').addEventListener('click', toggleChat);
  document.getElementById('btnSend').addEventListener('click', sendChatMessage);
  document.getElementById('chatInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendChatMessage(); } // 1.10.0: Maiusc+Invio va a capo
  });

  document.getElementById('btnCopyLink').addEventListener('click', shareRoomLink);
  document.getElementById('roomIdDisplay')?.addEventListener('click', () => {
    if (sessionStorage.getItem('tdmeet_guest_token')) {
      navigator.clipboard?.writeText(ROOM_ID); showToast('Codice stanza copiato'); return;
    }
    shareRoomLink();
  });
  document.getElementById('btnAnnotate')?.addEventListener('click', () => annotator?.toggleDraw());
  document.getElementById('btnHelp')?.addEventListener('click', () => startTour(true));

  document.getElementById('btnSoundToggle').addEventListener('click', () => {
    sounds.toggleMute();
    updateSoundIcon();
    showToast(sounds.muted ? 'Suoni di notifica disattivati' : 'Suoni di notifica attivati');
  });

  // ── Effetti viso (cappelli, gatto, etc.) ──────────────────────────────────
  // ── Risparmio dati ──────────────────────────────────────────────────────
  const _dsBtn = document.getElementById('btnDataSaver');
  const _dsSync = () => {
    _dsBtn?.classList.toggle('active', _dataSaver);
    const l = document.getElementById('dataSaverLabel');
    if (l) l.textContent = _dataSaver ? 'Risparmio dati ✓' : 'Risparmio dati';
  };
  _dsSync();
  window._tdDataSaver = { get: () => _dataSaver, toggle: () => _dsBtn?.dispatchEvent(new Event('click')) };
  _dsBtn?.addEventListener('click', () => {
    _dataSaver = !_dataSaver;
    try { localStorage.setItem('tdmeet_datasaver', _dataSaver ? '1' : '0'); } catch (e) { /* ignore */ }
    _maxSpatial = _computeMaxSpatial();
    _lastSentLayers.clear();
    scheduleLayerUpdate();
    _dsSync();
    closeMoreMenu();
    showToast?.(_dataSaver
      ? '🍃 Risparmio dati ATTIVO: video in ricezione a bassa risoluzione'
      : 'Risparmio dati disattivato: risoluzione automatica', 2600);
  });

  document.getElementById('btnEffects')?.addEventListener('click', () => closeMoreMenu());
  document.getElementById('btnEffects')?.addEventListener('click', toggleEffectsPicker);

  // ── Menu ⋮ "Altro" (Sfondo / Effetti / Risparmio dati) ───────────────────
  document.getElementById('btnMore')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = document.getElementById('moreMenu');
    const btn = document.getElementById('btnMore');
    if (!menu || !btn) return;
    if (!menu.classList.contains('hidden')) { closeMoreMenu(); return; }
    const r = btn.getBoundingClientRect();
    menu.classList.remove('hidden');
    const mw = menu.offsetWidth || 220;
    let left = r.left + r.width / 2 - mw / 2;
    left = Math.max(12, Math.min(left, window.innerWidth - mw - 12));
    menu.style.left = left + 'px';
    menu.style.bottom = (window.innerHeight - r.top + 10) + 'px';
    btn.classList.add('active');
  });
  // Chiudi il menu quando si clicca una voce o fuori
  document.querySelectorAll('#moreMenu .more-menu-item').forEach(it =>
    it.addEventListener('click', () => closeMoreMenu())
  );
  document.addEventListener('click', (e) => {
    const menu = document.getElementById('moreMenu');
    if (!menu || menu.classList.contains('hidden')) return;
    if (!menu.contains(e.target) && !document.getElementById('btnMore')?.contains(e.target)) {
      closeMoreMenu();
    }
  });

  // ── Sfondi virtuali ──────────────────────────────────────────────────────
  document.getElementById('btnBackground')?.addEventListener('click', () => closeMoreMenu());
  document.getElementById('btnBackground')?.addEventListener('click', (e) => { e.stopPropagation(); toggleFxPanel('bg'); });

  // ── Condividi stanza dal menu ⋮ ───────────────────────────────────────────
  document.getElementById('btnShareMenu')?.addEventListener('click', () => { closeMoreMenu(); shareRoomLink(); });
  document.getElementById('btnNetMon')?.addEventListener('click', () => { closeMoreMenu(); window.TdtNetMon?.open(); });
  document.getElementById('btnPolls')?.addEventListener('click', () => { closeMoreMenu(); window.TdtPolls?.toggle(); });
  document.getElementById('bgUploadInput')?.addEventListener('change', handleBackgroundUpload);

  // ── Info modal ────────────────────────────────────────────────────────────
  document.getElementById('btnInfo')?.addEventListener('click', openInfoModal);
  document.getElementById('infoModalClose')?.addEventListener('click', () => {
    document.getElementById('infoModal').classList.add('hidden');
  });
  document.getElementById('infoModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'infoModal') document.getElementById('infoModal').classList.add('hidden');
  });

  // ── Branding + footer (carica pubblico settings) ──────────────────────────
  loadPublicSettings();
}

// ─── Sfondi ed effetti: pannello laterale come Meet (1.6.0) ───────────────────
// Prima: una finestra per lo sfondo e un riquadro flottante per stili/effetti.
// Ora un solo pannello a destra con l'anteprima di sé in alto e tre schede.
// Le funzioni sono le stesse (applyBackground / applyFaceEffect / applyStyle).
let _fxOpen = false, _fxBuilt = false, _fxSyncTimer = null, _fxTabNow = 'bg';
// ─── 1.8.6: effetti 3D che si riprendono da soli + diagnostica verso il server ──
let _fx3dFill = null, _fx3dOk = true, _fx3dTimer = null, _fx3dTries = 0, _fx3dSince = 0;
/** Riga [CONN] … fx3d nel log del server: perché il 3D non è partito */
function _fxDiag(ev, data) {
  try {
    const gl = (() => { try { const c = document.createElement('canvas'); const g = c.getContext('webgl'); const x = g?.getExtension('WEBGL_debug_renderer_info'); const r = x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : (g ? g.getParameter(g.RENDERER) : 'nessun WebGL'); g?.getExtension('WEBGL_lose_context')?.loseContext(); return String(r || ''); } catch (_) { return ''; } })();
    if (socket?.connected) socket.emit('clientFx', { ev, gl, hidden: document.hidden, ...(data || {}) });
  } catch (_) { }
}
function _fx3dSchedule() {
  if (_fx3dTimer || _fx3dOk) return;
  if (!_fx3dSince) _fx3dSince = Date.now();
  _fx3dTimer = setTimeout(() => { _fx3dTimer = null; _fx3dRecheck(false); }, _fx3dTries < 5 ? 3000 : 10000);
}
function _fx3dRecheck(manual) {
  if (_fx3dOk) return;
  _fx3dTries++;
  const ok = !!window.FaceAR?.recheck?.();
  if (ok) {
    _fxDiag('recovered', { tries: _fx3dTries, ms: Date.now() - (_fx3dSince || Date.now()) });
    _fx3dTries = 0; _fx3dSince = 0;
    _fx3dFill?.();
    if (manual || _fxOpen) showToast('Gli effetti 3D sono di nuovo disponibili', 2500);
  } else if (_fx3dTries <= 30) {
    if (manual) showToast('Il browser non dà ancora la grafica 3D: riprovo tra poco', 2500);
    _fx3dSchedule();
  }
}

function _fxBuild() {
  if (_fxBuilt) return;
  const panel = document.getElementById('fxPanel');
  if (!panel) return;
  _fxBuilt = true;
  const mk = (cls, icon, label) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'effect-btn fx-item ' + cls;
    btn.innerHTML = `<span class="effect-icon">${icon}</span><span class="effect-label">${escapeHtml(label)}</span>`;
    return btn;
  };
  const styleGrid = document.getElementById('stylesPickerGrid');
  (window.FaceEffects?.STYLES || []).forEach(st => {
    const btn = mk('fx-item-emo', st.icon, st.label);
    btn.dataset.styleId = st.id;
    btn.addEventListener('click', async () => { await applyStyle(st.id); _fxSyncActive(); });
    styleGrid.appendChild(btn);
  });
  // ── Effetti 3D (1.7.0): scheda a parte, con le sezioni come Meet ──────────
  const grid3d = document.getElementById('effects3dPickerGrid');
  const sec = (title) => {
    const g = document.createElement('div'); g.className = 'fx-grid fx-grid-fx';
    if (title) { const h = document.createElement('h4'); h.className = 'fx-h'; h.textContent = title; grid3d.appendChild(h); }
    grid3d.appendChild(g); return g;
  };
  const mkImg = (eff) => {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'effect-btn fx-item fx-item-img';
    btn.innerHTML = `<img src="${escapeHtml(eff.thumb)}" alt="" loading="lazy" decoding="async"><span class="effect-label">${escapeHtml(eff.label)}</span>`;
    return btn;
  };
  if (grid3d) {
    // 1.8.6: la scheda 3D si può riempire di nuovo: se Chrome per un momento
    // rifiuta la grafica 3D, si riprova da soli invece di arrendersi fino al
    // ricaricamento della pagina
    _fx3dFill = () => {
      grid3d.innerHTML = '';
      const noneBtn = mk('fx-item-emo', '🚫', 'Nessuno'); noneBtn.dataset.id = 'none';
      noneBtn.addEventListener('click', async () => { await applyFaceEffect('none'); _fxSyncActive(); });
      sec(null).appendChild(noneBtn);
      const can3D = !!window.FaceAR?.supported;
      _fx3dOk = can3D;
      if (!can3D) {
        const n = document.createElement('div'); n.className = 'fx-hint fx-hint-3d';
        n.innerHTML = '<span></span><button type="button" class="fx-retry-3d"></button>';
        n.querySelector('span').textContent = 'In questo momento il browser non dà la grafica 3D (WebGL 2): riprovo da solo tra qualche secondo. Restano gli effetti classici.';
        const rb = n.querySelector('button'); rb.textContent = 'Riprova ora';
        rb.addEventListener('click', () => _fx3dRecheck(true));
        grid3d.appendChild(n);
        _fx3dSchedule();
      }
      (can3D ? (window.FaceEffects?.CATALOG3D || []) : []).forEach(section => {
        if (!section.items.length) return;
        const g = sec(section.label);
        section.items.forEach(eff => {
          const btn = eff.thumb ? mkImg(eff) : mk('fx-item-emo', eff.icon || '✨', eff.label);
          btn.dataset.id = eff.id;
          btn.addEventListener('click', async () => { await applyFaceEffect(eff.id); _fxSyncActive(); });
          g.appendChild(btn);
        });
      });
      try { _fxSyncActive(); } catch (_) { }
    };
    _fx3dFill();
    if (!_fx3dOk) _fxDiag('unsupported', { err: window.FaceAR?.supportInfo?.reason || '' });
  }
  // ── Classici: gli effetti viso di prima, nella loro scheda come in 1.6.0 ──
  const faceGrid = document.getElementById('effectsPickerGrid');
  (window.FaceEffects?.CATALOG || []).forEach(eff => {
    const btn = mk('fx-item-emo', eff.icon, eff.label);
    btn.dataset.id = eff.id;
    btn.addEventListener('click', async () => { await applyFaceEffect(eff.id); _fxSyncActive(); });
    faceGrid.appendChild(btn);
  });
  panel.querySelectorAll('.fx-tab').forEach(t => t.addEventListener('click', () => _fxTab(t.dataset.tab)));
  document.getElementById('btnCloseFx')?.addEventListener('click', closeFxPanel);
  document.getElementById('fxCamOn')?.addEventListener('click', () => document.getElementById('btnCamera')?.click());
}

function _fxTab(tab) {
  _fxTabNow = tab;
  // 1.7.0: aprendo gli effetti si scarica in anticipo il motore 3D (una volta sola, resta in cache)
  if (tab === 'face3d' && window.FaceAR?.supported && (window.FaceEffects?.CATALOG3D || []).length) window.FaceAR.preload();
  document.querySelectorAll('#fxPanel .fx-tab').forEach(t => {
    const on = t.dataset.tab === tab;
    t.classList.toggle('active', on); t.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('#fxPanel .fx-sec').forEach(sec => sec.classList.toggle('hidden', sec.dataset.sec !== tab));
}

function _fxSyncActive() {
  try { markActiveBackground(); } catch (_) { }
  document.querySelectorAll('#effectsPickerGrid .effect-btn, #effects3dPickerGrid .effect-btn').forEach(b => b.classList.toggle('active', b.dataset.id === (_currentFaceEffectId || 'none')));
  document.querySelectorAll('#stylesPickerGrid .effect-btn').forEach(b => b.classList.toggle('active', b.dataset.styleId === (_currentStyle || 'none')));
}

// anteprima: quello che si vede nel proprio riquadro (con sfondo/effetto)
function _fxSyncPreview() {
  const pv = document.getElementById('fxPreview'), off = document.getElementById('fxPreviewOff');
  const lv = document.getElementById('video-local');
  if (!pv || !off) return;
  const src = lv?.srcObject;
  const on = !camOff && !!src && src.getVideoTracks().some(t => t.readyState === 'live');
  off.classList.toggle('hidden', on);
  pv.style.visibility = on ? '' : 'hidden';
  if (on && pv.srcObject !== src) { pv.srcObject = src; pv.play?.().catch(() => { }); }
  if (!on && pv.srcObject) pv.srcObject = null;
  if (lv) pv.style.transform = getComputedStyle(lv).transform || 'none';
}

function openFxPanel(tab) {
  _fxBuild();
  const panel = document.getElementById('fxPanel');
  if (!panel) return;
  // un pannello alla volta, come Meet
  if (chatOpen) toggleChat();
  if (participantList?.open) participantList.toggle();
  try { window.TdtPolls?.toggle?.(false); } catch (_) { }
  closeMoreMenu();
  panel.classList.remove('hidden');
  _fxOpen = true;
  if (!_fx3dOk) _fx3dRecheck(false); // 1.8.6
  _fxTab(tab || _fxTabNow);
  loadBackgroundPresets();
  _fxSyncActive();
  _fxSyncPreview();
  clearInterval(_fxSyncTimer);
  _fxSyncTimer = setInterval(_fxSyncPreview, 500);
}
function closeFxPanel() {
  document.getElementById('fxPanel')?.classList.add('hidden');
  _fxOpen = false;
  clearInterval(_fxSyncTimer); _fxSyncTimer = null;
  const pv = document.getElementById('fxPreview');
  if (pv) pv.srcObject = null;
}
function toggleFxPanel(tab) {
  if (_fxOpen && (!tab || tab === _fxTabNow)) closeFxPanel(); else openFxPanel(tab);
}
window.openFxPanel = openFxPanel;
window.closeFxPanel = closeFxPanel;

// nomi di prima: chi li chiamava apre il pannello sulla scheda giusta
// Altro → Effetti viso: apre gli effetti 3D (o i classici se il browser non ha WebGL 2)
function toggleEffectsPicker(e) {
  e?.stopPropagation?.();
  toggleFxPanel(window.FaceAR?.supported && (window.FaceEffects?.CATALOG3D || []).length ? 'face3d' : 'face');
}
function closeEffectsPicker() { closeFxPanel(); }

window.closeMoreMenu = closeMoreMenu;
function closeMoreMenu() {
  document.getElementById('moreMenu')?.classList.add('hidden');
  document.getElementById('btnMore')?.classList.remove('active');
}

async function shareRoomLink() {
  const t = localStorage.getItem('tdmeet_token');
  let url = window.location.href, invite = false;
  if (t) {
    try {
      const r = await fetch(`/api/room/${ROOM_ID}/invite`, { method: 'POST', headers: { 'x-auth-token': t } });
      const j = await r.json();
      if (j?.url) { url = j.url; invite = true; }
    } catch { }
  }
  // Telefono/tablet: foglio di condivisione nativo (WhatsApp, Telegram, Mail…)
  const touch = /android|iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (touch && navigator.share) {
    try {
      const name = window.__BRAND?.branding?.platformName || 'Riunione';
      const pwLine = window._tdRoomPassword ? '\n' + (I18n?.t ? I18n.t('Password') : 'Password') + ': ' + window._tdRoomPassword : ''; // 1.10.0
      await navigator.share({ title: name, text: (I18n?.t ? I18n.t('Entra nella mia riunione') : 'Entra nella mia riunione') + pwLine, url });
      return;
    } catch (e) { if (e?.name === 'AbortError') return; /* altrimenti copia */ }
  }
  try {
    // 1.10.0: con la password della stanza si copiano link e password insieme (come un invito)
    const pw = window._tdRoomPassword;
    await navigator.clipboard.writeText(pw ? `${url}\n${I18n?.t ? I18n.t('Password') : 'Password'}: ${pw}` : url);
    showToast(pw ? 'Link d\'invito e password copiati: incollali a chi vuoi invitare' : invite ? 'Link d\'invito copiato: incollalo a chi vuoi invitare' : 'Link copiato');
  } catch {
    // Safari: la clipboard dopo un await perde il "gesto utente" → si mostra il link da copiare a mano
    window.prompt(I18n?.t ? I18n.t('Copia questo link:') : 'Copia questo link:', url);
  }
}

// ⭐ FIX: effetti viso, stili colore e sfondo virtuale lavorano TUTTI sullo
// stesso track della camera, ma avevano lucchetti separati: due click ravvicinati
// (o uno stile mentre parte un effetto) si pestavano i piedi a vicenda e uno dei
// due trovava `faceEffects` già azzerato → "faceEffects is null",
// "sourceVideo is null", ed effetti che non si applicavano. Ora le operazioni
// vengono messe in fila e svolte una alla volta.
let _mediaChain = Promise.resolve();
function _mediaQueue(fn) {
  const run = () => fn();
  _mediaChain = _mediaChain.then(run, run);
  return _mediaChain;
}

/** Riporta un track camera appena ripristinato alla risoluzione piena.
 *  Senza questo, dopo il fallback getUserMedia la camera tornava a 640×480
 *  (il default del browser) e il video restava sgranato. */
async function _restoreCamQuality(track) {
  if (!track || track.readyState !== 'live') return;
  try { track.contentHint = 'motion'; } catch (_) { }
  try {
    const st = track.getSettings?.() || {};
    // Solo se la risoluzione è NOTA e bassa. Se il browser non la riporta
    // (capita su Firefox) non si tocca niente: forzare i vincoli su un track
    // già a 1080p lo farebbe scendere inutilmente.
    if (Number.isFinite(st.width) && st.width > 0 && st.width < 1000) {
      await track.applyConstraints({ width: { ideal: 1280 }, height: { ideal: 720 } });
      console.log('[camera] risoluzione rialzata a', track.getSettings?.());
    }
  } catch (e) { console.warn('[camera] applyConstraints fallito', e?.message); }
}

/** Riporta anteprima locale e flusso inviato sullo STESSO track della camera.
 *  Su Firefox l'anteprima restava agganciata al vecchio stream (quello del
 *  canvas dell'effetto) e si vedeva sgranata, mentre agli altri arrivava la
 *  camera vera: da qui il "io mi vedo di merda, gli altri no".
 *  Riassegnare un MediaStream NUOVO forza Firefox a ricostruire la pipeline. */
function _saveCamBaseline() {
  try {
    const t = rawCamStream?.getVideoTracks?.()[0];
    const st = t?.getSettings?.() || {};
    if (Number.isFinite(st.width) && st.width > 0) {
      window._camBaseline = { width: st.width, height: st.height, frameRate: st.frameRate, deviceId: st.deviceId };
      console.log('[camera] stato di partenza memorizzato', window._camBaseline);
    }
  } catch (_) { }
}

async function _syncLocalVideoToCamera(reason) {
  const track = rawCamStream?.getVideoTracks?.()[0];
  const v = document.getElementById('video-local');
  if (!track || track.readyState !== 'live') return;
  try {
    // Se la camera è tornata più bassa di com'era prima dell'effetto, la si
    // riporta ESATTAMENTE ai valori di partenza (non a un 1280 a caso).
    const base = window._camBaseline;
    const now = track.getSettings?.() || {};
    if (base && Number.isFinite(now.width) && now.width < base.width) {
      console.warn('[camera] risoluzione scesa dopo l\'effetto:', now.width, '→ ripristino', base.width);
      await track.applyConstraints({
        width: { ideal: base.width }, height: { ideal: base.height },
        frameRate: base.frameRate ? { ideal: base.frameRate } : undefined,
      }).catch(e => console.warn('[camera] ripristino risoluzione fallito', e?.message));
    }
    const p = producers.get('video');
    const sending = p?.track;
    if (p && sending !== track) await p.replaceTrack({ track });
    if (v) {
      v.srcObject = new MediaStream([track]);
      v.muted = true;
      await v.play?.().catch(() => { });
    }
    console.log(`[camera] ${reason}: anteprima e invio allineati`, {
      track: track.getSettings?.(),
      anteprima: v ? `${v.videoWidth}x${v.videoHeight}` : '-',
      eraDiverso: !!(p && sending !== track),
    });
  } catch (e) { console.warn('[camera] riallineamento fallito', e?.message); }
}

/** Diagnostica a mano: scrivi tdCamInfo() nella console */
window.tdCamInfo = function () {
  const v = document.getElementById('video-local');
  const pv = producers.get('video');
  const info = {
    anteprima: { size: v ? `${v.videoWidth}x${v.videoHeight}` : '-', tracks: v?.srcObject?.getVideoTracks?.().map(t => ({ id: t.id.slice(0, 8), ...t.getSettings?.(), readyState: t.readyState })) },
    inviato: pv?.track ? { id: pv.track.id.slice(0, 8), ...pv.track.getSettings?.(), readyState: pv.track.readyState } : null,
    rawCamStream: rawCamStream?.getVideoTracks?.().map(t => ({ id: t.id.slice(0, 8), ...t.getSettings?.(), readyState: t.readyState })),
    effettoAttivo: !!faceEffects, sfondoAttivo: !!backgroundEffect,
  };
  console.table([].concat(info.anteprima.tracks || [], info.inviato || [], info.rawCamStream || []));
  console.log(info);
  return info;
};

/** Dopo aver tolto effetto o sfondo: controlla che la camera stia DAVVERO
 *  mandando frame. Su Firefox capita che il track originale resti "live" ma
 *  morto, o che torni a bassa risoluzione: in quel caso si riapre la camera e
 *  si rimette nel producer. Meglio due secondi di attesa che un riquadro nero. */
async function _ensureCameraAlive() {
  if (camOff) return;                    // camera volutamente spenta: niente da fare
  const v = document.getElementById('video-local');
  const t = rawCamStream?.getVideoTracks?.()[0];
  const st = t?.getSettings?.() || {};
  console.log('[camera] dopo rimozione effetto:', { readyState: t?.readyState, muted: t?.muted, ...st });

  if (t && t.readyState === 'live' && !t.muted) {
    // Track sano: NON si tocca. Al massimo si ri-aggancia l'anteprima, che su
    // Firefox a volte resta appesa al canvas dell'effetto (e si vede sgranata).
    if (v && v.srcObject !== rawCamStream) { v.srcObject = rawCamStream; v.play?.().catch(() => { }); }
    for (let i = 0; i < 12 && v && v.videoWidth === 0; i++) await new Promise(r => setTimeout(r, 250));
    if (!v || v.videoWidth > 0 || Number.isFinite(st.width)) return;
    console.warn('[camera] track vivo ma senza frame né risoluzione: riapro');
  }

  // Solo se il track è morto o assente si riapre la camera.
  const camId = window._localCamTrack?.getSettings?.()?.deviceId;
  try { rawCamStream?.getVideoTracks?.().forEach(x => { try { x.stop(); } catch (_) { } try { rawCamStream.removeTrack(x); } catch (_) { } }); } catch (_) { }
  for (const attempt of [0, 400, 900, 1600]) {
    if (attempt) await new Promise(r => setTimeout(r, attempt));
    try {
      const constraints = camId
        ? { video: { deviceId: { ideal: camId }, width: { ideal: 1280 }, height: { ideal: 720 } } }
        : { video: { width: { ideal: 1280 }, height: { ideal: 720 } } };
      const ns = await navigator.mediaDevices.getUserMedia(constraints);
      const nt = ns.getVideoTracks()[0];
      rawCamStream.addTrack(nt);
      window._localCamTrack = nt;
      try { nt.contentHint = 'motion'; } catch (_) { }
      if (producers.get('video')) await producers.get('video').replaceTrack({ track: nt });
      if (v) { v.srcObject = rawCamStream; v.play?.().catch(() => { }); }
      console.log('[camera] riaperta:', nt.getSettings?.());
      return;
    } catch (e) {
      console.warn('[camera] riapertura fallita:', e?.message);
    }
  }
  showToast('Non riesco a riaprire la videocamera: spegnila e riaccendila dalla barra', 5000);
}

const applyFaceEffect = (effectId) => _mediaQueue(() => _applyFaceEffectImpl(effectId));
// 1.7.0: l'effetto 3D non è partito (niente WebGL, file mancanti…): avviso e si torna come prima
// 1.8.6: la prima volta si riprova da soli dopo un attimo (spesso è la grafica di
// Chrome che per un momento non risponde); il motivo finisce nel log del server
let _fx3dRetried = '';
function _on3DError(err) {
  console.warn('[effetto 3D]', err);
  const id = _currentFaceEffectId;
  _fxDiag('error', { effect: id || '', err: err?.message || String(err || '') });
  if (id && _fx3dRetried !== id) {
    _fx3dRetried = id;
    setTimeout(async () => {
      if (_currentFaceEffectId !== id) return;          // nel frattempo ha scelto altro
      window.FaceAR?.recheck?.();
      try { faceEffects?.setEffect?.(id); } catch (e) { _on3DError(e); return; }
      setTimeout(() => { if (_currentFaceEffectId === id && faceEffects?.ar) _fxDiag('retry-ok', { effect: id }); }, 3000);
    }, 1500);
    return;
  }
  showToast('Effetto 3D non disponibile: ' + (err?.message || 'errore'), 4000);
  _currentFaceEffectId = null;
  try { _fxSyncActive(); } catch (_) { }
  applyFaceEffect('none');
}
// 1.8.6: grafica 3D persa a effetto acceso (scheda grafica ripartita): si rifà
// l'effetto da solo appena Chrome la ridà, o dopo 2 s se non la ridà
if (window.FaceAR) {
  let _lostT = null;
  window.FaceAR.onContextLost = () => {
    _fxDiag('context-lost', { effect: _currentFaceEffectId || '' });
    clearTimeout(_lostT);
    _lostT = setTimeout(() => { try { faceEffects?.rebuildAR?.(); } catch (_) { } }, 2000);
  };
  window.FaceAR.onContextRestored = () => {
    clearTimeout(_lostT);
    _fxDiag('context-back', { effect: _currentFaceEffectId || '' });
    try { faceEffects?.rebuildAR?.(); } catch (_) { }
  };
}
const applyStyle = (styleId) => _mediaQueue(() => _applyStyleImpl(styleId));
const applyBackground = (type, imageUrl) => _mediaQueue(() => _applyBackgroundImpl(type, imageUrl));

async function _applyFaceEffectImpl(effectId) {
  _currentFaceEffectId = (effectId && effectId !== 'none') ? effectId : null;
  if (!rawCamStream) { showToast('Camera non attiva'); return; }
  try {
    // ── "none" → rimuovi effetto ────────────────────────────────────────
    if (effectId === 'none') {
      if (!faceEffects) {
        document.getElementById('btnEffects')?.classList.remove('active');
        return;
      }
      // ⭐ Se c'è ancora un Color Style attivo, NON smontare la pipeline:
      // togli solo l'overlay e lascia girare il filtro colore.
      if (_currentStyle && _currentStyle !== 'none') {
        faceEffects.setEffect('none');
        document.getElementById('btnEffects')?.classList.remove('active');
        return;
      }

      const originalTrack = rawCamStream.getVideoTracks()[0];
      console.log('[faceEffect OFF] originalTrack state:', {
        exists: !!originalTrack,
        readyState: originalTrack?.readyState,
        enabled: originalTrack?.enabled,
        muted: originalTrack?.muted,
        label: originalTrack?.label,
      });

      // Se il track originale è morto, DOBBIAMO ri-acquisire la camera prima di rimuovere l'effetto
      if (!originalTrack || originalTrack.readyState !== 'live') {
        console.warn('[faceEffect OFF] track originale NON vivo, tento recupero via clone MediaPipe');
        try {
          // STRATEGIA: MediaPipe internamente ha già clonato il videoTrack originale
          // (vedi faceEffects.js: `this._sourceTrackClone = videoTrack.clone()`).
          // Quel clone è ANCORA VIVO finché non chiamiamo faceEffects.stop().
          // Lo clono di nuovo (clone del clone) per avere un track indipendente che
          // sopravvive al stop() di MediaPipe — così NON dobbiamo chiamare getUserMedia
          // e aggirare il bug di Firefox sul release del device.

          let recoveredTrack = null;
          try {
            const mpClone = faceEffects?._sourceTrackClone;
            if (mpClone && mpClone.readyState === 'live') {
              recoveredTrack = mpClone.clone();
              console.log('[faceEffect OFF] track recuperato dal clone MediaPipe');
            }
          } catch (e) {
            console.warn('[faceEffect OFF] clone del clone fallito:', e.message);
          }

          // Fermo la pipeline PRIMA di usare il track (dopo il stop il clone originale muore,
          // ma il nostro clone-of-clone rimane vivo)
          try { faceEffects?.stop?.(); } catch (_) { }

          // Se il recovery dal clone è andato, uso quello
          if (recoveredTrack && recoveredTrack.readyState === 'live') {
            // Pulisco i track vecchi da rawCamStream
            rawCamStream.getVideoTracks().forEach(t => {
              try { t.stop(); } catch (_) { }
              try { rawCamStream.removeTrack(t); } catch (_) { }
            });
            rawCamStream.addTrack(recoveredTrack);
            window._localCamTrack = recoveredTrack;
            await _restoreCamQuality(recoveredTrack);
            if (producers.get('video')) {
              await producers.get('video').replaceTrack({ track: recoveredTrack });
            }
            console.log('[faceEffect OFF] ripristino via clone OK');
          } else {
            // Fallback: retry loop con getUserMedia (strada vecchia, serve se il clone è già morto)
            console.warn('[faceEffect OFF] clone non disponibile, fallback a getUserMedia');
            const currentCamId = window._localCamTrack?.getSettings?.()?.deviceId;
            rawCamStream.getVideoTracks().forEach(t => {
              try { t.stop(); } catch (_) { }
              try { rawCamStream.removeTrack(t); } catch (_) { }
            });
            try {
              if (window._localCamTrack && window._localCamTrack.readyState !== 'ended') {
                window._localCamTrack.stop();
              }
            } catch (_) { }

            const delays = [300, 500, 800, 1200, 2000, 2500];
            let newStream = null;
            let lastErr = null;
            for (let i = 0; i < delays.length; i++) {
              await new Promise(r => setTimeout(r, delays[i]));
              try {
                // ⭐ sempre con una risoluzione richiesta: col solo deviceId il
                // browser torna al default (640×480) e il video resta sgranato
                const _w = window._camPreferred || { width: 1280, height: 720 };
                const constraints = (i < 3 && currentCamId)
                  ? { video: { deviceId: { ideal: currentCamId }, width: { ideal: _w.width }, height: { ideal: _w.height } } }
                  : { video: { width: { ideal: _w.width }, height: { ideal: _w.height } } };
                newStream = await navigator.mediaDevices.getUserMedia(constraints);
                console.log(`[faceEffect OFF] camera riacquisita al tentativo ${i + 1}/${delays.length}`);
                break;
              } catch (err) {
                lastErr = err;
                console.warn(`[faceEffect OFF] tentativo ${i + 1}/${delays.length} fallito:`, err.message);
              }
            }
            if (!newStream) {
              throw lastErr || new Error('Camera non ri-acquisibile');
            }
            const newCamTrack = newStream.getVideoTracks()[0];
            rawCamStream.addTrack(newCamTrack);
            window._localCamTrack = newCamTrack;
            await _restoreCamQuality(newCamTrack);
            if (producers.get('video')) {
              await producers.get('video').replaceTrack({ track: newCamTrack });
            }
          }
        } catch (err) {
          console.error('[faceEffect OFF] ri-acquisizione camera fallita', err);
          showToast('Errore nel ripristino camera: ricarica la pagina per continuare');
        }
      } else {
        // Track originale vivo: basta un replaceTrack
        await _restoreCamQuality(originalTrack);
        if (producers.get('video')) {
          try {
            await producers.get('video').replaceTrack({ track: originalTrack });
          } catch (e) { console.warn('[faceEffect revert]', e); }
        }
      }

      faceEffects.setEffect('none');

      try { faceEffects.stop(); } catch (_) { }
      faceEffects = null;
      await _ensureCameraAlive();
      await _syncLocalVideoToCamera('effetto rimosso');
      document.getElementById('btnEffects')?.classList.remove('active');
      showToast('Effetto rimosso');
      return;
    }

    const is3D = !!window.FaceEffects?.is3D?.(effectId);
    if (is3D && window.FaceAR && !window.FaceAR.libsLoaded) showToast('Scarico gli effetti 3D (solo la prima volta)…', 4000);
    // ── Effetto già attivo: cambia solo il tipo, non ricreare la pipeline ──
    if (faceEffects && faceEffects.outputStream) {
      faceEffects.setEffect(effectId);
      document.getElementById('btnEffects')?.classList.add('active');
      if (!is3D) showToast('✨ Effetto cambiato');
      return;
    }

    // ── Primo uso: istanzia pipeline ────────────────────────────────────
    if (backgroundEffect) {           // mutua esclusione: uno sfondo attivo va tolto prima
      showToast('Rimosso sfondo per applicare l\'effetto');
      await _applyBackgroundImpl('none');
    }
    _saveCamBaseline();
    showToast('Caricamento effetto...', 2500);

    // Se c'è un'istanza in stato inconsistente, distruggila
    if (faceEffects) { try { faceEffects.stop(); } catch { } faceEffects = null; }

    faceEffects = new FaceEffects();
    faceEffects.onError = _on3DError;
    const outStream = await faceEffects.apply(rawCamStream);
    const newTrack = outStream.getVideoTracks()[0];

    // Verifica che il track sia ancora vivo prima del replaceTrack
    if (!newTrack || newTrack.readyState !== 'live') {
      throw new Error('track del canvas non valido (readyState: ' + newTrack?.readyState + ')');
    }

    const p = producers.get('video');
    if (p) await p.replaceTrack({ track: newTrack });

    const v = document.getElementById('video-local');
    if (v) v.srcObject = new MediaStream([newTrack]);

    faceEffects.setEffect(effectId);
    document.getElementById('btnEffects')?.classList.add('active');
    showToast('✨ Effetto applicato');

  } catch (err) {
    console.error('[faceEffect]', err);
    showToast('Errore effetti: ' + err.message);
    // Cleanup in caso di errore per non lasciare stati zombie
    if (faceEffects) { try { faceEffects.stop(); } catch { } faceEffects = null; }
    document.getElementById('btnEffects')?.classList.remove('active');
  }
}

// ─── Color Styles (gradazioni colore tipo Google Meet) ─────────────────────────
// Il filtro colore gira sulla stessa pipeline canvas degli effetti viso. Può essere
// attivo da solo (senza overlay): in quel caso la pipeline resta su con active='none'
// e disegna solo il frame filtrato.
async function _applyStyleImpl(styleId) {
  if (!rawCamStream) { showToast('Camera non attiva'); return; }
  try {
    _currentStyle = (styleId && styleId !== 'none') ? styleId : null;

    // Stile "none" e nessun effetto viso → smonta tutto (torna al track raw)
    if (!_currentStyle && !_currentFaceEffectId) {
      await _applyFaceEffectImpl('none');   // stessa coda: chiamata diretta
      return;
    }

    // Pipeline già attiva → applica solo lo stile
    if (faceEffects && faceEffects.outputStream) {
      faceEffects.setStyle(styleId || 'none');
      return;
    }

    // Pipeline non attiva → avviala (stesso percorso del primo uso effetti)
    if (backgroundEffect) {
      showToast('Rimosso sfondo per applicare lo stile');
      await _applyBackgroundImpl('none');
    }
    showToast('Applico stile...', 2000);
    if (faceEffects) { try { faceEffects.stop(); } catch { } faceEffects = null; }
    faceEffects = new FaceEffects();
    faceEffects.onError = _on3DError;
    const outStream = await faceEffects.apply(rawCamStream);
    const newTrack = outStream.getVideoTracks()[0];
    if (!newTrack || newTrack.readyState !== 'live') {
      throw new Error('track canvas non valido (' + newTrack?.readyState + ')');
    }
    const p = producers.get('video');
    if (p) await p.replaceTrack({ track: newTrack });
    const v = document.getElementById('video-local');
    if (v) v.srcObject = new MediaStream([newTrack]);

    faceEffects.setStyle(styleId || 'none');
    faceEffects.setEffect(_currentFaceEffectId || 'none'); // preserva eventuale overlay
  } catch (err) {
    console.error('[applyStyle]', err);
    showToast('Errore stile: ' + err.message);
    _currentStyle = null;
    if (faceEffects && !_currentFaceEffectId) { try { faceEffects.stop(); } catch { } faceEffects = null; }
  }
}

// ─── Chat ─────────────────────────────────────────────────────────────────────
function toggleChat() {
  chatOpen = !chatOpen;
  if (chatOpen && _fxOpen) closeFxPanel();
  const panel = document.getElementById('chatPanel');
  panel.classList.toggle('hidden', !chatOpen);
  // Niente style.height/style.top: il CSS gestisce height:100dvh e inset:0
  if (chatOpen) {
    unreadCount = 0;
    updateChatBadge();
    document.getElementById('chatInput').focus();
    scrollChat();
  }
}
function sendChatMessage() {
  const input = document.getElementById('chatInput');
  const msg = input.value.trim(); if (!msg) return;
  if (window.TdtChat?.submitEdit?.(msg)) return; // 1.9.0: sto modificando un mio messaggio → salva
  const payload = { message: msg };
  window.TdtChat?.outgoing(payload); // 1.8.2: risposta con citazione (aggiunge replyTo); 1.10.0: privato (to)
  socket?.emit('chatMessage', payload, (r) => { if (r && r.error) showToast(r.error, 3500); }); input.value = '';
  input.style.height = ''; // 1.10.0: il campo torna di una riga
}
function appendChatMessage(msg) {
  const isOwn = msg.peerId === socket?.id;
  const c = document.getElementById('chatMessages');
  const div = document.createElement('div');
  div.className = 'chat-msg' + (isOwn ? ' own' : '');
  const time = new Date(msg.timestamp).toLocaleTimeString(I18n.locale, { hour: '2-digit', minute: '2-digit' });

  div.innerHTML = `
    <div class="msg-meta">
      <span ${isOwn ? '' : 'translate="no"'}>${isOwn ? 'Tu' : escapeHtml(msg.displayName)}</span>
      <span>${time}</span>
    </div>
    <div class="msg-bubble-wrap">
      <div class="msg-bubble">${escapeHtml(msg.message)}</div>
      <button class="msg-tts-btn" title="Leggi ad alta voce" aria-label="Leggi messaggio">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
        </svg>
      </button>
    </div>`;

  div.querySelector('.msg-tts-btn').addEventListener('click', () => {
    sounds?.speak(msg.message, isOwn ? '' : msg.displayName);
    div.querySelector('.msg-tts-btn').classList.add('speaking');
    setTimeout(() => div.querySelector('.msg-tts-btn')?.classList.remove('speaking'), 3000);
  });
  window.TdtChat?.decorate(div, msg); // 1.8.2: link, citazione, reazioni, fissati

  c.appendChild(div);
  scrollChat();
}
function scrollChat() { const el = document.getElementById('chatMessages'); el.scrollTop = el.scrollHeight; }
function updateChatBadge() { const b = document.getElementById('chatBadge'); b.textContent = unreadCount; b.classList.toggle('hidden', unreadCount === 0); }

// ─── Reazioni flottanti ───────────────────────────────────────────────────────
function spawnReaction(emoji) {
  // Suono specifico per la reazione
  sounds?.reaction(emoji);

  const overlay = document.getElementById('reactionsOverlay');
  const count = 6 + Math.floor(Math.random() * 3); // 6-8 particelle
  const baseLeft = 15 + Math.random() * 70;

  for (let i = 0; i < count; i++) {
    const el = document.createElement('div');
    el.className = 'reaction-float';
    el.textContent = emoji;

    // Spread orizzontale attorno al punto base
    const spread = (Math.random() - 0.5) * 30;
    el.style.left = Math.max(5, Math.min(95, baseLeft + spread)) + '%';

    // Animazione con variazioni random per effetto più naturale
    const duration = 5 + Math.random() * 2;   // 5-7s: prima sparivano subito
    const delay = Math.random() * 0.35;
    const xDrift = (Math.random() - 0.5) * 120;
    const scale = 0.8 + Math.random() * 0.6;
    const rotate = (Math.random() - 0.5) * 60;

    el.style.setProperty('--x-drift', xDrift + 'px');
    el.style.setProperty('--rotate', rotate + 'deg');
    el.style.setProperty('--scale', scale);
    el.style.animationDuration = duration + 's';
    el.style.animationDelay = delay + 's';
    el.style.fontSize = (24 + Math.random() * 20) + 'px';

    overlay.appendChild(el);
    setTimeout(() => el.remove(), (duration + delay) * 1000 + 100);
  }
}

// ─── Utils ────────────────────────────────────────────────────────────────────
// ⭐ FIX: timeout sull'ack. Senza, se il server non richiama la callback (eccezione
// prima di callback(), socket droppato a metà richiesta, server sovraccarico) il
// Promise non si risolve MAI → il join resta appeso a "Configurazione media…" per
// sempre. Col timeout risolviamo con {error}, così il chiamante (es. joinRoom che fa
// `if (error) throw`) mostra la schermata d'errore e l'utente può ricaricare.
function socketEmit(event, data = {}, timeoutMs = 15000) {
  return new Promise(resolve => {
    let done = false;
    const t = setTimeout(() => {
      if (done) return;
      done = true;
      console.warn('[socketEmit] timeout su', event);
      _jlog?.('socketEmit TIMEOUT', { event });
      resolve({ error: `Timeout: "${event}" non ha risposto` });
    }, timeoutMs);
    socket.emit(event, data, res => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve(res || {});
    });
  });
}

// ─── Sfondi virtuali + Info + Footer ──────────────────────────────────────────
let backgroundEffect = null;
// Getter live per accesso cross-file (devices.js)
Object.defineProperty(window, 'backgroundEffect', { get: () => backgroundEffect, configurable: true });
let _bgCurrentType = 'none';
let _bgCurrentUrl = null;
let _publicSettings = null;

async function loadPublicSettings() {
  try {
    const r = await fetch('/api/settings/public');
    _publicSettings = await r.json();
    renderFooter();
    applyBranding();
  } catch (e) { /* silent */ }
}

function renderFooter() {
  const f = _publicSettings?.footer;
  const el = document.getElementById('roomFooter');
  if (!el) return;
  const parts = [];
  if (f && f.enabled !== false && f.text) {
    const text = escapeHtml(f.text);
    parts.push(f.link ? `<a href="${escapeHtml(f.link)}" target="_blank" rel="noopener">${text}</a>` : text);
  }
  // numero di versione sempre visibile accanto al "powered by"
  const v = _publicSettings?.version;
  if (v) parts.push(`<span class="app-version" translate="no" title="Versione">v${escapeHtml(v)}</span>`);
  el.innerHTML = parts.join('<span class="app-footer-sep">·</span>');
}

function applyBranding() {
  const b = _publicSettings?.branding;
  if (!b) return;
  if (b.platformName) document.title = `Riunione · ${b.platformName}`;
  // L'accento lo imposta il server nella <head>, già adattato al tema chiaro e
  // scuro: qui NON va sovrascritto col valore grezzo (un colore quasi nero
  // sparirebbe sul tema scuro).
  if (b.accentColor) document.documentElement.style.setProperty('--accent-raw', b.accentColor);
}

function openBackgroundModal() { openFxPanel('bg'); }

function markActiveBackground() {
  document.querySelectorAll('.bg-item').forEach(el => {
    const type = el.dataset.bgType;
    const url = el.dataset.bgUrl;
    // 1.9.0: video e animati si riconoscono dall'indirizzo come le immagini
    const isActive = (type === _bgCurrentType) && (type === 'none' || type === 'blur' || url === _bgCurrentUrl);
    el.classList.toggle('active', isActive);
  });
  document.dispatchEvent(new CustomEvent('tdt:background', { detail: { type: _bgCurrentType, url: _bgCurrentUrl } }));
}
// 1.9.0 — sfondi animati disegnati da backgroundEffect.js: miniatura che si muove al passaggio del mouse
function _fillAnimBackgrounds() {
  const grid = document.getElementById('bgAnimGrid');
  if (!grid || grid.dataset.ready || !window.BackgroundEffect?.ANIMS) return;
  grid.dataset.ready = '1';
  grid.innerHTML = window.BackgroundEffect.ANIMS.map(a => `
    <button class="bg-item bg-anim" data-bg-type="anim" data-bg-url="anim:${escapeHtml(a.id)}" aria-label="${escapeHtml(a.label)}">
      <canvas width="192" height="108" aria-hidden="true"></canvas>
      <span class="bg-label">${escapeHtml(a.label)}</span>
    </button>`).join('');
  grid.querySelectorAll('.bg-item').forEach(btn => {
    const cv = btn.querySelector('canvas'), id = btn.dataset.bgUrl.slice(5);
    window.BackgroundEffect.drawAnimThumb(cv, id, 6);
    let raf = 0, t0 = 0;
    const play = (ts) => { if (!t0) t0 = ts; window.BackgroundEffect.drawAnimThumb(cv, id, 6 + (ts - t0) / 1000 * 3); raf = requestAnimationFrame(play); };
    btn.addEventListener('pointerenter', () => { cancelAnimationFrame(raf); t0 = 0; raf = requestAnimationFrame(play); });
    btn.addEventListener('pointerleave', () => { cancelAnimationFrame(raf); raf = 0; });
    btn.addEventListener('click', async () => { await applyBackground('anim', btn.dataset.bgUrl); _fxSyncActive(); });
  });
}
// sfondi scelti dal proprio computer senza caricarli (ospiti, o caricamento non riuscito): solo in questa scheda
const _localBackgrounds = [];
function _bgItemHtml(b) {
  const thumb = b.video
    ? `<video src="${escapeHtml(b.url)}" muted loop playsinline preload="metadata" aria-hidden="true"></video><span class="bg-play" aria-hidden="true"></span>`
    : `<img src="${escapeHtml(b.thumb || b.url)}" alt="${escapeHtml(b.label)}" loading="lazy" decoding="async">`;
  return `
      <button class="bg-item${b.video ? ' bg-video' : ''}" data-bg-type="${b.video ? 'video' : 'image'}" data-bg-url="${escapeHtml(b.url)}" aria-label="${escapeHtml(b.label)}">
        ${thumb}
        <span class="bg-label">${escapeHtml(b.label)}</span>
      </button>`;
}

async function loadBackgroundPresets() {
  const grid = document.getElementById('bgPresetsGrid');
  grid.innerHTML = '<div class="bg-loading">Caricamento...</div>';
  try {
    const r = await fetch('/api/backgrounds');
    const data = await r.json();
    const all = [...(data.presets || []), ...(data.uploads || []), ..._localBackgrounds];
    _fillAnimBackgrounds(); // 1.9.0
    if (all.length === 0) {
      grid.innerHTML = '<div class="bg-loading">Nessuno sfondo disponibile: usa «Carica» qui sopra.</div>';
      return;
    }
    grid.innerHTML = all.map(_bgItemHtml).join('');
    grid.querySelectorAll('.bg-item').forEach(btn => {
      btn.addEventListener('click', async () => { await applyBackground(btn.dataset.bgType, btn.dataset.bgUrl); _fxSyncActive(); });
      // video: anteprima che si muove al passaggio del mouse
      const v = btn.querySelector('video');
      if (v) { btn.addEventListener('pointerenter', () => v.play().catch(() => { })); btn.addEventListener('pointerleave', () => { v.pause(); }); }
    });
  } catch (e) {
    grid.innerHTML = '<div class="bg-loading">Errore nel caricamento sfondi</div>';
  }

  // Collega anche i bottoni fissi (none/blur)
  document.querySelectorAll('.bg-item.bg-none, .bg-item.bg-blur').forEach(btn => {
    btn.onclick = async () => { await applyBackground(btn.dataset.bgType, null); _fxSyncActive(); };
  });
  markActiveBackground();
}

async function handleBackgroundUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = '';  // reset per poter ricaricare lo stesso file
  if (file.size > 8 * 1024 * 1024) { showToast('File troppo grande (max 8MB)'); return; }
  const isVideo = /^video\//.test(file.type) || /\.(mp4|webm)$/i.test(file.name);
  const type = isVideo ? 'video' : 'image';
  // 1.9.0: chi non ha un account (ospiti) o se il caricamento non va: lo sfondo si usa
  // lo stesso, dal proprio computer, solo in questa scheda (prima: «Upload fallito»)
  const useLocal = async (why) => {
    const url = URL.createObjectURL(file);
    _localBackgrounds.unshift({ url, label: (window.I18n?.t ? window.I18n.t('Solo qui') : 'Solo qui'), video: isVideo, local: true });
    await loadBackgroundPresets();
    await applyBackground(type, url);
    _fxSyncActive();
    showToast(why || 'Sfondo usato solo su questo dispositivo, per questa riunione', 3500);
  };
  const token = localStorage.getItem('tdmeet_token');
  if (!token || sessionStorage.getItem('tdmeet_guest_token')) { await useLocal(); return; }
  showToast('Caricamento sfondo...');
  try {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const buffer = await file.arrayBuffer();
    const r = await fetch(`/api/upload/background?ext=${ext}`, {
      method: 'POST', headers: { 'x-auth-token': token }, body: buffer,
    });
    const data = await r.json().catch(() => ({}));
    if (data.url) {
      await loadBackgroundPresets();
      await applyBackground(type, data.url);
      _fxSyncActive();
    } else if (r.status === 401 || r.status === 403) {
      await useLocal();
    } else {
      showToast('Upload fallito: ' + (data.error || 'errore'));
    }
  } catch (err) { await useLocal('Caricamento non riuscito: lo sfondo vale solo su questo dispositivo'); }
}

async function _applyBackgroundImpl(type, imageUrl) {
  // Chiusura modal (1.6.0: sostituita dal pannello laterale, che resta aperto)
  document.getElementById('bgModal')?.classList.add('hidden');

  // ── Mutua esclusione con effetti viso ───────────────────────────────────
  if (type !== 'none' && faceEffects) {
    showToast('Rimosso effetto viso per applicare sfondo');
    // Azzera anche lo stile colore, altrimenti _applyFaceEffectImpl('none')
    // lascerebbe la pipeline viva: due MediaPipe insieme e stato UI falso.
    _currentStyle = null;
    document.querySelectorAll('#stylesPickerGrid .effect-btn').forEach(b => b.classList.toggle('active', b.dataset.styleId === 'none'));
    await _applyFaceEffectImpl('none');   // stessa coda: chiamata diretta
  }

  // ── "none" → stop del background effect, ripristina camera raw ─────────
  if (type === 'none') {
    if (!backgroundEffect) {
      _bgCurrentType = 'none'; _bgCurrentUrl = null;
      document.getElementById('btnBackground')?.classList.remove('active');
      return;
    }
    const originalTrack = rawCamStream.getVideoTracks()[0];
    if (originalTrack && originalTrack.readyState === 'live') {
      await _restoreCamQuality(originalTrack);
      try { await producers.get('video')?.replaceTrack({ track: originalTrack }); } catch { }
    } else {
      // FIX Firefox: uso il clone del clone (stesso approccio di applyFaceEffect).
      // BackgroundEffect ha internamente _sourceTrackClone ancora vivo; lo riclono
      // prima di stop() per avere un track indipendente e saltare getUserMedia.
      let recoveredTrack = null;
      try {
        const bgClone = backgroundEffect?._sourceTrackClone;
        if (bgClone && bgClone.readyState === 'live') {
          recoveredTrack = bgClone.clone();
          console.log('[applyBackground OFF] track recuperato dal clone BackgroundEffect');
        }
      } catch (e) {
        console.warn('[applyBackground OFF] clone del clone fallito:', e.message);
      }

      if (recoveredTrack && recoveredTrack.readyState === 'live') {
        rawCamStream.getVideoTracks().forEach(t => {
          try { t.stop(); } catch (_) { }
          try { rawCamStream.removeTrack(t); } catch (_) { }
        });
        rawCamStream.addTrack(recoveredTrack);
        window._localCamTrack = recoveredTrack;
        if (producers.get('video')) {
          try { await producers.get('video').replaceTrack({ track: recoveredTrack }); } catch { }
        }
      } else {
        // Fallback: retry loop con getUserMedia
        try {
          console.warn('[applyBackground OFF] clone non disponibile, fallback a getUserMedia');
          const camId = window._localCamTrack?.getSettings?.()?.deviceId;
          rawCamStream.getVideoTracks().forEach(t => {
            try { t.stop(); } catch (_) { }
            try { rawCamStream.removeTrack(t); } catch (_) { }
          });
          try {
            if (window._localCamTrack && window._localCamTrack.readyState !== 'ended') {
              window._localCamTrack.stop();
            }
          } catch (_) { }

          const delays = [300, 500, 800, 1200, 2000, 2500];
          let ns = null;
          let lastErr = null;
          for (let i = 0; i < delays.length; i++) {
            await new Promise(r => setTimeout(r, delays[i]));
            try {
              const _w = window._camPreferred || { width: 1280, height: 720 };
              const constraints = (i < 3 && camId)
                ? { video: { deviceId: { ideal: camId }, width: { ideal: _w.width }, height: { ideal: _w.height } } }
                : { video: { width: { ideal: _w.width }, height: { ideal: _w.height } } };
              ns = await navigator.mediaDevices.getUserMedia(constraints);
              console.log(`[applyBackground OFF] camera riacquisita al tentativo ${i + 1}/${delays.length}`);
              break;
            } catch (err) {
              lastErr = err;
              console.warn(`[applyBackground OFF] tentativo ${i + 1}/${delays.length} fallito:`, err.message);
            }
          }
          if (!ns) throw lastErr || new Error('Camera non ri-acquisibile');
          const newT = ns.getVideoTracks()[0];
          rawCamStream.addTrack(newT);
          window._localCamTrack = newT;
          if (producers.get('video')) await producers.get('video').replaceTrack({ track: newT });
        } catch (err) {
          console.error('[applyBackground OFF] ripristino camera fallito:', err);
          showToast('Errore ripristino camera: ricarica la pagina per continuare');
        }
      }
    }
    const v = document.getElementById('video-local');
    if (v) v.srcObject = rawCamStream;
    backgroundEffect.stop();
    backgroundEffect = null;
    await _ensureCameraAlive();
    await _syncLocalVideoToCamera('sfondo rimosso');
    _bgCurrentType = 'none'; _bgCurrentUrl = null;
    document.getElementById('btnBackground')?.classList.remove('active');
    showToast('Sfondo rimosso');
    return;
  }

  // ── Altrimenti: crea/aggiorna pipeline sfondo ──────────────────────────
  showToast('Caricamento sfondo...', 2000);

  // Se già attivo, basta cambiare tipo/url
  if (backgroundEffect && backgroundEffect.loaded) {
    backgroundEffect.setBackground({ type, imageUrl });
    _bgCurrentType = type; _bgCurrentUrl = imageUrl;
    document.getElementById('btnBackground')?.classList.add('active');
    showToast(type === 'blur' ? 'Sfocatura attivata' : 'Sfondo applicato');
    return;
  }

  // Prima attivazione
  _saveCamBaseline();
  try {
    if (backgroundEffect) { try { backgroundEffect.stop(); } catch { } }
    backgroundEffect = new BackgroundEffect();
    const outStream = await backgroundEffect.apply(rawCamStream, { type, imageUrl });
    const newTrack = outStream.getVideoTracks()[0];
    if (!newTrack || newTrack.readyState !== 'live') throw new Error('track canvas non valido');

    if (producers.get('video')) {
      await producers.get('video').replaceTrack({ track: newTrack });
    }
    const v = document.getElementById('video-local');
    if (v) v.srcObject = new MediaStream([newTrack]);

    _bgCurrentType = type; _bgCurrentUrl = imageUrl;
    document.getElementById('btnBackground')?.classList.add('active');
    showToast(type === 'blur' ? 'Sfocatura attivata' : 'Sfondo applicato');
  } catch (e) {
    showToast('Errore: ' + e.message);
    if (backgroundEffect) { try { backgroundEffect.stop(); } catch { } backgroundEffect = null; }
  }
}

function openInfoModal() {
  const modal = document.getElementById('infoModal');
  const body = document.getElementById('infoModalBody');
  if (!body) return;

  const info = _publicSettings?.info || {};
  const branding = _publicSettings?.branding || {};
  const footer = _publicSettings?.footer || {};

  const logoHtml = branding.logoUrl ? `<div class="info-logo"><img src="${escapeHtml(branding.logoUrl)}"></div>` : '';
  const companyName = info.companyName ? escapeHtml(info.companyName) : '';
  const companyEmail = info.companyEmail ? escapeHtml(info.companyEmail) : '';
  const companySite = info.companySite ? escapeHtml(info.companySite) : '';
  const devTitle = info.developerTitle ? escapeHtml(info.developerTitle) : '';
  const platformName = escapeHtml(branding.platformName || '');
  // AGPL-3.0 §13: chi usa il servizio in rete deve poter avere il sorgente.
  const sourceUrl = /^https?:\/\//i.test(_publicSettings?.sourceUrl || '') ? escapeHtml(_publicSettings.sourceUrl) : '';

  body.innerHTML = `
    ${logoHtml}
    <h4>Piattaforma</h4>
    <p><strong>${platformName}</strong></p>

    ${companyName || companyEmail || companySite ? `<h4>Azienda</h4>
    ${companyName ? `<p><strong>${companyName}</strong></p>` : ''}
    ${companyEmail ? `<p>📧 <a href="mailto:${companyEmail}">${companyEmail}</a></p>` : ''}
    ${companySite ? `<p>🌐 <a href="${companySite}" target="_blank" rel="noopener">${companySite}</a></p>` : ''}` : ''}

    <div class="info-credits">
      ${devTitle ? `${devTitle}<br>` : ''}
      ${_publicSettings?.version ? `<span>Versione ${escapeHtml(_publicSettings.version)}</span><br>` : ''}
      Software open source · AGPL-3.0${sourceUrl ? ` · <a href="${sourceUrl}" target="_blank" rel="noopener">Codice sorgente</a>` : ''}
      ${footer.text && footer.link ? `<br><a href="${escapeHtml(footer.link)}" target="_blank" rel="noopener" style="opacity:0.7">${escapeHtml(footer.text)}</a>` : ''}
    </div>
  `;
  modal.classList.remove('hidden');
}

function escapeHtml(s) {
  if (s == null) return '';
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ── Popover statistiche rete (hover/tap sulle barrette del tile) ──────────
// Stile Jitsi: risoluzione, fps, bitrate, packet loss, jitter, layer, codec.
// Sampling 1s solo mentre il popover è aperto (zero costo a riposo).
let _nqPop = null, _nqTimer = null, _nqPeer = null, _nqPrev = new Map();

function _nqClose() {
  if (_nqTimer) { clearInterval(_nqTimer); _nqTimer = null; }
  _nqPop?.remove(); _nqPop = null; _nqPeer = null; _nqPrev.clear();
}

async function _nqSample(peerId) {
  const isLocal = peerId === 'local' || peerId === socket?.id;
  const rows = [];
  const kb = (key, bytes, ts) => {
    const p = _nqPrev.get(key); _nqPrev.set(key, { bytes, ts });
    if (!p || ts <= p.ts) return null;
    return Math.max(0, Math.round((bytes - p.bytes) * 8 / (ts - p.ts)));
  };
  if (isLocal) {
    for (const [kind, prod] of producers) {
      if (!prod || prod.closed) continue;
      try {
        let tot = 0, layers = 0, res = '', fps = null;
        (await prod.getStats()).forEach(r => {
          if (r.type !== 'outbound-rtp') return;
          const k = kb('o:' + prod.id + ':' + (r.rid || 'x'), r.bytesSent || 0, r.timestamp);
          if (k != null) tot += k;
          if (r.active !== false && (r.bytesSent || 0) > 0) layers++;
          if (r.frameWidth) { res = `${r.frameWidth}×${r.frameHeight}`; fps = r.framesPerSecond; }
        });
        rows.push({ label: kind === 'video' ? '↑ Video (invio)' : kind === 'screen' ? '↑ Schermo' : '↑ Audio (invio)',
                    kbps: tot, res, fps, extra: kind === 'video' && layers ? `${layers} layer attivi` : '' });
      } catch (e) { /* ignore */ }
    }
  } else {
    for (const [id, c] of consumers) {
      if (c.appData?.producerPeerId !== peerId || c.closed) continue;
      try {
        (await c.getStats()).forEach(r => {
          if (r.type !== 'inbound-rtp') return;
          const k = kb('i:' + id, r.bytesReceived || 0, r.timestamp);
          const isVid = c.kind === 'video';
          const mt = c.appData?.mediaType;
          const pref = _lastSentLayers.get(c.id);
          rows.push({
            label: mt === 'screen' ? '↓ Schermo' : isVid ? '↓ Video' : '↓ Audio',
            kbps: k, res: r.frameWidth ? `${r.frameWidth}×${r.frameHeight}` : '',
            fps: r.framesPerSecond, lost: r.packetsLost,
            jit: r.jitter != null ? Math.round(r.jitter * 1000) : null,
            extra: isVid && mt !== 'screen' && pref ? `layer ${pref.split(':')[0]}` : '',
          });
        });
      } catch (e) { /* ignore */ }
    }
  }
  return rows;
}

function _nqRender(rows, name, level) {
  if (!_nqPop) return;
  const fmt = (v, suf = '') => (v == null || v === '' ? '—' : v + suf);
  let html = `<h4><span class="nq-dot" data-level="${parseInt(level, 10) || 3}"></span>${escapeHtml(name)}</h4><table>`;
  for (const r of rows) {
    html += `<tr><td colspan="2" style="color:#c7d2fe;padding-top:5px;">${r.label}${r.extra ? ` <span style="color:#6b7280;">· ${r.extra}</span>` : ''}</td></tr>`;
    if (r.res) html += `<tr><td>Risoluzione</td><td>${r.res}${r.fps ? ' @ ' + Math.round(r.fps) + 'fps' : ''}</td></tr>`;
    html += `<tr><td>Bitrate</td><td>${fmt(r.kbps, ' kbps')}</td></tr>`;
    if (r.lost != null) html += `<tr><td>Pacchetti persi</td><td>${r.lost}</td></tr>`;
    if (r.jit != null) html += `<tr><td>Jitter</td><td>${r.jit} ms</td></tr>`;
  }
  if (!rows.length) html += `<tr><td colspan="2">In attesa di dati…</td></tr>`;
  html += `</table><div class="nq-sep"></div>
    <button class="nq-ds ${_dataSaver ? 'on' : ''}">🍃 Risparmio dati: ${_dataSaver ? 'ATTIVO' : 'spento'}</button>`;
  _nqPop.innerHTML = html;
  _nqPop.querySelector('.nq-ds')?.addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('btnDataSaver')?.dispatchEvent(new Event('click'));
    _nqRender(rows, name, level); // aggiorna subito l'etichetta
  });
}

async function _nqOpen(peerId, anchorEl) {
  if (_nqPeer === peerId) return;
  _nqClose();
  _nqPeer = peerId;
  _nqPop = document.createElement('div');
  _nqPop.className = 'netq-popover';
  document.body.appendChild(_nqPop);
  const name = (peerId === 'local' || peerId === socket?.id) ? 'Tu' : (peers.get(peerId)?.displayName || 'Partecipante');
  const level = anchorEl?.dataset.level || 3;
  _nqRender([], name, level);
  // posizione: sotto le barrette, dentro lo schermo
  const r = anchorEl.getBoundingClientRect();
  const place = () => {
    const pw = _nqPop.offsetWidth, ph = _nqPop.offsetHeight;
    let x = Math.min(Math.max(8, r.left), window.innerWidth - pw - 8);
    let y = r.bottom + 6;
    if (y + ph > window.innerHeight - 8) y = Math.max(8, r.top - ph - 6);
    _nqPop.style.left = x + 'px'; _nqPop.style.top = y + 'px';
  };
  place();
  const tick = async () => { const rows = await _nqSample(peerId); if (_nqPeer === peerId) { _nqRender(rows, name, anchorEl?.dataset.level || level); place(); } };
  await tick();
  _nqTimer = setInterval(tick, 1000);
}

// Delegation: hover desktop + tap mobile sulle barrette di qualsiasi tile
document.addEventListener('mouseover', (e) => {
  const nq = e.target.closest?.('.tile-netq');
  if (nq) { const pid = nq.closest('.video-tile')?.dataset.peerId; if (pid) _nqOpen(pid, nq); }
});
document.addEventListener('mouseout', (e) => {
  if (!_nqPop) return;
  const to = e.relatedTarget;
  if (to && (_nqPop.contains(to) || to.closest?.('.tile-netq'))) return;
  if (e.target.closest?.('.tile-netq') || _nqPop.contains(e.target)) setTimeout(() => {
    if (_nqPop && !_nqPop.matches(':hover') && !document.querySelector('.tile-netq:hover')) _nqClose();
  }, 250);
});
document.addEventListener('click', (e) => {
  const nq = e.target.closest?.('.tile-netq');
  if (nq) { e.stopPropagation(); const pid = nq.closest('.video-tile')?.dataset.peerId; // 1.5.2: non fissare il riquadro
    if (pid) { if (_nqPeer === pid) _nqClose(); else _nqOpen(pid, nq); }
    return; }
  if (_nqPop && !_nqPop.contains(e.target)) _nqClose();
}, true); // capture: il click sulle barrette non deve arrivare al riquadro (che lo fissa)


// ─── Diagnostica connessione → server (vedi server/connlog.js) ─────────────
// Manda al server: info rete (4g/wifi, rtt, downlink), online/offline, cambio
// rete, visibilità pagina (app in background / schermo bloccato: su iOS Safari
// uccide WebRTC). Il server le logga come [CONN] accanto a ICE/DTLS server-side,
// così una caduta si legge tutta in un posto: docker logs td-meet | grep CONN
// oppure tdConnLog() dalla console (solo host).
let _connDiagStarted = false;
let _wakeLock = null;

async function _acquireWakeLock() {
  // ⭐ Wake Lock: tiene lo schermo acceso in chiamata. Su telefono il blocco
  // schermo automatico ferma camera/mic e spesso butta giù la connessione.
  if (!('wakeLock' in navigator) || _wakeLock) return;
  try {
    _wakeLock = await navigator.wakeLock.request('screen');
    _wakeLock.addEventListener('release', () => { _wakeLock = null; });
  } catch (e) { /* non concesso (batteria bassa, tab non visibile): ignora */ }
}

function _netSnapshot() {
  const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  return {
    online: navigator.onLine,
    conn: c ? { type: c.type, effectiveType: c.effectiveType, downlink: c.downlink, rtt: c.rtt, saveData: c.saveData } : null,
  };
}

function _startConnDiag() {
  if (_connDiagStarted) return;
  _connDiagStarted = true;

  const send = (why) => { try { if (socket?.connected) socket.emit('clientNetInfo', { why, ..._netSnapshot() }); } catch (e) { /* ignore */ } };
  send('join');

  const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  let _lastChange = 0;
  if (c && typeof c.addEventListener === 'function') {
    c.addEventListener('change', () => {
      const now = Date.now();
      if (now - _lastChange < 1500) return; // throttle
      _lastChange = now;
      send('change');
    });
  }
  window.addEventListener('online',  () => send('online'));
  window.addEventListener('offline', () => send('offline'));

  document.addEventListener('visibilitychange', () => {
    const state = document.visibilityState;
    try { if (socket?.connected) socket.emit('clientVisibility', { state }); } catch (e) { /* ignore */ }
    if (state === 'visible') { _acquireWakeLock(); send('visible'); }
  });

  // Riconnessione socket: rimanda la snapshot rete
  if (socket?.io) socket.io.on('reconnect', () => send('reconnect'));

  _acquireWakeLock();
  window.addEventListener('pagehide', () => { try { _wakeLock?.release(); } catch (e) { /* ignore */ } });
}

// Console (solo host): tdConnLog()          → eventi di questa stanza
//                      tdConnLog('Maria')   → filtra per nome peer
window.tdConnLog = async function (peerFilter) {
  const token = localStorage.getItem('tdmeet_token');
  if (!token) { console.error('tdConnLog: disponibile solo per host loggati'); return; }
  const q = new URLSearchParams({ room: ROOM_ID, limit: '300' });
  if (peerFilter) q.set('peer', peerFilter);
  const r = await fetch('/api/connlog?' + q.toString(), { headers: { 'x-auth-token': token } });
  if (!r.ok) { console.error('tdConnLog: HTTP', r.status); return; }
  const { events } = await r.json();
  console.error(`[CONN] ${events.length} eventi per stanza ${ROOM_ID}${peerFilter ? ' / peer ~' + peerFilter : ''}`);
  console.table(events.map(e => {
    const { ts, peer, event, transports, producers, ...rest } = e;
    return { ora: ts.slice(11, 19), peer, evento: event, dettagli: JSON.stringify(rest),
             transports: transports ? JSON.stringify(transports) : '', producers: producers ? JSON.stringify(producers) : '' };
  }));
  return events;
};

// ─── Diagnostica WebRTC per-persona (console: tdDiag()) ───────────────────────
// Auto-campiona 1s e calcola il bitrate REALE con una sola chiamata. Raggruppa
// per peer (nome), mostra risoluzione (= layer ricevuto), fps, loss, e il layer
// che abbiamo CHIESTO (preferred). console.error per bypassare il silenziatore prod.
window.tdDiag = async function () {
  const log = (...a) => console.error(...a);
  const SLNAME = { 0: 'r0~270p', 1: 'r1~540p', 2: 'r2~1080p' };

  // snapshot bytes per chiave
  const snap = async () => {
    const m = new Map();
    for (const [kind, p] of producers) {
      try { (await p.getStats()).forEach(r => {
        if (r.type === 'outbound-rtp') m.set('out:' + p.id + ':' + (r.rid || 'x'),
          { bytes: r.bytesSent || 0, ts: r.timestamp, r });
      }); } catch {}
    }
    for (const [id, c] of consumers) {
      try { (await c.getStats()).forEach(r => {
        if (r.type === 'inbound-rtp') m.set('in:' + id,
          { bytes: r.bytesReceived || 0, ts: r.timestamp, r, c });
      }); } catch {}
    }
    return m;
  };

  const a = await snap();
  await new Promise(r => setTimeout(r, 1000));
  const b = await snap();
  const kbps = (k) => {
    const x = a.get(k), y = b.get(k);
    if (!x || !y) return '—';
    const dt = (y.ts - x.ts) / 1000;
    if (dt <= 0) return '0';
    return Math.round(((y.bytes - x.bytes) * 8) / dt / 1000) + ' kbps';
  };

  log('═══════════════════════════════════════════════════════════');
  log('  TD MEET — Diagnostica WebRTC   (tetto layer device/rete: ' + (SLNAME[_maxSpatial] || _maxSpatial) + ')');
  log('═══════════════════════════════════════════════════════════');

  log('\n🔼 TU stai trasmettendo:');
  let txAny = false;
  for (const [kind, p] of producers) {
    for (const k of b.keys()) {
      if (!k.startsWith('out:' + p.id + ':')) continue;
      txAny = true;
      const r = b.get(k).r;
      log(`  ${kind} [rid=${r.rid || 'single'}]`, {
        bitrate: kbps(k),
        res: r.frameWidth ? `${r.frameWidth}x${r.frameHeight}` : 'n/a',
        fps: r.framesPerSecond ?? 'n/a',
        limit: r.qualityLimitationReason || 'none',
      });
    }
  }
  if (!txAny) log('  (niente in trasmissione)');

  log('\n🔽 RICEVI dai peer:');
  if (consumers.size === 0) { log('  (nessun peer)'); }
  else {
    // raggruppa per peer
    const byPeer = new Map();
    for (const [id, c] of consumers) {
      const pid = c.appData?.producerPeerId || '?';
      if (!byPeer.has(pid)) byPeer.set(pid, []);
      byPeer.get(pid).push([id, c]);
    }
    for (const [pid, list] of byPeer) {
      const name = peers.get(pid)?.displayName || pid;
      log(`\n  👤 ${name}`);
      for (const [id, c] of list) {
        const e = b.get('in:' + id); const r = e?.r;
        const want = _lastSentLayers.get(id);
        log(`     ${c.kind} [${c.appData?.mediaType || 'n/a'}]`, {
          bitrate: kbps('in:' + id),
          res: r?.frameWidth ? `${r.frameWidth}x${r.frameHeight}` : 'n/a',
          fps: r?.framesPerSecond ?? 'n/a',
          lost: r?.packetsLost ?? 'n/a',
          jitter: r?.jitter != null ? r.jitter.toFixed(3) + 's' : 'n/a',
          ...(c.kind === 'video' && want ? { chiesto: want + ' (sl:tl)' } : {}),
        });
      }
    }
  }

  log('\n📊 ' + peers.size + ' peer | producers: ' + producers.size + ' | consumers: ' + consumers.size);
  log('═══════════════════════════════════════════════════════════\n');
  return 'OK';
};

// ════════════════════════════════════════════════════════════════════════════
// AUDIO ROBUSTEZZA — banner unblock, mute warning, hot-plug device
// ════════════════════════════════════════════════════════════════════════════

// ─── Banner "Audio bloccato dal browser" ─────────────────────────────────────
// ⭐ 1.5.1: il banner resta finché l'audio non parte DAVVERO.
// Prima si chiudeva da solo dopo 60 s mostrando "🔊 Audio attivato" anche se
// il browser lo teneva ancora bloccato: chi non toccava in tempo restava senza
// sentire e senza saperlo. Ora: si sblocca con un tocco qualsiasi sulla pagina
// (listener globale _tdUnblockMedia) o sul banner, e il banner sparisce solo
// quando nessun audio remoto è più fermo.
let _audioUnblockShown = false;
let _unblockCheckPending = false;
let _unblockFailAt = 0;
function _remoteAudiosPaused() {
  let n = 0;
  if (window._tdmeetPeerAudios) {
    for (const [, a] of window._tdmeetPeerAudios) if (a && a.srcObject && a.isConnected && a.paused) n++;
  }
  return n;
}
function _hideAudioUnblockBanner() {
  document.getElementById('audioUnblockBanner')?.classList.add('hidden');
  _audioUnblockShown = false;
}
// chiamata quando un audio remoto parte (anche da solo): se era tutto bloccato e ora no, via il banner
function _checkAudioUnblocked() {
  if (!_audioUnblockShown || _remoteAudiosPaused() > 0) return;
  _hideAudioUnblockBanner();
  let playing = 0;
  if (window._tdmeetPeerAudios) for (const [, a] of window._tdmeetPeerAudios) if (a && a.isConnected && !a.paused) playing++;
  if (!playing) return; // chi era bloccato è uscito: niente da annunciare
  showToast?.('🔊 Audio attivato', 2000);
  _mediaDiag('unblocked', { n: playing });
}
function _afterUnblockTry(tries) {
  if (_unblockCheckPending) return;
  _unblockCheckPending = true;
  Promise.allSettled(tries).then(() => {
    _unblockCheckPending = false;
    if (!_audioUnblockShown) return;
    const still = _remoteAudiosPaused();
    if (still === 0) { _checkAudioUnblocked(); return; }
    console.warn('[unblock] audio ancora bloccato su', still, 'stream');
    if (Date.now() - _unblockFailAt > 10000) { _unblockFailAt = Date.now(); _mediaDiag('unblock-failed', { n: still }); }
  });
}
function showAudioUnblockBanner() {
  if (_audioUnblockShown) return;
  const banner = document.getElementById('audioUnblockBanner');
  if (!banner) return;
  _audioUnblockShown = true;
  banner.classList.remove('hidden');
  // il tocco sul banner è già preso dal listener globale (capture); questo è
  // solo una sicurezza per i browser che non propagano l'evento
  banner.onclick = () => _tdUnblockMedia();
}

// ─── Media health: avvisa l'utente quando il SUO audio/video non sta partendo ─
// (permesso negato, device occupato, produce fallito). Il problema classico è
// l'audio: il pulsante sembra "non muto" ma nessun producer esiste → gli altri
// non sentono e l'utente non se ne accorge. Qui mostriamo un banner persistente
// con pulsante "Riprova" + evidenziamo il pulsante in errore.
let _mediaErrStylesInjected = false;
function _injectMediaErrStyles() {
  if (_mediaErrStylesInjected) return;
  _mediaErrStylesInjected = true;
  const s = document.createElement('style');
  s.id = 'tdMediaErrStyle';
  s.textContent = `
    .td-media-banner{position:fixed;left:50%;transform:translateX(-50%);z-index:10000;
      display:flex;align-items:center;gap:12px;max-width:92vw;
      color:#fff;border-radius:12px;padding:12px 16px;
      box-shadow:0 6px 24px rgba(0,0,0,.35);font-family:inherit;font-size:14px;line-height:1.3;
      animation:tdMediaIn .25s ease;}
    @keyframes tdMediaIn{from{opacity:0;transform:translate(-50%,8px);}to{opacity:1;transform:translate(-50%,0);}}
    #tdMicErrorBanner{bottom:104px;background:#d93025;}
    #tdCamErrorBanner{bottom:168px;background:#b8530a;}
    .td-media-banner .tdme-ico{font-size:20px;flex:0 0 auto;}
    .td-media-banner .tdme-txt{flex:1 1 auto;}
    .td-media-banner .tdme-title{font-weight:700;}
    .td-media-banner .tdme-sub{opacity:.92;font-size:12px;margin-top:2px;}
    .td-media-banner button{flex:0 0 auto;background:#fff;color:#222;border:0;border-radius:8px;
      padding:8px 14px;font-weight:700;font-size:13px;cursor:pointer;}
    .td-media-banner button:disabled{opacity:.6;cursor:default;}
    .ctrl-btn.td-media-fault{box-shadow:0 0 0 3px #d93025 inset !important;}
    .ctrl-btn.td-media-fault.cam{box-shadow:0 0 0 3px #b8530a inset !important;}
    @media(max-width:640px){
      #tdMicErrorBanner{bottom:150px;}
      #tdCamErrorBanner{bottom:212px;}
      .td-media-banner{font-size:13px;padding:10px 12px;gap:10px;}
    }`;
  document.head.appendChild(s);
}

function setMicError(sub) {
  _injectMediaErrStyles();
  document.getElementById('btnMic')?.classList.add('td-media-fault');
  let b = document.getElementById('tdMicErrorBanner');
  if (!b) {
    b = document.createElement('div');
    b.id = 'tdMicErrorBanner';
    b.className = 'td-media-banner';
    b.innerHTML = `<span class="tdme-ico">🎤</span>
      <span class="tdme-txt"><span class="tdme-title">Il tuo microfono non è attivo — gli altri NON ti sentono</span>
      <span class="tdme-sub"></span></span>
      <button type="button">Riprova</button>`;
    document.body.appendChild(b);
    b.querySelector('button').addEventListener('click', async () => {
      const btn = b.querySelector('button');
      btn.disabled = true; btn.textContent = '…';
      try {
        micMuted = false;
        await produceAudio();
        if (producers.get('audio')) {
          const mic = document.getElementById('btnMic');
          mic?.classList.remove('off');
          document.querySelector('#btnMic .icon-on')?.classList.remove('hidden');
          document.querySelector('#btnMic .icon-off')?.classList.add('hidden');
          setTileMuted('local', false);
          socket?.emit('mediaState', { type: 'audio', status: false });
        }
      } catch (e) { console.error('[micError retry]', e); }
      btn.disabled = false; btn.textContent = 'Riprova';
    });
  }
  b.querySelector('.tdme-sub').textContent = sub || "Controlla i permessi del microfono nel browser o se è usato da un'altra app.";
}
function clearMicError() {
  document.getElementById('btnMic')?.classList.remove('td-media-fault');
  document.getElementById('tdMicErrorBanner')?.remove();
}

function setCamError(sub) {
  _injectMediaErrStyles();
  document.getElementById('btnCamera')?.classList.add('td-media-fault', 'cam');
  let b = document.getElementById('tdCamErrorBanner');
  if (!b) {
    b = document.createElement('div');
    b.id = 'tdCamErrorBanner';
    b.className = 'td-media-banner';
    b.innerHTML = `<span class="tdme-ico">📷</span>
      <span class="tdme-txt"><span class="tdme-title">La tua videocamera non è attiva</span>
      <span class="tdme-sub"></span></span>
      <button type="button">Riprova</button>`;
    document.body.appendChild(b);
    b.querySelector('button').addEventListener('click', async () => {
      const btn = b.querySelector('button');
      btn.disabled = true; btn.textContent = '…';
      try {
        camOff = false;
        const pv = producers.get('video');
        if (pv && !pv.closed) {
          // 1.5.8: producer in pausa con la camera morta: si riapre la camera
          if (await _reviveCamera(pv)) { if (localCamTrack) localCamTrack.enabled = true; pv.resume(); socket?.emit('resumeProducer', { producerId: pv.id }); clearCamError(); }
          else camOff = true;
        } else await produceVideo();
        if (producers.get('video') && !camOff) {
          const cam = document.getElementById('btnCamera');
          cam?.classList.remove('off');
          document.querySelector('#btnCamera .icon-on')?.classList.remove('hidden');
          document.querySelector('#btnCamera .icon-off')?.classList.add('hidden');
          setTileVideo('local', rawCamStream, true);
          socket?.emit('mediaState', { type: 'video', status: false });
        }
      } catch (e) { console.error('[camError retry]', e); }
      btn.disabled = false; btn.textContent = 'Riprova';
    });
  }
  b.querySelector('.tdme-sub').textContent = sub || "Controlla i permessi della camera nel browser o se è usata da un'altra app.";
}
function clearCamError() {
  document.getElementById('btnCamera')?.classList.remove('td-media-fault', 'cam');
  document.getElementById('tdCamErrorBanner')?.remove();
}

// ─── Mute warning: rileva se l'utente parla mentre è in mute ─────────────────
let _muteWarningCtx = null;
let _muteWarningRAF = null;
let _muteWarningHideTimer = null;
async function startMuteWarningDetection() {
  stopMuteWarningDetection();
  if (!localMicTrack) return; // niente mic → non possiamo sapere

  let monitorTrack = null;
  try {
    const ctx = _muteWarningCtx = new (window.AudioContext || window.webkitAudioContext)();
    // (resume con un tetto: su Firefox senza gesto dell'utente può non tornare mai)
    if (ctx.state === 'suspended') await Promise.race([ctx.resume().catch(() => { }), new Promise(r => setTimeout(r, 800))]);
    // se nel frattempo è arrivato uno stop (unmute veloce / push-to-talk) non si va
    // avanti; lo stop ha GIÀ chiuso questo contesto: niente seconda chiusura
    if (_muteWarningCtx !== ctx) { _closeAudioCtx(ctx); return; }

    // Importante: usiamo un MediaStream costruito ad-hoc col SOLO mic track,
    // perché localMicTrack.enabled=false (mute) silenzia il flusso outbound MA
    // il dato grezzo del microfono è ancora leggibile via Web Audio.
    // Tuttavia, su molti browser MediaStreamSource su un track con enabled=false
    // restituisce silenzio. Allora cloniamo il track per il monitoring.
    monitorTrack = localMicTrack.clone();
    monitorTrack.enabled = true; // il clone è separato, niente effetti collaterali sull'outbound
    const monitorStream = new MediaStream([monitorTrack]);

    const src = _muteWarningCtx.createMediaStreamSource(monitorStream);
    const analyser = _muteWarningCtx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.5;
    src.connect(analyser);

    const data = new Uint8Array(analyser.frequencyBinCount);
    let sustainedFrames = 0;

    const tick = () => {
      analyser.getByteFrequencyData(data);
      // Energia in banda voce (200–4000 Hz approssimativi → bin centrali su 22kHz)
      let sum = 0; for (let i = 4; i < 80; i++) sum += data[i];
      const avg = sum / 76;

      if (avg > 22) {
        sustainedFrames++;
        // ~25 frame ≈ 400ms di voce → mostra il banner
        if (sustainedFrames >= 25) showMuteWarning();
      } else {
        sustainedFrames = Math.max(0, sustainedFrames - 2);
      }
      _muteWarningRAF = requestAnimationFrame(tick);
    };
    tick();

    // Cleanup quando il monitor track muore
    monitorTrack.addEventListener('ended', stopMuteWarningDetection);
    _muteWarningCtx._monitorTrack = monitorTrack; // tenere riferimento per stop
  } catch (e) {
    try { monitorTrack?.stop(); } catch (_) { }   // niente cloni del microfono lasciati accesi
    console.warn('[muteWarning] init fallito', e);
  }
}

function stopMuteWarningDetection() {
  if (_muteWarningRAF) { cancelAnimationFrame(_muteWarningRAF); _muteWarningRAF = null; }
  const ctx = _muteWarningCtx;
  _muteWarningCtx = null; // PRIMA di chiudere: l'evento 'ended' del clone richiama questa funzione
  if (ctx) {
    const mt = ctx._monitorTrack; ctx._monitorTrack = null;
    if (mt) { mt.removeEventListener('ended', stopMuteWarningDetection); try { mt.stop(); } catch { } }
    _closeAudioCtx(ctx);
  }
}
// 1.8.0: chiude un AudioContext una volta sola (la seconda chiusura è un errore
// "InvalidStateError" non gestito, la Promise rifiutata finiva in console)
function _closeAudioCtx(ctx) {
  if (!ctx || ctx._tdClosed || ctx.state === 'closed') return;
  ctx._tdClosed = true;
  try { const r = ctx.close(); if (r && r.catch) r.catch(() => { }); } catch (_) { }
}

function showMuteWarning() {
  const b = document.getElementById('muteWarningBanner');
  if (!b) return;
  b.classList.remove('hidden');
  clearTimeout(_muteWarningHideTimer);
  // Si nasconde da solo dopo 2.5s di silenzio
  _muteWarningHideTimer = setTimeout(() => { b.classList.add('hidden'); }, 2500);
}
function hideMuteWarning() {
  const b = document.getElementById('muteWarningBanner');
  if (!b) return;
  b.classList.add('hidden');
  clearTimeout(_muteWarningHideTimer);
}

/* ═══════════════════════════════════════════════════════════════════════════
   Microfono: controllo di salute
   ───────────────────────────────────────────────────────────────────────────
   Il microfono può "morire" restando in apparenza acceso: il sistema operativo
   lo passa a un'altra app o lo silenzia (track.muted), l'ingresso finisce a
   volume zero (silenzio digitale perfetto, tutti campioni a 0), oppure i
   pacchetti smettono di partire. L'interfaccia dice "acceso", gli altri non
   sentono niente. Qui, ogni secondo, mentre NON sei in muto:
   • track silenziato dal sistema per più di 4 s     → si riapre il microfono
   • silenzio digitale assoluto per più di 8 s       → si riapre il microfono
   • byte audio inviati fermi                         → annotato nel log (diagnosi)
   Il ripristino sostituisce il track nel producer (niente rinegoziazione, gli
   altri non si accorgono di nulla) ed è limitato a un tentativo ogni 30 s.
   Ogni evento finisce nel log connessioni: tdConnLog() lo mostra.
   ═══════════════════════════════════════════════════════════════════════════ */
const _micHealth = {
  timer: null, ctx: null, an: null, buf: null, trackId: null,
  mutedSince: 0, zeroSince: 0, flatSince: 0, lastBytes: -1, tick: 0,
  recovering: false, lastRecover: 0, silenceFixes: 0,
};

function _micDiag(why, extra) {
  console.warn('[mic-health]', why, extra || '');
  try { if (socket?.connected) socket.emit('clientNetInfo', { why: String(why).slice(0, 20), online: navigator.onLine }); } catch (_) { }
}

function _micAttachAnalyser(track) {
  try {
    if (!_micHealth.ctx) _micHealth.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (_micHealth.src) { try { _micHealth.src.disconnect(); } catch (_) { } }
    const an = _micHealth.ctx.createAnalyser();
    an.fftSize = 512;
    const src = _micHealth.ctx.createMediaStreamSource(new MediaStream([track]));
    src.connect(an);
    _micHealth.src = src;
    _micHealth.an = an;
    _micHealth.buf = new Float32Array(an.fftSize);
    _micHealth.trackId = track.id;
  } catch (e) { _micHealth.an = null; }
}

async function _recoverMic(reason) {
  if (_micHealth.recovering) return false;
  if (Date.now() - _micHealth.lastRecover < 30000) return false;
  _micHealth.recovering = true;
  _micHealth.lastRecover = Date.now();
  _micDiag('mic-fix:' + reason);
  try {
    const deviceId = window._tdmeetSelectedAudio || localMicTrack?.getSettings?.()?.deviceId;
    const s = await _getMicStream(deviceId);
    const nt = s.getAudioTracks()[0];
    if (!nt) throw new Error('nessun track');
    const old = localMicTrack;
    const p = producers.get('audio');
    if (p) await p.replaceTrack({ track: window.TdtNoise?.enabled ? window.TdtNoise.setSource(nt) : nt });
    nt.enabled = !micMuted;
    if (rawCamStream) {
      rawCamStream.getAudioTracks().forEach(t => { if (t !== nt) { try { rawCamStream.removeTrack(t); } catch (_) { } } });
      rawCamStream.addTrack(nt);
    }
    localMicTrack = nt;
    window._localMicTrack = nt;
    if (old && old !== nt) { try { old.stop(); } catch (_) { } }
    window._reinitSpeakingDetection?.();
    recorder?.refreshAudio?.();
    _micHealth.trackId = null;
    _micHealth.mutedSince = _micHealth.zeroSince = _micHealth.flatSince = 0;
    _micHealth.lastBytes = -1;
    // 1.5.2: il microfono è muto a livello di sistema/cuffie (il nuovo track nasce
    // già muto): non c'è niente da "ripristinare" — niente toast e si riprova
    // tra 2 minuti invece che ogni 30 s (prima: toast in loop)
    if (nt.muted) { _micHealth.lastRecover = Date.now() + 90000; _micDiag('mic-still-os-muted'); return false; }
    showToast('Il microfono si era bloccato: ripristinato', 3500);
    _micDiag('mic-ok');
    return true;
  } catch (e) {
    _micDiag('mic-fix-fail', e?.message);
    // producer chiuso: il "Riprova" del banner ne crea uno nuovo e pulito
    try { closeProducer('audio'); } catch (_) { }
    setMicError('Il microfono non trasmette: forse lo sta usando un\'altra app. Chiudila e premi "Riprova".');
    return false;
  } finally {
    _micHealth.recovering = false;
  }
}

async function _micTick() {
  _enforceMicState(); // 1.8.0: da muti niente deve restare acceso
  const t = localMicTrack;
  const p = producers.get('audio');
  // track terminato ma producer ancora in piedi e UI "acceso": è il caso del
  // microfono morto in silenzio (gli altri non ti sentono e nessuno se ne
  // accorge). Si riapre subito, senza aspettare.
  if (t && p && !p.closed && !micMuted && t.readyState === 'ended') { _recoverMic('ended'); return; }
  if (!t || !p || micMuted || t.readyState !== 'live' || p.closed) {
    _micHealth.mutedSince = _micHealth.zeroSince = _micHealth.flatSince = 0;
    _micHealth.lastBytes = -1;
    window.PermBanner?.notice('micMuted', false); window.PermBanner?.notice('micSilent', false);
    return;
  }
  const now = Date.now();

  // 1. sorgente silenziata dal sistema operativo / da un'altra app
  if (t.muted) {
    if (!_micHealth.mutedSince) { _micHealth.mutedSince = now; _micDiag('mic-os-muted'); }
    // avviso ben visibile ("il microfono è disattivato dal sistema"), come Meet
    if (now - _micHealth.mutedSince > 2500) window.PermBanner?.notice('micMuted', true);
    if (now - _micHealth.mutedSince > 4000) { _recoverMic('os-muted'); return; }
  } else { _micHealth.mutedSince = 0; window.PermBanner?.notice('micMuted', false); }

  // 2. silenzio digitale perfetto (un microfono vero ha sempre un filo di rumore)
  if (_micHealth.trackId !== t.id) _micAttachAnalyser(t);
  const ctx = _micHealth.ctx;
  if (ctx && ctx.state === 'suspended') { try { await ctx.resume(); } catch (_) { } }
  if (_micHealth.an && ctx && ctx.state === 'running') {
    _micHealth.an.getFloatTimeDomainData(_micHealth.buf);
    let peak = 0;
    for (let i = 0; i < _micHealth.buf.length; i++) { const v = Math.abs(_micHealth.buf[i]); if (v > peak) peak = v; }
    if (peak === 0) {
      if (!_micHealth.zeroSince) _micHealth.zeroSince = now;
      // dopo 2 tentativi andati a vuoto il silenzio è "vero" (es. tasto mute
      // fisico sulla cuffia): si smette di insistere e si avvisa l'utente
      if (now - _micHealth.zeroSince > 8000 && _micHealth.silenceFixes < 2) {
        _micHealth.silenceFixes++;
        _recoverMic('silence'); return;
      }
      if (now - _micHealth.zeroSince > 6000 && _micHealth.silenceFixes >= 2) window.PermBanner?.notice('micSilent', true);
    } else { _micHealth.zeroSince = 0; _micHealth.silenceFixes = 0; window.PermBanner?.notice('micSilent', false); }
  }

  // 3. pacchetti audio fermi (controllo ogni 3 s)
  if (++_micHealth.tick % 3 === 0) {
    try {
      let bytes = 0;
      (await p.getStats()).forEach(r => { if (r.type === 'outbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) bytes += r.bytesSent || 0; });
      if (_micHealth.lastBytes >= 0 && bytes === _micHealth.lastBytes) {
        // solo diagnostica: con la trasmissione discontinua (DTX) una stanza
        // silenziosissima può mandare pochissimo, e un track nuovo non
        // aggiusterebbe un problema di rete. Il log serve a capire, non ad agire.
        if (!_micHealth.flatSince) { _micHealth.flatSince = now; _micDiag('mic-not-sending'); }
      } else _micHealth.flatSince = 0;
      _micHealth.lastBytes = bytes;
    } catch (_) { }
  }
}

// ⭐ 1.5.8 — sorveglianza della videocamera durante la chiamata
const _camHealth = { timer: null, mutedSince: 0, watched: null, deviceId: null };
// Camera persa: si ascolta l'evento 'ended' della camera "vera". Il browser lo
// manda solo per cause esterne (staccata, presa da FaceTime/Zoom…), mai per i
// nostri stop() (cambio camera, sfondo tolto…): niente falsi allarmi. Serve
// con sfondo/effetto (il producer trasmette il canvas e non se ne accorge) e su
// Firefox, dove il producer non sempre segnala 'trackended'.
function _watchCamEnd(t) {
  if (!t || _camHealth.watched === t) return;
  _camHealth.watched = t;
  t.addEventListener('ended', () => {
    const p = producers.get('video');
    if (_camSourceTrack() !== t || !p || p.closed || camOff) return;
    _onCamEnded();
  });
}
function _camTick() {
  _watchCamEnd(_camSourceTrack());
  const p = producers.get('video'), t = _camSourceTrack();
  if (t && t.readyState === 'live') { const d = t.getSettings?.()?.deviceId; if (d) _camHealth.deviceId = d; }
  // (durante la riaccensione il producer è ancora in pausa: si salta)
  if (camOff || !p || p.closed || p.paused || !t || document.visibilityState !== 'visible') {
    _camHealth.mutedSince = 0; window.PermBanner?.notice('camMuted', false); return;
  }
  if (t.readyState === 'ended') return;     // ci pensa l'evento 'ended' (vedi _watchCamEnd)
  // camera muta (usata da un'altra app, coperta, tasto fisico): avviso, che
  // sparisce da solo quando la camera riprende
  if (t.muted) {
    if (!_camHealth.mutedSince) _camHealth.mutedSince = Date.now();
    if (Date.now() - _camHealth.mutedSince > 4000) window.PermBanner?.notice('camMuted', true);
  } else { _camHealth.mutedSince = 0; window.PermBanner?.notice('camMuted', false); }
}

function startMicHealthWatchdog() {
  if (!_camHealth.timer) { _camHealth.timer = setInterval(() => { try { _camTick(); } catch (_) { } }, 2000); try { _camTick(); } catch (_) { } }
  if (_micHealth.timer) return;
  _micHealth.timer = setInterval(() => { _micTick().catch(() => { }); }, 1000);
  window.tdMicInfo = () => {
    const t = localMicTrack, p = producers.get('audio');
    const info = {
      track: t ? { label: t.label, readyState: t.readyState, muted: t.muted, enabled: t.enabled, ...t.getSettings?.() } : null,
      producer: p ? { paused: p.paused, closed: p.closed } : null,
      mutoNellaUI: micMuted, contesto: _micHealth.ctx?.state,
      silenzioDa: _micHealth.zeroSince ? Math.round((Date.now() - _micHealth.zeroSince) / 1000) + 's' : '-',
      invioFermoDa: _micHealth.flatSince ? Math.round((Date.now() - _micHealth.flatSince) / 1000) + 's' : '-',
    };
    console.log(info);
    return info;
  };
}

// ─── Hot-plug device: gestisce cuffie/mic collegati o staccati al volo ───────
let _devChangeWatcherActive = false;
function setupDeviceChangeWatcher() {
  if (_devChangeWatcherActive) return;
  _devChangeWatcherActive = true;
  if (!navigator.mediaDevices || !navigator.mediaDevices.addEventListener) return;

  navigator.mediaDevices.addEventListener('devicechange', async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const currentMicId = localMicTrack?.getSettings?.()?.deviceId;
      const currentCamId = localCamTrack?.getSettings?.()?.deviceId;

      const micStillPresent = devices.some(d => d.kind === 'audioinput' && d.deviceId === currentMicId);
      const camStillPresent = devices.some(d => d.kind === 'videoinput' && d.deviceId === currentCamId);

      // Se il device attuale è sparito (es. cuffie staccate), mostra notifica.
      // L'evento "trackended" del producer si occuperà del recovery automatico.
      if (currentMicId && !micStillPresent) {
        showToast?.('⚠ Microfono scollegato — passo al microfono di sistema', 4500);
      }
      if (currentCamId && !camStillPresent) {
        showToast?.('⚠ Camera scollegata', 4500);
      }

      // 1.5.4: uscita audio scelta sparita → torna a quella di sistema; e in
      // ogni caso si riallinea l'audio degli altri (le cuffie Bluetooth, quando
      // il loro microfono si apre, cambiano modalità e l'uscita può fermarsi)
      const outs = devices.filter(d => d.kind === 'audiooutput');
      const selOut = window._tdmeetSpeakerId;
      if (selOut && selOut !== 'default' && outs.length && !outs.some(d => d.deviceId === selOut)) {
        window._tdmeetSpeakerId = null;
        showToast?.('⚠ Uscita audio scollegata: passo a quella di sistema', 4500);
      }
      setTimeout(() => _reapplyRemoteAudio(), 600);

      // Se è stato collegato un nuovo dispositivo, notifica (l'utente può cambiarlo dal popup chevron)
      const knownAudioCount = window._lastKnownAudioInputCount;
      const newAudioCount = devices.filter(d => d.kind === 'audioinput').length;
      if (knownAudioCount !== undefined && newAudioCount > knownAudioCount) {
        showToast?.('🎙 Nuovo microfono rilevato — cliccare ▾ accanto al pulsante mic per selezionarlo', 5500);
      }
      window._lastKnownAudioInputCount = newAudioCount;
    } catch (e) {
      console.warn('[devicechange]', e);
    }
  });

  // Stato iniziale
  navigator.mediaDevices.enumerateDevices().then(d => {
    window._lastKnownAudioInputCount = d.filter(x => x.kind === 'audioinput').length;
  }).catch(() => { });
}

// Esponi per debug
window.showAudioUnblockBanner = showAudioUnblockBanner;
window.startMuteWarningDetection = startMuteWarningDetection;

// ════════════════════════════════════════════════════════════════════════════
// VIDEO ROTATION — fix per iPad/Android in landscape che Firefox non gira
// ════════════════════════════════════════════════════════════════════════════

window._videoRotations = window._videoRotations || new Map(); // peerId → angle (0/90/180/270/-1=mirror)
window._videoRotationsManual = window._videoRotationsManual || new Set(); // peerId con override manuale dell'utente

const ROT_CYCLE = [0, 90, 180, 270, -1]; // -1 = mirror (scaleX(-1))

function applyVideoRotation(peerId, val) {
  const tile = peerTiles.get(peerId); if (!tile) return;
  tile.classList.remove('rot-90', 'rot-180', 'rot-270', 'rot-mirror');
  if (val === 90) tile.classList.add('rot-90');
  if (val === 180) tile.classList.add('rot-180');
  if (val === 270) tile.classList.add('rot-270');
  if (val === -1) tile.classList.add('rot-mirror');
  window._videoRotations.set(peerId, val);
}

function cycleVideoRotation(peerId) {
  const cur = window._videoRotations.get(peerId) ?? 0;
  const idx = ROT_CYCLE.indexOf(cur);
  const next = ROT_CYCLE[(idx + 1) % ROT_CYCLE.length];
  applyVideoRotation(peerId, next);
  window._videoRotationsManual.add(peerId); // l'utente ha deciso, non sovrascriverla con auto
  showToast?.(next === 0 ? 'Rotazione: normale' : next === -1 ? 'Rotazione: specchio' : `Rotazione: ${next}°`, 1500);
}

window.cycleVideoRotation = cycleVideoRotation;
window.applyVideoRotation = applyVideoRotation;

// ════════════════════════════════════════════════════════════════════════════
// R12 — regole stanza, mini-guida
// ════════════════════════════════════════════════════════════════════════════
function _applyPolicyUi() {
  const pol = window.__policy || {};
  const rules = window._tdRoomRules || {};
  const btn = document.getElementById('btnScreen');
  if (!btn) return;
  const canCapture = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  // 1.5.2: conta la regola della STANZA (modificabile in chiamata), non solo il
  // default del pannello; e si riapplica quando l'organizzatore la cambia
  const allowed = typeof rules.guestScreenShare === 'boolean' ? rules.guestScreenShare : pol.guestScreenShare !== false;
  const guestBlocked = !window.__isHostRole && !allowed;
  // Telefoni e tablet non hanno getDisplayMedia: il pulsante sparisce (lo nasconde
  // il CSS su .unsupported) invece di restare lì a non fare niente.
  if (!canCapture) btn.classList.add('unsupported');
  btn.classList.toggle('hidden', guestBlocked);
}

function startTour(force) {
  if (!window.TdtTour) return;
  const pol = window.__policy || window.__BRAND?.rooms || {};
  // Parte da sola SOLO se l'interruttore è acceso in Impostazioni → Riunioni.
  // Resta sempre richiamabile a mano con il "?" in alto.
  if (!force && pol.tour !== true) return;
  const chatEl = document.getElementById('b183ChatFab')?.getClientRects().length ? '#b183ChatFab' : '#btnChat'; // sul telefono la chat è il tasto tondo
  window.TdtTour.start([
    { el: '#btnMic', title: 'Microfono e videocamera', text: 'Accendili o spegnili da qui. La freccina accanto serve a scegliere un altro microfono, altoparlante o videocamera. Scorciatoie: M e V.' },
    { el: '#btnScreen', title: 'Presenta il tuo schermo', text: 'Premi Presenta, poi nella finestra del browser scegli cosa mostrare: una scheda, una finestra o lo schermo intero. Con la freccina accanto puoi far vedere a tutti un video o un audio dal computer, o guardare insieme un video di YouTube. Per smettere, premi di nuovo.' },
    { el: chatEl, title: 'Chat', text: 'Scrivi a tutti o in privato a una persona (scegli in «A:» sopra il messaggio), manda file di ogni tipo con 📎 e GIF animate. Invio manda, Maiusc+Invio va a capo, **grassetto** e *corsivo* si scrivono così. I file restano solo finché dura la riunione.' },
    { el: '#btnAnnotate:not(.hidden), #btnMore', title: 'Disegna e indica', text: 'Quando qualcuno presenta compare Disegna: penna, evidenziatore, frecce e puntatore laser visibili a tutti. In Altro trovi lo sfondo virtuale e gli effetti viso.' },
    { el: '#btnLeave', title: 'Uscire', text: 'Quando hai finito, esci da qui. Puoi rivedere questa guida con il ? in alto.' },
  ], { force });
}
