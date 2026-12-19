// Runs on the purchase-history page. Walks pagination, loads each receipt in a
// hidden same-origin iframe (N in parallel), parses it and saves summary files.
const msg = m => new Promise(r => chrome.runtime.sendMessage(m, r));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HIST = `${location.origin}/mre/purchase-history?page=1`;
const CARD = 'a[href*="purchase-detail"]';
const SHEET_IMPORT_NOTE = 'import a file .csv into Google Sheets, use the built-in File > Import feature in your desktop browser';
const DEFAULT_CONC = 2;

const MON = {
  januar:1,februar:2,'märz':3,april:4,mai:5,juni:6,juli:7,august:8,september:9,oktober:10,november:11,dezember:12,
  sausis:1,sausio:1,vasaris:2,vasario:2,kovas:3,kovo:3,balandis:4,balandžio:4,gegužė:5,gegužės:5,birželis:6,birželio:6,liepa:7,liepos:7,rugpjūtis:8,rugpjūčio:8,rugsėjis:9,rugsėjo:9,spalis:10,spalio:10,lapkritis:11,lapkričio:11,gruodis:12,gruodžio:12,
  styczeń:1,stycznia:1,luty:2,lutego:2,marzec:3,marca:3,kwiecień:4,kwietnia:4,maj:5,maja:5,czerwiec:6,czerwca:6,lipiec:7,lipca:7,sierpień:8,sierpnia:8,wrzesień:9,września:9,październik:10,października:10,listopad:11,listopada:11,grudzień:12,grudnia:12
};

const EXTRA_MON = {
  january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,september:9,october:10,november:11,december:12,
  janvier:1,'février':2,fevrier:2,mars:3,avril:4,mai:5,juin:6,juillet:7,'août':8,aout:8,septembre:9,octobre:10,novembre:11,'décembre':12,decembre:12,
  enero:1,febrero:2,marzo:3,abril:4,mayo:5,junio:6,julio:7,agosto:8,septiembre:9,octubre:10,noviembre:11,diciembre:12,
  gennaio:1,febbraio:2,marzo:3,aprile:4,maggio:5,giugno:6,luglio:7,agosto:8,settembre:9,ottobre:10,novembre:11,dicembre:12,
  januari:1,februari:2,maart:3,april:4,mei:5,juni:6,juli:7,augustus:8,september:9,oktober:10,november:11,december:12
};

const DEFAULT_CURRENCY_BY_TLD = {
  pl: 'PLN',
  ch: 'CHF',
  cz: 'CZK',
  hu: 'HUF',
  ro: 'RON',
  bg: 'BGN',
  dk: 'DKK',
  se: 'SEK',
  uk: 'GBP',
};

function buildMonthMap() {
  const map = { ...MON, ...EXTRA_MON };
  const locales = [...new Set([
    document.documentElement.lang,
    ...(navigator.languages || []),
    'de', 'en', 'lt', 'pl', 'fr', 'es', 'it', 'pt', 'nl', 'cs', 'sk', 'hu', 'ro', 'sv', 'da', 'fi', 'el', 'bg'
  ].filter(Boolean))];
  for (const loc of locales) {
    for (const style of ['long', 'short']) {
      for (let m = 0; m < 12; m++) {
        try {
          const label = new Intl.DateTimeFormat(loc, { month: style })
            .format(new Date(2026, m, 15))
            .toLowerCase()
            .replace(/\.$/, '')
            .trim();
          if (label && !/^\d+$/.test(label) && !map[label]) map[label] = m + 1;
        } catch {}
      }
    }
  }
  return map;
}

const ALL_MON = buildMonthMap();

function parseGroupDate(rawText, fallbackYear, fallbackMonth) {
  const clean = String(rawText || '').toLowerCase().replace(/\u00a0/g, ' ').trim();
  const ym = clean.match(/\b((?:19|20)\d{2})\b/);
  const year = ym ? +ym[1] : fallbackYear;

  const tokens = clean
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/\bm\.?\b/g, ' ')
    .split(/[\s,·/\-–—]+/)
    .map(t => t.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);

  let month = fallbackMonth;
  for (const tok of tokens) {
    if (ALL_MON[tok]) { month = ALL_MON[tok]; break; }
    const hit = Object.keys(ALL_MON).find(k => k.length >= 4 && (tok.startsWith(k) || k.startsWith(tok)));
    if (hit) { month = ALL_MON[hit]; break; }
  }
  return { year, month };
}

function splitArticleName(rawName, fallbackArtId) {
  let s = String(rawName || '').replace(/\u00a0/g, ' ').trim();
  let artId = String(fallbackArtId || '').trim();

  const idMatch = s.match(/^(\d{5,8})\s+(.*)$/);
  if (idMatch) {
    if (!artId) artId = idMatch[1];
    s = idMatch[2].trim();
  }

  let badge = '';
  const badgeMatch = s.match(/^\(([^)]+)\)\s*(.*)$/);
  if (badgeMatch) {
    badge = badgeMatch[1].trim();
    s = badgeMatch[2].trim();
  }

  return { artId, badge, name: s };
}

function detectDomainAndCurrency(receipt = {}) {
  const domain = String(
    receipt.domain ||
    (typeof location !== 'undefined' ? location.hostname : '') ||
    ''
  ).trim();

  if (receipt.currency) {
    return { domain, currency: String(receipt.currency).trim() };
  }

  const tld = domain.split('.').pop()?.toLowerCase() || '';
  const currency = DEFAULT_CURRENCY_BY_TLD[tld] || 'EUR';
  return { domain, currency };
}

function detectCategory(cleanName) {
  const lower = String(cleanName || '').toLowerCase();
  if (/(pien|varšk|sūr|jogurt|sviest|kefyr|grietin)/.test(lower)) return 'Pieno produktai';
  if (/(duon|baton|bandel|pyrag|kruasan|kepin)/.test(lower)) return 'Kepiniai';
  if (/(višt|kiaul|jautien|mės|dešr|kump|filė)/.test(lower)) return 'Mėsa';
  if (/(obuol|banan|pomidor|agurk|bulv|mork|svogūn|vais|darž)/.test(lower)) return 'Vaisiai ir daržovės';
  if (/(vanden|sult|kol|alaus|vyn|kav|arbat|gėrim)/.test(lower)) return 'Gėrimai';
  if (/(popier|muil|skalb|valikl|kempin|maiš)/.test(lower)) return 'Namų apyvoka';
  return 'Kita';
}

function buildItemFeatures(item, receipt = {}) {
  const rawName = String(item?.name ?? '').replace(/\u00a0/g, ' ').trim();
  const { artId, badge, name } = splitArticleName(rawName, item?.art_id);

  const isPromoN = (badge.toUpperCase() === 'N' || /\(N\)/i.test(rawName)) ? 1 : 0;
  const itemClean = name.replace(/\s*\(N\)\s*/gi, ' ').replace(/\s{2,}/g, ' ').trim();

  const rawDate = String(receipt?.date ?? '').trim();
  const parsedDate = rawDate ? new Date(`${rawDate}T00:00:00`) : new Date(NaN);
  const validDate = !Number.isNaN(parsedDate.getTime());

  const year = validDate ? String(parsedDate.getFullYear()) : '';
  const month = validDate ? String(parsedDate.getMonth() + 1).padStart(2, '0') : '';
  const yearMonth = validDate ? `${year}-${month}` : '';
  const weekday = validDate
    ? parsedDate.toLocaleDateString('lt-LT', { weekday: 'short' })
    : '';

  const priceNum = num(item?.price);
  const discSum = Array.isArray(item?.discounts)
    ? item.discounts.reduce((acc, d) => acc + num(d?.amount), 0)
    : 0;
  const hasDiscountText = /(nuolaida|rabatt|discount|coupon|kupon|korting|remise|descuento|sconto|zniżka|zleva)/i.test(rawName);
  const isDiscount = (priceNum < 0 || discSum < 0 || hasDiscountText) ? 1 : 0;

  const category = detectCategory(itemClean);
  const { domain, currency } = detectDomainAndCurrency(receipt);

  return {
    artId,
    badge,
    itemClean,
    isPromoN,
    isDiscount,
    category,
    domain,
    currency,
    year,
    month,
    yearMonth,
    weekday,
  };
}

const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const eu = d => pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
const _numCache = new Map();
const num = s => {
  if (typeof s === 'number') return Number.isFinite(s) ? s : 0;
  if (s == null || s === '') return 0;
  const key = String(s);
  if (_numCache.has(key)) return _numCache.get(key);
  const cleaned = key
    .replace(/\u00a0/g, ' ')
    .replace(/[^\d,.-]/g, '')
    .replace(',', '.');
  const n = Number(cleaned);
  const out = Number.isFinite(n) ? n : 0;
  if (_numCache.size < 4096) _numCache.set(key, out);
  return out;
};
const fmtDec = n => num(n).toFixed(2).replace('.', ',');
const csvq = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
};

function getDefaultDates() {
  const now = new Date();
  const monthAgo = new Date(now.getFullYear(), now.getMonth() - 1, now.getDate());
  return { from: eu(monthAgo), to: eu(now) };
}

function normalizeDateRange(fromStr, toStr) {
  let from = parseEU(fromStr);
  let to = parseEU(toStr);
  if (from === null || to === null) return { error: true, from: null, to: null, swapped: false };
  let swapped = false;
  if (from && to && from > to) {
    [from, to] = [to, from];
    swapped = true;
  }
  return { error: false, from, to, swapped };
}

async function waitFor(root, sel, ms) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const e = root().querySelector(sel);
    if (e) return e;
    await sleep(250);
  }
  return null;
}

// "16.09.2026" / "16.9.26" -> "2026-09-16"
function parseEU(s) {
  s = String(s || '').trim();
  if (!s) return '';
  const m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/);
  if (!m) return null;
  const y = m[3].length === 2 ? '20' + m[3] : m[3];
  return y + '-' + pad(m[2]) + '-' + pad(m[1]);
}

// ---------- UI ----------
const CSS = `
#lx-fab{position:fixed;bottom:20px;right:20px;z-index:999999;width:62px;height:62px;border:0;padding:0;background:none;cursor:pointer;filter:drop-shadow(0 6px 16px rgba(0,32,80,.28));transition:transform .16s ease}
#lx-fab:hover{transform:translateY(-2px) scale(1.05)}
#lx-fab img{width:100%;height:100%;display:block}
#lx-fab span{position:absolute;top:-6px;right:-6px;background:#e60a14;color:#fff;font:700 11px/1 system-ui,sans-serif;padding:3px 7px;border-radius:999px;display:none;box-shadow:0 2px 6px rgba(0,0,0,.25)}

#lx{display:none;position:fixed;bottom:20px;right:20px;z-index:999999;width:412px;max-width:calc(100vw - 24px);max-height:calc(100vh - 32px);overflow-y:auto;background:#fff;color:#0f172a;font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;border-radius:16px;border:1px solid rgba(15,23,42,.08);box-shadow:0 18px 48px rgba(15,23,42,.22)}
#lx.open{display:block}

#lx h2{position:sticky;top:0;z-index:2;margin:0;padding:0 14px;height:64px;background:linear-gradient(135deg,#0050aa 0%,#00387a 100%);color:#fff;font-size:17px;font-weight:700;display:flex;align-items:center;gap:10px;cursor:grab;user-select:none;touch-action:none}
#lx h2.dragging{cursor:grabbing}
#lx h2 .mark{width:42px;height:42px;border-radius:8px;flex:0 0 auto;background:#fff;padding:3px;box-sizing:border-box;box-shadow:0 2px 8px rgba(0,0,0,.18)}
#lx h2 .ttl{display:flex;flex-direction:column;line-height:1.15;min-width:0}
#lx h2 small{font-size:11.5px;font-weight:400;opacity:.88;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lx h2 .x{margin-left:auto;width:32px;height:32px;border:1px solid rgba(255,255,255,.28);border-radius:9px;background:rgba(255,255,255,.14);color:#fff;font-size:18px;line-height:1;font-weight:700;cursor:pointer;display:grid;place-items:center;transition:background .15s ease}
#lx h2 .x:hover{background:rgba(255,255,255,.28)}

#lx .b{padding:14px 16px 16px;background:#fff}
#lx .date-wrap{position:relative}
#lx .row{display:flex;gap:10px;margin-bottom:12px;align-items:center}
#lx .row>div{flex:1;min-width:0}
#lx input{width:100%;box-sizing:border-box;font-size:14px;padding:8px 10px;border:1px solid #cbd5e1;border-radius:9px;background:#fff;color:#0f172a;transition:border-color .15s,box-shadow .15s}
#lx input:focus{outline:none;border-color:#0050aa;box-shadow:0 0 0 3px rgba(0,80,170,.14)}

#lx .pre-pop{display:none;position:absolute;top:calc(100% - 6px);left:0;width:256px;z-index:10;background:#fff;border:1px solid #cbd5e1;border-radius:10px;padding:6px;box-shadow:0 10px 24px rgba(15,23,42,.18);grid-template-columns:1fr 1fr;gap:6px}
#lx .pre-pop.open{display:grid}
#lx .pre-pop button{font-size:12px;font-weight:600;padding:6px 8px;border:1px solid #bfdbfe;background:#eff6ff;color:#0050aa;border-radius:8px;cursor:pointer;text-align:center;transition:all .15s ease}
#lx .pre-pop button:hover{background:#0050aa;border-color:#0050aa;color:#fff}

#lx .act{display:flex;gap:8px}
#lx .act button{flex:1 1 auto;white-space:nowrap;font-size:14px;font-weight:600;padding:9px 12px;border:0;border-radius:10px;cursor:pointer;transition:transform .12s ease,background .15s ease}
#lx .act button:active{transform:scale(.98)}
#lx #lx-start{background:#0050aa;color:#fff;box-shadow:0 4px 12px rgba(0,80,170,.24)}
#lx #lx-start:hover{background:#003f88}
#lx #lx-stop,#lx #lx-open{background:#f1f5f9;color:#1e293b;border:1px solid #e2e8f0}
#lx #lx-stop:hover,#lx #lx-open:hover{background:#e2e8f0}

#lx .bar{height:8px;background:#e2e8f0;border-radius:999px;margin:14px 0 10px;overflow:hidden}
#lx .bar div{height:100%;width:0;background:linear-gradient(90deg,#16a34a,#22c55e);border-radius:999px;transition:width .25s ease}

#lx .st{display:grid;gap:4px;font-size:13px;color:#334155;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:9px 11px}
#lx .st b{display:inline-block;min-width:74px;color:#0f172a}

#lx .done-note{display:none;margin-top:10px;padding:9px 11px;border-radius:10px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a;font-size:12.5px;line-height:1.4}
#lx .done-note.show{display:block}

#lx .log{margin-top:10px;height:146px;overflow:auto;background-color:#f8fafc;background-image:linear-gradient(rgba(248,250,252,.9),rgba(248,250,252,.9)),var(--lx-logo);background-repeat:no-repeat;background-position:center;background-size:210px;border:1px solid #e2e8f0;border-radius:10px;padding:8px 10px;font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#0f172a;white-space:pre-wrap}
#lx .err{color:#b91c1c;font-weight:600}
`;

let E = {};
function makeDraggable(panel, handle, key = 'lx-panel-pos') {
  if (!panel || !handle) return;

  let dragging = false;
  let startX = 0, startY = 0, startLeft = 0, startTop = 0;

  const clamp = (left, top) => {
    const pad = 8;
    const rect = panel.getBoundingClientRect();
    const w = rect.width || panel.offsetWidth || 400;
    const h = rect.height || panel.offsetHeight || 360;
    return {
      left: Math.min(Math.max(pad, left), Math.max(pad, window.innerWidth - w - pad)),
      top: Math.min(Math.max(pad, top), Math.max(pad, window.innerHeight - h - pad)),
    };
  };

  const applyPos = (left, top) => {
    const p = clamp(left, top);
    panel.style.position = 'fixed';
    panel.style.left = `${p.left}px`;
    panel.style.top = `${p.top}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    panel.style.transform = 'none';
  };

  const restore = () => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
        applyPos(saved.left, saved.top);
      }
    } catch (_) {}
  };

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, input, select, textarea, a')) return;
    dragging = true;
    handle.classList.add('dragging');
    handle.setPointerCapture?.(e.pointerId);
    const rect = panel.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    startLeft = rect.left;
    startTop = rect.top;
    applyPos(startLeft, startTop);
  });

  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    applyPos(startLeft + (e.clientX - startX), startTop + (e.clientY - startY));
  });

  const finish = (e) => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    if (handle.hasPointerCapture?.(e.pointerId)) {
      handle.releasePointerCapture(e.pointerId);
    }
    const rect = panel.getBoundingClientRect();
    try {
      sessionStorage.setItem(key, JSON.stringify({ left: Math.round(rect.left), top: Math.round(rect.top) }));
    } catch (_) {}
  };

  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);

  window.addEventListener('resize', () => {
    if (!panel.classList.contains('open')) return;
    const rect = panel.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    applyPos(rect.left, rect.top);
  });

  return { restore };
}

function ui() {
  if (!document.getElementById('lx-css')) {
    const st = document.createElement('style');
    st.id = 'lx-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  const b = document.createElement('div');
  b.id = 'lx';
  b.innerHTML = `<h2><img class="mark" id="lx-mark" alt=""><span class="ttl">Lidl receipts download<small>Summary CSV & JSON export</small></span><button class="x" id="lx-close" title="Minimize">–</button></h2><div class="b">
    <div class="date-wrap">
      <div class="row">
        <div><input id="lx-from" aria-label="From date" placeholder="empty = all"></div>
        <div><input id="lx-to" aria-label="To date" placeholder="empty = today"></div>
      </div>
      <div class="pre-pop" id="lx-presets">
        <button type="button" data-p="m0">This month</button>
        <button type="button" data-p="m1">Last month</button>
        <button type="button" data-p="d30">30 days</button>
        <button type="button" data-p="y0">This year</button>
        <button type="button" data-p="y1">Last year</button>
        <button type="button" data-p="all">All</button>
      </div>
    </div>
    <div class="act"><button id="lx-start">Start</button><button id="lx-stop">Stop</button><button id="lx-open">Open folder</button></div>
    <div class="bar"><div id="lx-bar"></div></div>
    <div class="st"><div><b>List</b> <span id="lx-list">–</span></div><div><b>Receipts</b> <span id="lx-prog">–</span></div><div><b>Folder</b> <span id="lx-dir">–</span></div></div>
    <div class="done-note" id="lx-done-note"></div>
    <div class="log" id="lx-log"></div></div>`;
  b.style.setProperty('--lx-logo', 'url("' + chrome.runtime.getURL('logo-watermark.svg') + '")');
  b.querySelector('#lx-mark').src = chrome.runtime.getURL('icon.svg');
  document.body.appendChild(b);
  const fab = document.createElement('button');
  fab.id = 'lx-fab';
  fab.title = 'Lidl receipts download – Export receipts';
  fab.innerHTML = '<img alt=""><span></span>';
  fab.querySelector('img').src = chrome.runtime.getURL('icon.svg');
  document.body.appendChild(fab);
  E.panel = b; E.fab = fab; E.badge = fab.querySelector('span');
  const drag = makeDraggable(b, b.querySelector('h2'));
  const toggle = open => {
    b.classList.toggle('open', open);
    fab.style.display = open ? 'none' : '';
    if (open) drag?.restore();
    try { sessionStorage.setItem('lx-open', open ? '1' : ''); } catch (e) {}
  };
  fab.onclick = () => toggle(true);
  b.querySelector('#lx-close').onclick = () => toggle(false);
  let wasOpen = '';
  try { wasOpen = sessionStorage.getItem('lx-open'); } catch (e) {}
  toggle(!!wasOpen);
  for (const id of ['from', 'to', 'start', 'stop', 'open', 'bar', 'list', 'prog', 'dir', 'log']) E[id] = b.querySelector('#lx-' + id);
  E.doneNote = b.querySelector('#lx-done-note');
  const defaults = getDefaultDates();
  E.from.value = defaults.from;
  E.to.value = defaults.to;

  const pop = b.querySelector('#lx-presets');
  const openPop = () => pop.classList.add('open');
  const closePop = () => pop.classList.remove('open');
  pop.querySelectorAll('button').forEach(x => {
    x.onclick = () => {
      preset(x.dataset.p);
      closePop();
    };
  });

  E.start.onclick = start;
  E.open.onclick = () => lastDl ? msg({ t: 'show', id: lastDl }) : log('Nothing saved yet', true);
  E.stop.onclick = () => { stopFlag = true; log('Stopped'); };
  for (const inp of [E.from, E.to]) {
    inp.addEventListener('focus', openPop);
    inp.addEventListener('click', openPop);
    inp.addEventListener('keydown', e => {
      if (e.key === 'Escape') closePop();
      if (e.key === 'Enter') { closePop(); start(); }
    });
  }
  b.addEventListener('pointerdown', e => {
    if (!e.target.closest('.date-wrap')) closePop();
  });
}

function preset(p) {
  const n = new Date(), y = n.getFullYear(), m = n.getMonth();
  const r = {
    m0: [new Date(y, m, 1), n],
    m1: [new Date(y, m - 1, 1), new Date(y, m, 0)],
    d30: [new Date(n - 30 * 864e5), n],
    y0: [new Date(y, 0, 1), n],
    y1: [new Date(y - 1, 0, 1), new Date(y - 1, 11, 31)],
    all: null,
  }[p];
  E.from.value = r ? eu(r[0]) : '';
  E.to.value = r ? eu(r[1]) : '';
}

function log(s, err) {
  console.log('[Lidl receipts download]', s);
  const d = document.createElement('div');
  if (err) d.className = 'err';
  d.textContent = new Date().toTimeString().slice(0, 8) + ' ' + s;
  E.log.appendChild(d);
  E.log.scrollTop = 1e9;
}

// ---------- state ----------
let stopFlag = false, running = false;
let S;
let lastDl = null;

function show() {
  E.list.textContent = S.listDone ? 'done · ' + S.found + ' receipts in range' : 'Page ' + S.page + ' · ' + S.found + ' found…';
  E.prog.textContent = S.done + ' / ' + S.found + ' saved · ' + S.active + ' loading' + (S.err ? ' · ' + S.err + ' errors' : '');
  E.bar.style.width = (S.found ? 100 * S.done / S.found : 0) + '%';
  E.badge.textContent = S.done + '/' + S.found;
  E.badge.style.display = running && S.found ? 'block' : 'none';
}

async function save(name, content, type, dataUrl) {
  const r = await msg({ t: 'save', folder: S.folder, name, content, type, dataUrl });
  if (r && r.ok) lastDl = r.id;
  if (!r || !r.ok) log('Save failed: ' + name + ' – ' + (r ? r.err : 'no background response'), true);
  return r && r.ok;
}

async function start() {
  if (running) return log('Already running');
  if (E.doneNote) {
    E.doneNote.classList.remove('show');
    E.doneNote.textContent = '';
  }
  const range = normalizeDateRange(E.from.value, E.to.value);
  if (range.error) return log('Invalid date, use DD.MM.YYYY', true);
  let { from, to } = range;
  if (range.swapped) {
    E.from.value = eu(new Date(`${from}T00:00:00`));
    E.to.value = eu(new Date(`${to}T00:00:00`));
    log('Swapped reversed date range');
  }
  const u = new URL(location.pathname.includes('purchase-history') ? location.href : HIST);
  if (location.href !== u.href || u.searchParams.get('page') !== '1') {
    sessionStorage.setItem('lx-auto', JSON.stringify({ from: E.from.value, to: E.to.value }));
    u.searchParams.set('page', '1');
    log('Jumping to page 1…');
    return (location.href = u.href);
  }
  const n = new Date();
  S = { folder: 'lidl-receipts-' + iso(n) + '_' + pad(n.getHours()) + pad(n.getMinutes()), queue: [], results: [], found: 0, done: 0, err: 0, active: 0, page: 1, listDone: false };
  running = true; stopFlag = false;
  E.dir.textContent = 'Downloads/' + S.folder;
  log('Start · range ' + (from || 'start') + ' to ' + (to || 'today') + ' · ' + DEFAULT_CONC + ' parallel');
  const workers = [...Array(DEFAULT_CONC)].map(() => worker());
  await collectList(from, to);
  await Promise.all(workers);
  if (S.results.length) {
    log('Writing summary files…');
    await writeSummary();
  }
  log(stopFlag ? 'Cancelled. ' + S.done + ' saved.' : 'Done. ' + S.done + ' saved, ' + S.err + ' errors.');
  if (!stopFlag && S.err === 0 && S.results.length) {
    log(SHEET_IMPORT_NOTE);
    if (E.doneNote) {
      E.doneNote.textContent = SHEET_IMPORT_NOTE;
      E.doneNote.classList.add('show');
    }
  }
  running = false;
  show();
}

function cardIds() {
  return [...document.querySelectorAll(CARD)].map(a => new URL(a.href).searchParams.get('t'));
}

async function collectList(from, to) {
  const seen = new Set();
  const n = new Date();
  let year = n.getFullYear(), month = n.getMonth() + 1;
  for (S.page = 1; !stopFlag; S.page++) {
    show();
    if (!(await waitFor(() => document, CARD, 15000))) { log('No receipts on page ' + S.page, true); break; }
    await sleep(200);
    const before = cardIds();
    let older = false, added = 0;
    for (const el of document.querySelectorAll('[data-testid="purchase-history-group-date"], ' + CARD)) {
      if (el.matches('[data-testid="purchase-history-group-date"]')) {
        ({ year, month } = parseGroupDate(el.textContent, year, month));
        continue;
      }
      const id = new URL(el.href).searchParams.get('t');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const q = t => (el.querySelector('[data-testid="' + t + '"]')?.textContent || '').replace(/\u00a0/g, ' ').trim();
      const dayMatch = q('purchase-history-row-date').match(/\b(\d{1,2})\b/);
      const date = dayMatch ? year + '-' + pad(month) + '-' + pad(dayMatch[1]) : '';
      if (to && date > to) continue;
      if (from && date && date < from) { older = true; break; }
      S.queue.push({ id, href: el.href, date, store: q('purchase-history-row-store'), amount: q('primary-amount') });
      S.found++; added++;
    }
    log('Page ' + S.page + ': ' + before.length + ' receipts, ' + added + ' in range');
    if (older) { log('Reached older than From date, stopping'); break; }
    const next = [...document.querySelectorAll('[data-testid="pagination"] button')].pop();
    if (!next || next.disabled || next.className.includes('cursor-not-allowed')) { log('Last page'); break; }
    await sleep(250);
    next.click();
    let changed = false;
    for (let i = 0; i < 80 && !changed; i++) {
      await sleep(250);
      const c = cardIds();
      changed = c.length > 0 && c[0] !== before[0];
    }
    if (!changed) { log('Next page did not load, stopping', true); break; }
  }
  S.listDone = true;
  show();
}

async function worker() {
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;left:-5000px;top:0;width:1100px;height:900px;border:0';
  document.body.appendChild(f);
  try {
    while (!stopFlag) {
      const it = S.queue.shift();
      if (!it) {
        if (S.listDone) break;
        await sleep(300);
        continue;
      }
      S.active++; show();
      let r = null;
      for (let tries = 0; tries < 2 && !r && !stopFlag; tries++) {
        const res = await loadInFrame(f, it, 60000);
        if (res && res.data) r = res;
        else log((res ? 'Error ' + res.error : 'Timeout') + ' · ' + it.date + ' ' + it.store + (tries ? '' : ', retry'), true);
      }
      S.active--;
      if (r) {
        const data = r.data;
        data.domain = location.hostname;
        data.store = it.store || data.store;
        data.date = data.date || it.date;
        if (!data.total) data.total = it.amount.replace(/(?:\s*(?:EUR|PLN|CHF|CZK|HUF|RON|BGN|DKK|SEK|GBP|€|\$|£|zł|kr|lei|Ft|Fr\.?))\s*$/i, '').trim();
        S.results.push(data);
        S.done++;
        log('✓ ' + data.date + ' ' + data.time + ' · ' + data.store + ' · ' + data.total + ' · ' + data.items.length + ' items');
      } else if (!stopFlag) {
        S.err++;
      }
      show();
      await sleep(120);
    }
  } finally {
    f.remove();
  }
}

function loadInFrame(f, it, ms) {
  return new Promise(res => {
    const done = v => { clearTimeout(tm); removeEventListener('message', on); res(v); };
    const on = e => { if (e.source === f.contentWindow && e.data && e.data.lx && e.data.id === it.id) done(e.data); };
    const tm = setTimeout(() => done(null), ms);
    addEventListener('message', on);
    f.src = it.href;
  });
}

async function writeSummary() {
  const rs = [...S.results].sort((a, b) =>
    String((b.date || '') + (b.time || '')).localeCompare(String((a.date || '') + (a.time || '')))
  );
  const rows = [[
    'art_id', 'badge', 'name', 'qty', 'unit_price', 'price', 'tax', 'discount', 'net_price', 'discount_names',
    'category', 'is_promo_n', 'is_discount', 'currency', 'domain',
    'receipt_total', 'payment', 'store', 'receipt_id', 'date', 'time', 'year', 'month', 'year_month', 'weekday'
  ]];
  for (const r of rs) {
    for (const i of (r.items || [])) {
      const f = buildItemFeatures(i, r);
      const disc = (i.discounts || []).reduce((s, d) => s + num(d.amount), 0);
      const net = num(i.price) + disc;
      rows.push([
        f.artId,
        f.badge,
        f.itemClean,
        i.qty,
        i.unit_price,
        i.price,
        i.tax,
        fmtDec(disc),
        fmtDec(net),
        (i.discounts || []).map(d => d.name).join(' | '),
        f.category,
        f.isPromoN,
        f.isDiscount,
        f.currency,
        f.domain,
        r.total,
        r.payment,
        r.store,
        r.id,
        r.date,
        r.time,
        f.year,
        f.month,
        f.yearMonth,
        f.weekday
      ]);
    }
  }
  await save('all-items.csv', '\uFEFF' + rows.map(r => r.map(csvq).join(';')).join('\n'), 'text/csv');
  await save('all-receipts.json', JSON.stringify(rs, null, 1), 'application/json');
}

// ---------- parsing ----------
function parse(pre, it, doc) {
  it.amount = it.amount || '';
  const lines = new Map();
  for (const s of pre.querySelectorAll('.purchase_list span[id]')) {
    if (!lines.has(s.id)) lines.set(s.id, []);
    lines.get(s.id).push(s);
  }
  const items = [];
  let cur = null;
  for (const sp of lines.values()) {
    const txt = sp.map(s => s.textContent).join('').replace(/\u00a0/g, ' ');
    const d = sp[0].dataset;
    const amt = (txt.match(/(-?\d+[.,]\d\d)\s*[A-Z]?\s*$/) || [])[1];
    if (sp[0].classList.contains('article')) {
      if (d.artDescription && txt.trim().startsWith(d.artDescription)) {
        const { artId, badge, name } = splitArticleName(d.artDescription, d.artId);
        cur = { art_id: artId, badge, name, qty: d.artQuantity || '1', unit_price: d.unitPrice, tax: d.taxType, price: amt, discounts: [] };
        items.push(cur);
      } else if (cur && !d.artQuantity) {
        const m = txt.match(/^\s*(\d+)\s*(Stk\.?)?\s*x/);
        if (m) cur.qty = m[1];
      }
    } else if (cur && amt && amt.startsWith('-')) {
      cur.discounts.push({ name: txt.replace(amt, '').trim(), amount: amt });
    }
  }
  const text = pre.textContent;
  const isoMatch = text.match(/\b((?:19|20)\d{2}-\d{2}-\d{2})[T\s]+(\d{2}:\d{2})(?::\d{2})?\b/);
  const dataMatch = text.match(/\b(?:DATA|DATE|DATUM|FECHA|DATA)[:\s]*(\d{2})[./-](\d{2})[./-](\d{2,4})\b/i);
  const euDateTime = text.match(/\b(\d{2})\.(\d{2})\.(\d{2,4})\s+(\d{2}:\d{2})(?::\d{2})?\b/);
  const slashDateTime = text.match(/\b(\d{2})\/(\d{2})\/(\d{2,4})\s+(\d{2}:\d{2})(?::\d{2})?\b/);
  const timeMatch = text.match(/(?:LAIKAS|TIME|UHR|CZAS|HEURE|HORA|ORA|TIJD)[:\s]*(\d{2}:\d{2}(?::\d{2})?)/i);
  const normYear = y => (String(y).length === 2 ? '20' + y : y);
  const parsedDate = isoMatch
    ? isoMatch[1]
    : euDateTime
      ? `${normYear(euDateTime[3])}-${euDateTime[2]}-${euDateTime[1]}`
      : slashDateTime
        ? `${normYear(slashDateTime[3])}-${slashDateTime[2]}-${slashDateTime[1]}`
        : dataMatch
          ? `${normYear(dataMatch[3])}-${dataMatch[2]}-${dataMatch[1]}`
          : it.date;
  const time =
    (isoMatch && isoMatch[2]) ||
    (euDateTime && euDateTime[4]) ||
    (slashDateTime && slashDateTime[4]) ||
    (timeMatch ? timeMatch[1].slice(0, 5) : '');
  const vat = {};
  for (const s of pre.querySelectorAll('.vat_info span[data-tax-type]')) {
    const d = s.dataset;
    vat[d.taxType] = { type: d.taxType, percent: d.taxPercentage, gross: d.taxBaseAmount, tax: d.taxAmount };
  }
  const { domain, currency } = detectDomainAndCurrency(it);
  return {
    id: it.id,
    date: parsedDate,
    time,
    store: it.store,
    domain,
    currency,
    total: (text.match(/(?:Zu zahlen|TOTAL|SUMA|SUMME|MONTANT|IMPORTO|TOTAAL|TO PAY|BEDRAG)\s*[:\s]*(-?\d+[.,]\d\d)/i) || [])[1]
      || it.amount.replace(/(?:\s*(?:EUR|PLN|CHF|CZK|HUF|RON|BGN|DKK|SEK|GBP|€|\$|£|zł|kr|lei|Ft|Fr\.?))\s*$/i, '').trim(),
    payment: pre.querySelector('[data-tender-description]')?.dataset.tenderDescription || '',
    items,
    vat: Object.values(vat),
    coupons: [...doc.querySelectorAll('[data-testid="coupons"] [class*="_item_"]')].map(e => e.textContent.replace(/\s+/g, ' ').trim()),
    text,
  };
}

// ---------- frame mode: parse receipt and report to parent ----------
async function frameWorker() {
  const id = new URLSearchParams(location.search).get('t');
  const reply = o => parent.postMessage({ lx: true, id, ...o }, location.origin);
  try {
    const pre = await waitFor(() => document, '[data-testid="ticket-' + id + '"] pre', 40000);
    if (!pre) return reply({ error: 'Receipt did not load' });
    await sleep(150);
    const data = parse(pre, { id, date: '', store: '', amount: '' }, document);
    data.store = document.querySelector('[data-testid="store"] [class*="_title_"]')?.textContent.trim() || '';
    reply({ data });
  } catch (e) {
    reply({ error: String(e && e.message || e) });
  }
}

if (window.top !== window) {
  if (location.pathname.includes('purchase-detail')) frameWorker();
} else {
  ui();
  const a = sessionStorage.getItem('lx-auto');
  if (a) {
    sessionStorage.removeItem('lx-auto');
    try {
      const o = JSON.parse(a);
      E.fab.click();
      if (typeof o.from === 'string') E.from.value = o.from;
      if (typeof o.to === 'string') E.to.value = o.to;
      start();
    } catch (_) {}
  }
}