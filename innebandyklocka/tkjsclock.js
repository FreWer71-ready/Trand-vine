/* Innebandyklocka 1536x1024 — vanilla JS, ingen jQuery.

   Ansluter som "Floorball Display" (alias till hockeyströmmen, samma som
   tidigare klocka). Payloaden har hockeyns form och översätts av normalize().

   URL-parametrar (alla valfria):
     ?host=192.168.1.10  ?ws=9006  ?api=9007   timekeeperns adress/portar
     ?demo                                      statisk förhandsvisning utan server
     ?debug                                     visar anslutningsstatus nere till vänster */

(() => {
'use strict'; // IIFE: inga globala namn som kan krocka med iCasts egen sida

/* Sekretariatets dator — där iCast/timekeepern körs. Klockan ritas på
   skärmens dator, så "localhost" fungerar bara om båda är samma dator.
   Ange IP här, eller i adressen med ?host=192.168.x.x */
const TIMEKEEPER_HOST = 'localhost';

const q = new URLSearchParams(location.search);
const CFG = {
  host: q.get('host') || TIMEKEEPER_HOST,
  debug: q.has('debug'),
  ws: q.get('ws') || 9006,
  api: q.get('api') || 9007,
  clientId: 'Floorball Display',
  demo: q.has('demo'),
  staleMs: 5000, // utan data så här länge markeras klockan som frusen
};
const API = `http://${CFG.host}:${CFG.api}`;

/* ---------- DOM (cachas en gång) ---------- */
const $ = (s, r = document) => r.querySelector(s);
const board = $('#board');
const ui = {
  clock: $('.clock'),
  clockLabel: $('.clock-label'),
  periodNo: $('.period-no'),
  team: Object.fromEntries(
    ['home', 'away'].map((t) => {
      const el = $(`.${t}`);
      return [t, {
        logo: $('.logo', el),
        name: $('.name', el),
        score: $('.score', el),
        pens: [...el.querySelectorAll('.pen')],
      }];
    })
  ),
};

/* ---------- Skala scenen till fönstret (mobil → LED-panel) ---------- */
function scaleToWindow() {
  const s = Math.min(innerWidth / 1536, innerHeight / 1024);
  board.style.transform = `scale(${s})`;
}
addEventListener('resize', scaleToWindow);
scaleToWindow();

/* ---------- Anslutning ---------- */
let lastMsg = 0;
let wsUrl = '';
let msgs = 0;

let dbg = null;
if (CFG.debug) {
  dbg = document.createElement('div');
  dbg.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:9;font:14px monospace;color:#0f0;background:#000c;padding:2px 6px';
  document.body.appendChild(dbg);
}
function status(text) {
  console.info('[klocka]', wsUrl, text);
  if (dbg) dbg.textContent = `${wsUrl} · ${text} · ${msgs} medd.`;
}

function connect() {
  const params = new URLSearchParams({ clientId: CFG.clientId });
  wsUrl = `ws://${CFG.host}:${CFG.ws}?${params}`;
  let socket;
  try {
    socket = new WebSocket(wsUrl);
  } catch (err) {
    status(`ogiltig adress: ${err.message}`);
    setTimeout(connect, 5000);
    return;
  }

  socket.onopen = () => status('ansluten');
  socket.onmessage = (ev) => {
    try {
      const data = normalize(JSON.parse(ev.data));
      if (!isGameData(data)) return;
      lastMsg = Date.now();
      msgs += 1;
      setClass(board, 'stale', false);
      render(data);
      if (dbg) status('tar emot data');
    } catch (err) {
      console.error('Kunde inte tolka websocket-data', err);
    }
  };
  socket.onclose = () => { status('stängd, försöker igen'); setTimeout(connect, 1000); };
  socket.onerror = () => socket.close();
}

// Watchdog: bruten anslutning ska synas, inte lämna en frusen tid på tavlan.
function watchdog() {
  const stale = Date.now() - lastMsg > CFG.staleMs;
  setClass(board, 'stale', stale);
  if (stale) setText(ui.clock, '--:--');
}

function isGameData(d) {
  return !!d && typeof d === 'object' && typeof d.time === 'string' && 'score' in d;
}

/* HockeyGameData → platt form: goals→score, home/awayPenalties→penalties[],
   gameStatus→matchStatusLabel, penalty.number→playerNumber. Annan data
   (redan platt) passerar oförändrad. Tiden formateras i render(). */
function normalize(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  if (!('goals' in raw) && !('homePenalties' in raw)) return raw;
  const rows = (list, team) =>
    (Array.isArray(list) ? list : []).map((p) => ({
      ...p, team, playerNumber: p?.playerNumber ?? p?.number,
    }));
  return {
    ...raw,
    score: raw.score ?? { home: raw.goals?.home ?? 0, away: raw.goals?.away ?? 0 },
    matchStatusLabel: raw.matchStatusLabel ?? raw.gameStatus,
    penalties: raw.penalties ?? [...rows(raw.homePenalties, 'home'), ...rows(raw.awayPenalties, 'away')],
  };
}

/* ---------- Tid ---------- */
// "MM:SS.T" → "MM:SS" (tiondelar ryms inte). "HH:MM:SS" → "MM:SS" om timmar
// är 0, annars "H:MM:SS" (fit() krymper texten) — timmar kapas aldrig tyst.
function formatTime(t) {
  const s = String(t ?? '').trim();
  const hms = s.match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if (hms) return Number(hms[1]) === 0 ? `${hms[2]}:${hms[3]}` : `${Number(hms[1])}:${hms[2]}:${hms[3]}`;
  const tenths = s.match(/^(\d{1,2}:\d{2})[.,]\d+$/);
  return tenths ? tenths[1] : s;
}

// Utvisningstid: "01:32" → "1:32" (som i designen).
const formatPenaltyTime = (t) => formatTime(t).replace(/^0(\d:)/, '$1');

/* Serverns etikett visas i TID-raden; kända engelska värden översätts. */
const STATUS_SV = {
  COUNTDOWN: 'NEDRÄKNING',
  WARMUP: 'UPPVÄRMNING',
  'TIME OUT': 'TIMEOUT',
  TIMEOUT: 'TIMEOUT',
  HALFTIME: 'PAUS',
  INTERMISSION: 'PAUS',
};

/* ---------- Rendering ---------- */
function render(d) {
  const timeOnly = d.timeOnly === true;
  setClass(board, 'time-only', timeOnly);

  // Lokal tid visas som den är — ingen match-formatering.
  setText(ui.clock, timeOnly ? (d.time ?? '--:--') : formatTime(d.time), true);
  if (timeOnly) return;

  const label = String(d.matchStatusLabel ?? '').trim().toUpperCase();
  setText(ui.clockLabel, STATUS_SV[label] ?? (label || 'TID'), true);
  setText(ui.periodNo, d.period ?? 1);

  for (const t of ['home', 'away']) {
    const el = ui.team[t];
    setText(el.name, (d[`${t}TeamName`] ?? d[`${t}Team`] ?? (t === 'home' ? 'HEMMA' : 'BORTA')).toUpperCase(), true);
    setText(el.score, d.score?.[t] ?? 0);
    setLogo(el.logo, t, d[`${t}TeamId`]);
    renderPenalties(el.pens, d.penalties, t);
  }
}

// Tre platser per lag, i serverns ordning. Tomma platser visar streck.
function renderPenalties(rows, penalties, team) {
  const list = (Array.isArray(penalties) ? penalties : [])
    .filter((p) => p.team === team && !p.cardOnly);
  rows.forEach((row, i) => {
    const p = list[i];
    setClass(row, 'empty', !p);
    if (!p) return;
    setText($('.pen-no', row), `#${p.playerNumber ?? ''}`);
    setText($('.pen-time', row), formatPenaltyTime(p.time));
  });
}

/* Emblem via GetTeamLogo. <img> döljs tills den laddats och vid 404 (laget
   har ingen logga) — lagnamnet står ändå i klartext. */
function setLogo(img, team, teamId) {
  const url = CFG.demo
    ? `assets/demo-${team}.png`
    : teamId ? `${API}/GetTeamLogo?teamId=${encodeURIComponent(teamId)}` : '';
  if (img.dataset.src === url) return;
  img.dataset.src = url;
  img.hidden = true;
  if (url) img.src = url; else img.removeAttribute('src');
}
for (const t of Object.values(ui.team)) {
  t.logo.onload = () => { t.logo.hidden = false; };
  t.logo.onerror = () => { t.logo.hidden = true; };
}

/* ---------- Hjälpare ---------- */
// Skriver bara vid ändring (undviker blink vid ~5 uppdateringar/s).
// fit=true: krymper texten om den inte ryms i sin ruta (långa lagnamn m.m.).
const fitEls = new Set();

function setText(el, value, fit = false) {
  const str = String(value ?? '');
  if (fit) fitEls.add(el);
  if (el.textContent === str) return;
  el.textContent = str;
  if (fit) fitText(el);
}

// Mätning före typsnittsladdning ger fel mått (reservtypsnitt) → mät om när klart.
document.fonts?.addEventListener('loadingdone', () => fitEls.forEach(fitText));

function setClass(el, name, on) {
  if (el.classList.contains(name) !== !!on) el.classList.toggle(name, !!on);
}

function fitText(el) {
  el.style.fontSize = '';
  const over = el.scrollWidth - el.clientWidth;
  if (over > 0) {
    el.style.fontSize = `${parseFloat(getComputedStyle(el).fontSize) * el.clientWidth / el.scrollWidth}px`;
  }
}

/* ---------- Start ---------- */
if (CFG.demo) {
  render(normalize({
    time: '17:58', period: 1, gameStatus: '',
    goals: { home: 6, away: 4 },
    homeTeamName: 'Torshälla IBK', awayTeamName: 'Onyx IBF',
    homePenalties: [{ number: 4, time: '01:32' }], awayPenalties: [],
  }));
} else {
  connect();
  setInterval(watchdog, 1000);
  watchdog();
}
})();
