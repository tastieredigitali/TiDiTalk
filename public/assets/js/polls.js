'use strict';

/**
 * Sondaggi — pannello laterale (stesso aspetto della chat).
 *   • Gli organizzatori creano un sondaggio (domanda + 2-10 opzioni, anonimo
 *     o con i nomi), lo chiudono e lo eliminano.
 *   • Tutti votano con un tocco; si può cambiare voto finché è aperto.
 *   • Risultati live con barre e percentuali; nei sondaggi non anonimi si
 *     vede chi ha scelto cosa.
 * Server: pollCreate / pollVote / pollClose / pollDelete → pollUpdate / pollDeleted.
 * 1.8.0: vive nella scheda «Sondaggi» del pannello Attività (activities.js →
 * mount); toggle() apre quel pannello. Senza activities.js resta il pannello
 * a parte di prima.
 * 1.10.0 — Quiz: l'organizzatore segna la risposta giusta; gli ospiti non
 * vedono risultati né risposta finché non preme «Rivela la risposta» (che
 * chiude anche la votazione). Classifica di tutti i quiz rivelati (un punto
 * per risposta giusta, a pari punti vince chi è stato più veloce) e CSV per
 * gli organizzatori. Server: pollReveal → pollUpdate + quizBoard.
 */
(function () {
  const polls = new Map();        // id → vista pubblica (con myVote)
  let panel = null, open = false, unseen = 0, socket = null;
  let board = { quizzes: 0, rows: [] }; // 1.10.0: classifica quiz

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isHost = () => !!window.__isHostRole;
  const T = (s) => (window.I18n && typeof window.I18n.t === 'function') ? window.I18n.t(s) : s;
  const ICO_X = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  // 1.8.0: dentro il pannello Attività (sec = la sua sezione)
  function mount(sec) {
    if (!sec) return;
    panel = sec;
    panel.classList.add('polls-panel');
    panel.innerHTML = `<div class="polls-body" id="pollsBody"></div><div class="polls-footer" id="pollsFooter"></div>`;
    renderFooter();
    render();
  }
  function _setVisible(v) {
    open = !!v;
    // il modulo resta com'è se si stava scrivendo un sondaggio (cambio di scheda)
    if (open) { unseen = 0; updateBadge(); if (!panel.querySelector('#pollsForm')) renderFooter(); render(); }
  }
  const inActivities = () => !!window.TDTActivities;

  function build() {
    panel = document.createElement('aside');
    panel.id = 'pollsPanel';
    panel.className = 'chat-panel polls-panel hidden';
    panel.innerHTML = `
      <div class="chat-header">
        <span>Sondaggi</span>
        <button class="btn-icon" id="btnClosePolls" data-tip="Chiudi">${ICO_X}</button>
      </div>
      <div class="polls-body" id="pollsBody"></div>
      <div class="polls-footer" id="pollsFooter"></div>`;
    (document.getElementById('roomLayout') || document.body).appendChild(panel);
    panel.querySelector('#btnClosePolls').addEventListener('click', () => toggle(false));
    renderFooter();
    render();
  }

  // ── footer: pulsante "Nuovo sondaggio" (solo organizzatori) + form ──────
  function renderFooter() {
    const f = panel.querySelector('#pollsFooter');
    if (!isHost()) { f.innerHTML = `<div class="polls-hint">Gli organizzatori possono creare sondaggi; qui vedi quelli attivi e voti con un tocco.</div>`; return; }
    f.innerHTML = `<button type="button" class="polls-new" id="pollsNew">+ <span>Nuovo sondaggio o quiz</span></button>`;
    f.querySelector('#pollsNew').addEventListener('click', showForm);
  }

  function showForm() {
    const f = panel.querySelector('#pollsFooter');
    f.innerHTML = `
      <form class="polls-form" id="pollsForm" autocomplete="off">
        <label class="polls-lbl">Domanda</label>
        <input type="text" class="polls-input" id="pfQ" maxlength="200" placeholder="Es. A che ora facciamo la prossima riunione?" required>
        <label class="polls-lbl">Opzioni</label>
        <div class="polls-opts" id="pfOpts">
          <input type="text" class="polls-input" maxlength="80" placeholder="Opzione 1" required>
          <input type="text" class="polls-input" maxlength="80" placeholder="Opzione 2" required>
        </div>
        <button type="button" class="polls-link" id="pfAdd">+ <span>Aggiungi opzione</span></button>
        <label class="polls-check"><input type="checkbox" id="pfQuiz"> <span>Quiz: c'è una risposta giusta</span></label>
        <div class="polls-hint pf-quiz-hint hidden">Tocca il cerchio accanto alla risposta giusta. Gli ospiti vedono risultati e soluzione solo quando premi «Rivela la risposta».</div>
        <label class="polls-check" id="pfAnonRow"><input type="checkbox" id="pfAnon" checked> <span>Voto anonimo (non si vede chi ha scelto cosa)</span></label>
        <div class="polls-form-actions">
          <button type="button" class="polls-btn polls-btn-ghost" id="pfCancel">Annulla</button>
          <button type="submit" class="polls-btn polls-btn-primary">Avvia sondaggio</button>
        </div>
      </form>`;
    const opts = f.querySelector('#pfOpts');
    const quizBox = f.querySelector('#pfQuiz'), anonBox = f.querySelector('#pfAnon');
    // 1.10.0: con il quiz ogni opzione ha il suo cerchio «giusta»; il quiz è sempre con i nomi
    const wrap = (i) => {
      const row = document.createElement('div'); row.className = 'pf-opt';
      const r = document.createElement('input'); r.type = 'radio'; r.name = 'pfCorrect'; r.className = 'pf-correct';
      r.setAttribute('aria-label', T('Risposta giusta')); r.dataset.tip = T('Risposta giusta');
      i.replaceWith(row); row.append(r, i);
    };
    [...opts.querySelectorAll('input')].forEach(wrap);
    const paintQuiz = () => {
      const q = quizBox.checked;
      f.querySelector('#pollsForm').classList.toggle('is-quiz', q);
      f.querySelector('.pf-quiz-hint').classList.toggle('hidden', !q);
      anonBox.disabled = q; if (q) anonBox.checked = false;
      f.querySelector('#pfAnonRow').classList.toggle('disabled', q);
      f.querySelector('button[type="submit"]').textContent = T(q ? 'Avvia quiz' : 'Avvia sondaggio');
    };
    quizBox.addEventListener('change', paintQuiz);
    f.querySelector('#pfAdd').addEventListener('click', () => {
      if (opts.children.length >= 10) return;
      const i = document.createElement('input');
      i.type = 'text'; i.className = 'polls-input'; i.maxLength = 80; i.placeholder = T('Opzione') + ' ' + (opts.children.length + 1);
      opts.appendChild(i); wrap(i); i.focus();
      i.addEventListener('keydown', ev => ev.stopPropagation());
    });
    f.querySelector('#pfCancel').addEventListener('click', renderFooter);
    f.querySelector('#pollsForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const question = f.querySelector('#pfQ').value.trim();
      const rows = [...opts.querySelectorAll('.pf-opt')].map(r => ({ text: r.querySelector('.polls-input').value.trim(), ok: r.querySelector('.pf-correct').checked })).filter(r => r.text);
      const options = rows.map(r => r.text);
      if (!question || options.length < 2) { window.showToast?.('Scrivi la domanda e almeno due opzioni', 2500); return; }
      const quiz = quizBox.checked, correct = rows.findIndex(r => r.ok);
      if (quiz && correct < 0) { window.showToast?.('Segna la risposta giusta: tocca il cerchio accanto', 3000); return; }
      const btn = f.querySelector('button[type="submit"]'); btn.disabled = true;
      socket?.emit('pollCreate', { question, options, anonymous: !quiz && anonBox.checked, quiz, correct: quiz ? String(correct) : undefined }, (res) => {
        btn.disabled = false;
        if (res?.error) { window.showToast?.(res.error, 3000); return; }
        renderFooter();
      });
    });
    setTimeout(() => f.querySelector('#pfQ')?.focus(), 50);
    // le scorciatoie da tastiera della stanza non devono scattare mentre si scrive
    f.querySelectorAll('input').forEach(i => i.addEventListener('keydown', ev => ev.stopPropagation()));
  }

  // ── lista sondaggi ──────────────────────────────────────────────────────
  function render() {
    if (!panel) return;
    const body = panel.querySelector('#pollsBody');
    const list = [...polls.values()].sort((a, b) => (b.open - a.open) || (b.createdAt - a.createdAt));
    if (!list.length && !board.quizzes) {
      body.innerHTML = `<div class="polls-empty"><div class="polls-empty-ico">📊</div><div>Nessun sondaggio per ora.</div>${isHost() ? '<div class="polls-hint">Premi «Nuovo sondaggio» qui sotto per farne uno.</div>' : ''}</div>`;
      return;
    }
    body.innerHTML = boardHtml() + list.map(p => {
      const total = p.total || 0;
      const blind = p.quiz && !p.counts; // 1.10.0: quiz in corso visto da un ospite → niente risultati
      const opts = p.options.map(o => {
        const n = p.counts?.[o.id] || 0;
        const pct = total ? Math.round(n * 100 / total) : 0;
        const mine = p.myVote === o.id;
        const names = p.voters && p.voters[o.id]?.length ? `<div class="poll-voters">${p.voters[o.id].map(esc).join(', ')}</div>` : '';
        const ok = p.quiz && p.correct === o.id, cls = p.quiz && p.correct != null ? (ok ? (p.revealed ? 'right' : 'key') : (p.revealed && mine ? 'wrong' : '')) : '';
        const tag = ok ? `<span class="poll-key">${p.revealed ? '✓ ' + T('Giusta') : T('Giusta')}</span>` : '';
        return `<button type="button" class="poll-opt ${mine ? 'mine' : ''} ${p.open ? '' : 'closed'} ${cls}" data-poll="${esc(p.id)}" data-opt="${esc(o.id)}" ${p.open ? '' : 'disabled'}>
          <span class="poll-bar" style="width:${blind ? 0 : pct}%"></span>
          <span class="poll-opt-row"><span class="poll-opt-text">${mine ? '✓ ' : ''}${esc(o.text)}</span>${tag}${blind ? '' : `<span class="poll-opt-n">${pct}% <small>(${n})</small></span>`}</span>
          ${names}
        </button>`;
      }).join('');
      let verdict = '';
      if (p.quiz && p.revealed && p.myVote != null) verdict = p.myVote === p.correct ? `<div class="poll-verdict ok">🎉 <span>Risposta giusta!</span></div>` : `<div class="poll-verdict ko"><span>Risposta sbagliata</span></div>`;
      else if (p.quiz && p.revealed && !isHost()) verdict = `<div class="poll-verdict"><span>Non hai risposto a questo quiz</span></div>`;
      const when = new Date(p.createdAt).toLocaleTimeString(window.I18n?.locale, { hour: '2-digit', minute: '2-digit' });
      const actions = isHost() ? `<div class="poll-actions">
          ${p.quiz && !p.revealed ? `<button type="button" class="polls-link strong" data-act="reveal" data-poll="${esc(p.id)}">Rivela la risposta</button>` : ''}
          ${p.open && !p.quiz ? `<button type="button" class="polls-link" data-act="close" data-poll="${esc(p.id)}">Chiudi votazione</button>` : ''}
          ${p.open && p.quiz ? `<button type="button" class="polls-link" data-act="close" data-poll="${esc(p.id)}">Chiudi le risposte</button>` : ''}
          <button type="button" class="polls-link danger" data-act="delete" data-poll="${esc(p.id)}">Elimina</button>
        </div>` : '';
      const unit = p.quiz ? (total === 1 ? 'risposta' : 'risposte') : (total === 1 ? 'voto' : 'voti');
      const hint = p.quiz
        ? (p.open && p.myVote == null ? ' · <span>Tocca la risposta che pensi sia giusta</span>' : p.open ? ' · <span>Risposta inviata: puoi cambiarla finché è aperto</span>' : (!p.revealed ? ' · <span>In attesa della risposta giusta</span>' : ''))
        : `${p.open && p.myVote == null ? ' · <span>Tocca un\'opzione per votare</span>' : ''}${p.open && p.myVote != null ? ' · <span>Puoi cambiare voto finché è aperto</span>' : ''}`;
      return `<div class="poll ${p.open ? 'open' : 'closed'} ${p.quiz ? 'is-quiz' : ''}" data-id="${esc(p.id)}">
        <div class="poll-head">
          <span class="poll-state">${p.quiz ? `<span class="poll-quiz-tag">Quiz</span> ` : ''}${p.open ? 'In corso' : (p.quiz && p.revealed ? 'Risposta rivelata' : 'Chiuso')}</span>
          <span class="poll-meta">${esc(p.createdByName || '')} · ${when}${p.anonymous ? '' : ' · <span>con nomi</span>'}</span>
        </div>
        <div class="poll-q">${esc(p.question)}</div>
        <div class="poll-opts">${opts}</div>
        ${verdict}
        <div class="poll-total"><span>${total}</span> <span>${unit}</span>${hint}</div>
        ${actions}
      </div>`;
    }).join('');
    body.querySelectorAll('.poll-opt:not([disabled])').forEach(b => b.addEventListener('click', () => vote(b.dataset.poll, b.dataset.opt)));
    body.querySelectorAll('[data-act="reveal"]').forEach(b => b.addEventListener('click', () => socket?.emit('pollReveal', { pollId: b.dataset.poll }, (r) => { if (r?.error) window.showToast?.(r.error, 2500); })));
    body.querySelector('[data-act="csv"]')?.addEventListener('click', downloadCsv);
    body.querySelector('[data-act="board"]')?.addEventListener('click', (e) => { const b = e.currentTarget.closest('.quiz-board'); b.classList.toggle('all'); e.currentTarget.textContent = T(b.classList.contains('all') ? 'Mostra meno' : 'Mostra tutti'); });
    body.querySelectorAll('[data-act="close"]').forEach(b => b.addEventListener('click', () => socket?.emit('pollClose', { pollId: b.dataset.poll }, (r) => { if (r?.error) window.showToast?.(r.error, 2500); })));
    body.querySelectorAll('[data-act="delete"]').forEach(b => b.addEventListener('click', () => {
      if (!confirm(T('Eliminare questo sondaggio per tutti?'))) return;
      socket?.emit('pollDelete', { pollId: b.dataset.poll }, (r) => { if (r?.error) window.showToast?.(r.error, 2500); });
    }));
  }

  // ── 1.10.0: classifica dei quiz e CSV ────────────────────────────────────
  function boardHtml() {
    if (!board.quizzes || !board.rows.length) return '';
    const me = typeof window._tdDisplayName === 'function' ? window._tdDisplayName() : '';
    const medal = ['🥇', '🥈', '🥉'];
    const rows = board.rows.map((r, i) => `<li class="qb-row ${i >= 5 ? 'qb-more' : ''} ${r.name === me ? 'me' : ''}">
        <span class="qb-pos">${medal[i] || (i + 1)}</span><span class="qb-name" translate="no">${esc(r.name)}</span>
        <span class="qb-pts"><b>${r.points}</b>/${board.quizzes}</span><span class="qb-sec">${r.points ? fmtSec(r.sec) : '—'}</span></li>`).join('');
    return `<section class="quiz-board" aria-label="${esc(T('Classifica quiz'))}">
      <div class="qb-head"><span class="qb-title">🏆 <span>Classifica quiz</span></span>
        ${isHost() ? `<button type="button" class="polls-link" data-act="csv">Scarica CSV</button>` : ''}</div>
      <ol class="qb-list">${rows}</ol>
      ${board.rows.length > 5 ? `<button type="button" class="polls-link" data-act="board">Mostra tutti</button>` : ''}
      <div class="polls-hint">Un punto per ogni risposta giusta; a pari punti vince chi ha risposto prima.</div>
    </section>`;
  }
  const fmtSec = (s) => (Number(s) || 0).toLocaleString(window.I18n?.locale, { maximumFractionDigits: 1 }) + ' s';
  function downloadCsv() {
    const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const sep = ';'; // Excel italiano
    const out = [[T('Classifica quiz')], [T('Posizione'), T('Nome'), T('Punti'), T('Quiz'), T('Tempo sulle risposte giuste (s)')].map(q).join(sep)];
    board.rows.forEach((r, i) => out.push([i + 1, r.name, r.points, board.quizzes, String(r.sec).replace('.', ',')].map(q).join(sep)));
    [...polls.values()].filter(p => p.quiz && p.revealed).sort((a, b) => a.createdAt - b.createdAt).forEach(p => {
      const txt = Object.fromEntries(p.options.map(o => [o.id, o.text]));
      out.push('', q(p.question), [T('Nome'), T('Risposta'), T('Giusta'), T('Secondi')].map(q).join(sep));
      (p.answers || []).sort((a, b) => a.sec - b.sec).forEach(a => out.push([a.name, txt[a.opt] || '', a.opt === p.correct ? T('sì') : T('no'), String(a.sec).replace('.', ',')].map(q).join(sep)));
    });
    const room = (typeof ROOM_ID !== 'undefined' ? ROOM_ID : 'stanza');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + out.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `quiz-${room}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  function setBoard(b) { board = b && Array.isArray(b.rows) ? b : { quizzes: 0, rows: [] }; if (panel) render(); }

  function vote(pollId, optionId) {
    const p = polls.get(pollId); if (!p || !p.open) return;
    if (p.myVote === optionId) return;
    socket?.emit('pollVote', { pollId, optionId }, (r) => { if (r?.error) window.showToast?.(r.error, 2500); });
  }

  function updateBadge() {
    if (inActivities()) { window.TDTActivities.refreshBadge(); return; }
    const b = document.getElementById('pollsBadge');
    if (b) { b.textContent = unseen; b.classList.toggle('hidden', !unseen); }
    document.getElementById('btnMore')?.classList.toggle('has-badge', !!unseen);
  }

  // ── API ─────────────────────────────────────────────────────────────────
  function load(list) {
    polls.clear();
    (list || []).forEach(p => polls.set(p.id, p));
    if (panel) render();
    if (!open) { unseen = (list || []).filter(p => p.open && p.myVote == null).length; updateBadge(); }
  }
  function toggle(force) {
    if (inActivities()) {
      const A = window.TDTActivities;
      const want = typeof force === 'boolean' ? force : !(A.isOpen && A.tab === 'polls');
      if (want) A.open('polls'); else if (A.isOpen && A.tab === 'polls') A.close();
      return;
    }
    if (!panel) build();
    open = typeof force === 'boolean' ? force : !open;
    if (open) window.closeFxPanel?.();   // 1.6.0: un pannello alla volta
    panel.classList.toggle('hidden', !open);
    if (open) { unseen = 0; updateBadge(); render(); }
  }
  function bind(sock) {
    socket = sock;
    sock.on('pollUpdate', ({ poll }) => {
      if (!poll) return;
      const prev = polls.get(poll.id);
      polls.set(poll.id, poll);
      if (!prev && poll.createdBy !== sock.id) {
        window.showToast?.(T(poll.quiz ? 'Nuovo quiz' : 'Nuovo sondaggio') + ': ' + poll.question, 4500);
        try { window.sounds?.chat?.(); } catch (_) { }
        if (!open) { unseen++; updateBadge(); }
      } else if (poll.quiz && poll.revealed && prev && !prev.revealed && poll.myVote != null) {
        window.showToast?.(poll.myVote === poll.correct ? '🎉 ' + T('Risposta giusta!') : T('Risposta sbagliata') + ' · ' + T('la giusta era') + ': ' + (poll.options.find(o => o.id === poll.correct)?.text || ''), 4500);
      } else if (prev && prev.open && !poll.open && poll.createdBy !== sock.id) {
        window.showToast?.(T(poll.quiz && poll.revealed ? 'Quiz: risposta rivelata' : 'Sondaggio chiuso') + ': ' + poll.question, 3000);
      }
      if (panel) render();
    });
    sock.on('pollDeleted', ({ pollId }) => { polls.delete(pollId); if (panel) render(); });
    sock.on('quizBoard', setBoard);
  }

  window.TdtPolls = { load, toggle, bind, mount, setBoard, _setVisible, get open() { return open; }, get unseen() { return unseen; }, get openCount() { return [...polls.values()].filter(p => p.open).length; } };
})();
