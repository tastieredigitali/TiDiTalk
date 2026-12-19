/* Local UI translation. No network translation service is used. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.I18n = factory(root.APP_TRANSLATIONS || {}, root);
})(typeof window !== 'undefined' ? window : globalThis, function (catalog, win) {
  'use strict';
  const languages = ['en', 'it', 'fr', 'de'];
  const normalize = value => String(value).replace(/\s+/g, ' ').trim();
  const escapeRE = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const detect = values => {
    for (const value of values || []) {
      const lang = String(value).toLowerCase().split(/[-_]/)[0];
      if (languages.includes(lang)) return lang;
    }
    return 'en';
  };
  let preference = 'auto';
  const storageKey = 'ui-language:' + (win?.document.documentElement.dataset.project || 'app');
  try { preference = win?.localStorage.getItem(storageKey) || 'auto'; } catch (_) {}
  if (!['auto', ...languages].includes(preference)) preference = 'auto';
  const browserLanguage = () => detect(win?.navigator.languages || [win?.navigator.language]);
  let locale = preference === 'auto' ? browserLanguage() : preference;
  const reverse = new Map();
  for (const [source, translations] of Object.entries(catalog)) {
    for (const text of Object.values(translations)) if (!reverse.has(text)) reverse.set(text,source);
  }
  const templates = Object.keys(catalog).filter(key => /\{\d+\}/.test(key)).map(key => {
    const ids = [...key.matchAll(/\{(\d+)\}/g)].map(m => m[1]);
    const expression = escapeRE(key).replace(/\\\{\d+\\\}/g, '(.+?)');
    return {key, ids, re: new RegExp('^' + expression + '$')};
  }).sort((a,b) => b.key.length-a.key.length);
  // Concatenated labels (e.g. counts followed by "sites") are translated at
  // boundaries only. URLs, input values and user-content regions are untouched.
  const boundaries = Object.keys(catalog).filter(key => !/[{}<>]/.test(key) && key.length > 2)
    .sort((a,b) => b.length-a.length);
  function translate(value, language=locale, depth=0) {
    if (typeof value !== 'string' || !languages.includes(language)) return value;
    const rawKey = normalize(value);
    const key = catalog[rawKey] ? rawKey : (reverse.get(rawKey) || rawKey);
    if (!key || /^(?:https?:\/\/|\w+@\S+\.)/.test(key)) return value;
    if (language === 'it') return key===rawKey ? value : value.replace(rawKey,key);
    let result = catalog[key]?.[language];
    if (result === undefined) {
      for (const item of templates) {
        const match = item.re.exec(key);
        if (!match) continue;
        const translation = catalog[item.key]?.[language];
        if (!translation) continue;
        result = translation.replace(/\{(\d+)\}/g, (all, id) => match[item.ids.indexOf(id)+1] ?? all);
        break;
      }
    }
    if (result === undefined && depth < 3) {
      // Numbers and punctuation around a standalone label.
      const decorated = key.match(/^([^\p{L}]*)(.+?)([^\p{L}]*)$/u);
      if (decorated && catalog[decorated[2]]?.[language])
        result = decorated[1] + catalog[decorated[2]][language] + decorated[3];
      if (result === undefined) for (const part of boundaries) {
        if (key.startsWith(part + ' ')) {
          result = catalog[part][language] + ' ' + translate(key.slice(part.length+1), language, depth+1); break;
        }
        if (key.endsWith(' ' + part)) {
          result = translate(key.slice(0,-part.length-1),language,depth+1) + ' ' + catalog[part][language]; break;
        }
      }
    }
    if (result === undefined) return value;
    return (value.match(/^\s*/)?.[0] || '') + result + (value.match(/\s*$/)?.[0] || '');
  }
  const api = {t:translate, detect, get locale(){return locale;}, get preference(){return preference;}, setLanguage};
  if (!win) return api;
  const document = win.document;
  const textState = new WeakMap(), attrState = new WeakMap();
  const attrs = ['title','placeholder','aria-label','alt','data-tip'];
  const skip = 'script,style,code,pre,textarea,[contenteditable], [translate="no"],[data-i18n-skip],#language-switcher,.chat-msg-text,.chat-msg-name,.chat-message-text,.chat-body,.msg-text,.msg-bubble,.msg-author,.avatar-name,.peer-name,.tile-name,.meeting-title,[data-user-name],#cdTitle,#roomIdDisplay,#pjRoomCode';
  function ignored(element) {
    if (!element || element.closest(skip)) return true;
    const binding = element.closest('[x-text]')?.getAttribute('x-text') || '';
    return !/['"]/.test(binding) && /(?:\.(?:name|title|url|email|username|full_name|gtin|description|notes|brand|site_name|ext_name|from|to|value)|^user_email$)/.test(binding);
  }
  function renderNode(node) {
    if (node.nodeType === 3) {
      if (ignored(node.parentElement)) return;
      const before = node.nodeValue;
      const state = textState.get(node);
      const source = state && before === state.rendered ? state.source : before;
      const login = source.trim() === 'Entra' && node.parentElement?.closest('.login,.login-shell,.auth-wrap');
      const rendered = login ? source.replace('Entra', {it:'Entra',en:'Sign in',fr:'Se connecter',de:'Anmelden'}[locale]) : translate(source);
      textState.set(node,{source,rendered});
      if (before !== rendered) node.nodeValue = rendered;
    } else if (node.nodeType === 1 && !ignored(node)) {
      const state = attrState.get(node) || {};
      for (const attr of attrs) if (node.hasAttribute(attr)) {
        const before = node.getAttribute(attr), old = state[attr];
        const source = old && before === old.rendered ? old.source : before;
        const rendered = translate(source);
        state[attr] = {source,rendered};
        if (rendered !== before) node.setAttribute(attr,rendered);
      }
      attrState.set(node,state);
    }
  }
  function render(tree=document.documentElement) {
    renderNode(tree);
    const walker = document.createTreeWalker(tree, 1|4, {acceptNode(node) {
      if (node.nodeType === 1 && ignored(node)) return 2;
      return 1;
    }});
    while (walker.nextNode()) renderNode(walker.currentNode);
  }
  let observer;
  function observe() { observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:attrs}); }
  function setLanguage(value) {
    if (!['auto', ...languages].includes(value)) return;
    preference = value;
    locale = value === 'auto' ? browserLanguage() : value;
    if (!win) return;
    try { win.localStorage.setItem(storageKey,value); } catch (_) {}
    document.documentElement.lang = locale;
    if (observer) observer.disconnect();
    render();
    const select = document.getElementById('language-select');
    if (select) { select.value=value; select.setAttribute('aria-label', {en:'Language',it:'Lingua',fr:'Langue',de:'Sprache'}[locale]); }
    if (observer) observe();
    win.dispatchEvent(new CustomEvent('languagechange',{detail:{language:locale,preference}}));
  }
  // Native dialogs do not create DOM nodes, so translate their message explicitly.
  for (const name of ['alert','confirm','prompt']) {
    const original=win[name].bind(win);
    win[name]=function(message,...args){ return original(translate(message),...args); };
  }
  document.documentElement.lang=locale;
  // Con il mouse si apre un menu fatto da noi al posto della tendina nativa del <select>
  // (su Windows esce grigia col bordo bianco, fuori tema). Il <select> resta: tastiera,
  // lettori di schermo e telefoni (lì il selettore nativo del sistema va benissimo).
  function customMenu(bar,label,select) {
    if (!win.matchMedia || !win.matchMedia('(pointer: fine)').matches) return;
    let menu=null;
    const codes={auto:'A',it:'IT',en:'EN',fr:'FR',de:'DE'};
    const onDown=e=>{ if(menu && !menu.contains(e.target) && !bar.contains(e.target)) close(false); };
    const onWin=e=>{ if(e.type==='scroll' && menu && menu.contains(e.target)) return; close(false); };
    function close(focus) {
      if(!menu) return;
      menu.remove(); menu=null; bar.classList.remove('is-open'); select.setAttribute('aria-expanded','false');
      document.removeEventListener('pointerdown',onDown,true); win.removeEventListener('resize',onWin); win.removeEventListener('scroll',onWin,true);
      if(focus) select.focus();
    }
    function pick(value) { close(true); if(value!==preference){ select.value=value; setLanguage(value); } }
    function open(byKeyboard) {
      if(menu) { close(true); return; }
      menu=document.createElement('div'); menu.className='language-switcher__menu'; menu.setAttribute('role','listbox'); menu.setAttribute('translate','no');
      menu.setAttribute('aria-label',select.getAttribute('aria-label')||'Language');
      for(const o of select.options) {
        const b=document.createElement('button'); b.type='button'; b.className='language-switcher__opt'; b.setAttribute('role','option');
        const on=o.value===preference; b.setAttribute('aria-selected',String(on)); if(on) b.classList.add('is-on');
        const code=document.createElement('span'); code.className='language-switcher__code'; code.textContent=codes[o.value]||o.value.toUpperCase();
        const name=document.createElement('span'); name.className='language-switcher__name'; name.textContent=o.textContent;
        const check=document.createElement('span'); check.className='language-switcher__check'; check.setAttribute('aria-hidden','true');
        b.append(code,name,check); b.addEventListener('click',()=>pick(o.value)); menu.append(b);
      }
      menu.addEventListener('keydown',e=>{
        const items=[...menu.querySelectorAll('.language-switcher__opt')];
        let i=items.indexOf(document.activeElement); if(i<0) i=Math.max(0,items.findIndex(b=>b.classList.contains('is-on')))-(e.key==='ArrowDown'?1:e.key==='ArrowUp'?-1:0);
        if(e.key==='ArrowDown'){ e.preventDefault(); items[(i+1)%items.length].focus(); }
        else if(e.key==='ArrowUp'){ e.preventDefault(); items[(i-1+items.length)%items.length].focus(); }
        else if(e.key==='Home'){ e.preventDefault(); items[0].focus(); }
        else if(e.key==='End'){ e.preventDefault(); items[items.length-1].focus(); }
        else if(e.key==='Escape'){ e.preventDefault(); close(true); }
        else if(e.key==='Tab') close(false);
      });
      document.body.append(menu);
      const r=bar.getBoundingClientRect();
      menu.style.minWidth=Math.round(r.width)+'px';
      const mw=menu.offsetWidth, mh=menu.offsetHeight, below=r.bottom+6+mh<=win.innerHeight-8;
      menu.style.top=Math.round(below ? r.bottom+6 : Math.max(8,r.top-6-mh))+'px';
      menu.style.left=Math.round(Math.max(8,Math.min(win.innerWidth-mw-8,r.right-mw)))+'px';
      if(!below) menu.classList.add('is-up');
      bar.classList.add('is-open'); select.setAttribute('aria-expanded','true');
      // da tastiera il fuoco va sulla lingua scelta; col mouse sul menu (frecce comunque attive, niente anello)
      if(byKeyboard) (menu.querySelector('.is-on')||menu.firstChild).focus(); else { menu.tabIndex=-1; menu.focus({preventScroll:true}); }
      document.addEventListener('pointerdown',onDown,true); win.addEventListener('resize',onWin); win.addEventListener('scroll',onWin,true);
    }
    select.setAttribute('aria-haspopup','listbox'); select.setAttribute('aria-expanded','false');
    select.addEventListener('mousedown',e=>{ if(e.button!==0) return; e.preventDefault(); select.focus(); open(false); });
    select.addEventListener('keydown',e=>{ if([' ','Enter','ArrowDown','ArrowUp','F4'].includes(e.key)){ e.preventDefault(); open(true); } });
    label.addEventListener('click',e=>{ e.preventDefault(); open(false); });
  }
  function boot() {
    const bar=document.createElement('div'); bar.id='language-switcher'; bar.setAttribute('translate','no');
    const label=document.createElement('label'); label.htmlFor='language-select'; label.className='language-switcher__icon'; label.textContent='🌐';
    const select=document.createElement('select'); select.id='language-select';
    for(const [value,text] of [['auto','Auto · Browser'],['it','Italiano'],['en','English'],['fr','Français'],['de','Deutsch']]) {
      const option=document.createElement('option'); option.value=value; option.textContent=text; select.append(option);
    }
    select.addEventListener('change',()=>setLanguage(select.value));
    bar.append(label,select);
    customMenu(bar,label,select);
    // Keep the language selector inside the real application navigation when available.
    // This avoids a detached strip above the UI in the room UI.
    const project=document.documentElement.dataset.project || '';
    let inlineHost=null;
    if(project==='panopticon-lite') inlineHost=document.querySelector('.topbar');
    // pagine dell'app: barra di navigazione; stanza: gruppo di pulsanti in alto a destra
    if(project==='videochat') inlineHost=document.querySelector('.app-nav') || document.querySelector('.room-header .header-right');
    if(inlineHost){
      bar.classList.add('language-switcher--inline');
      document.documentElement.classList.add('language-switcher-inline');
      // nella stanza va per ULTIMO, sulla stessa riga degli altri pulsanti
      if(project==='videochat' && !inlineHost.classList.contains('header-right')) inlineHost.prepend(bar);
      else inlineHost.append(bar);
    } else {
      document.documentElement.classList.remove('language-switcher-inline');
      document.body.append(bar);
    }
    observer=new MutationObserver(records=>{
      observer.disconnect();
      for(const record of records) {
        if(record.type==='childList') for(const node of record.addedNodes) render(node);
        else renderNode(record.target);
      }
      observe();
    });
    setLanguage(preference);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true}); else boot();
  win.addEventListener('languagechange',event=>{ if(!event.detail && preference==='auto')setLanguage('auto'); });
  return api;
});
