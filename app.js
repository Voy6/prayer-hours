const BASELINE_GOAL_HOURS = 400;
const MAX_GOAL_HOURS = 100000;
const GOAL_KEY = 'prayerTrackerGoalHours';
let goalHours = BASELINE_GOAL_HOURS;
const DAILY_GOAL_KEY = 'prayerTrackerDailyGoalHours';
const STRETCH_HOURS = 3;
let dailyGoalHours = 1;
const STORAGE_KEY = 'prayerTrackerEntries';
const TIMER_KEY = 'prayerTrackerActiveTimer';
const DRAFT_KEY = 'prayerTrackerDraft';
const SOUND_KEY = 'prayerTrackerSound';
const BELL_KEY = 'prayerTrackerBell';
const YEAR_GOALS_KEY = 'prayerTrackerYearGoals';   // { '2026': 400, ... }
const WELCOMED_KEY = 'prayerTrackerYearWelcomed';
const LAST_BACKUP_KEY = 'prayerTrackerLastBackup';
let entries = [];
let timerInterval = null;
let timerSeconds = 0;
let timerStartedAt = null;     // Date.now() when the current running segment began
let timerAccumulated = 0;      // seconds banked from earlier segments (pause/resume)
let timerRunning = false;
let timerBegan = null;         // when this session was first started, to spot one that crosses midnight

const $ = id => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
};
const WEEKDAY_SHORT = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const WEEKDAY_FULL = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const STATUS = { ongoing: 'Ongoing', requests: 'Requests', answered: 'Answered', unanswered: 'Unanswered' };

function pad(n) { return String(n).padStart(2, '0'); }
function formatHMS(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return pad(h) + ':' + pad(m) + ':' + pad(sec);
}
function formatHM(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h + 'h ' + m + 'm';
}
function formatLeft(s) { return formatHM(Math.ceil(s / 60) * 60); }
function formatDur(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  let out = [];
  if (h) out.push(h + 'h');
  if (m || h) out.push(m + 'm');
  out.push(sec + 's');
  return out.join(' ');
}
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  // Quotes must be escaped too, because this text is also placed inside value="..."
  return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function startOfWeek(d) {
  // Week starts Monday.
  const day = d.getDay(); // 0 = Sun ... 6 = Sat
  const diff = (day === 0 ? -6 : 1 - day);
  const monday = new Date(d);
  monday.setDate(d.getDate() + diff);
  monday.setHours(0, 0, 0, 0);
  return monday;
}
function toDateKey(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function getMissedDates(start, end, prayedKeys) {
  const missed = [];
  const cur = new Date(start);
  cur.setHours(0, 0, 0, 0);
  const last = new Date(end);
  last.setHours(0, 0, 0, 0);
  while (cur <= last) {
    if (!prayedKeys.has(toDateKey(cur))) {
      missed.push(new Date(cur));
    }
    cur.setDate(cur.getDate() + 1);
  }
  return missed;
}
function laterDate(a, b) { return (b && b > a) ? b : a; }
function endOfMissedRange(end) {
  const yesterday = new Date();
  yesterday.setHours(0, 0, 0, 0);
  yesterday.setDate(yesterday.getDate() - 1);
  return end < yesterday ? end : yesterday;
}
function countDays(start, end) {
  return Math.max(Math.round((end - start) / 86400000) + 1, 0);
}
function formatMissedDates(missed) {
  return missed.map(d => WEEKDAY_SHORT[d.getDay()] + ' ' + (d.getMonth() + 1) + '/' + d.getDate()).join(', ');
}
function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}
function buildMonthHistory(list) {
  const byMonth = {};
  list.forEach(e => {
    if (!e.date) return;
    const d = parseLocalDate(e.date);
    const key = d.getFullYear() + '-' + d.getMonth();
    if (!byMonth[key]) {
      byMonth[key] = { year: d.getFullYear(), month: d.getMonth(), seconds: 0, days: new Set() };
    }
    byMonth[key].seconds += e.seconds;
    byMonth[key].days.add(e.date);
  });
  return Object.values(byMonth).sort((a, b) => (b.year - a.year) || (b.month - a.month));
}
function getTrackingStartDate() {
  let earliest = null;
  entries.forEach(e => {
    if (!e.date) return;
    const d = parseLocalDate(e.date);
    if (!earliest || d < earliest) earliest = d;
  });
  return earliest;
}
function buildWeekHistory(list) {
  const byWeek = {};
  list.forEach(e => {
    if (!e.date) return;
    const d = parseLocalDate(e.date);
    const monday = startOfWeek(d);
    const key = monday.getFullYear() + '-' + monday.getMonth() + '-' + monday.getDate();
    if (!byWeek[key]) {
      byWeek[key] = { monday, seconds: 0, days: new Set() };
    }
    byWeek[key].seconds += e.seconds;
    byWeek[key].days.add(e.date);
  });
  return Object.values(byWeek).sort((a, b) => b.monday - a.monday);
}
function getTodaySeconds() {
  const todayKey = toDateKey(new Date());
  let total = entries.reduce((sum, e) => (e.date === todayKey ? sum + e.seconds : sum), 0);
  if (timerSeconds > 0) total += timerSeconds;
  return total;
}
function computeStreaks(list) {
  const byDay = {};
  (list || entries).forEach(e => { if (e.date) byDay[e.date] = (byDay[e.date] || 0) + e.seconds; });
  const now = new Date();
  const todayKey = toDateKey(now);
  if (!list) byDay[todayKey] = getTodaySeconds();
  const isOk = key => (byDay[key] || 0) >= 3600;

  let cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!isOk(toDateKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let current = 0;
  while (isOk(toDateKey(cursor))) {
    current++;
    cursor.setDate(cursor.getDate() - 1);
  }

  const okDays = Object.keys(byDay).filter(isOk).sort();
  let best = 0, run = 0, prev = null;
  okDays.forEach(key => {
    const d = parseLocalDate(key);
    run = (prev && Math.round((d - prev) / 86400000) === 1) ? run + 1 : 1;
    if (run > best) best = run;
    prev = d;
  });
  return { current: current, best: Math.max(best, current) };
}
function normalizeEntry(e) {
  if (!e || typeof e !== 'object' || e.id === undefined || e.id === null || e.id === '') return null;
  const date = String(e.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || toDateKey(parseLocalDate(date)) !== date) return null;
  const seconds = Number(e.seconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const text = v => (v === undefined || v === null) ? '' : String(v);
  return {
    ...e,
    id: String(e.id).replace(/[^A-Za-z0-9_-]/g, '_'),
    date: date,
    seconds: seconds,
    prayed: text(e.prayed),
    revealed: text(e.revealed),
    learned: text(e.learned),
    questions: text(e.questions),
    scripture: text(e.scripture),
    status: ['requests', 'ongoing', 'answered', 'unanswered'].includes(e.status) ? e.status : 'ongoing'
  };
}
function loadEntries() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    const stored = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(stored)) throw new Error('Unexpected data');
    entries = stored.map(normalizeEntry).filter(Boolean);
    if (entries.length === stored.length) return;
  } catch (err) {
    entries = [];
  }
  // Something was unreadable: keep the original text so the next save cannot destroy it
  try { if (raw) localStorage.setItem(STORAGE_KEY + '_unreadable', raw); } catch (err) { /* ignore */ }
}
function persistEntries() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    return true;
  } catch (err) {
    showToast('Could not save: storage may be full');
    return false;
  }
}
function isValidGoal(n) {
  return Number.isFinite(n) && Number.isInteger(n) && n >= BASELINE_GOAL_HOURS && n <= MAX_GOAL_HOURS;
}
function loadGoal() {
  yearGoals = {};
  let stored = null;
  try { stored = JSON.parse(store.get(YEAR_GOALS_KEY)); } catch (err) { /* ignore */ }
  if (stored && typeof stored === 'object') mergeYearGoals(stored);
  else {
    // Before yearly goals there was a single goal, and it belonged to 2026
    const old = Number(store.get(GOAL_KEY));
    if (isValidGoal(old)) yearGoals[2026] = old;
  }
  goalHours = goalFor(thisYear());
}
function mergeYearGoals(from) {
  Object.keys(from).forEach(y => {
    const n = Number(from[y]);
    if (/^\d{4}$/.test(y) && isValidGoal(n) && n > (yearGoals[y] || 0)) yearGoals[y] = n;
  });
}
function persistGoal() {
  yearGoals[thisYear()] = goalHours;
  saveYearGoals();
}
function saveYearGoals() {
  if (!store.set(YEAR_GOALS_KEY, JSON.stringify(yearGoals))) showToast('Could not save the goal: storage may be full');
}
function loadDailyGoal() {
  try {
    const n = Number(localStorage.getItem(DAILY_GOAL_KEY));
    dailyGoalHours = (n === 1 || n === 2) ? n : 1;
  } catch (err) {
    dailyGoalHours = 1;
  }
}
function persistDailyGoal() {
  try {
    localStorage.setItem(DAILY_GOAL_KEY, String(dailyGoalHours));
  } catch (err) {
    showToast('Could not save daily goal: storage may be full');
  }
}
function saveTimerState() {
  try {
    if (timerRunning || timerAccumulated > 0) {
      localStorage.setItem(TIMER_KEY, JSON.stringify({
        running: timerRunning,
        startedAt: timerStartedAt,
        accumulated: timerAccumulated,
        began: timerBegan
      }));
    } else {
      localStorage.removeItem(TIMER_KEY);
    }
  } catch (err) { /* ignore */ }
}
function buildBackupJson() {
  return JSON.stringify({
    exportedAt: new Date().toISOString(),
    goalHours: goalHours,
    yearGoals: yearGoals,
    dailyGoalHours: dailyGoalHours,
    entries: entries
  });
}
function legacyCopy(json) {
  // Fallback: hidden textarea + execCommand, reliable on older Safari
  const ta = document.createElement('textarea');
  ta.value = json;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
  (document.querySelector('dialog[open]') || document.body).appendChild(ta);
  ta.focus();
  ta.setSelectionRange(0, ta.value.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) {}
  ta.remove();
  if (ok) {
    backupDone('Backup copied. Paste it into Notes to keep it safe.');
  } else {
    showToast('Copy failed. Try tapping the button again');
  }
}

function niceDate(key) {
  const d = parseLocalDate(key);
  const year = d.getFullYear() === new Date().getFullYear() ? '' : ', ' + d.getFullYear();
  return WEEKDAY_SHORT[d.getDay()] + ', ' + MONTH_NAMES[d.getMonth()].slice(0, 3) + ' ' + d.getDate() + year;
}
function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
function hoursWord(n) { return plural(n, 'hour'); }
// ---------- Years ----------
// Each calendar year has its own total, goal and forest. Entries are never moved:
// the date on an entry decides which year it counts towards.
let yearGoals = {};
let viewYear = new Date().getFullYear();   // the year shown on the Journey page
let sceneYear = null;                      // a finished year whose forest is on show, or null for this year
function thisYear() { return new Date().getFullYear(); }
function entriesIn(year) { const y = String(year); return entries.filter(e => e.date.slice(0, 4) === y); }
function totalLogged(year) { return entriesIn(year || thisYear()).reduce((sum, e) => sum + e.seconds, 0); }
// A year without its own goal keeps the goal of the year before it
function goalFor(year) {
  const set = Object.keys(yearGoals).map(Number).filter(y => y <= year).sort((a, b) => b - a);
  return set.length ? yearGoals[set[0]] : BASELINE_GOAL_HOURS;
}
function secondsByDay() {
  const map = {};
  entries.forEach(e => { map[e.date] = (map[e.date] || 0) + e.seconds; });
  return map;
}
function hmHtml(s) {
  return Math.floor(s / 3600) + '<small>h</small>' + Math.floor((s % 3600) / 60) + '<small>m</small>';
}

// ---------- Sheets, dialogs, messages ----------
function openSheet(id) {
  const d = $(id);
  if (d.open) return;
  if (d.showModal) d.showModal(); else d.setAttribute('open', '');
}
function closeSheet(id) {
  const d = $(id);
  if (d.close) { if (d.open) d.close(); } else d.removeAttribute('open');
}
function showConfirm(message, okLabel, onConfirm) {
  $('confirm-message').textContent = message;
  $('confirm-ok-btn').textContent = okLabel;
  $('confirm-ok-btn').onclick = () => { closeSheet('confirm'); onConfirm(); };
  $('confirm-cancel-btn').onclick = () => closeSheet('confirm');
  openSheet('confirm');
}
let toastTimer = null;
function showToast(msg, ms) {
  const t = $('toast');
  // An open dialog covers the rest of the page, so the message has to live inside it
  const open = document.querySelectorAll('dialog[open]');
  (open.length ? open[open.length - 1] : document.body).appendChild(t);
  t.textContent = msg;
  void t.offsetWidth;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms || 2600);
}

// ---------- The landscape ----------
// The sky follows today's prayer: night at 0h, first light at 1h, dawn at 2h, sunrise at 3h.
// The forest follows the whole journey: one tree for every 10 hours logged.
const SKIES = {
  dark: {
    sky: [['#040a10','#0a1a20','#143029'], ['#0a1624','#1d3543','#6d5a4b'], ['#12253c','#3d4557','#a8704a'], ['#1b3a53','#5f5964','#c9854c']],
    hills: [['#10271f','#0a1a14','#050d0a'], ['#1c332f','#0d211a','#060f0c'], ['#34453d','#132a20','#07130e'], ['#4d5c47','#1b3827','#0a1a12']]
  },
  light: {
    sky: [['#9fbcc9','#c9dad8','#e6ebdf'], ['#a3c5d6','#dbe4d8','#f3e6c8'], ['#9cc7e0','#e8e7d0','#fadba4'], ['#8fc3e6','#e3ebdc','#ffdf98']],
    hills: [['#93b0a2','#5d8672','#2c5745'], ['#9ab8a4','#628d74','#2d5b46'], ['#a9c0a0','#699576','#2f6048'], ['#b8c99c','#719d76','#31664a']]
  }
};
function mix(a, b, t) {
  const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
  const ch = s => Math.round(((x >> s) & 255) + (((y >> s) & 255) - ((x >> s) & 255)) * t);
  return 'rgb(' + ch(16) + ',' + ch(8) + ',' + ch(0) + ')';
}
function seeded(n) { const v = Math.sin(n * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); }
let sceneW = 0, sceneH = 0, dawn = 0, dawnFrame = null, treesDrawn = -1;

function ridgeY(r, x) {
  const u = x / Math.max(sceneW, 700), base = [0.70, 0.785, 0.885][r], amp = [0.042, 0.032, 0.022][r];
  return sceneH * (base + amp * (Math.sin(u * 5.2 + r * 2.4 + 0.6) * 0.65 + Math.sin(u * 12.7 + r * 4.1) * 0.35));
}
function hillPath(r) {
  let d = 'M0 ' + sceneH;
  for (let x = 0; x <= sceneW + 12; x += 12) d += 'L' + x + ' ' + ridgeY(r, x).toFixed(1);
  return d + 'L' + (sceneW + 12) + ' ' + sceneH + 'Z';
}
function treePath(x, y, h, n) {
  const w = h * (0.19 + seeded(n + 50) * 0.06), tiers = 5, left = [], right = [];
  for (let i = 1; i <= tiers; i++) {
    const ty = y - h + (h * 0.93) * (i / tiers), tw = w * Math.pow(i / tiers, 0.85);
    left.push('L' + (x - tw).toFixed(1) + ' ' + ty.toFixed(1) + 'L' + (x - tw * 0.52).toFixed(1) + ' ' + (ty - h * 0.035).toFixed(1));
    right.unshift('L' + (x + tw * 0.52).toFixed(1) + ' ' + (ty - h * 0.035).toFixed(1) + 'L' + (x + tw).toFixed(1) + ' ' + ty.toFixed(1));
  }
  const s = h * 0.022;
  return 'M' + x.toFixed(1) + ' ' + (y - h).toFixed(1) + left.join('') + 'L' + (x - s).toFixed(1) + ' ' + (y - h * 0.09).toFixed(1) +
    'V' + (y + 3).toFixed(1) + 'H' + (x + s).toFixed(1) + 'V' + (y - h * 0.09).toFixed(1) + right.join('') + 'Z';
}
function hoursPerTree(year) { const g = goalFor(year || thisYear()); return g <= 1000 ? 10 : Math.ceil(g / 1000) * 10; }
function treeCount(seconds, year) { return Math.floor(seconds / 3600 / hoursPerTree(year)); }

function buildScene(grownFrom) {
  const box = $('scene');
  sceneW = box.clientWidth; sceneH = box.clientHeight;
  const total = totalLogged(sceneYear), count = treeCount(total, sceneYear);
  const part = (total / 3600 / hoursPerTree(sceneYear)) % 1;
  const stars = [[], [], []];
  const nStars = Math.min(Math.round(sceneW * sceneH / 3600), 260);
  for (let i = 0; i < nStars; i++) {
    const y = Math.pow(seeded(i + 900), 1.25) * sceneH * 0.68;
    stars[i % 3].push('<circle cx="' + (seeded(i + 300) * sceneW).toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + (0.4 + Math.pow(seeded(i + 1500), 4) * 1.3).toFixed(2) + '"/>');
  }
  const layers = ['', '', ''];
  const shown = Math.min(count, 150);
  for (let n = 0; n <= shown; n++) {
    const sapling = n === shown;
    const r = [2, 1, 0, 1, 2, 0, 1][n % 7];
    const x = ((0.13 + n * 0.61803399) % 1) * sceneW;
    const full = Math.min(sceneH * [0.055, 0.085, 0.125][r], 125) * (0.72 + seeded(n) * 0.5);
    const h = sapling ? Math.max(full * (0.16 + part * 0.7), 9) : full;
    layers[r] += '<path class="tree' + (grownFrom !== undefined && n >= grownFrom && !sapling ? ' new' : '') + '" d="' + treePath(x, ridgeY(r, x) + 2, h, n) + '"/>';
  }
  const sunX = sceneW * 0.5, rr = Math.max(Math.min(sceneW, sceneH) * 0.62, 260);
  box.innerHTML = '<svg viewBox="0 0 ' + sceneW + ' ' + sceneH + '" preserveAspectRatio="none"><defs>' +
    '<linearGradient id="g-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0"/><stop offset=".42"/><stop offset=".74"/></linearGradient>' +
    '<radialGradient id="g-sun"><stop offset="0" stop-color="#ffe2a6" stop-opacity=".95"/><stop offset=".3" stop-color="#f7bd74" stop-opacity=".42"/><stop offset="1" stop-color="#f0a060" stop-opacity="0"/></radialGradient>' +
    '<radialGradient id="g-moon"><stop offset="0" stop-color="#e9f1e6" stop-opacity=".26"/><stop offset="1" stop-color="#e9f1e6" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="g-mist" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#cfe3da" stop-opacity="0"/><stop offset=".55" stop-color="#cfe3da" stop-opacity=".15"/><stop offset="1" stop-color="#cfe3da" stop-opacity="0"/></linearGradient>' +
    '</defs><rect width="100%" height="100%" fill="url(#g-sky)"/>' +
    '<g id="s-stars" fill="#f3f6ee"><g class="tw">' + stars[0].join('') + '</g><g class="tw b">' + stars[1].join('') + '</g><g class="tw c">' + stars[2].join('') + '</g>' +
    '<path class="meteor" d="M' + sceneW * 0.86 + ' ' + sceneH * 0.09 + 'l46 -23" stroke="#f3f6ee" stroke-width="1.3" stroke-linecap="round"/></g>' +
    '<g id="s-moon"><circle r="62" fill="url(#g-moon)"/><path d="M4 -13A13 13 0 1 0 12 7A11 11 0 0 1 4 -13Z" fill="#eef3e6"/></g>' +
    '<g id="s-sun"><circle cx="' + sunX + '" r="' + rr + '" fill="url(#g-sun)"/><circle id="s-disc" cx="' + sunX + '" r="' + Math.min(sceneH * 0.045, 38) + '" fill="#fff0cb"/></g>' +
    [0, 1, 2].map(r => '<g class="hill">' + (r ? '<rect class="mist' + (r === 2 ? ' b' : '') + '" x="' + -sceneW * 0.2 + '" y="' + sceneH * (r === 1 ? 0.66 : 0.75) + '" width="' + sceneW * 1.4 + '" height="' + sceneH * 0.15 + '" fill="url(#g-mist)"/>' : '') + layers[r] + '<path d="' + hillPath(r) + '"/></g>').join('') + '</svg>';
  treesDrawn = count;
  paintDawn();
}
function paintDawn() {
  const pal = SKIES[currentTheme()], light = currentTheme() === 'light';
  const f = Math.min(dawn * 3, 2.9999), i = Math.floor(f), t = f - i;
  document.querySelectorAll('#g-sky stop').forEach((s, k) => { s.style.stopColor = mix(pal.sky[i][k], pal.sky[i + 1][k], t); });
  document.querySelectorAll('.hill').forEach((g, k) => { g.setAttribute('fill', mix(pal.hills[i][k], pal.hills[i + 1][k], t)); });
  $('s-stars').style.opacity = light ? 0 : Math.max(1 - dawn * 1.15, 0);
  const moon = $('s-moon');
  moon.setAttribute('transform', 'translate(' + sceneW * 0.87 + ' ' + sceneH * (0.3 + dawn * 0.42) + ')');
  moon.style.opacity = light ? 0 : Math.max(1 - dawn * 1.5, 0);
  const sunY = sceneH * (0.80 - Math.max(dawn - 0.5, 0) * 0.2);
  document.querySelectorAll('#s-sun circle').forEach(c => c.setAttribute('cy', sunY));
  $('s-sun').style.opacity = Math.min(dawn * 1.25, 1) * (light ? 1 : 0.8);
}
function setDawn(target) {
  target = Math.min(target, 1);
  if (Math.abs(target - dawn) < 0.002 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    if (target !== dawn) { cancelAnimationFrame(dawnFrame); dawn = target; paintDawn(); }
    return;
  }
  cancelAnimationFrame(dawnFrame);
  const from = dawn, t0 = performance.now(), ms = 2400;
  (function step() {
    const k = Math.min((performance.now() - t0) / ms, 1);
    dawn = from + (target - from) * (1 - Math.pow(1 - k, 3));
    paintDawn();
    if (k < 1) dawnFrame = requestAnimationFrame(step);
  })();
}

// ---------- Moving around ----------
function go(view) {
  if (view !== 'journey' && viewYear !== thisYear()) setYear(thisYear());
  document.body.dataset.view = view;
  document.querySelectorAll('nav [data-go]').forEach(b => {
    if (b.dataset.go === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  scrollTo(0, 0);
}
function hasSession() { return timerRunning || timerSeconds > 0; }
function enterPrayer() {
  go('today');
  document.body.classList.add('praying');
  wakeControls();
  updateTimerDisplay();
}
function leavePrayer() {
  document.body.classList.remove('praying', 'still');
  updateTimerDisplay();
}
function returnToPrayer() { enterPrayer(); }
function beginPrayer() {
  if (!hasSession()) startTimer();
  enterPrayer();
}
// Controls fade after a few quiet seconds, and any touch or key brings them back
let stillTimer = null;
function wakeControls() {
  document.body.classList.remove('still');
  clearTimeout(stillTimer);
  stillTimer = setTimeout(() => {
    if (timerRunning && document.body.classList.contains('praying') && !document.querySelector('dialog[open]')) document.body.classList.add('still');
  }, 9000);
}
['pointerdown', 'pointermove', 'keydown'].forEach(type => document.addEventListener(type, () => {
  if (document.body.classList.contains('praying')) wakeControls();
}, { passive: true }));

// ---------- Timer ----------
function updateTimerDisplay() {
  const active = hasSession(), praying = document.body.classList.contains('praying');
  $('timer-display').textContent = formatHMS(timerSeconds);
  $('btn-pause').textContent = timerRunning ? 'Pause' : 'Resume';
  $('btn-start').textContent = active ? 'Return to prayer' : 'Begin praying';
  $('pill').hidden = !active;
  $('pill').textContent = formatHMS(timerSeconds);
  updateToday(praying);
  syncVerse(active);
}
function recalcTimerSeconds() {
  const before = getTodaySeconds();
  timerSeconds = timerAccumulated + (timerRunning ? Math.max(Math.floor((Date.now() - timerStartedAt) / 1000), 0) : 0);
  const now = getTodaySeconds();
  if (timerRunning && now - before < 30) {
    [1, 2, 3].forEach(h => { if (before < h * 3600 && now >= h * 3600) hourReached(h); });
  }
  updateTimerDisplay();
}
function hourReached(h) {
  if (store.get(BELL_KEY) === 'on') ringBell();
  showToast(h === 1 ? 'One hour today. First light is on the hills.' : h === 2 ? 'Two hours today. Dawn is breaking.' : 'Three hours today. The sun is up.', 5000);
}
function tick() { clearInterval(timerInterval); timerInterval = setInterval(recalcTimerSeconds, 1000); }
function startTimer() {
  timerRunning = true;
  timerStartedAt = Date.now();
  if (!timerBegan) timerBegan = timerStartedAt;
  saveTimerState();
  tick();
  recalcTimerSeconds();
  keepAwake(true);
  playSound();
}
function pauseTimer() {
  clearInterval(timerInterval);
  if (timerRunning) timerAccumulated += Math.max(Math.floor((Date.now() - timerStartedAt) / 1000), 0);
  timerRunning = false;
  timerStartedAt = null;
  timerSeconds = timerAccumulated;
  saveTimerState();
  updateTimerDisplay();
  keepAwake(false);
  stopSound();
}
function togglePause() { if (timerRunning) pauseTimer(); else startTimer(); wakeControls(); }
function resetTimer() {
  clearInterval(timerInterval);
  timerSeconds = 0; timerAccumulated = 0; timerStartedAt = null; timerRunning = false; timerBegan = null;
  saveTimerState();
  store.del(DRAFT_KEY);
  leavePrayer();
  syncTheme();
  keepAwake(false);
  stopSound();
}
function restoreTimerState() {
  try {
    const saved = JSON.parse(store.get(TIMER_KEY));
    if (!saved) return;
    timerAccumulated = Number(saved.accumulated) || 0;
    timerBegan = Number(saved.began) || Number(saved.startedAt) || null;
    if (saved.running && saved.startedAt) {
      timerStartedAt = saved.startedAt;
      timerRunning = true;
      // Set quietly first, so hours that passed while closed do not ring now
      timerSeconds = timerAccumulated + Math.max(Math.floor((Date.now() - timerStartedAt) / 1000), 0);
      tick();
      keepAwake(true);
    }
    recalcTimerSeconds();
    if (hasSession()) enterPrayer();
  } catch (err) { /* ignore */ }
}
function cancelTimer() {
  showConfirm('Discard this session? The time on it will be lost.', 'Discard', () => {
    resetTimer();
    closeSheet('form-sheet');
    showToast('Session discarded.');
    welcomeYear();
  });
}
// Keeps the phone from locking during prayer, where the browser supports it
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock && !document.hidden) {
      const lock = await navigator.wakeLock.request('screen');
      if (wakeLock) wakeLock.release();
      wakeLock = lock;
      if (!timerRunning) { lock.release(); wakeLock = null; }
    } else if (!on && wakeLock) { wakeLock.release(); wakeLock = null; }
  } catch (err) { /* not available here */ }
}

// ---------- Sound, made in the browser so it works offline ----------
let audio = null, playing = null;
function audioContext() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!audio) audio = new AC();
  if (audio.state !== 'running') audio.resume().catch(() => {});
  return audio;
}
function currentSound() { const s = store.get(SOUND_KEY); return s === 'rain' || s === 'drone' ? s : 'off'; }
function playSound() {
  stopSound();
  const kind = currentSound();
  if (kind === 'off' || !timerRunning) return;
  const ac = audioContext();
  if (!ac) return;
  const out = ac.createGain(), nodes = [];
  out.gain.setValueAtTime(0, ac.currentTime);
  out.gain.linearRampToValueAtTime(kind === 'rain' ? 0.32 : 0.16, ac.currentTime + 4);
  out.connect(ac.destination);
  const osc = (freq, target, amount) => {
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = freq; g.gain.value = amount;
    o.connect(g); g.connect(target); o.start(); nodes.push(o);
    return g;
  };
  if (kind === 'rain') {
    const len = ac.sampleRate * 6, buf = ac.createBuffer(1, len, ac.sampleRate), data = buf.getChannelData(0);
    let a = 0, b = 0, c = 0;
    for (let i = 0; i < len; i++) {   // pink noise
      const w = Math.random() * 2 - 1;
      a = 0.99765 * a + w * 0.099; b = 0.963 * b + w * 0.2965; c = 0.57 * c + w * 1.0527;
      data[i] = (a + b + c + w * 0.1848) * 0.16;
    }
    for (let i = 0; i < 4000; i++) data[i] = data[i] * (i / 4000) + data[len - 4000 + i] * (1 - i / 4000);
    const src = ac.createBufferSource(), low = ac.createBiquadFilter(), high = ac.createBiquadFilter();
    src.buffer = buf; src.loop = true; src.loopEnd = (len - 4000) / ac.sampleRate;
    low.type = 'lowpass'; low.frequency.value = 2400; high.type = 'highpass'; high.frequency.value = 260;
    src.connect(low); low.connect(high); high.connect(out); src.start(); nodes.push(src);
    osc(0.07, low.frequency, 600);
  } else {
    [110, 165, 220, 277.5, 330].forEach((f, i) => {
      const g = osc(f, out, 0.22 / (1 + i * 0.4));
      osc(f * 1.003, out, 0.14 / (1 + i * 0.4));
      osc(0.035 + i * 0.017, g.gain, 0.09 / (1 + i * 0.4));
    });
  }
  playing = { out, nodes };
}
function stopSound() {
  if (!playing) return;
  const p = playing; playing = null;
  p.out.gain.cancelScheduledValues(audio.currentTime);
  p.out.gain.setTargetAtTime(0, audio.currentTime, 0.4);
  p.nodes.forEach(n => n.stop(audio.currentTime + 2.5));
}
function ringBell() {
  const ac = audioContext();
  if (!ac) return;
  [[392, 0.16, 5], [784, 0.07, 3.6], [1082, 0.035, 2.4], [1568, 0.018, 1.6]].forEach(([f, v, s]) => {
    const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + 0.03;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + s);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + s + 0.1);
  });
}
function setSound(kind) { store.set(SOUND_KEY, kind); playSound(); renderSettings(); }
function cycleSound() { const all = ['off', 'rain', 'drone']; setSound(all[(all.indexOf(currentSound()) + 1) % 3]); }
function setBell(v) { store.set(BELL_KEY, v); if (v === 'on') ringBell(); renderSettings(); }

// ---------- Today ----------
function updateToday(praying) {
  const t = getTodaySeconds(), goal = dailyGoalHours * 3600, stretch = STRETCH_HOURS * 3600;
  $('today-time').innerHTML = hmHtml(t);
  $('tier-fill').style.width = Math.min(t / stretch * 100, 100) + '%';
  [1, 2, 3].forEach(h => { $('tier-l' + h).className = t >= h * 3600 ? 'reached' : ''; });
  let msg;
  if (praying) msg = (timerRunning ? '' : 'Paused. ') + formatHM(t) + ' today';
  else if (t >= stretch) msg = 'You prayed until sunrise. Well done.';
  else if (t >= goal) msg = 'Goal reached. ' + formatLeft(stretch - t) + ' more to sunrise.';
  else if (t > 0) msg = 'prayed today, ' + formatLeft(goal - t) + ' to your goal';
  else msg = new Date().getHours() >= 20 ? 'The day is almost over. Set aside ' + hoursWord(dailyGoalHours) + ' now.' : 'prayed today. Your goal is ' + hoursWord(dailyGoalHours) + '.';
  $('under').textContent = msg;
  setDawn(sceneYear ? 1 : t / stretch);   // a finished year rests at sunrise
}
// A standing reminder of how many hours a year holds. In December it looks to the year ahead.
function renderYearHours() {
  const now = new Date(), ahead = now.getMonth() === 11, year = now.getFullYear() + (ahead ? 1 : 0);
  const hours = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 3600000;
  $('year-hours').textContent = hours.toLocaleString('en-US') + ' hours in ' + year;
  const given = totalLogged(year);
  $('year-given').textContent = ahead || given < 60 ? 'How many will you give to prayer?' : formatHM(given) + ' given to prayer so far';
}
function renderTodayCards() {
  renderYearHours();
  const now = new Date(), today = toDateKey(now), days = secondsByDay(), monday = startOfWeek(now), goal = dailyGoalHours * 3600;
  const C = 2 * Math.PI * 15;
  let html = '', sum = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday); d.setDate(monday.getDate() + i);
    const key = toDateKey(d), s = days[key] || 0, part = Math.min(s / goal, 1);
    if (key <= today) sum += s;
    html += '<div class="' + (part >= 1 ? 'met ' : '') + (key === today ? 'now' : key > today ? 'future' : '') + '">' + WEEKDAY_SHORT[d.getDay()] +
      '<svg viewBox="0 0 36 36" role="img" aria-label="' + niceDate(key) + ', ' + formatHM(s) + '"><circle cx="18" cy="18" r="15"/>' +
      (part ? '<circle class="f" cx="18" cy="18" r="15" stroke-dasharray="' + C + '" stroke-dashoffset="' + C * (1 - part) + '"/>' : '') + '</svg><span class="num">' + d.getDate() + '</span></div>';
  }
  $('week-rings').innerHTML = html;
  $('week-line').textContent = formatHM(sum);
  const y = new Date(now); y.setDate(y.getDate() - 1);
  const start = getTrackingStartDate();
  $('yesterday-note').textContent = start && toDateKey(start) <= toDateKey(y) && !days[toDateKey(y)] ? 'You missed yesterday. Today is a fresh start.' : '';
  $('yesterday-note').hidden = !$('yesterday-note').textContent;
  $('dg-1').className = dailyGoalHours === 1 ? 'active' : '';
  $('dg-2').className = dailyGoalHours === 2 ? 'active' : '';
  const st = computeStreaks();
  $('streak-line').textContent = st.current ? plural(st.current, 'day') + ' in a row with an hour or more. Your best is ' + st.best + '.' : 'Pray an hour today to begin a streak.';
  const n = treeCount(totalLogged()), per = hoursPerTree(), left = per * 3600 - totalLogged() % (per * 3600);
  $('forest-line').textContent = (n ? plural(n, 'tree') + ' in your forest. ' : 'Your first tree is growing. ') + (n ? 'Next in ' : 'It stands in ') + formatLeft(left) + '.';
  renderNudge();
}
function setDailyGoal(h) {
  dailyGoalHours = h;
  persistDailyGoal();
  renderAll();
  showToast('Daily goal set to ' + hoursWord(h));
}
let nudgeDismissed = false;
function backupAge() {
  const last = Number(store.get(LAST_BACKUP_KEY));
  return last ? Math.floor((Date.now() - last) / 86400000) : null;
}
function renderNudge() {
  const age = backupAge();
  $('backup-nudge').hidden = nudgeDismissed || entries.length < 5 || (age !== null && age < 14);
  $('nudge-text').textContent = (age === null ? 'You have not backed up from this browser yet.' : 'Your last backup was ' + plural(age, 'day') + ' ago.') + ' Clearing browser data would erase your entries.';
}

// ---------- Journey ----------
function setYear(year) {
  viewYear = year;
  const past = year !== thisYear(), now = new Date();
  sceneYear = past ? year : null;
  document.body.classList.toggle('past', past);
  const months = entriesIn(year).map(e => e.date).sort();
  calYear = year; calDay = null;
  calMonth = !past ? now.getMonth() : months.length ? Number(months[months.length - 1].slice(5, 7)) - 1 : 11;
  toggleGoalEditor(true);
  renderAll();
}
function yearFacts(year) {
  const list = entriesIn(year), days = new Set(list.map(e => e.date)), first = getTrackingStartDate();
  const from = laterDate(new Date(year, 0, 1), first);
  return {
    total: totalLogged(year), goal: goalFor(year), trees: treeCount(totalLogged(year), year),
    days: days.size, outOf: countDays(from, new Date(year, 11, 31)), best: computeStreaks(list).best,
    answered: list.filter(e => e.status === 'answered').length, entries: list.length
  };
}
function renderYears() {
  const years = Array.from(new Set(entries.map(e => Number(e.date.slice(0, 4))).filter(y => y <= thisYear()).concat(thisYear()))).sort((a, b) => b - a);
  $('years').hidden = years.length < 2;
  $('years').innerHTML = years.map(y => '<button class="' + (y === viewYear ? 'active' : '') + '" aria-pressed="' + (y === viewYear) + '" data-click="setYear(' + y + ')">' + y + '</button>').join('');
}
function renderPastYear() {
  const f = yearFacts(viewYear), diff = f.total - f.goal * 3600;
  $('stat-total').textContent = formatHM(f.total);
  $('goal-label').textContent = f.goal + ' hours in ' + viewYear;
  $('progress-bar').style.width = Math.min(f.total / f.goal / 36, 100) + '%';
  const fact = (label, value, note) => '<div><dt>' + label + '</dt><dd>' + value + '<span>' + note + '</span></dd></div>';
  $('past-facts').innerHTML =
    fact(diff >= 0 ? 'Goal reached' : 'Progress', Math.floor(f.total / f.goal / 3.6) / 10 + '%', diff >= 0 ? formatHM(diff) + ' beyond it' : 'of ' + f.goal + ' hours') +
    fact('Forest', plural(f.trees, 'tree'), 'grown in ' + viewYear) +
    fact('Days prayed', f.days, 'of ' + plural(f.outOf, 'day')) +
    fact('Best streak', plural(f.best, 'day'), 'of an hour or more') +
    fact('Answered', plural(f.answered, 'prayer'), 'so far') +
    fact('Journal', f.entries === 1 ? '1 entry' : f.entries + ' entries', 'from ' + viewYear);
}
function renderSummary() {
  renderYears();
  if (viewYear !== thisYear()) { renderPastYear(); return; }
  const total = totalLogged(), goal = goalHours * 3600, left = Math.max(goal - total, 0), pct = Math.min(total / goal * 100, 100);
  $('stat-total').textContent = formatHM(total);
  $('goal-label').textContent = goalHours + ' hours in ' + viewYear;
  $('stat-pct').textContent = Math.floor(pct * 10) / 10 + '%';
  $('stat-remaining').textContent = formatLeft(left);
  $('progress-bar').style.width = pct + '%';

  const today0 = new Date(); today0.setHours(0, 0, 0, 0);
  const daysLeft = countDays(today0, new Date(viewYear, 11, 31)), need = left / daysLeft;
  $('stat-days').innerHTML = daysLeft + '<span>' + (!left ? 'goal reached' : need <= 6 * 3600 ? formatLeft(need) + ' a day reaches your goal' : 'including today') + '</span>';

  // Pace: average over the last 30 days, or since the first entry if that is more recent
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const from = new Date(now); from.setDate(now.getDate() - 29);
  const start = getTrackingStartDate();
  const since = laterDate(from, start), sinceKey = toDateKey(since), nowKey = toDateKey(now);
  const recent = entries.reduce((s, e) => s + (e.date >= sinceKey && e.date <= nowKey ? e.seconds : 0), 0);
  const perDay = start ? recent / Math.max(countDays(since, now), 1) : 0;
  let pace = '&ndash;<span>pray a few days first</span>';
  if (!left) pace = 'Done<span>goal reached</span>';
  else if (perDay > 0) {
    const end = new Date(now); end.setDate(now.getDate() + Math.min(Math.ceil(left / perDay), 400));
    pace = end.getFullYear() > viewYear ? Math.round((total + perDay * daysLeft) / 3600) + 'h<span>by Dec 31, at ' + formatHM(perDay) + ' a day</span>'
      : MONTH_NAMES[end.getMonth()].slice(0, 3) + ' ' + end.getDate() + ', ' + end.getFullYear() + '<span>at ' + formatHM(perDay) + ' a day</span>';
  }
  $('stat-pace').innerHTML = pace;

  const st = computeStreaks();
  $('stat-streak').innerHTML = plural(st.current, 'day') + '<span>of an hour or more</span>';
  $('stat-best').innerHTML = plural(st.best, 'day') + '<span>your record</span>';
  const period = (id, first) => {
    const begin = laterDate(first, start), a = toDateKey(begin), set = new Set();
    let s = 0;
    entries.forEach(e => { if (e.date >= a && e.date <= nowKey) { s += e.seconds; set.add(e.date); } });
    $(id).innerHTML = formatHM(s) + '<span>' + set.size + ' of ' + plural(countDays(begin, now), 'day') + (set.size ? ', about ' + formatHM(s / set.size) + ' each' : '') + '</span>';
  };
  period('stat-week', startOfWeek(now));
  period('stat-month', new Date(now.getFullYear(), now.getMonth(), 1));
}
let calYear = new Date().getFullYear(), calMonth = new Date().getMonth(), calDay = null;
function moveMonth(step) {
  const d = new Date(calYear, calMonth + step, 1);
  calYear = d.getFullYear(); calMonth = d.getMonth(); calDay = null;
  renderCalendar();
}
function pickDay(key) { calDay = calDay === key ? null : key; renderCalendar(); }
function renderCalendar() {
  const now = new Date(), today = toDateKey(now), days = secondsByDay(), start = getTrackingStartDate(), startKey = start ? toDateKey(start) : '9999';
  $('cal-title').textContent = MONTH_NAMES[calMonth] + ' ' + calYear;
  $('cal-next').disabled = calYear === now.getFullYear() && calMonth === now.getMonth();
  let html = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => '<b>' + d + '</b>').join('');
  const lead = (new Date(calYear, calMonth, 1).getDay() + 6) % 7;
  html += '<span></span>'.repeat(lead);
  for (let i = 1; i <= daysInMonth(calYear, calMonth); i++) {
    const key = toDateKey(new Date(calYear, calMonth, i)), s = days[key] || 0;
    let cls = s >= 10800 ? 'l4' : s >= 7200 ? 'l3' : s >= 3600 ? 'l2' : s > 0 ? 'l1' : (key >= startKey && key < today) ? 'miss' : key === today ? '' : 'out';
    if (key === today) cls += ' today';
    if (key === calDay) cls += ' sel';
    html += '<button class="' + cls + '" data-click="pickDay(\'' + key + '\')" aria-label="' + niceDate(key) + ', ' + (s ? formatHM(s) : 'no prayer logged') + '"' + (key > today ? ' disabled' : '') + '>' + i + '</button>';
  }
  $('cal').innerHTML = html;
  if (calDay) {
    const list = entries.filter(e => e.date === calDay);
    $('day-detail').innerHTML = '<span>' + niceDate(calDay) + (list.length ? ': <b class="num">' + formatHM(days[calDay]) + '</b>' : ': nothing logged') + '</span>' +
      (list.length ? '<button class="link" data-click="openDay(\'' + calDay + '\')">Read ' + (list.length === 1 ? 'entry' : list.length + ' entries') + '</button>' : '<button class="link" data-click="openManualForm(\'' + calDay + '\')">Add prayer</button>');
  } else $('day-detail').innerHTML = '<span class="dim">Tap a day to see it.</span>';
  const first = laterDate(new Date(calYear, calMonth, 1), start);
  const missed = start ? getMissedDates(first, endOfMissedRange(new Date(calYear, calMonth + 1, 0)), new Set(Object.keys(days))) : [];
  $('missed-note').textContent = missed.length ? 'Missed ' + plural(missed.length, 'day') + ': ' + formatMissedDates(missed) : '';
}
let historyKind = 'weeks';
function setHistory(kind) { historyKind = kind; renderHistory(); }
function renderHistory() {
  $('h-weeks').className = historyKind === 'weeks' ? 'active' : '';
  $('h-months').className = historyKind === 'months' ? 'active' : '';
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const start = getTrackingStartDate();
  const list = historyKind === 'weeks' ? buildWeekHistory(entriesIn(viewYear)).map(w => {
    const end = new Date(w.monday); end.setDate(end.getDate() + 6);
    const s = d => MONTH_NAMES[d.getMonth()].slice(0, 3) + ' ' + d.getDate();
    return { label: s(w.monday) + ' to ' + s(end), from: w.monday, end, seconds: w.seconds, days: w.days };
  }) : buildMonthHistory(entriesIn(viewYear)).map(m => ({ label: MONTH_NAMES[m.month] + ' ' + m.year, from: new Date(m.year, m.month, 1), end: new Date(m.year, m.month + 1, 0), seconds: m.seconds, days: m.days }));
  $('history-list').innerHTML = list.map(p => {
    // A week that spans New Year counts only the days in the year on show
    const yearEnd = new Date(viewYear, 11, 31), stop = p.end > yearEnd ? yearEnd : p.end;
    const from = laterDate(laterDate(p.from, new Date(viewYear, 0, 1)), start), end = stop > now ? now : stop;
    const missed = getMissedDates(from, endOfMissedRange(end), p.days);
    return '<div class="hist"><div><b>' + p.label + '</b><em class="num">' + p.days.size + ' of ' + plural(countDays(from, end), 'day') + '</em><span class="num">' + formatHM(p.seconds) + '</span></div>' +
      (missed.length ? '<p class="missed">Missed ' + formatMissedDates(missed) + '</p>' : '') + '</div>';
  }).join('') || '<p class="none">Your weeks will gather here.</p>';
}

const GOAL_STEP = 10;
const GOAL_SLIDER_DEFAULT_MAX = 2000;
let pendingGoal = BASELINE_GOAL_HOURS;
function syncGoalEditor() {
  const slider = document.getElementById('goal-slider');
  // Slider range grows in 500h chunks so larger goals still fit.
  const max = Math.max(GOAL_SLIDER_DEFAULT_MAX, Math.ceil(Math.max(goalHours, pendingGoal) / 500) * 500);
  slider.min = BASELINE_GOAL_HOURS;
  slider.max = max;
  slider.step = GOAL_STEP;
  slider.value = pendingGoal;
  document.getElementById('goal-scale-max').textContent = max;
  document.getElementById('goal-display-num').textContent = pendingGoal;
}
function onGoalSlide(v) {
  pendingGoal = Number(v);
  document.getElementById('goal-display-num').textContent = pendingGoal;
}
function nudgeGoal(delta) {
  pendingGoal = Math.min(Math.max(pendingGoal + delta, BASELINE_GOAL_HOURS), MAX_GOAL_HOURS);
  syncGoalEditor();
}
function toggleGoalEditor(close) {
  const open = close !== true && $('goal-editor').style.display === 'none';
  $('goal-editor').style.display = open ? 'block' : 'none';
  $('goal-toggle-btn').textContent = open ? 'Close' : 'Adjust goal';
  if (open) { pendingGoal = goalHours; syncGoalEditor(); }
}
function applyGoal(hours) {
  goalHours = hours;
  persistGoal();
  toggleGoalEditor(true);
  renderAll();
  showToast('Goal set to ' + goalHours + ' hours');
}
function saveGoal() { if (isValidGoal(pendingGoal)) applyGoal(pendingGoal); }
function resetGoal() { applyGoal(BASELINE_GOAL_HOURS); }

// ---------- Journal ----------
const expandedEntries = new Set();
let statusFilter = 'all', dayFilter = null;
function setFilter(s) { statusFilter = s; renderEntries(); }
function openDay(key) {
  dayFilter = key; statusFilter = 'all'; $('search-box').value = '';
  entries.forEach(e => { if (e.date === key) expandedEntries.add(e.id); });
  renderEntries(); go('journal');
}
function clearDay() { dayFilter = null; renderEntries(); }
function toggleEntry(id) {
  if (!expandedEntries.delete(id)) expandedEntries.add(id);
  renderEntries();
  const b = document.querySelector('[data-entry="' + id + '"]');
  if (b) b.focus({ preventScroll: true });
}
function renderEntries() {
  const search = $('search-box').value.trim().toLowerCase();
  const base = entries.filter(e => (!dayFilter || e.date === dayFilter) &&
    (!search || [e.prayed, e.revealed, e.learned, e.scripture, e.questions].join(' ').toLowerCase().includes(search)));
  const chip = (key, label, n) => '<button class="' + (statusFilter === key ? 'active' : '') + '" aria-pressed="' + (statusFilter === key) + '" data-click="setFilter(\'' + key + '\')">' + label + ' <span class="num">' + n + '</span></button>';
  $('chips').innerHTML = (dayFilter ? '<button class="active" data-click="clearDay()" aria-label="Clear day filter">' + niceDate(dayFilter) + ' &times;</button>' : '') + chip('all', 'All', base.length) +
    Object.keys(STATUS).map(k => chip(k, STATUS[k], base.filter(e => e.status === k).length)).join('');
  const list = base.filter(e => statusFilter === 'all' || e.status === statusFilter)
    .sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : (b.createdAt || 0) - (a.createdAt || 0));
  if (!list.length) {
    $('entries-list').innerHTML = '<p class="none">' + (!entries.length ? 'What you pray, hear and learn will be kept here.' : search ? 'No prayers match your search.' : 'Nothing here yet.') + '</p>';
    return;
  }
  const part = (label, text) => text ? '<h3>' + label + '</h3><div>' + escapeHtml(text) + '</div>' : '';
  $('entries-list').innerHTML = list.map(e => {
    const open = expandedEntries.has(e.id);
    return '<div class="card entry' + (open ? ' open' : '') + '"><button data-entry="' + e.id + '" aria-expanded="' + open + '" data-click="toggleEntry(\'' + e.id + '\')">' +
      '<div class="meta"><b>' + niceDate(e.date) + '</b><span class="num">' + formatDur(e.seconds) + '</span><span class="st-' + e.status + '">' + STATUS[e.status] + '</span></div>' +
      '<div class="say">' + escapeHtml(e.prayed) + '</div></button>' +
      (open ? '<div class="more">' + part('Revealed', e.revealed) + part('Learned', e.learned) + part('Questions', e.questions) +
        (e.scripture ? '<p class="scr">' + escapeHtml(e.scripture) + '</p>' : '') +
        (e.status === 'answered' && /^\d{4}-\d{2}-\d{2}$/.test(e.answeredOn) ? '<p class="st-answered" style="margin-top:8px">Marked answered ' + niceDate(e.answeredOn) + '</p>' : '') +
        '<div class="acts">' + (e.status !== 'answered' ? '<button class="link st-answered" data-click="markAnswered(\'' + e.id + '\')">Mark as answered</button>' : '') +
        '<button class="link" data-click="openEditForm(\'' + e.id + '\')">Edit</button><button class="link" style="color:var(--rose)" data-click="deleteEntry(\'' + e.id + '\')">Delete</button></div></div>' : '') + '</div>';
  }).join('');
}
// Applies a change to the entries, and undoes it if the browser refuses to store it
function commit(next) {
  const before = entries;
  entries = next;
  if (!persistEntries()) { entries = before; return false; }
  renderAll();
  return true;
}
function markAnswered(id) {
  if (commit(entries.map(e => e.id === id ? { ...e, status: 'answered', answeredOn: toDateKey(new Date()), editedAt: Date.now() } : e))) showToast('Answered. Thanks be to God.');
}
function deleteEntry(id) {
  showConfirm('Delete this entry? This cannot be undone.', 'Delete', () => {
    if (commit(entries.filter(e => e.id !== id))) showToast('Entry deleted');
  });
}

// ---------- Entry form ----------
let form = null;   // { kind: 'session' | 'manual' | 'edit', id }
function showForm(kind, seconds, v) {
  form = { kind, id: v.id };
  const session = kind === 'session';
  const area = (id, label, val, hint) => '<div class="fld"><label for="f-' + id + '">' + label + '</label><textarea id="f-' + id + '" rows="2" placeholder="' + (hint || '') + '">' + escapeHtml(val || '') + '</textarea></div>';
  $('form-container').innerHTML =
    '<div class="head"><h2>' + (session ? 'What happened in prayer?' : kind === 'edit' ? 'Edit entry' : 'Add a past prayer') + '</h2>' +
    '<button class="icon" data-click="closeForm()" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
    '<div class="three fld"><div><label for="f-date">Date</label><input type="date" id="f-date" max="' + toDateKey(new Date()) + '" value="' + (v.date || toDateKey(new Date())) + '"></div>' +
    '<div><label for="f-minutes">Minutes</label><input type="number" inputmode="numeric" id="f-minutes" min="0" value="' + (seconds ? Math.floor(seconds / 60) : '') + '"></div>' +
    '<div><label for="f-seconds">Seconds</label><input type="number" inputmode="numeric" id="f-seconds" min="0" max="59" value="' + (seconds ? Math.floor(seconds % 60) : '') + '"></div></div>' +
    (session ? midnightChoice() : '') +
    (kind === 'manual' ? '<div class="row fld">' + [30, 60, 120, 180].map(m => '<button class="btn" data-click="setMinutes(' + m + ')">' + (m < 60 ? m + 'm' : m / 60 + 'h') + '</button>').join('') + '</div>' : '') +
    area('prayed', 'What was prayed about', v.prayed) + area('revealed', 'What was revealed', v.revealed) + area('learned', 'What was learned', v.learned) +
    area('questions', 'Questions (optional)', v.questions, 'Anything you are still asking') +
    '<div class="two fld"><div><label for="f-scripture">Scripture reference</label><input id="f-scripture" value="' + escapeHtml(v.scripture || '') + '" placeholder="Psalm 91:1-2"></div>' +
    '<div><label for="f-status">Status</label><select id="f-status">' + Object.keys(STATUS).map(k => '<option value="' + k + '"' + ((v.status || 'ongoing') === k ? ' selected' : '') + '>' + STATUS[k] + '</option>').join('') + '</select></div></div>' +
    '<p class="error-text" id="form-error" role="alert"></p>' +
    '<div class="row"><button class="btn main grow" id="save-btn" data-click="saveEntry()">' + (kind === 'edit' ? 'Save changes' : 'Save entry') + '</button>' +
    (session ? '<button class="btn" data-click="keepPraying()">Keep praying</button><button class="btn warn" data-click="cancelTimer()">Discard</button>' : '') + '</div>';
  openSheet('form-sheet');
}
const FIELDS = ['prayed', 'revealed', 'learned', 'questions', 'scripture', 'status'];
function readFields() {
  const v = {};
  FIELDS.forEach(k => { v[k] = $('f-' + k).value.trim(); });
  return v;
}
// A session that ran past midnight can count towards either day, which matters most on New Year's Eve
function midnightChoice() {
  const today = toDateKey(new Date()), began = timerBegan ? toDateKey(new Date(timerBegan)) : today;
  if (began >= today) return '';
  return '<div class="fld"><p class="dim" style="margin-bottom:8px">This prayer ran past midnight. Which day should it count for?</p><div class="row">' +
    [began, today].map(k => '<button class="btn" data-click="setDate(\'' + k + '\')">' + niceDate(k) + '</button>').join('') + '</div></div>';
}
function setDate(key) { $('f-date').value = key; showToast('Counting for ' + niceDate(key)); }
function setMinutes(m) { $('f-minutes').value = m; $('f-seconds').value = 0; }
function openLogForm() {
  pauseTimer();
  let draft = null;
  try { draft = JSON.parse(store.get(DRAFT_KEY)); } catch (err) { /* ignore */ }
  const v = {};
  if (draft && typeof draft === 'object') FIELDS.forEach(k => { v[k] = String(draft[k] || ''); });
  showForm('session', timerSeconds, v);
}
function openManualForm(date) { showForm('manual', 0, { date }); }
function openEditForm(id) {
  const e = entries.find(x => x.id === id);
  if (e) showForm('edit', e.seconds, e);
}
function closeForm() { closeSheet('form-sheet'); }
function keepPraying() { closeForm(); startTimer(); enterPrayer(); }
// Unsaved writing after a session survives closing the form, or the phone reloading the page
$('form-container').addEventListener('input', () => {
  if (form && form.kind === 'session') store.set(DRAFT_KEY, JSON.stringify(readFields()));
});
function formError(msg) {
  $('form-error').textContent = msg;
  $('form-error').style.display = 'block';
  $('form-error').scrollIntoView({ block: 'center' });
}
function saveEntry() {
  const date = $('f-date').value, m = parseInt($('f-minutes').value, 10) || 0, s = parseInt($('f-seconds').value, 10) || 0;
  const v = readFields(), seconds = m * 60 + s;
  if (!date || seconds <= 0 || m < 0 || s < 0 || s > 59) return formError('Add a date and a time greater than 0. Seconds go from 0 to 59.');
  if (date > toDateKey(new Date())) return formError('The date cannot be in the future.');
  if (!v.prayed || !v.revealed || !v.learned) return formError('Fill in what was prayed about, revealed and learned.');
  if (!v.scripture) return formError('Add a scripture reference.');
  if (v.status === 'answered') {
    const old = form.kind === 'edit' && entries.find(e => e.id === form.id);
    v.answeredOn = old && old.status === 'answered' ? old.answeredOn : toDateKey(new Date());
  } else v.answeredOn = undefined;

  const treesBefore = treeCount(totalLogged());
  let next;
  if (form.kind === 'edit') {
    if (!entries.some(e => e.id === form.id)) return formError('That entry no longer exists.');
    next = entries.map(e => e.id === form.id ? { ...e, ...v, date, seconds, editedAt: Date.now() } : e);
  } else {
    next = [{ id: 'entry_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8), date, seconds, ...v, createdAt: Date.now() }].concat(entries);
  }
  // Clear the timer from today's total only once the entry is safely stored
  if (!commit(next)) return formError('Could not save because this browser\'s storage is full. Your writing is still here.');
  const kind = form.kind;
  if (kind === 'session') { resetTimer(); renderAll(); }
  closeForm();
  welcomeYear();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const grown = treeCount(totalLogged()) - treesBefore;
  if (grown > 0) {
    go('today');
    buildScene(treesBefore);
    showToast((grown === 1 ? 'A new tree stands' : grown + ' new trees stand') + ' in your forest.', 5000);
  } else showToast(kind === 'edit' ? 'Entry updated' : 'Entry saved');
}

// ---------- Scripture while you pray (KJV) ----------
const PRAYER_VERSES = [
  { r: "Jeremiah 33:3", t: "Call unto me, and I will answer thee, and shew thee great and mighty things, which thou knowest not." },
  { r: "Philippians 4:6", t: "Be careful for nothing; but in every thing by prayer and supplication with thanksgiving let your requests be made known unto God." },
  { r: "Matthew 7:7", t: "Ask, and it shall be given you; seek, and ye shall find; knock, and it shall be opened unto you:" },
  { r: "Psalm 145:18", t: "The LORD is nigh unto all them that call upon him, to all that call upon him in truth." },
  { r: "Hebrews 4:16", t: "Let us therefore come boldly unto the throne of grace, that we may obtain mercy, and find grace to help in time of need." },
  { r: "1 Thessalonians 5:17", t: "Pray without ceasing." },
  { r: "Isaiah 40:31", t: "But they that wait upon the LORD shall renew their strength; they shall mount up with wings as eagles; they shall run, and not be weary; and they shall walk, and not faint." },
  { r: "Psalm 46:10", t: "Be still, and know that I am God:" },
  { r: "James 4:8", t: "Draw nigh to God, and he will draw nigh to you." },
  { r: "Psalm 34:17", t: "The righteous cry, and the LORD heareth, and delivereth them out of all their troubles." },
  { r: "Isaiah 65:24", t: "And it shall come to pass, that before they call, I will answer; and while they are yet speaking, I will hear." },
  { r: "Matthew 6:6", t: "But thou, when thou prayest, enter into thy closet, and when thou hast shut thy door, pray to thy Father which is in secret; and thy Father which seeth in secret shall reward thee openly." },
  { r: "Romans 8:26", t: "Likewise the Spirit also helpeth our infirmities: for we know not what we should pray for as we ought: but the Spirit itself maketh intercession for us with groanings which cannot be uttered." },
  { r: "Luke 18:1", t: "And he spake a parable unto them to this end, that men ought always to pray, and not to faint;" },
  { r: "1 John 5:14", t: "And this is the confidence that we have in him, that, if we ask any thing according to his will, he heareth us:" },
  { r: "Psalm 121:1-2", t: "I will lift up mine eyes unto the hills, from whence cometh my help. My help cometh from the LORD, which made heaven and earth." },
  { r: "Isaiah 41:10", t: "Fear thou not; for I am with thee: be not dismayed; for I am thy God: I will strengthen thee; yea, I will help thee; yea, I will uphold thee with the right hand of my righteousness." },
  { r: "Psalm 62:8", t: "Trust in him at all times; ye people, pour out your heart before him: God is a refuge for us." },
  { r: "Matthew 11:28", t: "Come unto me, all ye that labour and are heavy laden, and I will give you rest." },
  { r: "Psalm 27:14", t: "Wait on the LORD: be of good courage, and he shall strengthen thine heart: wait, I say, on the LORD." },
  { r: "Colossians 4:2", t: "Continue in prayer, and watch in the same with thanksgiving;" },
  { r: "Galatians 6:9", t: "And let us not be weary in well doing: for in due season we shall reap, if we faint not." },
  { r: "Psalm 55:22", t: "Cast thy burden upon the LORD, and he shall sustain thee: he shall never suffer the righteous to be moved." },
  { r: "Isaiah 26:3", t: "Thou wilt keep him in perfect peace, whose mind is stayed on thee: because he trusteth in thee." },
  { r: "Lamentations 3:22-23", t: "It is of the LORD'S mercies that we are not consumed, because his compassions fail not. They are new every morning: great is thy faithfulness." },
  { r: "Psalm 91:1", t: "He that dwelleth in the secret place of the most High shall abide under the shadow of the Almighty." },
  { r: "Ephesians 6:18", t: "Praying always with all prayer and supplication in the Spirit, and watching thereunto with all perseverance and supplication for all saints;" },
  { r: "Mark 11:24", t: "Therefore I say unto you, What things soever ye desire, when ye pray, believe that ye receive them, and ye shall have them." },
  { r: "Psalm 5:3", t: "My voice shalt thou hear in the morning, O LORD; in the morning will I direct my prayer unto thee, and will look up." },
  { r: "Mark 1:35", t: "And in the morning, rising up a great while before day, he went out, and departed into a solitary place, and there prayed." },
  { r: "Psalm 63:1", t: "O God, thou art my God; early will I seek thee:" },
  { r: "Isaiah 55:6", t: "Seek ye the LORD while he may be found, call ye upon him while he is near:" },
  { r: "Genesis 1:1", t: "In the beginning God created the heaven and the earth." },
  { r: "Genesis 18:14", t: "Is any thing too hard for the LORD? At the time appointed I will return unto thee, according to the time of life, and Sarah shall have a son." },
  { r: "Genesis 41:16", t: "And Joseph answered Pharaoh, saying, It is not in me: God shall give Pharaoh an answer of peace." },
  { r: "Genesis 50:20", t: "But as for you, ye thought evil against me; but God meant it unto good, to bring to pass, as it is this day, to save much people alive." },
  { r: "Exodus 14:14", t: "The LORD shall fight for you, and ye shall hold your peace." },
  { r: "Exodus 33:14", t: "And he said, My presence shall go with thee, and I will give thee rest." },
  { r: "Numbers 6:24-26", t: "The LORD bless thee, and keep thee: The LORD make his face shine upon thee, and be gracious unto thee: The LORD lift up his countenance upon thee, and give thee peace." },
  { r: "Numbers 12:6", t: "And he said, Hear now my words: If there be a prophet among you, I the LORD will make myself known unto him in a vision, and will speak unto him in a dream." },
  { r: "Numbers 23:19", t: "God is not a man, that he should lie; neither the son of man, that he should repent: hath he said, and shall he not do it? or hath he spoken, and shall he not make it good?" },
  { r: "Deuteronomy 4:29", t: "But if from thence thou shalt seek the LORD thy God, thou shalt find him, if thou seek him with all thy heart and with all thy soul." },
  { r: "Deuteronomy 6:5", t: "And thou shalt love the LORD thy God with all thine heart, and with all thy soul, and with all thy might." },
  { r: "Deuteronomy 29:29", t: "The secret things belong unto the LORD our God: but those things which are revealed belong unto us and to our children for ever, that we may do all the words of this law." },
  { r: "Deuteronomy 31:6", t: "Be strong and of a good courage, fear not, nor be afraid of them: for the LORD thy God, he it is that doth go with thee; he will not fail thee, nor forsake thee." },
  { r: "Deuteronomy 31:8", t: "And the LORD, he it is that doth go before thee; he will be with thee, he will not fail thee, neither forsake thee: fear not, neither be dismayed." },
  { r: "Deuteronomy 33:27", t: "The eternal God is thy refuge, and underneath are the everlasting arms:" },
  { r: "Joshua 1:8", t: "This book of the law shall not depart out of thy mouth; but thou shalt meditate therein day and night, that thou mayest observe to do according to all that is written therein: for then thou shalt make thy way prosperous, and then thou shalt have good success." },
  { r: "Joshua 1:9", t: "Have not I commanded thee? Be strong and of a good courage; be not afraid, neither be thou dismayed: for the LORD thy God is with thee whithersoever thou goest." },
  { r: "Joshua 24:15", t: "...but as for me and my house, we will serve the LORD." },
  { r: "1 Samuel 3:10", t: "And the LORD came, and stood, and called as at other times, Samuel, Samuel. Then Samuel answered, Speak; for thy servant heareth." },
  { r: "1 Samuel 16:7", t: "...for the LORD seeth not as man seeth; for man looketh on the outward appearance, but the LORD looketh on the heart." },
  { r: "2 Samuel 22:31", t: "As for God, his way is perfect; the word of the LORD is tried: he is a buckler to all them that trust in him." },
  { r: "1 Kings 19:12", t: "And after the earthquake a fire; but the LORD was not in the fire: and after the fire a still small voice." },
  { r: "1 Chronicles 16:11", t: "Seek the LORD and his strength, seek his face continually." },
  { r: "1 Chronicles 16:34", t: "O give thanks unto the LORD; for he is good; for his mercy endureth for ever." },
  { r: "2 Chronicles 7:14", t: "If my people, which are called by my name, shall humble themselves, and pray, and seek my face, and turn from their wicked ways; then will I hear from heaven, and will forgive their sin, and will heal their land." },
  { r: "2 Chronicles 16:9", t: "For the eyes of the LORD run to and fro throughout the whole earth, to shew himself strong in the behalf of them whose heart is perfect toward him." },
  { r: "2 Chronicles 20:15", t: "...Be not afraid nor dismayed by reason of this great multitude; for the battle is not yours, but God's." },
  { r: "Nehemiah 8:10", t: "...for the joy of the LORD is your strength." },
  { r: "Job 1:21", t: "...the LORD gave, and the LORD hath taken away; blessed be the name of the LORD." },
  { r: "Job 19:25", t: "For I know that my redeemer liveth, and that he shall stand at the latter day upon the earth:" },
  { r: "Job 23:10", t: "But he knoweth the way that I take: when he hath tried me, I shall come forth as gold." },
  { r: "Job 42:2", t: "I know that thou canst do every thing, and that no thought can be withholden from thee." },
  { r: "Psalm 1:2", t: "But his delight is in the law of the LORD; and in his law doth he meditate day and night." },
  { r: "Psalm 3:3", t: "But thou, O LORD, art a shield for me; my glory, and the lifter up of mine head." },
  { r: "Psalm 4:3", t: "But know that the LORD hath set apart him that is godly for himself: the LORD will hear when I call unto him." },
  { r: "Psalm 4:8", t: "I will both lay me down in peace, and sleep: for thou, LORD, only makest me dwell in safety." },
  { r: "Psalm 9:10", t: "And they that know thy name will put their trust in thee: for thou, LORD, hast not forsaken them that seek thee." },
  { r: "Psalm 10:17", t: "LORD, thou hast heard the desire of the humble: thou wilt prepare their heart, thou wilt cause thine ear to hear:" },
  { r: "Psalm 16:8", t: "I have set the LORD always before me: because he is at my right hand, I shall not be moved." },
  { r: "Psalm 16:11", t: "Thou wilt shew me the path of life: in thy presence is fulness of joy; at thy right hand there are pleasures for evermore." },
  { r: "Psalm 17:6", t: "I have called upon thee, for thou wilt hear me, O God: incline thine ear unto me, and hear my speech." },
  { r: "Psalm 18:2", t: "The LORD is my rock, and my fortress, and my deliverer; my God, my strength, in whom I will trust; my buckler, and the horn of my salvation, and my high tower." },
  { r: "Psalm 18:6", t: "In my distress I called upon the LORD, and cried unto my God: he heard my voice out of his temple, and my cry came before him, even into his ears." },
  { r: "Psalm 19:7", t: "The law of the LORD is perfect, converting the soul: the testimony of the LORD is sure, making wise the simple." },
  { r: "Psalm 19:14", t: "Let the words of my mouth, and the meditation of my heart, be acceptable in thy sight, O LORD, my strength, and my redeemer." },
  { r: "Psalm 20:7", t: "Some trust in chariots, and some in horses: but we will remember the name of the LORD our God." },
  { r: "Psalm 23:1", t: "The LORD is my shepherd; I shall not want." },
  { r: "Psalm 23:4", t: "Yea, though I walk through the valley of the shadow of death, I will fear no evil: for thou art with me; thy rod and thy staff they comfort me." },
  { r: "Psalm 24:1", t: "The earth is the LORD'S, and the fulness thereof; the world, and they that dwell therein." },
  { r: "Psalm 25:4-5", t: "Shew me thy ways, O LORD; teach me thy paths. Lead me in thy truth, and teach me: for thou art the God of my salvation; on thee do I wait all the day." },
  { r: "Psalm 25:14", t: "The secret of the LORD is with them that fear him; and he will shew them his covenant." },
  { r: "Psalm 27:1", t: "The LORD is my light and my salvation; whom shall I fear? the LORD is the strength of my life; of whom shall I be afraid?" },
  { r: "Psalm 28:7", t: "The LORD is my strength and my shield; my heart trusted in him, and I am helped: therefore my heart greatly rejoiceth; and with my song will I praise him." },
  { r: "Psalm 29:11", t: "The LORD will give strength unto his people; the LORD will bless his people with peace." },
  { r: "Psalm 30:5", t: "For his anger endureth but a moment; in his favour is life: weeping may endure for a night, but joy cometh in the morning." },
  { r: "Psalm 31:24", t: "Be of good courage, and he shall strengthen your heart, all ye that hope in the LORD." },
  { r: "Psalm 32:8", t: "I will instruct thee and teach thee in the way which thou shalt go: I will guide thee with mine eye." },
  { r: "Psalm 33:4", t: "For the word of the LORD is right; and all his works are done in truth." },
  { r: "Psalm 34:4", t: "I sought the LORD, and he heard me, and delivered me from all my fears." },
  { r: "Psalm 34:8", t: "O taste and see that the LORD is good: blessed is the man that trusteth in him." },
  { r: "Psalm 34:10", t: "The young lions do lack, and suffer hunger: but they that seek the LORD shall not want any good thing." },
  { r: "Psalm 34:18", t: "The LORD is nigh unto them that are of a broken heart; and saveth such as be of a contrite spirit." },
  { r: "Psalm 37:4", t: "Delight thyself also in the LORD; and he shall give thee the desires of thine heart." },
  { r: "Psalm 37:5", t: "Commit thy way unto the LORD; trust also in him; and he shall bring it to pass." },
  { r: "Psalm 37:7", t: "Rest in the LORD, and wait patiently for him:" },
  { r: "Psalm 37:23", t: "The steps of a good man are ordered by the LORD: and he delighteth in his way." },
  { r: "Psalm 40:1", t: "I waited patiently for the LORD; and he inclined unto me, and heard my cry." },
  { r: "Psalm 42:11", t: "Why art thou cast down, O my soul? and why art thou disquieted in me? hope thou in God: for I shall yet praise him, who is the health of my countenance, and my God." },
  { r: "Psalm 46:1", t: "God is our refuge and strength, a very present help in trouble." },
  { r: "Psalm 50:15", t: "And call upon me in the day of trouble: I will deliver thee, and thou shalt glorify me." },
  { r: "Psalm 51:10", t: "Create in me a clean heart, O God; and renew a right spirit within me." },
  { r: "Psalm 51:17", t: "The sacrifices of God are a broken spirit: a broken and a contrite heart, O God, thou wilt not despise." },
  { r: "Psalm 55:17", t: "Evening, and morning, and at noon, will I pray, and cry aloud: and he shall hear my voice." },
  { r: "Psalm 56:3", t: "What time I am afraid, I will trust in thee." },
  { r: "Psalm 57:7", t: "My heart is fixed, O God, my heart is fixed: I will sing and give praise." },
  { r: "Psalm 61:2", t: "From the end of the earth will I cry unto thee, when my heart is overwhelmed: lead me to the rock that is higher than I." },
  { r: "Psalm 63:3", t: "Because thy lovingkindness is better than life, my lips shall praise thee." },
  { r: "Psalm 66:19", t: "But verily God hath heard me; he hath attended to the voice of my prayer." },
  { r: "Psalm 68:19", t: "Blessed be the Lord, who daily loadeth us with benefits, even the God of our salvation." },
  { r: "Psalm 73:26", t: "My flesh and my heart faileth: but God is the strength of my heart, and my portion for ever." },
  { r: "Psalm 84:11", t: "For the LORD God is a sun and shield: the LORD will give grace and glory: no good thing will he withhold from them that walk uprightly." },
  { r: "Psalm 86:5", t: "For thou, Lord, art good, and ready to forgive; and plenteous in mercy unto all them that call upon thee." },
  { r: "Psalm 86:7", t: "In the day of my trouble I will call upon thee: for thou wilt answer me." },
  { r: "Psalm 90:12", t: "So teach us to number our days, that we may apply our hearts unto wisdom." },
  { r: "Psalm 91:2", t: "I will say of the LORD, He is my refuge and my fortress: my God; in him will I trust." },
  { r: "Psalm 91:11", t: "For he shall give his angels charge over thee, to keep thee in all thy ways." },
  { r: "Psalm 91:15", t: "He shall call upon me, and I will answer him: I will be with him in trouble; I will deliver him, and honour him." },
  { r: "Psalm 92:1", t: "It is a good thing to give thanks unto the LORD, and to sing praises unto thy name, O most High:" },
  { r: "Psalm 94:19", t: "In the multitude of my thoughts within me thy comforts delight my soul." },
  { r: "Psalm 95:6", t: "O come, let us worship and bow down: let us kneel before the LORD our maker." },
  { r: "Psalm 100:4", t: "Enter into his gates with thanksgiving, and into his courts with praise: be thankful unto him, and bless his name." },
  { r: "Psalm 103:2", t: "Bless the LORD, O my soul, and forget not all his benefits:" },
  { r: "Psalm 103:12", t: "As far as the east is from the west, so far hath he removed our transgressions from us." },
  { r: "Psalm 107:1", t: "O give thanks unto the LORD, for he is good: for his mercy endureth for ever." },
  { r: "Psalm 116:1-2", t: "I love the LORD, because he hath heard my voice and my supplications. Because he hath inclined his ear unto me, therefore will I call upon him as long as I live." },
  { r: "Psalm 118:24", t: "This is the day which the LORD hath made; we will rejoice and be glad in it." },
  { r: "Psalm 119:9", t: "Wherewithal shall a young man cleanse his way? by taking heed thereto according to thy word." },
  { r: "Psalm 119:11", t: "Thy word have I hid in mine heart, that I might not sin against thee." },
  { r: "Psalm 119:18", t: "Open thou mine eyes, that I may behold wondrous things out of thy law." },
  { r: "Psalm 119:50", t: "This is my comfort in my affliction: for thy word hath quickened me." },
  { r: "Psalm 119:103", t: "How sweet are thy words unto my taste! yea, sweeter than honey to my mouth!" },
  { r: "Psalm 119:105", t: "Thy word is a lamp unto my feet, and a light unto my path." },
  { r: "Psalm 119:130", t: "The entrance of thy words giveth light; it giveth understanding unto the simple." },
  { r: "Psalm 119:133", t: "Order my steps in thy word: and let not any iniquity have dominion over me." },
  { r: "Psalm 119:147", t: "I prevented the dawning of the morning, and cried: I hoped in thy word." },
  { r: "Psalm 119:160", t: "Thy word is true from the beginning: and every one of thy righteous judgments endureth for ever." },
  { r: "Psalm 119:165", t: "Great peace have they which love thy law: and nothing shall offend them." },
  { r: "Psalm 121:7-8", t: "The LORD shall preserve thee from all evil: he shall preserve thy soul. The LORD shall preserve thy going out and thy coming in from this time forth, and even for evermore." },
  { r: "Psalm 126:5", t: "They that sow in tears shall reap in joy." },
  { r: "Psalm 127:1", t: "Except the LORD build the house, they labour in vain that build it:" },
  { r: "Psalm 130:5", t: "I wait for the LORD, my soul doth wait, and in his word do I hope." },
  { r: "Psalm 138:3", t: "In the day when I cried thou answeredst me, and strengthenedst me with strength in my soul." },
  { r: "Psalm 138:8", t: "The LORD will perfect that which concerneth me: thy mercy, O LORD, endureth for ever: forsake not the works of thine own hands." },
  { r: "Psalm 139:14", t: "I will praise thee; for I am fearfully and wonderfully made: marvellous are thy works; and that my soul knoweth right well." },
  { r: "Psalm 139:23-24", t: "Search me, O God, and know my heart: try me, and know my thoughts: And see if there be any wicked way in me, and lead me in the way everlasting." },
  { r: "Psalm 141:2", t: "Let my prayer be set forth before thee as incense; and the lifting up of my hands as the evening sacrifice." },
  { r: "Psalm 143:8", t: "Cause me to hear thy lovingkindness in the morning; for in thee do I trust: cause me to know the way wherein I should walk; for I lift up my soul unto thee." },
  { r: "Psalm 145:3", t: "Great is the LORD, and greatly to be praised; and his greatness is unsearchable." },
  { r: "Psalm 145:19", t: "He will fulfil the desire of them that fear him: he also will hear their cry, and will save them." },
  { r: "Psalm 147:3", t: "He healeth the broken in heart, and bindeth up their wounds." },
  { r: "Psalm 150:6", t: "Let every thing that hath breath praise the LORD. Praise ye the LORD." },
  { r: "Proverbs 1:7", t: "The fear of the LORD is the beginning of knowledge: but fools despise wisdom and instruction." },
  { r: "Proverbs 2:6", t: "For the LORD giveth wisdom: out of his mouth cometh knowledge and understanding." },
  { r: "Proverbs 3:5-6", t: "Trust in the LORD with all thine heart; and lean not unto thine own understanding. In all thy ways acknowledge him, and he shall direct thy paths." },
  { r: "Proverbs 4:23", t: "Keep thy heart with all diligence; for out of it are the issues of life." },
  { r: "Proverbs 9:10", t: "The fear of the LORD is the beginning of wisdom: and the knowledge of the holy is understanding." },
  { r: "Proverbs 10:22", t: "The blessing of the LORD, it maketh rich, and he addeth no sorrow with it." },
  { r: "Proverbs 15:8", t: "The sacrifice of the wicked is an abomination to the LORD: but the prayer of the upright is his delight." },
  { r: "Proverbs 15:29", t: "The LORD is far from the wicked: but he heareth the prayer of the righteous." },
  { r: "Proverbs 16:3", t: "Commit thy works unto the LORD, and thy thoughts shall be established." },
  { r: "Proverbs 16:9", t: "A man's heart deviseth his way: but the LORD directeth his steps." },
  { r: "Proverbs 18:10", t: "The name of the LORD is a strong tower: the righteous runneth into it, and is safe." },
  { r: "Proverbs 18:21", t: "Death and life are in the power of the tongue: and they that love it shall eat the fruit thereof." },
  { r: "Proverbs 19:21", t: "There are many devices in a man's heart; nevertheless the counsel of the LORD, that shall stand." },
  { r: "Proverbs 25:2", t: "It is the glory of God to conceal a thing: but the honour of kings is to search out a matter." },
  { r: "Proverbs 29:18", t: "Where there is no vision, the people perish:" },
  { r: "Proverbs 30:5", t: "Every word of God is pure: he is a shield unto them that put their trust in him." },
  { r: "Ecclesiastes 3:1", t: "To every thing there is a season, and a time to every purpose under the heaven:" },
  { r: "Ecclesiastes 3:11", t: "He hath made every thing beautiful in his time:" },
  { r: "Isaiah 6:8", t: "Also I heard the voice of the Lord, saying, Whom shall I send, and who will go for us? Then said I, Here am I; send me." },
  { r: "Isaiah 9:6", t: "For unto us a child is born, unto us a son is given: and the government shall be upon his shoulder: and his name shall be called Wonderful, Counsellor, The mighty God, The everlasting Father, The Prince of Peace." },
  { r: "Isaiah 12:2", t: "Behold, God is my salvation; I will trust, and not be afraid: for the LORD JEHOVAH is my strength and my song; he also is become my salvation." },
  { r: "Isaiah 26:4", t: "Trust ye in the LORD for ever: for in the LORD JEHOVAH is everlasting strength:" },
  { r: "Isaiah 30:21", t: "And thine ears shall hear a word behind thee, saying, This is the way, walk ye in it, when ye turn to the right hand, and when ye turn to the left." },
  { r: "Isaiah 40:8", t: "The grass withereth, the flower fadeth: but the word of our God shall stand for ever." },
  { r: "Isaiah 40:29", t: "He giveth power to the faint; and to them that have no might he increaseth strength." },
  { r: "Isaiah 41:13", t: "For I the LORD thy God will hold thy right hand, saying unto thee, Fear not; I will help thee." },
  { r: "Isaiah 43:2", t: "When thou passest through the waters, I will be with thee; and through the rivers, they shall not overflow thee: when thou walkest through the fire, thou shalt not be burned; neither shall the flame kindle upon thee." },
  { r: "Isaiah 43:19", t: "Behold, I will do a new thing; now it shall spring forth; shall ye not know it? I will even make a way in the wilderness, and rivers in the desert." },
  { r: "Isaiah 46:10", t: "Declaring the end from the beginning, and from ancient times the things that are not yet done, saying, My counsel shall stand, and I will do all my pleasure:" },
  { r: "Isaiah 48:17", t: "Thus saith the LORD, thy Redeemer, the Holy One of Israel; I am the LORD thy God which teacheth thee to profit, which leadeth thee by the way that thou shouldest go." },
  { r: "Isaiah 53:5", t: "But he was wounded for our transgressions, he was bruised for our iniquities: the chastisement of our peace was upon him; and with his stripes we are healed." },
  { r: "Isaiah 54:17", t: "No weapon that is formed against thee shall prosper; and every tongue that shall rise against thee in judgment thou shalt condemn. This is the heritage of the servants of the LORD, and their righteousness is of me, saith the LORD." },
  { r: "Isaiah 55:8-9", t: "For my thoughts are not your thoughts, neither are your ways my ways, saith the LORD. For as the heavens are higher than the earth, so are my ways higher than your ways, and my thoughts than your thoughts." },
  { r: "Isaiah 55:11", t: "So shall my word be that goeth forth out of my mouth: it shall not return unto me void, but it shall accomplish that which I please, and it shall prosper in the thing whereto I sent it." },
  { r: "Isaiah 58:11", t: "And the LORD shall guide thee continually, and satisfy thy soul in drought, and make fat thy bones: and thou shalt be like a watered garden, and like a spring of water, whose waters fail not." },
  { r: "Isaiah 59:1", t: "Behold, the LORD'S hand is not shortened, that it cannot save; neither his ear heavy, that it cannot hear:" },
  { r: "Isaiah 64:8", t: "But now, O LORD, thou art our father; we are the clay, and thou our potter; and we all are the work of thy hand." },
  { r: "Isaiah 66:8", t: "Who hath heard such a thing? who hath seen such things? Shall the earth be made to bring forth in one day? or shall a nation be born at once? for as soon as Zion travailed, she brought forth her children." },
  { r: "Jeremiah 1:5", t: "Before I formed thee in the belly I knew thee; and before thou camest forth out of the womb I sanctified thee, and I ordained thee a prophet unto the nations." },
  { r: "Jeremiah 15:16", t: "Thy words were found, and I did eat them; and thy word was unto me the joy and rejoicing of mine heart: for I am called by thy name, O LORD God of hosts." },
  { r: "Jeremiah 17:7-8", t: "Blessed is the man that trusteth in the LORD, and whose hope the LORD is. For he shall be as a tree planted by the waters, and that spreadeth out her roots by the river, and shall not see when heat cometh, but her leaf shall be green; and shall not be careful in the year of drought, neither shall cease from yielding fruit." },
  { r: "Jeremiah 23:29", t: "Is not my word like as a fire? saith the LORD; and like a hammer that breaketh the rock in pieces?" },
  { r: "Jeremiah 29:11", t: "For I know the thoughts that I think toward you, saith the LORD, thoughts of peace, and not of evil, to give you an expected end." },
  { r: "Jeremiah 29:12-13", t: "Then shall ye call upon me, and ye shall go and pray unto me, and I will hearken unto you. And ye shall seek me, and find me, when ye shall search for me with all your heart." },
  { r: "Jeremiah 31:3", t: "...Yea, I have loved thee with an everlasting love: therefore with lovingkindness have I drawn thee." },
  { r: "Jeremiah 32:27", t: "Behold, I am the LORD, the God of all flesh: is there any thing too hard for me?" },
  { r: "Lamentations 3:25-26", t: "The LORD is good unto them that wait for him, to the soul that seeketh him. It is good that a man should both hope and quietly wait for the salvation of the LORD." },
  { r: "Ezekiel 36:26", t: "A new heart also will I give you, and a new spirit will I put within you: and I will take away the stony heart out of your flesh, and I will give you an heart of flesh." },
  { r: "Daniel 2:22", t: "He revealeth the deep and secret things: he knoweth what is in the darkness, and the light dwelleth with him." },
  { r: "Daniel 9:3", t: "And I set my face unto the Lord God, to seek by prayer and supplications, with fasting, and sackcloth, and ashes:" },
  { r: "Daniel 10:12", t: "Then said he unto me, Fear not, Daniel: for from the first day that thou didst set thine heart to understand, and to chasten thyself before thy God, thy words were heard, and I am come for thy words." },
  { r: "Daniel 11:32", t: "...but the people that do know their God shall be strong, and do exploits." },
  { r: "Daniel 12:3", t: "And they that be wise shall shine as the brightness of the firmament; and they that turn many to righteousness as the stars for ever and ever." },
  { r: "Hosea 10:12", t: "Sow to yourselves in righteousness, reap in mercy; break up your fallow ground: for it is time to seek the LORD, till he come and rain righteousness upon you." },
  { r: "Joel 2:25", t: "And I will restore to you the years that the locust hath eaten," },
  { r: "Joel 2:28", t: "And it shall come to pass afterward, that I will pour out my spirit upon all flesh; and your sons and your daughters shall prophesy, your old men shall dream dreams, your young men shall see visions:" },
  { r: "Amos 3:7", t: "Surely the Lord GOD will do nothing, but he revealeth his secret unto his servants the prophets." },
  { r: "Micah 6:8", t: "He hath shewed thee, O man, what is good; and what doth the LORD require of thee, but to do justly, and to love mercy, and to walk humbly with thy God?" },
  { r: "Micah 7:7", t: "Therefore I will look unto the LORD; I will wait for the God of my salvation: my God will hear me." },
  { r: "Nahum 1:7", t: "The LORD is good, a strong hold in the day of trouble; and he knoweth them that trust in him." },
  { r: "Habakkuk 2:3", t: "For the vision is yet for an appointed time, but at the end it shall speak, and not lie: though it tarry, wait for it; because it will surely come, it will not tarry." },
  { r: "Habakkuk 3:19", t: "The LORD God is my strength, and he will make my feet like hinds' feet, and he will make me to walk upon mine high places." },
  { r: "Zephaniah 3:17", t: "The LORD thy God in the midst of thee is mighty; he will save, he will rejoice over thee with joy; he will rest in his love, he will joy over thee with singing." },
  { r: "Zechariah 4:6", t: "...Not by might, nor by power, but by my spirit, saith the LORD of hosts." },
  { r: "Malachi 3:6", t: "For I am the LORD, I change not; therefore ye sons of Jacob are not consumed." },
  { r: "Matthew 4:4", t: "But he answered and said, It is written, Man shall not live by bread alone, but by every word that proceedeth out of the mouth of God." },
  { r: "Matthew 5:6", t: "Blessed are they which do hunger and thirst after righteousness: for they shall be filled." },
  { r: "Matthew 5:8", t: "Blessed are the pure in heart: for they shall see God." },
  { r: "Matthew 5:16", t: "Let your light so shine before men, that they may see your good works, and glorify your Father which is in heaven." },
  { r: "Matthew 6:8", t: "Be not ye therefore like unto them: for your Father knoweth what things ye have need of, before ye ask him." },
  { r: "Matthew 6:9-10", t: "After this manner therefore pray ye: Our Father which art in heaven, Hallowed be thy name. Thy kingdom come, Thy will be done in earth, as it is in heaven." },
  { r: "Matthew 6:33", t: "But seek ye first the kingdom of God, and his righteousness; and all these things shall be added unto you." },
  { r: "Matthew 7:11", t: "If ye then, being evil, know how to give good gifts unto your children, how much more shall your Father which is in heaven give good things to them that ask him?" },
  { r: "Matthew 9:37-38", t: "Then saith he unto his disciples, The harvest truly is plenteous, but the labourers are few; Pray ye therefore the Lord of the harvest, that he will send forth labourers into his harvest." },
  { r: "Matthew 11:29-30", t: "Take my yoke upon you, and learn of me; for I am meek and lowly in heart: and ye shall find rest unto your souls. For my yoke is easy, and my burden is light." },
  { r: "Matthew 17:20", t: "...If ye have faith as a grain of mustard seed, ye shall say unto this mountain, Remove hence to yonder place; and it shall remove; and nothing shall be impossible unto you." },
  { r: "Matthew 18:19-20", t: "Again I say unto you, That if two of you shall agree on earth as touching any thing that they shall ask, it shall be done for them of my Father which is in heaven. For where two or three are gathered together in my name, there am I in the midst of them." },
  { r: "Matthew 19:26", t: "...With men this is impossible; but with God all things are possible." },
  { r: "Matthew 21:22", t: "And all things, whatsoever ye shall ask in prayer, believing, ye shall receive." },
  { r: "Matthew 26:41", t: "Watch and pray, that ye enter not into temptation: the spirit indeed is willing, but the flesh is weak." },
  { r: "Matthew 28:20", t: "...and, lo, I am with you alway, even unto the end of the world. Amen." },
  { r: "Mark 9:23", t: "Jesus said unto him, If thou canst believe, all things are possible to him that believeth." },
  { r: "Mark 10:27", t: "...with men it is impossible, but not with God: for with God all things are possible." },
  { r: "Mark 11:25", t: "And when ye stand praying, forgive, if ye have ought against any: that your Father also which is in heaven may forgive you your trespasses." },
  { r: "Mark 14:38", t: "Watch ye and pray, lest ye enter into temptation. The spirit truly is ready, but the flesh is weak." },
  { r: "Luke 1:37", t: "For with God nothing shall be impossible." },
  { r: "Luke 5:16", t: "And he withdrew himself into the wilderness, and prayed." },
  { r: "Luke 6:12", t: "And it came to pass in those days, that he went out into a mountain to pray, and continued all night in prayer to God." },
  { r: "Luke 11:9-10", t: "And I say unto you, Ask, and it shall be given you; seek, and ye shall find; knock, and it shall be opened unto you. For every one that asketh receiveth; and he that seeketh findeth; and to him that knocketh it shall be opened." },
  { r: "Luke 12:32", t: "Fear not, little flock; for it is your Father's good pleasure to give you the kingdom." },
  { r: "Luke 18:27", t: "And he said, The things which are impossible with men are possible with God." },
  { r: "Luke 22:42", t: "Saying, Father, if thou be willing, remove this cup from me: nevertheless not my will, but thine, be done." },
  { r: "Luke 24:45", t: "Then opened he their understanding, that they might understand the scriptures," },
  { r: "John 1:1", t: "In the beginning was the Word, and the Word was with God, and the Word was God." },
  { r: "John 3:16", t: "For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life." },
  { r: "John 4:24", t: "God is a Spirit: and they that worship him must worship him in spirit and in truth." },
  { r: "John 8:12", t: "Then spake Jesus again unto them, saying, I am the light of the world: he that followeth me shall not walk in darkness, but shall have the light of life." },
  { r: "John 8:32", t: "And ye shall know the truth, and the truth shall make you free." },
  { r: "John 10:10", t: "...I am come that they might have life, and that they might have it more abundantly." },
  { r: "John 10:27", t: "My sheep hear my voice, and I know them, and they follow me:" },
  { r: "John 11:25", t: "Jesus said unto her, I am the resurrection, and the life: he that believeth in me, though he were dead, yet shall he live:" },
  { r: "John 14:6", t: "Jesus saith unto him, I am the way, the truth, and the life: no man cometh unto the Father, but by me." },
  { r: "John 14:13-14", t: "And whatsoever ye shall ask in my name, that will I do, that the Father may be glorified in the Son. If ye shall ask any thing in my name, I will do it." },
  { r: "John 14:26", t: "But the Comforter, which is the Holy Ghost, whom the Father will send in my name, he shall teach you all things, and bring all things to your remembrance, whatsoever I have said unto you." },
  { r: "John 14:27", t: "Peace I leave with you, my peace I give unto you: not as the world giveth, give I unto you. Let not your heart be troubled, neither let it be afraid." },
  { r: "John 15:5", t: "I am the vine, ye are the branches: He that abideth in me, and I in him, the same bringeth forth much fruit: for without me ye can do nothing." },
  { r: "John 15:7", t: "If ye abide in me, and my words abide in you, ye shall ask what ye will, and it shall be done unto you." },
  { r: "John 16:13", t: "Howbeit when he, the Spirit of truth, is come, he will guide you into all truth: for he shall not speak of himself; but whatsoever he shall hear, that shall he speak: and he will shew you things to come." },
  { r: "John 16:24", t: "Hitherto have ye asked nothing in my name: ask, and ye shall receive, that your joy may be full." },
  { r: "John 16:33", t: "These things I have spoken unto you, that in me ye might have peace. In the world ye shall have tribulation: but be of good cheer; I have overcome the world." },
  { r: "John 17:17", t: "Sanctify them through thy truth: thy word is truth." },
  { r: "Acts 1:8", t: "But ye shall receive power, after that the Holy Ghost is come upon you: and ye shall be witnesses unto me both in Jerusalem, and in all Judaea, and in Samaria, and unto the uttermost part of the earth." },
  { r: "Acts 2:17", t: "And it shall come to pass in the last days, saith God, I will pour out of my Spirit upon all flesh: and your sons and your daughters shall prophesy, and your young men shall see visions, and your old men shall dream dreams:" },
  { r: "Acts 12:5", t: "Peter therefore was kept in prison: but prayer was made without ceasing of the church unto God for him." },
  { r: "Acts 16:25", t: "And at midnight Paul and Silas prayed, and sang praises unto God: and the prisoners heard them." },
  { r: "Acts 17:11", t: "...they received the word with all readiness of mind, and searched the scriptures daily, whether those things were so." },
  { r: "Romans 5:3-4", t: "And not only so, but we glory in tribulations also: knowing that tribulation worketh patience; And patience, experience; and experience, hope:" },
  { r: "Romans 5:8", t: "But God commendeth his love toward us, in that, while we were yet sinners, Christ died for us." },
  { r: "Romans 6:23", t: "For the wages of sin is death; but the gift of God is eternal life through Jesus Christ our Lord." },
  { r: "Romans 8:1", t: "There is therefore now no condemnation to them which are in Christ Jesus, who walk not after the flesh, but after the Spirit." },
  { r: "Romans 8:14", t: "For as many as are led by the Spirit of God, they are the sons of God." },
  { r: "Romans 8:28", t: "And we know that all things work together for good to them that love God, to them who are the called according to his purpose." },
  { r: "Romans 8:31", t: "What shall we then say to these things? If God be for us, who can be against us?" },
  { r: "Romans 8:37", t: "Nay, in all these things we are more than conquerors through him that loved us." },
  { r: "Romans 8:38-39", t: "For I am persuaded, that neither death, nor life, nor angels, nor principalities, nor powers, nor things present, nor things to come, Nor height, nor depth, nor any other creature, shall be able to separate us from the love of God, which is in Christ Jesus our Lord." },
  { r: "Romans 10:13", t: "For whosoever shall call upon the name of the Lord shall be saved." },
  { r: "Romans 10:17", t: "So then faith cometh by hearing, and hearing by the word of God." },
  { r: "Romans 12:1", t: "I beseech you therefore, brethren, by the mercies of God, that ye present your bodies a living sacrifice, holy, acceptable unto God, which is your reasonable service." },
  { r: "Romans 12:2", t: "And be not conformed to this world: but be ye transformed by the renewing of your mind, that ye may prove what is that good, and acceptable, and perfect, will of God." },
  { r: "Romans 12:12", t: "Rejoicing in hope; patient in tribulation; continuing instant in prayer;" },
  { r: "Romans 15:4", t: "For whatsoever things were written aforetime were written for our learning, that we through patience and comfort of the scriptures might have hope." },
  { r: "Romans 15:13", t: "Now the God of hope fill you with all joy and peace in believing, that ye may abound in hope, through the power of the Holy Ghost." },
  { r: "1 Corinthians 2:9-10", t: "But as it is written, Eye hath not seen, nor ear heard, neither have entered into the heart of man, the things which God hath prepared for them that love him. But God hath revealed them unto us by his Spirit: for the Spirit searcheth all things, yea, the deep things of God." },
  { r: "1 Corinthians 10:13", t: "There hath no temptation taken you but such as is common to man: but God is faithful, who will not suffer you to be tempted above that ye are able; but will with the temptation also make a way to escape, that ye may be able to bear it." },
  { r: "1 Corinthians 13:13", t: "And now abideth faith, hope, charity, these three; but the greatest of these is charity." },
  { r: "1 Corinthians 15:58", t: "Therefore, my beloved brethren, be ye stedfast, unmoveable, always abounding in the work of the Lord, forasmuch as ye know that your labour is not in vain in the Lord." },
  { r: "1 Corinthians 16:13-14", t: "Watch ye, stand fast in the faith, quit you like men, be strong. Let all your things be done with charity." },
  { r: "2 Corinthians 3:17", t: "Now the Lord is that Spirit: and where the Spirit of the Lord is, there is liberty." },
  { r: "2 Corinthians 4:18", t: "While we look not at the things which are seen, but at the things which are not seen: for the things which are seen are temporal; but the things which are not seen are eternal." },
  { r: "2 Corinthians 5:7", t: "(For we walk by faith, not by sight:)" },
  { r: "2 Corinthians 5:17", t: "Therefore if any man be in Christ, he is a new creature: old things are passed away; behold, all things are become new." },
  { r: "2 Corinthians 10:4", t: "(For the weapons of our warfare are not carnal, but mighty through God to the pulling down of strong holds;)" },
  { r: "2 Corinthians 12:9", t: "And he said unto me, My grace is sufficient for thee: for my strength is made perfect in weakness." },
  { r: "Galatians 2:20", t: "I am crucified with Christ: nevertheless I live; yet not I, but Christ liveth in me: and the life which I now live in the flesh I live by the faith of the Son of God, who loved me, and gave himself for me." },
  { r: "Galatians 5:22-23", t: "But the fruit of the Spirit is love, joy, peace, longsuffering, gentleness, goodness, faith, Meekness, temperance: against such there is no law." },
  { r: "Ephesians 1:17-18", t: "That the God of our Lord Jesus Christ, the Father of glory, may give unto you the spirit of wisdom and revelation in the knowledge of him: The eyes of your understanding being enlightened; that ye may know what is the hope of his calling, and what the riches of the glory of his inheritance in the saints," },
  { r: "Ephesians 2:8-9", t: "For by grace are ye saved through faith; and that not of yourselves: it is the gift of God: Not of works, lest any man should boast." },
  { r: "Ephesians 3:20", t: "Now unto him that is able to do exceeding abundantly above all that we ask or think, according to the power that worketh in us," },
  { r: "Ephesians 4:32", t: "And be ye kind one to another, tenderhearted, forgiving one another, even as God for Christ's sake hath forgiven you." },
  { r: "Ephesians 6:10", t: "Finally, my brethren, be strong in the Lord, and in the power of his might." },
  { r: "Ephesians 6:11", t: "Put on the whole armour of God, that ye may be able to stand against the wiles of the devil." },
  { r: "Ephesians 6:17", t: "And take the helmet of salvation, and the sword of the Spirit, which is the word of God:" },
  { r: "Philippians 1:6", t: "Being confident of this very thing, that he which hath begun a good work in you will perform it until the day of Jesus Christ:" },
  { r: "Philippians 2:13", t: "For it is God which worketh in you both to will and to do of his good pleasure." },
  { r: "Philippians 3:13-14", t: "Brethren, I count not myself to have apprehended: but this one thing I do, forgetting those things which are behind, and reaching forth unto those things which are before, I press toward the mark for the prize of the high calling of God in Christ Jesus." },
  { r: "Philippians 4:7", t: "And the peace of God, which passeth all understanding, shall keep your hearts and minds through Christ Jesus." },
  { r: "Philippians 4:8", t: "Finally, brethren, whatsoever things are true, whatsoever things are honest, whatsoever things are just, whatsoever things are pure, whatsoever things are lovely, whatsoever things are of good report; if there be any virtue, and if there be any praise, think on these things." },
  { r: "Philippians 4:13", t: "I can do all things through Christ which strengtheneth me." },
  { r: "Philippians 4:19", t: "But my God shall supply all your need according to his riches in glory by Christ Jesus." },
  { r: "Colossians 3:2", t: "Set your affection on things above, not on things on the earth." },
  { r: "Colossians 3:15", t: "And let the peace of God rule in your hearts, to the which also ye are called in one body; and be ye thankful." },
  { r: "Colossians 3:16", t: "Let the word of Christ dwell in you richly in all wisdom; teaching and admonishing one another in psalms and hymns and spiritual songs, singing with grace in your hearts to the Lord." },
  { r: "Colossians 3:23", t: "And whatsoever ye do, do it heartily, as to the Lord, and not unto men;" },
  { r: "1 Thessalonians 5:18", t: "In every thing give thanks: for this is the will of God in Christ Jesus concerning you." },
  { r: "1 Thessalonians 5:24", t: "Faithful is he that calleth you, who also will do it." },
  { r: "2 Thessalonians 3:3", t: "But the Lord is faithful, who shall stablish you, and keep you from evil." },
  { r: "1 Timothy 2:1", t: "I exhort therefore, that, first of all, supplications, prayers, intercessions, and giving of thanks, be made for all men;" },
  { r: "1 Timothy 2:5", t: "For there is one God, and one mediator between God and men, the man Christ Jesus;" },
  { r: "2 Timothy 1:7", t: "For God hath not given us the spirit of fear; but of power, and of love, and of a sound mind." },
  { r: "2 Timothy 2:15", t: "Study to shew thyself approved unto God, a workman that needeth not to be ashamed, rightly dividing the word of truth." },
  { r: "2 Timothy 3:16-17", t: "All scripture is given by inspiration of God, and is profitable for doctrine, for reproof, for correction, for instruction in righteousness: That the man of God may be perfect, throughly furnished unto all good works." },
  { r: "2 Timothy 4:7", t: "I have fought a good fight, I have finished my course, I have kept the faith:" },
  { r: "Hebrews 4:12", t: "For the word of God is quick, and powerful, and sharper than any twoedged sword, piercing even to the dividing asunder of soul and spirit, and of the joints and marrow, and is a discerner of the thoughts and intents of the heart." },
  { r: "Hebrews 10:23", t: "Let us hold fast the profession of our faith without wavering; (for he is faithful that promised;)" },
  { r: "Hebrews 11:1", t: "Now faith is the substance of things hoped for, the evidence of things not seen." },
  { r: "Hebrews 11:6", t: "But without faith it is impossible to please him: for he that cometh to God must believe that he is, and that he is a rewarder of them that diligently seek him." },
  { r: "Hebrews 12:2", t: "Looking unto Jesus the author and finisher of our faith;" },
  { r: "Hebrews 13:5", t: "...for he hath said, I will never leave thee, nor forsake thee." },
  { r: "Hebrews 13:8", t: "Jesus Christ the same yesterday, and to day, and for ever." },
  { r: "James 1:2-3", t: "My brethren, count it all joy when ye fall into divers temptations; Knowing this, that the trying of your faith worketh patience." },
  { r: "James 1:5", t: "If any of you lack wisdom, let him ask of God, that giveth to all men liberally, and upbraideth not; and it shall be given him." },
  { r: "James 1:17", t: "Every good gift and every perfect gift is from above, and cometh down from the Father of lights, with whom is no variableness, neither shadow of turning." },
  { r: "James 1:22", t: "But be ye doers of the word, and not hearers only, deceiving your own selves." },
  { r: "James 4:7", t: "Submit yourselves therefore to God. Resist the devil, and he will flee from you." },
  { r: "James 5:16", t: "...The effectual fervent prayer of a righteous man availeth much." },
  { r: "1 Peter 3:12", t: "For the eyes of the Lord are over the righteous, and his ears are open unto their prayers: but the face of the Lord is against them that do evil." },
  { r: "1 Peter 4:7", t: "But the end of all things is at hand: be ye therefore sober, and watch unto prayer." },
  { r: "1 Peter 5:6-7", t: "Humble yourselves therefore under the mighty hand of God, that he may exalt you in due time: Casting all your care upon him; for he careth for you." },
  { r: "2 Peter 1:21", t: "For the prophecy came not in old time by the will of man: but holy men of God spake as they were moved by the Holy Ghost." },
  { r: "1 John 1:9", t: "If we confess our sins, he is faithful and just to forgive us our sins, and to cleanse us from all unrighteousness." },
  { r: "1 John 3:22", t: "And whatsoever we ask, we receive of him, because we keep his commandments, and do those things that are pleasing in his sight." },
  { r: "1 John 4:4", t: "Ye are of God, little children, and have overcome them: because greater is he that is in you, than he that is in the world." },
  { r: "1 John 4:18", t: "There is no fear in love; but perfect love casteth out fear: because fear hath torment. He that feareth is not made perfect in love." },
  { r: "1 John 4:19", t: "We love him, because he first loved us." },
  { r: "1 John 5:15", t: "And if we know that he hear us, whatsoever we ask, we know that we have the petitions that we desired of him." },
  { r: "Jude 1:20", t: "But ye, beloved, building up yourselves on your most holy faith, praying in the Holy Ghost," },
  { r: "Revelation 1:3", t: "Blessed is he that readeth, and they that hear the words of this prophecy, and keep those things which are written therein: for the time is at hand." },
  { r: "Revelation 1:8", t: "I am Alpha and Omega, the beginning and the ending, saith the Lord, which is, and which was, and which is to come, the Almighty." },
  { r: "Revelation 3:20", t: "Behold, I stand at the door, and knock: if any man hear my voice, and open the door, I will come in to him, and will sup with him, and he with me." },
  { r: "Revelation 12:11", t: "And they overcame him by the blood of the Lamb, and by the word of their testimony; and they loved not their lives unto the death." },
  { r: "Revelation 21:4", t: "And God shall wipe away all tears from their eyes; and there shall be no more death, neither sorrow, nor crying, neither shall there be any more pain: for the former things are passed away." }
];
const VERSE_ROTATE_MS = 180000;   // a new verse every 3 minutes
let verseOrder = [], verseIdx = -1, lastVerseShown = -1, verseTimer = null, verseActive = false, fadeTimer = null;
function shuffledVerseOrder() {
  const arr = PRAYER_VERSES.map((_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
  if (arr.length > 1 && arr[0] === lastVerseShown) {
    const tmp = arr[0]; arr[0] = arr[1]; arr[1] = tmp;
  }
  return arr;
}
function pickNextVerse() {
  verseIdx++;
  if (verseIdx >= verseOrder.length) {
    verseOrder = shuffledVerseOrder();
    verseIdx = 0;
  }
  lastVerseShown = verseOrder[verseIdx];
  return PRAYER_VERSES[lastVerseShown];
}
function paintVerse(v) {
  $('pv-text').textContent = v.t.replace(/[:;,]$/, '');
  $('pv-ref').textContent = v.r + ' (KJV)';
  $('prayer-verse').classList.toggle('long', v.t.length > 150);
}
function nextVerse(manual) {
  $('prayer-verse').classList.add('fading');
  clearTimeout(fadeTimer);
  fadeTimer = setTimeout(() => { paintVerse(pickNextVerse()); $('prayer-verse').classList.remove('fading'); }, 900);
  if (manual) rotateVerses();
}
function rotateVerses() { clearInterval(verseTimer); verseTimer = setInterval(() => nextVerse(false), VERSE_ROTATE_MS); }
function syncVerse(active) {
  if (active === verseActive) return;
  verseActive = active;
  clearInterval(verseTimer);
  if (active) { paintVerse(pickNextVerse()); rotateVerses(); }
}

// ---------- Settings and backup ----------
const THEME_KEY = 'prayerTrackerTheme';
function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  document.querySelector('meta[name="color-scheme"]').setAttribute('content', t === 'dark' ? 'dark' : 'only light');
  document.querySelector('meta[name="theme-color"]').setAttribute('content', t === 'dark' ? '#040a10' : '#9fbcc9');
}
// Auto follows the phone's clock: day from 7am to 7pm, night otherwise
function themeChoice() { const t = store.get(THEME_KEY); return t === 'light' || t === 'dark' ? t : 'auto'; }
function wantedTheme() {
  const c = themeChoice(), h = new Date().getHours();
  return c !== 'auto' ? c : h >= 7 && h < 19 ? 'light' : 'dark';
}
// The light never changes in the middle of a prayer. It waits until the session ends.
function syncTheme() {
  if (hasSession() || wantedTheme() === currentTheme()) return;
  applyTheme(wantedTheme());
  paintDawn();
}
function setTheme(t) { store.set(THEME_KEY, t); applyTheme(wantedTheme()); paintDawn(); renderSettings(); }
function openSettings() { renderSettings(); openSheet('settings'); }
function renderSettings() {
  const theme = themeChoice(), snd = currentSound(), bell = store.get(BELL_KEY) === 'on' ? 'on' : 'off';
  $('theme-auto').className = theme === 'auto' ? 'active' : '';
  $('theme-dark').className = theme === 'dark' ? 'active' : '';
  $('theme-light').className = theme === 'light' ? 'active' : '';
  document.querySelectorAll('[data-snd]').forEach(b => { b.className = b.dataset.snd === snd ? 'active' : ''; });
  document.querySelectorAll('[data-bell]').forEach(b => { b.className = b.dataset.bell === bell ? 'active' : ''; });
  document.querySelectorAll('#settings .seg button').forEach(b => b.setAttribute('aria-pressed', b.className === 'active'));
  $('btn-sound').textContent = 'Sound: ' + snd;
  const age = backupAge();
  $('last-backup').textContent = age === null ? '' : age === 0 ? 'Last backup: today.' : 'Last backup: ' + plural(age, 'day') + ' ago.';
}
function backupDone(msg) { store.set(LAST_BACKUP_KEY, String(Date.now())); renderNudge(); renderSettings(); showToast(msg, 3500); }
function copyBackup() {
  const json = buildBackupJson();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(json).then(() => backupDone('Backup copied. Paste it into Notes to keep it safe.')).catch(() => legacyCopy(json));
  } else legacyCopy(json);
}
async function saveBackupFile() {
  const name = 'prayer-backup-' + toDateKey(new Date()) + '.json', json = buildBackupJson();
  // On a phone the share sheet can save straight to Files, which works inside a home screen app
  try {
    const file = new File([json], name, { type: 'application/json' });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] });
      backupDone('Backup saved.');
      return;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;   // closed without saving
  }
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  backupDone('Backup file sent to your downloads.');
}
function restoreFromFile(input) {
  const f = input.files[0];
  input.value = '';
  if (!f) return;
  const r = new FileReader();
  r.onload = () => { $('restore-text').value = r.result; restoreFromText(); };
  r.onerror = () => showToast('That file could not be read.');
  r.readAsText(f);
}
function restoreFromText() {
  const raw = $('restore-text').value.trim();
  if (!raw) { showToast('Paste your backup text into the box first'); return; }
  let data, incoming;
  try {
    data = JSON.parse(raw);
    incoming = Array.isArray(data) ? data : data.entries;
    if (!Array.isArray(incoming)) throw new Error('no entries');
  } catch (err) { showToast('That text is not a valid backup. Copy it again and retry.'); return; }
  const ids = new Set(entries.map(e => e.id)), merged = entries.slice();
  let added = 0, skipped = 0;
  incoming.forEach(item => {
    const e = normalizeEntry(item);
    if (!e) { skipped++; return; }
    if (!ids.has(e.id)) { merged.push(e); ids.add(e.id); added++; }
  });
  merged.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (!commit(merged)) return;
  if (data.yearGoals && typeof data.yearGoals === 'object') mergeYearGoals(data.yearGoals);
  else if (data.goalHours) mergeYearGoals({ [String(data.exportedAt || thisYear()).slice(0, 4)]: data.goalHours });
  saveYearGoals();
  goalHours = goalFor(thisYear());
  if (Number(data.dailyGoalHours) === 2 && dailyGoalHours < 2) { dailyGoalHours = 2; persistDailyGoal(); }
  renderAll();
  $('restore-text').value = '';
  closeSheet('settings');
  showToast((added === 1 ? '1 entry' : added + ' entries') + ' restored' + (skipped ? ', ' + skipped + ' unreadable' : ''), 3500);
}

// ---------- Start ----------
function renderAll() {
  if (treesDrawn !== -1) buildScene();
  updateTimerDisplay();
  renderTodayCards();
  renderSummary();
  renderCalendar();
  renderHistory();
  renderEntries();
}
let renderedDay = toDateKey(new Date());
function refreshForTime() {
  const today = toDateKey(new Date());
  if (today !== renderedDay) {
    renderedDay = today;
    const d = new Date(); calYear = d.getFullYear(); calMonth = d.getMonth(); calDay = null;
    loadGoal();
    setYear(thisYear());
  } else updateTimerDisplay();
  syncTheme();
  welcomeYear();
}

// ---------- The turn of the year ----------
// Shown once, the first time the app is open in a new year: last year's finished forest, then a fresh start.
let newGoal = BASELINE_GOAL_HOURS;
function welcomeYear() {
  const year = thisYear(), last = year - 1;
  if (Number(store.get(WELCOMED_KEY)) >= year || !entriesIn(last).length) return;
  if (hasSession() || document.querySelector('dialog[open]')) return;   // never interrupt prayer or writing
  const f = yearFacts(last);
  newGoal = goalFor(year);
  $('yt-year').textContent = last;
  $('yt-total').innerHTML = hmHtml(f.total);
  $('yt-line').textContent = 'in prayer, over ' + plural(f.days, 'day') + (f.total >= f.goal * 3600 ? '. You reached your goal.' : '.');
  $('yt-facts').textContent = plural(f.trees, 'tree') + ' grown \u00b7 best streak ' + plural(f.best, 'day') + (f.answered ? ' \u00b7 ' + f.answered + ' answered' : '');
  $('yt-goal-label').textContent = 'Your goal for ' + year;
  $('yt-begin').textContent = 'Begin ' + year;
  changeNewGoal(0);
  document.body.classList.add('turning');
  sceneYear = last;
  buildScene();
  setDawn(1);
  openSheet('yearturn');
  $('yearturn').scrollTop = 0;
}
function changeNewGoal(step) {
  newGoal = Math.min(Math.max(newGoal + step, BASELINE_GOAL_HOURS), MAX_GOAL_HOURS);
  $('yt-goal').textContent = newGoal + ' hours';
}
function beginYear() {
  store.set(WELCOMED_KEY, String(thisYear()));
  goalHours = newGoal;
  persistGoal();
  document.body.classList.remove('turning');
  closeSheet('yearturn');
  setYear(thisYear());
  go('today');
}
$('yearturn').addEventListener('cancel', ev => { ev.preventDefault(); beginYear(); });
setInterval(refreshForTime, 60000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (timerRunning) { recalcTimerSeconds(); keepAwake(true); }
  refreshForTime();
});
let resizeTimer = null;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if ($('scene').clientWidth !== sceneW || $('scene').clientHeight !== sceneH) buildScene(); }, 150);
});
// Tapping outside a sheet closes it
['form-sheet', 'settings'].forEach(id => $(id).addEventListener('click', ev => {
  if (ev.target !== $(id)) return;
  const b = $(id).getBoundingClientRect();
  if (ev.clientY < b.top || ev.clientY > b.bottom || ev.clientX < b.left || ev.clientX > b.right) { if (id !== 'form-sheet' || form.kind === 'session') closeSheet(id); }
}));

// ---------- Buttons ----------
// Buttons name their action in data-click, e.g. go('today'). Only the functions listed here can run,
// which lets the page forbid inline scripts altogether.
function dismissNudge() { nudgeDismissed = true; renderNudge(); }
function chooseFile() { $('restore-file').click(); }
const ACTIONS = { setYear, setDate, beginYear, changeNewGoal, beginPrayer, cancelTimer, chooseFile, clearDay, closeForm, closeSheet, copyBackup, cycleSound, deleteEntry, dismissNudge, go, keepPraying, leavePrayer, markAnswered, moveMonth, nextVerse, nudgeGoal, openDay, openEditForm, openLogForm, openManualForm, openSettings, pickDay, resetGoal, restoreFromText, returnToPrayer, saveBackupFile, saveEntry, saveGoal, setBell, setDailyGoal, setFilter, setHistory, setMinutes, setSound, setTheme, toggleEntry, toggleGoalEditor, togglePause };
document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-click]');
  if (!el || el.disabled) return;
  const call = /^(\w+)\((.*)\)$/.exec(el.dataset.click);
  if (!call || !Object.prototype.hasOwnProperty.call(ACTIONS, call[1])) return;
  const args = call[2] ? call[2].split(',').map(a => {
    a = a.trim();
    return a[0] === "'" ? a.slice(1, -1) : a === 'true' ? true : Number(a);
  }) : [];
  ACTIONS[call[1]](...args);
});
$('goal-slider').addEventListener('input', ev => onGoalSlide(ev.target.value));
$('search-box').addEventListener('input', renderEntries);
$('restore-file').addEventListener('change', ev => restoreFromFile(ev.target));

if ('serviceWorker' in navigator) {
  const updating = !!navigator.serviceWorker.controller;   // false on the very first visit
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    // Home screen apps can stay open for weeks, so look for a new version whenever this one is reopened
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updating && !hasSession() && !document.querySelector('dialog[open]')) location.reload();
  });
}

loadEntries();
loadGoal();
loadDailyGoal();
applyTheme(currentTheme());
buildScene();
go('today');
renderAll();
renderSettings();
restoreTimerState();
welcomeYear();
