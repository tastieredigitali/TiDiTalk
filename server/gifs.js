'use strict';
/* 1.10.0 — GIF (emoji animate Noto, scaricate in locale da setup-gifs.sh in
   public/assets/vendor/gifs/<codice>.json): il server accetta solo codici di
   animazioni che ci sono davvero sul disco. */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '../public/assets/vendor/gifs');
const RE = /^[0-9a-f]{2,6}(?:_[0-9a-f]{2,6}){0,9}$/;
const ok = new Map(); // codice → { yes, at } (il controllo sul disco si rifà ogni 10 minuti)

function valid(code) {
  const c = typeof code === 'string' ? code.trim().toLowerCase() : '';
  if (!RE.test(c)) return '';
  const hit = ok.get(c);
  if (hit && Date.now() - hit.at < 600000) return hit.yes ? c : '';
  const yes = fs.existsSync(path.join(DIR, c + '.json'));
  if (ok.size > 3000) ok.clear();
  ok.set(c, { yes, at: Date.now() });
  return yes ? c : '';
}

module.exports = { valid };
