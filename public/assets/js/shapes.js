'use strict';

/**
 * Sfondo animato a forme geometriche (triangoli, quadrati, cerchi, esagoni,
 * rombi) tinte con il colore accento del brand. Una variante per pagina, così
 * ogni schermata ha il suo movimento:
 *
 *   home      salgono dal basso, ruotano, alone in alto a destra e un
 *             leggero effetto profondità che segue il mouse (solo qui)
 *   login     grandi contorni che orbitano piano attorno al centro
 *   guest     come login ma più fitte (pagina di invito)
 *   schedule  scorrono da destra a sinistra, come il tempo su un calendario
 *   settings  galleggiano quasi ferme e ruotano lentamente: pagina di lavoro
 *   bye       scendono leggere come coriandoli
 *   prejoin   come la home ma rade (schermata prima di entrare)
 *   wait      pulsano piano attorno al centro (sala d'attesa dell'ospite)
 *   room      come la home, più rade e a 30 fotogrammi: sotto la chiamata
 *             (1.6.0), dietro a riquadri e barre, senza pesare sulla CPU
 *
 * Uso: <canvas class="bg-shapes" data-variant="login"></canvas> + questo
 * script. Per i canvas creati dopo: TdtShapes.mount(canvas, 'wait').
 * Leggero: un canvas, al massimo ~44 forme; si ferma quando la scheda è
 * nascosta o il canvas non è visibile.
 *
 * 1.10.0 — l'amministratore sceglie l'effetto per tutte le pagine
 * (Impostazioni → Brand → Sfondo animato; window.__BRAND.branding.bgEffect):
 *   shapes         le forme qui sopra (com'era)
 *   aurora         aurora boreale: tende di luce a raggi che ondeggiano, cielo stellato
 *   constellation  stelle su tre profondità che si collegano, nebulose, il mouse le
 *                  attira, raggi a croce sulle più vicine, stelle cadenti
 *   bokeh          luci di un obiettivo fuori fuoco (anche esagonali), la messa a fuoco
 *                  respira, una luce che entra dall'obiettivo, pulviscolo
 *   waves          nastri di seta fatti di tanti fili che si avvolgono, con scintille
 *   synthwave      griglia al neon, sole a strisce col suo alone, montagne, stelle cadenti
 *   starfield      viaggio tra le stelle con scie colorate, nebulose e salti nell'iperspazio
 *   none           niente animazione
 * Tutte le sfumature nascono dal colore accento (toni vicini, più chiari e più
 * scuri; un accento grigio resta grigio) e seguono subito un cambio di colore
 * o di tema (MutationObserver su <html>).
 * Ogni pagina tiene il suo carattere: nella stanza, nell'anteprima e nelle
 * impostazioni l'effetto è più tenue. TdtShapes.setEffect(nome) lo cambia al
 * volo (anteprima nelle Impostazioni); data-effect sul canvas lo fissa.
 * Leggerezza: le luci grandi e morbide stanno su una tela piccola che il browser
 * ingrandisce da sé, gli sprite si disegnano una volta, aurora e onde vanno a 30
 * fotogrammi, niente gradienti né fusione additiva sui tratti; la qualità parte più
 * bassa su dispositivi deboli e nella stanza e scende da sola se il dispositivo
 * arranca (stats sul canvas: TdtShapes … _tdShapes.stats).
 */
(function () {
  const RND = (a, b) => a + Math.random() * (b - a);
  const PICK = (arr) => arr[Math.floor(Math.random() * arr.length)];

  // ── varianti ──────────────────────────────────────────────────────────────
  // density: forme per 100k px² · size: [min,max] px · kinds: forme ammesse
  // move(s, t, dt, W, H): sposta la forma · spawn(s, W, H, anywhere): posizione iniziale
  // glow: [x, y] in frazioni dello schermo, o null
  const V = {
    home: {
      density: 2.4, max: 44, size: [14, 60], kinds: ['tri', 'sq', 'circle', 'hex', 'tri', 'sq'],
      alpha: [.07, .23], fill: .35, spin: .25, glow: [.82, .1], parallax: 26,
      spawn(s, W, H, any) { s.x = RND(0, W); s.y = any ? RND(0, H) : H + s.size * 2; s.vx = RND(-5, 5); s.vy = -RND(6, 20); },
      move(s, t, dt) { s.y += s.vy * dt; s.x += (s.vx + Math.sin(t / 1800 + s.wob) * 6) * dt; return s.y > -s.size * 2; },
    },
    room: {
      density: 1.5, max: 30, size: [14, 58], kinds: ['tri', 'sq', 'circle', 'hex', 'tri', 'sq'],
      alpha: [.06, .2], fill: .35, spin: .22, glow: [.85, .06], fps: 30,
      spawn(s, W, H, any) { s.x = RND(0, W); s.y = any ? RND(0, H) : H + s.size * 2; s.vx = RND(-5, 5); s.vy = -RND(5, 16); },
      move(s, t, dt) { s.y += s.vy * dt; s.x += (s.vx + Math.sin(t / 1800 + s.wob) * 6) * dt; return s.y > -s.size * 2; },
    },
    prejoin: {
      density: 1.2, max: 26, size: [12, 50], kinds: ['tri', 'sq', 'circle', 'hex'],
      alpha: [.06, .18], fill: .3, spin: .2, glow: [.2, .9],
      spawn(s, W, H, any) { s.x = RND(0, W); s.y = any ? RND(0, H) : H + s.size * 2; s.vx = RND(-4, 4); s.vy = -RND(5, 14); },
      move(s, t, dt) { s.y += s.vy * dt; s.x += (s.vx + Math.sin(t / 2000 + s.wob) * 5) * dt; return s.y > -s.size * 2; },
    },
    login: {
      density: 1.1, max: 22, size: [26, 120], kinds: ['tri', 'sq', 'hex', 'circle', 'diamond'],
      alpha: [.07, .2], fill: .18, spin: .12, glow: [.5, .5], line: 1.6,
      spawn(s, W, H) {
        const cx = W / 2, cy = H / 2, R = Math.hypot(W, H) / 2;
        s.r = RND(R * .32, R * 1.05); s.a0 = RND(0, Math.PI * 2); s.w = RND(.012, .035) * (Math.random() < .5 ? -1 : 1);
        s.cx = cx; s.cy = cy; s.ell = RND(.55, .8);
      },
      move(s, t, dt) { s.a0 += s.w * dt; s.x = s.cx + Math.cos(s.a0) * s.r; s.y = s.cy + Math.sin(s.a0) * s.r * s.ell + Math.sin(t / 2400 + s.wob) * 8; return true; },
    },
    guest: null, // = login più fitta (sotto)
    schedule: {
      density: 2, max: 40, size: [10, 44], kinds: ['sq', 'sq', 'circle', 'circle', 'diamond', 'tri'],
      alpha: [.06, .2], fill: .45, spin: .18, glow: [.1, .9],
      spawn(s, W, H, any) { s.x = any ? RND(0, W) : W + s.size * 2; s.y = RND(0, H); s.vx = -RND(8, 26); s.vy = 0; },
      move(s, t, dt) { s.x += s.vx * dt; s.y += Math.sin(t / 1500 + s.wob) * 4 * dt; return s.x > -s.size * 2; },
    },
    settings: {
      density: .9, max: 20, size: [18, 70], kinds: ['hex', 'sq', 'circle', 'hex'],
      alpha: [.05, .14], fill: .25, spin: .08, glow: [.08, .12],
      spawn(s, W, H) { s.x = RND(0, W); s.y = RND(0, H); s.hx = s.x; s.hy = s.y; },
      move(s, t) { s.x = s.hx + Math.sin(t / 5200 + s.wob) * 22; s.y = s.hy + Math.cos(t / 6100 + s.wob * 1.3) * 16; return true; },
    },
    bye: {
      density: 1.6, max: 34, size: [10, 36], kinds: ['tri', 'sq', 'circle', 'diamond'],
      alpha: [.1, .28], fill: .6, spin: .9, glow: [.5, 0],
      spawn(s, W, H, any) { s.x = RND(0, W); s.y = any ? RND(0, H) : -s.size * 2; s.vy = RND(10, 26); s.sway = RND(10, 30); },
      move(s, t, dt) { s.y += s.vy * dt; s.x += Math.sin(t / 900 + s.wob) * s.sway * dt; return s.y < s.H + s.size * 2; },
    },
    wait: {
      density: 1, max: 24, size: [16, 64], kinds: ['circle', 'hex', 'tri', 'sq'],
      alpha: [.06, .2], fill: .3, spin: .15, glow: [.5, .45],
      spawn(s, W, H) { const a = RND(0, Math.PI * 2), r = RND(Math.min(W, H) * .25, Math.hypot(W, H) * .55); s.hx = W / 2 + Math.cos(a) * r; s.hy = H / 2 + Math.sin(a) * r * .7; s.x = s.hx; s.y = s.hy; },
      move(s, t) { const k = 1 + Math.sin(t / 2600 + s.wob) * .06; s.x = s.hx + (s.hx - s.cx0) * (k - 1); s.y = s.hy + (s.hy - s.cy0) * (k - 1); return true; },
    },
  };
  V.guest = Object.assign({}, V.login, { density: 1.5, max: 28, glow: [.5, .35] });

  function path(ctx, s) {
    const r = s.size / 2;
    ctx.beginPath();
    if (s.kind === 'circle') ctx.arc(0, 0, r, 0, Math.PI * 2);
    else if (s.kind === 'sq') { const q = r * .9; ctx.roundRect ? ctx.roundRect(-q, -q, q * 2, q * 2, q * .18) : ctx.rect(-q, -q, q * 2, q * 2); }
    else if (s.kind === 'diamond') { ctx.moveTo(0, -r); ctx.lineTo(r * .7, 0); ctx.lineTo(0, r); ctx.lineTo(-r * .7, 0); ctx.closePath(); }
    else {
      const n = s.kind === 'tri' ? 3 : 6;
      for (let i = 0; i < n; i++) { const a = -Math.PI / 2 + i * Math.PI * 2 / n; ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r); }
      ctx.closePath();
    }
  }

  // ── 1.10.0: effetti di sfondo ─────────────────────────────────────────────
  // init(st, W, H, k) prepara lo stato · draw(ctx, st, t, dt, W, H, rgb, light, k, m)
  // k = intensità della pagina (0-1) · m = mouse in -1..1 (solo dove c'è la profondità)
  const LEVEL = { room: .55, prejoin: .6, settings: .55, schedule: .75, bye: .9, wait: .9 };
  function hue(rgb, deg, dl = 0) { // tono vicino all'accento: tinta spostata di poco (deg) e più chiaro o più scuro (dl)
    let [r, g, b] = rgb.map(v => v / 255);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    let h = 0, sa = 0;
    if (d) { sa = d / (1 - Math.abs(2 * l - 1)); h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; }
    h = (h + deg + 360) % 360; sa = Math.min(1, Math.max(sa, Math.min(.45, sa * 1.6))); // un accento spento si ravviva un po', un grigio resta grigio
    const L = Math.max(.12, Math.min(.88, l + dl)), c = (1 - Math.abs(2 * L - 1)) * sa, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = L - c / 2;
    const [a, bb, cc] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [a, bb, cc].map(v => Math.round((v + m) * 255));
  }
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a))})`;
  const TAU = Math.PI * 2;
  // Leggerezza: tele piccole ingrandite (luce morbida quasi gratis), sprite disegnati una volta sola
  // e poi solo copiati con drawImage, tratti raggruppati in pochi stroke(), scena fissa in cache.
  const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  const SPR = new Map();
  function sprite(c, kind) {
    const key = kind + c[0] + ',' + c[1] + ',' + c[2];
    let cv = SPR.get(key); if (cv) return cv;
    const S = 128, r = S / 2; cv = mkCanvas(S, S); const g = cv.getContext('2d');
    if (kind === 'glow' || kind === 'cloud') { // glow: punto di luce con la coda lunga · cloud: nuvola senza centro duro
      const gr = g.createRadialGradient(r, r, 0, r, r, r);
      if (kind === 'glow') { gr.addColorStop(0, rgba(c, 1)); gr.addColorStop(.1, rgba(c, .75)); gr.addColorStop(.3, rgba(c, .22)); gr.addColorStop(.65, rgba(c, .05)); }
      else { gr.addColorStop(0, rgba(c, .9)); gr.addColorStop(.35, rgba(c, .5)); gr.addColorStop(.7, rgba(c, .12)); }
      gr.addColorStop(1, rgba(c, 0));
      g.fillStyle = gr; g.fillRect(0, 0, S, S);
    } else { // bokeh: disco o esagono col bordo più acceso; «soft» = fuori fuoco (ombra sfocata: va anche su Safari)
      const hex = kind.startsWith('hex'), soft = kind.endsWith('soft'), R = r * (soft ? .58 : .86), ox = soft ? -S * 3 : 0;
      g.beginPath();
      if (hex) for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + i * Math.PI / 3; g[i ? 'lineTo' : 'moveTo'](r + ox + Math.cos(a) * R, r + Math.sin(a) * R); }
      else g.arc(r + ox, r, R, 0, TAU);
      g.closePath();
      if (soft) { g.shadowColor = rgba(c, .8); g.shadowBlur = R * .55; g.shadowOffsetX = -ox; g.fillStyle = '#000'; }
      else {
        const gr = g.createRadialGradient(r, r, 0, r, r, R);
        gr.addColorStop(0, rgba(c, .2)); gr.addColorStop(.62, rgba(c, .3)); gr.addColorStop(.88, rgba(c, .72)); gr.addColorStop(.97, rgba(c, 1)); gr.addColorStop(1, rgba(c, .55));
        g.fillStyle = gr; g.shadowColor = rgba(c, .7); g.shadowBlur = 4;
      }
      g.fill();
    }
    SPR.set(key, cv);
    if (SPR.size > 120) SPR.delete(SPR.keys().next().value);
    return cv;
  }
  // stella cadente (costellazione e griglia retrò)
  function shooting(ctx, st, e, top) {
    const { W, H, dt, rgb, light, k } = e, M = Math.max(W, H);
    if (!st.shoot) {
      if ((st.next -= dt) > 0) return;
      const dir = Math.random() < .5 ? 1 : -1, ang = RND(.3, .65), v = M * RND(.7, 1);
      st.shoot = { x: RND(.15, .85) * W, y: RND(0, top) * H, vx: Math.cos(ang) * dir * v, vy: Math.sin(ang) * v, life: 0, max: RND(.6, 1) };
    }
    const s = st.shoot; s.life += dt; s.x += s.vx * dt; s.y += s.vy * dt;
    const a = Math.sin(Math.PI * Math.min(1, s.life / s.max)), tl = .1, ex = s.x - s.vx * tl, ey = s.y - s.vy * tl;
    const g = ctx.createLinearGradient(s.x, s.y, ex, ey);
    g.addColorStop(0, rgba(light ? hue(rgb, 0, -.1) : [255, 255, 255], a * k)); g.addColorStop(.3, rgba(rgb, a * .5 * k)); g.addColorStop(1, rgba(rgb, 0));
    ctx.strokeStyle = g; ctx.lineWidth = 1.8; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(ex, ey); ctx.stroke(); ctx.lineCap = 'butt';
    if (s.life >= s.max) { st.shoot = null; st.next = RND(4, 9); }
  }
  // colore di fondo dietro al canvas (le montagne della griglia retrò lo coprono davvero)
  const probe = document.createElement('canvas').getContext('2d');
  function bgBehind(el, light) {
    for (let n = el.parentElement; n; n = n.parentElement) {
      const c = getComputedStyle(n).backgroundColor, m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(c);
      if (m && (m[4] === undefined || +m[4] > .5)) return [+m[1], +m[2], +m[3]];
    }
    probe.fillStyle = light ? '#ffffff' : '#101014'; const h = probe.fillStyle;
    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  }

  // scala della tela sotto: nelle anteprime piccole non meno di ~160 px di larghezza, se no si vedono i quadretti
  const lsc = (e, sc) => Math.max(sc, Math.min(1, 160 / Math.max(1, e.W)));
  // init(st, e) prepara lo stato · draw(ctx, st, e) disegna un fotogramma
  // e = { W, H, t, dt, rgb, light, k, m, q, dpr, el }: k = intensità della pagina (0-1),
  // m = mouse in -1..1 o null, q = qualità (1 … .4, scende da sola se il dispositivo arranca)
  const FX = {
    // ── Aurora boreale: tende di luce a raggi che ondeggiano, su una tela piccola ingrandita
    aurora: {
      fps: 30,
      init(st, e) {
        st.sc = lsc(e, e.q >= .9 ? .3 : e.q >= .6 ? .25 : .2); st.step = e.q >= .9 ? 2 : 3;
        st.buf = e.layer(st.sc); st.bx = st.buf.getContext('2d');
        st.c = [0, 1, 2].map(i => ({
          ph: RND(0, TAU), sp: [.07, -.05, .09][i], base: [.36, .48, .27][i], amp: [.07, .05, .06][i], f1: RND(.5, .9), f2: RND(1.4, 2.2),
          hgt: [.38, .27, .22][i], a: [1, .8, .62][i], hue: [0, 22, -22][i],
          r: [[RND(17, 26), RND(0, TAU), RND(.3, .6)], [RND(43, 61), RND(0, TAU), -RND(.5, .9)], [RND(97, 140), RND(0, TAU), RND(.8, 1.4)]], key: '', strip: null,
        }));
        st.stars = Array.from({ length: Math.round(110 * e.q) }, () => ({ x: Math.random(), y: Math.random() * .8, s: RND(.6, 1.7), ph: RND(0, TAU), w: RND(.5, 1.6) }));
      },
      draw(ctx, st, e) {
        const { W, H, t, dt, rgb, light, k } = e, ts = t / 1000;
        if (!light) { // cielo stellato dietro
          ctx.fillStyle = '#fff';
          for (const s of st.stars) { ctx.globalAlpha = (.1 + .4 * (.5 + .5 * Math.sin(ts * s.w + s.ph))) * k; ctx.fillRect(s.x * W, s.y * H, s.s, s.s); }
        }
        const b = st.bx, bw = st.buf.width, bh = st.buf.height, step = st.step;
        b.globalAlpha = 1; b.clearRect(0, 0, bw, bh);
        b.globalCompositeOperation = light ? 'source-over' : 'lighter';
        for (const c of st.c) {
          c.ph += c.sp * dt;
          const lo = hue(rgb, c.hue), mid = hue(rgb, c.hue + 12, .08), hi = hue(rgb, c.hue + 25, .2), key = lo + '|' + hi;
          if (c.key !== key) { // striscia di luce del raggio (1×96), poi solo copiata e allungata
            c.key = key; c.strip = mkCanvas(1, 96); const sg = c.strip.getContext('2d'), g = sg.createLinearGradient(0, 0, 0, 96);
            g.addColorStop(0, rgba(hi, 0)); g.addColorStop(.45, rgba(hi, .3)); g.addColorStop(.8, rgba(mid, .75)); g.addColorStop(.94, rgba(lo, 1)); g.addColorStop(1, rgba(lo, 0));
            sg.fillStyle = g; sg.fillRect(0, 0, 1, 96);
          }
          const hb = c.hgt * bh, A = c.a * (light ? .7 : .78) * k, [r1, r2, r3] = c.r;
          for (let x = -step; x < bw + step; x += step) {
            const u = x / bw;
            const y = bh * (c.base + c.amp * Math.sin(u * TAU * c.f1 + c.ph) + c.amp * .55 * Math.sin(u * TAU * c.f2 - c.ph * 1.8 + ts * .15));
            // raggi: tre onde a frequenze diverse che scorrono → irregolari, morbidi, che tremolano
            const ray = Math.max(0, .5 + .27 * Math.sin(u * r1[0] + r1[1] + ts * r1[2]) + .15 * Math.sin(u * r2[0] + r2[1] + ts * r2[2]) + .1 * Math.sin(u * r3[0] + r3[1] + ts * r3[2]));
            const fade = Math.max(0, Math.min(1, Math.min(u + .04, 1.04 - u) * 4)), hh = hb * (.4 + .9 * ray);
            b.globalAlpha = Math.min(1, A * (.2 + .9 * ray) * fade);
            b.drawImage(c.strip, x, y - hh, step, hh); // larghezza esatta: colonne sovrapposte farebbero righe più chiare
          }
        }
        b.globalAlpha = 1; ctx.globalAlpha = 1;
      },
    },
    // ── Costellazione: tre profondità, stelle che brillano, nebulose, il mouse le attira, stelle cadenti
    constellation: {
      init(st, e) {
        const { W, H, k, q } = e, n = Math.round(Math.max(12, Math.min(150, W * H / 11000)) * (.55 + k * .45) * q);
        st.p = Array.from({ length: n }, (_, i) => { const z = Math.random() ** 1.3; return { i, x: RND(0, W), y: RND(0, H), z, vx: RND(-1, 1) * (5 + z * 16), vy: RND(-1, 1) * (5 + z * 16), ph: RND(0, TAU), tw: RND(.5, 1.6), h: PICK([0, 0, 0, 1, 2]) }; });
        st.neb = [0, 1, 2].map(i => ({ x: RND(.15, .85), y: RND(.15, .85), R: RND(.45, .7), ph: RND(0, TAU), h: i }));
        st.shoot = null; st.next = RND(1.5, 4); st.lay = e.layer(lsc(e, .2)); st.lx = st.lay.getContext('2d'); st.fr = 0;
      },
      draw(ctx, st, e) {
        const { W, H, t, dt, rgb, light, k, m } = e, ts = t / 1000, add = light ? 'source-over' : 'lighter';
        const pal = [rgb, hue(rgb, 20, .12), hue(rgb, -20, -.05)], neb = [rgb, hue(rgb, 28, .05), hue(rgb, -28, -.08)];
        if (st.fr++ % 4 === 0) { // nebulose che si spostano piano
          const b = st.lx, bw = st.lay.width, bh = st.lay.height, BM = Math.max(bw, bh);
          b.globalAlpha = 1; b.clearRect(0, 0, bw, bh); b.globalCompositeOperation = add;
          for (const n of st.neb) {
            n.ph += dt * .12;
            const R = BM * n.R, x = bw * n.x + Math.cos(n.ph) * bw * .06, y = bh * n.y + Math.sin(n.ph * 1.3) * bh * .06;
            b.globalAlpha = (light ? .08 : .15) * k; b.drawImage(sprite(neb[n.h], 'cloud'), x - R, y - R, R * 2, R * 2);
          }
        }
        const L = Math.min(180, Math.max(110, Math.min(W, H) * .17)), mx = m ? (m.x + 1) / 2 * W : -1e4, my = m ? (m.y + 1) / 2 * H : -1e4, P = st.p;
        for (const p of P) {
          p.x += p.vx * dt; p.y += p.vy * dt;
          if (p.x < -30) p.x += W + 60; else if (p.x > W + 30) p.x -= W + 60;
          if (p.y < -30) p.y += H + 60; else if (p.y > H + 30) p.y -= H + 60;
          let sx = p.x - (m ? m.x * 30 * p.z : 0), sy = p.y - (m ? m.y * 30 * p.z : 0); // profondità: le vicine si spostano di più
          const dx = mx - sx, dy = my - sy, d2 = dx * dx + dy * dy, R2 = L * L * 1.7;
          if (d2 < R2) { const f = (1 - d2 / R2) * .22; sx += dx * f; sy += dy * f; } // il mouse le attira un po'
          p.sx = sx; p.sy = sy;
        }
        // linee: celle grandi L (niente confronto tutti con tutti) e 4 livelli di luce → 4 tratti soli
        const cells = new Map(), key = (cx, cy) => cx * 4096 + cy;
        for (const p of P) { const kk = key(Math.floor(p.sx / L), Math.floor(p.sy / L)); const a = cells.get(kk); a ? a.push(p) : cells.set(kk, [p]); }
        const paths = [new Path2D(), new Path2D(), new Path2D(), new Path2D()], L2 = L * L;
        for (const a of P) {
          const cx = Math.floor(a.sx / L), cy = Math.floor(a.sy / L);
          for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
            const list = cells.get(key(cx + ox, cy + oy)); if (!list) continue;
            for (const b of list) {
              if (b.i <= a.i) continue;
              const dx = a.sx - b.sx, dy = a.sy - b.sy, d2 = dx * dx + dy * dy; if (d2 > L2) continue;
              const v = (1 - Math.sqrt(d2) / L) * (.3 + .7 * Math.min(a.z, b.z)); if (v < .06) continue;
              const pp = paths[Math.min(3, Math.floor(v * 4))]; pp.moveTo(a.sx, a.sy); pp.lineTo(b.sx, b.sy);
            }
          }
        }
        ctx.lineWidth = 1; const la = (light ? .5 : .58) * k;
        paths.forEach((pp, i) => { ctx.strokeStyle = rgba(rgb, la * (i + 1) / 4); ctx.stroke(pp); });
        if (m) { // fili di luce verso il mouse
          const pm = new Path2D(); let any = false;
          for (const p of P) if (Math.abs(p.sx - mx) < L * 1.3 && Math.abs(p.sy - my) < L * 1.3 && Math.hypot(p.sx - mx, p.sy - my) < L * 1.3) { pm.moveTo(p.sx, p.sy); pm.lineTo(mx, my); any = true; }
          if (any) { const g = ctx.createRadialGradient(mx, my, 0, mx, my, L * 1.3); g.addColorStop(0, rgba(pal[1], .6 * k)); g.addColorStop(1, rgba(rgb, 0)); ctx.strokeStyle = g; ctx.stroke(pm); }
        }
        ctx.globalCompositeOperation = add;
        const spr = pal.map(c => sprite(c, 'glow'));
        const flare = new Path2D();
        for (const p of P) { // stelle: luce morbida che brilla; le più vicine con i raggi a croce
          const tw = Math.sin(ts * p.tw * 2 + p.ph), s = (6 + p.z * 16) * (1 + .28 * tw);
          ctx.globalAlpha = Math.min(1, (light ? .65 : 1) * k * (.45 + .55 * p.z));
          ctx.drawImage(spr[p.h], p.sx - s, p.sy - s, s * 2, s * 2);
          if (p.z > .8 && tw > .2) { const f = s * 1.6 * tw; flare.moveTo(p.sx - f, p.sy); flare.lineTo(p.sx + f, p.sy); flare.moveTo(p.sx, p.sy - f); flare.lineTo(p.sx, p.sy + f); }
        }
        ctx.globalAlpha = 1; ctx.lineWidth = .8; ctx.strokeStyle = rgba(light ? pal[1] : [255, 255, 255], (light ? .35 : .5) * k); ctx.stroke(flare);
        shooting(ctx, st, e, .4);
        ctx.globalCompositeOperation = 'source-over';
      },
    },
    // ── Bokeh: luci di un obiettivo fuori fuoco, lontane (grandi, sfocate) e vicine (nitide, col bordo
    //    acceso, anche esagonali), la messa a fuoco respira, una luce che entra dall'obiettivo e pulviscolo
    bokeh: {
      init(st, e) {
        const { W, H, k, q } = e, n = Math.round(Math.max(18, Math.min(56, W * H / 30000)) * (.55 + k * .45) * q);
        st.c = Array.from({ length: n }, () => this.one(W, H, true)).sort((a, b) => a.z - b.z);
        st.dust = Array.from({ length: Math.round(50 * q) }, () => ({ x: Math.random(), y: Math.random(), ph: RND(0, TAU), w: RND(.4, 1.3), s: RND(.8, 1.8), v: RND(.004, .012) }));
        st.leak = RND(0, TAU); st.sc = lsc(e, .25); st.lay = e.layer(st.sc); st.lx = st.lay.getContext('2d'); st.fr = 0;
      },
      one(W, H, any, z = Math.random()) { // z: 0 lontano e sfocato … 1 vicino e nitido
        const M = Math.max(W, H), R = z < .5 ? RND(.05, .11) * M : RND(.014, .045) * M;
        return { x: RND(-.05, 1.05) * W, y: any ? RND(0, H) : H + R * 1.6, z, R, vy: -(4 + z * 18), vx: RND(-4, 4), sw: RND(4, 16), ph: RND(0, TAU), fw: RND(.15, .45), h: PICK([0, 0, 1, 2, 3, 4]), hex: Math.random() < .35, a: z < .5 ? RND(.22, .36) : RND(.45, .75) };
      },
      draw(ctx, st, e) {
        const { W, H, t, dt, rgb, light, k, m } = e, ts = t / 1000, M = Math.max(W, H);
        const pal = [rgb, hue(rgb, 15, .12), hue(rgb, -15, -.06), hue(rgb, 30, .2), hue(rgb, -30)];
        const add = light ? 'source-over' : 'lighter', b = st.lx, lay = st.fr++ % 2 === 0;
        ctx.globalCompositeOperation = add;
        st.leak += dt * .05; // luce che entra dall'obiettivo e gira piano
        if (lay) {
          b.setTransform(1, 0, 0, 1, 0, 0); b.globalAlpha = 1; b.clearRect(0, 0, st.lay.width, st.lay.height); b.setTransform(st.sc, 0, 0, st.sc, 0, 0); b.globalCompositeOperation = add;
          const lx = W * (.5 + Math.cos(st.leak) * .55), ly = H * (.5 + Math.sin(st.leak * .8) * .5);
          b.globalAlpha = (light ? .12 : .2) * k; b.drawImage(sprite(pal[1], 'cloud'), lx - M * .6, ly - M * .6, M * 1.2, M * 1.2);
        }
        st.c.forEach((c, i) => {
          c.y += c.vy * dt; c.x += (c.vx + Math.sin(ts * .5 + c.ph) * c.sw) * dt;
          if (c.y < -c.R * 1.6) { st.c[i] = this.one(W, H, false, c.z); return; }
          const x = c.x - (m ? m.x * 34 * c.z : 0), y = c.y - (m ? m.y * 22 * c.z : 0);
          const a = c.a * k * (light ? .5 : 1) * (1 + .15 * Math.sin(ts * .9 + c.ph)), col = pal[c.h], shp = c.hex ? 'hex' : 'disc';
          if (c.z < .5) { if (lay) { b.globalAlpha = a * .92; const D = c.R * 3.6; b.drawImage(sprite(col, shp + 'soft'), x - D / 2, y - D / 2, D, D); } return; } // lontani: sfocati, sulla tela sotto
          const f = .5 + .5 * Math.sin(ts * c.fw + c.ph); // vicini: la messa a fuoco respira, nitido e sfocato si danno il cambio
          if (f > .03) { ctx.globalAlpha = a * f; const D = c.R * 2.33; ctx.drawImage(sprite(col, shp), x - D / 2, y - D / 2, D, D); }
          if (f < .97) { ctx.globalAlpha = a * (1 - f) * .9; const D = c.R * 3.6; ctx.drawImage(sprite(col, shp + 'soft'), x - D / 2, y - D / 2, D, D); }
        });
        ctx.fillStyle = light ? rgba(rgb, 1) : '#fff'; // pulviscolo nella luce
        for (const d of st.dust) {
          d.y -= d.v * dt; if (d.y < -.02) d.y = 1.02;
          ctx.globalAlpha = (.12 + .5 * (.5 + .5 * Math.sin(ts * d.w * 2 + d.ph))) * k * (light ? .45 : .8);
          ctx.fillRect(d.x * W + Math.sin(ts * .3 + d.ph) * 10, d.y * H, d.s, d.s);
        }
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      },
    },
    // ── Onde di seta: nastri fatti di tanti fili che si avvolgono su se stessi, sfumati, con
    //    un alone (tela piccola) e scintille che ci corrono sopra
    waves: {
      fps: 30,
      init(st, e) {
        const q = e.q;
        st.r = [0, 1, 2].map(i => ({ ph: RND(0, TAU), sp: [.16, -.12, .21][i], y: [.64, .77, .52][i], amp: [.09, .07, .06][i], tilt: [-.16, .12, -.08][i], n: Math.max(8, Math.round([26, 20, 14][i] * q)), spr: [.08, .06, .045][i], hue: [0, 22, -22][i], f: [.9, 1.3, 1.7][i], tw: [1.6, 2.2, 1.2][i] }));
        st.glow = q >= .6; st.sc = lsc(e, .25);
        if (st.glow) { st.buf = e.layer(st.sc); st.bx = st.buf.getContext('2d'); }
        st.spark = st.r.map(() => Array.from({ length: 5 }, () => ({ u: Math.random(), v: RND(.03, .08), ph: RND(0, TAU) })));
      },
      y(r, H, u, v) { return H * (r.y + r.tilt * (u - .5) + r.amp * Math.sin(TAU * r.f * u + r.ph + v * .9) * (.65 + .35 * Math.cos(TAU * u * .7 - r.ph * .6)) + r.spr * (v - .5) * Math.cos(TAU * u * .8 + r.ph * r.tw * .5 + v * .6)); },
      draw(ctx, st, e) {
        const { W, H, t, dt, rgb, light, k } = e, ts = t / 1000;
        const step = Math.max(12, W / 80), N = Math.ceil(W / step) + 3, xs = st.xs && st.xs.length === N ? st.xs : (st.xs = new Float32Array(N)), ys = st.ys && st.ys.length === N ? st.ys : (st.ys = new Float32Array(N));
        for (let i = 0; i < N; i++) xs[i] = -step + i * step;
        const glow = st.glow && !light, b = st.bx;
        if (st.glow) { b.setTransform(st.sc, 0, 0, st.sc, 0, 0); b.globalAlpha = 1; b.clearRect(0, 0, W, H); b.lineWidth = 2 / st.sc; b.globalCompositeOperation = 'lighter'; }
        ctx.lineWidth = 1; ctx.globalCompositeOperation = 'source-over'; // tratti in fusione additiva: sei volte più cari senza scheda video
        const A = (light ? .62 : .55) * k;
        st.r.forEach((r, ri) => {
          r.ph += r.sp * dt;
          const c1 = hue(rgb, r.hue, -.05), c2 = hue(rgb, r.hue + 25, .18);
          for (let j = 0; j < r.n; j++) {
            const v = r.n > 1 ? j / (r.n - 1) : .5, w = Math.sin(Math.PI * v);
            const col = `rgb(${Math.round(c1[0] + (c2[0] - c1[0]) * v)},${Math.round(c1[1] + (c2[1] - c1[1]) * v)},${Math.round(c1[2] + (c2[2] - c1[2]) * v)})`; // ogni filo il suo tono: il nastro sfuma da un colore all'altro
            ctx.strokeStyle = col; if (glow) b.strokeStyle = col;
            for (let i = 0; i < N; i++) ys[i] = this.y(r, H, xs[i] / W, v);
            ctx.globalAlpha = A * (.16 + .84 * w);
            ctx.beginPath(); ctx.moveTo(xs[0], ys[0]); for (let i = 1; i < N; i++) ctx.lineTo(xs[i], ys[i]); ctx.stroke();
            if (glow && j % 3 === 1) { b.globalAlpha = .45 * k * w; b.beginPath(); b.moveTo(xs[0], ys[0]); for (let i = 1; i < N; i++) b.lineTo(xs[i], ys[i]); b.stroke(); }
          }
          const sp = sprite(c2, 'glow'); // scintille che corrono sul nastro
          for (const s of st.spark[ri]) {
            s.u += s.v * dt * (r.sp > 0 ? 1 : -1); if (s.u > 1.05) s.u = -.05; else if (s.u < -.05) s.u = 1.05;
            const x = s.u * W, y = this.y(r, H, s.u, .5), z = 7 + 5 * Math.sin(ts * 2 + s.ph);
            ctx.globalAlpha = (light ? .5 : .85) * k * Math.min(1, Math.min(s.u + .05, 1.05 - s.u) * 6);
            ctx.drawImage(sp, x - z, y - z, z * 2, z * 2);
          }
        });
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      },
    },
    // ── Griglia retrò (synthwave): cielo, sole a strisce col suo alone e montagne restano in cache;
    //    a ogni fotogramma solo la griglia al neon che viene incontro, il riflesso del sole e le stelle
    synthwave: {
      init(st, e) { st.off = 0; st.key = ''; st.seed = Math.floor(Math.random() * 233280); st.shoot = null; st.next = RND(2, 5); st.tw = Array.from({ length: Math.round(30 * e.q) }, () => ({ x: Math.random(), y: Math.random() * .85, ph: RND(0, TAU), w: RND(.6, 2) })); },
      cx: (W) => W > 900 ? W * .74 : W / 2, // sugli schermi larghi il sole sta a destra: al centro c'è il contenuto
      scene(st, e) {
        const { W, H, rgb, light, k, dpr } = e, y0 = H * .62, cx = this.cx(W), bg = bgBehind(e.el, light);
        const cv = st.bg = e.layer(dpr), g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
        const pink = hue(rgb, 18, .1), warm = hue(rgb, 35, .28), deep = hue(rgb, -22, -.12);
        let s = st.seed; const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
        let gr = g.createLinearGradient(0, y0 - H * .5, 0, y0); // bagliore del cielo sull'orizzonte
        gr.addColorStop(0, rgba(deep, 0)); gr.addColorStop(.65, rgba(pink, (light ? .07 : .12) * k)); gr.addColorStop(1, rgba(pink, (light ? .22 : .34) * k));
        g.fillStyle = gr; g.fillRect(0, y0 - H * .5, W, H * .5);
        if (!light) { g.fillStyle = '#fff'; for (let i = 0; i < 150; i++) { g.globalAlpha = (.12 + rnd() * .5) * k; const r = .5 + rnd() * 1.2; g.fillRect(rnd() * W, rnd() * (y0 - H * .08), r, r); } g.globalAlpha = 1; }
        const R = Math.min(W, H) * .22, sy = y0 - R * .18;
        g.save(); g.beginPath(); g.rect(0, 0, W, y0); g.clip();
        g.globalCompositeOperation = light ? 'source-over' : 'lighter'; g.globalAlpha = (light ? .4 : .6) * k; // alone
        g.drawImage(sprite(pink, 'cloud'), cx - R * 2.8, sy - R * 2.8, R * 5.6, R * 5.6);
        g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
        const sun = mkCanvas(R * 2 * dpr, R * 2 * dpr), s2 = sun.getContext('2d'); s2.setTransform(dpr, 0, 0, dpr, 0, 0);
        gr = s2.createLinearGradient(0, 0, 0, R * 2); gr.addColorStop(0, rgba(warm, 1)); gr.addColorStop(.5, rgba(pink, 1)); gr.addColorStop(1, rgba(deep, 1));
        s2.fillStyle = gr; s2.beginPath(); s2.arc(R, R, R, 0, TAU); s2.fill();
        s2.globalCompositeOperation = 'destination-out'; // strisce sempre più larghe verso il basso
        for (let i = 0; i < 8; i++) s2.fillRect(0, R * (.95 + i * .13), R * 2, 1.2 + i * 1.5);
        g.globalAlpha = (light ? .8 : .95) * k; g.drawImage(sun, cx - R, sy - R, R * 2, R * 2); g.globalAlpha = 1;
        g.restore();
        // montagne ai lati: tinta del fondo (coprono il sole), riempite d'accento, cresta e reticolo al neon
        const ridge = (amp, ph, a, wire) => {
          const pts = [];
          for (let x = 0; x <= W + W / 48; x += W / 48) {
            const d = Math.abs(x - cx) / W, v = Math.min(1, Math.max(0, (d - .09) / .3)), vv = v * v * (3 - 2 * v);
            pts.push([x, y0 - Math.max(0, amp * vv * (.55 + .25 * Math.sin(x / W * 17 + ph) + .2 * Math.sin(x / W * 41 + ph * 2.3) + .12 * Math.sin(x / W * 83 + ph * 3.1)))]);
          }
          g.beginPath(); g.moveTo(0, y0); pts.forEach(p => g.lineTo(p[0], p[1])); g.lineTo(W, y0); g.closePath();
          g.fillStyle = rgba(bg, 1); g.fill();
          const f = g.createLinearGradient(0, y0 - amp, 0, y0); f.addColorStop(0, rgba(deep, a * .55)); f.addColorStop(1, rgba(rgb, a * .12));
          g.fillStyle = f; g.fill();
          if (wire) { g.lineWidth = .7; g.strokeStyle = rgba(rgb, a * .9); g.beginPath(); for (let i = 1; i < pts.length - 1; i += 2) { g.moveTo(pts[i][0], pts[i][1]); g.lineTo(pts[i][0] + (pts[i][0] < cx ? -1 : 1) * W * .012, y0); } g.stroke(); }
          g.lineWidth = 1.3; g.strokeStyle = rgba(pink, Math.min(1, a * 2)); g.beginPath(); pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], p[1])); g.stroke();
        };
        ridge(H * .2, rnd() * 9, (light ? .35 : .5) * k, false);
        ridge(H * .12, rnd() * 9, (light ? .5 : .75) * k, true);
        gr = g.createLinearGradient(0, y0 - 6, 0, y0 + H * .08); // nebbia sull'orizzonte
        gr.addColorStop(0, rgba(pink, (light ? .25 : .45) * k)); gr.addColorStop(.1, rgba(pink, (light ? .12 : .2) * k)); gr.addColorStop(1, rgba(pink, 0));
        g.fillStyle = gr; g.fillRect(0, y0 - 6, W, H * .08 + 6);
      },
      draw(ctx, st, e) {
        const { W, H, t, dt, rgb, light, k } = e, ts = t / 1000, y0 = H * .62, cx = this.cx(W);
        const key = W + '|' + H + '|' + rgb + '|' + light + '|' + k + '|' + e.dpr;
        if (st.key !== key) { this.scene(st, e); st.key = key; }
        if (!light) { ctx.fillStyle = '#fff'; for (const s of st.tw) { ctx.globalAlpha = Math.max(0, Math.sin(ts * s.w + s.ph)) * .8 * k; ctx.fillRect(s.x * W, s.y * (y0 - H * .1), 1.7, 1.7); } ctx.globalAlpha = 1; }
        st.off = (st.off + dt * .45) % 1;
        const pink = hue(rgb, 18, .1);
        // linee verso il punto di fuga in 4 tratti sempre più accesi (un gradiente sui tratti costa troppo senza scheda video)
        const VA = (light ? .5 : .8) * k, HA = (light ? .22 : .4) * k, lv = [.1, .32, .62, 1];
        const vp = lv.map(() => new Path2D()), N = 18, hp = [new Path2D(), new Path2D(), new Path2D()];
        for (let i = -N; i <= N; i++) {
          const xt = cx + i * W / 60, xb = cx + i * W / 7;
          for (let g = 0; g < 4; g++) { const a = g / 4, z = (g + 1) / 4; vp[g].moveTo(xt + (xb - xt) * a, y0 + (H - y0) * a); vp[g].lineTo(xt + (xb - xt) * z, y0 + (H - y0) * z); }
        }
        for (let j = 0; j < 16; j++) { const z = (j + st.off) / 16, yy = y0 + (H - y0) * Math.pow(z, 2.2); const pp = hp[z < .35 ? 0 : z < .7 ? 1 : 2]; pp.moveTo(0, yy); pp.lineTo(W, yy); }
        for (const [lw, ga] of [[5, .22], [1.2, 1]]) { // neon: alone largo e tenue, poi il filo sottile
          ctx.lineWidth = lw; ctx.globalAlpha = ga;
          vp.forEach((pp, i) => { ctx.strokeStyle = rgba(rgb, VA * lv[i]); ctx.stroke(pp); });
          hp.forEach((pp, i) => { ctx.strokeStyle = rgba(rgb, HA * (i + 1) / 3); ctx.stroke(pp); });
        }
        const R = Math.min(W, H) * .22; ctx.fillStyle = rgba(pink, 1); // riflesso del sole sul pavimento
        for (let i = 0; i < 7; i++) { const w = R * (1.5 - i * .17) * (.75 + .25 * Math.sin(ts * 2.4 + i * 1.7)); ctx.globalAlpha = (light ? .16 : .26) * k * (1 - i / 7); ctx.fillRect(cx - w / 2, y0 + 3 + i * i * 2.6, w, 1.6 + i * .35); }
        ctx.globalAlpha = 1;
        shooting(ctx, st, e, .3);
        ctx.globalCompositeOperation = 'source-over';
      },
    },
    // ── Viaggio tra le stelle: scie colorate, nebulose che ruotano (tela piccola, rifatta 1 fotogramma su 3),
    //    il centro che brilla, ogni tanto il salto nell'iperspazio; il mouse sposta la rotta
    starfield: {
      init(st, e) {
        const { W, H, k, q } = e;
        st.s = Array.from({ length: Math.round(Math.max(200, Math.min(520, W * H / 2600)) * (.5 + k * .5) * q) }, () => this.one(true));
        st.neb = [0, 1, 2, 3].map(i => ({ a: i * TAU / 4 + RND(-.4, .4), d: RND(.15, .4), R: RND(.45, .75), h: i }));
        st.rot = 0; st.warp = 1; st.next = RND(5, 9); st.jump = -1; st.fr = 0;
        st.sc = lsc(e, .25); st.buf = e.layer(st.sc); st.bx = st.buf.getContext('2d');
      },
      one(any) { return { x: RND(-1, 1), y: RND(-1, 1), z: any ? RND(.04, 1) : 1, v: RND(.1, .26), c: Math.random() < .3 ? 1 : Math.random() < .3 ? 2 : 0 }; },
      draw(ctx, st, e) {
        const { W, H, dt, rgb, light, k, m } = e, cx = W / 2 + (m ? m.x * W * .05 : 0), cy = H / 2 + (m ? m.y * H * .05 : 0), f = Math.max(W, H) * .5;
        st.next -= dt; // salto nell'iperspazio: accelera, tiene, rallenta
        if (st.jump < 0 && st.next <= 0) st.jump = 0;
        if (st.jump >= 0) {
          const j = (st.jump += dt);
          st.warp = j < 1.4 ? 1 + 5 * (j / 1.4) ** 2 : j < 2.2 ? 6 : Math.max(1, 6 - 5 * ((j - 2.2) / 2.2));
          if (j > 4.4) { st.jump = -1; st.warp = 1; st.next = RND(9, 16); }
        }
        const add = light ? 'source-over' : 'lighter';
        st.rot += dt * .02 * st.warp;
        if (st.fr++ % 3 === 0) {
          const b = st.bx, bw = st.buf.width, bh = st.buf.height, M = Math.max(bw, bh), neb = [rgb, hue(rgb, 28, .06), hue(rgb, -25, -.06), hue(rgb, 12, .15)];
          b.globalAlpha = 1; b.clearRect(0, 0, bw, bh); b.globalCompositeOperation = add;
          for (const n of st.neb) { const a = n.a + st.rot, x = bw / 2 + Math.cos(a) * n.d * bw, y = bh / 2 + Math.sin(a) * n.d * bh, R = M * n.R * (1 + (st.warp - 1) * .04); b.globalAlpha = (light ? .14 : .28) * k; b.drawImage(sprite(neb[n.h], 'cloud'), x - R, y - R, R * 2, R * 2); }
          b.globalAlpha = 1;
        }
        ctx.globalCompositeOperation = add;
        const gR = Math.min(W, H) * (.12 + (st.warp - 1) * .035); // il centro brilla, di più durante il salto
        ctx.globalAlpha = Math.min(1, (light ? .25 : .5) * k * (.6 + (st.warp - 1) * .08)); ctx.drawImage(sprite(hue(rgb, 10, .2), 'glow'), cx - gR, cy - gR, gR * 2, gR * 2); ctx.globalAlpha = 1;
        // stelle: scie raggruppate per colore e vicinanza → 9 tratti in tutto
        const cols = [light ? hue(rgb, 0, -.25) : [255, 255, 255], rgb, hue(rgb, 25, .15)], paths = [], trail = .08 + (st.warp - 1) * .09, heads = [];
        for (let i = 0; i < 9; i++) paths.push(new Path2D());
        for (let i = 0; i < st.s.length; i++) {
          const s = st.s[i]; s.z -= s.v * dt * st.warp;
          if (s.z <= .03) { st.s[i] = this.one(false); continue; }
          const x = cx + s.x / s.z * f, y = cy + s.y / s.z * f;
          if (x < -60 || x > W + 60 || y < -60 || y > H + 60) { st.s[i] = this.one(false); continue; }
          const z2 = Math.min(1.2, s.z + s.v * trail), near = 1 - s.z, pp = paths[s.c * 3 + (near < .45 ? 0 : near < .8 ? 1 : 2)];
          pp.moveTo(cx + s.x / z2 * f, cy + s.y / z2 * f); pp.lineTo(x, y);
          if (near > .82) heads.push(x, y, near, s.c);
        }
        ctx.lineCap = 'round'; ctx.globalCompositeOperation = 'source-over';
        for (let c = 0; c < 3; c++) for (let l = 0; l < 3; l++) { ctx.strokeStyle = rgba(cols[c], [.4, .7, 1][l] * k); ctx.lineWidth = [.9, 1.6, 2.6][l] + (light ? .5 : 0); ctx.stroke(paths[c * 3 + l]); }
        ctx.globalCompositeOperation = add;
        const hs = [sprite(light ? rgb : [255, 255, 255], 'glow'), sprite(rgb, 'glow'), sprite(cols[2], 'glow')]; // le stelle più vicine hanno un alone
        for (let i = 0; i < heads.length; i += 4) { const r = 4 + (heads[i + 2] - .82) * 60; ctx.globalAlpha = (light ? .45 : .8) * k; ctx.drawImage(hs[heads[i + 3]], heads[i] - r, heads[i + 1] - r, r * 2, r * 2); }
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      },
    },
  };
  const EFFECTS = [['shapes', 'Forme geometriche'], ['aurora', 'Aurora'], ['constellation', 'Costellazione'], ['bokeh', 'Bokeh'], ['waves', 'Onde'], ['synthwave', 'Griglia retrò'], ['starfield', 'Viaggio tra le stelle'], ['none', 'Nessuno']];
  const brandEffect = () => { const e = window.__BRAND?.branding?.bgEffect; return EFFECTS.some(x => x[0] === e) ? e : 'shapes'; };
  const mounted = new Set();

  // qualsiasi colore CSS (#abc, #aabbcc, rgb(), hsl(), nomi) → [r, g, b], normalizzato dal browser
  function cssRgb(c) {
    probe.fillStyle = '#7b5ea7'; probe.fillStyle = String(c || '').trim() || '#7b5ea7';
    const v = probe.fillStyle, m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(v) || /(\d+)\D+(\d+)\D+(\d+)/.exec(v);
    return m ? (v[0] === '#' ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [+m[1], +m[2], +m[3]]) : [123, 94, 167];
  }
  const accentVal = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const accentRgb = () => cssRgb(accentVal());

  function mount(canvas, variant) {
    if (!canvas || canvas._tdShapes) return canvas?._tdShapes;
    const vname = variant || canvas.dataset.variant;
    const cfg = V[vname] || V.home;
    const k = LEVEL[vname] || 1;
    let effect = canvas.dataset.effect || brandEffect(), st = {};
    const ctx = canvas.getContext('2d');
    const local = getComputedStyle(canvas).position !== 'fixed';
    let W = 0, H = 0, dpr = 1, shapes = [], raf = 0, last = 0, rgb = accentRgb(), idle = 0;
    // profondità: le forme grandi (più "vicine") si spostano di più col mouse; gli effetti lo usano ovunque tranne nella stanza
    let mx = 0, my = 0, px = 0, py = 0;
    const fine = window.matchMedia('(pointer: fine)').matches, useMouse = fine && (cfg.parallax || vname !== 'room');
    const onMouse = (e) => { mx = (e.clientX / window.innerWidth - .5) * 2; my = (e.clientY / window.innerHeight - .5) * 2; };
    if (useMouse) window.addEventListener('pointermove', onMouse, { passive: true });
    // qualità degli effetti: parte più bassa su dispositivi deboli e nella stanza (lì c'è già il video da decodificare),
    // scende da sola se un fotogramma costa troppo o i fotogrammi rallentano, risale (al massimo 2 volte) se c'è margine
    let q = vname === 'room' ? .65 : ((navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4 || !fine) ? .7 : 1;
    let cost = 0, gap = 0, warm = 0, slow = 0, fast = 0, ups = 0;
    // tela «sotto»: le luci morbide e grandi si disegnano su una tela piccola che il browser ingrandisce da sé
    // (niente copia a tutto schermo a ogni fotogramma); la scena fissa della griglia retrò ci sta una volta sola
    let under = null, layerOn = false;
    function placeUnder() {
      const cs = getComputedStyle(canvas);
      Object.assign(under.style, { position: cs.position === 'static' ? 'absolute' : cs.position, top: cs.top, left: cs.left, right: cs.right, bottom: cs.bottom, width: cs.width, height: cs.height, zIndex: cs.zIndex, opacity: cs.opacity, borderRadius: cs.borderRadius, pointerEvents: 'none' });
    }
    function layer(sc) {
      if (!under) { under = document.createElement('canvas'); under.className = 'bg-shapes-under'; under.setAttribute('aria-hidden', 'true'); canvas.before(under); }
      placeUnder(); under.style.display = '';
      under.width = Math.max(1, Math.round(W * sc)); under.height = Math.max(1, Math.round(H * sc));
      layerOn = true;
      return under;
    }
    const env = { W: 0, H: 0, t: 0, dt: 0, rgb, light: false, k, m: null, q, dpr: 1, el: canvas, layer };
    function initFx() { st = {}; layerOn = false; if (under) under.style.display = 'none'; if (!FX[effect]) return; Object.assign(env, { W, H, q, dpr, rgb, light: document.documentElement.dataset.theme === 'light' }); FX[effect].init(st, env); warm = 0; cost = 0; gap = 0; slow = 0; fast = 0; }
    function govern(c, interval) {
      if (++warm < 45) return; // i primi fotogrammi preparano sprite e tele: non contano
      cost = cost ? cost * .94 + c * .06 : c; gap = gap ? gap * .94 + Math.min(120, interval) * .06 : interval;
      const target = 1000 / Math.min(cfg.fps || 60, FX[effect].fps || 60);
      if (cost > 7 || gap > target * 1.8) { fast = 0; if (++slow > 75 && q > .4) { q = Math.max(.4, Math.round(q * .75 * 100) / 100); size(true); } }
      else { slow = 0; if (cost < 2.5 && gap < target * 1.25 && q < 1 && ups < 2 && ++fast > 600) { q = Math.min(1, Math.round(q / .75 * 100) / 100); ups++; size(true); } }
    }

    function make(any) {
      const s = { kind: PICK(cfg.kinds), size: RND(cfg.size[0], cfg.size[1]), rot: RND(0, Math.PI * 2), vr: RND(-cfg.spin, cfg.spin), a: RND(cfg.alpha[0], cfg.alpha[1]), fill: Math.random() < cfg.fill, wob: RND(0, 6.28), H, cx0: W / 2, cy0: H / 2 };
      cfg.spawn(s, W, H, any);
      return s;
    }
    function size(force) {
      dpr = Math.min(window.devicePixelRatio || 1, FX[effect] && q < .7 ? 1 : 2);
      const r = local ? canvas.getBoundingClientRect() : { width: window.innerWidth, height: window.innerHeight };
      const nw = Math.max(1, Math.round(r.width)), nh = Math.max(1, Math.round(r.height));
      const changed = Math.abs(nw - W) > 40 || Math.abs(nh - H) > 40;
      W = nw; H = nh;
      canvas.width = W * dpr; canvas.height = H * dpr;
      if (!local) { canvas.style.width = W + 'px'; canvas.style.height = H + 'px'; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const want = Math.max(10, Math.min(cfg.max, Math.round(W * H / 100000 * cfg.density)));
      if (changed) shapes = []; // le varianti "orbitali" dipendono dal centro: si ridistribuiscono
      while (shapes.length < want) shapes.push(make(true));
      shapes.length = want;
      if (changed || force === true) initFx();
      else if (under && layerOn) placeUnder();
    }
    function frame(t) {
      if (!canvas.isConnected) { stop(); under?.remove(); return; }
      // canvas nascosto (es. prejoin chiuso): niente disegno, ricontrollo ogni tanto
      if (!canvas.getClientRects().length || canvas.closest('.hidden')) { if (under) under.style.display = 'none'; raf = 0; idle = setTimeout(() => { last = performance.now(); raf = requestAnimationFrame(frame); }, 1000); return; }
      raf = requestAnimationFrame(frame);
      if (under && layerOn && under.style.display === 'none') { placeUnder(); under.style.display = ''; }
      const cap = Math.min(cfg.fps || 60, (FX[effect] && FX[effect].fps) || 60); // gli effetti lenti girano a 30: metà lavoro, stessa morbidezza
      if (cap < 60 && t - last < 1000 / cap - 2) return;
      const interval = t - last, dt = Math.min(.08, interval / 1000 || 0); last = t;
      if (local) { const r = canvas.getBoundingClientRect(); if (Math.abs(r.width - W) > 2 || Math.abs(r.height - H) > 2) size(); }
      ctx.clearRect(0, 0, W, H);
      const light = document.documentElement.dataset.theme === 'light';
      const [r, g, b] = rgb;
      px += (mx - px) * Math.min(1, dt * 3); py += (my - py) * Math.min(1, dt * 3);
      if (effect === 'none') { cancelAnimationFrame(raf); raf = 0; return; } // niente da animare: il ciclo si ferma (lo riavvia setEffect)
      if (FX[effect]) {
        env.t = t; env.dt = dt; env.rgb = rgb; env.light = light; env.m = useMouse ? { x: px, y: py } : null;
        const t0 = performance.now();
        FX[effect].draw(ctx, st, env);
        govern(performance.now() - t0, interval);
        return;
      }
      for (let i = 0; i < shapes.length; i++) {
        const s = shapes[i];
        s.H = H;
        if (!cfg.move(s, t, dt, W, H)) { shapes[i] = make(false); continue; }
        s.rot += s.vr * dt;
        ctx.save();
        const depth = cfg.parallax ? cfg.parallax * (s.size / cfg.size[1]) : 0;
        ctx.translate(s.x - px * depth, s.y - py * depth); ctx.rotate(s.rot);
        const al = s.a * (light ? .7 : 1);
        if (s.fill) { ctx.fillStyle = `rgba(${r},${g},${b},${al})`; path(ctx, s); ctx.fill(); }
        else { ctx.strokeStyle = `rgba(${r},${g},${b},${Math.min(1, al * 1.7)})`; ctx.lineWidth = cfg.line || 1.5; path(ctx, s); ctx.stroke(); }
        ctx.restore();
      }
      if (cfg.glow) {
        const gx = W * cfg.glow[0], gy = H * cfg.glow[1];
        const gr = ctx.createRadialGradient(gx, gy, 0, gx, gy, Math.max(W, H) * .6);
        gr.addColorStop(0, `rgba(${r},${g},${b},${light ? .09 : .15})`); gr.addColorStop(1, `rgba(${r},${g},${b},0)`);
        ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
      }
    }
    function start() { if (!raf && !document.hidden) { clearTimeout(idle); last = performance.now(); raf = requestAnimationFrame(frame); } }
    function stop() { cancelAnimationFrame(raf); clearTimeout(idle); raf = 0; }
    const onVis = () => document.hidden ? stop() : start();
    const onTheme = () => { rgb = accentRgb(); };

    size();
    start();
    window.addEventListener('resize', size);
    document.addEventListener('visibilitychange', onVis);
    document.addEventListener('tdt:theme', onTheme);
    // 1.10.0: cambio effetto al volo (anteprima nelle Impostazioni)
    const setEffect = (e) => { effect = EFFECTS.some(x => x[0] === e) ? e : 'shapes'; size(true); ctx.clearRect(0, 0, W, H); start(); };
    if (FX[effect] && !Object.keys(st).length) initFx(); // canvas piccolissimi: size() non l'ha fatto
    canvas._tdShapes = { start, stop, setEffect, get effect() { return effect; }, refresh: () => { rgb = accentRgb(); size(); }, recolor: () => { rgb = accentRgb(); }, get rgb() { return rgb.slice(); }, get stats() { return { q, cost: +cost.toFixed(2), fps: gap ? Math.round(1000 / gap) : 0, dpr }; } };
    mounted.add(canvas);
    return canvas._tdShapes;
  }
  // l'accento cambia senza ricaricare (colore scelto nelle Impostazioni, tema chiaro/scuro): gli sfondi lo seguono subito
  let lastAccent = '';
  new MutationObserver(() => {
    const a = accentVal(); if (a === lastAccent) return; lastAccent = a;
    mounted.forEach(c => { if (c.isConnected) c._tdShapes.recolor(); else mounted.delete(c); });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
  /** Cambia l'effetto di tutti gli sfondi della pagina (non quelli con data-effect fisso). */
  function setEffect(e) { mounted.forEach(c => { if (!c.isConnected) { mounted.delete(c); return; } if (!c.dataset.effect) c._tdShapes.setEffect(e); }); }

  const boot = () => document.querySelectorAll('canvas.bg-shapes').forEach(c => mount(c));
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', boot) : boot();
  window.TdtShapes = { mount, setEffect, EFFECTS, variants: Object.keys(V) };
})();
