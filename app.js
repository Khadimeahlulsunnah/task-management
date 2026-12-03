(function () {
'use strict';

/* ================= tiny helpers ================= */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
class Raw { constructor(s) { this.s = s; } }
const raw = s => new Raw(s);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const part = x => x instanceof Raw ? x.s : Array.isArray(x) ? x.map(part).join('') : (x === false || x == null) ? '' : esc(x);
const h = (st, ...v) => new Raw(st.reduce((o, s, i) => o + s + (i < v.length ? part(v[i]) : ''), ''));
const mount = (el, r) => { if (!el) return; if (r instanceof Raw) el.innerHTML = r.s; else el.textContent = String(r == null ? '' : r); };

const mem = {};
const store = {
  get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return mem[k] || ''; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { mem[k] = v; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { delete mem[k]; } }
};
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/* ================= theme & density (New Ui dark mode + compact) ================= */
const darkMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function applyPrefs() {
  const mode = store.get('tm.theme') || 'auto';
  const isDark = mode === 'dark' || (mode === 'auto' && !!(darkMedia && darkMedia.matches));
  document.documentElement.dataset.dark = String(isDark);
  const density = store.get('tm.density') || 'comfortable';
  document.documentElement.dataset.density = density;
  const metaTheme = $('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
}
if (darkMedia && darkMedia.addEventListener) {
  darkMedia.addEventListener('change', () => { if ((store.get('tm.theme') || 'auto') === 'auto') applyPrefs(); });
}

/* ================= dates ================= */
const pad = n => String(n).padStart(2, '0');
const todayKey = () => (S.boot && S.boot.today) ? S.boot.today : keyOf(new Date());
const toDate = s => { const p = String(s || '').split('-').map(Number); return (p.length === 3 && p[0] && p[1] && p[2]) ? new Date(p[0], p[1] - 1, p[2]) : null; };
const keyOf = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const addDaysKey = (baseKey, n) => { const d = toDate(baseKey) || new Date(); d.setDate(d.getDate() + n); return keyOf(d); };
const dayDiff = s => { const d = toDate(s), t = toDate(todayKey()); return (d && t) ? Math.round((d - t) / 864e5) : 0; };
const fmtDate = s => { if (!s) return 'No due date'; const d = toDate(s); if (!d) return s; return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); };
const fmtFullDate = s => { if (!s) return 'No due date'; const d = toDate(s); return d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : s; };
const toDmy = ymd => { const d = toDate(ymd); return d ? pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() : ''; };
function parseDmyOrYmd(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) {
    const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    return (d.getFullYear() === Number(m[3]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[1])) ? keyOf(d) : null;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return (d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3])) ? keyOf(d) : null;
  }
  return null;
}
function dueText(t) {
  if (!t.Due) return 'No due date';
  if (t.Status === 'Completed') return t.Completed ? 'Completed ' + fmtDate(t.Completed.slice(0, 10)) : 'Completed · Due ' + fmtDate(t.Due);
  const d = dayDiff(t.Due);
  if (d < 0) return Math.abs(d) === 1 ? '1 day overdue' : Math.abs(d) + ' days overdue';
  if (d === 0) return 'Due today';
  if (d === 1) return 'Due tomorrow';
  if (d < 7) return 'Due in ' + d + ' days';
  return 'Due ' + fmtDate(t.Due);
}
function groupOf(t) {
  if (t.Status === 'Completed') return 'Completed';
  if (!t.Due) return 'No due date';
  const d = dayDiff(t.Due);
  return d < 0 ? 'Overdue' : d === 0 ? 'Due today' : d < 7 ? 'This week' : 'Later';
}
const initials = n => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase();
const statusTag = s => h`<span class="tag ${s === 'Completed' ? 'green' : ''}">${s}</span>`;
const dueTone = t => t.Status === 'Completed' ? 'green' : (t.Overdue || (t.Due && dayDiff(t.Due) <= 0)) ? 'red' : '';
const ackUrgent = t => !!(t.NeedsAck && (t.Overdue || (t.Due && dayDiff(t.Due) <= 1)));
const priBadge = p => {
  const pr = p || 'Normal';
  const tone = (pr === 'Urgent' || pr === 'High') ? 'red' : '';
  return h`<span class="tag ${tone}">${pr}</span>`;
};
const taskOrigin = t => t.SelfAssigned ? 'Personal task' : (t.GivenByNazim ? 'Assigned by Nazim ' + t.AssignedByName : 'Assigned by ' + t.AssignedByName);
const safeTaskTitle = t => t.DecryptLocked ? 'Confidential task (locked)' : t.Title;

/* ================= Inline Custom Calendar Picker (from New Ui) ================= */
function dateCalPopH(id) {
  return h`<div id="${id}-cal" class="calendar-pop" role="group" aria-label="Choose due date" hidden>
      <div class="monthbar">
        <strong id="${id}-mname" aria-live="polite"></strong>
        <div class="actions" style="gap:4px">
          <button type="button" class="month-nav" id="${id}-prev" aria-label="Previous month">‹</button>
          <button type="button" class="month-nav" id="${id}-next" aria-label="Next month">›</button>
        </div>
      </div>
      <div class="weekdays" aria-hidden="true"><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span><span>Su</span></div>
      <div id="${id}-dates" class="dates"></div>
      <div class="shortcuts">
        <button class="shortcut" type="button" data-caldays="0">Today</button>
        <button class="shortcut" type="button" data-caldays="1">Tomorrow</button>
        <button class="shortcut" type="button" data-caldays="2">In 2 days</button>
        <button class="shortcut" type="button" data-caldays="7">Next week</button>
      </div>
    </div>`;
}
function dateFieldH(id, label, ymdValue, opt) {
  const dmy = toDmy(ymdValue || todayKey());
  if (opt && opt.compact) {
    return h`<div class="date-field qa-date" id="${id}-wrap">
      <div class="date-input">
        <input id="${id}" type="text" value="${dmy}" placeholder="DD/MM/YYYY" autocomplete="off" required aria-label="${label || 'Due date'}">
        <button type="button" class="calendar-trigger" data-calbtn="${id}" aria-label="Choose due date" aria-controls="${id}-cal" aria-expanded="false">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="15" rx="3"/><path d="M8 3.5v4m8-4v4m-12 3h16"/></svg>
        </button>
      </div>
      ${dateCalPopH(id)}
    </div>`;
  }
  return h`<div class="field date-field" id="${id}-wrap">
    <label for="${id}">${label}</label>
    <div class="date-input">
      <input id="${id}" type="text" value="${dmy}" placeholder="DD/MM/YYYY" autocomplete="off" required aria-describedby="${id}-err">
      <button type="button" class="calendar-trigger" data-calbtn="${id}" aria-label="Choose due date" aria-controls="${id}-cal" aria-expanded="false">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="15" rx="3"/><path d="M8 3.5v4m8-4v4m-12 3h16"/></svg>
      </button>
    </div>
    <div class="quick-dates" role="group" aria-label="Quick due date">
      <button class="shortcut" type="button" data-qdays="0">Today</button>
      <button class="shortcut" type="button" data-qdays="1">Tomorrow</button>
      <button class="shortcut" type="button" data-qdays="2">In 2 days</button>
      <button class="shortcut" type="button" data-qdays="7">Next week</button>
    </div>
    <small class="field-err" id="${id}-err"></small>
    ${dateCalPopH(id)}
  </div>`;
}
function bindDatePicker(id, onPick) {
  const inp = $('#' + id), cal = $('#' + id + '-cal'), wrap = $('#' + id + '-wrap');
  const btn = $('[data-calbtn="' + id + '"]');
  if (!inp || !cal || !wrap || !btn) return;
  const minD = toDate(todayKey()) || new Date();
  let cursor = new Date(minD.getFullYear(), minD.getMonth(), minD.getDate());
  const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });
  const fullFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  function syncQuickChips() {
    const curYmd = parseDmyOrYmd(inp.value) || '';
    const baseYmd = keyOf(minD);
    $$('[data-qdays]', wrap).forEach(b => {
      const target = addDaysKey(baseYmd, Number(b.dataset.qdays));
      b.setAttribute('aria-pressed', String(curYmd === target));
    });
  }
  function draw() {
    const y = cursor.getFullYear(), m = cursor.getMonth(), first = new Date(y, m, 1);
    const selKey = parseDmyOrYmd(inp.value);
    const prevBtn = $('#' + id + '-prev');
    $('#' + id + '-mname').textContent = monthFmt.format(first);
    if (prevBtn) prevBtn.disabled = (y === minD.getFullYear() && m <= minD.getMonth());
    const box = $('#' + id + '-dates');
    box.innerHTML = '';
    const last = new Date(y, m + 1, 0).getDate();
    for (let day = 1; day <= last; day++) {
      const dt = new Date(y, m, day), dk = keyOf(dt);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'day';
      b.textContent = String(day);
      b.disabled = dt < minD;
      if (day === 1) b.style.gridColumnStart = String((first.getDay() + 6) % 7 + 1);
      b.setAttribute('aria-label', fullFmt.format(dt));
      b.setAttribute('aria-pressed', String(selKey === dk));
      if (dk === keyOf(minD)) b.setAttribute('aria-current', 'date');
      b.tabIndex = day === cursor.getDate() ? 0 : -1;
      b.onclick = () => choose(dt);
      box.appendChild(b);
    }
  }
  function hide(ret) { cal.hidden = true; btn.setAttribute('aria-expanded', 'false'); if (ret) inp.focus(); }
  function show(focusDay) {
    const sel = toDate(parseDmyOrYmd(inp.value));
    cursor = (sel && sel >= minD) ? sel : new Date(minD.getFullYear(), minD.getMonth(), minD.getDate());
    draw(); cal.hidden = false; btn.setAttribute('aria-expanded', 'true');
    if (focusDay) { const f = $('#' + id + '-dates [tabindex="0"]'); if (f) f.focus(); }
  }
  function choose(dt, keepFocusOnChip) {
    inp.value = dt ? toDmy(keyOf(dt)) : '';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    syncQuickChips();
    if (!cal.hidden) hide(!keepFocusOnChip);
    if (onPick) onPick(dt ? keyOf(dt) : '');
  }
  function pickOffset(days, fromChip) {
    const dt = new Date(minD.getFullYear(), minD.getMonth(), minD.getDate());
    dt.setDate(dt.getDate() + Number(days));
    choose(dt, fromChip);
  }
  function moveMonth(off) {
    const end = new Date(cursor.getFullYear(), cursor.getMonth() + off + 1, 0);
    cursor = new Date(end.getFullYear(), end.getMonth(), Math.min(cursor.getDate(), end.getDate()));
    if (cursor < minD) cursor = new Date(minD.getFullYear(), minD.getMonth(), minD.getDate());
    draw();
  }
  $('#' + id + '-prev').onclick = () => moveMonth(-1);
  $('#' + id + '-next').onclick = () => moveMonth(1);
  btn.onclick = () => cal.hidden ? show(true) : hide(true);
  inp.onclick = () => show(false);
  inp.addEventListener('input', () => { syncQuickChips(); if (!cal.hidden) draw(); const parsed = parseDmyOrYmd(inp.value); if (onPick && (parsed || !inp.value.trim())) onPick(parsed || ''); });
  inp.onkeydown = e => { if (e.key === 'ArrowDown') { e.preventDefault(); show(true); } else if (e.key === 'Escape' && !cal.hidden) { e.preventDefault(); hide(true); } };
  $('#' + id + '-dates').onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); choose(cursor); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(true); return; }
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (delta) {
      e.preventDefault();
      const nx = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + delta);
      cursor = nx < minD ? new Date(minD.getFullYear(), minD.getMonth(), minD.getDate()) : nx;
      draw();
      const f = $('#' + id + '-dates [tabindex="0"]'); if (f) f.focus();
    }
  };
  $$('[data-qdays]', wrap).forEach(b => { b.onclick = () => pickOffset(b.dataset.qdays, true); });
  $$('[data-caldays]', cal).forEach(b => { b.onclick = () => pickOffset(b.dataset.caldays, false); });
  wrap._calHide = () => { if (!cal.hidden) hide(false); };
  syncQuickChips();
}

/* ================= state & server bridge ================= */
const S = {
  token: '', boot: null, view: 'mine',
  taskView: { mine: store.get('tm.v.mine') || 'board', findtasks: store.get('tm.v.find') || 'list' },
  calMonth: { mine: '', findtasks: '', dashboard: '' },
  calDay: { mine: '', findtasks: '', dashboard: '' },
  filters: { mine: {}, findtasks: {} },
  data: { mine: null, team: null },
  older: { mine: { beforeMs: 0, excludeIds: [], exhausted: false }, team: { beforeMs: 0, excludeIds: [], exhausted: false } },
  followSort: 'reason', followQuery: '',
  teamBoardQuery: '', teamBoardOwner: '',
  seq: {}, fresh: {},
  selected: { findtasks: new Set() },
  adminSel: { people: new Set(), templates: new Set(), roles: new Set(), locations: new Set() },
  openId: '', openTask: null, historyCache: {},
  assignDraft: { assignees: new Set(), titles: [], titleInput: '', notes: '', due: '', priority: 'Normal', notify: true, tpl: {}, searchPeople: '', searchTpl: '' },
  dashboard: null, dashFilters: {}, dashSeq: 0, dashTab: 'overview', dashGroup: 'Person', dashFilterOpen: false, dashSearch: '',
  workloadOwner: '', workloadSearch: '',
  mailTab: 'Summaries', mailData: null, mailManagerSearch: '', mailManagers: [], mailManagerCodes: new Set(), mailManagerLoaded: false,
  adminTab: 'overview', admin: {},
  importType: 'people', importMeta: null, importPreview: null, importResult: null, importFileName: '',
  pick: {}, quickDue: '', quickTitle: '', quickSaving: false, findMoreOpen: false
};
const AUTH_ERR_CODES = new Set(['AUTH_REQUIRED', 'ACCOUNT_INACTIVE', 'SESSION_EXPIRED']);
const isAuthError = obj => !!(obj && AUTH_ERR_CODES.has(obj.errCode || obj.code));
let inflight = 0;

function bar(d) { inflight = Math.max(0, inflight + d); const b = $('#bar'); if (b) b.classList.toggle('on', inflight > 0); }
function pulseEnter(el, cls) {
  if (!el) return;
  const k = cls || 'view-enter';
  el.classList.remove(k); void el.offsetWidth; el.classList.add(k);
}
function toast(msg, bad, action) {
  const box = $('#toasts'); if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  const span = document.createElement('span'); span.textContent = String(msg || '');
  el.appendChild(span);
  const dismiss = () => {
    if (!el.parentNode || el.classList.contains('is-out')) return;
    el.classList.add('is-out');
    setTimeout(() => { if (el.parentNode) el.remove(); }, 180);
  };
  if (action && action.label && action.onClick) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn sm'; b.textContent = action.label;
    b.onclick = () => { el.remove(); action.onClick(); };
    el.appendChild(b);
  }
  box.appendChild(el);
  setTimeout(dismiss, action ? 6500 : 4000);
}
async function busy(btn, fn) {
  if (!btn) return fn();
  if (btn.disabled) return;
  const orig = btn.textContent;
  btn.disabled = true;
  if (btn.dataset && btn.dataset.busy) btn.textContent = btn.dataset.busy + '…';
  try { return await fn(); }
  finally { btn.disabled = false; btn.textContent = orig; }
}
function api(name, ...args) {
  bar(1);
  return new Promise(async (resolve, reject) => {
    try {
      if (window.FirebaseBackend && typeof window.FirebaseBackend[name] === 'function') {
        const r = await window.FirebaseBackend[name](...args);
        bar(-1);
        if (r && r.newToken) S.token = r.newToken;
        if (r && r.ok === false && Array.isArray(r.errors)) resolve(r);
        else if (r && r.ok === false) {
          const e = new Error(r.error || 'Something went wrong.');
          e.errCode = r.errCode || '';
          e.needsRecovery = !!r.needsRecovery;
          e.auth = !!S.token && isAuthError(r);
          if (e.auth) forceLogout(e.message);
          reject(e);
        } else resolve(r);
        return;
      }
      bar(-1);
      reject(new Error('Service for ' + name + ' is not ready. Check firebase-config.js.'));
    } catch (err) {
      bar(-1);
      const e = err instanceof Error ? err : new Error(String(err && err.message ? err.message : err || 'Request failed.'));
      if (err && err.errCode && !e.errCode) e.errCode = err.errCode;
      e.auth = !!S.token && isAuthError(e);
      if (e.auth) forceLogout(e.message);
      reject(e);
    }
  });
}

function resetSessionState() {
  store.del('tm.token');
  S.token = ''; S.boot = null; S.data = { mine: null, team: null };
  S.older = { mine: { beforeMs: 0, excludeIds: [], exhausted: false }, team: { beforeMs: 0, excludeIds: [], exhausted: false } };
  S.fresh = {}; S.seq = {}; S.openId = ''; S.openTask = null; S.historyCache = {};
  S.selected.findtasks.clear();
  Object.keys(S.adminSel).forEach(k => S.adminSel[k].clear());
  S.dashboard = null; S.dashFilters = {}; S.mailData = null;
  S.mailManagers = []; S.mailManagerCodes = new Set(); S.mailManagerLoaded = false;
  S.admin = {}; S.importPreview = null; S.importResult = null; S.quickDue = ''; S.quickTitle = ''; S.quickSaving = false;
  S.findMoreOpen = false; S.filters = { mine: {}, findtasks: {} }; S.followQuery = ''; S.teamBoardQuery = ''; S.teamBoardOwner = '';
  S.calDay = { mine: '', findtasks: '', dashboard: '' };
}
function forceLogout(msg) {
  resetSessionState(); closeDrawer(true); closeCommandPalette();
  if (window.FirebaseBackend && window.FirebaseBackend.apiSignOut) window.FirebaseBackend.apiSignOut().catch(() => {});
  showLogin(msg);
}
async function signOut(allDevices) {
  try {
    if (allDevices && S.token) await api('apiSignOutEverywhere', S.token);
    else if (window.FirebaseBackend && window.FirebaseBackend.apiSignOut) await window.FirebaseBackend.apiSignOut();
  } catch (e) {}
  resetSessionState(); closeDrawer(true); closeCommandPalette();
  showLogin(allDevices ? 'Signed out on all devices.' : '');
}

/* ================= shared read-saving list & local sync ================= */
function adjustCacheCounts(d, prevStatus, prevOverdue, nextStatus, nextOverdue, prevPrio, nextPrio) {
  if (!d || !d.counts) return;
  if (prevStatus == null && nextStatus != null) d.counts.All = (d.counts.All || 0) + 1;
  else if (prevStatus != null && nextStatus == null) d.counts.All = Math.max(0, (d.counts.All || 0) - 1);
  if (prevStatus && prevStatus !== nextStatus && d.counts[prevStatus] != null) d.counts[prevStatus] = Math.max(0, d.counts[prevStatus] - 1);
  if (nextStatus && prevStatus !== nextStatus) d.counts[nextStatus] = (d.counts[nextStatus] || 0) + 1;
  if (prevOverdue && !nextOverdue && d.counts.Overdue != null) d.counts.Overdue = Math.max(0, d.counts.Overdue - 1);
  else if (!prevOverdue && nextOverdue) d.counts.Overdue = (d.counts.Overdue || 0) + 1;
  if (d.counts.priority) {
    const wasOpen = prevStatus != null && prevStatus !== 'Completed';
    const isOpen = nextStatus != null && nextStatus !== 'Completed';
    const pp = prevPrio || 'Normal', np = nextPrio || pp;
    if (wasOpen && (!isOpen || pp !== np)) d.counts.priority[pp] = Math.max(0, (d.counts.priority[pp] || 0) - 1);
    if (isOpen && (!wasOpen || pp !== np)) d.counts.priority[np] = (d.counts.priority[np] || 0) + 1;
  }
}
function taskMatchesFilter(t, f) {
  if (!f) return true;
  if (f.status && t.Status !== f.status) return false;
  if (f.overdue && !t.Overdue) return false;
  if (f.priority && (t.Priority || 'Normal') !== f.priority) return false;
  if (f.region || f.state || f.division) {
    const person = (!t.Region || !t.State || !t.Division) && S.boot.people?.find(p => p.c === t.AssignedTo);
    if (f.region && (t.Region || person?.g) !== f.region) return false;
    if (f.state && (t.State || person?.s) !== f.state) return false;
    if (f.division && (t.Division || person?.d) !== f.division) return false;
  }
  if (f.employee && String(t.AssignedTo) !== f.employee) return false;
  if (f.search) {
    const s = String(f.search).toLowerCase();
    if (![t.Title, t.Description, t.TaskID, t.AssignedTo, t.AssignedToName].join(' ').toLowerCase().includes(s)) return false;
  }
  return true;
}
function findTask(id) {
  for (const k of ['mine', 'team', 'findtasks']) {
    const d = S.data[k]; const hit = d && d.tasks && d.tasks.find(x => x.TaskID === id);
    if (hit) return hit;
  }
  if (S.dashboard) {
    const pools = [S.dashboard.drilldown && S.dashboard.drilldown.tasks, S.dashboard.calendarTasks, S.dashboard.topOverdue, S.dashboard.dueTodayList, S.dashboard.awaitingConfirmList];
    for (const p of pools) { const hit = Array.isArray(p) && p.find(x => x.TaskID === id); if (hit) return hit; }
  }
  return S.openTask && S.openTask.TaskID === id ? S.openTask : null;
}
function syncMyNavBadge() {
  const cnt = ((S.data.mine && S.data.mine.tasks) || []).filter(t => t.NeedsAck).length;
  ['#nav-badge-mine', '#bb-badge-mine'].forEach(sel => {
    const b = $(sel); if (!b) return;
    b.textContent = String(cnt);
    b.hidden = cnt === 0;
  });
}
function rerenderCurrentTaskView(movedId) {
  syncMyNavBadge();
  if (S.view === 'mine') renderMyTasks(movedId);
  else if (S.view === 'followups') paintFollowUpResults();
  else if (S.view === 'teamboard') renderTeamBoard(movedId);
  else if (S.view === 'findtasks') renderFindResults(movedId);
  else if (S.view === 'workload') paintWorkloadBody();
}
function applyStatusLocal(t, status, markReceived) {
  const nextOverdue = status !== 'Completed' && !!t.Due && dayDiff(t.Due) < 0;
  const compStamp = status === 'Completed' ? todayKey() + ' 00:00' : '';
  const recStamp = markReceived ? (t.ReceivedAt || todayKey() + ' 00:00') : t.ReceivedAt;
  for (const k of ['mine', 'team', 'findtasks']) {
    const d = S.data[k];
    const hit = d && d.tasks && d.tasks.find(x => x.TaskID === t.TaskID);
    if (hit) {
      adjustCacheCounts(d, hit.Status, !!hit.Overdue, status, nextOverdue, hit.Priority, hit.Priority);
      hit.Status = status; hit.Overdue = nextOverdue; hit.Completed = compStamp;
      if (markReceived) { hit.ReceivedAt = recStamp; hit.NeedsAck = false; }
      S.fresh[k] = Date.now();
    }
  }
  t.Status = status; t.Overdue = nextOverdue; t.Completed = compStamp;
  if (markReceived) { t.ReceivedAt = recStamp; t.NeedsAck = false; }
  if (S.openTask && S.openTask.TaskID === t.TaskID) Object.assign(S.openTask, { Status: status, Overdue: nextOverdue, Completed: compStamp, ReceivedAt: recStamp, NeedsAck: t.NeedsAck });
}
function patchLocalTask(patch, movedId) {
  if (!patch || !patch.TaskID) return;
  const id = patch.TaskID;
  for (const k of ['mine', 'team', 'findtasks']) {
    const d = S.data[k]; if (!d || !Array.isArray(d.tasks)) continue;
    const idx = d.tasks.findIndex(x => x.TaskID === id);
    if (idx >= 0) {
      const cur = d.tasks[idx];
      if ((k === 'mine' && patch.Mine === false) || (k !== 'mine' && patch.Mine === true)) {
        d.tasks.splice(idx, 1); d.total = Math.max(0, (d.total || 1) - 1);
        adjustCacheCounts(d, cur.Status, !!cur.Overdue, null, false, cur.Priority, null);
      } else {
        const merged = Object.assign({}, cur, patch);
        merged.Overdue = patch.Overdue !== undefined ? !!patch.Overdue : (merged.Status !== 'Completed' && !!merged.Due && dayDiff(merged.Due) < 0);
        adjustCacheCounts(d, cur.Status, !!cur.Overdue, merged.Status, merged.Overdue, cur.Priority, merged.Priority);
        d.tasks[idx] = merged;
      }
      S.fresh[k] = Date.now();
    } else if (((k === 'mine' && patch.Mine === true) || (k !== 'mine' && patch.Mine === false)) && patch.Title) {
      const added = Object.assign({}, patch);
      adjustCacheCounts(d, null, false, added.Status, !!added.Overdue, null, added.Priority);
      const fk = k === 'findtasks' ? S.filters.findtasks : null;
      if (taskMatchesFilter(added, fk)) { d.tasks.unshift(added); d.total = (d.total || 0) + 1; }
      S.fresh[k] = Date.now();
    }
  }
  if (S.openTask && S.openTask.TaskID === id) Object.assign(S.openTask, patch);
  S.dashboard = null; // Recomputed from cached tasks on next Dashboard/Workload open (0 Firestore reads)
  rerenderCurrentTaskView(movedId || '');
}
function insertLocalTasks(list) {
  if (!Array.isArray(list) || !list.length) return false;
  for (const k of ['mine', 'team', 'findtasks']) {
    const d = S.data[k]; if (!d || !Array.isArray(d.tasks)) continue;
    const seen = new Set(d.tasks.map(x => x.TaskID));
    const fk = k === 'findtasks' ? S.filters.findtasks : null;
    const toPrepend = [];
    for (let i = list.length - 1; i >= 0; i--) {
      const t = list[i];
      if (!t || !t.TaskID || seen.has(t.TaskID)) continue;
      if (k === 'mine' && !t.Mine) continue;
      if (k !== 'mine' && t.Mine) continue;
      seen.add(t.TaskID);
      adjustCacheCounts(d, null, false, t.Status, !!t.Overdue, null, t.Priority);
      if (taskMatchesFilter(t, fk)) { toPrepend.push(t); d.total = (d.total || 0) + 1; }
    }
    if (toPrepend.length) d.tasks = toPrepend.reverse().concat(d.tasks);
    S.fresh[k] = Date.now();
  }
  S.dashboard = null;
  rerenderCurrentTaskView();
  return true;
}
function removeLocalTask(id) {
  if (!id) return;
  for (const k of ['mine', 'team', 'findtasks']) {
    const d = S.data[k]; if (!d || !Array.isArray(d.tasks)) continue;
    const idx = d.tasks.findIndex(x => x.TaskID === id);
    if (idx >= 0) {
      const [rem] = d.tasks.splice(idx, 1);
      d.total = Math.max(0, (d.total || 1) - 1);
      adjustCacheCounts(d, rem.Status, !!rem.Overdue, null, false, rem.Priority, null);
      S.fresh[k] = Date.now();
    }
  }
  S.selected.findtasks.delete(id);
  if (S.openTask && S.openTask.TaskID === id) S.openTask = null;
  S.dashboard = null;
  rerenderCurrentTaskView();
}
async function loadList(scope, opt) {
  opt = opt || {};
  const seq = S.seq[scope] = (S.seq[scope] || 0) + 1, d = S.data[scope];
  const session = S.boot;
  const f = { scope, offset: opt.append && d ? d.nextOffset : 0 };
  if (opt.forceRefresh) f.forceRefresh = true;
  if (!opt.silent && !opt.append && !S.data[scope]) rerenderCurrentTaskView();
  try {
    const r = await api('apiListTasks', S.token, f);
    if (session !== S.boot || seq !== S.seq[scope]) return;
    if (opt.append && d) {
      const seen = new Set(d.tasks.map(x => x.TaskID));
      S.data[scope] = Object.assign({}, r, { tasks: d.tasks.concat((r.tasks || []).filter(x => !seen.has(x.TaskID))) });
    } else {
      S.data[scope] = r;
    }
    if (scope === 'team' && !opt.append) S.data.findtasks = null;
    S.fresh[scope] = Date.now();
    rerenderCurrentTaskView();
  } catch (e) {
    if (!e.auth && seq === S.seq[scope]) toast(e.message, true);
  }
}
async function ensureTeamFresh(force) {
  const age = Date.now() - (S.fresh.team || 0);
  if (force || !S.data.team || age > 60000) await loadList('team', { silent: !!S.data.team, forceRefresh: !!force });
}
async function loadOlderCompleted(scope, btn) {
  const d = S.data[scope]; if (!d) return;
  const old = S.older[scope] || (S.older[scope] = { beforeMs: 0, excludeIds: [], exhausted: false });
  await busy(btn, async () => {
    try {
      const r = await api('apiListOlderCompleted', S.token, { scope, beforeMs: old.beforeMs || 0, excludeIds: old.excludeIds || [] });
      if (S.data[scope] !== d) return;
      if (scope === 'team') S.data.findtasks = null;
      const seen = new Set((d.tasks || []).map(x => x.TaskID));
      const added = (r.tasks || []).filter(x => !seen.has(x.TaskID));
      if (added.length) {
        d.tasks = d.tasks.concat(added);
        if (scope === 'team') d.tasks.sort((x, y) => String(x.AssignedToName).localeCompare(String(y.AssignedToName)) || String(x.Title).localeCompare(String(y.Title)));
        d.total = Math.max(d.total || 0, d.tasks.length);
        added.forEach(x => adjustCacheCounts(d, null, false, x.Status, !!x.Overdue, null, x.Priority));
      }
      old.beforeMs = r.nextBeforeMs || old.beforeMs;
      old.excludeIds = r.nextExcludeIds || [];
      old.exhausted = !r.hasMoreOlder;
      toast(added.length ? `Loaded ${added.length} older completed task(s).` : 'No more older completed tasks.');
      rerenderCurrentTaskView();
    } catch (e) { if (!e.auth) toast(e.message, true); }
  });
}

/* ================= Login, Forgot Password, Vault Unlock & Bootstrap ================= */
function showLogin(msg) {
  mount($('#root'), h`<main class="login-page">
    <section class="identity" aria-label="Task Management">
      <div class="monogram" aria-hidden="true">TM</div>
      <p class="wordmark" aria-hidden="true"><span>Task</span> <span>Management</span></p>
      <div class="art" aria-hidden="true"><div class="stack-art"><div class="plate base"></div><div class="plate middle"></div><div class="plate top"><div class="binding"><i></i><b></b></div><div class="taskline done"><i></i><b></b></div><div class="taskline"><i></i><b></b></div><div class="taskline"><i></i><b></b></div></div></div></div>
    </section>
    <section class="signin" aria-label="Sign in">
      <div class="form-wrap">
        <form id="login-form" data-form="login" novalidate>
          <h1>Sign in</h1>
          <p class="intro">Access your encrypted task workspace.</p>
          <div class="field"><label for="li-id">Email or employee code</label><input id="li-id" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="100" placeholder="you@company.com or 10001" required autofocus><p class="field-err" id="li-id-err"></p></div>
          <div class="field"><label for="li-pw">Password</label><div class="pw-wrap"><input id="li-pw" type="password" autocomplete="current-password" maxlength="100" required><button class="pw-toggle" type="button" data-act="togglepw" aria-label="Show password">Show</button></div><p class="field-err" id="li-pw-err"></p></div>
          <div style="display:flex;justify-content:flex-end;margin:-6px 0 8px"><button type="button" class="link" style="font-size:13px" data-act="forgotpw">Forgot password?</button></div>
          <div id="li-err" class="notice bad" role="alert" ${msg ? '' : 'hidden'}>${msg || ''}</div>
          <button class="btn primary login-btn" type="submit" data-busy="Signing in"><span>Sign in</span><span aria-hidden="true">→</span></button>
        </form>
        <form id="forgot-form" data-form="forgotpw" hidden novalidate>
          <h1>Reset password</h1>
          <p class="intro">Enter your Employee Code or email address to receive a reset link.</p>
          <div class="field"><label for="fp-id">Email or employee code</label><input id="fp-id" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="100" placeholder="you@company.com or 10001" required></div>
          <p class="hint" style="margin-bottom:14px">Note: If you reset a forgotten password on a new device without a cached vault key, use your saved Recovery Key after signing in to unlock older confidential tasks.</p>
          <div id="fp-msg" class="notice" role="status" hidden></div>
          <div class="actions">
            <button type="submit" class="btn primary" data-busy="Sending">Send reset link</button>
            <button type="button" class="btn" data-act="backlogin">Back to sign in</button>
          </div>
        </form>
      </div>
    </section>
  </main>`);
}
async function doLogin(form) {
  const idEl = $('#li-id'), pwEl = $('#li-pw'), err = $('#li-err');
  $('#li-id-err').textContent = ''; $('#li-pw-err').textContent = '';
  idEl.removeAttribute('aria-invalid'); pwEl.removeAttribute('aria-invalid'); err.hidden = true;
  const id = idEl.value.trim(), pw = pwEl.value;
  if (!id) { $('#li-id-err').textContent = 'Enter your email or employee code.'; idEl.setAttribute('aria-invalid', 'true'); }
  if (!pw) { $('#li-pw-err').textContent = 'Enter your password.'; pwEl.setAttribute('aria-invalid', 'true'); }
  if (!id || !pw) { (id ? pwEl : idEl).focus(); return; }
  await busy($('.login-btn', form), async () => {
    try {
      const r = await api('apiLogin', id, pw);
      S.token = r.token || 'fb:active';
      enter(r);
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
}
function enter(r) {
  S.boot = r;
  S.data.mine = r.mine || null;
  S.fresh.mine = Date.now();
  S.older = { mine: { beforeMs: 0, excludeIds: [], exhausted: false }, team: { beforeMs: 0, excludeIds: [], exhausted: false } };
  document.title = (r.app && r.app.name) || 'Task Management';
  renderApp();
  if (r.user && r.user.vaultUnlocked === false) openVaultUnlockDrawer();
}
function openVaultUnlockDrawer() {
  const u = S.boot && S.boot.user || {};
  const hasRec = !!u.hasRecoveryKey;
  openDrawer(dheadH('Unlock private details', 'Encrypted task vault'), h`<form id="vaultForm" data-form="unlockvault" class="stack">
    <p class="notice warn">${hasRec ? 'Your device does not hold a cached encryption key yet. Enter your password — or if you reset your password, unlock with your saved Recovery Key.' : 'Your device does not hold a cached encryption key yet. Enter your sign-in password once to unlock encrypted tasks on this browser.'}</p>
    ${hasRec ? h`<div class="seg" role="group" aria-label="Unlock method">
      <button type="button" data-act="uvmode" data-m="pw" aria-pressed="true">Use password</button>
      <button type="button" data-act="uvmode" data-m="rec" aria-pressed="false">Use recovery key</button>
    </div>` : ''}
    <input type="hidden" id="uv-mode" value="pw">
    <div id="uv-rec-wrap" hidden>
      <label class="field m-0"><span>Recovery key</span><input id="uv-rec" type="text" autocomplete="off" spellcheck="false" placeholder="TM-XXXX-XXXX-XXXX-XXXX-XXXX"></label>
    </div>
    <label class="field m-0"><span id="uv-pw-lbl">Password</span><input id="uv-pw" type="password" autocomplete="current-password" required autofocus></label>
    <div id="uv-err" class="notice bad" role="alert" hidden></div>
  </form>`, h`<button class="btn" data-act="closedrawer">Later</button><button class="btn primary" data-act="submitform" data-f="vaultForm" data-busy="Unlocking">Unlock vault</button>`);
}

/* ================= Unified SPA Shell & Sidebar ================= */
const ICONS = {
  mine: 'M4 6h16M4 12h10M4 18h7',
  followups: 'M12 8v4l3 2m6-2a9 9 0 1 1-18 0a9 9 0 0 1 18 0',
  teamboard: 'M4 5h4v14H4z M10 5h4v10h-4z M16 5h4v12h-4z',
  findtasks: 'M4 5h16M4 12h9M4 19h6 M15 16a3 3 0 1 0 6 0a3 3 0 0 0-6 0m5 3 2 2',
  assign: 'M4 5h10v14H4z M17 12h5m-2.5-2.5v5',
  dashboard: 'M3 20h18 M6 16V9m6 7V4m6 12v-5',
  workload: 'M4 20c0-4 2.5-6 6-6s6 2 6 6 M10 11a4 4 0 1 0 0-8a4 4 0 0 0 0 8 M17 7h4m-4 4h4',
  mail: 'M3 5h18v14H3z M3 6l9 7 9-7',
  admin: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',
  profile: 'M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8 M4 20c0-4 3.6-6 8-6s8 2 8 6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  branch: 'M6 4v9a3 3 0 0 0 3 3h11m-4-4 4 4-4 4',
  root: 'M5 5h14v14H5z',
  pending: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  started: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zm0 4v5h4',
  done: 'm4 12 5 5L20 6',
  add: 'M12 5v14M5 12h14'
};
function iconH(key) {
  return h`<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[key]}"/></svg>`;
}
function canAssignTeam() {
  const u = S.boot && S.boot.user;
  return !!(u && (u.isAdmin || u.isNazim));
}
function emptyStateH(icon, title, action, label) {
  return h`<div class="empty-state">${iconH(icon)}<h3>${title}</h3>${action && label ? h`<button type="button" class="btn sm" data-act="${action}">${label}</button>` : ''}</div>`;
}
function navBtn(v, label, badge) {
  const bHtml = v === 'mine' ? h`<span id="nav-badge-mine" class="nav-badge num" ${badge ? '' : 'hidden'}>${badge || 0}</span>` : (badge ? h`<span class="nav-badge num">${badge}</span>` : '');
  return h`<button type="button" class="nav-item" title="${label}" data-act="tab" data-v="${v}">${iconH(v)}<span class="nav-label">${label}</span>${bHtml}</button>`;
}
function bbBtn(act, icon, label, v, badge) {
  return h`<button type="button" class="bb-item ${act === 'openselftask' ? 'bb-create' : ''}" data-act="${act}" ${v ? h`data-v="${v}"` : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[icon]}"/></svg><span>${label}</span>${v === 'mine' ? h`<span id="bb-badge-mine" class="bb-badge num" ${badge ? '' : 'hidden'}>${badge || 0}</span>` : ''}</button>`;
}
function openMoreNavDrawer() {
  const u = S.boot && S.boot.user || {}, teamMgr = !!(u.hasTeam || u.isNazim || u.isAdmin);
  const items = [];
  if (teamMgr) items.push(['teamboard', 'Team board', 'Kanban view of team assignments']);
  if (u.isAdmin) {
    items.push(['findtasks', 'Find tasks', 'Search, calendar & bulk actions']);
    items.push(['workload', 'Employee workload', 'Open work per team member']);
    items.push(['mail', 'Email & reminders', 'Digests, schedules & mail queue']);
    items.push(['admin', 'Administration', 'People, roles, locations & backups']);
  }
  items.push(['profile', 'Profile & settings', 'Theme, density, password & sessions']);
  openDrawer(dheadH('More views', u.EmpName), h`<div class="stack">${items.map(([v, title, sub]) => h`<button type="button" class="btn more-link" data-act="morego" data-v="${v}">
    ${iconH(v)}
    <span><b>${title}</b><br><small>${sub}</small></span>
  </button>`)}</div>`);
}
function renderApp() {
  const b = S.boot, u = b.user, teamMgr = !!(u.hasTeam || u.isNazim || u.isAdmin);
  const ackCnt = S.data.mine && S.data.mine.ackTasks ? S.data.mine.ackTasks.length : 0;
  mount($('#root'), h`<header class="app-head">
      <div class="head-brand"><div class="brand"><span class="mark">TM</span><span id="app-brand">${b.app.name}</span></div></div>
      <div class="head-main"><div class="head-main-in">
        <button type="button" class="btn sm head-cmd-btn no-print" data-act="opencmd" title="Search views and loaded tasks (Ctrl+K)" aria-haspopup="dialog" aria-label="Search views and loaded tasks"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><span class="head-cmd-lbl">Search views and tasks…</span><span class="kbd-hint">Ctrl+K</span></button>
        <div class="head-right">
          <button type="button" class="user-pill no-print" data-act="tab" data-v="profile" aria-label="Profile and settings (${u.EmpName})">
            <span class="avatar-sm">${initials(u.EmpName)}</span>
            <span class="user-pill-name">${u.EmpName}</span>
          </button>
        </div>
      </div></div>
    </header>
    <div class="layout">
      <nav class="sidebar no-print" aria-label="Workspace">
        <div class="nav-sec">My Workspace</div>
        ${navBtn('mine', 'Tasks', ackCnt)}
        ${teamMgr ? h`<div class="nav-sec">Supervisor</div>
          ${navBtn('followups', 'Follow-ups')}
          ${navBtn('teamboard', 'Team board')}
          ${u.isAdmin ? h`${navBtn('findtasks', 'Find tasks')}
            ${navBtn('dashboard', 'Dashboard')}
            ${navBtn('workload', 'Workload')}` : ''}` : ''}
        ${u.isAdmin ? h`<div class="nav-sec">Operations</div>
          ${navBtn('mail', 'Email & reminders')}
          ${navBtn('admin', 'Admin')}` : ''}
        <div class="nav-grow"></div>
        ${navBtn('profile', 'Profile & settings')}
      </nav>
      <main class="page" id="view"></main>
    </div>
    <nav class="bottom-bar no-print" aria-label="Mobile taskbar">
      ${bbBtn('tab', 'mine', 'Tasks', 'mine', ackCnt)}
      ${u.isAdmin ? h`${bbBtn('tab', 'followups', 'Follow-ups', 'followups')}
        ${bbBtn('tab', 'dashboard', 'Dashboard', 'dashboard')}
        ${bbBtn('morenav', 'more', 'More', '__more__')}`
      : teamMgr ? h`${bbBtn('tab', 'followups', 'Follow-ups', 'followups')}
        ${bbBtn('tab', 'teamboard', 'Team board', 'teamboard')}
        ${bbBtn('tab', 'profile', 'Profile', 'profile')}`
      : h`${bbBtn('openselftask', 'add', 'New task', '')}
        ${bbBtn('tab', 'profile', 'Profile', 'profile')}`}
    </nav>`);
  showView(S.view);
}
function showView(v) {
  const u = S.boot && S.boot.user; if (!u) return;
  const teamMgr = !!(u.hasTeam || u.isNazim || u.isAdmin);
  if (v === 'assign') { showView('mine'); if (canAssignTeam()) openAssignDrawer(); return; }
  if (['followups', 'teamboard'].includes(v) && !teamMgr) v = 'mine';
  if (['findtasks', 'dashboard', 'workload', 'mail', 'admin'].includes(v) && !u.isAdmin) v = 'mine';
  if (v !== 'findtasks' && S.data.findtasks?.loading) S.data.findtasks = null;
  S.view = v;
  const inMore = u.isAdmin && ['teamboard', 'findtasks', 'workload', 'mail', 'admin', 'profile'].includes(v);
  $$('.nav-item').forEach(b => { if (b.dataset.v === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $$('.bb-item').forEach(b => {
    const bv = b.dataset.v;
    const on = bv === v || (bv === '__more__' && inMore);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  pulseEnter($('#view'));
  if (v === 'mine') { renderMyTasks(); if (!S.data.mine || (Date.now() - (S.fresh.mine || 0)) > 60000) loadList('mine', { silent: !!S.data.mine }); return; }
  if (v === 'followups') { renderFollowUps(); ensureTeamFresh(false); return; }
  if (v === 'teamboard') { renderTeamBoard(); ensureTeamFresh(false); return; }
  if (v === 'findtasks') { renderFindTasks(); if (!S.data.team || (Date.now() - (S.fresh.team || 0)) > 60000) loadList('team', { silent: !!S.data.team }); return; }
  if (v === 'dashboard') { renderDashboard(); return; }
  if (v === 'workload') { renderWorkload(); return; }
  if (v === 'mail') { renderMail(); return; }
  if (v === 'admin') { renderAdmin(); return; }
  if (v === 'profile') { renderProfile(); return; }
}

/* ================= Profile & Settings (from New Ui) ================= */
function renderProfile() {
  const u = S.boot.user, theme = store.get('tm.theme') || 'auto', density = store.get('tm.density') || 'comfortable';
  const loc = [u.Region, u.State, u.Division].filter(Boolean).join(' › ') || '—';
  mount($('#view'), h`<div class="heading"><div><div class="overline">Account</div><h1>Profile and settings</h1></div></div>
    <section class="profile-card" aria-labelledby="prof-name">
      <div class="profile-banner">
        <span class="profile-avatar" aria-hidden="true">${initials(u.EmpName)}</span>
        <div><h2 id="prof-name">${u.EmpName}</h2><small>${u.EmpCode}${u.Email ? ' · ' + u.Email : ''}</small></div>
      </div>
      <dl class="profile-facts">
        <div><dt>Role</dt><dd>${u.Role || '—'}${u.isNazim ? ' (Nazim)' : ''}</dd></div>
        <div><dt>Area task access</dt><dd>${u.AppRole && u.AppRole !== 'User' ? u.AppRole.replace(' Admin', ' tasks') : 'Team / own tasks'}</dd></div>
        <div><dt>Location</dt><dd>${loc}</dd></div>
        <div><dt>Manager (Nazim)</dt><dd>${u.NazimName || u.Nazim || '—'}</dd></div>
      </dl>
    </section>
    <h2 style="margin-bottom:12px">Personal settings</h2>
    <div class="settings-list">
      <section class="setting-group">
        <div class="setting-row">
          <div><h3>Theme</h3><p class="sub">Auto follows your device appearance.</p></div>
          <div class="seg" role="group" aria-label="Theme">
            ${['auto', 'light', 'dark'].map(v => h`<button type="button" data-act="settheme" data-v="${v}" aria-pressed="${theme === v}">${v[0].toUpperCase() + v.slice(1)}</button>`)}
          </div>
        </div>
        <div class="setting-row">
          <div><h3>Display density</h3><p class="sub">Choose the space between rows.</p></div>
          <div class="seg" role="group" aria-label="Display density">
            ${['comfortable', 'compact'].map(v => h`<button type="button" data-act="setdensity" data-v="${v}" aria-pressed="${density === v}">${v[0].toUpperCase() + v.slice(1)}</button>`)}
          </div>
        </div>
      </section>
      <section class="setting-group">
        <div class="setting-row">
          <div><h3>Password &amp; encryption key</h3><p class="sub">Updating your password re-wraps your private encryption key automatically.</p></div>
          <button type="button" class="btn" id="prof-pw-btn" data-act="togglepwform" aria-expanded="false">Change password</button>
        </div>
        <div class="setting-row">
          <div>
            <h3>Vault recovery key ${u.hasRecoveryKey ? h`<span class="tag green">Active</span>` : h`<span class="tag">Not set up</span>`}</h3>
            <p class="sub">${u.hasRecoveryKey ? 'Saved recovery code protects older confidential tasks if you reset a forgotten password.' : 'Generate a one-time recovery key so a forgotten password reset never locks older confidential tasks.'}</p>
          </div>
          <button type="button" class="btn" data-act="setuprecovery" data-busy="Generating">${u.hasRecoveryKey ? 'Rotate recovery key' : 'Generate recovery key'}</button>
        </div>
        <form id="prof-pw-form" data-form="changepw" hidden style="padding-bottom:20px;border-top:1px solid var(--line);padding-top:16px" novalidate>
          <div class="two">
            <label class="field"><span>Current password</span><input type="password" id="cp-cur" autocomplete="current-password" required></label>
            <label class="field"><span>New password (8+ characters)</span><input type="password" id="cp-new" autocomplete="new-password" minlength="8" required></label>
          </div>
          <div id="cp-err" class="notice bad" role="alert" hidden></div>
          <div class="actions">
            <button type="submit" class="btn primary" data-busy="Updating">Update password</button>
            <button type="button" class="btn" data-act="togglepwform">Cancel</button>
          </div>
        </form>
      </section>
      <section class="setting-group">
        <div class="setting-row">
          <div><h3>Sessions</h3><p class="sub">Manage where you’re signed in.</p></div>
          <div class="actions">
            <button type="button" class="btn" data-act="signout">Sign out</button>
            <button type="button" class="btn danger" data-act="signoutallprompt">Sign out on all devices</button>
          </div>
        </div>
      </section>
    </div>
    <dialog id="signout-modal" class="modal" aria-labelledby="so-title">
      <h2 id="so-title">Sign out on all devices?</h2>
      <p class="sub" style="margin:10px 0 20px">This increments your session version and signs out every browser where your account is open.</p>
      <div class="actions" style="justify-content:flex-end">
        <button type="button" class="btn" data-act="closeso">Cancel</button>
        <button type="button" class="btn primary" data-act="signoutall" data-busy="Signing out">Sign out on all devices</button>
      </div>
    </dialog>`);
}
async function changePassword(form) {
  const err = $('#cp-err'); err.hidden = true;
  const cur = $('#cp-cur').value, nw = $('#cp-new').value;
  if (!cur) { err.textContent = 'Enter your current password.'; err.hidden = false; return; }
  if (nw.length < 8) { err.textContent = 'Use at least 8 characters for the new password.'; err.hidden = false; return; }
  await busy($('button.primary', form), async () => {
    try {
      await api('apiChangePassword', S.token, cur, nw);
      form.reset(); form.hidden = true;
      toast('Password updated and encryption key re-wrapped.');
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
}

/* ================= My Tasks (UP NEXT + Personal Task Creation + Board / List / Calendar) ================= */
function nextUpTask(tasks) {
  const unfinished = (tasks || []).filter(t => t.Status !== 'Completed');
  unfinished.sort((a, b) => (a.Due || '9999-99-99').localeCompare(b.Due || '9999-99-99') || Number(!!b.NeedsAck) - Number(!!a.NeedsAck) || a.Title.localeCompare(b.Title));
  return unfinished[0] || null;
}
function openSelfTaskDrawer() {
  const u = S.boot && S.boot.user; if (!u) return;
  openDrawer(dheadH('New personal task', u.EmpName), h`<form id="selfTaskForm" data-form="createself" class="stack">
    <label class="field m-0"><span>Task title</span><input id="st-title" type="text" maxlength="200" required autofocus placeholder="What do you need to do?"></label>
    ${dateFieldH('st-due', 'Due date', todayKey())}
    <label class="field m-0"><span>Instructions <small class="muted">(optional)</small></span><textarea id="st-desc" maxlength="2000" placeholder="Add notes or checklist details…"></textarea></label>
    <label class="field m-0"><span>Priority</span><select id="st-prio"><option value="Normal" selected>Normal</option><option value="Low">Low</option></select><small class="hint">Personal tasks use Normal or Low priority.</small></label>
    <div id="st-tpl-wrap" hidden><span style="font-size:14px;font-weight:600;display:block;margin-bottom:6px">Or pick from your templates</span><div id="st-tpl-list"></div></div>
    <div id="st-t-err" class="notice bad" role="alert" hidden></div>
  </form>`, h`<button type="button" class="btn" data-act="closedrawer">Cancel</button><button type="button" class="btn primary" data-act="submitform" data-f="selfTaskForm" data-busy="Creating">Create task</button>`);
  bindDatePicker('st-due');
  ensureTemplatesLoaded().then(list => {
    const mineTpls = (list || []).filter(t => tplAllowsRole(t, u.Role));
    const wrap = $('#st-tpl-wrap'), box = $('#st-tpl-list');
    if (!wrap || !box || !mineTpls.length) return;
    wrap.hidden = false;
    mount(box, h`<div class="checklist" style="max-height:150px">${mineTpls.map(t => h`<label class="check"><input type="checkbox" name="st-tpl" value="${t.id}"><span><b>${t.title}</b></span></label>`)}</div>`);
  });
}
async function submitSelfTask(form, btn) {
  const err = $('#st-t-err'); err.hidden = true;
  const title = $('#st-title').value.trim();
  const tplIds = $$('input[name="st-tpl"]:checked', form).map(x => x.value);
  const dueRaw = $('#st-due').value.trim(), due = dueRaw ? parseDmyOrYmd(dueRaw) : todayKey();
  if (!title && !tplIds.length) { err.textContent = 'Enter a task title or select a template.'; err.hidden = false; return; }
  if (dueRaw && !due) { err.textContent = 'Enter a valid due date as DD/MM/YYYY.'; err.hidden = false; return; }
  const u = S.boot.user;
  await busy(btn, async () => {
    try {
      const r = await api('apiCreateTask', S.token, {
        requestId: 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 12),
        tasks: title ? [{ title, description: $('#st-desc').value.trim(), dueDate: due }] : [],
        assignedTo: [u.EmpCode],
        dueDate: due,
        description: $('#st-desc').value.trim(),
        priority: $('#st-prio').value || 'Normal',
        notify: false,
        templateGroups: tplIds.length ? [{ assignedTo: [u.EmpCode], templateIds: tplIds }] : []
      });
      closeDrawer(true);
      toast(`${r.count || 1} personal task(s) created.`);
      if (!insertLocalTasks(r.createdTasks)) await loadList('mine', { silent: true });
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
}
function kanbanBoardH(tasks, scope, movedId) {
  const cols = [
    { key: 'Pending', label: 'Pending', cls: '' },
    { key: 'In Progress', label: 'In Progress', cls: '' },
    { key: 'Completed', label: 'Completed', cls: 'good' }
  ];
  return h`<div class="board">${cols.map(col => {
    const items = tasks.filter(t => t.Status === col.key);
    return h`<section class="column ${col.cls}" data-col="${col.key}" aria-label="${col.label}">
      <h3>${iconH(col.key === 'Completed' ? 'done' : col.key === 'In Progress' ? 'started' : 'pending')}${col.label} <span class="count num">${items.length}</span></h3>
      ${items.length ? items.map(t => {
        const tone = dueTone(t) || 'muted';
        const justMoved = movedId && movedId === t.TaskID;
        return h`<button type="button" class="kcard ${justMoved ? 'just-moved' : ''} ${justMoved && t.Status === 'Completed' ? 'finished' : ''}" data-act="open" data-id="${t.TaskID}" data-dragid="${t.TaskID}" draggable="${t.CanUpdate ? 'true' : 'false'}">
          <div class="kcard-top"><span class="${tone}">${dueText(t)}</span>${(t.Priority === 'Urgent' || t.Priority === 'High') ? priBadge(t.Priority) : ''}</div>
          <strong>${safeTaskTitle(t)}</strong>
          <small>${scope === 'team' ? t.AssignedToName : taskOrigin(t)}${t.NeedsAck ? h` · <span class="${ackUrgent(t) ? 'red' : 'muted'}">Receipt pending</span>` : ''}</small>
        </button>`;
      }) : h`<p class="sub" style="padding:8px 2px">No ${col.label.toLowerCase()} tasks.</p>`}
    </section>`;
  })}</div>`;
}
function monthCalendarH(items, calKey) {
  const ym = S.calMonth[calKey] || todayKey().slice(0, 7);
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(y, m - 1, 1), daysInMonth = new Date(y, m, 0).getDate();
  const startPad = (first.getDay() + 6) % 7, td = todayKey();
  const selDay = S.calDay[calKey] || '';
  const byDay = {}, noDue = [];
  items.forEach(t => {
    if (!t.Due) { if (t.Status !== 'Completed') noDue.push(t); return; }
    (byDay[t.Due] = byDay[t.Due] || []).push(t);
  });
  const cells = [];
  for (let i = 0; i < startPad; i++) cells.push(h`<span></span>`);
  for (let d = 1; d <= daysInMonth; d++) {
    const k = y + '-' + pad(m) + '-' + pad(d);
    const dayItems = byDay[k] || [];
    const openCnt = dayItems.filter(x => x.Status !== 'Completed').length;
    const lateCnt = dayItems.filter(x => x.Overdue).length;
    cells.push(h`<button type="button" class="cal-date ${k === td ? 'is-today' : ''}" data-act="calday" data-calk="${calKey}" data-day="${k}" aria-pressed="${selDay === k}">
      <b class="num">${d}</b>
      ${dayItems.length ? h`<span class="tag ${lateCnt ? 'red' : openCnt ? '' : 'green'}">${dayItems.length} task${dayItems.length === 1 ? '' : 's'}</span>` : ''}
    </button>`);
  }
  const visibleDayItems = selDay ? (byDay[selDay] || []) : [];
  return h`<div class="box">
    <div class="row">
      <h2>${first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h2>
      <div class="actions">
        <button type="button" class="btn sm" data-act="calnav" data-calk="${calKey}" data-dir="-1">‹ Previous</button>
        <button type="button" class="btn sm" data-act="calnav" data-calk="${calKey}" data-dir="0">Today</button>
        <button type="button" class="btn sm" data-act="calnav" data-calk="${calKey}" data-dir="1">Next ›</button>
      </div>
    </div>
    <div class="cal-grid">
      ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(w => h`<span class="weekday">${w}</span>`)}
      ${cells}
    </div>
    ${selDay && calKey !== 'findtasks' ? h`<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)">
      <div class="row"><h3>${fmtFullDate(selDay)} (${visibleDayItems.length})</h3><button type="button" class="btn sm" data-act="calday" data-calk="${calKey}" data-day="">Show all</button></div>
      ${visibleDayItems.length ? visibleDayItems.map(t => taskRowH(t, calKey)) : h`<p class="sub">No tasks due on this date.</p>`}
    </div>` : ''}
    ${noDue.length && calKey === 'findtasks' ? h`<button type="button" class="btn sm" data-act="calday" data-calk="findtasks" data-day="undated" aria-pressed="${selDay === 'undated'}">No deadline (${noDue.length} open)</button>` : ''}
    ${noDue.length && calKey !== 'findtasks' ? h`<details style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line)"><summary style="cursor:pointer;font-weight:600">No deadline (${noDue.length} open)</summary><div style="margin-top:10px">${noDue.slice(0, 20).map(t => taskRowH(t, calKey))}</div></details>` : ''}
  </div>`;
}
function taskRowH(t, scope, movedId) {
  const done = t.Status === 'Completed', showSel = scope === 'findtasks';
  const tickCls = done ? 'done' : t.NeedsAck ? (ackUrgent(t) ? 'ack' : 'receipt') : '';
  const moved = movedId && movedId === t.TaskID;
  const dTone = dueTone(t);
  return h`<div class="trow ${done ? 'is-done' : ''} ${moved ? 'just-moved' : ''} ${moved && done ? 'finished' : ''}" data-act="open" data-id="${t.TaskID}">
    <button type="button" class="tick ${tickCls}" data-act="tick" data-id="${t.TaskID}" aria-label="${done ? 'Reopen task' : t.NeedsAck ? 'Confirm receipt and start' : 'Mark complete'}">${done ? '✓' : t.NeedsAck ? '!' : ''}</button>
    <div class="trow-main">
      <button type="button" class="trow-title" data-act="open" data-id="${t.TaskID}">${safeTaskTitle(t)}</button>
      <div class="trow-sub">
        <span>${scope === 'mine' ? taskOrigin(t) : t.AssignedToName}</span>
        <span class="num">${t.TaskID}</span>
        ${t.NeedsAck ? h`<span class="${ackUrgent(t) ? 'red' : 'muted'}">Receipt pending</span>` : ''}
      </div>
    </div>
    ${statusTag(t.Status)}
    <div class="trow-meta"><strong class="${dTone}">${dueText(t)}</strong>${priBadge(t.Priority)}</div>
    ${showSel ? h`<input type="checkbox" class="row-chk" data-act="selcheck" data-id="${t.TaskID}" ${S.selected.findtasks.has(t.TaskID) ? 'checked' : ''} aria-label="Select ${safeTaskTitle(t)}">` : ''}
  </div>`;
}
function renderMyTasks(movedId) {
  const u = S.boot.user, d = S.data.mine, allTasks = (d && d.tasks) || [];
  const teamMgr = !!(u && (u.hasTeam || u.isNazim || u.isAdmin));
  const viewMode = S.taskView.mine || 'board';
  const f = S.filters.mine || {};
  const next = nextUpTask(allTasks);
  const ackIds = allTasks.filter(t => t.NeedsAck).map(t => t.TaskID);
  const dateLabel = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

  mount($('#view'), h`<div class="heading">
      <div><div class="overline">${dateLabel}</div><h1>Tasks</h1></div>
      <div class="actions">
        ${ackIds.length > 1 ? h`<button type="button" class="btn danger" data-act="ackall" data-busy="Confirming">Confirm ${ackIds.length} pending receipts</button>` : ''}
        <button type="button" class="btn" data-act="refreshmine" data-busy="Refreshing">↻ Refresh</button>
        ${canAssignTeam() ? h`<button type="button" class="btn" data-act="openselftask">+ Personal task</button><button type="button" class="btn primary" data-act="openassign">+ Assign task</button>` : h`<button type="button" class="btn primary ${teamMgr ? '' : 'employee-create'}" data-act="openselftask">${teamMgr ? '+ Personal task' : '+ New task'}</button>`}
      </div>
    </div>
    <section class="focus-card" aria-label="Next task">
      <div>
        <span class="eyebrow">${next ? 'UP NEXT' : 'TODAY'}</span>
        <h2 class="${next || !d || d.hasMore ? '' : 'green'}">${next ? safeTaskTitle(next) : !d ? 'Loading your tasks…' : d.hasMore ? 'More tasks are available' : 'You’re caught up for today'}</h2>
        <p class="focus-meta">${next ? h`<span class="${dueTone(next)}">${dueText(next)}</span> · <span class="${ackUrgent(next) ? 'red' : ''}">${next.NeedsAck ? 'Receipt pending' : next.Status}</span> · ${taskOrigin(next)}` : !d ? '' : d.hasMore ? 'Load more tasks to see what’s next.' : 'No open tasks.'}</p>
      </div>
      ${next ? h`<button type="button" class="btn" data-act="open" data-id="${next.TaskID}">Open task →</button>` : ''}
    </section>
    <form class="quickadd" data-form="quickadd">
      <input id="qa-t" type="text" value="${S.quickTitle}" placeholder="Quick capture a personal task…" maxlength="200" required aria-label="Quick capture a personal task">
      ${dateFieldH('qa-due', 'Due date', S.quickDue || todayKey(), { compact: true })}
      <button type="submit" class="btn" data-busy="Adding" ${S.quickSaving ? 'disabled' : ''}>+ Quick add</button>
    </form>
    <div class="row">
      <div class="seg" role="group" aria-label="Layout">
        ${[['board', 'Board'], ['list', 'List'], ['calendar', 'Calendar']].map(([k, lbl]) => h`<button type="button" data-act="mineview" data-v="${k}" aria-pressed="${viewMode === k}">${lbl}</button>`)}
      </div>
      <div class="tools" style="margin:0;flex:1;max-width:340px">
        <input type="search" id="mine-search" placeholder="Filter my tasks…" value="${f.search || ''}" aria-label="Filter my tasks">
      </div>
    </div>
    <div id="mine-results"></div>`);
  bindDatePicker('qa-due', ymd => { if (ymd) S.quickDue = ymd; });
  paintMyResults(movedId);
}
function paintMyResults(movedId) {
  const box = $('#mine-results'); if (!box) return;
  const d = S.data.mine, allTasks = (d && d.tasks) || [];
  const viewMode = S.taskView.mine || 'board', f = S.filters.mine || {};
  const c = (d && d.counts) || { All: allTasks.length, Pending: 0, 'In Progress': 0, Completed: 0, Overdue: 0 };
  const visible = allTasks.filter(t => {
    if (f.status && t.Status !== f.status) return false;
    if (f.overdue && !t.Overdue) return false;
    if (f.search) {
      const q = f.search.toLowerCase();
      if (![safeTaskTitle(t), t.Description, t.TaskID, t.AssignedByName].join(' ').toLowerCase().includes(q)) return false;
    }
    return true;
  });
  const filtering = !!(f.status || f.overdue || f.search);
  mount(box, h`${viewMode === 'list' ? h`<div class="chips">
      <button type="button" class="chip" data-act="minechip" data-k="all" aria-pressed="${!f.status && !f.overdue}">All (${c.All || allTasks.length})</button>
      <button type="button" class="chip" data-act="minechip" data-k="Pending" aria-pressed="${f.status === 'Pending'}">Pending (${c.Pending || 0})</button>
      <button type="button" class="chip" data-act="minechip" data-k="In Progress" aria-pressed="${f.status === 'In Progress'}">In Progress (${c['In Progress'] || 0})</button>
      <button type="button" class="chip" data-act="minechip" data-k="Completed" aria-pressed="${f.status === 'Completed'}">Completed (${c.Completed || 0})</button>
      <button type="button" class="chip" data-act="minechip" data-k="Overdue" aria-pressed="${!!f.overdue}">Overdue (${c.Overdue || 0})</button>
    </div>` : ''}
    ${filtering ? h`<div class="active-filters"><span>${[f.status, f.overdue && 'Overdue', f.search && 'Search “' + f.search + '”'].filter(Boolean).join(' · ')}</span><button type="button" class="link" data-act="clearminefilters">Clear filters</button></div>` : ''}
    ${!d ? h`<div class="sk" style="height:200px"></div>` : viewMode === 'calendar' ? monthCalendarH(visible, 'mine')
      : !visible.length ? (f.status || f.overdue || f.search ? h`<p class="sub">No loaded tasks match these filters.</p>` : h`<p class="sub">No tasks loaded.</p>`)
      : viewMode === 'board' ? kanbanBoardH(visible, 'mine', movedId) : h`<div>${visible.map(t => taskRowH(t, 'mine', movedId))}</div>`}
    ${d ? h`<div class="actions" style="margin-top:16px">
      ${d.hasMore ? h`<button type="button" class="btn" data-act="loadmoremine" data-busy="Loading">Load more tasks</button>` : ''}
      ${!S.older.mine.exhausted ? h`<button type="button" class="btn" data-act="loadoldermine" data-busy="Loading">Load older completed (&gt;30d)</button>` : ''}
    </div>` : ''}`);
}

/* ================= Task Detail Drawer, Edit, Reopen & Status ================= */
function openTask(id) {
  const t = findTask(id); if (!t) return;
  S.openId = id; S.openTask = t;
  const done = t.Status === 'Completed', pending = t.Status === 'Pending', assigned = !t.SelfAssigned;
  const lockPending = assigned && !t.CanManage && !!t.ReceivedAt;
  const eventTxt = done ? 'Task completed.' : pending ? (assigned && t.NeedsAck ? 'Receipt pending. Confirm to start this task.' : 'Waiting to start.') : (assigned ? 'Receipt confirmed and work in progress.' : 'Task in progress.');
  const eventCls = (pending && ackUrgent(t)) ? 'notice bad' : (done || !pending) ? 'notice ok' : 'notice';

  const body = h`<div class="stack">
    <div class="row m-0">${statusTag(t.Status)} <small class="num">${t.TaskID}</small></div>
    <p class="${dueTone(t) || 'sub'}" style="font-weight:600">${dueText(t)}</p>
    <dl class="detail-grid">
      <dt>Assigned to</dt><dd>${t.AssignedToName} (${t.AssignedTo})</dd>
      <dt>Assigned by</dt><dd>${t.AssignedByName}</dd>
      <dt>Priority</dt><dd>${priBadge(t.Priority)}</dd>
      <dt>Area</dt><dd>${[t.Region, t.State, t.Division].filter(Boolean).join(' › ') || '—'}</dd>
      <dt>Created</dt><dd>${t.Created || '—'}</dd>
      ${t.ReceivedAt ? h`<dt>Received</dt><dd>${t.ReceivedAt}</dd>` : ''}
      ${t.Completed ? h`<dt>Completed</dt><dd>${t.Completed}</dd>` : ''}
      ${t.LastReminder ? h`<dt>Last reminder</dt><dd>${t.LastReminder}</dd>` : ''}
    </dl>
    <div><h3 style="margin-bottom:6px">Instructions</h3><p style="white-space:pre-wrap;overflow-wrap:anywhere">${t.DecryptLocked ? 'Encryption vault locked. Unlock your vault to read confidential instructions.' : (t.Description || 'No additional instructions.')}</p></div>
    <div><h3 style="margin-bottom:6px">Status</h3><div id="d-event" class="${eventCls} m-0">${eventTxt}</div></div>
    <div id="d-history"><small class="muted">Loading activity…</small></div>
  </div>`;

  const footBtns = [];
  if (t.CanManage) footBtns.push(h`<button type="button" class="btn" data-act="edittask" data-id="${t.TaskID}">Edit</button>`);
  if (t.CanRemind && !done) footBtns.push(h`<button type="button" class="btn" data-act="openremind" data-id="${t.TaskID}">Remind</button>`);
  if (t.CanDelete) footBtns.push(h`<button type="button" class="btn danger" data-act="deltask" data-id="${t.TaskID}" data-busy="Deleting">Delete</button>`);
  if (t.CanUpdate) {
    if (t.NeedsAck) {
      footBtns.push(h`<button type="button" class="btn primary" data-act="ackone" data-id="${t.TaskID}" data-busy="Confirming">Confirm received &amp; start</button>`);
    } else if (done) {
      footBtns.push(h`<button type="button" class="btn" data-act="reopenprompt" data-id="${t.TaskID}">Reopen task</button>`);
    } else {
      if (pending && !lockPending) footBtns.push(h`<button type="button" class="btn" data-act="setstatus" data-id="${t.TaskID}" data-s="In Progress" data-busy="Updating">Start task</button>`);
      footBtns.push(h`<button type="button" class="btn primary" data-act="setstatus" data-id="${t.TaskID}" data-s="Completed" data-busy="Completing">Mark complete</button>`);
    }
  }
  openDrawer(dheadH(safeTaskTitle(t), t.TaskID), body, footBtns.length ? h`${footBtns}` : null);
  loadTaskHistory(id);
}
async function loadTaskHistory(id) {
  const box = $('#d-history'); if (!box) return;
  const cached = S.historyCache[id];
  const paint = events => {
    if (S.openId !== id || !$('#d-history')) return;
    mount($('#d-history'), h`<h3>Activity</h3>${events.length ? h`<ul class="activity">${events.map(e => {
      let d = {}; try { d = JSON.parse(e.details || '{}'); } catch (ig) {}
      const lbl = e.action === 'TASK_CREATED' ? 'created the task' : e.action === 'TASK_RECEIVED' ? 'confirmed receipt and started' : e.action === 'TASK_UPDATED' ? 'updated ' + (d.fields || []).join(', ') : e.action === 'TASK_STATUS_CHANGED' ? 'changed status to ' + (d.status || '') : e.action === 'TASK_REOPENED' ? 'reopened as ' + (d.status || '') + ' · ' + (d.remark || '') : e.action.replace(/_/g, ' ').toLowerCase();
      return h`<li><b>${e.actor}</b> ${lbl}<small class="muted">${e.time}</small></li>`;
    })}</ul>` : h`<p class="sub">No activity recorded yet.</p>`}`);
  };
  if (cached) return paint(cached);
  try {
    const r = await api('apiTaskHistory', S.token, id);
    S.historyCache[id] = r.events || [];
    paint(S.historyCache[id]);
  } catch (e) { if (!e.auth && S.openId === id && $('#d-history')) mount($('#d-history'), h`<p class="sub">Could not load activity: ${e.message}</p>`); }
}
async function setStatus(t, status, btn) {
  if (!t || t.Status === status) return;
  if (t.Status === 'Completed' && status !== 'Completed') return promptReopen(t, status);
  const prev = t.Status;
  applyStatusLocal(t, status, status === 'In Progress' && !t.ReceivedAt);
  rerenderCurrentTaskView(t.TaskID);
  try {
    const r = await api('apiUpdateTask', S.token, t.TaskID, { status });
    delete S.historyCache[t.TaskID];
    if (r && r.task) patchLocalTask(r.task, t.TaskID);
    if (S.openId === t.TaskID) { if (status === 'Completed') closeDrawer(true); else openTask(t.TaskID); }
    toast(status === 'Completed' ? 'Marked complete.' : 'Moved to ' + status + '.');
  } catch (e) {
    applyStatusLocal(t, prev, false);
    rerenderCurrentTaskView();
    if (!e.auth) toast(e.message, true);
  }
}
async function confirmAckOne(id, btn) {
  const t = findTask(id);
  return busy(btn, async () => {
    try {
      await api('apiAcknowledgeTasks', S.token, [id]);
      delete S.historyCache[id];
      if (t) applyStatusLocal(t, 'In Progress', true);
      rerenderCurrentTaskView(id);
      if (S.openId === id) { openTask(id); const ev = $('#d-event'); if (ev) ev.classList.add('just-confirmed'); }
      toast('Receipt confirmed and task started.');
    } catch (e) { if (!e.auth) toast(e.message, true); }
  });
}
function canUseHighPriority(targetCodes) {
  const u = S.boot && S.boot.user;
  if (!u || (!u.isAdmin && !u.isNazim)) return false;
  if (!targetCodes || !targetCodes.length) return true;
  return !targetCodes.includes(u.EmpCode);
}
function editTaskDrawer(id) {
  const t = findTask(id); if (!t || !t.CanManage) return;
  const assignable = (S.boot.people || []).filter(p => p.a);
  const allowHigh = canUseHighPriority([t.AssignedTo]);
  const prios = allowHigh ? ['Low', 'Normal', 'High', 'Urgent'] : ['Low', 'Normal'];
  openDrawer(dheadH('Edit task', t.TaskID), h`<form id="editTaskForm" data-form="savetask" data-id="${t.TaskID}">
    <label class="field"><span>Title</span><input id="et-title" value="${t.Title}" maxlength="200" required autofocus></label>
    <label class="field"><span>Assigned to</span><select id="et-to">${assignable.map(p => h`<option value="${p.c}" ${p.c === t.AssignedTo ? 'selected' : ''}>${p.n} (${p.c})</option>`)}</select></label>
    ${dateFieldH('et-due', 'Due date', t.Due || todayKey())}
    <label class="field"><span>Priority</span><select id="et-prio">${prios.map(pr => h`<option value="${pr}" ${pr === (t.Priority || 'Normal') ? 'selected' : ''}>${pr}</option>`)}</select>${!allowHigh ? h`<small class="hint">Urgent and High priorities are only available for team assignments.</small>` : ''}</label>
    <label class="field"><span>Instructions <small class="muted">(optional)</small></span><textarea id="et-desc" maxlength="2000">${t.Description || ''}</textarea></label>
    <div id="et-err" class="notice bad" role="alert" hidden></div>
  </form>`, h`<button type="button" class="btn" data-act="open" data-id="${t.TaskID}">Back</button><button type="button" class="btn primary" data-act="submitform" data-f="editTaskForm" data-busy="Saving">Save changes</button>`);
  bindDatePicker('et-due');
}
async function saveTaskEdit(form, btn) {
  const err = $('#et-err'); err.hidden = true;
  const id = form.dataset.id, title = $('#et-title').value.trim(), dueRaw = $('#et-due').value.trim();
  const due = dueRaw ? parseDmyOrYmd(dueRaw) : '';
  if (!title) { err.textContent = 'Enter a task title.'; err.hidden = false; return; }
  if (!due) { err.textContent = 'Enter a valid due date as DD/MM/YYYY.'; err.hidden = false; return; }
  await busy(btn, async () => {
    try {
      const r = await api('apiUpdateTask', S.token, id, { title, description: $('#et-desc').value.trim(), dueDate: due, assignedTo: $('#et-to').value, priority: $('#et-prio').value });
      delete S.historyCache[id];
      if (r && r.task) patchLocalTask(r.task, id);
      closeDrawer(true);
      toast('Task updated.');
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
}
function promptReopen(t, preferredStatus) {
  const lockPending = !t.SelfAssigned && !t.CanManage && !!t.ReceivedAt;
  const initSt = lockPending ? 'In Progress' : (preferredStatus === 'Pending' ? 'Pending' : 'In Progress');
  openDrawer(dheadH('Reopen task', t.TaskID), h`<form id="reopenForm" data-form="reopentask" data-id="${t.TaskID}">
    <p class="notice warn">Reopening "${safeTaskTitle(t)}" requires a reason. An email notification will be sent to ${t.AssignedToName}.</p>
    <label class="field"><span>New status</span><select id="ro-status">${!lockPending ? h`<option value="Pending" ${initSt === 'Pending' ? 'selected' : ''}>Pending</option>` : ''}<option value="In Progress" ${initSt === 'In Progress' ? 'selected' : ''}>In Progress</option></select></label>
    <label class="field"><span>Reason for reopening</span><textarea id="ro-remark" maxlength="1000" required autofocus placeholder="Explain what still needs work"></textarea></label>
    <div id="ro-err" class="notice bad" role="alert" hidden></div>
  </form>`, h`<button type="button" class="btn" data-act="closedrawer">Cancel</button><button type="button" class="btn primary" data-act="submitform" data-f="reopenForm" data-busy="Reopening">Reopen task</button>`);
}
async function reopenTask(form, btn) {
  const err = $('#ro-err'); err.hidden = true;
  const id = form.dataset.id, remark = $('#ro-remark').value.trim(), status = $('#ro-status').value;
  if (!remark) { err.textContent = 'Enter a reason for reopening.'; err.hidden = false; return; }
  await busy(btn, async () => {
    try {
      const r = await api('apiUpdateTask', S.token, id, { status, remark });
      delete S.historyCache[id];
      if (r && r.task) patchLocalTask(r.task, id);
      closeDrawer(true);
      toast('Task reopened.');
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
}

/* ================= Supervisor Tabs (Follow-ups, Team board, Find tasks, Assign) ================= */
function followReasons(t) {
  if (t.Status === 'Completed') return [];
  const r = [];
  if (t.Overdue) r.push('Overdue');
  if (!t.SelfAssigned && t.Status === 'Pending' && !t.ReceivedAt) r.push('Receipt pending');
  if (t.Due && t.Due === todayKey()) r.push('Due today');
  return r;
}
function renderFollowUps() {
  mount($('#view'), h`<div class="heading">
      <div><div class="overline">Supervisor</div><h1>Follow-ups</h1></div>
      <div class="actions">
        <button type="button" class="btn" data-act="refreshteam" data-busy="Refreshing">↻ Refresh</button>
        ${canAssignTeam() ? h`<button type="button" class="btn primary" data-act="openassign">+ Assign task</button>` : ''}
      </div>
    </div>
    <div class="row">
      <p id="follow-status" class="sub" role="status"></p>
      <div class="actions">
        <input type="search" id="follow-q" style="width:220px" placeholder="Filter by task or person…" value="${S.followQuery || ''}" aria-label="Filter follow-ups">
        <div class="seg" role="group" aria-label="Organize follow-ups">
          <button type="button" data-act="followsort" data-v="reason" aria-pressed="${S.followSort === 'reason'}">By reason</button>
          <button type="button" data-act="followsort" data-v="date" aria-pressed="${S.followSort === 'date'}">By due date</button>
        </div>
      </div>
    </div>
    <div id="follow-results"></div>`);
  paintFollowUpResults();
}
function paintFollowUpResults() {
  const d = S.data.team, all = (d && d.tasks) || [];
  const q = (S.followQuery || '').trim().toLowerCase();
  const entries = all.map(t => ({ t, reasons: followReasons(t) })).filter(x => x.reasons.length && (!q || [safeTaskTitle(x.t), x.t.AssignedToName, x.t.TaskID].join(' ').toLowerCase().includes(q)));
  entries.sort((a, b) => (a.t.Due || '9999-99-99').localeCompare(b.t.Due || '9999-99-99') || safeTaskTitle(a.t).localeCompare(safeTaskTitle(b.t)));

  const groupTable = (label, list) => h`<section style="margin-bottom:24px">
    <h2 style="margin-bottom:10px">${label} <small class="num">${list.length}</small></h2>
    <div class="tablewrap"><table class="fixed-cols follow-table">
      <colgroup><col style="width:36%"><col style="width:20%"><col style="width:14%"><col style="width:18%"><col style="width:12%"></colgroup>
      <thead><tr><th scope="col">Task</th><th scope="col">Assigned to</th><th scope="col">Due date</th><th scope="col">Reason</th><th scope="col">Action</th></tr></thead>
      <tbody>${list.map(({ t, reasons }) => h`<tr>
        <td><button type="button" class="link" data-act="open" data-id="${t.TaskID}">${safeTaskTitle(t)}</button><br><small>${t.TaskID}${t.LastReminder ? ' · Reminded ' + t.LastReminder : ''}</small></td>
        <td>${t.AssignedToName}</td>
        <td class="${dueTone(t)}">${fmtDate(t.Due)}</td>
        <td>${reasons.map(r => { const isRed = r === 'Overdue' || r === 'Due today' || (r === 'Receipt pending' && ackUrgent(t)); return h`<span class="tag ${isRed ? 'red' : ''}" style="margin:2px 4px 2px 0">${r}</span>`; })}</td>
        <td>${t.CanRemind ? h`<button type="button" class="btn sm" data-act="openremind" data-id="${t.TaskID}">Remind</button>` : '—'}</td>
      </tr>`)}</tbody>
    </table></div>
  </section>`;

  let bodyHtml = '';
  if (!d) bodyHtml = h`<div class="sk" style="height:200px"></div>`;
  else if (!entries.length && q) bodyHtml = emptyStateH('findtasks', d.hasMore ? 'No matching follow-ups in the loaded tasks' : 'No follow-ups match your search', 'clearfollowsearch', 'Clear search');
  else if (!entries.length && d.hasMore) bodyHtml = h`<p class="sub">No follow-ups in the loaded tasks.</p>`;
  else if (!entries.length) bodyHtml = h`<div class="box"><p class="green" style="font-weight:600">You’re caught up — no team tasks currently need follow-up.</p></div>`;
  else if (S.followSort === 'date') bodyHtml = groupTable('Earliest due first', entries);
  else bodyHtml = h`${['Overdue', 'Due today', 'Receipt pending'].map(key => { const grp = entries.filter(x => x.reasons[0] === key); return grp.length ? groupTable(key, grp) : ''; })}`;

  const status = $('#follow-status');
  if (status) status.textContent = !d ? 'Loading team follow-ups…' : entries.length ? entries.length + (entries.length === 1 ? ' task needs' : ' tasks need') + ' attention' + (d.hasMore ? ' in the loaded tasks' : '') : '';
  mount($('#follow-results'), h`${bodyHtml}${d && d.hasMore ? h`<button type="button" class="btn" data-act="loadmoreteam" data-busy="Loading">Load more team tasks</button>` : ''}`);
}
async function openRemindDrawer(id) {
  const t = findTask(id); if (!t) return;
  let mailLeft = '—';
  try { const st = await api('apiMailStatus', S.token); mailLeft = `${st.status.remaining} / 100 remaining today`; } catch (e) {}
  const maskedTitle = t.IsConfidential ? 'Confidential task' : t.Title;
  const req = t.NeedsAck ? 'Please confirm receipt and start the task.' : 'Please update the task status when you have a moment.';
  const preview = `Hello ${t.AssignedToName},\n\nThis is a reminder about "${maskedTitle}" (${dueText(t)}). ${req}`;
  openDrawer(dheadH('Review email reminder', t.TaskID), h`<div class="stack">
    <dl class="detail-grid">
      <dt>To</dt><dd>${t.AssignedToName} (${t.AssignedTo})</dd>
      <dt>Due date</dt><dd>${fmtDate(t.Due)}</dd>
      <dt>Subject</dt><dd>Task reminder: ${maskedTitle}</dd>
      <dt>Last reminder</dt><dd>${t.LastReminder || 'No sent reminder recorded'}</dd>
      <dt>Daily mail quota</dt><dd>${mailLeft}</dd>
    </dl>
    <div class="mail-copy">${preview}</div>
    <p class="hint">Confidential titles are masked in email previews and sent via the authenticated Apps Script relay.</p>
  </div>`, h`<button type="button" class="btn" data-act="closedrawer">Close</button><button type="button" class="btn primary" data-act="sendremind" data-id="${t.TaskID}" data-busy="Sending">Send reminder</button>`);
}
function renderTeamBoard(movedId) {
  const d = S.data.team, all = (d && d.tasks) || [];
  const people = Array.from(new Map(all.map(t => [t.AssignedTo, t.AssignedToName])).entries()).sort((a, b) => a[1].localeCompare(b[1]));
  mount($('#view'), h`<div class="heading">
      <div><div class="overline">Supervisor</div><h1>Team board</h1></div>
      <div class="actions">
        <button type="button" class="btn" data-act="refreshteam" data-busy="Refreshing">↻ Refresh</button>
        ${canAssignTeam() ? h`<button type="button" class="btn primary" data-act="openassign">+ Assign task</button>` : ''}
      </div>
    </div>
    <div class="tools">
      <input type="search" id="tb-q" placeholder="Filter team board…" value="${S.teamBoardQuery || ''}" aria-label="Filter team board">
      <select id="tb-owner" aria-label="Filter by person"><option value="">All team members</option>${people.map(([c, n]) => h`<option value="${c}" ${S.teamBoardOwner === c ? 'selected' : ''}>${n} (${c})</option>`)}</select>
    </div>
    <div id="team-board-results"></div>`);
  paintTeamBoardResults(movedId);
}
function paintTeamBoardResults(movedId) {
  const d = S.data.team;
  const q = (S.teamBoardQuery || '').trim().toLowerCase();
  const visible = ((d && d.tasks) || []).filter(t => (!S.teamBoardOwner || t.AssignedTo === S.teamBoardOwner) && (!q || [safeTaskTitle(t), t.AssignedToName, t.TaskID].join(' ').toLowerCase().includes(q)));
  mount($('#team-board-results'), !d ? h`<div class="sk" style="height:220px"></div>` : visible.length ? kanbanBoardH(visible, 'team', movedId)
      : q || S.teamBoardOwner ? emptyStateH('findtasks', 'No matching team tasks', 'clearboardfilters', 'Clear filters')
      : canAssignTeam() ? emptyStateH('teamboard', 'No team tasks loaded', 'openassign', 'Assign a task')
      : emptyStateH('teamboard', 'No area tasks loaded'));
}

/* ================= Find Tasks (List + Calendar + Bulk Actions + Older Completed) ================= */
function teamStateOptions(region) {
  const list = (S.boot && S.boot.lists && S.boot.lists.states) || [];
  return Array.from(new Set(list.filter(s => !region || s.Region === region).map(s => s.State))).sort();
}
function teamDivisionOptions(region, state) {
  const L = (S.boot && S.boot.lists) || {};
  if ((L.divisionsList || []).length) return Array.from(new Set(L.divisionsList.filter(d => (!region || d.Region === region) && (!state || d.State === state)).map(d => d.Division))).sort();
  return L.divisions || [];
}
function renderFindTasks() {
  const L = (S.boot && S.boot.lists) || {}, f = S.filters.findtasks || {}, u = S.boot.user;
  const vm = S.taskView.findtasks || 'list';
  const advancedCount = ['priority', 'region', 'state', 'division'].filter(k => f[k]).length;
  const people = (S.boot.people || []).filter(p => p.c !== u.EmpCode);
  const stOpts = teamStateOptions(f.region || ''), dvOpts = teamDivisionOptions(f.region || '', f.state || '');
  mount($('#view'), h`<div class="heading">
      <div><div class="overline">Supervisor</div><h1>Find tasks</h1></div>
      <div class="actions">
        <button type="button" class="btn" data-act="refreshteam" data-busy="Refreshing">↻ Refresh</button>
        <button type="button" class="btn primary" data-act="openassign">+ Assign task</button>
      </div>
    </div>
    <div class="seg" role="group" aria-label="Layout" style="margin-bottom:14px">
      ${[['list', 'List'], ['calendar', 'Calendar']].map(([k, lbl]) => h`<button type="button" data-act="findview" data-v="${k}" aria-pressed="${vm === k}">${lbl}</button>`)}
    </div>
    <div class="tools find-filters">
      <input type="search" id="ft-search" placeholder="Search by task, person or ID…" value="${f.search || ''}" aria-label="Search tasks">
      <select id="ft-emp" data-ch="ftfilter" data-k="employee" aria-label="Filter by person"><option value="">All people</option>${people.map(p => h`<option value="${p.c}" ${f.employee === p.c ? 'selected' : ''}>${p.n} (${p.c})</option>`)}</select>
      <select id="ft-status" data-ch="ftfilter" data-k="status" aria-label="Filter by status"><option value="">All stages</option>${['Pending', 'In Progress', 'Completed'].map(s => h`<option value="${s}" ${f.status === s ? 'selected' : ''}>${s}</option>`)}</select>
      <button type="button" class="btn" data-act="morefindfilters" aria-controls="ft-more" aria-expanded="${!!S.findMoreOpen}">More filters${advancedCount ? ' (' + advancedCount + ')' : ''}</button>
    </div>
    <div class="tools find-filters" id="ft-more" ${S.findMoreOpen ? '' : 'hidden'}>
      <select id="ft-prio" data-ch="ftfilter" data-k="priority" aria-label="Filter by priority"><option value="">All priorities</option>${['Urgent', 'High', 'Normal', 'Low'].map(p => h`<option value="${p}" ${f.priority === p ? 'selected' : ''}>${p}</option>`)}</select>
      ${(u.isAdmin || u.isHeadOffice) && (L.regions || []).length ? h`<select id="ft-reg" data-ch="ftfilter" data-k="region" aria-label="Region"><option value="">All regions</option>${L.regions.map(r => h`<option value="${r}" ${f.region === r ? 'selected' : ''}>${r}</option>`)}</select>` : ''}
      ${stOpts.length ? h`<select id="ft-state" data-ch="ftfilter" data-k="state" aria-label="State"><option value="">All states</option>${stOpts.map(s => h`<option value="${s}" ${f.state === s ? 'selected' : ''}>${s}</option>`)}</select>` : ''}
      ${dvOpts.length ? h`<select id="ft-div" data-ch="ftfilter" data-k="division" aria-label="Division"><option value="">All divisions</option>${dvOpts.map(d => h`<option value="${d}" ${f.division === d ? 'selected' : ''}>${d}</option>`)}</select>` : ''}
    </div>
    <div id="ft-results"></div>`);
  renderFindResults();
}
// The normal team list stays unfiltered. Only a search across unloaded pages
// needs its own paginated result from the existing authorized task API.
function needsFindPage() {
  return !!S.data.team?.hasMore && Object.values(S.filters.findtasks).some(Boolean);
}
async function readFindPage(entry, append) {
  if (S.data.findtasks !== entry || !needsFindPage()) return;
  entry.loading = true;
  entry.error = '';
  try {
    const page = await api('apiListTasks', S.token, { ...S.filters.findtasks, scope: 'team', offset: append ? entry.nextOffset : 0 });
    if (S.data.findtasks !== entry) return;
    const seen = new Set(append ? entry.tasks.map(t => t.TaskID) : []);
    const tasks = (append ? entry.tasks : []).concat(page.tasks.filter(t => !seen.has(t.TaskID)));
    Object.assign(entry, page, { tasks });
  } catch (e) {
    if (!e.auth && S.data.findtasks === entry) entry.error = e.message;
  } finally {
    entry.loading = false;
    if (S.data.findtasks === entry && S.view === 'findtasks') renderFindResults();
  }
}
const queueFindPage = debounce(entry => readFindPage(entry, false), 250);
function resetFindResults() {
  S.data.findtasks = null;
  S.selected.findtasks.clear();
}
function renderFindResults(movedId) {
  const box = $('#ft-results'); if (!box) return;
  const vm = S.taskView.findtasks || 'list';
  const useSearchPage = needsFindPage();
  if (useSearchPage && !S.data.findtasks) {
    const entry = S.data.findtasks = { tasks: [], loading: true };
    queueFindPage(entry);
  }
  const d = useSearchPage ? S.data.findtasks : S.data.team;
  const filtered = Object.values(S.filters.findtasks).some(Boolean);
  const clear = filtered ? h`<button type="button" class="link" data-act="clearfindfilters">Clear filters</button>` : '';
  if (d?.error) {
    mount(box, h`<div class="notice bad" role="alert">${d.error}</div><div class="actions"><button type="button" class="btn" data-act="retryfind">Retry search</button>${clear}</div>`);
    return;
  }
  if (d?.loading && !d.tasks.length) { mount(box, h`<p class="sub" role="status">Searching team tasks…</p>${clear}`); return; }
  if (!d) { mount(box, h`<div class="sk" style="height:200px"></div>`); return; }
  const items = (d.tasks || []).filter(t => taskMatchesFilter(t, S.filters.findtasks));
  const calDay = vm === 'calendar' ? S.calDay.findtasks : '';
  const undated = calDay === 'undated';
  const visible = undated ? items.filter(t => !t.Due && t.Status !== 'Completed') : calDay ? items.filter(t => t.Due === calDay) : items;
  const title = undated ? 'Open tasks without a deadline' : calDay ? fmtFullDate(calDay) : 'Matching tasks';
  const count = !d.hasMore ? visible.length : calDay ? visible.length + ' loaded' : visible.length + ' of ' + d.total;
  const selCnt = S.selected.findtasks.size;
  mount(box, h`${vm === 'calendar' ? monthCalendarH(items, 'findtasks') : ''}
    <div class="row">
      <h2>${title} <small class="num">${count}</small></h2>
      <div class="actions">
        ${clear}
        ${calDay ? h`<button type="button" class="btn sm" data-act="clearfindday">Show all dates</button>` : ''}
        ${visible.length ? h`<button type="button" class="btn sm" data-act="ftselvisible">Select visible</button>` : ''}
        ${selCnt ? h`<button type="button" class="btn sm primary" data-act="ftbulk">Bulk actions · ${selCnt}</button><button type="button" class="btn sm" data-act="ftclear">Clear</button>` : ''}
      </div>
    </div>
    ${visible.length ? h`<div>${visible.map(t => taskRowH(t, 'findtasks', movedId))}</div>` : calDay ? h`<p class="sub">${undated ? 'No loaded open tasks without a deadline.' : 'No loaded tasks are due on this date.'}</p>`
      : Object.values(S.filters.findtasks).some(Boolean) ? h`<p class="sub">No tasks match your filters.</p>`
      : emptyStateH('teamboard', 'No team tasks loaded', 'openassign', 'Assign a task')}
    <div class="actions" style="margin-top:14px">
      ${d.hasMore ? h`<button type="button" class="btn" data-act="loadmorefind" ${d.loading ? 'disabled' : ''} data-busy="Loading">Load more tasks</button>` : ''}
      ${!S.older.team.exhausted ? h`<button type="button" class="btn" data-act="loadolderteam" data-busy="Loading">Load older completed (&gt;30d)</button>` : ''}
    </div>`);
}
function openBulkDrawer() {
  const ids = Array.from(S.selected.findtasks); if (!ids.length) return;
  const list = ids.map(findTask).filter(Boolean), u = S.boot.user;
  const assignable = (S.boot.people || []).filter(p => p.a);
  const canDelete = (u.isAdmin || u.isNazim) && list.some(t => t.CanDelete);
  const canReassign = (u.isAdmin || u.isNazim) && assignable.length > 0;
  openDrawer(dheadH('Bulk actions', ids.length + ' selected'), h`<form id="bulkForm" data-form="applybulk">
    <p class="notice">${ids.length} task(s) selected.</p>
    <label class="field"><span>Action</span><select id="bk-op">
      <option value="status">Change status</option>
      ${canReassign ? h`<option value="reassign">Reassign</option>` : ''}
      ${canDelete ? h`<option value="delete">Delete selected</option>` : ''}
    </select></label>
    <div id="bk-fields"></div>
    <div id="bk-err" class="notice bad" role="alert" hidden></div>
    <details style="margin-top:12px"><summary style="cursor:pointer;font-weight:600">Review selected (${list.length})</summary><ul style="margin:8px 0 0;padding-left:18px;font-size:13px">${list.map(t => h`<li>${safeTaskTitle(t)} <small class="muted">(${t.AssignedToName})</small></li>`)}</ul></details>
  </form>`, h`<button type="button" class="btn" data-act="closedrawer">Cancel</button><button type="button" class="btn primary" data-act="submitform" data-f="bulkForm" data-busy="Applying">Apply to ${ids.length}</button>`);

  const opEl = $('#bk-op'), fields = $('#bk-fields');
  const paintFields = () => {
    if (opEl.value === 'status') {
      mount(fields, h`<label class="field"><span>New status</span><select id="bk-status"><option value="In Progress">In Progress</option><option value="Completed">Completed</option><option value="Pending">Pending</option></select></label>
        <label class="field"><span>Reason if reopening completed tasks</span><textarea id="bk-reason" maxlength="1000" placeholder="Required only when reopening Completed tasks"></textarea></label>`);
    } else if (opEl.value === 'reassign') {
      mount(fields, h`<label class="field"><span>Reassign to</span><select id="bk-to">${assignable.map(p => h`<option value="${p.c}">${p.n} (${p.c})</option>`)}</select></label>`);
    } else {
      mount(fields, h`<p class="notice bad">This permanently deletes selected subordinate tasks (self-assigned or protected tasks are skipped).</p>`);
    }
  };
  opEl.onchange = paintFields;
  paintFields();
}
async function applyBulkForm(form, btn) {
  const err = $('#bk-err'); err.hidden = true;
  const ids = Array.from(S.selected.findtasks), op = $('#bk-op').value;
  if (!ids.length) return;
  await busy(btn, async () => {
    try {
      if (op === 'status') {
        const status = $('#bk-status').value, reason = ($('#bk-reason').value || '').trim();
        const r = await api('apiBulkUpdateTaskStatus', S.token, ids, status, reason);
        (r.updatedIds || []).forEach(id => { const t = findTask(id); if (t) { applyStatusLocal(t, status, status === 'In Progress' && !t.ReceivedAt); delete S.historyCache[id]; } });
        S.selected.findtasks.clear();
        closeDrawer(true); rerenderCurrentTaskView();
        toast(r.message || 'Tasks updated.');
      } else if (op === 'reassign') {
        const to = $('#bk-to').value;
        const r = await api('apiBulkReassignTasks', S.token, ids, to);
        (r.updatedTasks || []).forEach(t => { patchLocalTask(t); delete S.historyCache[t.TaskID]; });
        S.selected.findtasks.clear();
        closeDrawer(true); rerenderCurrentTaskView();
        toast(r.message || 'Tasks reassigned.');
      } else {
        const r = await api('apiBulkDeleteTasks', S.token, ids);
        (r.deletedIds || []).forEach(id => removeLocalTask(id));
        S.selected.findtasks.clear();
        closeDrawer(true); rerenderCurrentTaskView();
        toast(r.message || 'Tasks deleted.');
      }
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
}

/* ================= Assign (Batch Assignment + Role-Filtered Templates) ================= */
let TPL_CACHE = null;
async function ensureTemplatesLoaded() {
  if (TPL_CACHE) return TPL_CACHE;
  try { const r = await api('apiTaskTemplates', S.token); TPL_CACHE = r.templates || []; } catch (e) { TPL_CACHE = []; }
  return TPL_CACHE;
}
function tplAllowsRole(tpl, role) {
  if (!tpl) return false;
  if (tpl.all || !(tpl.roles && tpl.roles.length)) return true;
  return !role || tpl.roles.includes(role);
}
function assignFilteredPeople() {
  const meCode = S.boot && S.boot.user ? S.boot.user.EmpCode : '';
  const assignable = (S.boot.people || []).filter(p => p.a && p.c !== meCode), q = (S.assignDraft.searchPeople || '').trim().toLowerCase();
  return assignable.filter(p => !q || [p.n, p.c, p.r].join(' ').toLowerCase().includes(q));
}
function paintAssignPeopleList() {
  const list = assignFilteredPeople(), d = S.assignDraft;
  const box = $('#as-people-list');
  if (box) {
    mount(box, list.length ? h`${list.map(p => {
      const meta = [p.c, p.r].filter(Boolean).join(' · ');
      return h`<label class="check"><input type="checkbox" data-ch="asperson" data-c="${p.c}" ${d.assignees.has(p.c) ? 'checked' : ''}><span><b>${p.n}</b> <small class="muted">· ${meta}</small></span></label>`;
    })}` : h`<p class="sub" style="padding:10px">No matching employees.</p>`);
  }
  const btn = $('#as-selall-btn');
  if (btn) btn.textContent = list.length ? `Select all (${list.length})` : 'Select all';
}
function paintAssignQueuedTitles() {
  const box = $('#as-queued-titles'); if (!box) return;
  const list = S.assignDraft.titles || [];
  mount(box, list.length ? h`<div class="chips" style="margin:8px 0 0">${list.map((tt, idx) => h`<span class="chip">${tt} <button type="button" style="border:0;background:transparent;padding:0 0 0 4px" data-act="as-rmtitle" data-i="${idx}" aria-label="Remove">✕</button></span>`)}</div>` : '');
}
function syncAssignSelectionUI() {
  const d = S.assignDraft, meCode = S.boot && S.boot.user ? S.boot.user.EmpCode : '', assignable = (S.boot.people || []).filter(p => p.a && p.c !== meCode);
  const selPeople = assignable.filter(p => d.assignees.has(p.c));
  const selRoles = Array.from(new Set(selPeople.map(p => p.r).filter(Boolean)));
  const head = $('#as-rec-head');
  if (head) head.textContent = `1. Recipients (${d.assignees.size} selected)`;
  const prioSel = $('#as-prio'), prioHint = $('#as-prio-hint');
  if (prioSel) {
    const allowHigh = canUseHighPriority(Array.from(d.assignees));
    if (!allowHigh && (d.priority === 'Urgent' || d.priority === 'High')) d.priority = 'Normal';
    const prios = allowHigh ? ['Low', 'Normal', 'High', 'Urgent'] : ['Low', 'Normal'];
    prioSel.innerHTML = prios.map(pr => `<option value="${pr}" ${pr === d.priority ? 'selected' : ''}>${pr}</option>`).join('');
    if (prioHint) prioHint.hidden = allowHigh;
  }
  paintAssignTemplates(selRoles);
  paintAssignSummary();
}
function openAssignDrawer() {
  const u = S.boot && S.boot.user;
  if (!canAssignTeam()) return openSelfTaskDrawer();
  const d = S.assignDraft;
  if (u.EmpCode) d.assignees.delete(u.EmpCode);
  const allowHigh = canUseHighPriority(Array.from(d.assignees));
  if (!allowHigh && (d.priority === 'Urgent' || d.priority === 'High')) d.priority = 'Normal';
  const prios = allowHigh ? ['Low', 'Normal', 'High', 'Urgent'] : ['Low', 'Normal'];

  openDrawer(dheadH('Assign task', 'Choose recipients and task details'), h`<div id="assignDrawerForm" class="assign-form">
    <section class="assign-sec">
      <div class="assign-sec-head">
        <h3 id="as-rec-head">1. Recipients (${d.assignees.size} selected)</h3>
        <div class="actions">
          <button type="button" class="btn sm" id="as-selall-btn" data-act="as-selall">Select all</button>
          <button type="button" class="btn sm" data-act="as-selnone">Clear</button>
        </div>
      </div>
      <input type="search" id="as-pq" placeholder="Search employee by name or code…" value="${d.searchPeople}" aria-label="Search employees">
      <div class="checklist" id="as-people-list" style="max-height:190px"></div>
    </section>

    <section class="assign-sec">
      <h3>2. Task details</h3>
      <div class="field">
        <label for="as-title">Task title</label>
        <div class="actions" style="flex-wrap:nowrap">
          <input id="as-title" type="text" maxlength="200" value="${d.titleInput}" placeholder="Enter task title (press Enter to queue multiple)…" autofocus>
          <button type="button" class="btn sm" data-act="as-addtitle" style="white-space:nowrap">+ Queue</button>
        </div>
        <div id="as-queued-titles"></div>
      </div>
      <div class="field">
        <label for="as-notes">Instructions <small class="muted">(optional)</small></label>
        <textarea id="as-notes" maxlength="2000" placeholder="Add notes or steps for the employee…" style="min-height:64px">${d.notes}</textarea>
      </div>
      ${dateFieldH('as-due', 'Due date', d.due || todayKey())}
      <div class="field">
        <label for="as-prio">Priority</label>
        <select id="as-prio">${prios.map(pr => h`<option value="${pr}" ${pr === d.priority ? 'selected' : ''}>${pr}</option>`)}</select>
        <small id="as-prio-hint" class="hint" ${allowHigh ? 'hidden' : ''}>Urgent/High hidden for non-Nazim accounts.</small>
      </div>
      <label class="check" style="border:0;padding:4px 0 0"><input type="checkbox" id="as-notify" ${d.notify ? 'checked' : ''}><span>Send email notification on assign</span></label>
    </section>

    <details class="assign-sec">
      <summary class="assign-tpl-toggle"><span>3. Ready-made templates <small class="muted">(optional)</small></span></summary>
      <div class="assign-sec">
        <input type="search" id="as-tq" placeholder="Search templates…" value="${d.searchTpl}" aria-label="Search templates">
        <div id="as-tpl-box"><p class="sub">Loading templates…</p></div>
      </div>
    </details>

    <div id="as-err" class="notice bad" role="alert" hidden></div>
    <div id="as-summary" class="sub"></div>
  </div>`, h`<button type="button" class="btn" data-act="clearassign">Reset</button>
    <span style="flex:1"></span>
    <button type="button" class="btn" data-act="closedrawer">Cancel</button>
    <button type="button" class="btn primary" id="as-submit-btn" data-act="as-submit" data-busy="Assigning" disabled>Assign task(s)</button>`, true);

  bindDatePicker('as-due', ymd => { S.assignDraft.due = ymd; paintAssignSummary(); });
  paintAssignPeopleList();
  paintAssignQueuedTitles();
  syncAssignSelectionUI();
  if (!TPL_CACHE) ensureTemplatesLoaded().then(() => { if ($('#assignDrawerForm')) syncAssignSelectionUI(); });
}
function paintAssignTemplates(selRoles) {
  const box = $('#as-tpl-box'); if (!box) return;
  if (!TPL_CACHE) { mount(box, h`<p class="sub">Loading templates…</p>`); return; }
  const d = S.assignDraft, q = (d.searchTpl || '').trim().toLowerCase();
  const list = TPL_CACHE.filter(t => (!q || (t.title + ' ' + (t.description || '')).toLowerCase().includes(q)) && (!selRoles.length || selRoles.some(r => tplAllowsRole(t, r))));
  if (!list.length) { mount(box, h`<p class="sub">${selRoles.length ? 'No active templates match the selected employee roles.' : 'No active templates found.'}</p>`); return; }
  const chosenSet = d.tpl._all || (d.tpl._all = new Set());
  mount(box, h`<div class="checklist" style="max-height:170px">${list.map(t => h`<label class="check"><input type="checkbox" data-ch="astpl" data-id="${t.id}" ${chosenSet.has(t.id) ? 'checked' : ''}><span><b>${t.title}</b> <small class="muted">${t.all || !t.roles.length ? '(All roles)' : '(' + t.roles.join(', ') + ')'}</small></span></label>`)}</div>`);
}
function paintAssignSummary() {
  const box = $('#as-summary'), btn = $('#as-submit-btn');
  const d = S.assignDraft, tpls = Array.from(d.tpl._all || []);
  const typed = d.titleInput.trim() ? [d.titleInput.trim()] : [];
  const totalTasks = d.titles.length + typed.length + tpls.length;
  const batchTotal = d.assignees.size * totalTasks;
  if (box) {
    mount(box, batchTotal > 0
      ? h`Ready: <b>${d.assignees.size}</b> employee(s) × <b>${totalTasks}</b> task(s) = <b class="num">${batchTotal}</b> assignment(s)${batchTotal > 200 ? h` <span class="red">(max 200 per save)</span>` : ''}`
      : 'Select at least one employee and enter a task title or template.');
  }
  if (btn) {
    btn.disabled = batchTotal === 0 || batchTotal > 200;
    btn.textContent = batchTotal > 0 ? `Assign ${batchTotal} task${batchTotal === 1 ? '' : 's'}` : 'Assign task(s)';
  }
}
async function submitAssignBatch(btn) {
  const d = S.assignDraft, err = $('#as-err'); if (err) err.hidden = true;
  const dueRaw = $('#as-due') ? $('#as-due').value.trim() : toDmy(d.due || todayKey());
  const due = dueRaw ? parseDmyOrYmd(dueRaw) : '';
  if (!due) { if (err) { err.textContent = 'Enter a valid due date as DD/MM/YYYY.'; err.hidden = false; } return; }
  const titles = d.titles.slice();
  if (d.titleInput.trim()) titles.push(d.titleInput.trim());
  const tplIds = Array.from(d.tpl._all || []);
  const meCode = S.boot && S.boot.user ? S.boot.user.EmpCode : '';
  const targets = Array.from(d.assignees).filter(c => c !== meCode);
  if (!targets.length || (!titles.length && !tplIds.length)) {
    if (err) { err.textContent = 'Select at least one employee and provide a task title or template.'; err.hidden = false; }
    return;
  }

  const tplList = (TPL_CACHE || []).filter(x => tplIds.includes(x.id));
  const empByCode = {}; (S.boot.people || []).forEach(p => { empByCode[p.c] = p; });
  const templateGroups = [];
  tplList.forEach(tp => {
    const eligible = targets.filter(c => empByCode[c] && tplAllowsRole(tp, empByCode[c].r));
    if (eligible.length) templateGroups.push({ assignedTo: eligible, templateIds: [tp.id] });
  });
  const payload = {
    requestId: 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 12),
    tasks: titles.map(title => ({ title, description: d.notes.trim(), dueDate: due || undefined })),
    assignedTo: targets,
    dueDate: due || undefined,
    description: d.notes.trim(),
    priority: d.priority,
    notify: !!d.notify,
    templateGroups
  };
  await busy(btn, async () => {
    try {
      const r = await api('apiCreateTask', S.token, payload);
      if (r.createdTasks) insertLocalTasks(r.createdTasks);
      S.assignDraft = { assignees: new Set(), titles: [], titleInput: '', notes: '', due: '', priority: 'Normal', notify: true, tpl: {}, searchPeople: '', searchTpl: '' };
      closeDrawer(true);
      toast(`${r.count || 0} task(s) assigned.`);
      rerenderCurrentTaskView();
    } catch (e) { if (err) { err.textContent = e.message; err.hidden = false; } else toast(e.message, true); }
  });
}

/* ================= Streamlined Dashboard (Status by Filtration + Useful Terms) ================= */
function dashSelectH(key, label, options, placeholder) {
  const sel = S.dashFilters[key] || '';
  return h`<label class="field" style="margin:0;min-width:140px;flex:1 1 150px"><span>${label}</span><select data-ch="dashfilter" data-k="${key}"><option value="">${placeholder || 'All'}</option>${options.map(x => { const val = typeof x === 'string' ? x : x.code, txt = typeof x === 'string' ? x : x.name + ' · ' + x.code; return h`<option value="${val}" ${sel === val ? 'selected' : ''}>${txt}</option>`; })}</select></label>`;
}
function renderDashboard() {
  const d = S.dashboard, o = (d && d.options) || { regions: [], states: [], stateTree: [], divisionTree: [], locations: [], roles: [], employees: [], nazims: [] };
  const u = S.boot && S.boot.user || {};
  const isAdmin = !!(u.isAdmin || u.isHeadOffice);
  const selReg = S.dashFilters.region || '', selState = S.dashFilters.state || '';
  const stOpts = (o.stateTree && o.stateTree.length) ? Array.from(new Set(o.stateTree.filter(s => !selReg || s.Region === selReg).map(s => s.State))).sort() : (o.states || []);
  const dvOpts = (o.divisionTree && o.divisionTree.length) ? Array.from(new Set(o.divisionTree.filter(dv => (!selReg || dv.Region === selReg) && (!selState || dv.State === selState)).map(dv => dv.Division))).sort() : (o.locations || []);
  const activeCount = Object.keys(S.dashFilters).filter(k => S.dashFilters[k] && k !== 'offset').length;

  mount($('#view'), h`<div class="heading">
      <div>
        <div class="overline">${d ? (d.fromCache ? 'Cached snapshot (' + (d.asOf || 'just now') + ') · 0 task reads' : (d.syncMode === 'delta' ? 'Delta synced ' : 'Synced ') + (d.asOf || 'just now')) : 'Loading dashboard…'}</div>
        <h1>Supervisor dashboard</h1>
      </div>
      <div class="actions no-print">
        <button type="button" class="btn" data-act="dashtogglefilters">${S.dashFilterOpen ? 'Hide filters ▴' : 'Filters ▾'}${activeCount ? h` (${activeCount})` : ''}</button>
        ${activeCount ? h`<button type="button" class="btn danger" data-act="dashreset">Clear</button>` : ''}
        <button type="button" class="btn" data-act="tab" data-v="followups">Open follow-ups</button>
        <button type="button" class="btn" data-act="printdash">Print</button>
        <button type="button" class="btn primary" data-act="refreshdash" data-busy="Refreshing">↻ Refresh</button>
      </div>
    </div>
    <div id="dash-filters" class="box no-print" ${S.dashFilterOpen ? '' : 'hidden'}>
      <div class="tools m-0">
        ${isAdmin && (o.regions || []).length ? dashSelectH('region', 'Region', o.regions, 'All regions') : ''}
        ${(isAdmin || u.AppRole === 'Region Admin') && stOpts.length ? dashSelectH('state', 'State', stOpts, 'All states') : ''}
        ${(isAdmin || u.AppRole === 'Region Admin' || u.AppRole === 'State Admin') && dvOpts.length ? dashSelectH('location', 'Division', dvOpts, 'All divisions') : ''}
        ${(isAdmin || u.isAreaAdmin) && (o.roles || []).length ? dashSelectH('role', 'Role', o.roles, 'All roles') : ''}
        ${isAdmin && (o.nazims || []).length ? dashSelectH('nazim', 'Nazim', o.nazims, 'All Nazims') : ''}
        ${dashSelectH('employee', 'Employee', o.employees || [], 'Everyone')}
        ${dashSelectH('priority', 'Priority', ['Urgent', 'High', 'Normal', 'Low'], 'All priorities')}
      </div>
    </div>
    <div class="tabs no-print" role="tablist" aria-label="Dashboard sections">
      <button type="button" role="tab" data-act="dashtab" data-t="overview" aria-pressed="${S.dashTab === 'overview'}">Overview &amp; status</button>
      <button type="button" role="tab" data-act="dashtab" data-t="calendar" aria-pressed="${S.dashTab === 'calendar'}">Calendar &amp; congestion</button>
    </div>
    <div id="dash-body"></div>`);

  if (!d) loadDashboard(false);
  else paintDashboard();
}
async function loadDashboard(forceRefresh) {
  const seq = ++S.dashSeq;
  const payload = Object.assign({}, S.dashFilters);
  if (forceRefresh) payload.forceRefresh = true;
  try {
    const d = await api('apiDashboardData', S.token, payload);
    if (seq !== S.dashSeq) return;
    S.dashboard = d;
    if (S.view === 'dashboard') renderDashboard();
    else if (S.view === 'workload') paintWorkloadBody();
  } catch (e) {
    if (!e.auth && seq === S.dashSeq) toast(e.message, true);
  }
}
function barChartH(pairs) {
  const max = Math.max(1, ...pairs.map(p => p[1]));
  return pairs.length ? h`<div class="bars">${pairs.map(([label, v, tone]) => h`<div><div class="bar-name"><span>${label}</span><b class="num">${v}</b></div><div class="track"><i class="${tone || ''}" style="width:${v ? Math.max(3, Math.round(100 * v / max)) : 0}%"></i></div></div>`)}</div>` : h`<p class="sub">No data for this selection.</p>`;
}
function breakdownCardH(title, pairs) {
  const total = pairs.reduce((s, p) => s + p[1], 0);
  const strip = pairs.filter(p => p[1] > 0).map(([, cnt, tone]) => h`<i class="${tone}" style="flex:${cnt}"></i>`);
  return h`<section class="box breakdown m-0">
    <h2 style="margin-bottom:4px">${title}</h2>
    <div class="distribution" aria-hidden="true">${strip}</div>
    <dl>${pairs.map(([lbl, cnt, tone]) => h`<div><dt><i class="swatch ${tone}"></i>${lbl}</dt><dd class="num">${cnt} <small>(${total ? Math.round(cnt * 100 / total) : 0}%)</small></dd></div>`)}</dl>
  </section>`;
}
function computeDeadlineTrend() {
  const all = ((S.data.team && S.data.team.tasks) || []).concat((S.data.mine && S.data.mine.tasks) || []);
  const td = todayKey(), weeks = [];
  for (let i = 0; i < 4; i++) {
    const start = addDaysKey(td, -27 + 7 * i), end = addDaysKey(td, -21 + 7 * i);
    const due = all.filter(t => t.Due && t.Due >= start && t.Due <= end);
    const onTime = due.filter(t => t.Status === 'Completed' && (!t.Completed || t.Completed.slice(0, 10) <= t.Due)).length;
    const lateDone = due.filter(t => t.Status === 'Completed' && t.Completed && t.Completed.slice(0, 10) > t.Due).length;
    const open = due.filter(t => t.Status !== 'Completed').length;
    weeks.push({ label: `${fmtDate(start)} – ${fmtDate(end)}`, total: due.length, onTime, lateDone, open });
  }
  return weeks;
}
function paintDashboard() {
  const box = $('#dash-body'); if (!box) return;
  const d = S.dashboard;
  if (!d) { mount(box, h`<div class="sk" style="height:260px"></div>`); return; }

  if (S.dashTab === 'calendar') {
    const up = d.upcomingLoad || [], calItems = d.calendarTasks || [];
    mount(box, h`<section class="box">
        <h2>14-day workload forecast</h2>
        <p class="sub">Open deadlines across the next two weeks for this selection.</p>
        <div class="heat-strip">${up.map(day => h`<div class="heat-cell ${day.isToday ? 'today' : ''} ${day.open >= 5 ? 'busy' : ''}">
          <div>${day.weekday} ${day.dayNum}</div>
          <b class="num">${day.open}</b>
        </div>`)}</div>
      </section>
      ${monthCalendarH(calItems, 'dashboard')}`);
    return;
  }

  const c = d.counts || {}, sm = d.summary || {}, due = d.due || {};
  const activeSt = S.dashFilters.status || '';
  const total = c.Total || 0, pend = c.Pending || 0, prog = c['In Progress'] || 0, done = c.Completed || 0, late = c.Overdue || 0;
  const grpMap = {
    Person: (d.byEmployee || []).slice(0, 8).map(x => [x.name, x.open, x.overdue ? 'red' : '']),
    Area: (d.byLocation || []).slice(0, 8).map(x => [x.label, x.open, x.overdue ? 'red' : '']),
    Role: (d.byRole || []).slice(0, 8).map(x => [x.label, x.open, x.overdue ? 'red' : ''])
  };
  const duePairs = [
    ['Overdue', late, 'red'],
    ['Due today', due['Due today'] || 0, 'red'],
    ['Next 7 days', due['Due within 7 days'] || 0, ''],
    ['Due later', due['Due later'] || 0, '']
  ];
  if (due['No due date']) duePairs.push(['No deadline', due['No due date'], '']);
  const weekly = (d.weekly || []).slice(-4);
  const dueTrend = computeDeadlineTrend();
  const drill = d.drilldown || { total: 0, tasks: [], hasMore: false };
  const kpi = (st, label, val, sub, cls) => h`<button type="button" class="metric clickable" data-act="dashkpi" data-status="${st}" aria-pressed="${activeSt === st}">
    <span>${label}</span>
    <strong class="num ${cls || ''}">${val}</strong>
    <small>${sub}</small>
  </button>`;

  mount(box, h`<div class="metrics">
      ${kpi('', 'Total tasks', total, `${sm.managerTasks || 0} assigned · ${sm.selfTasks || 0} self`)}
      ${kpi('Pending', 'Pending', pend, `${sm.awaitingConfirm || 0} receipt pending`, '')}
      ${kpi('In Progress', 'In Progress', prog, `${sm.avgCycleDays != null ? sm.avgCycleDays + 'd avg cycle' : 'Active work'}`)}
      ${kpi('Completed', 'Completed', done, `${total ? (d.completionRate || 0) + '%' : '—'} completion · ${total && sm.onTimeRate != null ? sm.onTimeRate + '%' : '—'} on time`, 'green')}
      ${kpi('Overdue', 'Overdue', late, late ? 'Needs follow-up' : 'Nothing overdue', late ? 'red' : '')}
    </div>
    <div class="twocol">
      <section class="box m-0"><h2>When work is due</h2>${barChartH(duePairs)}</section>
      <section class="box m-0">
        <div class="row"><h2>Open workload</h2><select id="dash-grp" aria-label="Group workload by">${['Person', 'Area', 'Role'].map(g => h`<option value="${g}" ${S.dashGroup === g ? 'selected' : ''}>${g}</option>`)}</select></div>
        ${barChartH(grpMap[S.dashGroup] || [])}
      </section>
    </div>
    <section class="box">
        <div class="row"><h2>Recent weekly activity</h2><span class="tag">${sm.netDeltaThisWeek < 0 ? 'Clearing backlog' : sm.netDeltaThisWeek > 0 ? '+' + sm.netDeltaThisWeek + ' this week' : 'No net change'}</span></div>
        <div class="tablewrap" style="margin:8px 0 0"><table><thead><tr><th>Week</th><th>Created</th><th>Completed</th></tr></thead><tbody>${weekly.map(w => h`<tr><td>${w.label}</td><td class="num">${w.created}</td><td class="num green">${w.completed}</td></tr>`)}</tbody></table></div>
      </section>
    ${dueTrend.some(w => w.total > 0) ? h`<section class="box">
      <h2>Deadline trend by due week</h2>
      <div class="tablewrap" style="margin:10px 0 0"><table><thead><tr><th>Due week</th><th>Tasks due</th><th>Finished on time</th><th>Finished late</th><th>Still open</th></tr></thead><tbody>${dueTrend.map(w => h`<tr><td>${w.label}</td><td class="num">${w.total}</td><td class="num green">${w.onTime}</td><td class="num ${w.lateDone ? 'red' : ''}">${w.lateDone}</td><td class="num">${w.open}</td></tr>`)}</tbody></table></div>
    </section>` : ''}
    <details class="box" ${activeSt ? 'open' : ''}>
      <summary>Filtered tasks (${drill.total}) ${activeSt ? h`<span class="tag">${activeSt}</span>` : ''}</summary>
      ${drill.tasks.length ? h`<div class="tablewrap" style="margin:8px 0 0"><table><thead><tr><th>Task</th><th>Assigned to</th><th>Stage</th><th>Due</th><th>Priority</th></tr></thead><tbody>${drill.tasks.map(t => h`<tr>
        <td><button type="button" class="link" data-act="open" data-id="${t.TaskID}">${safeTaskTitle(t)}</button></td>
        <td>${t.AssignedToName}</td>
        <td>${statusTag(t.Status)}</td>
        <td class="${t.Overdue ? 'red' : ''}">${fmtDate(t.Due)}</td>
        <td>${priBadge(t.Priority)}</td>
      </tr>`)}</tbody></table></div>` : h`<p class="sub">No tasks match the current selection.</p>`}
    </details>`);
}

/* ================= Employee Workload View (from New Ui, 0 extra reads) ================= */
function paintWorkloadOptions() {
  const people = (S.boot && S.boot.people) || [], q = (S.workloadSearch || '').trim().toLowerCase();
  const filtered = people.filter(p => !q || (p.n + ' ' + p.c + ' ' + p.r).toLowerCase().includes(q));
  if (!S.workloadOwner || !filtered.some(p => p.c === S.workloadOwner)) {
    const firstTeam = filtered.find(p => p.c !== S.boot.user.EmpCode) || filtered[0] || people[0];
    S.workloadOwner = firstTeam ? firstTeam.c : '';
  }
  const sel = $('#wl-emp');
  if (sel) mount(sel, filtered.length ? h`${filtered.map(p => h`<option value="${p.c}" ${p.c === S.workloadOwner ? 'selected' : ''}>${p.n} (${p.c})</option>`)}` : h`<option value="">No matching employee</option>`);
}
function renderWorkload() {
  mount($('#view'), h`<div class="heading">
      <div><div class="overline">Supervisor</div><h1>Employee workload</h1></div>
      <div class="actions">
        <button type="button" class="btn" data-act="refreshteam" data-busy="Refreshing">↻ Refresh</button>
        <button type="button" class="btn primary" data-act="openassign">+ Assign task</button>
      </div>
    </div>
    <div class="tools">
      <input type="search" id="wl-q" placeholder="Filter people…" value="${S.workloadSearch || ''}" aria-label="Filter employees">
      <select id="wl-emp" aria-label="Employee"></select>
    </div>
    <div id="wl-body"></div>`);
  paintWorkloadOptions();
  if (!S.data.team) ensureTeamFresh(false).then(() => { if (S.view === 'workload') paintWorkloadBody(); });
  else paintWorkloadBody();
}
function paintWorkloadBody() {
  const box = $('#wl-body'); if (!box) return;
  if (!S.data.team) { mount(box, h`<div class="sk" style="height:220px"></div>`); return; }
  const emp = (S.boot.people || []).find(p => p.c === S.workloadOwner);
  const allPool = (S.data.team.tasks || []).concat((S.data.mine && S.data.mine.tasks) || []);
  const mineOrEmp = allPool.filter(t => t.AssignedTo === S.workloadOwner);
  const open = mineOrEmp.filter(t => t.Status !== 'Completed').sort((a, b) => (a.Due || '9999-99-99').localeCompare(b.Due || '9999-99-99') || Number(!!b.NeedsAck) - Number(!!a.NeedsAck));
  const pending = open.filter(t => t.Status === 'Pending').length;
  const inProg = open.length - pending;
  const late = open.filter(t => t.Overdue).length;
  const done = mineOrEmp.filter(t => t.Status === 'Completed').length;
  const next = open[0] || null;

  mount(box, h`${emp ? h`<p class="sub" style="margin-bottom:14px">${emp.n} · ${emp.r}${emp.g ? ' · ' + [emp.g, emp.s, emp.d].filter(Boolean).join(' › ') : ''}</p>` : ''}
    <div class="metrics">
      <div class="metric"><span>Open tasks</span><strong class="num">${open.length}</strong></div>
      <div class="metric"><span>Pending</span><strong class="num">${pending}</strong></div>
      <div class="metric"><span>Overdue</span><strong class="num ${late ? 'red' : ''}">${late}</strong></div>
      <div class="metric"><span>Completed (30d)</span><strong class="num green">${done}</strong></div>
    </div>
    <div class="twocol">
      ${breakdownCardH('Work by stage', [['Pending', pending, 'neutral'], ['In Progress', inProg, 'neutral'], ['Completed', done, 'green']])}
      <section class="box stack m-0">
        <h2>Earliest due</h2>
        ${next ? h`<div>${statusTag(next.Status)} ${priBadge(next.Priority)}</div>
          <h3>${safeTaskTitle(next)}</h3>
          <p class="${next.Overdue ? 'red' : 'sub'}">${dueText(next)}</p>
          <div><button type="button" class="btn primary" data-act="open" data-id="${next.TaskID}">Open task →</button></div>`
        : h`<p class="green" style="font-weight:600">All assigned work is complete.</p>`}
      </section>
    </div>
    <h2 style="margin:8px 0">Upcoming work</h2>
    <div class="tablewrap"><table>
      <thead><tr><th>Task</th><th>Due date</th><th>Stage</th><th>Priority</th></tr></thead>
      <tbody>${open.length ? open.map(t => h`<tr><td><button type="button" class="link" data-act="open" data-id="${t.TaskID}">${safeTaskTitle(t)}</button></td><td class="${t.Overdue ? 'red' : ''}">${dueText(t)}</td><td>${statusTag(t.Status)}</td><td>${priBadge(t.Priority)}</td></tr>`) : h`<tr><td colspan="4" class="sub">No open tasks for this employee.</td></tr>`}</tbody>
    </table></div>`);
}

/* ================= Email & Reminders (New Ui layout + live Apps Script relay APIs) ================= */
const DAYS_LIST = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const fmtHour12 = hr => { const n = Number(hr) || 0; return ((n % 12) || 12) + ':00 ' + (n < 12 ? 'AM' : 'PM'); };
function renderMail() {
  const md = S.mailData, m = md && md.mail;
  mount($('#view'), h`<div class="heading">
      <div><div class="overline">Operations</div><h1>Email and reminders</h1></div>
      <div class="actions">
        ${m ? h`<span class="tag ${m.remaining <= 10 ? 'red' : 'green'}">${m.remaining} / 100 daily quota left</span>` : ''}
        <button type="button" class="btn" data-act="refreshmail" data-busy="Refreshing">↻ Refresh</button>
      </div>
    </div>
    ${m ? h`<div class="metrics">
      <div class="metric"><span>Sent today</span><strong class="num">${m.sentToday}</strong></div>
      <div class="metric"><span>Remaining today</span><strong class="num green">${m.remaining}</strong></div>
      <div class="metric"><span>Queued</span><strong class="num ${m.queued ? 'red' : ''}">${m.queued}</strong></div>
      <div class="metric"><span>Failed today</span><strong class="num ${m.failedToday ? 'red' : ''}">${m.failedToday}</strong></div>
    </div>` : ''}
    <div class="tabs" role="tablist" aria-label="Email sections">
      ${['Summaries', 'Recurring schedules', 'Queue and history'].map(t => h`<button type="button" role="tab" data-act="mailtab" data-v="${t}" aria-pressed="${S.mailTab === t}">${t}</button>`)}
    </div>
    <div id="mail-body"></div>`);
  paintMailTab();
  if (!S.mailData) loadMailOverview(true);
  if (S.boot.user.isAdmin && !S.mailManagerLoaded) loadMailManagerOptions();
}
function paintMailTab() {
  const box = $('#mail-body'); if (!box) return;
  const u = S.boot.user, admin = u.isAdmin, md = S.mailData;
  if (S.mailTab === 'Summaries') {
    mount(box, h`<div class="twocol">
      <section class="box stack m-0">
        <h2>Email pending tasks to employees</h2>
        <p class="sub">Send each employee in your team an individual summary of their own open tasks. Confidential titles stay masked.</p>
        <div><button type="button" class="btn primary" data-act="mailemployees" data-busy="Preparing">Email my employees separately</button></div>
        <div id="mail-emp-res"></div>
      </section>
      <section class="box stack m-0">
        <h2>Send me one team summary</h2>
        <p class="sub">Email one combined team report to your own address (${u.Email || 'no email set'}).</p>
        <div><button type="button" class="btn" data-act="mailteam" data-busy="Preparing">Email combined team summary to me</button></div>
        <div id="mail-team-res"></div>
      </section>
    </div>
    ${admin ? h`<section class="box stack">
      <div class="row m-0"><h2>Email selected Nazims</h2><input type="search" id="mail-mq" style="max-width:250px" placeholder="Filter Nazims…" value="${S.mailManagerSearch || ''}" aria-label="Filter Nazims"></div>
      <div id="mail-mgr-box"><p class="sub">Loading active Nazims…</p></div>
      <div class="actions">
        <button type="button" class="btn sm" data-act="allmanagers">Select all</button>
        <button type="button" class="btn sm" data-act="clearmanagers">Clear</button>
        <button type="button" class="btn primary" data-act="mailmanagers" data-busy="Preparing">Send to selected Nazims</button>
      </div>
      <div id="mail-mgr-res"></div>
    </section>` : ''}`);
    if (admin) { if (S.mailManagerLoaded) paintMailManagers(); else loadMailManagerOptions(); }
    return;
  }
  if (!md) { mount(box, h`<div class="sk" style="height:200px"></div>`); return; }
  if (S.mailTab === 'Recurring schedules') {
    const cfg = md.config || {}, sched = md.schedule || [];
    mount(box, h`<div class="box">
      <div class="row"><div><h2>Recurring schedules</h2><p class="sub">Daily hour: <b>${fmtHour12(cfg.DAILY_RUN_HOUR)}</b> · Relay: <b class="${cfg.relayConfigured ? 'green' : 'red'}">${cfg.relayConfigured ? 'Connected' : 'Not configured'}</b></p></div>
        ${admin ? h`<button type="button" class="btn" data-act="goadmin" data-t="schedules">Edit schedule rules</button>` : ''}
      </div>
      ${sched.length ? h`<div class="tablewrap" style="margin:10px 0 0"><table><thead><tr><th>Role</th><th>Region</th><th>Repeats</th><th>Scheduled day</th><th>State</th></tr></thead><tbody>${sched.map(s => {
        const wk = s.DayOfWeek !== '' && s.DayOfWeek != null;
        return h`<tr><td><b>${s.Role}</b></td><td>${s.Region || 'All regions'}</td><td>${wk ? 'Weekly' : 'Monthly'}</td><td>${wk ? (DAYS_LIST[(Number(s.DayOfWeek) || 1) - 1] || s.DayOfWeek) : ('Day ' + s.DayOfMonth)}</td><td>${s.Active === 'Y' ? h`<span class="tag green">Active</span>` : h`<span class="tag red">Paused</span>`}</td></tr>`;
      })}</tbody></table></div>` : h`<p class="sub">No recurring rules configured.</p>`}
    </div>`);
    return;
  }
  const m = md.mail || {}, q = md.queueItems || [], logs = md.recentLogs || [];
  const total = Math.max(1, (m.sentToday || 0) + (m.remaining || 0));
  mount(box, h`<section class="box">
      <div class="row"><h2>Daily quota &amp; queue controls</h2>
        ${admin ? h`<div class="actions">
          <button type="button" class="btn primary sm" data-act="runmail" data-busy="Sending">Run queued mail</button>
          <button type="button" class="btn sm" data-act="retryquota" data-busy="Requeuing">Retry failed mail</button>
          <button type="button" class="btn sm" data-act="testmail" data-busy="Sending">Send test mail</button>
        </div>` : ''}
      </div>
      <div class="meter"><i style="width:${(m.sentToday || 0) * 100 / total}%;background:var(--green)"></i></div>
      <p class="sub num">${m.sentToday || 0} sent · ${m.remaining || 0} left · ${m.queued || 0} queued · ${m.quotaBlocked || 0} quota-blocked</p>
    </section>
    <div class="twocol">
      <section class="box m-0"><h2>Queue (${q.length})</h2>
        ${q.length ? h`<div class="tablewrap" style="margin:10px 0 0"><table><thead><tr><th>Recipient</th><th>Subject</th><th>Status</th></tr></thead><tbody>${q.map(x => h`<tr><td><b>${x.toEmpCode || '—'}</b><br><small>${x.toEmail}</small></td><td>${x.subject}${x.error ? h`<br><small class="red">${x.error}</small>` : ''}</td><td><span class="tag red">${x.status}</span></td></tr>`)}</tbody></table></div>` : h`<p class="sub" style="margin-top:10px">Queue is empty.</p>`}
      </section>
      <section class="box m-0"><h2>Recent delivery log (${logs.length})</h2>
        ${logs.length ? h`<div class="tablewrap" style="margin:10px 0 0;max-height:380px"><table><thead><tr><th>Time</th><th>Recipient</th><th>Subject</th><th>Result</th></tr></thead><tbody>${logs.map(x => h`<tr><td><small>${x.time || '—'}</small></td><td><b>${x.toEmpCode || '—'}</b><br><small>${x.toEmail}</small></td><td>${x.subject}</td><td><span class="tag ${x.result === 'SENT' ? 'green' : 'red'}">${x.result}</span></td></tr>`)}</tbody></table></div>` : h`<p class="sub" style="margin-top:10px">No recent mail logs.</p>`}
      </section>
    </div>`);
}
async function loadMailOverview(silent) {
  try { S.mailData = await api('apiMailOverview', S.token); if (S.view === 'mail') renderMail(); }
  catch (e) { if (!e.auth && !silent) toast(e.message, true); }
}
async function loadMailManagerOptions() {
  try {
    const r = await api('apiMailManagerOptions', S.token);
    S.mailManagers = r.managers || [];
    if (!S.mailManagerLoaded) { S.mailManagerCodes = new Set(S.mailManagers.map(m => m.code)); S.mailManagerLoaded = true; }
    paintMailManagers();
  } catch (e) {}
}
function paintMailManagers() {
  const box = $('#mail-mgr-box'); if (!box) return;
  const q = (S.mailManagerSearch || '').trim().toLowerCase();
  const list = S.mailManagers.filter(m => !q || (m.name + ' ' + m.code + ' ' + (m.email || '')).toLowerCase().includes(q));
  mount(box, list.length ? h`<div class="checklist">${list.map(m => h`<label class="check"><input type="checkbox" data-act="mailmgr" data-code="${m.code}" ${S.mailManagerCodes.has(m.code) ? 'checked' : ''}><span><b>${m.name}</b> <small>(${m.code} · ${m.employees} reports · ${m.email || 'No email'})</small></span></label>`)}</div>` : h`<p class="sub">No matching Nazims.</p>`);
}

/* ================= Admin Center (All 9 Live Tabs + Bulk Delete + Backup/Restore + SheetJS Import) ================= */
const INDIA_STATES_ALL = [
  'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar',
  'Chandigarh', 'Chhattisgarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa',
  'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka',
  'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
  'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim',
  'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'
];
const getIndiaStates = () => (S.admin && S.admin.indiaStates) || (S.boot && S.boot.lists && S.boot.lists.indiaStates) || INDIA_STATES_ALL;
const ADMIN_TABS = [
  ['overview', 'Overview'], ['people', 'People'], ['roles', 'Roles'], ['locations', 'Locations'],
  ['templates', 'Templates'], ['import', 'Excel import'], ['schedules', 'Schedules'],
  ['settings', 'Settings'], ['system', 'System checks']
];
const inAdmin = t => S.view === 'admin' && S.adminTab === t && $('#adm');
let ADM_ROLE_TID = 0;
const roleSelKey = r => r.isNew ? '__NEW__' + r._tid : r.Role;

function renderAdmin() {
  if (!ADMIN_TABS.some(x => x[0] === S.adminTab)) S.adminTab = 'overview';
  mount($('#view'), h`<div class="heading"><div><div class="overline">Administrator</div><h1>Administration</h1></div></div>
    <div class="tabs" role="tablist" aria-label="Administration">${ADMIN_TABS.map(([id, lbl]) => h`<button type="button" role="tab" data-act="admtab" data-t="${id}" aria-pressed="${S.adminTab === id}">${lbl}</button>`)}</div>
    <div id="adm"><div class="sk" style="height:220px"></div></div>`);
  adminLoad();
}
function adminLoad() {
  const t = S.adminTab;
  if (t === 'overview') adminOverview();
  else if (t === 'people') adminPeople();
  else if (t === 'roles') adminRoles();
  else if (t === 'locations') adminLocations();
  else if (t === 'templates') adminTemplates();
  else if (t === 'import') adminImport();
  else if (t === 'schedules') adminSched();
  else if (t === 'settings') adminSettings();
  else adminSystem();
}
function admBulkBarH(kind, count) {
  if (!count) return '';
  return h`<div class="bulkbar" role="region" aria-label="Bulk actions">
    <b class="num">${count} selected</b>
    <span style="flex:1"></span>
    <button type="button" class="btn danger sm" data-act="admbulkdel" data-kind="${kind}" data-busy="Deleting">Delete selected</button>
    <button type="button" class="btn sm" data-act="admclear" data-kind="${kind}">Clear</button>
  </div>`;
}
function admHeadChkH(kind, keys, part) {
  const set = S.adminSel[kind] || new Set();
  const allOn = keys.length > 0 && keys.every(k => set.has(k));
  return h`<input type="checkbox" data-act="admselall" data-kind="${kind}" data-part="${part || ''}" ${allOn ? 'checked' : ''} ${keys.length ? '' : 'disabled'} aria-label="Select all visible">`;
}
function admVisibleKeys(kind, part) {
  if (kind === 'people') {
    const q = (S.admin.q || '').toLowerCase(), meCode = S.boot && S.boot.user ? S.boot.user.EmpCode : '';
    const nazimSet = new Set((S.admin.people || []).filter(x => x.Active === 'Y' && x.Nazim).map(x => x.Nazim));
    return (S.admin.people || []).filter(p => !q || (p.EmpName + ' ' + p.EmpCode + ' ' + p.Role + ' ' + (nazimSet.has(p.EmpCode) ? 'nazim ' : '') + (p.AppRole || '') + ' ' + p.Region + ' ' + (p.State || '') + ' ' + (p.Division || '')).toLowerCase().includes(q)).slice(0, 300).filter(p => p.EmpCode !== meCode && p.EmpCode !== 'ADMIN').map(p => p.EmpCode);
  }
  if (kind === 'templates') return (S.admin.tpls || []).map(t => t.id);
  if (kind === 'roles') { const inUse = S.admin.roleInUse || {}; return (S.admin.roles || []).filter(r => r.isNew || (!inUse[r.Role] && r.Role !== 'Admin')).map(roleSelKey); }
  if (kind === 'locations') {
    const loc = S.admin.loc || { regions: [], states: [], divisions: [] }, fReg = S.admin.locReg || '', fState = S.admin.locState || '';
    if (part === 'region') return loc.regions.map(r => 'region:' + (r.id || r.Region));
    if (part === 'state') return loc.states.filter(s => !fReg || s.Region === fReg).map(s => 'state:' + s.id);
    if (part === 'division') return loc.divisions.filter(d => (!fReg || d.Region === fReg) && (!fState || d.State === fState)).map(d => 'division:' + d.id);
  }
  return [];
}
function repaintAdminKind(kind) {
  if (kind === 'people') paintPeople();
  else if (kind === 'templates') paintAdminTemplates();
  else if (kind === 'roles') paintRoles();
  else if (kind === 'locations') paintLocations();
}
async function runAdminBulkDelete(kind, btn) {
  const set = S.adminSel[kind]; if (!set || !set.size) return;
  const keys = Array.from(set);
  const ok = await openConfirmModal({
    title: `Delete ${keys.length} ${kind}?`,
    body: `You are about to permanently remove ${keys.length} selected ${kind} record(s). This action cannot be undone.`,
    confirmLabel: `Delete ${keys.length}`,
    danger: true
  });
  if (!ok) return;
  await busy(btn, async () => {
    try {
      if (kind === 'people') {
        const r = await api('apiBulkDeletePeople', S.token, keys);
        (r.deletedCodes || []).forEach(c => set.delete(c));
        toast(`${r.deleted} person(s) deleted.` + ((r.failed || []).length ? ` ${r.failed.length} skipped.` : ''), (r.failed || []).length > 0);
        if (inAdmin('people')) await adminPeople();
      } else if (kind === 'templates') {
        const r = await api('apiBulkDeleteTemplates', S.token, keys);
        (r.deletedIds || []).forEach(id => set.delete(id));
        toast(`${r.deleted} template(s) deleted.`, (r.failed || []).length > 0);
        if (inAdmin('templates')) await adminTemplates();
      } else if (kind === 'locations') {
        const items = keys.map(k => { const i = k.indexOf(':'); return i > 0 ? { kind: k.slice(0, i), id: k.slice(i + 1) } : null; }).filter(Boolean);
        const r = await api('apiBulkDeleteLocations', S.token, items);
        (r.deletedKeys || []).forEach(k => set.delete(k));
        toast(`${r.deleted} location(s) deleted.`, (r.failed || []).length > 0);
        if (inAdmin('locations')) await adminLocations();
      } else if (kind === 'roles') {
        const newKeys = new Set(keys.filter(k => k.startsWith('__NEW__'))), saved = keys.filter(k => !k.startsWith('__NEW__'));
        if (newKeys.size) { S.admin.roles = (S.admin.roles || []).filter(r => !newKeys.has(roleSelKey(r))); newKeys.forEach(k => set.delete(k)); }
        if (saved.length) {
          const r = await api('apiBulkDeleteRoles', S.token, saved);
          (r.deletedNames || []).forEach(n => set.delete(n));
          toast(`${r.deleted} role(s) deleted.`, (r.failed || []).length > 0);
          if (inAdmin('roles')) await adminRoles();
        } else paintRoles();
      }
    } catch (e) { if (!e.auth) toast(e.message, true); }
  });
}

async function adminOverview() {
  const r = await api('apiAdminOverview', S.token); if (!inAdmin('overview')) return;
  S.admin.settings = r.settings;
  const m = r.mail || {}, total = Math.max(1, (m.sentToday || 0) + (m.remaining || 0));
  mount($('#adm'), h`<div class="metrics">
      <div class="metric"><span>Active people</span><strong class="num">${r.stats.employees}</strong></div>
      <div class="metric"><span>Open tasks</span><strong class="num">${r.stats.pending + r.stats.inProgress}</strong></div>
      <div class="metric"><span>Overdue</span><strong class="num ${r.stats.overdue ? 'red' : ''}">${r.stats.overdue}</strong></div>
      <div class="metric"><span>Completed (total)</span><strong class="num green">${r.stats.completed}</strong></div>
    </div>
    <div class="twocol">
      <section class="box card-col m-0">
        <h2>Mail quota today</h2>
        <div class="meter"><i style="width:${(m.sentToday || 0) * 100 / total}%;background:var(--green)"></i></div>
        <p class="num"><b>${m.sentToday}</b> sent · <b>${m.remaining}</b> left · <b>${m.queued}</b> queued · <b>${m.quotaBlocked || 0}</b> quota-blocked</p>
        <div class="actions card-foot">
          <button type="button" class="btn sm" data-act="runmail" data-busy="Sending">Run queued mail</button>
          <button type="button" class="btn sm" data-act="retryquota" data-busy="Queuing">Retry failed mail</button>
          <button type="button" class="btn sm" data-act="testmail" data-busy="Sending">Send test mail</button>
        </div>
      </section>
      <section class="box card-col m-0">
        <div class="row m-0">
          <h2>Backup, restore &amp; archive</h2>
          <span class="sub"><a href="${r.urls.system}" target="_blank" rel="noopener">Firestore</a> · <a href="${r.urls.dashboard}" target="_blank" rel="noopener">Auth</a> · v${r.version}</span>
        </div>
        <p class="sub">Last backup: <b>${r.lastBackup || 'Never'}</b> · Last archive: <b>${r.lastArchive || 'Never'}</b></p>
        <div class="actions card-foot">
          <button type="button" class="btn sm primary" data-act="backupnow" data-busy="Exporting">Download backup (.json)</button>
          <button type="button" class="btn sm" data-act="restoreprompt" data-busy="Restoring">Restore backup (.json)</button>
          <input id="bk-file" type="file" accept=".json,application/json" hidden>
          <button type="button" class="btn sm" data-act="archivenow" data-busy="Archiving">Archive completed tasks</button>
        </div>
      </section>
    </div>`);
}

async function adminPeople() {
  const r = await api('apiAdminPeople', S.token); if (!inAdmin('people')) return;
  S.admin.people = r.people; S.admin.roleNames = r.roles; S.admin.regionNames = r.regions; S.admin.states = r.states || []; S.admin.divisions = r.divisions || []; S.admin.indiaStates = r.indiaStates || INDIA_STATES_ALL; S.admin.q = S.admin.q || '';
  const valid = new Set((r.people || []).map(p => p.EmpCode));
  Array.from(S.adminSel.people).forEach(c => { if (!valid.has(c)) S.adminSel.people.delete(c); });
  mount($('#adm'), h`<div class="box">
    <div class="row">
      <input type="search" id="adm-pq" style="max-width:300px" placeholder="Search people…" value="${S.admin.q}" aria-label="Search people">
      <div class="actions"><button type="button" class="btn" data-act="goimport" data-kind="people">Import Excel</button><button type="button" class="btn primary" data-act="addperson">+ Add person</button></div>
    </div>
    <div id="adm-bulk-people"></div>
    <div class="tablewrap"><table><thead><tr><th class="chk-col" id="pe-all-th"></th><th>Name</th><th>Code</th><th>Role / Scope</th><th>Location</th><th>Manager</th><th>Status</th><th></th></tr></thead><tbody id="ptbody"></tbody></table></div>
  </div>`);
  paintPeople();
}
function paintPeople() {
  const q = (S.admin.q || '').toLowerCase(), by = {}; (S.admin.people || []).forEach(p => { by[p.EmpCode] = p; });
  const nazimSet = new Set((S.admin.people || []).filter(x => x.Active === 'Y' && x.Nazim).map(x => x.Nazim));
  const meCode = S.boot && S.boot.user ? S.boot.user.EmpCode : '';
  const rows = (S.admin.people || []).filter(p => !q || (p.EmpName + ' ' + p.EmpCode + ' ' + p.Role + ' ' + (nazimSet.has(p.EmpCode) ? 'nazim ' : '') + (p.AppRole || '') + ' ' + p.Region + ' ' + (p.State || '') + ' ' + (p.Division || '')).toLowerCase().includes(q)).slice(0, 300);
  const selKeys = rows.filter(p => p.EmpCode !== meCode && p.EmpCode !== 'ADMIN').map(p => p.EmpCode);
  if ($('#pe-all-th')) mount($('#pe-all-th'), admHeadChkH('people', selKeys, ''));
  if ($('#adm-bulk-people')) mount($('#adm-bulk-people'), admBulkBarH('people', S.adminSel.people.size));
  mount($('#ptbody'), rows.length ? h`${rows.map(p => {
    const loc = [p.Region, p.State, p.Division].filter(Boolean).join(' › ');
    const canDel = p.EmpCode !== meCode && p.EmpCode !== 'ADMIN';
    return h`<tr class="click" data-act="editperson" data-c="${p.EmpCode}"><td class="chk-col" data-act="admnoop">${canDel ? h`<input type="checkbox" data-act="admselect" data-kind="people" data-k="${p.EmpCode}" ${S.adminSel.people.has(p.EmpCode) ? 'checked' : ''} aria-label="Select ${p.EmpName}">` : ''}</td><td><b>${p.EmpName}</b><br><small>${p.Email}</small></td><td>${p.EmpCode}</td><td><b>${p.Role}</b>${nazimSet.has(p.EmpCode) ? h` <span class="tag">Nazim</span>` : ''}${p.AppRole && p.AppRole !== 'User' ? h`<br><small>Area view: ${p.AppRole.replace(' Admin', '')}</small>` : ''}</td><td>${loc || '—'}</td><td>${p.Nazim ? (by[p.Nazim] ? by[p.Nazim].EmpName : p.Nazim) : '—'}</td><td>${p.Active === 'Y' ? h`<span class="tag green">Active</span>` : h`<span class="tag red">Off</span>`}</td><td data-act="admnoop">${canDel ? h`<button type="button" class="btn danger sm" data-act="delperson" data-c="${p.EmpCode}" data-n="${p.EmpName}">Delete</button>` : ''}</td></tr>`;
  })}` : h`<tr><td colspan="8" class="sub">No matching employees.</td></tr>`);
}
function personStateOptionsHtml(reg, cur) {
  const list = (S.admin.states || []).filter(s => !reg || s.Region === reg).map(s => s.State);
  const all = cur && !list.includes(cur) ? [cur].concat(list) : list;
  return '<option value="">' + (reg ? 'Choose state…' : 'Select Region first…') + '</option>' + all.map(s => `<option value="${esc(s)}" ${s === cur ? 'selected' : ''}>${esc(s)}</option>`).join('') + (reg ? '<option value="__NEW__">+ Add State…</option>' : '');
}
function personDivisionOptionsHtml(reg, st, cur) {
  const list = (S.admin.divisions || []).filter(d => (!reg || d.Region === reg) && (!st || d.State === st)).map(d => d.Division);
  const all = cur && !list.includes(cur) ? [cur].concat(list) : list;
  return '<option value="">' + (st ? 'Choose division…' : 'Select State first…') + '</option>' + all.map(d => `<option value="${esc(d)}" ${d === cur ? 'selected' : ''}>${esc(d)}</option>`).join('') + (reg && st ? '<option value="__NEW__">+ Add Division…</option>' : '');
}
function syncPersonAreaScopeUI() {
  const chk = $('#pe-areaview'), box = $('#pe-area-scope-box'); if (!chk || !box) return;
  box.hidden = !chk.checked;
  const rEl = $('#pe-region'), sEl = $('#pe-state'), dEl = $('#pe-div');
  const reg = rEl && rEl.value !== '__NEW__' ? rEl.value : '';
  const st = sEl && sEl.value !== '__NEW__' ? sEl.value : '';
  const dv = dEl && dEl.value !== '__NEW__' ? dEl.value : '';
  [['Region Admin', '#pe-as-reg', 'Region', reg], ['State Admin', '#pe-as-st', 'State', st], ['Division Admin', '#pe-as-dv', 'Division', dv]].forEach(([val, lblSel, base, name]) => {
    const inp = box.querySelector(`input[value="${val}"]`), lbl = $(lblSel);
    if (inp) inp.disabled = !name;
    if (lbl) lbl.textContent = name ? `${base}: ${name}` : `${base} (select first)`;
  });
  if (chk.checked) {
    const cur = box.querySelector('input[name="pe-areascope"]:checked');
    if (!cur || cur.disabled) {
      const pick = ['Division Admin', 'State Admin', 'Region Admin'].map(v => box.querySelector(`input[value="${v}"]`)).find(i => i && !i.disabled);
      if (pick) pick.checked = true;
    }
  }
}
function openPerson(code) {
  const p = code ? S.admin.people.find(x => x.EmpCode === code) : { EmpCode: '', EmpName: '', Nazim: '', Division: '', State: '', Region: '', Role: '', AppRole: 'User', Email: '', Active: 'Y' }, isNew = !code;
  const src = (S.admin.people || []).filter(x => x.Active === 'Y' && x.EmpCode !== code).map(x => ({ c: x.EmpCode, n: x.EmpName, r: x.Role, g: x.Region }));
  const regOpts = (S.admin.regionNames || []).slice(); if (p.Region && !regOpts.includes(p.Region)) regOpts.unshift(p.Region);
  const stOpts = (S.admin.states || []).filter(s => p.Region && s.Region === p.Region).map(s => s.State); if (p.State && !stOpts.includes(p.State)) stOpts.unshift(p.State);
  const dvOpts = (S.admin.divisions || []).filter(d => p.Region && d.Region === p.Region && (!p.State || d.State === p.State)).map(d => d.Division); if (p.Division && !dvOpts.includes(p.Division)) dvOpts.unshift(p.Division);
  const indiaStates = getIndiaStates();
  const hasArea = !!(p.AppRole && p.AppRole !== 'User');

  openDrawer(dheadH(isNew ? 'Add person' : p.EmpName, isNew ? '' : p.EmpCode), h`<form id="personForm" data-form="saveperson" data-new="${isNew ? '1' : ''}">
    <div class="two"><label class="field"><span>Employee code</span><input id="pe-code" value="${p.EmpCode}" placeholder="${isNew ? 'e.g. 10001' : ''}" ${isNew ? 'inputmode="numeric" pattern="[0-9]+" autofocus' : 'readonly'} required maxlength="12"></label><label class="field"><span>Full name</span><input id="pe-name" value="${p.EmpName}" required maxlength="100"></label></div>
    <label class="field"><span>Designation / Role</span><select id="pe-role" required><option value="">Choose…</option>${(S.admin.roleNames || []).map(r => h`<option value="${r}" ${r === p.Role ? 'selected' : ''}>${r}</option>`)}</select></label>
    <div class="two">
      <div class="field"><span>Region (India)</span>
        <select id="pe-region" data-ch="peregion" required><option value="">Choose region…</option>${regOpts.map(r => h`<option value="${r}" ${r === p.Region ? 'selected' : ''}>${r}</option>`)}<option value="__NEW__">+ Add Region…</option></select>
        <div id="pe-add-reg-box" hidden style="display:flex;gap:6px;margin-top:6px"><input id="pe-new-reg" placeholder="Region name" maxlength="60"><button type="button" class="btn sm primary" data-act="qaddreg" data-busy="Adding">Add</button></div>
      </div>
      <div class="field"><span>State</span>
        <select id="pe-state" data-ch="pestate"><option value="">${p.Region ? 'Choose state…' : 'Select Region first…'}</option>${stOpts.map(s => h`<option value="${s}" ${s === p.State ? 'selected' : ''}>${s}</option>`)}${p.Region ? h`<option value="__NEW__">+ Add State…</option>` : ''}</select>
        <div id="pe-add-st-box" hidden style="display:grid;gap:6px;margin-top:6px">
          <select id="pe-new-st-sel" data-ch="penewstsel"><option value="">Pick Indian State / UT…</option>${indiaStates.map(s => h`<option value="${s}">${s}</option>`)}<option value="__CUSTOM__">Other…</option></select>
          <div style="display:flex;gap:6px"><input id="pe-new-st-txt" placeholder="State name" maxlength="60" hidden><button type="button" class="btn sm primary" data-act="qaddst" data-busy="Adding">Add State</button></div>
        </div>
      </div>
    </div>
    <div class="two">
      <div class="field"><span>Division</span>
        <select id="pe-div" data-ch="pediv"><option value="">${p.State ? 'Choose division…' : 'Select State first…'}</option>${dvOpts.map(d => h`<option value="${d}" ${d === p.Division ? 'selected' : ''}>${d}</option>`)}${p.Region && p.State ? h`<option value="__NEW__">+ Add Division…</option>` : ''}</select>
        <div id="pe-add-dv-box" hidden style="display:flex;gap:6px;margin-top:6px"><input id="pe-new-dv" placeholder="Division name" maxlength="80"><button type="button" class="btn sm primary" data-act="qadddv" data-busy="Adding">Add</button></div>
      </div>
      <div class="field"><span>Assign Nazim</span>${pickerH('mgr', src, p.Nazim, 'Type name or code')}</div>
    </div>
    <div style="display:grid;gap:8px;margin:2px 0 12px">
      <label class="check" style="border:0"><input id="pe-areaview" data-ch="peareaview" type="checkbox" ${hasArea ? 'checked' : ''}><span><b>Area task access</b> — allow viewing tasks in a selected location</span></label>
      <div id="pe-area-scope-box" ${hasArea ? '' : 'hidden'} style="display:flex;flex-wrap:wrap;gap:14px;padding-left:24px;font-size:13px">
        <label style="display:inline-flex;align-items:center;gap:6px"><input type="radio" name="pe-areascope" value="Region Admin" ${p.AppRole === 'Region Admin' ? 'checked' : ''}><span id="pe-as-reg">Region</span></label>
        <label style="display:inline-flex;align-items:center;gap:6px"><input type="radio" name="pe-areascope" value="State Admin" ${p.AppRole === 'State Admin' ? 'checked' : ''}><span id="pe-as-st">State</span></label>
        <label style="display:inline-flex;align-items:center;gap:6px"><input type="radio" name="pe-areascope" value="Division Admin" ${p.AppRole === 'Division Admin' ? 'checked' : ''}><span id="pe-as-dv">Division</span></label>
      </div>
    </div>
    <label class="field"><span>Email</span><input id="pe-email" type="email" value="${p.Email}" required maxlength="254"></label>
    <div class="field"><span>${isNew ? 'Initial password' : 'Password reset'}</span>
      <div class="actions" style="flex-wrap:nowrap"><input id="pe-pw" type="text" autocomplete="off" ${isNew ? 'required' : ''} maxlength="100"><button type="button" class="btn" data-act="genpw">Generate</button>${!isNew ? h`<button type="button" class="btn" data-act="sendpwreset" data-c="${p.EmpCode}" data-busy="Sending">Send reset email</button>` : ''}</div>
      <small class="hint">${isNew ? 'Min 6 characters.' : 'Note: password-reset recovery rotates the user’s encryption key on next login; re-save open encrypted tasks if needed.'}</small>
    </div>
    ${!isNew ? h`<label class="check" style="border:0"><input id="pe-active" type="checkbox" ${p.Active === 'Y' ? 'checked' : ''}><span>Account is active</span></label>` : ''}
    <div id="pe-err" class="notice bad" role="alert" hidden></div>
  </form>`, h`${!isNew && p.EmpCode !== (S.boot && S.boot.user && S.boot.user.EmpCode) && p.EmpCode !== 'ADMIN' ? h`<button type="button" class="btn danger" style="margin-right:auto" data-act="delperson" data-c="${p.EmpCode}" data-n="${p.EmpName}" data-busy="Deleting">Delete</button>` : ''}<button type="button" class="btn" data-act="closedrawer">Cancel</button><button type="button" class="btn primary" data-act="submitform" data-f="personForm" data-busy="Saving">${isNew ? 'Add person' : 'Save changes'}</button>`);
  syncPersonAreaScopeUI();
}
async function savePerson(form, btn) {
  const err = $('#pe-err'); err.hidden = true; const isNew = !!form.dataset.new;
  const rawCode = ($('#pe-code').value || '').trim().toUpperCase();
  if (isNew && rawCode !== 'ADMIN' && !/^\d{1,12}$/.test(rawCode)) { err.textContent = 'Employee code must be numbers only (e.g. 10001).'; err.hidden = false; return; }
  const reg = $('#pe-region').value, st = $('#pe-state').value, dv = $('#pe-div').value;
  if (reg === '__NEW__' || st === '__NEW__' || dv === '__NEW__') { err.textContent = 'Finish adding the new Region / State / Division first.'; err.hidden = false; return; }
  const areaOn = $('#pe-areaview') && $('#pe-areaview').checked;
  let areaRole = 'User';
  if (areaOn) {
    const picked = $('input[name="pe-areascope"]:checked', form);
    if (!picked || picked.disabled) { err.textContent = 'Choose a selected Region, State, or Division for Area task access.'; err.hidden = false; return; }
    areaRole = picked.value;
  }
  const body = { EmpCode: rawCode, EmpName: $('#pe-name').value, Role: $('#pe-role').value, AppRole: areaRole, Region: reg, State: st, Division: dv, Nazim: $('.pval', form).value, Email: $('#pe-email').value, Password: $('#pe-pw').value };
  if (!isNew) body.Active = $('#pe-active').checked ? 'Y' : 'N';
  await busy(btn, async () => { try { await api('apiSavePerson', S.token, body); closeDrawer(true); toast(isNew ? 'Person added.' : 'Saved.'); if (inAdmin('people')) adminPeople(); } catch (e) { err.textContent = e.message; err.hidden = false; } });
}

async function adminRoles() {
  const r = await api('apiAdminRoles', S.token); if (!inAdmin('roles')) return;
  S.admin.roles = (r.roles || []).map(x => Object.assign({}, x, { isNew: false })); S.admin.roleInUse = r.inUse || {};
  const valid = new Set(S.admin.roles.map(roleSelKey));
  Array.from(S.adminSel.roles).forEach(k => { if (!valid.has(k)) S.adminSel.roles.delete(k); });
  paintRoles();
}
function swH(bind, i, k, on) { return h`<label class="sw"><input type="checkbox" data-bind="${bind}" data-i="${i}" data-k="${k}" ${on ? 'checked' : ''} aria-label="${k}"><span></span></label>`; }
function buildRoleTree(roles) {
  const by = {}, kids = {}, roots = [], out = [], seen = new Set();
  roles.forEach(r => { if (r.Role) by[r.Role] = r; });
  roles.forEach(r => { if (r.Role) { if (r.ParentRole && by[r.ParentRole] && r.ParentRole !== r.Role) (kids[r.ParentRole] = kids[r.ParentRole] || []).push(r); else roots.push(r); } });
  const walk = (n, d) => { if (seen.has(n.Role)) return; seen.add(n.Role); out.push({ role: n, depth: d }); (kids[n.Role] || []).sort((a, b) => a.Role.localeCompare(b.Role)).forEach(c => walk(c, d + 1)); };
  roots.sort((a, b) => (b.IsAdmin - a.IsAdmin) || a.Role.localeCompare(b.Role)).forEach(r => walk(r, 0));
  roles.forEach(r => { if (r.Role && !seen.has(r.Role)) walk(r, 0); });
  return out;
}
function paintRoles() {
  const roles = S.admin.roles || [], inUse = S.admin.roleInUse || {}, names = roles.map(x => x.Role).filter(Boolean);
  const tree = buildRoleTree(roles), selKeys = roles.filter(r => r.isNew || (!inUse[r.Role] && r.Role !== 'Admin')).map(roleSelKey);
  mount($('#adm'), h`<div class="stack">
    <section class="box">
      <div class="row"><h2>Roles &amp; hierarchy</h2><button type="button" class="btn" data-act="goimport" data-kind="roles">Import Excel</button></div>
      ${admBulkBarH('roles', S.adminSel.roles.size)}
      <div class="tablewrap"><table><thead><tr><th class="chk-col">${admHeadChkH('roles', selKeys, '')}</th><th>Role</th><th>Reports to</th><th>Tier</th><th>Head Office</th><th>Admin</th><th>Active</th><th>Staff</th><th></th></tr></thead><tbody>
        ${roles.map((r, i) => {
          const used = inUse[r.Role] || 0, canDel = r.isNew || (!used && r.Role !== 'Admin'), rk = roleSelKey(r);
          return h`<tr><td class="chk-col">${canDel ? h`<input type="checkbox" data-act="admselect" data-kind="roles" data-k="${rk}" ${S.adminSel.roles.has(rk) ? 'checked' : ''} aria-label="Select ${r.Role || 'role'}">` : ''}</td>
            <td>${r.isNew ? h`<input data-bind="roles" data-i="${i}" data-k="Role" value="${r.Role}" placeholder="Role name" maxlength="80">` : h`<b>${r.Role}</b>`}</td>
            <td><select data-bind="roles" data-i="${i}" data-k="ParentRole"><option value="">Top level</option>${names.filter(n => n !== r.Role).map(n => h`<option value="${n}" ${r.ParentRole === n ? 'selected' : ''}>${n}</option>`)}</select></td>
            <td class="num"><span class="tag">L${r.Level || 1}</span></td>
            <td>${swH('roles', i, 'IsHeadOffice', r.IsHeadOffice)}</td><td>${swH('roles', i, 'IsAdmin', r.IsAdmin)}</td><td>${swH('roles', i, 'Active', r.Active)}</td>
            <td class="num">${used}</td><td>${canDel ? h`<button type="button" class="btn ghost sm" data-act="rmrole" data-i="${i}">✕</button>` : ''}</td></tr>`;
        })}
      </tbody></table></div>
      <div class="actions"><button type="button" class="btn" data-act="addrole">+ Add role</button><button type="button" class="btn primary" data-act="saveroles" data-busy="Saving">Save roles &amp; hierarchy</button></div>
      <div id="rl-err" class="notice bad" hidden style="margin-top:12px"></div>
    </section>
    <section class="box">
      <h2 style="margin-bottom:10px">Role hierarchy tree</h2>
      ${tree.map(n => h`<div class="tree-row" style="--depth:${Math.min(n.depth, 6)}">${iconH(n.depth ? 'branch' : 'root')}<b>${n.role.Role}</b><span class="tag">Tier ${n.depth + 1}</span>${n.role.IsAdmin ? h`<span class="tag">Admin</span>` : ''}<small class="num">${inUse[n.role.Role] || 0} staff</small></div>`)}
    </section>
  </div>`);
}

async function adminLocations() {
  const r = await api('apiAdminLocations', S.token); if (!inAdmin('locations')) return;
  S.admin.loc = { regions: r.regions || [], states: r.states || [], divisions: r.divisions || [] };
  S.admin.indiaStates = r.indiaStates || INDIA_STATES_ALL; S.admin.locReg = S.admin.locReg || ''; S.admin.locState = S.admin.locState || '';
  const valid = new Set([...S.admin.loc.regions.map(x => 'region:' + (x.id || x.Region)), ...S.admin.loc.states.map(x => 'state:' + x.id), ...S.admin.loc.divisions.map(x => 'division:' + x.id)]);
  Array.from(S.adminSel.locations).forEach(k => { if (!valid.has(k)) S.adminSel.locations.delete(k); });
  paintLocations();
}
function paintLocations() {
  const loc = S.admin.loc || { regions: [], states: [], divisions: [] }, indiaStates = getIndiaStates();
  const activeRegs = loc.regions.filter(r => r.Active).map(r => r.Region), fReg = S.admin.locReg || '', fState = S.admin.locState || '';
  const statesForReg = loc.states.filter(s => !fReg || s.Region === fReg), activeStatesForReg = statesForReg.filter(s => s.Active).map(s => s.State);
  const divsFiltered = loc.divisions.filter(d => (!fReg || d.Region === fReg) && (!fState || d.State === fState));
  const regKeys = loc.regions.map(r => 'region:' + (r.id || r.Region)), stateKeys = statesForReg.map(s => 'state:' + s.id), divKeys = divsFiltered.map(d => 'division:' + d.id);
  mount($('#adm'), h`<div class="stack">
    <section class="box">
      <div class="row"><h2>Locations (India › Region › State › Division)</h2><div class="actions"><button type="button" class="btn danger sm" data-act="clearunusedlocs" data-busy="Cleaning">Remove unused</button><button type="button" class="btn" data-act="goimport" data-kind="locations">Import Excel</button></div></div>
      <div class="two"><label class="field m-0"><span>Filter Region</span><select data-ch="locfreg"><option value="">All regions</option>${loc.regions.map(r => h`<option value="${r.Region}" ${fReg === r.Region ? 'selected' : ''}>${r.Region}</option>`)}</select></label>
      <label class="field m-0"><span>Filter State</span><select data-ch="locfstate"><option value="">All states</option>${Array.from(new Set(statesForReg.map(s => s.State))).map(s => h`<option value="${s}" ${fState === s ? 'selected' : ''}>${s}</option>`)}</select></label></div>
    </section>
    ${admBulkBarH('locations', S.adminSel.locations.size)}
    <div class="twocol">
      <section class="box m-0">
        <h3>1. Regions</h3>
        <form data-form="addregion" class="actions" style="flex-wrap:nowrap;margin:10px 0"><input id="loc-new-reg" placeholder="Region name" maxlength="60" required><button class="btn primary sm" data-busy="Adding">+ Add</button></form>
        <div class="tablewrap" style="max-height:260px"><table><thead><tr><th class="chk-col">${admHeadChkH('locations', regKeys, 'region')}</th><th>Region</th><th>Active</th><th></th></tr></thead><tbody>${loc.regions.map(r => { const lk = 'region:' + (r.id || r.Region); return h`<tr><td class="chk-col"><input type="checkbox" data-act="admselect" data-kind="locations" data-k="${lk}" ${S.adminSel.locations.has(lk) ? 'checked' : ''}></td><td><b>${r.Region}</b></td><td><label class="sw"><input type="checkbox" data-ch="locactive" data-kind="region" data-id="${r.id || r.Region}" data-name="${r.Region}" ${r.Active ? 'checked' : ''}><span></span></label></td><td><button type="button" class="btn ghost sm" data-act="delloc" data-kind="region" data-id="${r.id || r.Region}">✕</button></td></tr>`; })}</tbody></table></div>
      </section>
      <section class="box m-0">
        <h3>2. States</h3>
        <form data-form="addstate" class="stack" style="margin:10px 0">
          <select id="loc-st-reg" required><option value="">Choose Region…</option>${activeRegs.map(r => h`<option value="${r}" ${fReg === r ? 'selected' : ''}>${r}</option>`)}</select>
          <div class="actions" style="flex-wrap:nowrap"><select id="loc-st-pick" data-ch="locstpick" required><option value="">Pick Indian State…</option>${indiaStates.map(s => h`<option value="${s}">${s}</option>`)}<option value="__CUSTOM__">Other…</option></select><input id="loc-new-st" placeholder="State name" maxlength="60" hidden><button class="btn primary sm" data-busy="Adding">+ Add</button></div>
        </form>
        <div class="tablewrap" style="max-height:240px"><table><thead><tr><th class="chk-col">${admHeadChkH('locations', stateKeys, 'state')}</th><th>State</th><th>Region</th><th>Active</th><th></th></tr></thead><tbody>${statesForReg.map(s => { const lk = 'state:' + s.id; return h`<tr><td class="chk-col"><input type="checkbox" data-act="admselect" data-kind="locations" data-k="${lk}" ${S.adminSel.locations.has(lk) ? 'checked' : ''}></td><td><b>${s.State}</b></td><td>${s.Region}</td><td><label class="sw"><input type="checkbox" data-ch="locactive" data-kind="state" data-id="${s.id}" data-reg="${s.Region}" data-name="${s.State}" ${s.Active ? 'checked' : ''}><span></span></label></td><td><button type="button" class="btn ghost sm" data-act="delloc" data-kind="state" data-id="${s.id}">✕</button></td></tr>`; })}</tbody></table></div>
      </section>
    </div>
    <section class="box">
      <h3>3. Divisions</h3>
      <form data-form="adddivision" class="tools">
        <select id="loc-dv-reg" data-ch="locdvreg" required><option value="">Region…</option>${activeRegs.map(r => h`<option value="${r}" ${fReg === r ? 'selected' : ''}>${r}</option>`)}</select>
        <select id="loc-dv-st" required><option value="">State…</option>${activeStatesForReg.map(s => h`<option value="${s}" ${fState === s ? 'selected' : ''}>${s}</option>`)}</select>
        <input id="loc-new-dv" placeholder="Division name" maxlength="80" required>
        <button class="btn primary sm" data-busy="Adding">+ Add</button>
      </form>
      <div class="tablewrap" style="max-height:280px"><table><thead><tr><th class="chk-col">${admHeadChkH('locations', divKeys, 'division')}</th><th>Division</th><th>State</th><th>Region</th><th>Active</th><th></th></tr></thead><tbody>${divsFiltered.map(d => { const lk = 'division:' + d.id; return h`<tr><td class="chk-col"><input type="checkbox" data-act="admselect" data-kind="locations" data-k="${lk}" ${S.adminSel.locations.has(lk) ? 'checked' : ''}></td><td><b>${d.Division}</b></td><td>${d.State}</td><td>${d.Region}</td><td><label class="sw"><input type="checkbox" data-ch="locactive" data-kind="division" data-id="${d.id}" data-reg="${d.Region}" data-st="${d.State}" data-name="${d.Division}" ${d.Active ? 'checked' : ''}><span></span></label></td><td><button type="button" class="btn ghost sm" data-act="delloc" data-kind="division" data-id="${d.id}">✕</button></td></tr>`; })}</tbody></table></div>
    </section>
  </div>`);
}

async function adminTemplates() {
  const r = await api('apiAdminTemplates', S.token); if (!inAdmin('templates')) return;
  S.admin.tpls = r.templates || []; S.admin.tplRoles = r.roles || [];
  const valid = new Set(S.admin.tpls.map(t => t.id));
  Array.from(S.adminSel.templates).forEach(id => { if (!valid.has(id)) S.adminSel.templates.delete(id); });
  paintAdminTemplates();
}
function paintAdminTemplates() {
  const list = S.admin.tpls || [], selKeys = list.map(t => t.id);
  mount($('#adm'), h`<div class="box">
    <div class="row"><h2>Task templates</h2><div class="actions"><button type="button" class="btn" data-act="goimport" data-kind="templates">Import Excel</button><button type="button" class="btn primary" data-act="newtpl">+ New template</button></div></div>
    ${admBulkBarH('templates', S.adminSel.templates.size)}
    <div class="tablewrap"><table><thead><tr><th class="chk-col">${admHeadChkH('templates', selKeys, '')}</th><th>Title</th><th>Roles</th><th>Active</th><th></th></tr></thead><tbody>
      ${list.length ? list.map(t => h`<tr><td class="chk-col"><input type="checkbox" data-act="admselect" data-kind="templates" data-k="${t.id}" ${S.adminSel.templates.has(t.id) ? 'checked' : ''}></td><td><b>${t.title}</b>${t.description ? h`<br><small>${t.description.slice(0, 90)}</small>` : ''}</td><td>${t.all ? h`<span class="tag">All roles</span>` : (t.roles || []).map(r => h`<span class="tag" style="margin:2px">${r}</span>`)}</td><td><label class="sw"><input type="checkbox" data-ch="tplactive" data-id="${t.id}" ${t.active ? 'checked' : ''}><span></span></label></td><td><button type="button" class="btn sm" data-act="edittpl" data-id="${t.id}">Edit</button></td></tr>`) : h`<tr><td colspan="5">${emptyStateH('assign', 'No templates yet', 'newtpl', 'Create a template')}</td></tr>`}
    </tbody></table></div>
  </div>`);
}
function openTemplate(id) {
  const found = id ? (S.admin.tpls || []).find(x => x.id === id) : null, isNew = !found;
  const t = found || { id: '', title: '', description: '', all: false, roles: [], active: true };
  const known = S.admin.tplRoles || [], allRoles = known.concat((t.roles || []).filter(r => !known.includes(r)));
  openDrawer(dheadH(isNew ? 'New template' : 'Edit template', t.title), h`<form id="tplForm" data-form="savetemplate" data-id="${t.id}">
    <label class="field"><span>Title</span><input id="tp-title" maxlength="200" required autofocus value="${t.title}"></label>
    <label class="field"><span>Instructions <small class="muted">(optional)</small></span><textarea id="tp-desc" maxlength="2000">${t.description}</textarea></label>
    <div class="field"><span>Designations</span>
      <label class="check" style="border:0"><input type="checkbox" id="tp-all" data-ch="tplall" ${t.all ? 'checked' : ''}><span><b>All designations</b></span></label>
      <div class="checklist">${allRoles.map(r => h`<label class="check"><input type="checkbox" name="tp-role" value="${r}" ${t.roles.includes(r) ? 'checked' : ''} ${t.all ? 'disabled' : ''}><span>${r}</span></label>`)}</div>
    </div>
    <label class="check" style="border:0"><input id="tp-active" type="checkbox" ${t.active ? 'checked' : ''}><span>Template is active</span></label>
    <div id="tp-err" class="notice bad" hidden></div>
  </form>`, h`${!isNew ? h`<button type="button" class="btn danger" style="margin-right:auto" data-act="deltpl" data-id="${t.id}" data-busy="Deleting">Delete</button>` : ''}<button type="button" class="btn" data-act="closedrawer">Cancel</button><button type="button" class="btn primary" data-act="submitform" data-f="tplForm" data-busy="Saving">${isNew ? 'Create' : 'Save'}</button>`);
}
async function saveTemplate(form, btn) {
  const err = $('#tp-err'); err.hidden = true;
  const body = { id: form.dataset.id, title: $('#tp-title').value, description: $('#tp-desc').value, all: $('#tp-all').checked, roles: $$('input[name="tp-role"]:checked', form).map(x => x.value), active: $('#tp-active').checked };
  await busy(btn, async () => { try { await api('apiSaveTemplate', S.token, body); TPL_CACHE = null; closeDrawer(true); toast('Template saved.'); if (inAdmin('templates')) adminTemplates(); } catch (e) { err.textContent = e.message; err.hidden = false; } });
}

/* ---- Master Excel / CSV Import (SheetJS 0.20.3 with SRI, max 5 MB) ---- */
const XLSX_CDN = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
let xlsxPromise = null;
function ensureXlsxLib() {
  if (window.XLSX) return Promise.resolve(true);
  if (!xlsxPromise) {
    xlsxPromise = new Promise(resolve => {
      const s = document.createElement('script');
      s.src = XLSX_CDN; s.integrity = 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT'; s.crossOrigin = 'anonymous'; s.async = true;
      const timer = setTimeout(() => resolve(!!window.XLSX), 7000);
      s.onload = () => { clearTimeout(timer); resolve(!!window.XLSX); };
      s.onerror = () => { clearTimeout(timer); resolve(false); };
      document.head.appendChild(s);
    });
  }
  return xlsxPromise;
}
const IMPORT_SCHEMAS = {
  people: { title: 'People', sub: 'Employees, roles, area access & locations (max 100)', file: 'TaskManagement_People_Template', cols: ['EmpCode', 'EmpName', 'Role', 'AreaAccess', 'Region', 'State', 'Division', 'Nazim', 'Email', 'Password'], aliases: { empcode: 'EmpCode', code: 'EmpCode', empname: 'EmpName', name: 'EmpName', role: 'Role', areaaccess: 'AreaAccess', viewareatasks: 'AreaAccess', areaview: 'AreaAccess', areatasks: 'AreaAccess', approle: 'AreaAccess', region: 'Region', state: 'State', division: 'Division', nazim: 'Nazim', email: 'Email', password: 'Password' }, sample: m => [{ EmpCode: '10001', EmpName: 'Example Manager', Role: (m.roles[1] || m.roles[0] || 'Region Finance'), AreaAccess: 'Region', Region: (m.regions[0] || 'North'), State: 'Delhi', Division: 'Central Delhi', Nazim: '', Email: '10001@example.com', Password: 'ChangeMe@123' }] },
  locations: { title: 'Locations', sub: 'Regions, States & Divisions (max 300)', file: 'TaskManagement_Locations_Template', cols: ['Region', 'State', 'Division', 'Active'], aliases: { region: 'Region', state: 'State', division: 'Division', active: 'Active' }, sample: () => [{ Region: 'Delhi', State: 'Delhi', Division: 'Central Delhi', Active: 'Y' }] },
  roles: { title: 'Roles', sub: 'Custom roles & hierarchy (max 200)', file: 'TaskManagement_Roles_Template', cols: ['Role', 'ParentRole', 'IsHeadOffice', 'IsAdmin', 'Active'], aliases: { role: 'Role', parentrole: 'ParentRole', parent: 'ParentRole', isheadoffice: 'IsHeadOffice', isadmin: 'IsAdmin', active: 'Active' }, sample: () => [{ Role: 'Regional Manager', ParentRole: 'Admin', IsHeadOffice: 'N', IsAdmin: 'N', Active: 'Y' }] },
  templates: { title: 'Templates', sub: 'Reusable task templates (max 200)', file: 'TaskManagement_Templates_Template', cols: ['Title', 'Description', 'AllDesignations', 'Roles', 'Active'], aliases: { title: 'Title', description: 'Description', alldesignations: 'AllDesignations', roles: 'Roles', active: 'Active' }, sample: m => [{ Title: 'Monthly salary register', Description: 'Prepare payroll sheet.', AllDesignations: 'N', Roles: (m.roles[0] || 'Staff'), Active: 'Y' }] },
  tasks: { title: 'Tasks', sub: 'Bulk tasks with E2E encryption (max 200)', file: 'TaskManagement_Tasks_Template', cols: ['Title', 'Description', 'AssignedTo', 'DueDate', 'Priority', 'Status'], aliases: { title: 'Title', tasktitle: 'Title', task: 'Title', description: 'Description', desc: 'Description', instructions: 'Description', notes: 'Description', assignedto: 'AssignedTo', empcode: 'AssignedTo', assignee: 'AssignedTo', employee: 'AssignedTo', duedate: 'DueDate', due: 'DueDate', priority: 'Priority', status: 'Status' }, sample: m => [{ Title: 'Prepare weekly status report', Description: 'Compile key updates and pending items.', AssignedTo: (m.activeCodes && m.activeCodes.find(c => c !== m.meCode)) || '10001', DueDate: toDmy(todayKey()), Priority: 'Normal', Status: 'Pending' }] }
};
function parseImportDate(val) {
  if (val instanceof Date && !isNaN(val.getTime())) return keyOf(val);
  if (typeof val === 'number' && isFinite(val) && val > 20000 && val < 90000) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(val) * 86400000);
    return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());
  }
  const s = String(val ?? '').trim();
  if (/^\d{5}$/.test(s) && Number(s) > 20000 && Number(s) < 90000) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());
  }
  return parseDmyOrYmd(s);
}
function parseCsvText(text) {
  const rows = []; let row = [], cell = '', q = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i], n = s[i + 1];
    if (q) { if (c === '"' && n === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else { if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && n === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else if (c === '\n' || c === '\r') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c; }
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  if (!rows.length) return [];
  const hdrs = rows[0].map(x => String(x || '').trim());
  return rows.slice(1).filter(r => r.some(v => String(v || '').trim() !== '')).map(r => { const o = {}; hdrs.forEach((h, i) => { if (h) o[h] = r[i] == null ? '' : String(r[i]); }); return o; });
}
async function adminImport() { S.importMeta = await api('apiImportMeta', S.token); if (!inAdmin('import')) return; ensureXlsxLib(); paintAdminImport(); }
function paintAdminImport() {
  const kind = S.importType || 'people', schema = IMPORT_SCHEMAS[kind], prev = S.importPreview, res = S.importResult;
  const readyCnt = prev ? prev.filter(x => x.status === 'READY').length : 0;
  mount($('#adm'), h`<div class="stack">
    <section class="box">
      <h2>Master Excel / CSV Import</h2>
      <div class="imp-types" style="margin-top:12px">${Object.keys(IMPORT_SCHEMAS).map(k => h`<button type="button" class="imp-type" data-act="imptype" data-k="${k}" aria-pressed="${kind === k}"><b>${IMPORT_SCHEMAS[k].title}</b><small>${IMPORT_SCHEMAS[k].sub}</small></button>`)}</div>
      <div class="twocol">
        <div class="box stack m-0"><h3>1. Template</h3><p class="sub">Columns: <code>${schema.cols.join(', ')}</code></p><div class="actions"><button type="button" class="btn primary sm" data-act="dltemplate" data-fmt="xlsx" data-busy="Preparing">Download .xlsx</button><button type="button" class="btn sm" data-act="dltemplate" data-fmt="csv">Download CSV</button></div></div>
        <div class="box m-0"><h3>2. Upload</h3><input id="imp-file" type="file" accept=".xlsx,.xls,.csv" hidden><div class="imp-drop" id="imp-drop" data-act="pickimpfile" tabindex="0" role="button"><b>Drop .xlsx, .xls, or .csv here (max 5 MB)</b><small>${S.importFileName || 'Click to browse'}</small></div></div>
      </div>
    </section>
    ${prev ? h`<section class="box">
      <div class="row"><h2>Preview: ${S.importFileName} (${prev.length})</h2><div class="actions"><button type="button" class="btn" data-act="clearimp">Clear</button><button type="button" class="btn primary" data-act="runimport" data-busy="Importing" ${readyCnt ? '' : 'disabled'}>Import ${readyCnt} ready</button></div></div>
      <div class="tablewrap" style="max-height:380px"><table><thead><tr><th>Row</th><th>Status</th>${schema.cols.map(c => h`<th>${c}</th>`)}<th>Details</th></tr></thead><tbody>${prev.map(it => h`<tr><td class="num">${it.row._row}</td><td><span class="tag ${it.status === 'READY' ? 'green' : it.status === 'ERROR' ? 'red' : ''}">${it.status}</span></td>${schema.cols.map(c => h`<td>${c === 'Password' ? (it.row[c] ? '••••••' : '—') : (it.row[c] || '—')}</td>`)}<td>${it.msg}</td></tr>`)}</tbody></table></div>
    </section>` : ''}
    ${res ? h`<section class="box"><div class="notice ${res.failed ? 'bad' : 'ok'}"><b>Import Complete:</b> ${res.created} created · ${res.skipped} skipped · ${res.failed} failed</div><div class="tablewrap" style="max-height:320px"><table><thead><tr><th>Row</th><th>Record</th><th>Result</th><th>Details</th></tr></thead><tbody>${(res.results || []).map(x => h`<tr><td class="num">${x.row}</td><td><b>${x.key}</b></td><td><span class="tag ${x.status === 'CREATED' ? 'green' : x.status === 'FAILED' ? 'red' : ''}">${x.status}</span></td><td>${x.message}</td></tr>`)}</tbody></table></div></section>` : ''}
  </div>`);
  const drop = $('#imp-drop');
  if (drop) {
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('drag'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
    drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('drag'); if (e.dataTransfer && e.dataTransfer.files[0]) handleImportFile(e.dataTransfer.files[0]); });
  }
}
async function downloadImportTemplate(kind, format) {
  const schema = IMPORT_SCHEMAS[kind], meta = S.importMeta || { roles: S.boot?.lists?.roles || [], regions: S.boot?.lists?.regions || [], states: [], divisions: [] };
  const sample = schema.sample(meta);
  if (format !== 'csv' && await ensureXlsxLib() && window.XLSX) {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([schema.cols].concat(sample.map(r => schema.cols.map(c => r[c] ?? '')))), 'Template');
    XLSX.writeFile(wb, schema.file + '.xlsx');
    return toast('Excel template downloaded.');
  }
  const csv = [schema.cols.join(',')].concat(sample.map(r => schema.cols.map(c => '"' + String(r[c] ?? '').replace(/"/g, '""') + '"').join(','))).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = schema.file + '.csv'; a.click();
  toast('CSV template downloaded.');
}
async function handleImportFile(file) {
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) return toast('Upload .xlsx, .xls, or .csv only.', true);
  if (file.size > 5 * 1024 * 1024) return toast('Import file exceeds 5 MB.', true);
  const kind = S.importType || 'people', schema = IMPORT_SCHEMAS[kind];
  S.importFileName = file.name; S.importResult = null;
  try {
    let rawRows = [];
    if (/\.csv$/i.test(file.name)) rawRows = parseCsvText(await file.text());
    else {
      if (!(await ensureXlsxLib()) || !window.XLSX) return toast('Excel library unavailable; upload CSV.', true);
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      if (!wb.SheetNames.length) return toast('Empty workbook.', true);
      rawRows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
    }
    const norm = rawRows.map((rw, idx) => {
      const o = { _row: idx + 2 };
      Object.keys(rw).forEach(k => {
        const t = schema.aliases[k.toLowerCase().replace(/[^a-z0-9]/g, '')] || schema.cols.find(c => c.toLowerCase() === k.trim().toLowerCase());
        if (!t) return;
        if (t === 'DueDate' && rw[k] instanceof Date && !isNaN(rw[k].getTime())) o[t] = keyOf(rw[k]);
        else o[t] = String(rw[k] ?? '').trim();
      });
      return o;
    }).filter(r => schema.cols.some(c => r[c]));
    if (!norm.length) { S.importPreview = null; paintAdminImport(); return toast('No matching data rows found.', true); }
    const maxRows = kind === 'people' ? 100 : kind === 'locations' ? 300 : 200;
    const meta = S.importMeta || {}, existingCodes = new Set((meta.existingCodes || []).map(x => String(x).toUpperCase()));
    const activeCodes = new Set(((meta.activeCodes && meta.activeCodes.length) ? meta.activeCodes : (meta.existingCodes || [])).map(x => String(x).toUpperCase()));
    const meCode = String(meta.meCode || (S.boot && S.boot.user && S.boot.user.EmpCode) || '').toUpperCase();
    const existingEmails = new Set((meta.existingEmails || []).map(x => String(x).toLowerCase()));
    const existingTitles = new Set((meta.existingTemplateTitles || []).map(x => String(x).toLowerCase()));
    const validPrios = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };
    const validStatuses = { pending: 'Pending', 'in progress': 'In Progress', completed: 'Completed' };
    const seen = new Set();
    S.importPreview = norm.slice(0, maxRows).map(r => {
      if (kind === 'locations') {
        if (!r.Region) return { row: r, status: 'ERROR', msg: 'Region required.' };
        if (r.Division && !r.State) return { row: r, status: 'ERROR', msg: 'State required for Division.' };
        const k = [r.Region, r.State, r.Division].join('|').toLowerCase(); if (seen.has(k)) return { row: r, status: 'SKIP', msg: 'Duplicate row.' }; seen.add(k);
        return { row: r, status: 'READY', msg: 'Ready' };
      }
      if (kind === 'people') {
        r.EmpCode = (r.EmpCode || '').toUpperCase(); r.Nazim = (r.Nazim || '').toUpperCase();
        const aa = String(r.AreaAccess || 'None').trim(), aaLow = aa.toLowerCase();
        const aaNorm = (!aa || ['none', 'no', 'n', 'false', '0', 'user'].includes(aaLow)) ? 'None'
          : (aaLow === 'region' || aaLow === 'region admin') ? 'Region'
          : (aaLow === 'state' || aaLow === 'state admin') ? 'State'
          : (aaLow === 'division' || aaLow === 'division admin') ? 'Division' : aa;
        r.AreaAccess = aaNorm;
        if (!r.EmpCode) return { row: r, status: 'ERROR', msg: 'EmpCode required.' };
        if (r.EmpCode !== 'ADMIN' && !/^\d{1,12}$/.test(r.EmpCode)) return { row: r, status: 'ERROR', msg: 'EmpCode must be numbers only (e.g. 10001).' };
        if (existingCodes.has(r.EmpCode)) return { row: r, status: 'SKIP', msg: 'Already exists.' };
        if (seen.has(r.EmpCode)) return { row: r, status: 'ERROR', msg: 'Duplicate EmpCode.' }; seen.add(r.EmpCode);
        if (!r.EmpName || !r.Role || !r.Region || !r.Email || !r.Password || r.Password.length < 6) return { row: r, status: 'ERROR', msg: 'Missing required fields or short password.' };
        if (!['None', 'Region', 'State', 'Division'].includes(aaNorm)) return { row: r, status: 'ERROR', msg: 'AreaAccess must be None, Region, State, or Division.' };
        if ((aaNorm === 'State' || aaNorm === 'Division') && !r.State) return { row: r, status: 'ERROR', msg: `State required for ${aaNorm} access.` };
        if (aaNorm === 'Division' && !r.Division) return { row: r, status: 'ERROR', msg: 'Division required for Division access.' };
        if (existingEmails.has(r.Email.toLowerCase())) return { row: r, status: 'ERROR', msg: 'Email already used.' };
        return { row: r, status: 'READY', msg: 'Ready' };
      }
      if (kind === 'roles') {
        if (!r.Role) return { row: r, status: 'ERROR', msg: 'Role required.' };
        if ((meta.allRoleNames || meta.roles || []).some(x => x.toLowerCase() === r.Role.toLowerCase())) return { row: r, status: 'SKIP', msg: 'Already exists.' };
        return { row: r, status: 'READY', msg: 'Ready' };
      }
      if (kind === 'tasks') {
        r.AssignedTo = (r.AssignedTo || '').toUpperCase();
        const dYmd = parseImportDate(r.DueDate);
        if (dYmd) r.DueDate = dYmd;
        const pKey = (r.Priority || '').toLowerCase(), sKey = (r.Status || '').toLowerCase();
        r.Priority = pKey ? (validPrios[pKey] || r.Priority) : 'Normal';
        r.Status = sKey ? (validStatuses[sKey] || r.Status) : 'Pending';
        if (!r.Title) return { row: r, status: 'ERROR', msg: 'Title required.' };
        if (r.Title.length > 200) return { row: r, status: 'ERROR', msg: 'Title max 200 chars.' };
        if (!r.AssignedTo || !activeCodes.has(r.AssignedTo)) return { row: r, status: 'ERROR', msg: 'Active AssignedTo EmpCode required.' };
        if (!dYmd) return { row: r, status: 'ERROR', msg: 'Valid DueDate required (DD/MM/YYYY or YYYY-MM-DD).' };
        if (!Object.values(validPrios).includes(r.Priority)) return { row: r, status: 'ERROR', msg: 'Priority must be Urgent, High, Normal, or Low.' };
        if ((r.Priority === 'Urgent' || r.Priority === 'High') && r.AssignedTo === meCode) return { row: r, status: 'ERROR', msg: 'Self-tasks cannot use Urgent or High priority.' };
        if (!Object.values(validStatuses).includes(r.Status)) return { row: r, status: 'ERROR', msg: 'Status must be Pending, In Progress, or Completed.' };
        return { row: r, status: 'READY', msg: 'Ready' };
      }
      if (!r.Title) return { row: r, status: 'ERROR', msg: 'Title required.' };
      if (existingTitles.has(r.Title.toLowerCase())) return { row: r, status: 'SKIP', msg: 'Already exists.' };
      return { row: r, status: 'READY', msg: 'Ready' };
    });
    paintAdminImport();
  } catch (err) { toast('Could not read file: ' + err.message, true); }
}

async function adminSched() { const r = await api('apiAdminSchedule', S.token); if (!inAdmin('schedules')) return; S.admin.sched = r.schedule || []; S.admin.roleNames = r.roles || []; S.admin.regionNames = r.regions || []; paintSched(); }
function paintSched() {
  const sel = (i, k, opts, cur, all) => h`<select data-bind="sched" data-i="${i}" data-k="${k}">${all ? h`<option value="">${all}</option>` : ''}${opts.map(o => h`<option value="${o[0]}" ${String(o[0]) === String(cur) ? 'selected' : ''}>${o[1]}</option>`)}</select>`;
  mount($('#adm'), h`<div class="box"><h2>Reminder schedule rules</h2><div class="tablewrap"><table><thead><tr><th>Role</th><th>Region</th><th>Repeats</th><th>Day</th><th>Active</th><th></th></tr></thead><tbody>
    ${(S.admin.sched || []).map((s, i) => { const wk = s.DayOfWeek !== ''; return h`<tr><td>${sel(i, 'Role', (S.admin.roleNames || []).map(x => [x, x]), s.Role, 'Role…')}</td><td>${sel(i, 'Region', (S.admin.regionNames || []).map(x => [x, x]), s.Region, 'All regions')}</td><td><select data-bind="sched" data-i="${i}" data-k="repeat"><option value="week" ${wk ? 'selected' : ''}>Weekly</option><option value="month" ${wk ? '' : 'selected'}>Monthly</option></select></td><td>${wk ? sel(i, 'DayOfWeek', DAYS_LIST.map((d, j) => [j + 1, d]), s.DayOfWeek) : sel(i, 'DayOfMonth', Array.from({ length: 31 }, (_, j) => [j + 1, 'Day ' + (j + 1)]), s.DayOfMonth)}</td><td>${swH('sched', i, 'Active', s.Active === 'Y')}</td><td><button type="button" class="btn ghost sm" data-act="rmsched" data-i="${i}">✕</button></td></tr>`; })}
  </tbody></table></div><div class="actions"><button type="button" class="btn" data-act="addsched">+ Add rule</button><button type="button" class="btn primary" data-act="savesched" data-busy="Saving">Save schedule</button></div><div id="sc-err" class="notice bad" hidden style="margin-top:12px"></div></div>`);
}
async function adminSettings() {
  if (!S.admin.settings) { const r = await api('apiAdminOverview', S.token); S.admin.settings = r.settings; }
  if (!inAdmin('settings')) return;
  const s = S.admin.settings, num = (id, lbl, hint, min, max) => h`<label class="field"><span>${lbl}</span><input id="${id}" type="number" min="${min}" max="${max}" value="${s[id]}" required>${hint ? h`<small class="hint">${hint}</small>` : ''}</label>`;
  const hours = Array.from({ length: 24 }, (_, i) => [i, fmtHour12(i)]);
  mount($('#adm'), h`<form class="box" data-form="savesettings"><h2>App settings</h2>
    <label class="field" style="margin-top:12px"><span>App name</span><input id="APP_NAME" value="${s.APP_NAME}" maxlength="60" required></label>
    <div class="two"><label class="field"><span>Reminder hour</span><select id="DAILY_RUN_HOUR">${hours.map(x => h`<option value="${x[0]}" ${Number(s.DAILY_RUN_HOUR) === x[0] ? 'selected' : ''}>${x[1]}</option>`)}</select></label>
    <label class="field"><span>Session duration (days)</span><select id="SESSION_DAYS">${[1, 7, 14, 30, 60, 90, 180].map(d => h`<option value="${d}" ${Number(s.SESSION_DAYS) === d ? 'selected' : ''}>${d} days</option>`)}</select></label></div>
    <div class="two">${num('MIN_PASSWORD_LENGTH', 'Min password length', '', 6, 32)}${num('ARCHIVE_AFTER_DAYS', 'Archive completed after (days)', '', 7, 365)}</div>
    <div class="two">${num('MAX_URGENT_TASKS', 'Max Urgent per employee', '', 1, 20)}${num('MAX_HIGH_TASKS', 'Max High per employee', '', 1, 30)}</div>
    <div class="two">${num('MAX_NORMAL_TASKS', 'Max Normal (0 = unlimited)', '', 0, 200)}${num('MAX_LOW_TASKS', 'Max Low (0 = unlimited)', '', 0, 200)}</div>
    <div class="two"><label class="field"><span>Email greeting</span><input id="EMAIL_GREETING" value="${s.EMAIL_GREETING || 'Salam,'}" maxlength="100" required></label><label class="field"><span>Email sign-off</span><input id="EMAIL_SIGN_OFF" value="${s.EMAIL_SIGN_OFF || 'Jazakallahu Khaira!'}" maxlength="100" required></label></div>
    <label class="check" style="border:0;margin-bottom:14px"><input id="ESCALATION_ENABLED" type="checkbox" ${s.ESCALATION_ENABLED === 'Y' ? 'checked' : ''}><span>Email managers a digest of team overdue tasks</span></label>
    <div id="st-err" class="notice bad" hidden></div>
    <button type="submit" class="btn primary" data-busy="Saving">Save settings</button>
  </form>`);
}
function adminSystem() {
  mount($('#adm'), h`<div class="stack">
    <section class="box"><h2>Live system checks</h2><p class="sub" style="margin:6px 0 14px">Verifies Firebase Auth, App Check, Firestore rules, CryptoVault, and Apps Script mail relay.</p>
      <div class="actions"><button type="button" class="btn primary" data-act="runtest" data-full="1" data-busy="Checking">Run full check</button><button type="button" class="btn" data-act="runtest" data-busy="Checking">Quick check</button><button type="button" class="btn" data-act="repair" data-busy="Repairing">Repair setup</button></div>
      <div id="sys-out" style="margin-top:16px"></div>
    </section>
    <section class="box"><h2>Demo data</h2><p class="sub" style="margin:6px 0 14px">Creates or removes sample UAT accounts and tasks.</p>
      <div class="actions"><button type="button" class="btn" data-act="demo" data-m="make" data-busy="Creating">Create demo data</button><button type="button" class="btn danger" data-act="demo" data-m="remove" data-busy="Removing">Remove demo data</button></div>
    </section>
  </div>`);
}

/* ================= Native <dialog> Drawer, Confirm Modal, Picker & Command Palette ================= */
let LAST_OPENER = null;
function openDrawer(head, body, foot, wide) {
  const dr = $('#drawer'), wasOpen = !!(dr && dr.open);
  if (!wasOpen) {
    const ae = document.activeElement;
    LAST_OPENER = (ae && ae !== document.body && !dr.contains(ae)) ? ae : null;
  }
  mount($('#dhead'), head); mount($('#dbody'), body);
  const f = $('#dfoot'); if (foot) { mount(f, foot); f.hidden = false; } else { f.hidden = true; f.innerHTML = ''; }
  dr.classList.toggle('wide', !!wide);
  if (!dr.open) {
    if (typeof dr.showModal === 'function') dr.showModal();
    else dr.setAttribute('open', '');
  } else {
    pulseEnter($('#dbody'), 'is-swapping');
  }
  const first = $('#dbody [autofocus]');
  if (first) setTimeout(() => first.focus(), 80);
  else { const cls = $('#dhead button[data-act="closedrawer"]'); if (cls) setTimeout(() => cls.focus(), 60); }
}
function closeDrawer(silent) {
  const dr = $('#drawer'); if (!dr || !dr.open) return;
  if (typeof dr.close === 'function') dr.close();
  else dr.removeAttribute('open');
  dr.classList.remove('wide');
  const prevOpener = LAST_OPENER;
  LAST_OPENER = null;
  if (!silent) {
    S.openId = ''; S.openTask = null;
    if (prevOpener && document.contains(prevOpener) && typeof prevOpener.focus === 'function') {
      try { prevOpener.focus(); } catch (e) {}
    }
  }
}
const dheadH = (title, sub) => h`<div><h2 id="dhead-title">${title}</h2>${sub ? h`<small>${sub}</small>` : ''}</div><button type="button" class="btn sm" data-act="closedrawer" aria-label="Close">Close</button>`;

function openConfirmModal(opts) {
  return new Promise(resolve => {
    const dlg = $('#confirm-modal');
    if (!dlg) return resolve(false);
    const reqWord = opts.requireWord ? String(opts.requireWord).toUpperCase() : '';
    const canShow = typeof dlg.showModal === 'function';
    mount(dlg, h`<div class="stack" style="gap:12px">
      <h2 id="cm-title">${opts.title || 'Confirm action'}</h2>
      ${opts.body ? h`<p class="sub">${opts.body}</p>` : ''}
      ${opts.bodyHtml || ''}
      ${reqWord ? h`<label class="field m-0"><span>Type <code>${reqWord}</code> to confirm</span><input id="cm-word" type="text" autocomplete="off" spellcheck="false" placeholder="${reqWord}" autofocus></label>` : ''}
      <div class="actions" style="justify-content:flex-end;margin-top:4px">
        ${opts.cancelLabel !== null ? h`<button type="button" class="btn" id="cm-cancel">${opts.cancelLabel || 'Cancel'}</button>` : ''}
        ${opts.altLabel ? h`<button type="button" class="btn" id="cm-alt">${opts.altLabel}</button>` : ''}
        <button type="button" class="btn ${opts.danger ? 'danger' : 'primary'}" id="cm-ok" ${reqWord ? 'disabled' : ''}>${opts.confirmLabel || 'Confirm'}</button>
      </div>
    </div>`);
    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      if (dlg.open && typeof dlg.close === 'function') dlg.close();
      else dlg.removeAttribute('open');
      resolve(val);
    };
    const okBtn = $('#cm-ok'), canBtn = $('#cm-cancel'), altBtn = $('#cm-alt'), wordIn = $('#cm-word'), copyBtn = $('#cm-copy');
    if (wordIn && okBtn) {
      wordIn.oninput = () => { okBtn.disabled = wordIn.value.trim().toUpperCase() !== reqWord; };
    }
    if (copyBtn && opts.copyText) {
      copyBtn.onclick = () => {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(opts.copyText).then(() => toast('Recovery key copied.')).catch(() => {});
        }
      };
    }
    if (okBtn) okBtn.onclick = () => finish(true);
    if (altBtn) altBtn.onclick = () => finish('alt');
    if (canBtn) canBtn.onclick = () => finish(false);
    dlg.oncancel = e => { e.preventDefault(); finish(false); };
    dlg.onclick = e => { if (e.target === dlg) finish(false); };
    if (canShow) dlg.showModal(); else dlg.setAttribute('open', '');
    if (wordIn) setTimeout(() => wordIn.focus(), 40);
  });
}
function pickerH(id, people, code, ph) {
  S.pick[id] = people; const p = people.find(x => x.c === code);
  return h`<div class="picker" data-picker="${id}"><input class="pin" data-in="pick" type="text" autocomplete="off" placeholder="${ph || 'Type name or code'}" value="${p ? p.n + ' (' + p.c + ')' : ''}"><input type="hidden" class="pval" value="${code || ''}"><ul class="plist" hidden></ul></div>`;
}
function pickerShow(box) {
  const id = box.dataset.picker, q = $('.pin', box).value.trim().toLowerCase(), ul = $('.plist', box), src = S.pick[id] || [];
  const m = src.filter(p => !q || p.n.toLowerCase().includes(q) || p.c.toLowerCase().includes(q)).slice(0, 8);
  mount(ul, m.length ? h`${m.map(p => h`<li data-act="pick" data-c="${p.c}" data-n="${p.n}">${p.n} <small>(${p.c} · ${p.r})</small></li>`)}` : h`<li class="sub">No match</li>`);
  ul.hidden = false;
}

let CMD_ITEMS = [], CMD_IDX = 0;
function closeCommandPalette() { const r = $('#cmd-root'); if (r) { $('dialog', r)?.close(); r.replaceChildren(); } CMD_ITEMS = []; CMD_IDX = 0; }
function openCommandPalette() {
  if (!S.token || !S.boot) return;
  mount($('#cmd-root'), h`<dialog class="cmd-box" aria-label="Workspace search" data-act="closecmd"><input id="cmd-in" type="search" aria-label="Search views and loaded tasks" placeholder="Search views and loaded tasks…" autofocus><div id="cmd-list" class="cmd-list"></div></dialog>`);
  paintCommandList('');
  const dialog = $('#cmd-root dialog');
  dialog.addEventListener('cancel', e => { e.preventDefault(); closeCommandPalette(); });
  dialog.showModal();
}
function paintCommandList(query) {
  const q = String(query || '').trim().toLowerCase(), u = S.boot.user || {};
  const list = [{ label: 'Tasks', sub: 'Personal board, UP NEXT & task creation', run: () => showView('mine') }];
  if (u.hasTeam || u.isNazim || u.isAdmin) {
    list.push({ label: 'Follow-ups', sub: 'Overdue, receipt pending & due today', run: () => showView('followups') });
    list.push({ label: 'Team board', sub: 'Team Kanban board', run: () => showView('teamboard') });
    if (canAssignTeam()) list.push({ label: 'Assign task (side panel)', sub: 'Assign tasks to team members', run: () => openAssignDrawer() });
  }
  if (u.isAdmin) {
    list.push({ label: 'Find tasks', sub: 'Search, calendar & bulk actions', run: () => showView('findtasks') });
    list.push({ label: 'Supervisor dashboard', sub: 'Status & workload analytics', run: () => showView('dashboard') });
    list.push({ label: 'Employee workload', sub: 'Per-person open work breakdown', run: () => showView('workload') });
    list.push({ label: 'Email & reminders', sub: 'Digests, schedules & queue', run: () => showView('mail') });
    list.push({ label: 'Administration', sub: 'People, roles, locations, import & backup', run: () => showView('admin') });
  }
  list.push({ label: 'Profile & settings', sub: 'Theme, density, password & sessions', run: () => showView('profile') });
  const loaded = new Map();
  for (const scope of ['mine', 'team', 'findtasks']) {
    for (const t of S.data[scope]?.tasks || []) loaded.set(t.TaskID, t);
  }
  loaded.forEach(t => {
    list.push({ label: safeTaskTitle(t), sub: `${t.TaskID} · ${t.AssignedToName} · ${t.Status}`, run: () => openTask(t.TaskID) });
  });
  CMD_ITEMS = list.filter(x => !q || (x.label + ' ' + x.sub).toLowerCase().includes(q)).slice(0, 12);
  if (CMD_IDX >= CMD_ITEMS.length) CMD_IDX = 0;
  mount($('#cmd-list'), CMD_ITEMS.length ? h`${CMD_ITEMS.map((it, idx) => h`<button type="button" class="cmd-item ${idx === CMD_IDX ? 'hi' : ''}" data-act="runcmd" data-i="${idx}"><span><b>${it.label}</b><br><small>${it.sub}</small></span></button>`)}` : h`<p class="sub" style="padding:12px">No matching commands or tasks.</p>`);
}

/* ================= Delegated Actions, Forms & Global Listeners ================= */
const ACT = {
  togglepw: el => { const p = $('#li-pw'); if (!p) return; const sh = p.type === 'password'; p.type = sh ? 'text' : 'password'; el.textContent = sh ? 'Hide' : 'Show'; },
  forgotpw: () => { const l = $('#login-form'), f = $('#forgot-form'); if (l && f) { l.hidden = true; f.hidden = false; $('#fp-id').value = ($('#li-id') && $('#li-id').value) || ''; $('#fp-id').focus(); } },
  backlogin: () => { const l = $('#login-form'), f = $('#forgot-form'); if (l && f) { f.hidden = true; l.hidden = false; $('#li-id')?.focus(); } },
  uvmode: el => {
    const m = el.dataset.m === 'rec' ? 'rec' : 'pw';
    if ($('#uv-mode')) $('#uv-mode').value = m;
    $$('[data-act="uvmode"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.m === m)));
    if ($('#uv-rec-wrap')) $('#uv-rec-wrap').hidden = m !== 'rec';
    if ($('#uv-pw-lbl')) $('#uv-pw-lbl').textContent = m === 'rec' ? 'Current sign-in password' : 'Password';
    if (m === 'rec') $('#uv-rec')?.focus(); else $('#uv-pw')?.focus();
  },
  setuprecovery: el => busy(el, async () => {
    if (S.boot && S.boot.user && S.boot.user.vaultUnlocked === false) {
      openVaultUnlockDrawer();
      return toast('Unlock your vault with your password first, then generate your recovery key.');
    }
    try {
      const r = await api('apiSetupRecoveryKey', S.token);
      if (S.boot && S.boot.user) S.boot.user.hasRecoveryKey = true;
      await openConfirmModal({
        title: 'Save your recovery key',
        body: 'Store this one-time recovery key somewhere safe. You need it to unlock older confidential tasks if you ever reset a forgotten password.',
        bodyHtml: h`<div class="box" style="margin:0;padding:12px;background:var(--soft);display:flex;align-items:center;justify-content:space-between;gap:10px"><code style="font-size:14px;font-weight:700;word-break:break-all">${r.recoveryCode}</code><button type="button" class="btn sm" id="cm-copy">Copy</button></div>`,
        copyText: r.recoveryCode,
        cancelLabel: null,
        confirmLabel: 'I saved it'
      });
      if (S.view === 'profile') renderProfile();
    } catch (e) { if (!e.auth) toast(e.message, true); }
  }),
  tab: el => showView(el.dataset.v),
  closedrawer: () => closeDrawer(),
  submitform: el => { const f = $('#' + el.dataset.f); if (f) { f._btn = el; f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); } },
  open: el => openTask(el.dataset.id),
  edittask: el => editTaskDrawer(el.dataset.id),
  reopenprompt: el => { const t = findTask(el.dataset.id); if (t) promptReopen(t); },
  openremind: el => openRemindDrawer(el.dataset.id),
  sendremind: el => busy(el, async () => { try { const r = await api('apiSendTaskMail', S.token, el.dataset.id); toast(r.message); closeDrawer(true); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  deltask: async el => {
    const t = findTask(el.dataset.id);
    const ok = await openConfirmModal({
      title: 'Delete task?',
      body: `Permanently delete ${t ? '"' + safeTaskTitle(t) + '"' : 'this task'} (${el.dataset.id})? This cannot be undone.`,
      confirmLabel: 'Delete task',
      danger: true
    });
    if (!ok) return;
    busy(el, async () => { try { await api('apiDeleteTask', S.token, el.dataset.id); closeDrawer(true); removeLocalTask(el.dataset.id); toast('Task deleted.'); } catch (e) { if (!e.auth) toast(e.message, true); } });
  },
  setstatus: el => { const t = findTask(el.dataset.id); if (t) setStatus(t, el.dataset.s, el); },
  ackone: el => confirmAckOne(el.dataset.id, el),
  ackall: el => busy(el, async () => {
    const ids = ((S.data.mine && S.data.mine.tasks) || []).filter(t => t.NeedsAck).map(t => t.TaskID).slice(0, 100);
    if (!ids.length) return;
    try {
      const r = await api('apiAcknowledgeTasks', S.token, ids);
      ids.forEach(id => { delete S.historyCache[id]; const t = findTask(id); if (t) applyStatusLocal(t, 'In Progress', true); });
      rerenderCurrentTaskView();
      toast(`${r.count || ids.length} receipt(s) confirmed.`);
    } catch (e) { if (!e.auth) toast(e.message, true); }
  }),
  tick: (el, e) => {
    e.stopPropagation();
    const t = findTask(el.dataset.id); if (!t || !t.CanUpdate) return;
    if (t.NeedsAck) return confirmAckOne(t.TaskID, el);
    setStatus(t, t.Status === 'Completed' ? 'In Progress' : 'Completed');
  },
  mineview: el => { S.taskView.mine = el.dataset.v; store.set('tm.v.mine', el.dataset.v); renderMyTasks(); },
  minechip: el => { const k = el.dataset.k; delete S.filters.mine.status; delete S.filters.mine.overdue; if (k === 'Overdue') S.filters.mine.overdue = true; else if (k !== 'all') S.filters.mine.status = k; paintMyResults(); },
  clearminefilters: () => { S.filters.mine = {}; renderMyTasks(); $('#mine-search')?.focus(); },
  clearboardfilters: () => { S.teamBoardOwner = ''; S.teamBoardQuery = ''; renderTeamBoard(); $('#tb-q')?.focus(); },
  clearfindday: () => { S.calDay.findtasks = ''; S.selected.findtasks.clear(); renderFindResults(); },
  morefindfilters: el => { S.findMoreOpen = !S.findMoreOpen; $('#ft-more').hidden = !S.findMoreOpen; el.setAttribute('aria-expanded', String(S.findMoreOpen)); },
  retryfind: () => { const d = S.data.findtasks; if (d && !d.loading) return readFindPage(d, !!d.nextOffset); },
  clearfindfilters: () => { S.filters.findtasks = {}; resetFindResults(); renderFindTasks(); $('#ft-search')?.focus(); },
  refreshmine: el => busy(el, () => loadList('mine', { silent: true, forceRefresh: true })),
  refreshteam: el => busy(el, () => ensureTeamFresh(true).then(() => rerenderCurrentTaskView())),
  loadmoremine: el => busy(el, () => loadList('mine', { append: true })),
  loadoldermine: el => loadOlderCompleted('mine', el),
  loadmorefind: el => busy(el, () => needsFindPage() ? readFindPage(S.data.findtasks, true) : loadList('team', { append: true })),
  loadmoreteam: el => busy(el, () => loadList('team', { append: true })),
  loadolderteam: el => loadOlderCompleted('team', el),
  calnav: el => {
    const ck = el.dataset.calk, dir = Number(el.dataset.dir);
    if (dir === 0) { S.calMonth[ck] = todayKey().slice(0, 7); S.calDay[ck] = todayKey(); }
    else { const base = toDate((S.calMonth[ck] || todayKey().slice(0, 7)) + '-01') || new Date(); base.setMonth(base.getMonth() + dir); S.calMonth[ck] = keyOf(base).slice(0, 7); S.calDay[ck] = ''; }
    if (ck === 'dashboard') paintDashboard(); else if (ck === 'findtasks') { S.selected.findtasks.clear(); renderFindResults(); } else renderMyTasks();
  },
  calday: el => { const ck = el.dataset.calk; S.calDay[ck] = S.calDay[ck] === el.dataset.day ? '' : el.dataset.day; if (ck === 'dashboard') paintDashboard(); else if (ck === 'findtasks') { S.selected.findtasks.clear(); renderFindResults(); } else renderMyTasks(); },
  clearfollowsearch: () => { S.followQuery = ''; const input = $('#follow-q'); input.value = ''; paintFollowUpResults(); input.focus(); },
  followsort: el => { S.followSort = el.dataset.v; renderFollowUps(); },
  findview: el => { S.selected.findtasks.clear(); S.taskView.findtasks = el.dataset.v; store.set('tm.v.find', el.dataset.v); renderFindTasks(); },
  selcheck: (el, e) => { e.stopPropagation(); const id = el.dataset.id; if (el.checked) S.selected.findtasks.add(id); else S.selected.findtasks.delete(id); renderFindResults(); },
  ftselvisible: () => { $$('#ft-results .row-chk').forEach(cb => S.selected.findtasks.add(cb.dataset.id)); renderFindResults(); },
  ftclear: () => { S.selected.findtasks.clear(); renderFindResults(); },
  ftbulk: () => openBulkDrawer(),
  openassign: () => openAssignDrawer(),
  'as-selall': () => { $$('[data-ch="asperson"]').forEach(c => { c.checked = true; S.assignDraft.assignees.add(c.dataset.c); }); syncAssignSelectionUI(); },
  'as-selnone': () => { S.assignDraft.assignees.clear(); $$('[data-ch="asperson"]').forEach(c => { c.checked = false; }); syncAssignSelectionUI(); },
  openselftask: () => openSelfTaskDrawer(),
  morenav: () => openMoreNavDrawer(),
  morego: el => { closeDrawer(true); showView(el.dataset.v); },
  'as-addtitle': () => { const i = $('#as-title'); if (!i) return; const v = i.value.trim(); if (v) { S.assignDraft.titles.push(v); S.assignDraft.titleInput = ''; i.value = ''; paintAssignQueuedTitles(); paintAssignSummary(); i.focus(); } },
  'as-rmtitle': el => { S.assignDraft.titles.splice(Number(el.dataset.i), 1); paintAssignQueuedTitles(); paintAssignSummary(); },
  clearassign: () => { S.assignDraft = { assignees: new Set(), titles: [], titleInput: '', notes: '', due: '', priority: 'Normal', notify: true, tpl: {}, searchPeople: '', searchTpl: '' }; openAssignDrawer(); },
  'as-submit': el => submitAssignBatch(el),
  dashtogglefilters: () => { S.dashFilterOpen = !S.dashFilterOpen; const p = $('#dash-filters'); if (p) { p.hidden = !S.dashFilterOpen; if (S.dashFilterOpen) pulseEnter(p); } },
  dashreset: () => { S.dashFilters = {}; loadDashboard(false); },
  refreshdash: el => busy(el, () => loadDashboard(true)),
  printdash: () => window.print(),
  dashtab: el => { S.dashTab = el.dataset.t; renderDashboard(); pulseEnter($('#dash-body')); },
  dashkpi: el => { const st = el.dataset.status; if (st) S.dashFilters.status = S.dashFilters.status === st ? '' : st; else delete S.dashFilters.status; delete S.dashFilters.offset; loadDashboard(false); },
  mailtab: el => { S.mailTab = el.dataset.v; renderMail(); pulseEnter($('#mail-body')); },
  refreshmail: el => busy(el, () => loadMailOverview(false)),
  mailemployees: el => busy(el, async () => { try { const r = await api('apiSendTaskDigest', S.token, 'employees'); mount($('#mail-emp-res'), h`<div class="notice ok">${r.prepared} prepared · ${r.sent} sent · ${r.queued} queued</div>`); loadMailOverview(true); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  mailteam: el => busy(el, async () => { try { const r = await api('apiSendTaskDigest', S.token, 'team'); mount($('#mail-team-res'), h`<div class="notice ok">${r.prepared} prepared · ${r.sent} sent · ${r.queued} queued</div>`); loadMailOverview(true); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  mailmgr: el => { if (el.checked) S.mailManagerCodes.add(el.dataset.code); else S.mailManagerCodes.delete(el.dataset.code); },
  allmanagers: () => { S.mailManagerCodes = new Set(S.mailManagers.map(m => m.code)); paintMailManagers(); },
  clearmanagers: () => { S.mailManagerCodes.clear(); paintMailManagers(); },
  mailmanagers: el => busy(el, async () => { const codes = Array.from(S.mailManagerCodes); if (!codes.length) return toast('Select at least one Nazim.', true); try { const r = await api('apiSendTaskDigest', S.token, 'managers', codes, true); mount($('#mail-mgr-res'), h`<div class="notice ok">${r.prepared} prepared · ${r.sent} sent · ${r.queued} queued</div>`); loadMailOverview(true); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  runmail: el => busy(el, async () => { try { const r = await api('apiRunMailNow', S.token); toast(`${r.sent} queued email(s) sent.`); if (S.view === 'mail') loadMailOverview(false); else adminOverview(); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  retryquota: el => busy(el, async () => { try { const r = await api('apiRetryQueuedMailTomorrow', S.token); toast(r.message); if (S.view === 'mail') loadMailOverview(false); else adminOverview(); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  testmail: el => busy(el, async () => { try { const r = await api('apiSendTestMail', S.token); toast(r.message); if (S.view === 'mail') loadMailOverview(false); else adminOverview(); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  goadmin: el => { S.adminTab = el.dataset.t || 'overview'; showView('admin'); },
  admtab: el => { S.adminTab = el.dataset.t; renderAdmin(); pulseEnter($('#adm')); },
  admnoop: (el, e) => e.stopPropagation(),
  admselect: (el, e) => { e.stopPropagation(); const k = el.dataset.kind, key = el.dataset.k; if (el.checked) S.adminSel[k].add(key); else S.adminSel[k].delete(key); repaintAdminKind(k); },
  admselall: (el, e) => { e.stopPropagation(); const k = el.dataset.kind, keys = admVisibleKeys(k, el.dataset.part || ''); if (el.checked) keys.forEach(x => S.adminSel[k].add(x)); else keys.forEach(x => S.adminSel[k].delete(x)); repaintAdminKind(k); },
  admclear: el => { S.adminSel[el.dataset.kind].clear(); repaintAdminKind(el.dataset.kind); },
  admbulkdel: el => runAdminBulkDelete(el.dataset.kind, el),
  addperson: () => openPerson(''),
  editperson: el => openPerson(el.dataset.c),
  delperson: async el => {
    const choice = await openConfirmModal({
      title: `Remove ${el.dataset.n}?`,
      body: `Deactivating (${el.dataset.c}) blocks login cleanly while preserving all employee records and history. Permanent removal only removes their directory/auth profile when no reports or open tasks remain.`,
      altLabel: 'Mark inactive (recommended)',
      confirmLabel: 'Permanently remove profile',
      danger: true
    });
    if (!choice) return;
    busy(el, async () => {
      try {
        if (choice === 'alt') {
          const r = await api('apiDeactivatePerson', S.token, el.dataset.c);
          closeDrawer(true); toast(r.message || 'Person marked inactive.');
        } else {
          await api('apiDeletePerson', S.token, el.dataset.c);
          closeDrawer(true); toast('Person removed.');
        }
        if (inAdmin('people')) adminPeople();
      } catch (e) { if (!e.auth) toast(e.message, true); }
    });
  },
  genpw: () => { const i = $('#pe-pw'); if (i) i.value = 'Tm#' + Math.random().toString(36).slice(2, 8) + '9!'; },
  sendpwreset: el => busy(el, async () => { try { const r = await api('apiSendPasswordReset', S.token, el.dataset.c); toast(r.message || 'Password reset email sent.'); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  qaddreg: el => busy(el, async () => { const v = $('#pe-new-reg').value.trim(); if (!v) return; try { await api('apiSaveLocation', S.token, 'region', { Region: v, Active: true }); if (!S.admin.regionNames.includes(v)) S.admin.regionNames.push(v); $('#pe-region').innerHTML = '<option value="">Choose region…</option>' + S.admin.regionNames.map(r => `<option value="${esc(r)}" ${r === v ? 'selected' : ''}>${esc(r)}</option>`).join('') + '<option value="__NEW__">+ Add Region…</option>'; $('#pe-add-reg-box').hidden = true; $('#pe-state').innerHTML = personStateOptionsHtml(v, ''); $('#pe-div').innerHTML = personDivisionOptionsHtml(v, '', ''); syncPersonAreaScopeUI(); toast('Region added.'); } catch (e) { toast(e.message, true); } }),
  qaddst: el => busy(el, async () => { const reg = $('#pe-region').value, pk = $('#pe-new-st-sel').value, st = (pk === '__CUSTOM__' ? $('#pe-new-st-txt').value : pk).trim(); if (!reg || !st) return; try { await api('apiSaveLocation', S.token, 'state', { Region: reg, State: st, Active: true }); S.admin.states.push({ State: st, Region: reg }); $('#pe-state').innerHTML = personStateOptionsHtml(reg, st); $('#pe-add-st-box').hidden = true; $('#pe-div').innerHTML = personDivisionOptionsHtml(reg, st, ''); syncPersonAreaScopeUI(); toast('State added.'); } catch (e) { toast(e.message, true); } }),
  qadddv: el => busy(el, async () => { const reg = $('#pe-region').value, st = $('#pe-state').value, dv = $('#pe-new-dv').value.trim(); if (!reg || !st || !dv) return; try { await api('apiSaveLocation', S.token, 'division', { Region: reg, State: st, Division: dv, Active: true }); S.admin.divisions.push({ Division: dv, State: st, Region: reg }); $('#pe-div').innerHTML = personDivisionOptionsHtml(reg, st, dv); $('#pe-add-dv-box').hidden = true; syncPersonAreaScopeUI(); toast('Division added.'); } catch (e) { toast(e.message, true); } }),
  addrole: () => { S.admin.roles.push({ Role: '', ParentRole: '', Level: 1, IsHeadOffice: false, IsAdmin: false, Active: true, isNew: true, _tid: ++ADM_ROLE_TID }); paintRoles(); },
  rmrole: el => { S.admin.roles.splice(Number(el.dataset.i), 1); paintRoles(); },
  saveroles: el => busy(el, async () => { const err = $('#rl-err'); err.hidden = true; try { await api('apiSaveRoles', S.token, S.admin.roles.map(r => ({ Role: r.Role, ParentRole: r.ParentRole || '', Level: r.Level, Chain: r.Chain, IsHeadOffice: r.IsHeadOffice, IsAdmin: r.IsAdmin, Active: r.Active }))); toast('Roles saved.'); adminRoles(); } catch (e) { err.textContent = e.message; err.hidden = false; } }),
  delloc: el => busy(el, async () => { try { await api('apiDeleteLocation', S.token, el.dataset.kind, el.dataset.id); toast('Location deleted.'); adminLocations(); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  clearunusedlocs: el => busy(el, async () => { try { const r = await api('apiClearUnusedLocations', S.token); toast(r.removed ? `Removed ${r.removed} unused location(s).` : 'All locations are in use.'); adminLocations(); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  newtpl: () => openTemplate(''),
  edittpl: el => openTemplate(el.dataset.id),
  deltpl: async el => {
    const ok = await openConfirmModal({
      title: 'Delete template?',
      body: 'This removes the selected task template from future assignments.',
      confirmLabel: 'Delete template',
      danger: true
    });
    if (!ok) return;
    busy(el, async () => { try { await api('apiDeleteTemplate', S.token, el.dataset.id); TPL_CACHE = null; closeDrawer(true); toast('Template deleted.'); adminTemplates(); } catch (e) { if (!e.auth) toast(e.message, true); } });
  },
  goimport: el => { S.importType = el.dataset.kind || 'people'; S.adminTab = 'import'; renderAdmin(); },
  imptype: el => { S.importType = el.dataset.k; S.importPreview = null; S.importResult = null; paintAdminImport(); },
  dltemplate: el => busy(el, () => downloadImportTemplate(S.importType || 'people', el.dataset.fmt)),
  pickimpfile: () => { const f = $('#imp-file'); if (f) { f.value = ''; f.click(); } },
  clearimp: () => { S.importPreview = null; S.importResult = null; paintAdminImport(); },
  runimport: el => busy(el, async () => {
    const kind = S.importType || 'people', ready = (S.importPreview || []).filter(x => x.status === 'READY').map(x => x.row);
    if (!ready.length) return;
    const fn = kind === 'people' ? 'apiImportPeople' : kind === 'locations' ? 'apiImportLocations' : kind === 'roles' ? 'apiImportRoles' : kind === 'tasks' ? 'apiImportTasks' : 'apiImportTemplates';
    try {
      S.importResult = await api(fn, S.token, ready);
      S.importPreview = null;
      if (kind === 'tasks' && S.importResult && S.importResult.createdTasks && S.importResult.createdTasks.length) {
        insertLocalTasks(S.importResult.createdTasks);
        S.fresh.team = 0; S.dashboard = null;
      }
      if (kind === 'templates') TPL_CACHE = null;
      if (kind === 'people' || kind === 'roles' || kind === 'locations') {
        api('apiBootstrap', S.token).then(b => { S.boot = b; }).catch(() => {});
      }
      S.importMeta = await api('apiImportMeta', S.token).catch(() => S.importMeta);
      toast('Import complete.');
      paintAdminImport();
    } catch (e) { if (!e.auth) toast(e.message, true); }
  }),
  addsched: () => { S.admin.sched.push({ Role: '', Region: '', DayOfWeek: 1, DayOfMonth: '', Active: 'Y' }); paintSched(); },
  rmsched: el => { S.admin.sched.splice(Number(el.dataset.i), 1); paintSched(); },
  savesched: el => busy(el, async () => { const err = $('#sc-err'); err.hidden = true; try { await api('apiSaveSchedule', S.token, S.admin.sched.map(s => ({ Role: s.Role, Region: s.Region, DayOfWeek: s.DayOfWeek, DayOfMonth: s.DayOfMonth, Active: s.Active === 'Y' }))); toast('Schedule saved.'); } catch (e) { err.textContent = e.message; err.hidden = false; } }),
  backupnow: el => busy(el, async () => {
    try {
      const r = await api('apiRunBackupNow', S.token);
      if (r.backup) {
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(r.backup, null, 2)], { type: 'application/json' })); a.download = (r.name || 'TM_Firebase_Backup') + '.json'; a.click();
      }
      toast('Backup downloaded.'); adminOverview();
    } catch (e) { if (!e.auth) toast(e.message, true); }
  }),
  restoreprompt: () => { const f = $('#bk-file'); if (f) { f.value = ''; f.click(); } },
  archivenow: el => busy(el, async () => { try { const r = await api('apiArchiveCompletedTasks', S.token); toast(r.message || 'Archive complete.'); adminOverview(); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  runtest: el => busy(el, async () => { mount($('#sys-out'), h`<p class="notice">Running checks…</p>`); try { const r = await api('apiRunSelfTest', S.token, !!el.dataset.full); const s = r.summary; mount($('#sys-out'), h`<div class="notice ${s.fail ? 'bad' : 'ok'}">${s.pass} passed · ${s.warn} warnings · ${s.fail} failed (${s.seconds}s)</div><div class="tablewrap"><table><thead><tr><th>Check</th><th>Status</th><th>Detail</th></tr></thead><tbody>${r.items.map(i => h`<tr><td><b>${i.name}</b></td><td><span class="tag ${i.status === 'PASS' ? 'green' : i.status === 'FAIL' ? 'red' : ''}">${i.status}</span></td><td>${i.detail || '—'}</td></tr>`)}</tbody></table></div>`); } catch (e) { mount($('#sys-out'), h`<div class="notice bad">${e.message}</div>`); } }),
  repair: el => busy(el, async () => { try { const r = await api('apiRepair', S.token); toast(r.repaired.length ? 'Repaired: ' + r.repaired.join('; ') : 'Nothing needed repair.'); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  demo: el => busy(el, async () => { try { const r = await api('apiDemoData', S.token, el.dataset.m); toast(el.dataset.m === 'make' ? 'Demo data created.' : 'Demo data removed.'); } catch (e) { if (!e.auth) toast(e.message, true); } }),
  settheme: el => { store.set('tm.theme', el.dataset.v); applyPrefs(); renderProfile(); },
  setdensity: el => { store.set('tm.density', el.dataset.v); applyPrefs(); renderProfile(); },
  togglepwform: () => { const f = $('#prof-pw-form'), b = $('#prof-pw-btn'); if (!f) return; f.hidden = !f.hidden; if (b) b.setAttribute('aria-expanded', String(!f.hidden)); if (!f.hidden) $('#cp-cur')?.focus(); },
  signout: () => signOut(false),
  signoutallprompt: () => $('#signout-modal')?.showModal(),
  closeso: () => $('#signout-modal')?.close(),
  signoutall: () => signOut(true),
  pick: el => { const box = el.closest('.picker'); $('.pin', box).value = el.textContent; $('.pval', box).value = el.dataset.c; $('.plist', box).hidden = true; },
  opencmd: () => openCommandPalette(),
  closecmd: (el, e) => { if (e.target === el) { const r = el.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeCommandPalette(); } },
  runcmd: el => { const it = CMD_ITEMS[Number(el.dataset.i)]; closeCommandPalette(); if (it && it.run) it.run(); },
  restart: () => start()
};

const FORMS = {
  login: f => doLogin(f),
  forgotpw: f => busy($('button.primary', f), async () => {
    const msgEl = $('#fp-msg'), id = ($('#fp-id') && $('#fp-id').value || '').trim();
    if (!id) { msgEl.className = 'notice bad'; msgEl.textContent = 'Enter your email or employee code.'; msgEl.hidden = false; return; }
    try {
      const r = await api('apiRequestPasswordReset', id);
      msgEl.className = 'notice ok'; msgEl.textContent = r.message; msgEl.hidden = false;
    } catch (e) { msgEl.className = 'notice bad'; msgEl.textContent = e.message; msgEl.hidden = false; }
  }),
  changepw: f => changePassword(f),
  unlockvault: f => busy(findSubmitBtn(f), async () => {
    const err = $('#uv-err'); if (err) err.hidden = true;
    const mode = $('#uv-mode') ? $('#uv-mode').value : 'pw';
    try {
      if (mode === 'rec') {
        await api('apiRecoverVault', S.token, $('#uv-rec').value, $('#uv-pw').value);
      } else {
        await api('apiUnlockVault', S.token, $('#uv-pw').value);
      }
      if (S.boot && S.boot.user) S.boot.user.vaultUnlocked = true;
      closeDrawer(true); toast('Vault unlocked.'); loadList('mine', { silent: true });
    } catch (e) {
      if (err) {
        err.textContent = e.message;
        err.hidden = false;
      }
      if (e.needsRecovery && ACT.uvmode && $('#uv-rec-wrap')) {
        ACT.uvmode({ dataset: { m: 'rec' } });
      }
    }
  }),
  quickadd: f => busy($('button[type="submit"]', f), async () => {
    const i = $('#qa-t'), v = i.value.trim(); if (!v) return i.focus();
    const dueRaw = $('#qa-due') ? $('#qa-due').value.trim() : '';
    const due = dueRaw ? parseDmyOrYmd(dueRaw) : todayKey();
    if (!due) { toast('Enter a valid due date as DD/MM/YYYY.', true); $('#qa-due')?.focus(); return; }
    if (S.quickSaving) return;
    const session = S.boot;
    S.quickSaving = true;
    S.quickDue = due;
    try {
      const r = await api('apiCreateTask', S.token, { requestId: 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10), tasks: [v], description: '', dueDate: due, assignedTo: [S.boot.user.EmpCode], notify: false });
      if (session !== S.boot) return;
      if (S.quickTitle.trim() === v) { S.quickTitle = ''; const field = $('#qa-t'); if (field) field.value = ''; }
      toast('Task added.');
      if (!insertLocalTasks(r.createdTasks)) await loadList('mine', { silent: true });
    } catch (e) { if (!e.auth && session === S.boot) toast(e.message, true); }
    finally {
      if (session === S.boot) {
        S.quickSaving = false;
        const submit = $('.quickadd button[type="submit"]');
        if (submit) submit.disabled = false;
      }
    }
  }),
  createself: (f, b) => submitSelfTask(f, b || findSubmitBtn(f)),
  savetask: (f, b) => saveTaskEdit(f, b || findSubmitBtn(f)),
  reopentask: (f, b) => reopenTask(f, b || findSubmitBtn(f)),
  applybulk: (f, b) => applyBulkForm(f, b || findSubmitBtn(f)),
  saveperson: (f, b) => savePerson(f, b || findSubmitBtn(f)),
  savetemplate: (f, b) => saveTemplate(f, b || findSubmitBtn(f)),
  addregion: f => busy($('button', f), async () => { try { await api('apiSaveLocation', S.token, 'region', { Region: $('#loc-new-reg').value, Active: true }); toast('Region added.'); adminLocations(); } catch (e) { toast(e.message, true); } }),
  addstate: f => busy($('button', f), async () => { const pk = $('#loc-st-pick').value, st = (pk === '__CUSTOM__' ? $('#loc-new-st').value : pk).trim(); if (!st) return; try { await api('apiSaveLocation', S.token, 'state', { Region: $('#loc-st-reg').value, State: st, Active: true }); toast('State added.'); adminLocations(); } catch (e) { toast(e.message, true); } }),
  adddivision: f => busy($('button', f), async () => { try { await api('apiSaveLocation', S.token, 'division', { Region: $('#loc-dv-reg').value, State: $('#loc-dv-st').value, Division: $('#loc-new-dv').value, Active: true }); toast('Division added.'); adminLocations(); } catch (e) { toast(e.message, true); } }),
  savesettings: f => busy($('button.primary', f), async () => {
    const err = $('#st-err'); err.hidden = true; const g = id => $('#' + id).value;
    const body = { APP_NAME: g('APP_NAME'), DAILY_RUN_HOUR: g('DAILY_RUN_HOUR'), SESSION_DAYS: g('SESSION_DAYS'), MIN_PASSWORD_LENGTH: g('MIN_PASSWORD_LENGTH'), ARCHIVE_AFTER_DAYS: g('ARCHIVE_AFTER_DAYS'), MAX_URGENT_TASKS: g('MAX_URGENT_TASKS'), MAX_HIGH_TASKS: g('MAX_HIGH_TASKS'), MAX_NORMAL_TASKS: g('MAX_NORMAL_TASKS'), MAX_LOW_TASKS: g('MAX_LOW_TASKS'), EMAIL_GREETING: g('EMAIL_GREETING'), EMAIL_SIGN_OFF: g('EMAIL_SIGN_OFF'), ESCALATION_ENABLED: $('#ESCALATION_ENABLED').checked ? 'Y' : 'N' };
    try { const r = await api('apiSaveSettings', S.token, body); S.admin.settings = r.settings; S.boot.app.name = r.settings.APP_NAME; document.title = r.settings.APP_NAME; if ($('#app-brand')) $('#app-brand').textContent = r.settings.APP_NAME; toast('Settings saved.'); }
    catch (e) { err.textContent = e.message; err.hidden = false; }
  })
};
const findSubmitBtn = f => f._btn || $(`button[data-f="${f.id}"]`) || $('button.primary', f) || $('#dfoot button.primary');

document.addEventListener('click', e => {
  $$('.plist').forEach(u => { if (!u.parentElement.contains(e.target)) u.hidden = true; });
  $$('.date-field').forEach(w => { if (!w.contains(e.target) && w._calHide) w._calHide(); });
  if (e.target === $('#drawer')) return closeDrawer();
  const el = e.target.closest('[data-act]'); if (!el) return;
  const fn = ACT[el.dataset.act]; if (fn) fn(el, e);
});
if ($('#drawer')) $('#drawer').addEventListener('cancel', e => { e.preventDefault(); closeDrawer(); });
document.addEventListener('submit', e => { const f = e.target.closest('[data-form]'); if (!f) return; e.preventDefault(); const fn = FORMS[f.dataset.form]; if (fn) fn(f, f._btn); });
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if ($('#cmd-in')) closeCommandPalette(); else openCommandPalette(); return; }
  if ($('#cmd-in')) {
    if (e.key === 'Escape') { e.preventDefault(); closeCommandPalette(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (CMD_ITEMS.length) { CMD_IDX = (CMD_IDX + 1) % CMD_ITEMS.length; paintCommandList($('#cmd-in').value); } }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (CMD_ITEMS.length) { CMD_IDX = (CMD_IDX - 1 + CMD_ITEMS.length) % CMD_ITEMS.length; paintCommandList($('#cmd-in').value); } }
    else if (e.key === 'Enter' && e.target.id === 'cmd-in') { e.preventDefault(); const it = CMD_ITEMS[CMD_IDX]; closeCommandPalette(); if (it && it.run) it.run(); }
    return;
  }
  const isIn = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement && document.activeElement.tagName);
  if (e.key === 'Escape') {
    if ($('#drawer')?.open) return closeDrawer();
    if (S.selected.findtasks.size) { S.selected.findtasks.clear(); renderFindResults(); return; }
  }
  if (e.key === '/' && !isIn && !e.ctrlKey && !e.metaKey) {
    const si = $('input[type="search"]'); if (si) { e.preventDefault(); si.focus(); }
  }
  if ((e.key === 'n' || e.key === 'N') && !isIn && !e.ctrlKey && !e.metaKey && S.boot && S.boot.user) {
    e.preventDefault();
    if (canAssignTeam()) openAssignDrawer(); else openSelfTaskDrawer();
  }
  if (e.key === 'Enter' && e.target.id === 'as-title') { e.preventDefault(); ACT['as-addtitle'](); }
});
document.addEventListener('input', e => {
  const el = e.target;
  if (el.id === 'cmd-in') { CMD_IDX = 0; paintCommandList(el.value); return; }
  if (el.id === 'qa-t') { S.quickTitle = el.value; return; }
  if (el.id === 'mine-search') { S.filters.mine.search = el.value.trim(); paintMyResults(); return; }
  if (el.id === 'follow-q') { S.followQuery = el.value; paintFollowUpResults(); return; }
  if (el.id === 'tb-q') { S.teamBoardQuery = el.value; paintTeamBoardResults(); return; }
  if (el.id === 'ft-search') { if (el.value.trim()) S.filters.findtasks.search = el.value.trim(); else delete S.filters.findtasks.search; resetFindResults(); renderFindResults(); return; }
  if (el.id === 'as-pq') { S.assignDraft.searchPeople = el.value; paintAssignPeopleList(); return; }
  if (el.id === 'as-tq') { S.assignDraft.searchTpl = el.value; syncAssignSelectionUI(); return; }
  if (el.id === 'as-title') { S.assignDraft.titleInput = el.value; paintAssignSummary(); return; }
  if (el.id === 'as-notes') { S.assignDraft.notes = el.value; return; }
  if (el.id === 'wl-q') { S.workloadSearch = el.value; paintWorkloadOptions(); paintWorkloadBody(); return; }
  if (el.id === 'mail-mq') { S.mailManagerSearch = el.value; paintMailManagers(); return; }
  if (el.id === 'adm-pq') { S.admin.q = el.value; paintPeople(); return; }
  if (el.dataset.in === 'pick') { const b = el.closest('.picker'); $('.pval', b).value = ''; pickerShow(b); return; }
  if (el.dataset.bind) bindChange(el);
});
document.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'tb-owner') { S.teamBoardOwner = el.value; paintTeamBoardResults(); return; }
  if (el.id === 'wl-emp') { S.workloadOwner = el.value; paintWorkloadBody(); return; }
  if (el.id === 'dash-grp') { S.dashGroup = el.value; paintDashboard(); return; }
  if (el.id === 'as-prio') { S.assignDraft.priority = el.value; return; }
  if (el.id === 'as-notify') { S.assignDraft.notify = el.checked; return; }
  if (el.dataset.ch === 'asperson') { if (el.checked) S.assignDraft.assignees.add(el.dataset.c); else S.assignDraft.assignees.delete(el.dataset.c); syncAssignSelectionUI(); return; }
  if (el.dataset.ch === 'astpl') { const set = S.assignDraft.tpl._all || (S.assignDraft.tpl._all = new Set()); if (el.checked) set.add(el.dataset.id); else set.delete(el.dataset.id); paintAssignSummary(); return; }
  if (el.dataset.ch === 'ftfilter') { const f = S.filters.findtasks, k = el.dataset.k; if (el.value) f[k] = el.value; else delete f[k]; if (k === 'region') { delete f.state; delete f.division; } if (k === 'state') delete f.division; resetFindResults(); renderFindTasks(); $('#'+el.id)?.focus(); return; }
  if (el.dataset.ch === 'dashfilter') { const k = el.dataset.k; if (el.value) S.dashFilters[k] = el.value; else delete S.dashFilters[k]; if (k === 'region') { delete S.dashFilters.state; delete S.dashFilters.location; } if (k === 'state') delete S.dashFilters.location; loadDashboard(false); return; }
  if (el.id === 'imp-file' && el.files[0]) { handleImportFile(el.files[0]); return; }
  if (el.id === 'bk-file' && el.files[0]) {
    const file = el.files[0]; el.value = '';
    if (!/\.json$/i.test(file.name) || file.size > 25 * 1024 * 1024) return toast('Select a valid .json backup under 25 MB.', true);
    busy($('button[data-act="restoreprompt"]'), async () => {
      try {
        const p = JSON.parse(await file.text());
        const cols = (p && p.collections && typeof p.collections === 'object') ? Object.keys(p.collections) : [];
        const docTotal = cols.reduce((sum, c) => sum + (p.collections[c] && typeof p.collections[c] === 'object' ? Object.keys(p.collections[c]).length : 0), 0);
        const ok = await openConfirmModal({
          title: 'Restore backup?',
          body: `Restoring "${file.name}" will write ${docTotal} document(s) across ${cols.length} collection(s). A fresh safety snapshot of your current database will download automatically first.`,
          requireWord: 'RESTORE',
          confirmLabel: 'Snapshot & restore',
          danger: true
        });
        if (!ok) return;
        const pre = await api('apiRunBackupNow', S.token);
        if (pre && pre.backup) {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([JSON.stringify(pre.backup, null, 2)], { type: 'application/json' }));
          a.download = 'TM_PreRestore_Snapshot_' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
          a.click();
        }
        const r = await api('apiRestoreBackup', S.token, p);
        toast(`Safety snapshot saved. Restored ${r.totalDocs} documents.`);
        adminOverview();
      } catch (err) { if (!err.auth) toast(err.message, true); }
    });
    return;
  }
  if (el.dataset.ch === 'peregion') { const reg = el.value; if ($('#pe-add-reg-box')) $('#pe-add-reg-box').hidden = reg !== '__NEW__'; if (reg !== '__NEW__') { $('#pe-state').innerHTML = personStateOptionsHtml(reg, ''); $('#pe-div').innerHTML = personDivisionOptionsHtml(reg, '', ''); } syncPersonAreaScopeUI(); return; }
  if (el.dataset.ch === 'pestate') { const st = el.value, reg = $('#pe-region').value; if ($('#pe-add-st-box')) $('#pe-add-st-box').hidden = st !== '__NEW__'; if (st !== '__NEW__') $('#pe-div').innerHTML = personDivisionOptionsHtml(reg, st, ''); syncPersonAreaScopeUI(); return; }
  if (el.dataset.ch === 'penewstsel') { if ($('#pe-new-st-txt')) $('#pe-new-st-txt').hidden = el.value !== '__CUSTOM__'; return; }
  if (el.dataset.ch === 'pediv') { if ($('#pe-add-dv-box')) $('#pe-add-dv-box').hidden = el.value !== '__NEW__'; syncPersonAreaScopeUI(); return; }
  if (el.dataset.ch === 'peareaview') { syncPersonAreaScopeUI(); return; }
  if (el.dataset.ch === 'locstpick') { if ($('#loc-new-st')) $('#loc-new-st').hidden = el.value !== '__CUSTOM__'; return; }
  if (el.dataset.ch === 'locfreg') { S.admin.locReg = el.value; S.admin.locState = ''; paintLocations(); return; }
  if (el.dataset.ch === 'locfstate') { S.admin.locState = el.value; paintLocations(); return; }
  if (el.dataset.ch === 'locdvreg') { const reg = el.value, st = $('#loc-dv-st'); if (st) { const list = (S.admin.loc.states || []).filter(s => s.Active && (!reg || s.Region === reg)).map(s => s.State); st.innerHTML = '<option value="">State…</option>' + list.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join(''); } return; }
  if (el.dataset.ch === 'locactive') { const on = el.checked; api('apiSaveLocation', S.token, el.dataset.kind, { id: el.dataset.id, Region: el.dataset.reg || el.dataset.name, State: el.dataset.st || el.dataset.name, Division: el.dataset.name, Active: on }).then(() => { toast('Updated.'); adminLocations(); }).catch(err => { el.checked = !on; toast(err.message, true); }); return; }
  if (el.dataset.ch === 'tplall') { $$('input[name="tp-role"]').forEach(x => { x.disabled = el.checked; }); return; }
  if (el.dataset.ch === 'tplactive') { const on = el.checked; api('apiSetTemplateActive', S.token, el.dataset.id, on).then(() => { TPL_CACHE = null; toast(on ? 'Template active.' : 'Template paused.'); }).catch(err => { el.checked = !on; toast(err.message, true); }); return; }
  if (el.dataset.bind) bindChange(el);
});
function bindChange(el) {
  const kind = el.dataset.bind, i = Number(el.dataset.i), k = el.dataset.k;
  if (kind === 'roles') { const r = S.admin.roles[i]; r[k] = el.type === 'checkbox' ? el.checked : el.value; if (k === 'ParentRole' || el.type === 'checkbox') paintRoles(); }
  else if (kind === 'sched') { const s = S.admin.sched[i]; if (k === 'Active') s.Active = el.checked ? 'Y' : 'N'; else if (k === 'repeat') { if (el.value === 'week') { s.DayOfWeek = 1; s.DayOfMonth = ''; } else { s.DayOfMonth = 1; s.DayOfWeek = ''; } paintSched(); } else if (k === 'DayOfWeek' || k === 'DayOfMonth') s[k] = Number(el.value); else s[k] = el.value; }
}
let DRAG_ID = '';
document.addEventListener('dragstart', e => { const c = e.target.closest('.kcard[draggable="true"]'); if (!c) return; DRAG_ID = c.dataset.dragid || ''; c.classList.add('is-dragging'); });
document.addEventListener('dragend', e => { const c = e.target.closest('.kcard.is-dragging'); if (c) c.classList.remove('is-dragging'); $$('.column.is-drop').forEach(x => x.classList.remove('is-drop')); DRAG_ID = ''; });
document.addEventListener('dragover', e => { const col = e.target.closest('.column'); if (col && DRAG_ID) { e.preventDefault(); col.classList.add('is-drop'); } });
document.addEventListener('dragleave', e => { const col = e.target.closest('.column'); if (col && (!e.relatedTarget || !col.contains(e.relatedTarget))) col.classList.remove('is-drop'); });
document.addEventListener('drop', e => {
  const col = e.target.closest('.column'); $$('.column.is-drop').forEach(x => x.classList.remove('is-drop'));
  if (!col || !DRAG_ID) return; e.preventDefault();
  const id = DRAG_ID; DRAG_ID = ''; const targetStatus = col.dataset.col, t = findTask(id);
  if (!t || !targetStatus || t.Status === targetStatus || !t.CanUpdate) return;
  if (t.NeedsAck) return confirmAckOne(id, null);
  const lockPending = !t.SelfAssigned && !t.CanManage && !!t.ReceivedAt;
  if (lockPending && targetStatus === 'Pending') return toast('Confirmed Nazim tasks cannot move back to Pending.', true);
  setStatus(t, targetStatus);
});

/* ================= start ================= */
function waitForAuthSession() {
  if (window.__PREVIEW_TOKEN) return Promise.resolve({ uid: 'preview' });
  if (!window.firebase || typeof firebase.auth !== 'function') return Promise.resolve(null);
  try {
    if (!firebase.apps || !firebase.apps.length) {
      if (typeof window.initFirebaseBackend === 'function') window.initFirebaseBackend();
    }
    const auth = firebase.auth();
    if (auth.currentUser && !auth.currentUser.isAnonymous) return Promise.resolve(auth.currentUser);
    return new Promise(resolve => {
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, 3000);
      const unsub = auth.onAuthStateChanged(u => {
        if (done) return;
        done = true; clearTimeout(timer); unsub();
        resolve((u && !u.isAnonymous) ? u : null);
      });
    });
  } catch (e) { return Promise.resolve(null); }
}
async function start() {
  applyPrefs();
  store.del('tm.token');
  const needsConfig = !window.FIREBASE_CONFIG || window.FIREBASE_CONFIG.apiKey === 'YOUR_API_KEY';
  if (needsConfig) return showLogin();
  const fbUser = await waitForAuthSession();
  if (!fbUser) return showLogin();
  const tok = window.__PREVIEW_TOKEN || ('fb:' + fbUser.uid);
  S.token = tok;
  mount($('#root'), h`<div class="app-loader" role="status" aria-live="polite"><div class="loader-card"><div class="monogram" style="width:44px;height:44px;font-size:15px">TM</div><div class="loader-track"><i></i></div><small>Loading your workspace…</small></div></div>`);
  try {
    const r = await api('apiBootstrap', tok);
    enter(r);
  } catch (e) {
    if (!e.auth) mount($('#root'), h`<main class="page"><div class="box stack"><h1>Could not connect</h1><p class="sub">${e.message}</p><div class="actions"><button class="btn primary" data-act="restart">Try again</button><button class="btn" data-act="signout">Sign in again</button></div></div></main>`);
  }
}
start();
})();
