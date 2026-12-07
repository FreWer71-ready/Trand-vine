/* Innebandyklocka 1536x1024 — utbyte för tkjsclock.js / tkjsclock.css.

   Samma kontrakt som den fungerande klockan:
     - konfigvariablerna timekeeper_ip / timekeeper_ws_port / timekeeper_api_port
     - global wsinit() som ansluter som "Floorball Display" (alias till
       hockeyströmmen) — anropas den utifrån är det ofarligt, klockan startar
       ändå av sig själv och ansluter bara en gång
     - samma översättning av hockeyns payload (normalize)
   Skillnader: ingen jQuery behövs (men får gärna finnas på sidan), och
   klockan bygger sin egen markup om den inte finns — ingen särskild
   HTML-fil krävs, bara en sida som laddar den här filen och CSS:en.

   URL-parametrar (valfria):
     ?host=  ?ws=  ?api=   åsidosätter variablerna nedan
     ?demo                 statisk förhandsvisning utan server
     ?debug                visar anslutningsstatus nere till vänster */

const timekeeper_ip = 'localhost';
const timekeeper_ws_port = 9006;
const timekeeper_api_port = 9007;

const CLIENT_ID = 'Floorball Display';

(() => {
'use strict'; // IIFE: inga globala namn utom ovan och wsinit

const SCRIPT_BASE = document.currentScript?.src || '';
const q = new URLSearchParams(location.search);
const CFG = {
  host: q.get('host') || timekeeper_ip,
  ws: q.get('ws') || timekeeper_ws_port,
  api: q.get('api') || timekeeper_api_port,
  clientId: CLIENT_ID,
  demo: q.has('demo'),
  debug: q.has('debug'),
  staleMs: 5000, // utan data så här länge markeras klockan som frusen
};
const API = `http://${CFG.host}:${CFG.api}`;

/* Lag och loggor från Svensk Innebandy (stats.innebandy.se, säsong 2026/27,
   Division 2 Herr, serie 44201). Loggan ligger som assets/teams/<id>.png på
   en ljus platta så den syns mot den mörka tavlan. Ett lag kopplas ihop med
   sitt klartextnamn från timekeepern (gemener, utan accenter). Okända lag
   faller tillbaka på timekeeperns egen GetTeamLogo. Lägg till fler lag här. */
const TEAMS = [
  { id: 4133, name: 'IFK Gnesta', short: 'Gnesta' },
  { id: 4128, name: 'Katrineholms IBF', short: 'Katrin' },
  { id: 18551, name: 'Nykvarns IF U-lag', short: 'Nykvar' },
  { id: 4146, name: 'Onyx IBS', short: 'Onyx' },
  { id: 4138, name: 'Strängnäs IBK U', short: 'Sträng' },
  { id: 18552, name: 'Telge SIBK', short: 'Telge' },
  { id: 18553, name: 'Torshälla IBK', short: 'Torshä' }
];
const normName = (s) => String(s ?? '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const TEAM_BY_NAME = new Map(TEAMS.flatMap((t) => [[normName(t.name), t], [normName(t.short), t]]));
const findTeam = (name) => (name ? TEAM_BY_NAME.get(normName(name)) ?? null : null);

let board = null; // sätts i main() när DOM finns
let ui = null;
let ready = false;
let started = false;

/* ---------- Markup (byggs om den saknas) ---------- */
const MAX_PENALTIES = 2; // platser per lag (servern kapar också till 2 aktiva)
const pensHtml = () =>
  '<li class="pen empty"><b class="pen-no"></b><span class="pen-time"></span></li>'.repeat(MAX_PENALTIES);

const teamHtml = (cls) => `
  <section class="team ${cls}">
    <img class="logo" alt="" hidden>
    <h2 class="name"></h2>
    <div class="underline"></div>
    <div class="score">0</div>
    <div class="pen-title">UTVISNINGAR</div>
    <ul class="pens">${pensHtml()}</ul>
  </section>`;

function buildDom() {
  if (document.getElementById('board')) return;
  // Äldre klockas markup (samma klassnamn) ersätts av den nya designen.
  document.querySelectorAll('.scoreboard').forEach((e) => e.remove());
  document.body.insertAdjacentHTML('afterbegin', `
  <main class="scoreboard" id="board">
    <div class="sponsor sponsor-top"></div>
    <div class="sponsor sponsor-bottom"></div>
    ${teamHtml('home')}
    <section class="center">
      <div class="period">PERIOD</div>
      <div class="period-no">1</div>
      <div class="clock-box">
        <div class="clock-label">TID</div>
        <div class="clock">--:--</div>
      </div>
    </section>
    ${teamHtml('away')}
  </main>`);
}

/* ---------- DOM-hjälpare ---------- */
const $ = (s, r = document) => r.querySelector(s);

function scaleToWindow() {
  const s = Math.min(innerWidth / 1536, innerHeight / 1024);
  board.style.transform = `scale(${s})`;
}

/* ---------- Anslutning ---------- */
let lastMsg = 0;
let wsUrl = '';
let msgs = 0;
let dbg = null;

function status(text) {
  console.info('[klocka]', wsUrl, text);
  if (dbg) dbg.textContent = `${wsUrl} · ${text} · ${msgs} medd.`;
}

// Samma namn som tidigare klocka. Idempotent: flera anrop ger en anslutning.
window.wsinit = () => { if (ready) start(); };

function start() {
  if (started) return;
  started = true;
  connect();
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
// är 0, annars "H:MM:SS" (fitText krymper texten) — timmar kapas aldrig tyst.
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
    const given = d[`${t}TeamName`] ?? d[`${t}Team`];
    const known = findTeam(given);
    setText(el.name, String(known?.name ?? given ?? (t === 'home' ? 'HEMMA' : 'BORTA')).toUpperCase(), true);
    setText(el.score, d.score?.[t] ?? 0);
    setLogo(el.logo, known, d[`${t}TeamId`]);
    renderPenalties(el.pens, d.penalties, t);
  }
}

// Max två platser per lag, i serverns ordning. Tomma platser visar streck.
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

/* Emblem: först den lokala bilden (om laget finns i TEAMS), sedan timekeeperns
   GetTeamLogo. <img> döljs tills en källa laddats; saknas alla är den dold —
   lagnamnet står ändå i klartext. */
function setLogo(img, known, teamId) {
  const urls = [];
  if (known) urls.push(new URL(`assets/teams/${known.id}.png`, SCRIPT_BASE || location.href).href);
  if (teamId) urls.push(`${API}/GetTeamLogo?teamId=${encodeURIComponent(teamId)}`);
  const key = urls.join('|');
  if (img.dataset.key === key) return;
  img.dataset.key = key;
  img._urls = urls;
  img._i = -1;
  nextLogo(img);
}

function nextLogo(img) {
  img._i += 1;
  const url = img._urls[img._i];
  img.hidden = true;
  if (url) img.src = url; else img.removeAttribute('src');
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
function main() {
  buildDom();
  board = $('#board');
  ui = {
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
  for (const t of Object.values(ui.team)) {
    t.logo.onload = () => { t.logo.hidden = false; };
    t.logo.onerror = () => nextLogo(t.logo);
  }

  addEventListener('resize', scaleToWindow);
  scaleToWindow();

  if (CFG.debug) {
    dbg = document.createElement('div');
    dbg.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:9;font:14px monospace;color:#0f0;background:#000c;padding:2px 6px';
    document.body.appendChild(dbg);
  }

  ready = true;
  if (CFG.demo) {
    render(normalize({
      time: '17:58', period: 1, gameStatus: '',
      goals: { home: 6, away: 4 },
      homeTeamName: 'Torshälla IBK', awayTeamName: 'Onyx IBS',
      homePenalties: [{ number: 4, time: '01:32' }], awayPenalties: [],
    }));
  } else {
    start(); // startar av sig själv; ett senare wsinit() utifrån är då ofarligt
    setInterval(watchdog, 1000);
    watchdog();
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
else main();
})();
