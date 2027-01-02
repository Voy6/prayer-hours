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
// Without a list this covers the current year only, so streaks start again on 1 January
function computeStreaks(list) {
  const byDay = {};
  (list || entriesIn(thisYear())).forEach(e => { if (e.date) byDay[e.date] = (byDay[e.date] || 0) + e.seconds; });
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
  if (view === 'journey') renderYearCard();   // the hours passed move on by themselves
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
// A standing reminder of the hours prayed against the hours a year holds. In December it looks to the year ahead.
function hoursInYear(year) { return (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 3600000; }
function share(seconds, hours) {
  const p = Math.min(seconds / 36 / hours, 100);
  return p > 0 && p < 0.01 ? 'under 0.01%' : (p < 1 ? Math.round(p * 100) / 100 : Math.round(p * 10) / 10) + '%';
}
function renderYearHours() {
  const now = new Date(), year = now.getFullYear(), hours = y => hoursInYear(y).toLocaleString('en-US') + ' hours';
  const given = totalLogged(year);
  if (now.getMonth() === 11) {
    $('year-hours').textContent = hours(year + 1) + ' in ' + (year + 1);
    $('year-given').textContent = 'How many will you give to prayer?';
  } else {
    $('year-hours').textContent = formatHM(given) + ' of ' + hours(year);
    $('year-given').textContent = given < 60 ? 'How much of ' + year + ' will you give to prayer?' : share(given, hoursInYear(year)) + ' of ' + year + ' given to prayer';
  }
}
function renderYearCard() {
  const year = viewYear, all = hoursInYear(year), past = year !== thisYear(), prayed = totalLogged(year);
  const gone = past ? all : Math.min((Date.now() - new Date(year, 0, 1)) / 3600000, all), whole = Math.floor(gone);
  $('yc-title').textContent = 'The hours of ' + year;
  $('yc-total').textContent = formatHM(prayed) + ' of ' + all.toLocaleString('en-US') + 'h';
  $('yc-share').textContent = share(prayed, all) + ' of the year given to prayer';
  $('yc-gone').style.width = gone / all * 100 + '%';
  $('yc-prayed').style.width = Math.min(prayed / 36 / all, 100) + '%';
  $('yc-prayed').style.minWidth = prayed ? '4px' : '0';
  $('yc-note').textContent = past || whole < 1 ? '' : (whole === 1 ? '1 hour has' : whole.toLocaleString('en-US') + ' hours have') + ' passed so far. You prayed for ' + share(prayed, gone) + ' of that time.';
}
function renderTodayCards() {
  renderYearHours();
  const now = new Date(), today = toDateKey(now), days = secondsByDay(), monday = startOfWeek(now), goal = dailyGoalHours * 3600;
  const C = 2 * Math.PI * 15;
  let html = '', sum = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday); d.setDate(monday.getDate() + i);
    const key = toDateKey(d), lastYear = d.getFullYear() < now.getFullYear(), s = lastYear ? 0 : days[key] || 0, part = Math.min(s / goal, 1);
    if (key <= today) sum += s;
    html += '<div class="' + (part >= 1 ? 'met ' : '') + (key === today ? 'now' : key > today || lastYear ? 'future' : '') + '">' + WEEKDAY_SHORT[d.getDay()] +
      '<svg viewBox="0 0 36 36" role="img" aria-label="' + niceDate(key) + ', ' + formatHM(s) + '"><circle cx="18" cy="18" r="15"/>' +
      (part ? '<circle class="f" cx="18" cy="18" r="15" stroke-dasharray="' + C + '" stroke-dashoffset="' + C * (1 - part) + '"/>' : '') + '</svg><span class="num">' + d.getDate() + '</span></div>';
  }
  $('week-rings').innerHTML = html;
  $('week-line').textContent = formatHM(sum);
  const y = new Date(now); y.setDate(y.getDate() - 1);
  const start = getTrackingStartDate();
  $('yesterday-note').textContent = start && y.getFullYear() === now.getFullYear() && toDateKey(start) <= toDateKey(y) && !days[toDateKey(y)] ? 'You missed yesterday. Today is a fresh start.' : '';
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
function yearList() {
  return Array.from(new Set(entries.map(e => Number(e.date.slice(0, 4))).filter(y => y <= thisYear()).concat(thisYear()))).sort((a, b) => b - a);
}
function renderYears() {
  const years = yearList();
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
  renderYearCard();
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

  // Pace: average over the last 30 days, or since 1 January or the first entry if that is more recent
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const from = new Date(now); from.setDate(now.getDate() - 29);
  const start = getTrackingStartDate();
  const jan1 = new Date(now.getFullYear(), 0, 1);
  const since = laterDate(laterDate(from, jan1), start), sinceKey = toDateKey(since), nowKey = toDateKey(now);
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
    const begin = laterDate(laterDate(first, jan1), start), a = toDateKey(begin), set = new Set();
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
let journalYear = thisYear();   // the year shown in the journal, or 0 for all years
function setJournalYear(y) { journalYear = y; dayFilter = null; renderEntries(); }
function setFilter(s) { statusFilter = s; renderEntries(); }
function openDay(key) {
  dayFilter = key; journalYear = Number(key.slice(0, 4)); statusFilter = 'all'; $('search-box').value = '';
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
  const years = yearList();
  $('journal-years').hidden = years.length < 2;
  $('journal-years').innerHTML = years.concat(0).map(y => '<button class="' + (y === journalYear ? 'active' : '') + '" aria-pressed="' + (y === journalYear) + '" data-click="setJournalYear(' + y + ')">' + (y || 'All') + '</button>').join('');
  const pool = journalYear ? entriesIn(journalYear) : entries;
  const base = pool.filter(e => (!dayFilter || e.date === dayFilter) &&
    (!search || [e.prayed, e.revealed, e.learned, e.scripture, e.questions].join(' ').toLowerCase().includes(search)));
  const chip = (key, label, n) => '<button class="' + (statusFilter === key ? 'active' : '') + '" aria-pressed="' + (statusFilter === key) + '" data-click="setFilter(\'' + key + '\')">' + label + ' <span class="num">' + n + '</span></button>';
  $('chips').innerHTML = (dayFilter ? '<button class="active" data-click="clearDay()" aria-label="Clear day filter">' + niceDate(dayFilter) + ' &times;</button>' : '') + chip('all', 'All', base.length) +
    Object.keys(STATUS).map(k => chip(k, STATUS[k], base.filter(e => e.status === k).length)).join('');
  const list = base.filter(e => statusFilter === 'all' || e.status === statusFilter)
    .sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : (b.createdAt || 0) - (a.createdAt || 0));
  if (!list.length) {
    $('entries-list').innerHTML = '<p class="none">' + (!pool.length ? (entries.length ? 'Your ' + journalYear + ' journal begins with your next prayer.' : 'What you pray, hear and learn will be kept here.') : search ? 'No prayers match your search.' : 'Nothing here yet.') + '</p>' +
      (search && journalYear && years.length > 1 ? '<p style="text-align:center;margin-bottom:16px"><button class="link" data-click="setJournalYear(0)">Search all years</button></p>' : '');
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
// The verses themselves are in verses.js
const VERSION_KEY = 'prayerTrackerVersion';
const ONLINE_KEY = 'prayerTrackerOnlineVersion';
const VERSIONS = { KJV: 'King James', BSB: 'Berean Standard', WEB: 'World English', ASV: 'American Standard' };
// Copyrighted versions are not stored in the app. The link opens the same verse on a site licensed to show it.
const ONLINE = {
  NLT: 'New Living Translation', NIV: 'New International', NKJV: 'New King James', ESV: 'English Standard', NASB: 'New American Standard',
  AMP: 'Amplified', AMPC: 'Amplified Classic', MSG: 'The Message', TPT: 'The Passion Translation', CEV: 'Contemporary English', CEB: 'Common English', ERV: 'Easy-to-Read'
};
function currentVersion() { const v = store.get(VERSION_KEY); return VERSIONS[v] ? v : 'KJV'; }
function onlineVersion() { const v = store.get(ONLINE_KEY); return ONLINE[v] ? v : 'NLT'; }
function setVersion(v) {
  store.set(VERSION_KEY, v);
  if (lastVerseShown >= 0) paintVerse(PRAYER_VERSES[lastVerseShown]);
  renderHeaderVerse();
  renderSettings();
}
function cycleVersion() { const all = Object.keys(VERSIONS); setVersion(all[(all.indexOf(currentVersion()) + 1) % all.length]); }
function setOnlineVersion(v) {
  store.set(ONLINE_KEY, v);
  if (lastVerseShown >= 0) paintVerse(PRAYER_VERSES[lastVerseShown]);
  renderSettings();
}
function renderHeaderVerse() {
  const v = currentVersion();
  $('hv-text').textContent = HEADER_VERSE[v];
  $('hv-ref').textContent = HEADER_VERSE.r + ' (' + v + ')';
}
// The Passion Translation is not a complete Bible, so only books it is sure to have are linked. Others open in the NLT.
const TPT_BOOKS = { Psalm: 'PSA', Proverbs: 'PRO', Isaiah: 'ISA', Matthew: 'MAT', Mark: 'MRK', Luke: 'LUK', John: 'JHN', Acts: 'ACT', Romans: 'ROM',
  '1 Corinthians': '1CO', '2 Corinthians': '2CO', Galatians: 'GAL', Ephesians: 'EPH', Philippians: 'PHP', Colossians: 'COL', '1 Thessalonians': '1TH',
  '2 Thessalonians': '2TH', '1 Timothy': '1TI', '2 Timothy': '2TI', Titus: 'TIT', Hebrews: 'HEB', James: 'JAS', '1 Peter': '1PE', '2 Peter': '2PE',
  '1 John': '1JN', Jude: 'JUD', Revelation: 'REV' };
function onlineLink(ref) {
  let v = onlineVersion();
  const m = /^(.+) (\d+):([\d-]+)$/.exec(ref);
  if (v === 'TPT') {
    if (TPT_BOOKS[m[1]]) return { v, url: 'https://www.bible.com/bible/1849/' + TPT_BOOKS[m[1]] + '.' + m[2] + '.' + m[3] + '.TPT' };
    v = 'NLT';
  }
  return { v, url: 'https://www.biblegateway.com/passage/?search=' + encodeURIComponent(ref) + '&version=' + v };
}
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
  const version = currentVersion(), text = v[version], link = onlineLink(v.r);
  $('pv-text').textContent = text.replace(/[:;,]$/, '');
  $('pv-ref').textContent = v.r + ' (' + version + ')';
  $('prayer-verse').classList.toggle('long', text.length > 150);
  $('btn-online').href = link.url;
  $('btn-online').textContent = 'Open in ' + link.v;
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
  $('btn-version').textContent = currentVersion();
  $('set-version').value = currentVersion();
  $('set-online').value = onlineVersion();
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
    if (journalYear && journalYear !== d.getFullYear() && today.slice(5) === '01-01') journalYear = d.getFullYear();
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
  journalYear = thisYear();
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
const ACTIONS = { setJournalYear, cycleVersion, setYear, setDate, beginYear, changeNewGoal, beginPrayer, cancelTimer, chooseFile, clearDay, closeForm, closeSheet, copyBackup, cycleSound, deleteEntry, dismissNudge, go, keepPraying, leavePrayer, markAnswered, moveMonth, nextVerse, nudgeGoal, openDay, openEditForm, openLogForm, openManualForm, openSettings, pickDay, resetGoal, restoreFromText, returnToPrayer, saveBackupFile, saveEntry, saveGoal, setBell, setDailyGoal, setFilter, setHistory, setMinutes, setSound, setTheme, toggleEntry, toggleGoalEditor, togglePause };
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
[['set-version', VERSIONS, setVersion], ['set-online', ONLINE, setOnlineVersion]].forEach(([id, list, set]) => {
  Object.keys(list).forEach(k => $(id).add(new Option(list[k] + ' (' + k + ')', k)));
  $(id).addEventListener('change', ev => set(ev.target.value));
});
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
renderHeaderVerse();
go('today');
renderAll();
renderSettings();
restoreTimerState();
welcomeYear();
