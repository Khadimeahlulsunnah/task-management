// =============================================================================
// FIREBASE BACKEND ADAPTER (V18.0 - Full Business Logic + Hardened Security)
// =============================================================================
// Implements the full backend specification from Appscript_Backend.gs on
// Cloud Firestore + Firebase Auth + WebCrypto End-to-End Encryption:
//   Phase 1: Real Firebase Auth, UID->Role rules, AES-256-GCM confidential vault
//   Phase 2: Roles, Multi-level Nazim hierarchy, Region/Division logic,
//            Dashboard analytics, Templates, Schedules, Digests, Export,
//            Email Change Requests, Archiving, Backups, Self-Test & Repair
// =============================================================================

(function () {
  'use strict';

  const TM_VERSION = '18.0.0 (Firebase)';
  const TM_DEFAULTS = {
    APP_NAME: 'Task Management',
    TIMEZONE: 'Asia/Kolkata',
    DAILY_RUN_HOUR: 9,
    SESSION_DAYS: 30,
    MIN_PASSWORD_LENGTH: 8,
    FORCE_PASSWORD_CHANGE: 'N',
    ESCALATION_ENABLED: 'Y',
    MAX_LOGIN_ATTEMPTS: 5,
    LOCKOUT_MINUTES: 15,
    ARCHIVE_AFTER_DAYS: 60,
    MAX_URGENT_TASKS: 3,
    MAX_HIGH_TASKS: 5,
    MAX_NORMAL_TASKS: 25,
    MAX_LOW_TASKS: 20,
    EMAIL_GREETING: 'Salam,',
    EMAIL_SIGN_OFF: 'Jazakallahu Khaira!'
  };

  const TM_STATUSES = ['Pending', 'In Progress', 'Completed'];
  const TM_PRIORITIES = ['Urgent', 'High', 'Normal', 'Low'];
  const TM_PRIORITY_RANK = { Urgent: 0, High: 1, Normal: 2, Low: 3 };
  const TM_APP_ROLES = ['User', 'Division Admin', 'State Admin', 'Region Admin'];
  const TM_INDIA_STATES = [
    'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar',
    'Chandigarh', 'Chhattisgarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa',
    'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka',
    'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
    'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim',
    'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'
  ];
  const PAGE_SIZE = 50;
  const TM_TPL_ALL = '*';

  let fbApp = null;
  let db = null;
  let fbAuth = null;
  let isConfigured = false;
  let authReadyPromise = null;

  let _MEMO = {};
  let _TASK_CACHE = {};
  const TASK_CACHE_TTL_MS = 5 * 60 * 1000;
  const TASK_SYNC_COOLDOWN_MS = 60 * 1000;
  const SYNC_OVERLAP_MS = 2 * 60 * 1000;
  const FULL_RECONCILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
  const RECENT_COMPLETED_DAYS = 30;
  const DIR_LOCAL_TTL_MS = 5 * 60 * 1000;
  const CACHE_IDB_NAME = 'tm_cache_v1';
  const CACHE_IDB_STORE = 'kv';
  const _CREATE_DEDUP = {};

  function openCacheDb_() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open(CACHE_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(CACHE_IDB_STORE)) d.createObjectStore(CACHE_IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB error'));
    });
  }

  async function idbCacheGet_(key) {
    try {
      const d = await openCacheDb_();
      return await new Promise(resolve => {
        const tx = d.transaction(CACHE_IDB_STORE, 'readonly');
        const req = tx.objectStore(CACHE_IDB_STORE).get(key);
        req.onsuccess = () => { d.close(); resolve(req.result || null); };
        req.onerror = () => { d.close(); resolve(null); };
      });
    } catch (e) {
      return null;
    }
  }

  async function idbCachePut_(key, val) {
    try {
      const d = await openCacheDb_();
      await new Promise(resolve => {
        const tx = d.transaction(CACHE_IDB_STORE, 'readwrite');
        tx.objectStore(CACHE_IDB_STORE).put(val, key);
        tx.oncomplete = () => { d.close(); resolve(); };
        tx.onerror = () => { d.close(); resolve(); };
      });
    } catch (e) { /* Ignore storage quota / private mode issues */ }
  }

  async function idbCacheDelete_(key) {
    try {
      const d = await openCacheDb_();
      await new Promise(resolve => {
        const tx = d.transaction(CACHE_IDB_STORE, 'readwrite');
        tx.objectStore(CACHE_IDB_STORE).delete(key);
        tx.oncomplete = () => { d.close(); resolve(); };
        tx.onerror = () => { d.close(); resolve(); };
      });
    } catch (e) { /* Ignore */ }
  }

  async function idbCacheClearAll_() {
    try {
      const d = await openCacheDb_();
      await new Promise(resolve => {
        const tx = d.transaction(CACHE_IDB_STORE, 'readwrite');
        tx.objectStore(CACHE_IDB_STORE).clear();
        tx.oncomplete = () => { d.close(); resolve(); };
        tx.onerror = () => { d.close(); resolve(); };
      });
    } catch (e) { /* Ignore */ }
  }

  function tmSerializeVal_(v) {
    if (v == null) return v;
    if (v instanceof Date) return { __tmMs: v.getTime() };
    if (typeof v.toDate === 'function') {
      const d = v.toDate();
      return d && !isNaN(d.getTime()) ? { __tmMs: d.getTime() } : null;
    }
    if (Array.isArray(v)) return v.map(tmSerializeVal_);
    if (typeof v === 'object') {
      const out = {};
      Object.keys(v).forEach(k => { out[k] = tmSerializeVal_(v[k]); });
      return out;
    }
    return v;
  }

  function tmDeserializeVal_(v) {
    if (v == null) return v;
    if (Array.isArray(v)) return v.map(tmDeserializeVal_);
    if (typeof v === 'object') {
      if (Object.prototype.hasOwnProperty.call(v, '__tmMs') && Object.keys(v).length === 1) {
        return new Date(Number(v.__tmMs));
      }
      const out = {};
      Object.keys(v).forEach(k => { out[k] = tmDeserializeVal_(v[k]); });
      return out;
    }
    return v;
  }

  function tmServerTs_() {
    return (typeof firebase !== 'undefined' && firebase.firestore && firebase.firestore.FieldValue && firebase.firestore.FieldValue.serverTimestamp)
      ? firebase.firestore.FieldValue.serverTimestamp()
      : new Date();
  }

  function tmPersistTaskEntry_(key, entry) {
    if (!entry || !entry.tasksById) return;
    const payload = {
      scope: entry.scope,
      code: entry.code,
      lastSyncMs: entry.lastSyncMs || Date.now(),
      lastFullActiveMs: entry.lastFullActiveMs || entry.lastSyncMs || Date.now(),
      hasFullActive: !!entry.hasFullActive,
      fetchedAtMs: entry.fetchedAt ? entry.fetchedAt.getTime() : Date.now(),
      tasksById: tmSerializeVal_(entry.tasksById)
    };
    idbCachePut_('tasks:' + key, payload);
  }

  function memoGet(key, fn) {
    if (!Object.prototype.hasOwnProperty.call(_MEMO, key)) _MEMO[key] = fn();
    return _MEMO[key];
  }
  function clearTaskCache_() { _TASK_CACHE = {}; }
  function memoClear(opt) {
    _MEMO = {};
    clearTaskCache_();
    if (opt && opt.clearDirIdb) idbCacheDelete_('dir_v1');
  }

  function upsertTaskInCache_(rawTask) {
    if (!rawTask) return;
    const id = String(rawTask.TaskID || rawTask.id || '');
    if (!id) return;
    const normalized = Object.assign({ id }, rawTask, { TaskID: id });
    Object.keys(_TASK_CACHE).forEach(key => {
      const entry = _TASK_CACHE[key];
      if (!entry || !Array.isArray(entry.tasks)) return;
      const idx = entry.tasks.findIndex(x => String(x.TaskID || x.id) === id);
      let changed = false;
      if (entry.scope === 'mine') {
        const isMine = String(normalized.AssignedTo || '') === entry.code;
        if (idx >= 0) {
          if (isMine) entry.tasks[idx] = normalized;
          else entry.tasks.splice(idx, 1);
          changed = true;
        } else if (isMine) {
          entry.tasks.unshift(normalized);
          changed = true;
        }
        if (entry.tasksById) {
          if (isMine) entry.tasksById[id] = normalized;
          else delete entry.tasksById[id];
        }
      } else if (entry.scope === 'team') {
        const visible = entry.access ? tmCanSee_(entry.access, normalized) : true;
        if (idx >= 0) {
          if (visible) entry.tasks[idx] = normalized;
          else entry.tasks.splice(idx, 1);
          changed = true;
        } else if (visible) {
          entry.tasks.unshift(normalized);
          changed = true;
        }
        if (entry.tasksById) {
          if (visible) entry.tasksById[id] = normalized;
          else delete entry.tasksById[id];
        }
      }
      if (changed && entry.tasksById) tmPersistTaskEntry_(key, entry);
    });
  }

  function removeTasksFromCache_(taskIds) {
    const idSet = new Set((Array.isArray(taskIds) ? taskIds : []).map(x => String(x || '')).filter(Boolean));
    if (!idSet.size) return;
    Object.keys(_TASK_CACHE).forEach(key => {
      const entry = _TASK_CACHE[key];
      if (!entry || !Array.isArray(entry.tasks)) return;
      const before = entry.tasks.length;
      entry.tasks = entry.tasks.filter(x => !idSet.has(String(x.TaskID || x.id)));
      if (entry.tasksById) idSet.forEach(id => { delete entry.tasksById[id]; });
      if (entry.olderTasks) idSet.forEach(id => { delete entry.olderTasks[id]; });
      if (entry.tasks.length !== before && entry.tasksById) tmPersistTaskEntry_(key, entry);
    });
  }

  function removeTaskFromCache_(taskId) {
    if (taskId) removeTasksFromCache_([taskId]);
  }

  const SV_STORE_KEY = 'tm.sv';
  function tmGetLocalSv_() { try { return typeof localStorage !== 'undefined' ? (localStorage.getItem(SV_STORE_KEY) || '') : ''; } catch (e) { return ''; } }
  function tmSetLocalSv_(v) { try { if (typeof localStorage !== 'undefined' && v) localStorage.setItem(SV_STORE_KEY, String(v)); } catch (e) {} }
  function tmClearLocalSv_() { try { if (typeof localStorage !== 'undefined') localStorage.removeItem(SV_STORE_KEY); } catch (e) {} }

  // ================= Firebase Initialization =================
  function initFirebase() {
    if (fbApp && db && fbAuth) return true;
    const cfg = window.FIREBASE_CONFIG;
    if (!cfg || !cfg.apiKey || cfg.apiKey === 'YOUR_API_KEY' || !cfg.projectId || cfg.projectId === 'YOUR_PROJECT_ID') {
      isConfigured = false;
      return false;
    }
    try {
      fbApp = !firebase.apps.length ? firebase.initializeApp(cfg) : firebase.app();
      const appCheckCfg = window.APP_CHECK_CONFIG || {};
      if (appCheckCfg.recaptchaSiteKey && typeof firebase.appCheck === 'function') {
        const siteKey = String(appCheckCfg.recaptchaSiteKey).trim();
        const provider = appCheckCfg.provider === 'enterprise' && firebase.appCheck.ReCaptchaEnterpriseProvider
          ? new firebase.appCheck.ReCaptchaEnterpriseProvider(siteKey)
          : siteKey;
        firebase.appCheck().activate(provider, true);
      }
      db = firebase.firestore();
      fbAuth = firebase.auth();
      isConfigured = true;
      return true;
    } catch (err) {
      console.error('Firebase initialization error:', err);
      isConfigured = false;
      return false;
    }
  }

  function waitForFirebaseUser_() {
    if (!initFirebase()) return Promise.resolve(null);
    if (fbAuth.currentUser) {
      return Promise.resolve(fbAuth.currentUser.isAnonymous ? null : fbAuth.currentUser);
    }
    if (!authReadyPromise) {
      authReadyPromise = new Promise(resolve => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) { settled = true; resolve(null); }
        }, 3000);
        const unsub = fbAuth.onAuthStateChanged(user => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsub();
          if (user && user.isAnonymous) {
            fbAuth.signOut().catch(() => {});
            resolve(null);
          } else {
            resolve(user || null);
          }
        });
      }).finally(() => { authReadyPromise = null; });
    }
    return authReadyPromise;
  }

  // ================= Small & Crypto Helpers =================
  async function sha256(str) {
    const enc = new TextEncoder();
    const hashBuffer = await window.crypto.subtle.digest('SHA-256', enc.encode(str));
    return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function safeEqual(a, b) {
    a = String(a || ''); b = String(b || '');
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  function tmYes_(v) { return v === true || String(v).toUpperCase() === 'Y'; }
  function tmYN_(v) { return tmYes_(v) ? 'Y' : 'N'; }
  function tmId_(prefix) { return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7); }
  function tmClip_(s, n) { return String(s == null ? '' : s).trim().slice(0, n); }
  function tmIsEmail_(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '')) && String(s).length <= 254; }
  function tmEscape_(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function tmAsDate_(v) {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (v && typeof v.toDate === 'function') return v.toDate();
    if (v === '' || v == null) return null;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }

  function tmDayKey_(d) {
    const date = tmAsDate_(d) || new Date();
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function tmParseDay_(v) {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    const s = String(v || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const p = s.split('-').map(Number);
    const d = new Date(p[0], p[1] - 1, p[2]);
    return (d.getFullYear() === p[0] && d.getMonth() === p[1] - 1 && d.getDate() === p[2]) ? d : null;
  }

  function tmStamp_(v) {
    const d = tmAsDate_(v);
    if (!d) return '';
    return tmDayKey_(d) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function tmIso_(v) {
    const d = tmAsDate_(v);
    return d ? d.toISOString() : '';
  }

  function tmOverdue_(due, status) {
    const d = tmAsDate_(due);
    return !!d && status !== 'Completed' && tmDayKey_(d) < tmDayKey_(new Date());
  }

  function tmSortKey_(t) {
    const done = t.Status === 'Completed' ? '1' : '0';
    const due = t.DueDate ? tmDayKey_(tmAsDate_(t.DueDate)) : '9999-99-99';
    const pr = String(TM_PRIORITY_RANK[tmNormPriority_(t.Priority)] ?? 2);
    return done + due + pr;
  }

  function tmNormPriority_(val) {
    const raw = String(val || '').trim();
    const hit = TM_PRIORITIES.find(x => x.toLowerCase() === raw.toLowerCase());
    return hit || 'Normal';
  }

  function tmPriorityLimits_(cfg) {
    const c = cfg || {};
    const pos = (v, def) => { const n = Number(v); return isFinite(n) && n > 0 ? Math.floor(n) : def; };
    const opt = (v, def) => (v === 0 || v === '0') ? 0 : pos(v, def);
    return {
      Urgent: pos(c.MAX_URGENT_TASKS, TM_DEFAULTS.MAX_URGENT_TASKS),
      High: pos(c.MAX_HIGH_TASKS, TM_DEFAULTS.MAX_HIGH_TASKS),
      Normal: opt(c.MAX_NORMAL_TASKS, TM_DEFAULTS.MAX_NORMAL_TASKS),
      Low: opt(c.MAX_LOW_TASKS, TM_DEFAULTS.MAX_LOW_TASKS)
    };
  }

  async function tmValidatePriorityRules_(user, access, hier, cfg, targetsAddingMap, priority, excludeTaskId) {
    const p = tmNormPriority_(priority);
    const targetCodes = Object.keys(targetsAddingMap || {});
    if (!targetCodes.length) return p;

    if (p === 'Urgent' || p === 'High') {
      for (const target of targetCodes) {
        if (String(target) === String(user.EmpCode)) {
          throw new Error('Urgent and High priority tasks cannot be set on self-assigned tasks. Choose Normal or Low.');
        }
        if (!(access.admin || access.sub.has(String(target)))) {
          throw new Error('Only a Nazim or Administrator can assign Urgent or High priority tasks to employees.');
        }
      }
    }

    const limits = tmPriorityLimits_(cfg);
    const cap = limits[p];
    if (cap > 0) {
      const teamCache = _TASK_CACHE[access.code + ':team'];
      const mineCache = _TASK_CACHE[access.code + ':mine'];
      for (const target of targetCodes) {
        const adding = Number(targetsAddingMap[target]) || 0;
        if (!adding) continue;
        let tasksForTarget = null;
        if (teamCache && (Date.now() - teamCache.ts) < TASK_CACHE_TTL_MS) {
          tasksForTarget = teamCache.tasks.filter(t => String(t.AssignedTo) === String(target));
        } else if (String(target) === String(access.code) && mineCache && (Date.now() - mineCache.ts) < TASK_CACHE_TTL_MS) {
          tasksForTarget = mineCache.tasks;
        } else {
          const snap = await db.collection('tasks')
            .where('AssignedTo', '==', String(target))
            .where('Status', 'in', ['Pending', 'In Progress'])
            .get();
          tasksForTarget = [];
          snap.forEach(d => tasksForTarget.push(Object.assign({ id: d.id }, d.data())));
        }
        const openOfPriority = tasksForTarget.filter(t =>
          String(t.TaskID || t.id) !== String(excludeTaskId || '') &&
          String(t.Status || 'Pending') !== 'Completed' &&
          tmNormPriority_(t.Priority) === p
        ).length;
        if (openOfPriority + adding > cap) {
          const emp = hier.byCode[String(target)] || {};
          const who = emp.EmpName ? `${emp.EmpName} (${target})` : target;
          throw new Error(`${who} has reached the active ${p} priority limit (${openOfPriority}/${cap} open). Complete existing ${p} tasks or choose a lower priority.`);
        }
      }
    }
    return p;
  }

  async function tmRewrapTaskKeys_(task, newAssigneeCode, assignedByCode, actorEmpCode, hier) {
    if (!task || !task.IsConfidential) return null;
    if (!window.CryptoVault || !window.CryptoVault.isUnlocked(actorEmpCode)) {
      throw new Error('Unlock your encryption vault before reassigning a confidential task.');
    }
    const dek = await window.CryptoVault.unwrapDekFromEnvelopes(task.KeyEnvelopes, actorEmpCode);
    if (!dek) throw new Error('Missing encryption key for confidential task ' + (task.TaskID || '') + '.');
    const allowedCodes = await getAllowedKeyCodes_(newAssigneeCode, assignedByCode, hier);
    const jwks = await fetchPublicKeys_(allowedCodes);
    if (!jwks[actorEmpCode] && window.CryptoVault.getPublicJwk && window.CryptoVault.getPublicJwk()) {
      jwks[actorEmpCode] = window.CryptoVault.getPublicJwk();
    }
    const keyEnvelopes = await window.CryptoVault.wrapDekForRecipients(dek, jwks);
    return { AllowedCodes: allowedCodes, KeyEnvelopes: keyEnvelopes };
  }

  function authEmailFor_(empCode, email) {
    const clean = String(email || '').trim().toLowerCase();
    return clean || (String(empCode).toLowerCase() + '@tm.internal');
  }

  function mapAuthError_(err) {
    const code = err && err.code ? err.code : '';
    if (code === 'auth/too-many-requests') return 'Too many failed login attempts. Please wait a few minutes and try again.';
    if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/user-not-found') return 'Invalid Employee Code / Email or password.';
    if (code === 'auth/user-disabled') return 'This account has been disabled. Contact your administrator.';
    if (code === 'auth/weak-password') return 'Password must be at least 6 characters (8+ recommended).';
    if (code === 'auth/email-already-in-use') return 'An account with this email already exists.';
    if (code === 'auth/operation-not-allowed') return 'Email/Password sign-in is not enabled in Firebase Console -> Authentication -> Sign-in method.';
    if (code === 'auth/operation-not-supported-in-this-environment') return 'Firebase Auth cannot run from a local file:// URL. Open your GitHub Pages link or run a local web server.';
    return err && err.message ? err.message : 'Authentication failed.';
  }

  // ================= Config, Audit & Standard Roles =================
  async function tmConfigLive_() {
    if (!initFirebase()) return Object.assign({}, TM_DEFAULTS);
    try {
      const snap = await db.collection('config').doc('app_config').get();
      if (snap.exists) {
        const data = snap.data() || {};
        const cfg = Object.assign({}, TM_DEFAULTS);
        Object.keys(data).forEach(k => {
          if (data[k] !== undefined && data[k] !== null && data[k] !== '') cfg[k] = data[k];
        });
        return cfg;
      }
    } catch (e) { /* use defaults */ }
    return Object.assign({}, TM_DEFAULTS);
  }

  async function tmConfig_() {
    return memoGet('config', async () => {
      const bundle = await tmLoadDirectoryBundle_();
      return (bundle && bundle.config) ? bundle.config : tmConfigLive_();
    });
  }

  async function tmAudit_(empCode, action, target, details) {
    try {
      await db.collection('auditLog').add({
        Timestamp: new Date(),
        EmpCode: String(empCode || ''),
        Action: String(action || ''),
        Target: String(target || ''),
        Details: typeof details === 'string' ? details : JSON.stringify(details || {})
      });
    } catch (e) {
      console.warn('Audit log skipped:', e && e.message ? e.message : e);
    }
  }

  async function tmEnsureSeedLists_() {
    const rolesSnap = await db.collection('roles').get();
    if (rolesSnap.empty) {
      await db.collection('roles').doc('Admin').set({
        Role: 'Admin', ParentRole: '', Level: 1, Chain: 'Admin', IsHeadOffice: true, IsAdmin: true, Active: true
      });
    }

    const cfgRef = db.collection('config').doc('app_config');
    const cfgSnap = await cfgRef.get();
    if (!cfgSnap.exists) {
      await cfgRef.set(Object.assign({}, TM_DEFAULTS, { LAST_BACKUP: 'Never', ARCHIVE_AT: '' }));
    }
  }

  async function syncUserMapping_(uid, empData, roles, overrideAuthEmail) {
    const roleObj = (roles || []).find(x => x.Role === empData.Role && tmYes_(x.Active)) || {};
    const isAdmin = empData.Role === 'Admin' || empData.Role === 'System Admin' || !!roleObj.IsAdmin;
    const isHeadOffice = !!roleObj.IsHeadOffice || isAdmin;
    const contactEmail = String(empData.Email || '').trim();
    const loginEmail = String(overrideAuthEmail || empData.AuthEmail || authEmailFor_(empData.EmpCode, contactEmail)).toLowerCase();

    const batch = db.batch();
    batch.set(db.collection('users').doc(uid), {
      uid,
      EmpCode: empData.EmpCode,
      Email: contactEmail || loginEmail,
      AuthEmail: loginEmail,
      Role: empData.Role || 'Employee',
      AppRole: TM_APP_ROLES.indexOf(empData.AppRole) >= 0 ? empData.AppRole : 'User',
      IsNazim: tmYN_(empData.IsNazim),
      Nazim: empData.Nazim || '',
      Region: empData.Region || '',
      State: empData.State || '',
      Division: empData.Division || '',
      Active: tmYN_(empData.Active),
      IsAdmin: isAdmin,
      IsHeadOffice: isHeadOffice,
      SessionVersion: String(empData.SessionVersion || '1'),
      UpdatedAt: new Date()
    }, { merge: true });

    batch.set(db.collection('authLookup').doc(empData.EmpCode), {
      email: loginEmail,
      migrated: true
    });
    await batch.commit();
  }

  async function createAuthUserAsAdmin_(email, password) {
    const workerName = 'admin-worker-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
    const workerApp = firebase.initializeApp(window.FIREBASE_CONFIG, workerName);
    const workerAuth = workerApp.auth();
    try {
      const cred = await workerAuth.createUserWithEmailAndPassword(email, password);
      const uid = cred.user.uid;
      await workerAuth.signOut();
      return uid;
    } finally {
      await workerApp.delete().catch(() => {});
    }
  }

  function authErr_(code, message) {
    const e = new Error(message);
    e.errCode = code;
    return e;
  }

  // ================= Auth Guard =================
  async function tmAuth_() {
    const fbUser = await waitForFirebaseUser_();
    if (!fbUser) throw authErr_('AUTH_REQUIRED', 'Please sign in again.');

    const userSnap = await db.collection('users').doc(fbUser.uid).get();
    if (!userSnap.exists) throw authErr_('AUTH_REQUIRED', 'Your account profile is missing. Please sign in again.');
    const profile = userSnap.data();
    if (profile.Active !== 'Y') throw authErr_('ACCOUNT_INACTIVE', 'This account is not active. Please contact your administrator.');

    const hier = await tmHierarchy_();
    const emp = hier.byCode[String(profile.EmpCode)];
    if (!emp || emp.Active !== 'Y') throw authErr_('ACCOUNT_INACTIVE', 'This account is not active. Please contact your administrator.');
    const localSv = tmGetLocalSv_();
    const liveSv = String(profile.SessionVersion || '1');
    if (localSv && localSv !== liveSv) {
      await fbAuth.signOut().catch(() => {});
      if (window.CryptoVault) window.CryptoVault.clearSession();
      tmClearLocalSv_();
      throw authErr_('SESSION_EXPIRED', 'You were signed out. Please sign in again.');
    }
    if (!localSv) tmSetLocalSv_(liveSv);

    if (window.CryptoVault) {
      await window.CryptoVault.restoreSession(emp.EmpCode);
    }
    return { user: emp, profile, fbUser };
  }

  // ================= Roles, Hierarchy & Compiled Directory Cache =================
  function tmBuildHierarchyFromMap_(rawByCode) {
    const byCode = {}, children = {};
    Object.keys(rawByCode || {}).forEach(k => {
      const e = rawByCode[k];
      const c = String((e && e.EmpCode) || k || '').trim();
      if (!c) return;
      byCode[c] = {
        EmpCode: c,
        EmpName: String(e.EmpName || '').trim(),
        Nazim: String(e.Nazim || '').trim(),
        Division: String(e.Division || '').trim(),
        State: String(e.State || '').trim(),
        Region: String(e.Region || '').trim(),
        Role: String(e.Role || '').trim(),
        AppRole: tmNormAppRole_(e.AppRole),
        IsNazim: (e.IsNazim !== undefined && e.IsNazim !== '') ? tmYN_(e.IsNazim) : '',
        Email: String(e.Email || '').trim(),
        AuthEmail: String(e.AuthEmail || '').trim(),
        AuthUid: String(e.AuthUid || '').trim(),
        MustChangePassword: tmYN_(e.MustChangePassword),
        Active: tmYN_(e.Active),
        LastLogin: e.LastLogin || null,
        SessionVersion: String(e.SessionVersion || '1')
      };
    });
    const upperMap = {};
    Object.keys(byCode).forEach(c => { upperMap[c.toUpperCase()] = c; });
    Object.keys(byCode).forEach(c => {
      const e = byCode[c];
      const m = e.Nazim ? (byCode[e.Nazim] ? e.Nazim : (upperMap[e.Nazim.toUpperCase()] || '')) : '';
      if (e.Active === 'Y' && m && byCode[m] && m !== c) {
        (children[m] = children[m] || []).push(c);
      }
    });
    Object.keys(byCode).forEach(c => {
      if (!byCode[c].IsNazim) {
        byCode[c].IsNazim = (children[c] && children[c].length) ? 'Y' : 'N';
      }
    });
    return { byCode, children };
  }

  async function tmRolesLive_() {
    if (!initFirebase()) return [];
    const snap = await db.collection('roles').get();
    const roles = [];
    snap.forEach(d => {
      const r = d.data() || {};
      roles.push({
        Role: String(r.Role || d.id || '').trim(),
        ParentRole: String(r.ParentRole || '').trim(),
        Level: Number(r.Level) || 0,
        Chain: String(r.Chain || ''),
        IsHeadOffice: tmYes_(r.IsHeadOffice),
        IsAdmin: tmYes_(r.IsAdmin),
        Active: tmYes_(r.Active)
      });
    });
    return roles.filter(r => r.Role).sort((a, b) => (a.Level || 999) - (b.Level || 999) || a.Role.localeCompare(b.Role));
  }

  async function tmRegionsLive_() {
    if (!initFirebase()) return [];
    const snap = await db.collection('regions').get();
    const list = [];
    snap.forEach(d => {
      const r = d.data() || {};
      const name = String(r.Region || d.id || '').trim();
      if (name) list.push({ id: d.id, Region: name, Country: String(r.Country || 'India'), Active: tmYes_(r.Active) });
    });
    return list.sort((a, b) => a.Region.localeCompare(b.Region));
  }

  async function tmStatesLive_() {
    if (!initFirebase()) return [];
    const snap = await db.collection('states').get();
    const list = [];
    snap.forEach(d => {
      const s = d.data() || {};
      const name = String(s.State || '').trim();
      const region = String(s.Region || '').trim();
      if (name && region) list.push({ id: d.id, State: name, Region: region, Active: tmYes_(s.Active) });
    });
    return list.sort((a, b) => a.Region.localeCompare(b.Region) || a.State.localeCompare(b.State));
  }

  async function tmDivisionsLive_() {
    if (!initFirebase()) return [];
    const snap = await db.collection('divisions').get();
    const list = [];
    snap.forEach(d => {
      const v = d.data() || {};
      const name = String(v.Division || '').trim();
      const state = String(v.State || '').trim();
      const region = String(v.Region || '').trim();
      if (name && state && region) list.push({ id: d.id, Division: name, State: state, Region: region, Active: tmYes_(v.Active) });
    });
    return list.sort((a, b) => a.Region.localeCompare(b.Region) || a.State.localeCompare(b.State) || a.Division.localeCompare(b.Division));
  }

  async function tmHierarchyLive_() {
    if (!initFirebase()) return { byCode: {}, children: {} };
    const snap = await db.collection('employees').get();
    const raw = {};
    snap.forEach(d => {
      const e = d.data() || {};
      const c = String(e.EmpCode || '').trim();
      if (c) raw[c] = e;
    });
    return tmBuildHierarchyFromMap_(raw);
  }

  async function tmRebuildDirectoryDoc_() {
    if (!initFirebase()) return null;
    try {
      const [hier, roles, regions, states, divisions, config] = await Promise.all([
        tmHierarchyLive_(),
        tmRolesLive_(),
        tmRegionsLive_(),
        tmStatesLive_(),
        tmDivisionsLive_(),
        tmConfigLive_()
      ]);
      const compactEmps = {};
      Object.keys(hier.byCode).forEach(c => {
        const e = hier.byCode[c];
        compactEmps[c] = {
          EmpCode: e.EmpCode,
          EmpName: e.EmpName,
          Nazim: e.Nazim,
          Division: e.Division,
          State: e.State,
          Region: e.Region,
          Role: e.Role,
          AppRole: e.AppRole,
          IsNazim: e.IsNazim,
          Email: e.Email,
          MustChangePassword: e.MustChangePassword,
          Active: e.Active,
          SessionVersion: e.SessionVersion
        };
      });
      const version = String(Date.now());
      const docPayload = {
        version,
        updatedAt: new Date(),
        employees: compactEmps,
        roles,
        regions,
        states,
        divisions,
        config
      };
      await db.collection('meta').doc('directory').set(docPayload);
      const bundle = {
        version,
        savedAt: Date.now(),
        source: 'compiled',
        hierarchy: hier,
        roles,
        regions,
        states,
        divisions,
        config
      };
      _MEMO['dirBundle'] = bundle;
      _MEMO['hierarchy'] = hier;
      _MEMO['roles'] = roles;
      _MEMO['regions'] = regions;
      _MEMO['states'] = states;
      _MEMO['divisions'] = divisions;
      _MEMO['config'] = config;
      await idbCachePut_('dir_v1', {
        version,
        savedAt: bundle.savedAt,
        employees: compactEmps,
        roles,
        regions,
        states,
        divisions,
        config
      });
      return bundle;
    } catch (e) {
      console.warn('Directory cache rebuild skipped:', e && e.message ? e.message : e);
      return null;
    }
  }

  async function tmLoadDirectoryBundle_(forceLive) {
    if (!initFirebase()) {
      return { hierarchy: { byCode: {}, children: {} }, roles: [], regions: [], states: [], divisions: [], config: Object.assign({}, TM_DEFAULTS), source: 'none' };
    }
    if (!forceLive && _MEMO['dirBundle']) return _MEMO['dirBundle'];

    if (!forceLive) {
      const idbRec = await idbCacheGet_('dir_v1');
      if (idbRec && idbRec.employees && (Date.now() - (idbRec.savedAt || 0)) < DIR_LOCAL_TTL_MS) {
        const bundle = {
          version: String(idbRec.version || ''),
          savedAt: idbRec.savedAt,
          source: 'indexeddb',
          hierarchy: tmBuildHierarchyFromMap_(idbRec.employees),
          roles: idbRec.roles || [],
          regions: idbRec.regions || [],
          states: idbRec.states || [],
          divisions: idbRec.divisions || [],
          config: Object.assign({}, TM_DEFAULTS, idbRec.config || {})
        };
        _MEMO['dirBundle'] = bundle;
        return bundle;
      }

      try {
        const snap = await db.collection('meta').doc('directory').get();
        if (snap.exists && snap.data() && snap.data().employees) {
          const d = snap.data();
          const bundle = {
            version: String(d.version || ''),
            savedAt: Date.now(),
            source: 'compiled',
            hierarchy: tmBuildHierarchyFromMap_(d.employees),
            roles: d.roles || [],
            regions: d.regions || [],
            states: d.states || [],
            divisions: d.divisions || [],
            config: Object.assign({}, TM_DEFAULTS, d.config || {})
          };
          _MEMO['dirBundle'] = bundle;
          await idbCachePut_('dir_v1', {
            version: bundle.version,
            savedAt: bundle.savedAt,
            employees: d.employees,
            roles: bundle.roles,
            regions: bundle.regions,
            states: bundle.states,
            divisions: bundle.divisions,
            config: bundle.config
          });
          return bundle;
        }
      } catch (e) { /* Fall back to live collection reads */ }
    }

    const [hierarchy, roles, regions, states, divisions, config] = await Promise.all([
      tmHierarchyLive_(),
      tmRolesLive_(),
      tmRegionsLive_(),
      tmStatesLive_(),
      tmDivisionsLive_(),
      tmConfigLive_()
    ]);
    const compactEmps = {};
    Object.keys(hierarchy.byCode).forEach(c => {
      const e = hierarchy.byCode[c];
      compactEmps[c] = {
        EmpCode: e.EmpCode, EmpName: e.EmpName, Nazim: e.Nazim, Division: e.Division,
        State: e.State, Region: e.Region, Role: e.Role, AppRole: e.AppRole, IsNazim: e.IsNazim,
        Email: e.Email, MustChangePassword: e.MustChangePassword, Active: e.Active, SessionVersion: e.SessionVersion
      };
    });
    const bundle = {
      version: String(Date.now()),
      savedAt: Date.now(),
      source: 'live',
      hierarchy,
      roles,
      regions,
      states,
      divisions,
      config
    };
    _MEMO['dirBundle'] = bundle;
    await idbCachePut_('dir_v1', {
      version: bundle.version,
      savedAt: bundle.savedAt,
      employees: compactEmps,
      roles,
      regions,
      states,
      divisions,
      config
    });
    return bundle;
  }

  async function tmRoles_() {
    return memoGet('roles', async () => {
      const bundle = await tmLoadDirectoryBundle_();
      return bundle.roles || [];
    });
  }

  async function tmRegions_() {
    return memoGet('regions', async () => {
      const bundle = await tmLoadDirectoryBundle_();
      return bundle.regions || [];
    });
  }

  async function tmStates_() {
    return memoGet('states', async () => {
      const bundle = await tmLoadDirectoryBundle_();
      return bundle.states || [];
    });
  }

  async function tmDivisions_() {
    return memoGet('divisions', async () => {
      const bundle = await tmLoadDirectoryBundle_();
      return bundle.divisions || [];
    });
  }

  function tmLocDocId_(parts) {
    return parts.map(p => String(p || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x').join('__').slice(0, 120);
  }

  function tmNormAppRole_(val) {
    const raw = String(val || '').trim();
    const hit = TM_APP_ROLES.find(x => x.toLowerCase() === raw.toLowerCase());
    return hit || 'User';
  }

  function tmDeriveAreaRole_(rawView, rawAppRole, region, state, division) {
    const viewStr = rawView === undefined || rawView === null ? '' : String(rawView).trim();
    if (viewStr !== '') {
      if (!tmYes_(viewStr)) return 'User';
      if (division) return 'Division Admin';
      if (state) return 'State Admin';
      if (region) return 'Region Admin';
      return 'User';
    }
    return tmNormAppRole_(rawAppRole);
  }

  function tmEmpInAreaScope_(viewer, targetEmp) {
    if (!viewer || !targetEmp) return false;
    const ar = tmNormAppRole_(viewer.AppRole);
    if (ar === 'Region Admin') return !!viewer.Region && targetEmp.Region === viewer.Region;
    if (ar === 'State Admin') return !!viewer.Region && !!viewer.State && targetEmp.Region === viewer.Region && targetEmp.State === viewer.State;
    if (ar === 'Division Admin') return !!viewer.Region && !!viewer.State && !!viewer.Division && targetEmp.Region === viewer.Region && targetEmp.State === viewer.State && targetEmp.Division === viewer.Division;
    return false;
  }

  function tmTaskInAreaScope_(access, task) {
    if (!access || !task) return false;
    if (access.appRole === 'Region Admin') return !!access.region && String(task.Region || '') === access.region;
    if (access.appRole === 'State Admin') return !!access.region && !!access.state && String(task.Region || '') === access.region && String(task.State || '') === access.state;
    if (access.appRole === 'Division Admin') return !!access.region && !!access.state && !!access.division && String(task.Region || '') === access.region && String(task.State || '') === access.state && String(task.Division || '') === access.division;
    return false;
  }

  async function tmHierarchy_() {
    return memoGet('hierarchy', async () => {
      const bundle = await tmLoadDirectoryBundle_();
      return bundle.hierarchy || { byCode: {}, children: {} };
    });
  }

  function tmSubtreeFrom_(children, code, includeSelf) {
    const seen = {}, todo = [String(code)];
    while (todo.length) {
      const n = todo.pop();
      if (seen[n]) continue;
      seen[n] = true;
      (children[n] || []).forEach(x => todo.push(x));
    }
    if (!includeSelf) delete seen[String(code)];
    return seen;
  }

  function tmFindCycle_(managerMap) {
    const done = {};
    for (const start of Object.keys(managerMap)) {
      const pos = {}, path = [];
      let cur = start;
      while (cur && Object.prototype.hasOwnProperty.call(managerMap, cur) && !done[cur]) {
        if (pos[cur] !== undefined) return path.slice(pos[cur]);
        pos[cur] = path.length;
        path.push(cur);
        cur = String(managerMap[cur] || '');
      }
      path.forEach(x => { done[x] = true; });
    }
    return null;
  }

  async function tmAccess_(user) {
    const roles = await tmRoles_();
    const r = roles.find(x => x.Role === user.Role && x.Active) || {};
    const hier = await tmHierarchy_();
    const admin = user.Role === 'Admin' || user.Role === 'System Admin' || !!r.IsAdmin;
    const headOffice = !!r.IsHeadOffice || admin;
    const appRole = tmNormAppRole_(user.AppRole);
    const areaAdmin = !admin && !headOffice && appRole !== 'User';
    const sub = new Set(Object.keys(tmSubtreeFrom_(hier.children, user.EmpCode, false)));
    const isNazim = tmYN_(user.IsNazim) === 'Y' || sub.size > 0;
    return {
      code: String(user.EmpCode),
      admin,
      headOffice,
      appRole,
      areaAdmin,
      isNazim,
      region: String(user.Region || ''),
      state: String(user.State || ''),
      division: String(user.Division || ''),
      level: Number(r.Level) || 0,
      sub
    };
  }

  function getWatcherCodes_(assignedTo, assignedBy, hier) {
    const set = new Set();
    if (assignedTo) set.add(String(assignedTo));
    if (assignedBy) set.add(String(assignedBy));
    let cur = String(assignedTo || '');
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const emp = hier.byCode[cur];
      if (!emp || !emp.Nazim) break;
      set.add(emp.Nazim);
      cur = emp.Nazim;
    }
    return Array.from(set);
  }

  async function getAllowedKeyCodes_(assignedTo, assignedBy, hier) {
    const codes = new Set(getWatcherCodes_(assignedTo, assignedBy, hier));
    const roles = await tmRoles_();
    const privilegedRoles = new Set(
      roles.filter(r => r.Active && (r.IsAdmin || r.IsHeadOffice)).map(r => r.Role)
    );
    privilegedRoles.add('Admin');
    privilegedRoles.add('System Admin');
    const targetEmp = hier.byCode[String(assignedTo)] || {};
    Object.keys(hier.byCode).forEach(c => {
      const e = hier.byCode[c];
      if (e.Active !== 'Y') return;
      if (privilegedRoles.has(e.Role) || tmEmpInAreaScope_(e, targetEmp)) codes.add(c);
    });
    return Array.from(codes);
  }

  async function fetchPublicKeys_(codes) {
    const map = {};
    const toFetch = [];
    codes.forEach(raw => {
      const c = String(raw);
      const cached = _MEMO['ukey:' + c];
      if (cached) map[c] = cached;
      else toFetch.push(c);
    });
    if (toFetch.length) {
      await Promise.all(toFetch.map(async c => {
        try {
          const snap = await db.collection('userKeys').doc(c).get();
          if (snap.exists && snap.data().publicKeyJwk) {
            const jwk = snap.data().publicKeyJwk;
            _MEMO['ukey:' + c] = jwk;
            map[c] = jwk;
          }
        } catch (e) { /* ignore missing keys */ }
      }));
    }
    return map;
  }

  // Exact permission rules matching Appscript_Backend.gs + Area Admin visibility
  function tmCanSee_(a, t) {
    if (a.admin || a.headOffice) return true;
    const to = String(t.AssignedTo || ''), by = String(t.AssignedBy || '');
    return to === a.code || by === a.code || a.sub.has(to) || tmTaskInAreaScope_(a, t);
  }

  function tmCanUpdate_(a, t) {
    const to = String(t.AssignedTo || '');
    return a.admin || to === a.code || String(t.AssignedBy || '') === a.code || a.sub.has(to);
  }

  function tmCanManage_(a, t) {
    if (a.admin) return true;
    const to = String(t.AssignedTo || '');
    if (to === a.code) return false; // Nazim cannot edit details of tasks assigned to himself
    return a.sub.has(to);
  }

  function tmCanDelete_(a, t) {
    if (a.admin) return true;
    const to = String(t.AssignedTo || '');
    if (to === a.code) return false;
    return a.sub.has(to);
  }

  function tmCanRemind_(a, t) {
    if (t.Status === 'Completed') return false;
    const to = String(t.AssignedTo || '');
    if (to === a.code) return false;
    return a.admin || a.sub.has(to) || String(t.AssignedBy || '') === a.code;
  }

  async function tmCanAssign_(user, targetCode) {
    const hier = await tmHierarchy_();
    const target = hier.byCode[String(targetCode)];
    if (!target || target.Active !== 'Y') return false;
    const a = await tmAccess_(user);
    if (a.admin) return true;
    if (String(targetCode) === a.code) return true;
    return a.sub.has(String(targetCode));
  }

  async function tmValidatePerson_(p, existingByCode, minPwLen) {
    const errs = [];
    const rolesList = await tmRoles_();
    const regionsList = await tmRegions_();
    const statesList = await tmStates_();
    const divisionsList = await tmDivisions_();
    const activeRoles = new Set(rolesList.filter(r => r.Active).map(r => r.Role));
    const activeRegions = new Set(regionsList.filter(r => r.Active).map(r => r.Region));
    const activeStates = statesList.filter(s => s.Active);
    const activeDivisions = divisionsList.filter(d => d.Active);

    const appRole = tmNormAppRole_(p.AppRole);
    const final = {};
    Object.keys(existingByCode).forEach(c => {
      const e = existingByCode[c];
      final[c] = { EmpCode: c, Nazim: e.Nazim || '', Email: e.Email || '', Role: e.Role || '', Region: e.Region || '', Active: e.Active };
    });
    const old = final[p.EmpCode];
    const isNew = !old;
    final[p.EmpCode] = {
      EmpCode: p.EmpCode,
      Nazim: p.Nazim,
      Email: p.Email,
      Role: p.Role,
      Region: p.Region,
      Active: p.Active === undefined ? (old ? old.Active : 'Y') : tmYN_(p.Active)
    };

    if (!p.EmpCode) errs.push('Employee code is required.');
    else if (!old && p.EmpCode !== 'ADMIN' && !/^\d{1,12}$/.test(p.EmpCode)) errs.push('Employee code must be numbers only (e.g. 10001).');
    else if (!/^[A-Za-z0-9._-]{1,30}$/.test(p.EmpCode)) errs.push('Employee code may only use letters, numbers, dot, dash and underscore.');
    if (!p.EmpName) errs.push('Full name is required.');
    if (!activeRoles.has(p.Role)) errs.push(`Role "${p.Role}" does not exist or is switched off.`);
    if (p.AppRole && TM_APP_ROLES.indexOf(appRole) < 0) errs.push(`Area access "${p.AppRole}" is invalid.`);
    if (!activeRegions.has(p.Region)) errs.push(`Region "${p.Region}" does not exist or is switched off.`);

    const statesInRegion = activeStates.filter(s => s.Region === p.Region);
    if (appRole === 'State Admin' || appRole === 'Division Admin') {
      if (!p.State) errs.push(`State is required for ${appRole}.`);
    }
    if (p.State && statesInRegion.length && !statesInRegion.some(s => s.State === p.State)) {
      if (!old || old.State !== p.State) errs.push(`State "${p.State}" does not belong to Region "${p.Region}".`);
    }

    const divsInState = activeDivisions.filter(d => d.Region === p.Region && d.State === p.State);
    if (appRole === 'Division Admin' && !p.Division) {
      errs.push('Division is required for Division Admin.');
    }
    if (p.Division && divsInState.length && !divsInState.some(d => d.Division === p.Division)) {
      if (!old || old.Division !== p.Division) errs.push(`Division "${p.Division}" does not belong to State "${p.State}".`);
    }

    if (!tmIsEmail_(p.Email)) errs.push('Email address is not valid.');
    if (p.Nazim && p.Nazim === p.EmpCode) errs.push('A person cannot be their own manager (Nazim).');
    if (p.Nazim && !final[p.Nazim]) errs.push(`Manager code "${p.Nazim}" was not found.`);
    else if (p.Nazim && final[p.Nazim].IsNazim && final[p.Nazim].IsNazim !== 'Y') errs.push(`"${final[p.Nazim].EmpName || p.Nazim}" is not marked as a Nazim.`);

    const minLen = Number(minPwLen) || 8;
    if (isNew && !p.Password) errs.push('A password is required for a new person.');
    if (p.Password) {
      if (p.Password.length < Math.min(minLen, 6)) errs.push(`Password must be at least ${Math.min(minLen, 6)} characters.`);
      if (p.Password.toLowerCase() === p.EmpCode.toLowerCase()) errs.push('Password cannot be the same as the employee code.');
    }

    const mail = String(p.Email || '').toLowerCase();
    if (mail) {
      const dup = Object.keys(final).find(c => c !== p.EmpCode && String(final[c].Email).toLowerCase() === mail);
      if (dup) errs.push(`Email is already used by employee ${dup}.`);
    }

    const managers = {};
    Object.keys(final).forEach(c => { managers[c] = final[c].Nazim; });
    const cycle = tmFindCycle_(managers);
    if (cycle) errs.push('Reporting line loop: ' + cycle.join(' -> ') + ' -> ' + cycle[0] + '.');

    return errs;
  }

  // ================= Templates Helpers =================
  function tmParseDesignations_(raw) {
    if (Array.isArray(raw)) {
      const list = raw.map(x => String(x).trim()).filter(Boolean);
      if (list.indexOf(TM_TPL_ALL) >= 0) return { all: true, roles: [] };
      return { all: false, roles: Array.from(new Set(list)) };
    }
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return { all: false, roles: [] };
    if (s === TM_TPL_ALL) return { all: true, roles: [] };
    let list = null;
    try { const j = JSON.parse(s); if (Array.isArray(j)) list = j; } catch (e) { /* ignore */ }
    if (!list) list = s.split(',');
    list = list.map(x => String(x).trim()).filter(Boolean);
    if (list.indexOf(TM_TPL_ALL) >= 0) return { all: true, roles: [] };
    return { all: false, roles: Array.from(new Set(list)) };
  }

  function tmTemplateAllows_(tpl, role) {
    return !!tpl.active && (!!tpl.all || !tpl.roles.length || tpl.roles.indexOf(String(role || '')) >= 0);
  }

  async function tmTemplates_() {
    const snap = await db.collection('taskTemplates').get();
    const list = [];
    snap.forEach(d => {
      const r = d.data() || {};
      const id = String(r.TemplateID || d.id || '').trim();
      const title = String(r.Title || '').trim();
      if (!id || !title) return;
      const dsg = r.All !== undefined
        ? { all: !!r.All, roles: Array.isArray(r.Roles) ? r.Roles : [] }
        : tmParseDesignations_(r.Designations);
      list.push({
        id,
        title,
        description: String(r.Description || ''),
        all: dsg.all,
        roles: dsg.roles,
        active: tmYes_(r.Active),
        updated: tmStamp_(r.UpdatedAt)
      });
    });
    return list.sort((a, b) => a.title.localeCompare(b.title));
  }

  // ================= Task Shaping & Decryption =================
  async function tmShapeTask_(t, a, byCode) {
    const over = tmOverdue_(t.DueDate, t.Status);
    const assignedTo = byCode[String(t.AssignedTo)] || {};
    const selfAssigned = String(t.AssignedBy) === String(t.AssignedTo);
    const byName = (byCode[String(t.AssignedBy)] || {}).EmpName || String(t.AssignedBy);
    const toName = (byCode[String(t.AssignedTo)] || {}).EmpName || String(t.AssignedTo);

    let title = String(t.Title || '');
    let description = String(t.Description || '');
    let decryptLocked = false;

    if (t.IsConfidential) {
      if (window.CryptoVault && window.CryptoVault.isUnlocked(a.code) && t.KeyEnvelopes) {
        try {
          const dek = await window.CryptoVault.unwrapDekFromEnvelopes(t.KeyEnvelopes, a.code);
          if (dek) {
            if (t.TitleEnc) title = await window.CryptoVault.decryptText(dek, t.TitleEnc);
            if (t.DescriptionEnc) description = await window.CryptoVault.decryptText(dek, t.DescriptionEnc);
          } else {
            decryptLocked = true;
          }
        } catch (e) {
          decryptLocked = true;
        }
      } else {
        decryptLocked = true;
      }
    }

    const receivedAt = tmStamp_(t.ReceivedAt);
    const status = String(t.Status || 'Pending');
    const needsAck = !selfAssigned && String(t.AssignedTo) === a.code && status === 'Pending' && !t.ReceivedAt;

    return {
      TaskID: String(t.TaskID),
      Title: title,
      Description: description,
      IsConfidential: !!t.IsConfidential,
      DecryptLocked: decryptLocked,
      AssignedBy: String(t.AssignedBy),
      AssignedByName: byName,
      AssignedTo: String(t.AssignedTo),
      AssignedToName: toName,
      SelfAssigned: selfAssigned,
      GivenByNazim: !selfAssigned && String(assignedTo.Nazim || '') === String(t.AssignedBy),
      Region: String(t.Region || ''),
      State: String(t.State || assignedTo.State || ''),
      Division: String(t.Division || ''),
      Due: t.DueDate ? tmDayKey_(tmAsDate_(t.DueDate)) : '',
      Priority: tmNormPriority_(t.Priority),
      Status: status,
      Overdue: over,
      Created: tmStamp_(t.CreatedAt),
      Updated: tmStamp_(t.UpdatedAt),
      ReceivedAt: receivedAt,
      NeedsAck: needsAck,
      Completed: tmStamp_(t.CompletedAt),
      ReopenCount: Number(t.ReopenCount) || 0,
      Reminders: Number(t.ReminderCount) || 0,
      LastReminder: tmStamp_(t.LastReminderAt),
      CanUpdate: tmCanUpdate_(a, t),
      CanManage: tmCanManage_(a, t),
      CanDelete: tmCanDelete_(a, t),
      CanRemind: tmCanRemind_(a, t),
      Mine: String(t.AssignedTo) === a.code
    };
  }

  // ================= Task Fetching Helper (IndexedDB + Delta Sync + Open/Completed Split) =================
  function tmIsIndexError_(err) {
    if (!err) return false;
    const code = String(err.code || '').toLowerCase();
    const msg = String(err.message || '');
    return code === 'failed-precondition' || /requires an index|index/i.test(msg);
  }

  async function tmRunQueryWithFallback_(primaryFn, fallbackFn) {
    try {
      return await primaryFn();
    } catch (err) {
      if (fallbackFn && tmIsIndexError_(err)) {
        console.warn('Firestore composite index pending; using fallback query:', err && err.message ? err.message : err);
        return await fallbackFn();
      }
      throw err;
    }
  }

  function tmScopeDescriptors_(access, scope) {
    if (scope === 'mine') {
      return [{
        key: 'mine',
        isArr: false,
        applyBase: ref => ref.where('AssignedTo', '==', access.code)
      }];
    }
    if (access.admin || access.headOffice) {
      return [{
        key: 'all',
        isArr: false,
        applyBase: ref => ref
      }];
    }
    const list = [
      { key: 'watcher', isArr: true, applyBase: ref => ref.where('WatcherCodes', 'array-contains', access.code) },
      { key: 'assignedTo', isArr: false, applyBase: ref => ref.where('AssignedTo', '==', access.code) },
      { key: 'assignedBy', isArr: false, applyBase: ref => ref.where('AssignedBy', '==', access.code) }
    ];
    if (access.appRole === 'Region Admin' && access.region) {
      list.push({ key: 'region', isArr: false, applyBase: ref => ref.where('Region', '==', access.region) });
    } else if (access.appRole === 'State Admin' && access.region && access.state) {
      list.push({ key: 'state', isArr: false, applyBase: ref => ref.where('Region', '==', access.region).where('State', '==', access.state) });
    } else if (access.appRole === 'Division Admin' && access.region && access.state && access.division) {
      list.push({ key: 'division', isArr: false, applyBase: ref => ref.where('Region', '==', access.region).where('State', '==', access.state).where('Division', '==', access.division) });
    }
    return list;
  }

  function tmMaxUpdatedMs_(tasks) {
    let maxMs = 0;
    (tasks || []).forEach(t => {
      const d = tmAsDate_(t.UpdatedAt) || tmAsDate_(t.CreatedAt);
      if (d && d.getTime() > maxMs) maxMs = d.getTime();
    });
    return maxMs || Date.now();
  }

  async function tmFetchActiveSet_(access, scope) {
    const cutoff30d = new Date(Date.now() - RECENT_COMPLETED_DAYS * 86400000);
    const descs = tmScopeDescriptors_(access, scope);
    const tasksCol = db.collection('tasks');
    const taskMap = {};

    const snaps = await Promise.all(descs.map(async desc => {
      const runOpen = async () => {
        if (desc.isArr) {
          // Firestore cannot combine array-contains with 'in' / '!=', so query Pending + In Progress cleanly
          return Promise.all([
            tmRunQueryWithFallback_(
              () => desc.applyBase(tasksCol).where('Status', '==', 'Pending').get(),
              () => desc.applyBase(tasksCol).get()
            ),
            tmRunQueryWithFallback_(
              () => desc.applyBase(tasksCol).where('Status', '==', 'In Progress').get(),
              () => Promise.resolve({ forEach: () => {} })
            )
          ]);
        }
        return [await tmRunQueryWithFallback_(
          () => desc.applyBase(tasksCol).where('Status', 'in', ['Pending', 'In Progress']).get(),
          () => desc.applyBase(tasksCol).get()
        )];
      };

      const runRecentDone = async () => {
        return tmRunQueryWithFallback_(
          () => desc.applyBase(tasksCol).where('Status', '==', 'Completed').where('CompletedAt', '>=', cutoff30d).get(),
          () => desc.applyBase(tasksCol).where('Status', '==', 'Completed').get()
        );
      };

      const [openSnaps, doneSnap] = await Promise.all([runOpen(), runRecentDone()]);
      return openSnaps.concat([doneSnap]);
    }));

    snaps.forEach(group => group.forEach(s => s.forEach(d => {
      const data = Object.assign({ id: d.id }, d.data());
      if (data.Status === 'Completed') {
        const comp = tmAsDate_(data.CompletedAt) || tmAsDate_(data.UpdatedAt);
        if (comp && comp.getTime() < cutoff30d.getTime()) return;
      }
      taskMap[d.id] = data;
    })));

    return taskMap;
  }

  async function tmFetchDeltaSince_(access, scope, sinceMs) {
    const sinceDate = new Date(Math.max(0, Number(sinceMs || 0) - SYNC_OVERLAP_MS));
    const descs = tmScopeDescriptors_(access, scope);
    const tasksCol = db.collection('tasks');
    const histCol = db.collection('taskHistory');

    const deltaSnaps = await Promise.all(descs.map(desc =>
      tmRunQueryWithFallback_(
        () => desc.applyBase(tasksCol).where('UpdatedAt', '>', sinceDate).get(),
        () => desc.applyBase(tasksCol).get()
      )
    ));

    const delSnapPromise = (access.admin || access.headOffice)
      ? tmRunQueryWithFallback_(
          () => histCol.where('Action', '==', 'TASK_DELETED').where('Timestamp', '>', sinceDate).get(),
          () => histCol.where('Timestamp', '>', sinceDate).get()
        )
      : tmRunQueryWithFallback_(
          () => histCol.where('WatcherCodes', 'array-contains', access.code).where('Action', '==', 'TASK_DELETED').where('Timestamp', '>', sinceDate).get(),
          () => histCol.where('WatcherCodes', 'array-contains', access.code).where('Timestamp', '>', sinceDate).get()
        );

    const delSnap = await delSnapPromise;
    const upserts = [];
    const seenIds = new Set();
    deltaSnaps.forEach(s => s.forEach(d => {
      if (seenIds.has(d.id)) return;
      seenIds.add(d.id);
      upserts.push(Object.assign({ id: d.id }, d.data()));
    }));

    const deletedIds = new Set();
    delSnap.forEach(d => {
      const ev = d.data() || {};
      if (ev.Action === 'TASK_DELETED' && ev.TaskID) deletedIds.add(String(ev.TaskID));
    });

    return { upserts, deletedIds };
  }

  function tmCombineEntryTasks_(entry) {
    const map = Object.assign({}, entry.olderTasks || {}, entry.tasksById || {});
    return Object.values(map);
  }

  async function tmGetVisibleTasks_(access, scope, opt) {
    const sc = scope === 'team' ? 'team' : 'mine';
    const key = access.code + ':' + sc;
    const force = !!(opt && opt.forceRefresh);
    const fullReconcile = !!(opt && opt.fullReconcile);
    const nowMs = Date.now();

    let entry = _TASK_CACHE[key];
    if (!entry) {
      const idbRec = await idbCacheGet_('tasks:' + key);
      if (idbRec && idbRec.tasksById) {
        const tasksById = tmDeserializeVal_(idbRec.tasksById);
        entry = {
          ts: 0,
          lastCheckedMs: 0,
          lastSyncMs: Number(idbRec.lastSyncMs) || 0,
          lastFullActiveMs: Number(idbRec.lastFullActiveMs) || 0,
          hasFullActive: !!idbRec.hasFullActive,
          fetchedAt: new Date(Number(idbRec.fetchedAtMs) || nowMs),
          tasksById,
          olderTasks: {},
          tasks: Object.values(tasksById),
          scope: sc,
          code: access.code,
          access
        };
        _TASK_CACHE[key] = entry;
      }
    }

    if (!force && !fullReconcile && entry && entry.hasFullActive && (nowMs - (entry.lastCheckedMs || 0)) < TASK_SYNC_COOLDOWN_MS) {
      return { tasks: entry.tasks, fromCache: true, syncMode: 'cache', fetchedAt: entry.fetchedAt };
    }

    let syncMode = 'active';
    let tasksById;
    let lastSyncMs;
    let lastFullActiveMs;

    if (!fullReconcile && entry && entry.hasFullActive && entry.lastSyncMs && (nowMs - (entry.lastFullActiveMs || 0)) < FULL_RECONCILE_MAX_AGE_MS) {
      const delta = await tmFetchDeltaSince_(access, sc, entry.lastSyncMs);
      tasksById = Object.assign({}, entry.tasksById);
      delta.deletedIds.forEach(id => {
        delete tasksById[id];
        if (entry.olderTasks) delete entry.olderTasks[id];
      });
      delta.upserts.forEach(t => {
        const id = String(t.TaskID || t.id);
        const visible = sc === 'mine' ? String(t.AssignedTo) === access.code : tmCanSee_(access, t);
        if (visible) tasksById[id] = t;
        else delete tasksById[id];
      });
      lastSyncMs = Math.max(entry.lastSyncMs, tmMaxUpdatedMs_(delta.upserts), nowMs - 1000);
      lastFullActiveMs = entry.lastFullActiveMs;
      syncMode = 'delta';
    } else {
      tasksById = await tmFetchActiveSet_(access, sc);
      lastSyncMs = Math.max(tmMaxUpdatedMs_(Object.values(tasksById)), nowMs - 1000);
      lastFullActiveMs = nowMs;
      syncMode = 'active';
    }

    const fetchedAt = new Date(nowMs);
    const nextEntry = {
      ts: nowMs,
      lastCheckedMs: nowMs,
      lastSyncMs,
      lastFullActiveMs,
      hasFullActive: true,
      fetchedAt,
      tasksById,
      olderTasks: (entry && entry.olderTasks) || {},
      tasks: [],
      scope: sc,
      code: access.code,
      access
    };
    nextEntry.tasks = tmCombineEntryTasks_(nextEntry);
    _TASK_CACHE[key] = nextEntry;
    tmPersistTaskEntry_(key, nextEntry);

    // Team fetch already includes tasks assigned to the caller, so prime 'mine' cache at 0 extra reads.
    if (sc === 'team') {
      const mineById = {};
      Object.keys(tasksById).forEach(id => {
        if (String(tasksById[id].AssignedTo) === access.code) mineById[id] = tasksById[id];
      });
      const prevMine = _TASK_CACHE[access.code + ':mine'];
      const mineEntry = {
        ts: nowMs,
        lastCheckedMs: nowMs,
        lastSyncMs,
        lastFullActiveMs,
        hasFullActive: true,
        fetchedAt,
        tasksById: mineById,
        olderTasks: (prevMine && prevMine.olderTasks) || {},
        tasks: [],
        scope: 'mine',
        code: access.code,
        access
      };
      mineEntry.tasks = tmCombineEntryTasks_(mineEntry);
      _TASK_CACHE[access.code + ':mine'] = mineEntry;
      tmPersistTaskEntry_(access.code + ':mine', mineEntry);
    }

    return { tasks: nextEntry.tasks, fromCache: false, syncMode, fetchedAt };
  }

  async function tmFetchVisibleTasks_(access, scope, opt) {
    const res = await tmGetVisibleTasks_(access, scope, opt);
    return res.tasks;
  }

  // ================= Secure Email & Digest Engine =================
  async function tmSendEmail_(to, subject, htmlBody, textBody) {
    const cfg = window.EMAIL_CONFIG || {};
    if (!cfg.appsScriptRelayUrl || !fbAuth || !fbAuth.currentUser) {
      return { ok: false, error: 'Email relay not configured or user not signed in.' };
    }
    try {
      const idToken = await fbAuth.currentUser.getIdToken();
      let appCheckToken = '';
      if (typeof firebase.appCheck === 'function' && window.APP_CHECK_CONFIG && window.APP_CHECK_CONFIG.recaptchaSiteKey) {
        try {
          const ac = await firebase.appCheck().getToken(false);
          appCheckToken = (ac && ac.token) ? ac.token : '';
        } catch (ignore) {}
      }
      const res = await fetch(cfg.appsScriptRelayUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          to,
          subject,
          html: htmlBody,
          text: textBody,
          idToken,
          appCheckToken
        })
      });
      const rawText = await res.text().catch(() => '');
      let parsed = null;
      try { parsed = rawText ? JSON.parse(rawText) : null; } catch (ignore) {}
      if (!res.ok) {
        return { ok: false, error: (parsed && parsed.error) || ('Mail relay HTTP ' + res.status) };
      }
      if (parsed && parsed.ok === false) {
        return { ok: false, error: parsed.error || 'Mail relay rejected request.' };
      }
      if (!parsed) {
        return { ok: false, error: 'Mail relay returned non-JSON response (verify Apps Script Access: Anyone & Execute as: Me).' };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : 'Mail relay error' };
    }
  }

  function tmSafeTaskTitleForEmail_(t) {
    return t.IsConfidential ? `[Confidential Task ${t.TaskID}]` : String(t.Title || '');
  }

  function tmMailShell_(cfg, bodyHtml, intro) {
    const app = tmEscape_(cfg.APP_NAME || 'Task Management');
    const greeting = tmEscape_(cfg.EMAIL_GREETING || TM_DEFAULTS.EMAIL_GREETING);
    const signOff = tmEscape_(cfg.EMAIL_SIGN_OFF || TM_DEFAULTS.EMAIL_SIGN_OFF);
    const appUrl = (typeof window !== 'undefined' && window.location && /^https?:/.test(window.location.href))
      ? window.location.href.split('#')[0].split('?')[0] : '';
    const introHtml = intro ? (intro.trim().startsWith('<p') ? intro : '<p>' + tmEscape_(intro) + '</p>') : '';
    return '<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5">' +
      '<p>' + greeting + '</p>' +
      introHtml +
      bodyHtml +
      (appUrl ? '<p><a href="' + tmEscape_(appUrl) + '">Open ' + app + '</a></p>' : '') +
      '<p>' + signOff + '</p></div>';
  }

  function tmDigestContent_(type, tasks, byCode, cfg) {
    const isManagerGrouped = type === 'MANAGER_TASK_DIGEST' || type === 'ESCALATION_DIGEST';
    const dirName = c => (byCode[String(c)] && byCode[String(c)].EmpName) || String(c || '');
    const rows = tasks.map(t => ({
      t,
      over: tmOverdue_(t.DueDate, t.Status),
      due: t.DueDate ? tmDayKey_(tmAsDate_(t.DueDate)) : '9999'
    })).sort((a, b) => isManagerGrouped
      ? dirName(a.t.AssignedTo).localeCompare(dirName(b.t.AssignedTo)) || (Number(b.over) - Number(a.over)) || a.due.localeCompare(b.due)
      : (Number(b.over) - Number(a.over)) || a.due.localeCompare(b.due));

    const title = type === 'ESCALATION_DIGEST'
      ? 'Overdue tasks in your team'
      : type === 'MANAGER_TASK_DIGEST'
        ? 'Pending tasks in your team'
        : type === 'TASK_ASSIGNMENT'
          ? (tasks.length > 1 ? tasks.length + ' new tasks assigned' : 'A new task has been assigned to you')
          : 'Your pending tasks';

    const thead = '<tr><th align="left" style="padding:8px;border-bottom:2px solid #a0a6ab">Task</th><th align="left" style="padding:8px;border-bottom:2px solid #a0a6ab">Status</th><th align="left" style="padding:8px;border-bottom:2px solid #a0a6ab">Due</th></tr>';
    const greeting = cfg.EMAIL_GREETING || TM_DEFAULTS.EMAIL_GREETING;
    const signOff = cfg.EMAIL_SIGN_OFF || TM_DEFAULTS.EMAIL_SIGN_OFF;

    if (isManagerGrouped) {
      const grouped = {};
      rows.forEach(x => { const c = String(x.t.AssignedTo); (grouped[c] = grouped[c] || []).push(x); });
      const people = Object.keys(grouped).map(code => {
        const e = byCode[code] || {};
        return { code, name: String(e.EmpName || code), email: String(e.Email || ''), tasks: grouped[code] };
      }).sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));

      let bodyRows = '', textRows = '';
      for (const person of people) {
        bodyRows += '<tr><td colspan="3" style="padding:14px 8px 6px;border-bottom:1px solid #a0a6ab"><b>' +
          tmEscape_(person.name) + '</b> &nbsp;' + tmEscape_(person.code) + (person.email ? ' &nbsp;' + tmEscape_(person.email) : '') + '</td></tr>';
        person.tasks.forEach((x, i) => {
          const dueStr = x.due === '9999' ? 'No date' : x.due;
          const dueHtml = x.over ? '<span style="color:#d93025;font-weight:700">' + tmEscape_(dueStr) + ' (Overdue)</span>' : tmEscape_(dueStr);
          const safeTitle = tmSafeTaskTitleForEmail_(x.t);
          bodyRows += '<tr><td style="padding:6px 8px">' + (i + 1) + '. ' + tmEscape_(safeTitle) + '</td><td style="padding:6px 8px">' + tmEscape_(x.t.Status) + '</td><td style="padding:6px 8px">' + dueHtml + '</td></tr>';
        });
        textRows += `${person.name} (${person.code}): ` + person.tasks.map((x, i) => `${i + 1}. ${tmSafeTaskTitleForEmail_(x.t)} [${x.t.Status}]`).join('; ') + '\n';
      }
      const intro = type === 'ESCALATION_DIGEST'
        ? 'Here is an update on overdue work assigned to your team.'
        : 'Here are the open tasks in your team, grouped by employee.';
      const table = '<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">' + thead + bodyRows + '</table>';
      return {
        title,
        text: `${greeting}\n\n${title}\n\n${intro}\n\n${textRows}\n${signOff}`,
        html: tmMailShell_(cfg, table, intro)
      };
    }

    let bodyRows = '', textRows = '';
    rows.forEach((x, i) => {
      const dueStr = x.due === '9999' ? 'No date' : x.due;
      const dueHtml = x.over ? '<span style="color:#d93025;font-weight:700">' + tmEscape_(dueStr) + ' (Overdue)</span>' : tmEscape_(dueStr);
      const safeTitle = tmSafeTaskTitleForEmail_(x.t);
      bodyRows += '<tr><td style="padding:6px 8px 0"><b>' + (i + 1) + '. ' + tmEscape_(safeTitle) + '</b></td><td style="padding:6px 8px 0">' + tmEscape_(x.t.Status) + '</td><td style="padding:6px 8px 0">' + dueHtml + '</td></tr>';
      if (!x.t.IsConfidential && x.t.Description) {
        bodyRows += '<tr><td colspan="3" style="padding:0 8px 8px 26px;opacity:.75">' + tmEscape_(x.t.Description).replace(/\n/g, '<br>') + '</td></tr>';
      }
      textRows += `${i + 1}. ${x.over ? 'OVERDUE: ' : ''}${safeTitle} — ${x.t.Status} — due ${dueStr}\n`;
    });
    const intro = type === 'TASK_ASSIGNMENT'
      ? (tasks.length > 1 ? tasks.length + ' new tasks have been assigned to you. Review the details below.' : 'A new task has been assigned to you. Review the details below.')
      : 'Here is your current list of open work.';
    const table = '<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">' + thead + bodyRows + '</table>';
    return {
      title,
      text: `${greeting}\n\n${title}\n\n${intro}\n\n${textRows}\n${signOff}`,
      html: tmMailShell_(cfg, table, intro)
    };
  }

  async function tmBumpReminders_(taskIds) {
    const ids = Array.from(new Set([].concat(taskIds).join(',').split(',').filter(Boolean)));
    if (!ids.length) return;
    const now = new Date();
    const srvTs = tmServerTs_();
    await Promise.all(ids.map(async id => {
      try {
        await db.collection('tasks').doc(id).update({
          LastReminderAt: now,
          UpdatedAt: srvTs,
          ReminderCount: firebase.firestore.FieldValue.increment(1)
        });
      } catch (e) { /* ignore deleted tasks */ }
    }));
  }

  async function tmLogAndSendMail_(type, taskIds, toEmp, subject, html, text) {
    const now = new Date();
    if (!toEmp || !tmIsEmail_(toEmp.Email)) {
      return { ok: false, queued: false, error: 'Recipient has no valid email address.' };
    }
    const res = await tmSendEmail_(toEmp.Email, subject, html, text);
    const result = res.ok ? 'SENT' : 'FAILED';
    await db.collection('mailLog').add({
      Timestamp: now,
      DayKey: tmDayKey_(now),
      Type: type,
      ToEmpCode: toEmp.EmpCode || '',
      ToEmail: toEmp.Email,
      Subject: subject,
      RecipientCount: 1,
      Result: result,
      Error: res.error || ''
    }).catch(() => {});

    if (res.ok) {
      if (type !== 'REOPEN_NOTICE' && taskIds && taskIds.length) {
        await tmBumpReminders_(taskIds);
      }
      return { ok: true, sent: true, queued: false };
    }

    await db.collection('mailQueue').add({
      QueueID: tmId_('MAIL'),
      Type: type,
      TaskID: [].concat(taskIds || []).join(','),
      ToEmpCode: toEmp.EmpCode || '',
      ToEmail: toEmp.Email,
      Subject: subject,
      BodyHtml: html,
      BodyText: text,
      CreatedAt: now,
      Status: 'QUEUED',
      Attempts: 1,
      LastError: res.error || 'Relay unavailable'
    }).catch(() => {});
    return { ok: false, queued: true, error: res.error };
  }

  async function tmMailReopen_(task, toEmp, actor, remark, byCode) {
    const cfg = await tmConfig_();
    const safeTitle = tmSafeTaskTitleForEmail_(task);
    const title = 'Task reopened: ' + safeTitle;
    const actorName = actor.EmpName || (byCode[actor.EmpCode] && byCode[actor.EmpCode].EmpName) || actor.EmpCode;
    const text = `${cfg.EMAIL_GREETING}\n\nA task has been reopened.\n\nTask: ${safeTitle}\nCurrent status: ${task.Status}\nReopened by: ${actorName}\nReason: ${remark}\n\n${cfg.EMAIL_SIGN_OFF}`;
    const table = '<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">' +
      `<tr><td style="padding:8px;border-bottom:1px solid #a0a6ab;width:30%"><b>Task</b></td><td style="padding:8px;border-bottom:1px solid #a0a6ab">${tmEscape_(safeTitle)}</td></tr>` +
      `<tr><td style="padding:8px;border-bottom:1px solid #a0a6ab;width:30%"><b>Current status</b></td><td style="padding:8px;border-bottom:1px solid #a0a6ab">${tmEscape_(task.Status)}</td></tr>` +
      `<tr><td style="padding:8px;border-bottom:1px solid #a0a6ab;width:30%"><b>Reopened by</b></td><td style="padding:8px;border-bottom:1px solid #a0a6ab">${tmEscape_(actorName)}</td></tr>` +
      `<tr><td style="padding:8px;border-bottom:1px solid #a0a6ab;width:30%"><b>Reason</b></td><td style="padding:8px;border-bottom:1px solid #a0a6ab"><span style="white-space:pre-wrap">${tmEscape_(remark)}</span></td></tr>` +
      '</table>';
    return tmLogAndSendMail_('REOPEN_NOTICE', [task.TaskID], toEmp, title, tmMailShell_(cfg, table, 'A task has been reopened. Please review the reason and continue work on it.'), text);
  }

  async function tmMailStatusSummary_() {
    const today = tmDayKey_(new Date());
    let sentToday = 0, scheduledSent = 0, manualSent = 0, failedToday = 0;
    try {
      const logSnap = await db.collection('mailLog').where('DayKey', '==', today).get();
      logSnap.forEach(d => {
        const x = d.data();
        if (x.Result === 'SENT') {
          const n = Number(x.RecipientCount) || 1;
          sentToday += n;
          if (['ASSIGNMENT', 'REOPEN_NOTICE', 'USER_TASK_DIGEST', 'MANAGER_TASK_DIGEST', 'EMPLOYEE_TASK_DIGEST'].indexOf(String(x.Type)) >= 0) {
            manualSent += n;
          } else {
            scheduledSent += n;
          }
        } else {
          failedToday++;
        }
      });
    } catch (e) { /* ignore */ }

    let queued = 0, quotaBlocked = 0;
    try {
      const qSnap = await db.collection('mailQueue').get();
      qSnap.forEach(d => {
        const x = d.data();
        if (x.Status === 'QUEUED') queued++;
        if (x.Status === 'FAILED' && /quota|limit|too many/i.test(String(x.LastError || ''))) quotaBlocked++;
      });
    } catch (e) { /* ignore */ }

    const dailyLimit = 100;
    const remaining = Math.max(0, dailyLimit - sentToday);
    return {
      sentToday,
      remaining,
      queued,
      scheduledSent,
      manualSent,
      failedToday,
      scheduledLeft: remaining,
      quotaBlocked
    };
  }

  // ================= Public API Implementation =================
  const Backend = {
    // 1. Login (Real Firebase Auth + seamless legacy migration + CryptoVault unlock)
    apiLogin: async function (identifier, password) {
      if (!initFirebase()) {
        return { ok: false, error: 'Firebase is not configured yet. Please open firebase-config.js and add your project keys.' };
      }
      const id = String(identifier || '').trim();
      const pw = String(password || '');
      if (!id || !pw) return { ok: false, error: 'Please enter your Employee Code / Email and Password.' };

      if (fbAuth.currentUser && fbAuth.currentUser.isAnonymous) {
        await fbAuth.signOut().catch(() => {});
      }

      const isEmailLogin = id.indexOf('@') >= 0;
      const upperCode = id.toUpperCase();
      let email = isEmailLogin ? id.toLowerCase() : '';
      let migrated = false;

      if (!isEmailLogin) {
        try {
          const lookSnap = await db.collection('authLookup').doc(upperCode).get();
          if (lookSnap.exists) {
            email = String(lookSnap.data().email || '').toLowerCase();
            migrated = !!lookSnap.data().migrated;
          }
        } catch (e) { /* ignore */ }
      }

      let fbUser = null;
      if (email) {
        try {
          const cred = await fbAuth.signInWithEmailAndPassword(email, pw);
          fbUser = cred.user;
        } catch (err) {
          if (err && (err.code === 'auth/operation-not-allowed' || err.code === 'auth/operation-not-supported-in-this-environment' || err.code === 'auth/too-many-requests')) {
            return { ok: false, error: mapAuthError_(err) };
          }
          if (migrated) return { ok: false, error: mapAuthError_(err) };
        }
      }

      if (!fbUser) {
        let legacyDoc = null;
        if (!isEmailLogin) {
          try {
            const snap = await db.collection('employees').doc(upperCode).get();
            if (snap.exists) legacyDoc = snap.data();
          } catch (e) { /* Permission denied means already migrated */ }
        }

        if (legacyDoc && !legacyDoc.AuthUid) {
          if (!tmYes_(legacyDoc.Active)) {
            return { ok: false, error: 'This account is not active. Please contact your administrator.' };
          }
          const salt = legacyDoc.Salt || '';
          const targetHash = legacyDoc.PasswordHash || '';
          const testHash = await sha256(pw + salt);
          const legacyMatch = (targetHash && safeEqual(targetHash, testHash)) ||
            (legacyDoc.Password != null && safeEqual(legacyDoc.Password, pw));

          if (!legacyMatch) return { ok: false, error: 'Invalid Employee Code / Email or password.' };

          const targetEmail = authEmailFor_(legacyDoc.EmpCode, legacyDoc.Email);
          try {
            const cred = await fbAuth.createUserWithEmailAndPassword(targetEmail, pw);
            fbUser = cred.user;
          } catch (createErr) {
            if (createErr && createErr.code === 'auth/email-already-in-use') {
              try {
                const cred2 = await fbAuth.signInWithEmailAndPassword(targetEmail, pw);
                fbUser = cred2.user;
              } catch (e2) { return { ok: false, error: mapAuthError_(e2) }; }
            } else {
              return { ok: false, error: mapAuthError_(createErr) };
            }
          }

          const seedRole = [{
            Role: legacyDoc.Role || 'Employee',
            IsAdmin: legacyDoc.Role === 'Admin' || legacyDoc.Role === 'System Admin',
            IsHeadOffice: legacyDoc.Role === 'Admin' || legacyDoc.Role === 'System Admin',
            Active: true
          }];
          await syncUserMapping_(fbUser.uid, Object.assign({}, legacyDoc, { Active: tmYN_(legacyDoc.Active) }), seedRole, targetEmail);
          await db.collection('employees').doc(legacyDoc.EmpCode).update({
            AuthUid: fbUser.uid,
            AuthEmail: targetEmail,
            Active: tmYN_(legacyDoc.Active),
            SessionVersion: String(legacyDoc.SessionVersion || '1'),
            PasswordHash: firebase.firestore.FieldValue.delete(),
            Salt: firebase.firestore.FieldValue.delete(),
            Password: firebase.firestore.FieldValue.delete()
          });
          await tmEnsureSeedLists_().catch(() => {});
          memoClear();
          const roles = await tmRoles_().catch(() => seedRole);
          const matchedRole = roles.find(x => x.Role === (legacyDoc.Role || 'Employee') && x.Active);
          if (matchedRole && (!!matchedRole.IsHeadOffice !== seedRole[0].IsHeadOffice || !!matchedRole.IsAdmin !== seedRole[0].IsAdmin)) {
            await syncUserMapping_(fbUser.uid, Object.assign({}, legacyDoc, { Active: tmYN_(legacyDoc.Active) }), roles, targetEmail).catch(() => {});
          }
        } else if ((upperCode === 'ADMIN' || email === 'admin@taskmanagement.local') && pw === 'admin123') {
          let adminExists = false;
          try {
            const checkAdmin = await db.collection('employees').doc('ADMIN').get();
            adminExists = checkAdmin.exists;
          } catch (e) { adminExists = true; }
          if (adminExists) return { ok: false, error: 'Invalid Employee Code / Email or password.' };

          try {
            const cred = await fbAuth.createUserWithEmailAndPassword('admin@taskmanagement.local', pw);
            fbUser = cred.user;
          } catch (createErr) {
            if (createErr && createErr.code === 'auth/email-already-in-use') {
              try {
                const cred2 = await fbAuth.signInWithEmailAndPassword('admin@taskmanagement.local', pw);
                fbUser = cred2.user;
              } catch (e2) { return { ok: false, error: mapAuthError_(e2) }; }
            } else {
              return { ok: false, error: mapAuthError_(createErr) };
            }
          }
          const adminRecord = {
            EmpCode: 'ADMIN',
            EmpName: 'System Administrator',
            Nazim: '',
            Division: 'Head Office',
            Region: 'Mumbai',
            Role: 'Admin',
            Email: 'admin@taskmanagement.local',
            AuthEmail: 'admin@taskmanagement.local',
            AuthUid: fbUser.uid,
            MustChangePassword: 'N',
            Active: 'Y',
            SessionVersion: '1',
            CreatedAt: new Date()
          };
          await db.collection('employees').doc('ADMIN').set(adminRecord);
          await syncUserMapping_(fbUser.uid, adminRecord, [{ Role: 'Admin', IsAdmin: true, IsHeadOffice: true, Active: true }], 'admin@taskmanagement.local');
          await tmEnsureSeedLists_();
        } else if (isEmailLogin) {
          return { ok: false, error: 'Invalid credentials, or if this is your first login after the security update, sign in once with your Employee Code (e.g. ADMIN).' };
        } else {
          return { ok: false, error: 'Invalid Employee Code / Email or password.' };
        }
      }

      const userSnap = await db.collection('users').doc(fbUser.uid).get();
      if (!userSnap.exists || userSnap.data().Active !== 'Y') {
        await fbAuth.signOut().catch(() => {});
        return { ok: false, errCode: 'ACCOUNT_INACTIVE', error: 'This account is not active. Please contact your administrator.' };
      }

      const empCode = userSnap.data().EmpCode;
      if (window.CryptoVault) {
        try { await window.CryptoVault.initForUser(db, empCode, pw); }
        catch (vaultErr) { console.warn('CryptoVault init warning:', vaultErr); }
      }

      await db.collection('employees').doc(empCode).update({ LastLogin: new Date() }).catch(() => {});
      await tmAudit_(empCode, 'LOGIN', '', {});
      tmSetLocalSv_(String(userSnap.data().SessionVersion || '1'));
      memoClear();
      await idbCacheDelete_('dir_v1');
      const token = 'fb:' + fbUser.uid;
      const boot = await Backend.apiBootstrap(token);
      return Object.assign({ ok: true, token }, boot);
    },

    // 2. Bootstrap
    apiBootstrap: async function (token) {
      const { user } = await tmAuth_(token);
      const cfg = await tmConfig_();
      const hier = await tmHierarchy_();
      const me = hier.byCode[String(user.EmpCode)] || user;
      const roles = await tmRoles_();
      const r = roles.find(x => x.Role === me.Role && x.Active) || {};
      const access = await tmAccess_(me);
      const boss = hier.byCode[me.Nazim] || null;
      const isAdmin = me.Role === 'Admin' || me.Role === 'System Admin' || !!r.IsAdmin;
      const isHeadOffice = !!r.IsHeadOffice || isAdmin;
      const isNazim = me.IsNazim === 'Y' || (hier.children[me.EmpCode] || []).length > 0;
      const appRole = tmNormAppRole_(me.AppRole);
      const isAreaAdmin = !isAdmin && !isHeadOffice && appRole !== 'User';

      const out = {
        today: tmDayKey_(new Date()),
        app: { name: cfg.APP_NAME || 'Task Management', version: TM_VERSION, sessionDays: Number(cfg.SESSION_DAYS) || 30, priorityLimits: tmPriorityLimits_(cfg) },
        user: {
          EmpCode: me.EmpCode,
          EmpName: me.EmpName,
          Role: me.Role,
          AppRole: appRole,
          ViewAreaTasks: appRole !== 'User' ? 'Y' : 'N',
          IsNazim: isNazim ? 'Y' : 'N',
          Region: me.Region,
          State: me.State || '',
          Division: me.Division,
          Email: me.Email,
          Nazim: me.Nazim,
          NazimName: boss ? boss.EmpName : '',
          isAdmin,
          isHeadOffice,
          isNazim,
          isAreaAdmin,
          hasTeam: isAdmin || isHeadOffice || isNazim || isAreaAdmin,
          vaultUnlocked: window.CryptoVault ? window.CryptoVault.isUnlocked(me.EmpCode) : false
        },
        mustChangePassword: false
      };

      const codes = (isAdmin || isHeadOffice)
        ? Object.keys(hier.byCode).filter(c => hier.byCode[c].Active === 'Y')
        : Array.from(new Set(
            [access.code]
              .concat(Array.from(access.sub))
              .concat(Object.keys(hier.byCode).filter(c => hier.byCode[c].Active === 'Y' && tmEmpInAreaScope_(me, hier.byCode[c])))
          ));

      const divisions = {}, people = [];
      codes.forEach(c => {
        const e = hier.byCode[c];
        if (!e || e.Active !== 'Y') return;
        if (e.Division) divisions[e.Division] = true;
        const canAssign = isAdmin || c === access.code || access.sub.has(c);
        people.push({ c: e.EmpCode, n: e.EmpName, r: e.Role, ar: e.AppRole || 'User', g: e.Region, s: e.State || '', d: e.Division, a: canAssign ? 1 : 0 });
      });
      people.sort((x, y) => x.n.localeCompare(y.n));
      out.people = people;

      const [regionsList, statesList, divisionsList, hasRecovery] = await Promise.all([
        tmRegions_(), tmStates_(), tmDivisions_(),
        window.CryptoVault && typeof window.CryptoVault.hasRecoveryKey === 'function'
          ? window.CryptoVault.hasRecoveryKey(db, me.EmpCode)
          : Promise.resolve(false)
      ]);
      out.user.hasRecoveryKey = !!hasRecovery;
      const activeDivs = divisionsList.filter(x => x.Active);
      const mergedDivNames = Array.from(new Set(activeDivs.map(x => x.Division).concat(Object.keys(divisions)))).sort();
      out.lists = {
        regions: regionsList.filter(x => x.Active).map(x => x.Region),
        indiaStates: TM_INDIA_STATES,
        states: statesList.filter(x => x.Active).map(x => ({ State: x.State, Region: x.Region })),
        divisionsList: activeDivs.map(x => ({ Division: x.Division, State: x.State, Region: x.Region })),
        divisions: mergedDivNames,
        roles: roles.filter(x => x.Active).map(x => x.Role),
        appRoles: TM_APP_ROLES,
        statuses: TM_STATUSES,
        priorities: TM_PRIORITIES
      };

      out.mine = await Backend.apiListTasks(token, { scope: 'mine', forceRefresh: true });
      out.team = null;
      if (isAdmin && _MEMO['dirBundle'] && _MEMO['dirBundle'].source === 'live') {
        tmRebuildDirectoryDoc_().catch(() => {});
      }
      return out;
    },

    apiUnlockVault: async function (token, password) {
      const { user, fbUser } = await tmAuth_(token);
      if (!password) throw new Error('Enter your password to unlock encrypted items.');
      const cred = firebase.auth.EmailAuthProvider.credential(fbUser.email, password);
      try { await fbUser.reauthenticateWithCredential(cred); }
      catch (e) { throw new Error('Incorrect password.'); }
      const res = window.CryptoVault ? await window.CryptoVault.initForUser(db, user.EmpCode, password) : { ok: false };
      if (res && res.needsRecovery) {
        return { ok: false, needsRecovery: true, error: 'Your password changed since the vault was locked. Enter your recovery key to unlock previous confidential tasks.' };
      }
      return { ok: true, unlocked: true, hasRecoveryKey: !!(res && res.hasRecoveryKey) };
    },

    apiSetupRecoveryKey: async function (token) {
      const { user } = await tmAuth_(token);
      if (!window.CryptoVault || typeof window.CryptoVault.setupRecoveryKey !== 'function') {
        throw new Error('Encryption vault is unavailable.');
      }
      return window.CryptoVault.setupRecoveryKey(db, user.EmpCode);
    },

    apiRecoverVault: async function (token, recoveryCode, currentPassword) {
      const { user, fbUser } = await tmAuth_(token);
      if (!currentPassword) throw new Error('Enter your current sign-in password.');
      const cred = firebase.auth.EmailAuthProvider.credential(fbUser.email, currentPassword);
      try { await fbUser.reauthenticateWithCredential(cred); }
      catch (e) { throw new Error('Incorrect current sign-in password.'); }
      if (!window.CryptoVault || typeof window.CryptoVault.recoverWithCode !== 'function') {
        throw new Error('Encryption vault is unavailable.');
      }
      await window.CryptoVault.recoverWithCode(db, user.EmpCode, recoveryCode, currentPassword);
      return { ok: true, unlocked: true };
    },

    apiRequestPasswordReset: async function (identifier) {
      if (!initFirebase()) throw new Error('Firebase is not configured.');
      const id = String(identifier || '').trim();
      if (!id) throw new Error('Enter your Employee Code or email address.');
      let email = id.indexOf('@') >= 0 ? id.toLowerCase() : '';
      if (!email) {
        try {
          const snap = await db.collection('authLookup').doc(id.toUpperCase()).get();
          if (snap.exists && snap.data().email) email = String(snap.data().email).toLowerCase();
        } catch (e) { /* ignore lookup errors to avoid user enumeration */ }
      }
      if (email && !email.endsWith('@tm.internal')) {
        await fbAuth.sendPasswordResetEmail(email).catch(() => {});
      }
      return { ok: true, message: 'If an active account with a valid email exists, a password reset link has been sent.' };
    },

    // 3. List & Export Tasks
    apiListTasks: async function (token, filters) {
      const { user } = await tmAuth_(token);
      filters = filters || {};
      const access = await tmAccess_(user);
      const hier = await tmHierarchy_();
      const byCode = hier.byCode;
      const scope = filters.scope === 'team' ? 'team' : 'mine';

      if (scope === 'team' && !access.admin && !access.headOffice && !access.areaAdmin && !access.isNazim) {
        throw new Error('Team task access is limited to Nazim and Area Admin users.');
      }

      const taskRes = await tmGetVisibleTasks_(access, scope, { forceRefresh: !!filters.forceRefresh });
      const allTasks = taskRes.tasks;
      const today = tmDayKey_(new Date());
      const search = String(filters.search || '').trim().toLowerCase();
      const emp = String(filters.employee || '').trim().toLowerCase();

      const preMatched = [];
      allTasks.forEach(t => {
        if (!tmCanSee_(access, t)) return;
        const mine = String(t.AssignedTo) === access.code;
        if (scope === 'mine' ? !mine : mine) return;
        const empObj = byCode[String(t.AssignedTo)] || {};
        if (filters.region && String(t.Region || empObj.Region || '') !== filters.region) return;
        if (filters.state && String(t.State || empObj.State || '') !== filters.state) return;
        if (filters.division && String(t.Division || empObj.Division || '') !== filters.division) return;
        if (filters.role && String(empObj.Role || '') !== filters.role) return;
        if (emp) {
          const e = byCode[String(t.AssignedTo)] || {};
          if (String(t.AssignedTo).toLowerCase() !== emp && String(e.EmpName || '').toLowerCase().indexOf(emp) < 0) return;
        }
        const due = t.DueDate ? tmDayKey_(tmAsDate_(t.DueDate)) : '';
        if (filters.dueFrom && (!due || due < filters.dueFrom)) return;
        if (filters.dueTo && (!due || due > filters.dueTo)) return;
        if (filters.priority && tmNormPriority_(t.Priority) !== tmNormPriority_(filters.priority)) return;
        preMatched.push(t);
      });

      const counts = { Pending: 0, 'In Progress': 0, Completed: 0, Overdue: 0, All: 0, priority: { Urgent: 0, High: 0, Normal: 0, Low: 0 } };
      const offset = Math.max(0, Number(filters.offset) || 0);
      let total = 0;
      let shaped = [];

      if (search) {
        // Decrypt tasks before running keyword search so encrypted titles & descriptions are searchable
        const shapedAll = await Promise.all(preMatched.map(t => tmShapeTask_(t, access, byCode)));
        const searched = shapedAll.filter(t => {
          const hay = (t.Title + ' ' + t.Description + ' ' + t.TaskID + ' ' + t.AssignedTo + ' ' + t.AssignedToName).toLowerCase();
          return hay.indexOf(search) >= 0;
        });
        const matched = [];
        searched.forEach(t => {
          counts.All++;
          counts[t.Status] = (counts[t.Status] || 0) + 1;
          if (t.Status !== 'Completed') {
            const tp = tmNormPriority_(t.Priority);
            counts.priority[tp] = (counts.priority[tp] || 0) + 1;
          }
          if (t.Overdue) counts.Overdue++;
          if (filters.status && String(t.Status) !== filters.status) return;
          if (filters.overdue === true || filters.overdue === 'true') { if (!t.Overdue) return; }
          matched.push(t);
        });
        matched.sort((x, y) => scope === 'team'
          ? (x.AssignedToName.localeCompare(y.AssignedToName) || x.Title.localeCompare(y.Title))
          : ((x.Due || '9999').localeCompare(y.Due || '9999') || x.Title.localeCompare(y.Title)));
        total = matched.length;
        shaped = matched.slice(offset, offset + PAGE_SIZE);
      } else {
        const matched = [];
        preMatched.forEach(t => {
          const due = t.DueDate ? tmDayKey_(tmAsDate_(t.DueDate)) : '';
          const over = t.Status !== 'Completed' && due && due < today;
          counts.All++;
          counts[t.Status] = (counts[t.Status] || 0) + 1;
          if (t.Status !== 'Completed') {
            const tp = tmNormPriority_(t.Priority);
            counts.priority[tp] = (counts.priority[tp] || 0) + 1;
          }
          if (over) counts.Overdue++;
          if (filters.status && String(t.Status) !== filters.status) return;
          if (filters.overdue === true || filters.overdue === 'true') { if (!over) return; }
          matched.push(t);
        });

        if (scope === 'team') {
          matched.sort((x, y) => {
            const xn = String((byCode[String(x.AssignedTo)] || {}).EmpName || x.AssignedTo);
            const yn = String((byCode[String(y.AssignedTo)] || {}).EmpName || y.AssignedTo);
            return xn.localeCompare(yn) || String(x.Title).localeCompare(String(y.Title)) || tmSortKey_(x).localeCompare(tmSortKey_(y));
          });
        } else {
          matched.sort((x, y) => tmSortKey_(x).localeCompare(tmSortKey_(y)) || String(x.Title).localeCompare(String(y.Title)));
        }

        total = matched.length;
        const page = matched.slice(offset, offset + PAGE_SIZE);
        shaped = await Promise.all(page.map(t => tmShapeTask_(t, access, byCode)));
      }

      let ackTasks = [];
      if (scope === 'mine' && offset === 0) {
        const ackRaw = allTasks
          .filter(t => String(t.AssignedTo) === access.code && String(t.AssignedBy) !== access.code && String(t.Status || 'Pending') === 'Pending' && !t.ReceivedAt)
          .sort((x, y) => tmSortKey_(x).localeCompare(tmSortKey_(y)) || String(x.Title).localeCompare(String(y.Title)));
        ackTasks = await Promise.all(ackRaw.map(t => tmShapeTask_(t, access, byCode)));
      }

      return {
        ok: true,
        tasks: shaped,
        ackTasks,
        total,
        counts,
        recentDays: RECENT_COMPLETED_DAYS,
        syncMode: taskRes.syncMode || 'active',
        hasMore: offset + PAGE_SIZE < total,
        nextOffset: offset + PAGE_SIZE
      };
    },

    // 3b. Load Older Completed Tasks (>30 days) On-Demand
    apiListOlderCompleted: async function (token, filters) {
      const { user } = await tmAuth_(token);
      filters = filters || {};
      const access = await tmAccess_(user);
      const hier = await tmHierarchy_();
      const scope = filters.scope === 'team' ? 'team' : 'mine';
      if (scope === 'team' && !access.admin && !access.headOffice && !access.areaAdmin && !access.isNazim) {
        throw new Error('Team task access is limited to Nazim and Area Admin users.');
      }

      const defaultBeforeMs = Date.now() - RECENT_COMPLETED_DAYS * 86400000;
      const beforeMs = Number(filters.beforeMs) > 0 ? Number(filters.beforeMs) : defaultBeforeMs;
      const beforeDate = new Date(beforeMs);
      const excludeSet = new Set(Array.isArray(filters.excludeIds) ? filters.excludeIds.map(String) : []);
      const useLe = excludeSet.size > 0;
      const fetchLimit = scope === 'team' ? PAGE_SIZE * 2 : PAGE_SIZE + excludeSet.size;
      const descs = tmScopeDescriptors_(access, scope);
      const tasksCol = db.collection('tasks');

      const snaps = await Promise.all(descs.map(desc =>
        tmRunQueryWithFallback_(
          () => desc.applyBase(tasksCol).where('Status', '==', 'Completed').where('CompletedAt', useLe ? '<=' : '<', beforeDate).orderBy('CompletedAt', 'desc').limit(fetchLimit).get(),
          () => desc.applyBase(tasksCol).where('Status', '==', 'Completed').get()
        )
      ));

      let anyHitLimit = false;
      const rawMap = {};
      snaps.forEach(s => {
        if (s.size >= fetchLimit) anyHitLimit = true;
        s.forEach(d => {
          if (excludeSet.has(String(d.id))) return;
          const t = Object.assign({ id: d.id }, d.data());
          if (t.Status !== 'Completed') return;
          if (excludeSet.has(String(t.TaskID || d.id))) return;
          const comp = tmAsDate_(t.CompletedAt) || tmAsDate_(t.UpdatedAt);
          if (comp) {
            const cm = comp.getTime();
            if (useLe ? (cm > beforeMs) : (cm >= beforeMs)) return;
          }
          if (!tmCanSee_(access, t)) return;
          const mine = String(t.AssignedTo) === access.code;
          if (scope === 'mine' ? !mine : mine) return;
          rawMap[d.id] = t;
        });
      });

      const sorted = Object.values(rawMap).sort((a, b) => {
        const am = (tmAsDate_(a.CompletedAt) || tmAsDate_(a.UpdatedAt) || new Date(0)).getTime();
        const bm = (tmAsDate_(b.CompletedAt) || tmAsDate_(b.UpdatedAt) || new Date(0)).getTime();
        return bm - am;
      });
      const page = sorted.slice(0, PAGE_SIZE);
      const key = access.code + ':' + scope;
      const entry = _TASK_CACHE[key];
      if (entry) {
        entry.olderTasks = entry.olderTasks || {};
        page.forEach(t => {
          const id = String(t.TaskID || t.id);
          if (!entry.tasksById[id]) entry.olderTasks[id] = t;
        });
        entry.tasks = tmCombineEntryTasks_(entry);
      }
      const shaped = await Promise.all(page.map(t => tmShapeTask_(t, access, hier.byCode)));
      const lastDoc = page[page.length - 1];
      const lastMs = lastDoc ? (tmAsDate_(lastDoc.CompletedAt) || tmAsDate_(lastDoc.UpdatedAt) || new Date(beforeMs)).getTime() : beforeMs;
      const nextExcludeIds = page
        .filter(t => (tmAsDate_(t.CompletedAt) || tmAsDate_(t.UpdatedAt) || new Date(0)).getTime() === lastMs)
        .map(t => String(t.TaskID || t.id));
      return {
        ok: true,
        tasks: shaped,
        count: shaped.length,
        nextBeforeMs: lastMs,
        nextExcludeIds,
        hasMoreOlder: sorted.length > PAGE_SIZE || anyHitLimit
      };
    },

    // 4. Create Task (Deduplication + Templates + End-to-End Confidential Encryption)
    apiCreateTask: async function (token, data) {
      const { user } = await tmAuth_(token);
      data = data || {};
      const requestId = String(data.requestId || '');
      if (requestId) {
        if (!/^[A-Za-z0-9_-]{16,100}$/.test(requestId)) {
          throw new Error('Invalid task submission reference. Refresh the task form and try again.');
        }
        const dedupKey = user.EmpCode + ':' + requestId;
        if (_CREATE_DEDUP[dedupKey]) return _CREATE_DEDUP[dedupKey];
      }

      const hier = await tmHierarchy_();
      const directory = hier.byCode;
      const now = new Date();
      // Automatic End-to-End Encryption is enabled for all tasks by default
      const isConfidential = data.confidential !== false;

      if (isConfidential && (!window.CryptoVault || !window.CryptoVault.isUnlocked(user.EmpCode))) {
        throw new Error('Encryption vault is locked. Sign in again (or unlock your vault once) to create encrypted tasks.');
      }

      const uniq = list => Array.from(new Set((Array.isArray(list) ? list : []).map(x => String(x).trim()).filter(Boolean)));
      const rawTasks = Array.isArray(data.tasks) ? data.tasks : (data.title ? [data.title] : []);
      const defaultDue = tmParseDay_(data.dueDate) || tmAsDate_(data.dueDate) || new Date();
      const defaultNote = tmClip_(data.description, 2000);

      const parsedTasks = [];
      rawTasks.forEach(item => {
        if (!item) return;
        if (typeof item === 'object') {
          const title = tmClip_(item.title || item.Title, 200);
          if (!title) return;
          const due = tmParseDay_(item.dueDate || item.DueDate || item.due) || tmAsDate_(item.dueDate) || defaultDue;
          const desc = item.description !== undefined ? tmClip_(item.description, 2000) : defaultNote;
          parsedTasks.push({ title, due, description: desc });
        } else {
          const title = tmClip_(item, 200);
          if (title) parsedTasks.push({ title, due: defaultDue, description: defaultNote });
        }
      });

      const typedTargets = uniq(Array.isArray(data.assignedTo) ? data.assignedTo : [data.assignedTo || user.EmpCode]);
      const groups = Array.isArray(data.templateGroups) ? data.templateGroups : [];
      if (parsedTasks.length > 40) throw new Error('You can create at most 40 tasks at once.');
      if (parsedTasks.length && (!typedTargets.length || typedTargets.length > 100)) throw new Error('Choose between 1 and 100 employees.');
      if (groups.length > 50) throw new Error('Too many designation groups in one save.');

      const wanted = new Set(parsedTasks.length ? typedTargets : []);
      groups.forEach(g => { if (uniq(g && g.templateIds).length) uniq(g && g.assignedTo).forEach(c => wanted.add(c)); });
      for (const target of wanted) {
        if (!(await tmCanAssign_(user, target))) throw new Error(`You cannot assign a task to employee ${target}.`);
      }

      const specs = [];
      typedTargets.forEach(target => {
        if (wanted.has(target)) {
          parsedTasks.forEach(pt => {
            specs.push({ target, title: pt.title, due: pt.due, description: pt.description, templateId: '' });
          });
        }
      });

      if (groups.length) {
        const allTpls = await tmTemplates_();
        const byId = {};
        allTpls.forEach(t => { byId[t.id] = t; });
        const seen = {};
        groups.forEach(g => {
          const ids = uniq(g && g.templateIds), to = uniq(g && g.assignedTo);
          if (ids.length > 40 || to.length > 100) throw new Error('Too many templates or employees in one group.');
          ids.forEach(id => {
            const t = byId[id];
            if (!t || !t.active) throw new Error('A selected task template is no longer available. Refresh and try again.');
            to.forEach(target => {
              const person = directory[target];
              if (!person || !tmTemplateAllows_(t, person.Role)) {
                throw new Error(`The template "${t.title}" is not available for ${person ? person.EmpName : target} (${person ? person.Role : ''}).`);
              }
              const key = target + '|' + id;
              if (seen[key]) return;
              seen[key] = true;
              specs.push({
                target,
                title: t.title,
                due: defaultDue,
                description: [t.description, defaultNote].filter(Boolean).join('\n\n').slice(0, 2000),
                templateId: id
              });
            });
          });
        });
      }

      if (!specs.length) throw new Error('Please add at least one task.');
      if (specs.length > 200) throw new Error('A single save can create at most 200 tasks.');

      const creatorAccess = await tmAccess_(user);
      const cfg = await tmConfig_();
      const targetAddingMap = {};
      specs.forEach(sp => { targetAddingMap[sp.target] = (targetAddingMap[sp.target] || 0) + 1; });
      const taskPriority = await tmValidatePriorityRules_(user, creatorAccess, hier, cfg, targetAddingMap, data.priority || 'Normal');

      const targetKeyCache = {};
      const missingKeyTargets = new Set();
      const taskRowsForMail = {};
      const taskIds = [];
      const createdTasks = [];
      const taskWrites = [];
      const subWrites = [];

      for (const sp of specs) {
        const emp = directory[sp.target] || {};
        const watcherCodes = getWatcherCodes_(sp.target, user.EmpCode, hier);
        const taskId = 'TSK-' + tmDayKey_(now).replace(/-/g, '') + '-' + Math.random().toString(36).slice(2, 8).toUpperCase();
        taskIds.push(taskId);

        let taskData;
        const receivedAt = sp.target === user.EmpCode ? now : null;
        if (isConfidential) {
          if (!targetKeyCache[sp.target]) {
            const allowedCodes = await getAllowedKeyCodes_(sp.target, user.EmpCode, hier);
            const jwks = await fetchPublicKeys_(allowedCodes);
            if (!jwks[user.EmpCode] && window.CryptoVault.getPublicJwk && window.CryptoVault.getPublicJwk()) {
              jwks[user.EmpCode] = window.CryptoVault.getPublicJwk();
            }
            if (!jwks[sp.target]) missingKeyTargets.add(sp.target);
            targetKeyCache[sp.target] = { allowedCodes, jwks };
          }
          const { allowedCodes, jwks } = targetKeyCache[sp.target];
          const dek = await window.CryptoVault.generateDek();
          const keyEnvelopes = await window.CryptoVault.wrapDekForRecipients(dek, jwks);
          const titleEnc = await window.CryptoVault.encryptText(dek, sp.title);
          const descEnc = sp.description ? await window.CryptoVault.encryptText(dek, sp.description) : null;

          taskData = {
            TaskID: taskId,
            Title: '[Confidential Task]',
            Description: '',
            IsConfidential: true,
            TitleEnc: titleEnc,
            DescriptionEnc: descEnc,
            KeyEnvelopes: keyEnvelopes,
            AllowedCodes: allowedCodes,
            WatcherCodes: watcherCodes,
            AssignedBy: user.EmpCode,
            AssignedTo: sp.target,
            Region: emp.Region || '',
            State: emp.State || '',
            Division: emp.Division || '',
            DueDate: sp.due || defaultDue,
            Priority: taskPriority,
            Status: 'Pending',
            ReceivedAt: receivedAt,
            CreatedAt: now,
            UpdatedAt: tmServerTs_(),
            CompletedAt: null,
            ReopenCount: 0,
            LastReminderAt: null,
            ReminderCount: 0
          };
        } else {
          taskData = {
            TaskID: taskId,
            Title: sp.title,
            Description: sp.description,
            IsConfidential: false,
            WatcherCodes: watcherCodes,
            AssignedBy: user.EmpCode,
            AssignedTo: sp.target,
            Region: emp.Region || '',
            State: emp.State || '',
            Division: emp.Division || '',
            DueDate: sp.due || defaultDue,
            Priority: taskPriority,
            Status: 'Pending',
            ReceivedAt: receivedAt,
            CreatedAt: now,
            UpdatedAt: tmServerTs_(),
            CompletedAt: null,
            ReopenCount: 0,
            LastReminderAt: null,
            ReminderCount: 0
          };
        }

        (taskRowsForMail[sp.target] = taskRowsForMail[sp.target] || []).push(taskData);
        taskWrites.push({ ref: db.collection('tasks').doc(taskId), data: taskData });
        const isSelf = String(sp.target) === String(user.EmpCode);
        createdTasks.push({
          TaskID: taskId,
          Title: sp.title,
          Description: sp.description,
          IsConfidential: isConfidential,
          DecryptLocked: false,
          AssignedBy: String(user.EmpCode),
          AssignedByName: String(user.EmpName || user.EmpCode),
          AssignedTo: String(emp.EmpCode || sp.target),
          AssignedToName: String(emp.EmpName || sp.target),
          SelfAssigned: isSelf,
          GivenByNazim: !isSelf && String(emp.Nazim || '') === String(user.EmpCode),
          Region: String(emp.Region || ''),
          State: String(emp.State || ''),
          Division: String(emp.Division || ''),
          Due: tmDayKey_(sp.due || defaultDue),
          Priority: taskPriority,
          Status: 'Pending',
          Overdue: tmOverdue_(sp.due || defaultDue, 'Pending'),
          Created: tmStamp_(now),
          Updated: tmStamp_(now),
          ReceivedAt: tmStamp_(receivedAt),
          NeedsAck: false,
          Completed: '',
          Reminders: 0,
          LastReminder: '',
          CanUpdate: tmCanUpdate_(creatorAccess, taskData),
          CanManage: tmCanManage_(creatorAccess, taskData),
          CanDelete: tmCanDelete_(creatorAccess, taskData),
          CanRemind: tmCanRemind_(creatorAccess, taskData),
          Mine: isSelf
        });

        subWrites.push({
          ref: db.collection('taskHistory').doc(),
          data: {
            Timestamp: now,
            TaskID: taskId,
            ActorEmpCode: user.EmpCode,
            ActorName: user.EmpName,
            Action: 'TASK_CREATED',
            Details: JSON.stringify(sp.templateId ? { assignedTo: sp.target, templateId: sp.templateId, confidential: isConfidential } : { assignedTo: sp.target, confidential: isConfidential }),
            WatcherCodes: watcherCodes
          }
        });
      }

      // Commit tasks FIRST so Firestore rules can verify parent task existence for taskHistory
      for (let i = 0; i < taskWrites.length; i += 450) {
        const b = db.batch();
        taskWrites.slice(i, i + 450).forEach(w => b.set(w.ref, w.data));
        await b.commit();
      }
      for (let i = 0; i < subWrites.length; i += 450) {
        const b = db.batch();
        subWrites.slice(i, i + 450).forEach(w => b.set(w.ref, w.data));
        await b.commit();
      }
      taskWrites.forEach(w => upsertTaskInCache_(Object.assign({ id: w.data.TaskID }, w.data, { UpdatedAt: now })));

      const recipients = Object.keys(taskRowsForMail);
      let mail = null;
      const mailTargets = recipients.filter(t => t !== user.EmpCode);
      if (data.notify && mailTargets.length) {
        const cfg = await tmConfig_();
        let queued = false, errMsg = '';
        for (const target of mailTargets) {
          const person = directory[target];
          if (!person || !tmIsEmail_(person.Email)) continue;
          const owned = taskRowsForMail[target];
          const c = tmDigestContent_('TASK_ASSIGNMENT', owned, directory, cfg);
          const mr = await tmLogAndSendMail_('ASSIGNMENT', owned.map(x => x.TaskID), person, c.title, c.html, c.text);
          if (mr.queued) queued = true;
          if (mr.error && !errMsg) errMsg = mr.error;
        }
        mail = { recipients: mailTargets.length, queued, error: errMsg || undefined };
      }

      const result = {
        ok: true,
        taskId: taskIds[0],
        taskIds,
        createdTasks,
        count: taskIds.length,
        recipients: recipients.length,
        mail,
        missingKeyUsers: Array.from(missingKeyTargets)
      };
      if (requestId) _CREATE_DEDUP[user.EmpCode + ':' + requestId] = result;
      return result;
    },

    // 5. Update Task (Exact permissions + Reopen remark & email)
    apiUpdateTask: async function (token, id, changes) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      const hier = await tmHierarchy_();
      const docRef = db.collection('tasks').doc(id);
      const snap = await docRef.get();
      if (!snap.exists) throw new Error('Task no longer exists.');
      const task = snap.data();
      if (!tmCanSee_(access, task)) throw new Error('You do not have access to this task.');

      changes = changes || {};
      const now = new Date();
      const updates = { UpdatedAt: tmServerTs_() };
      const batch = db.batch();
      const watcherCodes = task.WatcherCodes || getWatcherCodes_(task.AssignedTo, task.AssignedBy, hier);
      const changedFields = [];
      let reopening = false, reopenRemark = '', reopenRecipient = null;

      const nextTitle = changes.title !== undefined ? changes.title : changes.Title;
      const nextDesc = changes.description !== undefined ? changes.description : changes.Description;
      const nextDue = changes.dueDate !== undefined ? changes.dueDate : changes.DueDate;
      const nextAssigned = changes.assignedTo !== undefined ? changes.assignedTo : changes.AssignedTo;
      const nextPriorityRaw = changes.priority !== undefined ? changes.priority : changes.Priority;

      if (nextTitle !== undefined || nextDesc !== undefined || nextDue !== undefined || nextAssigned !== undefined || nextPriorityRaw !== undefined) {
        if (!tmCanManage_(access, task)) {
          throw new Error('Only a Nazim (for team tasks) or an administrator can edit task details.');
        }
        if (task.IsConfidential) {
          if (!window.CryptoVault || !window.CryptoVault.isUnlocked(user.EmpCode)) {
            throw new Error('Unlock your encryption vault before editing a confidential task.');
          }
          const dek = await window.CryptoVault.unwrapDekFromEnvelopes(task.KeyEnvelopes, user.EmpCode);
          if (!dek) throw new Error('Missing encryption key for this confidential task.');
          if (nextTitle !== undefined) {
            const x = tmClip_(nextTitle, 200);
            if (!x) throw new Error('The title cannot be empty.');
            updates.TitleEnc = await window.CryptoVault.encryptText(dek, x);
            changedFields.push('title');
          }
          if (nextDesc !== undefined) {
            updates.DescriptionEnc = await window.CryptoVault.encryptText(dek, tmClip_(nextDesc, 2000));
            changedFields.push('description');
          }
        } else {
          if (nextTitle !== undefined) {
            const x = tmClip_(nextTitle, 200);
            if (!x) throw new Error('The title cannot be empty.');
            if (x !== String(task.Title)) { updates.Title = x; changedFields.push('title'); }
          }
          if (nextDesc !== undefined) {
            const x = tmClip_(nextDesc, 2000);
            if (x !== String(task.Description || '')) { updates.Description = x; changedFields.push('description'); }
          }
        }
        if (nextDue !== undefined) {
          const d = nextDue ? (tmParseDay_(nextDue) || tmAsDate_(nextDue)) : null;
          if (nextDue && !d) throw new Error('Please choose a valid due date.');
          updates.DueDate = d;
          changedFields.push('due date');
        }
        if (nextAssigned !== undefined && String(nextAssigned) !== String(task.AssignedTo)) {
          const target = String(nextAssigned);
          if (!(await tmCanAssign_(user, target))) throw new Error('You cannot assign this task to that person.');
          const e = hier.byCode[target];
          updates.AssignedTo = e.EmpCode;
          updates.Region = e.Region || '';
          updates.State = e.State || '';
          updates.Division = e.Division || '';
          updates.WatcherCodes = getWatcherCodes_(e.EmpCode, task.AssignedBy, hier);
          const rewrapped = await tmRewrapTaskKeys_(task, e.EmpCode, task.AssignedBy, user.EmpCode, hier);
          if (rewrapped) Object.assign(updates, rewrapped);
          changedFields.push('assignee');
        }
        const effectiveTarget = String(updates.AssignedTo || task.AssignedTo);
        const curPrio = tmNormPriority_(task.Priority);
        const wantedPrio = nextPriorityRaw !== undefined ? tmNormPriority_(nextPriorityRaw) : curPrio;
        if (wantedPrio !== curPrio || (updates.AssignedTo && String(task.Status || 'Pending') !== 'Completed')) {
          if ((wantedPrio === 'Urgent' || wantedPrio === 'High') && String(effectiveTarget) === String(task.AssignedBy)) {
            throw new Error('Urgent and High priority tasks cannot be set on self-assigned tasks.');
          }
          const cfg = await tmConfig_();
          await tmValidatePriorityRules_(user, access, hier, cfg, { [effectiveTarget]: 1 }, wantedPrio, id);
          if (wantedPrio !== curPrio) {
            updates.Priority = wantedPrio;
            changedFields.push('priority');
          }
        }
      }

      const nextStatus = changes.status !== undefined ? changes.status : changes.Status;
      if (nextStatus !== undefined && nextStatus !== task.Status) {
        if (!tmCanUpdate_(access, task)) throw new Error('You cannot change the status of this task.');
        if (TM_STATUSES.indexOf(nextStatus) < 0) throw new Error('Unknown status.');
        const isAssignedByOther = String(task.AssignedBy) !== String(task.AssignedTo);
        if (!tmCanManage_(access, task) && isAssignedByOther && nextStatus === 'Pending' && task.ReceivedAt) {
          throw new Error('Confirmed tasks assigned by your Nazim cannot be moved back to Pending.');
        }
        reopening = task.Status === 'Completed' && nextStatus !== 'Completed';
        if (reopening) {
          reopenRemark = tmClip_(changes.remark, 1000);
          if (!reopenRemark) throw new Error('A remark is required when reopening a task.');
          const recipientCode = String(updates.AssignedTo || task.AssignedTo);
          reopenRecipient = hier.byCode[recipientCode];
          if (!reopenRecipient || reopenRecipient.Active !== 'Y' || !tmIsEmail_(reopenRecipient.Email)) {
            throw new Error('The active assignee needs a valid email before this task can be reopened.');
          }
        }
        updates.Status = nextStatus;
        updates.CompletedAt = nextStatus === 'Completed' ? now : null;
        if (reopening) updates.ReopenCount = (Number(task.ReopenCount) || 0) + 1;
        if (nextStatus === 'In Progress' && !task.ReceivedAt) {
          updates.ReceivedAt = now;
        }
        batch.set(db.collection('taskHistory').doc(), {
          Timestamp: now,
          TaskID: id,
          ActorEmpCode: user.EmpCode,
          ActorName: user.EmpName,
          Action: reopening ? 'TASK_REOPENED' : 'TASK_STATUS_CHANGED',
          Details: JSON.stringify(reopening ? { status: nextStatus, remark: reopenRemark } : { status: nextStatus }),
          WatcherCodes: updates.WatcherCodes || watcherCodes
        });
      }

      if (changedFields.length) {
        batch.set(db.collection('taskHistory').doc(), {
          Timestamp: now,
          TaskID: id,
          ActorEmpCode: user.EmpCode,
          ActorName: user.EmpName,
          Action: 'TASK_UPDATED',
          Details: JSON.stringify({ fields: changedFields }),
          WatcherCodes: updates.WatcherCodes || watcherCodes
        });
      }

      batch.update(docRef, updates);
      await batch.commit();

      let mail = null;
      const freshTask = Object.assign({}, task, updates, { UpdatedAt: now });
      upsertTaskInCache_(Object.assign({ id }, freshTask));
      if (reopening && reopenRecipient) {
        try {
          mail = await tmMailReopen_(freshTask, reopenRecipient, user, reopenRemark, hier.byCode);
        } catch (e) {
          mail = { error: e.message };
        }
      }
      return { ok: true, mail, task: await tmShapeTask_(freshTask, access, hier.byCode) };
    },

    // 6. Bulk Update Tasks
    apiBulkUpdateTaskStatus: async function (token, ids, status, remark) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      const hier = await tmHierarchy_();
      const wanted = Array.isArray(ids) ? Array.from(new Set(ids.map(String))) : [];
      if (!wanted.length || wanted.length > 100) throw new Error('Select between 1 and 100 tasks.');
      if (TM_STATUSES.indexOf(status) < 0) throw new Error('Unknown status.');

      const comment = tmClip_(remark, 1000);
      const now = new Date();
      const batch = db.batch();
      let updated = 0;
      const updatedIds = [];
      const updatedRaw = [];
      const failed = [];
      const reopenMails = [];

      for (const id of wanted) {
        const docRef = db.collection('tasks').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) { failed.push({ id, reason: 'Task no longer exists.' }); continue; }
        const t = snap.data();
        if (!tmCanSee_(access, t) || !tmCanUpdate_(access, t)) { failed.push({ id, reason: 'You cannot update this task.' }); continue; }
        if (String(t.Status) === status) { failed.push({ id, reason: 'Already ' + status + '.' }); continue; }
        if (!tmCanManage_(access, t) && String(t.AssignedBy) !== String(t.AssignedTo) && status === 'Pending' && t.ReceivedAt) {
          failed.push({ id, reason: 'Confirmed Nazim tasks cannot be moved back to Pending.' });
          continue;
        }

        const reopening = String(t.Status) === 'Completed' && status !== 'Completed';
        if (reopening && !comment) { failed.push({ id, reason: 'A remark is required when reopening a task.' }); continue; }
        const emp = reopening ? hier.byCode[String(t.AssignedTo)] : null;
        if (reopening && (!emp || emp.Active !== 'Y' || !tmIsEmail_(emp.Email))) {
          failed.push({ id, reason: 'The active assignee needs a valid email before reopening.' });
          continue;
        }

        const updates = { Status: status, UpdatedAt: tmServerTs_(), CompletedAt: status === 'Completed' ? now : null };
        if (reopening) updates.ReopenCount = (Number(t.ReopenCount) || 0) + 1;
        if (status === 'In Progress' && !t.ReceivedAt) updates.ReceivedAt = now;
        batch.update(docRef, updates);
        batch.set(db.collection('taskHistory').doc(), {
          Timestamp: now,
          TaskID: id,
          ActorEmpCode: user.EmpCode,
          ActorName: user.EmpName,
          Action: reopening ? 'TASK_REOPENED' : 'TASK_STATUS_CHANGED',
          Details: JSON.stringify(reopening ? { status, remark: comment } : { status }),
          WatcherCodes: t.WatcherCodes || getWatcherCodes_(t.AssignedTo, t.AssignedBy, hier)
        });
        updated++;
        updatedIds.push(id);
        const merged = Object.assign({}, t, updates, { UpdatedAt: now });
        updatedRaw.push(Object.assign({ id }, merged));
        if (reopening && emp) reopenMails.push({ task: merged, emp });
      }

      if (updated) {
        await batch.commit();
        updatedRaw.forEach(x => upsertTaskInCache_(x));
      }
      for (const rm of reopenMails) {
        const mr = await tmMailReopen_(rm.task, rm.emp, user, comment, hier.byCode);
        if (mr && mr.error) failed.push({ id: rm.task.TaskID, reason: mr.error });
      }
      return {
        ok: true,
        count: updated,
        updated,
        updatedIds,
        failed,
        message: `${updated} task(s) updated; ${failed.length} item(s) could not be applied.`
      };
    },

    // 6b. Bulk Reassign Tasks (Enforces permissions, priority limits & E2E key re-wrapping)
    apiBulkReassignTasks: async function (token, ids, targetEmpCode) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      const hier = await tmHierarchy_();
      const cfg = await tmConfig_();
      const target = String(targetEmpCode || '').trim();
      const wanted = Array.isArray(ids) ? Array.from(new Set(ids.map(String).filter(Boolean))) : [];
      if (!wanted.length || wanted.length > 100) throw new Error('Select between 1 and 100 tasks.');
      if (!target || !(await tmCanAssign_(user, target))) throw new Error('You cannot reassign tasks to that employee.');
      const targetEmp = hier.byCode[target];
      if (!targetEmp || targetEmp.Active !== 'Y') throw new Error('Target employee is not active.');

      const candidates = [];
      const failed = [];
      for (const id of wanted) {
        const docRef = db.collection('tasks').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) { failed.push({ id, reason: 'Task no longer exists.' }); continue; }
        const t = snap.data();
        if (!tmCanSee_(access, t) || !tmCanManage_(access, t)) { failed.push({ id, reason: 'Only a Nazim or Administrator can reassign this task.' }); continue; }
        if (String(t.AssignedTo) === target) { failed.push({ id, reason: 'Already assigned to ' + targetEmp.EmpName + '.' }); continue; }
        candidates.push({ id, docRef, t });
      }
      if (!candidates.length) {
        throw new Error(failed[0] ? failed[0].reason : 'No eligible tasks to reassign.');
      }

      // Enforce priority governance & active priority limits for open tasks moved to target
      const addingByPrio = {};
      candidates.forEach(({ t }) => {
        if (String(t.Status || 'Pending') !== 'Completed') {
          const p = tmNormPriority_(t.Priority);
          if ((p === 'Urgent' || p === 'High') && (target === String(user.EmpCode) || target === String(t.AssignedBy))) {
            throw new Error(`Cannot reassign ${p} task "${t.TaskID}" as a self-task.`);
          }
          addingByPrio[p] = (addingByPrio[p] || 0) + 1;
        }
      });
      for (const p of Object.keys(addingByPrio)) {
        await tmValidatePriorityRules_(user, access, hier, cfg, { [target]: addingByPrio[p] }, p);
      }

      const now = new Date();
      const batch = db.batch();
      const updatedRaw = [];
      const updatedTasks = [];

      for (const item of candidates) {
        const { id, docRef, t } = item;
        const watcherCodes = getWatcherCodes_(targetEmp.EmpCode, t.AssignedBy, hier);
        const updates = {
          AssignedTo: targetEmp.EmpCode,
          Region: targetEmp.Region || '',
          State: targetEmp.State || '',
          Division: targetEmp.Division || '',
          WatcherCodes: watcherCodes,
          UpdatedAt: tmServerTs_(),
          ReceivedAt: targetEmp.EmpCode === String(user.EmpCode) ? (t.ReceivedAt || now) : null
        };
        const rewrapped = await tmRewrapTaskKeys_(t, targetEmp.EmpCode, t.AssignedBy, user.EmpCode, hier);
        if (rewrapped) Object.assign(updates, rewrapped);

        batch.update(docRef, updates);
        batch.set(db.collection('taskHistory').doc(), {
          Timestamp: now,
          TaskID: id,
          ActorEmpCode: user.EmpCode,
          ActorName: user.EmpName,
          Action: 'TASK_UPDATED',
          Details: JSON.stringify({ fields: ['assignee'], reassignedTo: targetEmp.EmpCode }),
          WatcherCodes: watcherCodes
        });
        const merged = Object.assign({}, t, updates, { UpdatedAt: now });
        updatedRaw.push(Object.assign({ id }, merged));
        updatedTasks.push(await tmShapeTask_(merged, access, hier.byCode));
      }

      await batch.commit();
      updatedRaw.forEach(x => upsertTaskInCache_(x));

      return {
        ok: true,
        count: updatedTasks.length,
        updated: updatedTasks.length,
        updatedTasks,
        failed,
        message: `${updatedTasks.length} task(s) reassigned to ${targetEmp.EmpName}.`
      };
    },

    // 7. Delete Task
    apiDeleteTask: async function (token, id) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      const docRef = db.collection('tasks').doc(id);
      const snap = await docRef.get();
      if (!snap.exists) return { ok: true };
      const task = snap.data();
      if (!tmCanDelete_(access, task)) throw new Error('Only a Nazim or administrator can delete this task.');

      const batch = db.batch();
      batch.delete(docRef);

      batch.set(db.collection('taskHistory').doc(), {
        Timestamp: new Date(),
        TaskID: id,
        ActorEmpCode: user.EmpCode,
        ActorName: user.EmpName,
        Action: 'TASK_DELETED',
        Details: JSON.stringify({ title: tmSafeTaskTitleForEmail_(task), assignedTo: task.AssignedTo }),
        WatcherCodes: task.WatcherCodes || [task.AssignedTo, task.AssignedBy]
      });

      await batch.commit();
      removeTaskFromCache_(id);
      return { ok: true, taskId: id };
    },

    // 7b. Bulk Delete Tasks (Admin or Nazim for subordinate employee tasks only; never self/received)
    apiBulkDeleteTasks: async function (token, ids) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      const wanted = Array.isArray(ids) ? Array.from(new Set(ids.map(String).filter(Boolean))) : [];
      if (!wanted.length || wanted.length > 100) throw new Error('Select between 1 and 100 tasks.');
      if (!access.admin && access.sub.size === 0) {
        throw new Error('Only a Nazim (for employee tasks) or an administrator can delete tasks.');
      }

      const now = new Date();
      const batch = db.batch();
      const deletedIds = [];
      const failed = [];

      for (const id of wanted) {
        const docRef = db.collection('tasks').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) { failed.push({ id, reason: 'Task no longer exists.' }); continue; }
        const task = snap.data();
        if (!tmCanDelete_(access, task)) {
          failed.push({ id, reason: String(task.AssignedTo) === access.code ? 'You cannot delete tasks assigned to yourself.' : 'Only a Nazim (for employee tasks) or administrator can delete this task.' });
          continue;
        }
        batch.delete(docRef);
        batch.set(db.collection('taskHistory').doc(), {
          Timestamp: now,
          TaskID: id,
          ActorEmpCode: user.EmpCode,
          ActorName: user.EmpName,
          Action: 'TASK_DELETED',
          Details: JSON.stringify({ title: tmSafeTaskTitleForEmail_(task), assignedTo: task.AssignedTo }),
          WatcherCodes: task.WatcherCodes || [task.AssignedTo, task.AssignedBy]
        });
        deletedIds.push(id);
      }

      if (!deletedIds.length) {
        throw new Error(failed[0] ? failed[0].reason : 'No selected tasks could be deleted.');
      }

      await batch.commit();
      deletedIds.forEach(id => removeTaskFromCache_(id));
      await tmAudit_(user.EmpCode, 'TASKS_BULK_DELETED', 'tasks', { count: deletedIds.length });

      return {
        ok: true,
        count: deletedIds.length,
        deleted: deletedIds.length,
        deletedIds,
        failed,
        message: `${deletedIds.length} task(s) deleted.` + (failed.length ? ` ${failed.length} protected task(s) skipped.` : '')
      };
    },

    // 8. Compulsory Task Receipt Confirmation
    apiAcknowledgeTasks: async function (token, taskIds) {
      const { user } = await tmAuth_(token);
      const hier = await tmHierarchy_();
      const wanted = Array.isArray(taskIds) ? Array.from(new Set(taskIds.map(String).filter(Boolean))) : [];
      if (!wanted.length || wanted.length > 100) throw new Error('Select between 1 and 100 tasks to confirm receipt.');

      const now = new Date();
      const batch = db.batch();
      let confirmed = 0;
      const ackedRaw = [];

      for (const id of wanted) {
        const docRef = db.collection('tasks').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) continue;
        const t = snap.data();
        if (String(t.AssignedTo) !== String(user.EmpCode) || String(t.AssignedBy) === String(user.EmpCode)) continue;

        const prevStatus = String(t.Status || 'Pending');
        if (prevStatus === 'Pending' || !t.ReceivedAt) {
          const updates = { ReceivedAt: t.ReceivedAt || now, UpdatedAt: tmServerTs_() };
          if (prevStatus === 'Pending') updates.Status = 'In Progress';
          batch.update(docRef, updates);
          batch.set(db.collection('taskHistory').doc(), {
            Timestamp: now,
            TaskID: id,
            ActorEmpCode: user.EmpCode,
            ActorName: user.EmpName,
            Action: 'TASK_RECEIVED',
            Details: JSON.stringify({ from: prevStatus, to: updates.Status || prevStatus }),
            WatcherCodes: t.WatcherCodes || getWatcherCodes_(t.AssignedTo, t.AssignedBy, hier)
          });
          ackedRaw.push(Object.assign({ id }, t, updates, { UpdatedAt: now }));
          confirmed++;
        }
      }

      if (confirmed > 0) {
        await batch.commit();
        ackedRaw.forEach(x => upsertTaskInCache_(x));
      }
      return { ok: true, count: confirmed };
    },

    // 9. Task History
    apiTaskHistory: async function (token, taskId) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      const taskSnap = await db.collection('tasks').doc(taskId).get();
      if (!taskSnap.exists) throw new Error('Task no longer exists.');
      if (!tmCanSee_(access, taskSnap.data())) throw new Error('Access denied.');

      const snap = (access.admin || access.headOffice)
        ? await db.collection('taskHistory').where('TaskID', '==', taskId).orderBy('Timestamp', 'desc').limit(50).get()
        : await db.collection('taskHistory').where('TaskID', '==', taskId).where('WatcherCodes', 'array-contains', access.code).get();
      const events = [];
      snap.forEach(d => {
        const ev = d.data();
        events.push({
          ts: tmAsDate_(ev.Timestamp) ? tmAsDate_(ev.Timestamp).getTime() : 0,
          actor: ev.ActorName || ev.ActorEmpCode,
          action: ev.Action,
          details: ev.Details || '{}',
          time: tmStamp_(ev.Timestamp)
        });
      });
      events.sort((a, b) => b.ts - a.ts);
      return { ok: true, events: events.slice(0, 50) };
    },

    // 11. Full Dashboard Analytics (Roles, Nazim, Location/Region, Trends, Drilldown)
    apiDashboardData: async function (token, filters) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      const hier = await tmHierarchy_();
      if (!access.admin) {
        throw new Error('Dashboard access is limited to administrator accounts.');
      }

      const f = filters || {};
      const statusFilter = String(f.status || '');
      if (statusFilter && TM_STATUSES.indexOf(statusFilter) < 0 && statusFilter !== 'Overdue') {
        throw new Error('Invalid dashboard status filter.');
      }
      const priorityFilter = f.priority ? tmNormPriority_(f.priority) : '';

      const taskRes = await tmGetVisibleTasks_(access, 'team', { forceRefresh: !!f.forceRefresh });
      const rawTasks = taskRes.tasks;
      const visible = rawTasks.filter(t => tmCanSee_(access, t)).map(t => {
        const e = hier.byCode[String(t.AssignedTo)] || {};
        return { task: t, employee: e, due: tmAsDate_(t.DueDate), overdue: tmOverdue_(t.DueDate, t.Status) };
      });

      const employeeCodes = new Set((access.admin || access.headOffice)
        ? Object.keys(hier.byCode)
        : [String(user.EmpCode)]
            .concat(Array.from(access.sub))
            .concat(Object.keys(hier.byCode).filter(c => hier.byCode[c].Active === 'Y' && tmEmpInAreaScope_(user, hier.byCode[c]))));
      visible.forEach(x => { if (x.employee.EmpCode) employeeCodes.add(String(x.employee.EmpCode)); });
      const accessiblePeople = Array.from(employeeCodes).map(c => hier.byCode[c]).filter(e => e && e.Active === 'Y');

      const resolveNazim = e => {
        if (/nazim/i.test(String((e || {}).Role || ''))) return e;
        let cursor = e, direct = null, found = null;
        const seen = new Set();
        while (cursor && cursor.Nazim && !seen.has(String(cursor.Nazim))) {
          const code = String(cursor.Nazim), manager = hier.byCode[code];
          seen.add(code);
          if (!manager) break;
          if (!direct) direct = manager;
          if (/nazim/i.test(String(manager.Role || ''))) { found = manager; break; }
          cursor = manager;
        }
        return found || direct || {};
      };

      const managerCodes = new Set();
      accessiblePeople.forEach(e => {
        const manager = resolveNazim(e);
        if (manager.EmpCode) managerCodes.add(String(manager.EmpCode));
      });

      const [statesMaster, divisionsMaster] = await Promise.all([tmStates_(), tmDivisions_()]);
      const statePairs = new Map();
      statesMaster.filter(s => s.Active).forEach(s => statePairs.set(s.Region + '|' + s.State, { State: s.State, Region: s.Region }));
      accessiblePeople.forEach(e => { if (e.Region && e.State) statePairs.set(e.Region + '|' + e.State, { State: e.State, Region: e.Region }); });

      const divPairs = new Map();
      divisionsMaster.filter(d => d.Active).forEach(d => divPairs.set(d.Region + '|' + d.State + '|' + d.Division, { Division: d.Division, State: d.State, Region: d.Region }));
      accessiblePeople.forEach(e => { if (e.Region && e.Division) divPairs.set(e.Region + '|' + (e.State || '') + '|' + e.Division, { Division: e.Division, State: e.State || '', Region: e.Region }); });

      const allOptions = {
        locations: Array.from(new Set(accessiblePeople.map(e => String(e.Division || '')).filter(Boolean))).sort(),
        states: Array.from(new Set(accessiblePeople.map(e => String(e.State || '')).filter(Boolean))).sort(),
        stateTree: Array.from(statePairs.values()).sort((a, b) => a.State.localeCompare(b.State)),
        divisionTree: Array.from(divPairs.values()).sort((a, b) => a.Division.localeCompare(b.Division)),
        regions: Array.from(new Set(accessiblePeople.map(e => String(e.Region || '')).filter(Boolean))).sort(),
        roles: Array.from(new Set(accessiblePeople.map(e => String(e.Role || '')).filter(Boolean))).sort(),
        employees: accessiblePeople.map(e => ({ code: String(e.EmpCode), name: String(e.EmpName || '') })).sort((a, b) => a.name.localeCompare(b.name)),
        nazims: Array.from(managerCodes).map(c => hier.byCode[c]).filter(e => e && e.Active === 'Y').map(e => ({ code: String(e.EmpCode), name: String(e.EmpName || '') })).sort((a, b) => a.name.localeCompare(b.name))
      };

      const canFilterAll = access.admin || access.headOffice;
      const canAreaFilter = canFilterAll || access.areaAdmin;
      const options = canFilterAll
        ? allOptions
        : access.areaAdmin
          ? {
              regions: access.appRole === 'Region Admin' ? [] : [],
              states: access.appRole === 'Region Admin' ? allOptions.states : [],
              stateTree: access.appRole === 'Region Admin' ? allOptions.stateTree : [],
              locations: access.appRole !== 'Division Admin' ? allOptions.locations : [],
              divisionTree: access.appRole !== 'Division Admin' ? allOptions.divisionTree : [],
              roles: allOptions.roles,
              employees: allOptions.employees
            }
          : { employees: allOptions.employees };
      const permittedCodes = new Set(accessiblePeople.map(e => String(e.EmpCode)));

      if (f.employee && !permittedCodes.has(String(f.employee))) throw new Error('That employee is outside your dashboard access.');
      if (!canAreaFilter && (f.location || f.state || f.region || f.role || f.nazim)) {
        throw new Error('Those dashboard filters are available to administrators only.');
      }
      if (canFilterAll && f.nazim && !managerCodes.has(String(f.nazim))) {
        throw new Error('That Nazim is outside the available dashboard filters.');
      }

      const nazimScope = canFilterAll && f.nazim ? tmSubtreeFrom_(hier.children, String(f.nazim), true) : null;
      const selected = visible.filter(x => {
        const e = x.employee;
        if (canAreaFilter && f.location && String(e.Division || x.task.Division || '') !== String(f.location)) return false;
        if (canAreaFilter && f.state && String(e.State || x.task.State || '') !== String(f.state)) return false;
        if (canFilterAll && f.region && String(e.Region || x.task.Region || '') !== String(f.region)) return false;
        if (canAreaFilter && f.role && String(e.Role || '') !== String(f.role)) return false;
        if (f.employee && String(x.task.AssignedTo) !== String(f.employee)) return false;
        if (priorityFilter && tmNormPriority_(x.task.Priority) !== priorityFilter) return false;
        if (canFilterAll && nazimScope && !nazimScope[String(x.task.AssignedTo)]) return false;
        return true;
      });

      const counts = { Pending: 0, 'In Progress': 0, Completed: 0, Overdue: 0, AwaitingConfirm: 0, Total: selected.length };
      const byPriority = { Urgent: 0, High: 0, Normal: 0, Low: 0 };
      const byRegion = {}, byState = {}, byLocation = {}, byRole = {}, byEmployee = {}, byNazim = {};
      const byDue = { 'Due today': 0, 'Due within 7 days': 0, 'Due later': 0, 'No due date': 0 };
      const byCreated = {}, byCompleted = {};
      const todayKey = tmDayKey_(new Date());
      const todayMs = new Date(todayKey + 'T00:00:00').getTime();

      let completedOnTime = 0, completedLate = 0, selfTasks = 0, managerTasks = 0;
      let ackHoursSum = 0, ackCount = 0, unconfirmed24h = 0, unconfirmed48h = 0;
      let cycleDaysSum = 0, cycleCount = 0, leadDaysSum = 0, leadCount = 0;
      let reopenedCount = 0, totalReopens = 0, staleNoDue = 0;
      const ageBuckets = { d0_3: 0, d4_7: 0, d8_14: 0, d15_plus: 0 };
      const nowMs = Date.now();
      const overdueItems = [], dueTodayItems = [], awaitingItems = [];
      const calendarDays = {};
      const calCandidates = [];
      const upcomingLoad = [];
      const upcomingByDate = {};
      const calWeekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const calMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      for (let dOff = 0; dOff < 14; dOff++) {
        const dd = new Date(todayMs + dOff * 86400000);
        const dk = tmDayKey_(dd);
        const rec = {
          date: dk,
          dayNum: dd.getDate(),
          monthShort: calMonths[dd.getMonth()],
          weekday: calWeekdays[dd.getDay()],
          isToday: dOff === 0,
          isWeekend: dd.getDay() === 0 || dd.getDay() === 6,
          total: 0,
          open: 0,
          pending: 0,
          inProgress: 0,
          completed: 0
        };
        upcomingLoad.push(rec);
        upcomingByDate[dk] = rec;
      }

      // 6 rolling 7-day activity buckets (5 weeks ago .. This Week)
      const weekly = [];
      const weekMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      for (let w = 5; w >= 0; w--) {
        const startMs = todayMs - (w * 7 + 6) * 86400000;
        const endMs = todayMs - (w * 7) * 86400000;
        const sd = new Date(startMs);
        weekly.push({
          label: w === 0 ? 'This Wk' : (weekMonths[sd.getMonth()] + ' ' + sd.getDate()),
          startKey: tmDayKey_(sd),
          endKey: tmDayKey_(new Date(endMs)),
          created: 0,
          completed: 0
        });
      }

      const bump = (map, key, rec) => {
        key = key || 'Unassigned';
        const x = map[key] || (map[key] = { label: key, total: 0, open: 0, overdue: 0, completed: 0, pending: 0, inProgress: 0 });
        x.total++;
        if (rec.task.Status === 'Completed') x.completed++; else x.open++;
        if (rec.overdue) x.overdue++;
        if (rec.task.Status === 'Pending') x.pending++;
        if (rec.task.Status === 'In Progress') x.inProgress++;
        return x;
      };

      selected.forEach(x => {
        const t = x.task, e = x.employee, n = resolveNazim(e);
        counts[t.Status] = (counts[t.Status] || 0) + 1;
        if (x.overdue) counts.Overdue++;

        const isSelf = String(t.AssignedBy) === String(t.AssignedTo);
        if (isSelf) selfTasks++; else managerTasks++;
        if (t.Status !== 'Completed') {
          const tp = tmNormPriority_(t.Priority);
          byPriority[tp] = (byPriority[tp] || 0) + 1;
        }
        const createdDt = tmAsDate_(t.CreatedAt);
        const receivedDt = tmAsDate_(t.ReceivedAt);
        const completedDt = tmAsDate_(t.CompletedAt);
        const reopens = Number(t.ReopenCount) || 0;
        if (reopens > 0) { reopenedCount++; totalReopens += reopens; }

        if (!isSelf && createdDt && receivedDt && receivedDt.getTime() >= createdDt.getTime()) {
          ackHoursSum += (receivedDt.getTime() - createdDt.getTime()) / 3600000;
          ackCount++;
        }
        if (!isSelf && String(t.Status || 'Pending') === 'Pending' && !t.ReceivedAt) {
          counts.AwaitingConfirm++;
          awaitingItems.push(x);
          if (createdDt) {
            const waitHrs = (nowMs - createdDt.getTime()) / 3600000;
            if (waitHrs >= 24) unconfirmed24h++;
            if (waitHrs >= 48) unconfirmed48h++;
          }
        }

        const dueKey = x.due ? tmDayKey_(x.due) : '';
        if (dueKey) {
          const cd = calendarDays[dueKey] || (calendarDays[dueKey] = { total: 0, open: 0, overdue: 0, completed: 0, pending: 0, inProgress: 0 });
          cd.total++;
          if (t.Status === 'Completed') cd.completed++; else cd.open++;
          if (x.overdue) cd.overdue++;
          if (t.Status === 'Pending') cd.pending++;
          if (t.Status === 'In Progress') cd.inProgress++;
          if (upcomingByDate[dueKey]) {
            const up = upcomingByDate[dueKey];
            up.total++;
            if (t.Status === 'Completed') up.completed++; else up.open++;
            if (t.Status === 'Pending') up.pending++;
            if (t.Status === 'In Progress') up.inProgress++;
          }
          calCandidates.push({ rec: x, dueKey, isOpen: t.Status !== 'Completed', dist: Math.abs(new Date(dueKey + 'T00:00:00').getTime() - todayMs) });
        }
        if (t.Status === 'Completed') {
          const compKey = completedDt ? tmDayKey_(completedDt) : '';
          if (!dueKey || !compKey || compKey <= dueKey) completedOnTime++;
          else completedLate++;
          if (completedDt) {
            if (createdDt && completedDt.getTime() >= createdDt.getTime()) {
              leadDaysSum += (completedDt.getTime() - createdDt.getTime()) / 86400000;
              leadCount++;
            }
            const startDt = receivedDt || createdDt;
            if (startDt && completedDt.getTime() >= startDt.getTime()) {
              cycleDaysSum += (completedDt.getTime() - startDt.getTime()) / 86400000;
              cycleCount++;
            }
          }
        } else {
          if (createdDt) {
            const cDayMs = new Date(tmDayKey_(createdDt) + 'T00:00:00').getTime();
            const ageDays = Math.max(0, Math.round((todayMs - cDayMs) / 86400000));
            if (ageDays <= 3) ageBuckets.d0_3++;
            else if (ageDays <= 7) ageBuckets.d4_7++;
            else if (ageDays <= 14) ageBuckets.d8_14++;
            else ageBuckets.d15_plus++;
            if (!dueKey && ageDays > 7) staleNoDue++;
          }
          if (x.overdue) {
            const daysLate = dueKey ? Math.max(1, Math.round((todayMs - new Date(dueKey + 'T00:00:00').getTime()) / 86400000)) : 1;
            overdueItems.push({ rec: x, daysLate });
          } else if (!dueKey) {
            byDue['No due date']++;
          } else {
            const days = Math.round((new Date(dueKey + 'T00:00:00').getTime() - todayMs) / 86400000);
            if (days === 0) { byDue['Due today']++; dueTodayItems.push(x); }
            else if (days <= 7) byDue['Due within 7 days']++;
            else byDue['Due later']++;
          }
        }

        const created = tmAsDate_(t.CreatedAt);
        if (created) {
          const cKey = tmDayKey_(created);
          const m = cKey.slice(0, 7);
          byCreated[m] = (byCreated[m] || 0) + 1;
          weekly.forEach(wb => { if (cKey >= wb.startKey && cKey <= wb.endKey) wb.created++; });
        }
        const completed = tmAsDate_(t.CompletedAt);
        if (t.Status === 'Completed' && completed) {
          const fKey = tmDayKey_(completed);
          const m = fKey.slice(0, 7);
          byCompleted[m] = (byCompleted[m] || 0) + 1;
          weekly.forEach(wb => { if (fKey >= wb.startKey && fKey <= wb.endKey) wb.completed++; });
        }

        bump(byRegion, String(e.Region || t.Region || 'Unassigned'), x);
        bump(byState, String(e.State || t.State || 'Unassigned'), x);
        bump(byLocation, String(e.Division || t.Division || 'Unassigned'), x);
        bump(byRole, String(e.Role || 'Unassigned'), x);

        const empKey = String(e.EmpCode || t.AssignedTo);
        const empObj = bump(byEmployee, empKey, x);
        empObj.name = String(e.EmpName || empKey);
        empObj.code = empKey;
        empObj.role = String(e.Role || '');
        empObj.region = String(e.Region || t.Region || '');
        empObj.state = String(e.State || t.State || '');
        empObj.division = String(e.Division || t.Division || '');

        const mgrKey = String(n.EmpCode || 'Unassigned');
        const mgrObj = bump(byNazim, mgrKey, x);
        mgrObj.name = String(n.EmpName || 'Unassigned');
        mgrObj.code = mgrKey;
        mgrObj.role = String(n.Role || '');
      });

      const values = map => Object.keys(map).map(k => map[k]).sort((a, b) => b.open - a.open || b.total - a.total || a.label.localeCompare(b.label));
      const drill = selected.filter(x => !statusFilter || (statusFilter === 'Overdue' ? x.overdue : x.task.Status === statusFilter));
      drill.sort((a, b) => tmSortKey_(a.task).localeCompare(tmSortKey_(b.task)) || String(a.task.Title).localeCompare(String(b.task.Title)));

      const shapedById = {};
      const shapeOnce = async t => {
        const id = String(t.TaskID);
        if (!shapedById[id]) shapedById[id] = await tmShapeTask_(t, access, hier.byCode);
        return shapedById[id];
      };

      const offset = Math.max(0, Math.min(100000, Number(f.offset) || 0));
      const page = drill.slice(offset, offset + PAGE_SIZE);
      const shapedDrill = await Promise.all(page.map(x => shapeOnce(x.task)));

      overdueItems.sort((a, b) => b.daysLate - a.daysLate);
      const topOverdue = await Promise.all(overdueItems.slice(0, 6).map(async it => {
        const s = Object.assign({}, await shapeOnce(it.rec.task));
        s.DaysLate = it.daysLate;
        return s;
      }));
      const dueTodayList = await Promise.all(dueTodayItems.slice(0, 6).map(it => shapeOnce(it.task)));
      const awaitingConfirmList = await Promise.all(awaitingItems.slice(0, 6).map(it => shapeOnce(it.task)));

      calCandidates.sort((a, b) => (a.isOpen === b.isOpen ? (a.dist - b.dist || a.dueKey.localeCompare(b.dueKey)) : (a.isOpen ? -1 : 1)));
      const calendarTasks = await Promise.all(calCandidates.slice(0, 200).map(it => shapeOnce(it.rec.task)));

      const doneTotal = completedOnTime + completedLate;
      const onTimeRate = doneTotal ? Math.round(completedOnTime * 1000 / doneTotal) / 10 : (counts.Total ? Math.round((counts.Total - counts.Overdue) * 1000 / counts.Total) / 10 : null);

      const empList = values(byEmployee);
      const openVals = empList.map(e => e.open || 0);
      const avgOpen = empList.length ? Math.round((openVals.reduce((a, b) => a + b, 0) / empList.length) * 10) / 10 : 0;
      const maxOpen = openVals.length ? Math.max(...openVals) : 0;
      const overloadThreshold = Math.max(5, Math.ceil(avgOpen * 1.8));
      const heavyThreshold = Math.max(3, Math.ceil(avgOpen * 1.25));
      const workload = { avgOpen, maxOpen, overloadThreshold, overloadedCount: 0, heavyCount: 0, optimalCount: 0, idleCount: 0 };
      empList.forEach(e => {
        if ((e.open || 0) >= overloadThreshold || (e.overdue || 0) >= 3) { e.loadBand = 'overloaded'; workload.overloadedCount++; }
        else if ((e.open || 0) >= heavyThreshold) { e.loadBand = 'heavy'; workload.heavyCount++; }
        else if ((e.open || 0) > 0) { e.loadBand = 'optimal'; workload.optimalCount++; }
        else { e.loadBand = 'idle'; workload.idleCount++; }
      });

      const thisWeekBucket = weekly[weekly.length - 1] || { created: 0, completed: 0 };
      const netDeltaThisWeek = (thisWeekBucket.created || 0) - (thisWeekBucket.completed || 0);
      const netDelta6Weeks = weekly.reduce((s, w) => s + ((w.created || 0) - (w.completed || 0)), 0);
      const avgAckHours = ackCount ? Math.round((ackHoursSum / ackCount) * 10) / 10 : null;
      const avgCycleDays = cycleCount ? Math.round((cycleDaysSum / cycleCount) * 10) / 10 : null;
      const avgLeadDays = leadCount ? Math.round((leadDaysSum / leadCount) * 10) / 10 : null;
      const reopenRate = counts.Total ? Math.round(reopenedCount * 1000 / counts.Total) / 10 : 0;

      // Merge archived closed-month rollups into 6-month trend chart when viewing org-wide unfiltered Admin/HO dashboard
      const isOrgUnfiltered = (access.admin || access.headOffice)
        && !f.region && !f.state && !f.location && !f.role && !f.nazim && !f.employee && !priorityFilter;
      if (isOrgUnfiltered) {
        try {
          const monthlyStats = await memoGet('monthlyStats', async () => {
            const snap = await db.collection('stats').get();
            const out = {};
            snap.forEach(d => {
              const s = d.data() || {};
              if (s.month) out[String(s.month)] = s;
            });
            return out;
          });
          Object.keys(monthlyStats).forEach(m => {
            const s = monthlyStats[m];
            byCreated[m] = (byCreated[m] || 0) + (Number(s.created) || 0);
            byCompleted[m] = (byCompleted[m] || 0) + (Number(s.completed) || 0);
          });
        } catch (ignore) { /* stats optional */ }
      }

      return {
        ok: true,
        employeeOnly: false,
        fromCache: !!taskRes.fromCache,
        syncMode: taskRes.syncMode || 'active',
        asOf: tmStamp_(taskRes.fetchedAt || new Date()),
        counts,
        options,
        openTotal: (counts.Pending || 0) + (counts['In Progress'] || 0),
        completionRate: counts.Total ? Math.round(counts.Completed * 1000 / counts.Total) / 10 : 0,
        overdueRate: counts.Total ? Math.round(counts.Overdue * 1000 / counts.Total) / 10 : 0,
        summary: {
          dueThisWeek: (byDue['Due today'] || 0) + (byDue['Due within 7 days'] || 0),
          awaitingConfirm: counts.AwaitingConfirm,
          completedOnTime,
          completedLate,
          onTimeRate,
          selfTasks,
          managerTasks,
          avgAckHours,
          unconfirmed24h,
          unconfirmed48h,
          avgCycleDays,
          avgLeadDays,
          createdThisWeek: thisWeekBucket.created || 0,
          completedThisWeek: thisWeekBucket.completed || 0,
          netDeltaThisWeek,
          netDelta6Weeks,
          reopenedCount,
          totalReopens,
          reopenRate,
          staleNoDue
        },
        ageBuckets,
        workload,
        byRegion: values(byRegion).slice(0, 12),
        byState: values(byState).slice(0, 20),
        byLocation: values(byLocation).slice(0, 20),
        byRole: values(byRole).slice(0, 20),
        byEmployee: empList.slice(0, 50),
        byNazim: canFilterAll ? values(byNazim).slice(0, 12) : [],
        byPriority,
        due: byDue,
        weekly: weekly.map(w => ({ label: w.label, created: w.created, completed: w.completed })),
        trends: Array.from(new Set(Object.keys(byCreated).concat(Object.keys(byCompleted)))).sort().slice(-6).map(month => ({ month, created: byCreated[month] || 0, completed: byCompleted[month] || 0 })),
        topOverdue,
        dueTodayList,
        awaitingConfirmList,
        upcomingLoad,
        calendarDays,
        calendarTasks,
        drilldown: {
          status: statusFilter,
          total: drill.length,
          tasks: shapedDrill,
          hasMore: offset + PAGE_SIZE < drill.length,
          nextOffset: offset + PAGE_SIZE
        }
      };
    },

    // 12. Task Templates
    apiTaskTemplates: async function (token) {
      const { user } = await tmAuth_(token);
      const hier = await tmHierarchy_();
      const access = await tmAccess_(user);
      const codes = access.admin ? Object.keys(hier.byCode) : [String(user.EmpCode)].concat(Array.from(access.sub));
      const reach = new Set();
      codes.forEach(c => { const e = hier.byCode[c]; if (e && e.Active === 'Y' && e.Role) reach.add(e.Role); });
      if (user.Role) reach.add(String(user.Role).trim());

      const isManagerOrAdmin = !!(access.admin || access.headOffice || (hier.children[user.EmpCode] || []).length > 0);
      const allTemplates = (await tmTemplates_()).filter(t => t.active);
      const templates = isManagerOrAdmin
        ? allTemplates.map(t => ({ id: t.id, title: t.title, description: t.description, all: t.all || !t.roles.length, roles: (t.all || !t.roles.length) ? [] : t.roles }))
        : allTemplates.filter(t => t.all || !t.roles.length || t.roles.some(r => reach.has(r)))
            .map(t => ({ id: t.id, title: t.title, description: t.description, all: t.all || !t.roles.length, roles: (t.all || !t.roles.length) ? [] : t.roles.filter(r => reach.has(r)) }));
      return { ok: true, templates };
    },

    apiAdminTemplates: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const roles = await tmRoles_();
      return {
        ok: true,
        templates: await tmTemplates_(),
        roles: roles.filter(r => r.Active).map(r => r.Role).sort()
      };
    },

    apiSaveTemplate: async function (token, input) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      input = input || {};
      const id = tmClip_(input.id, 100);
      const title = tmClip_(input.title, 200);
      if (!title) throw new Error('Please enter a template title.');
      const description = tmClip_(input.description, 2000);

      const active = tmYN_(input.active);
      const all = input.all === true;
      const valid = {};
      (await tmRoles_()).forEach(r => { if (r.Active) valid[r.Role] = true; });
      const roles = Array.from(new Set((Array.isArray(input.roles) ? input.roles : []).map(x => tmClip_(x, 80)).filter(Boolean)));
      const bad = roles.filter(r => !valid[r]);
      if (!all && bad.length) throw new Error('These designations are unknown or switched off: ' + bad.join(', '));
      if (!all && !roles.length && active === 'Y') throw new Error('Choose at least one designation, or tick "All designations".');

      const allExisting = await tmTemplates_();
      if (allExisting.some(t => t.id !== id && t.title.toLowerCase() === title.toLowerCase())) {
        throw new Error('Another template already uses this title.');
      }

      const now = new Date();
      const tplId = id || tmId_('TPL');
      const rec = {
        TemplateID: tplId,
        Title: title,
        Description: description,
        Designations: all ? TM_TPL_ALL : JSON.stringify(roles),
        All: all,
        Roles: all ? [] : roles,
        Active: active,
        UpdatedAt: now
      };
      if (!id) { rec.CreatedBy = user.EmpCode; rec.CreatedAt = now; }

      await db.collection('taskTemplates').doc(tplId).set(rec, { merge: true });
      await tmAudit_(user.EmpCode, id ? 'TEMPLATE_UPDATE' : 'TEMPLATE_CREATE', tplId, { title, all, roles, active });
      return { ok: true, id: tplId, created: !id };
    },

    apiSetTemplateActive: async function (token, id, active) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const docRef = db.collection('taskTemplates').doc(tmClip_(id, 100));
      const snap = await docRef.get();
      if (!snap.exists) throw new Error('That template no longer exists.');
      const row = snap.data();
      if (tmYes_(active) && !row.All && !(Array.isArray(row.Roles) && row.Roles.length)) {
        throw new Error('Choose designations for this template before switching it on.');
      }
      await docRef.update({ Active: tmYN_(active), UpdatedAt: new Date() });
      await tmAudit_(user.EmpCode, 'TEMPLATE_ACTIVE', snap.id, { active: tmYN_(active) });
      return { ok: true };
    },

    apiDeleteTemplate: async function (token, id) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      await db.collection('taskTemplates').doc(tmClip_(id, 100)).delete();
      await tmAudit_(user.EmpCode, 'TEMPLATE_DELETE', id, {});
      return { ok: true };
    },

    apiBulkDeleteTemplates: async function (token, ids) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const wanted = Array.isArray(ids) ? Array.from(new Set(ids.map(x => tmClip_(x, 100)).filter(Boolean))) : [];
      if (!wanted.length || wanted.length > 200) throw new Error('Select between 1 and 200 templates.');

      const existing = await tmTemplates_();
      const byId = {};
      existing.forEach(t => { byId[t.id] = t; });

      const deletedIds = [];
      const failed = [];
      wanted.forEach(id => {
        if (!byId[id]) failed.push({ id, reason: 'Template no longer exists.' });
        else deletedIds.push(id);
      });
      if (!deletedIds.length) throw new Error(failed[0] ? failed[0].reason : 'No selected templates could be deleted.');

      for (let i = 0; i < deletedIds.length; i += 450) {
        const batch = db.batch();
        deletedIds.slice(i, i + 450).forEach(id => batch.delete(db.collection('taskTemplates').doc(id)));
        await batch.commit();
      }
      await tmAudit_(user.EmpCode, 'TEMPLATES_BULK_DELETE', 'taskTemplates', { count: deletedIds.length });
      return { ok: true, deleted: deletedIds.length, deletedIds, failed };
    },

    // 13. Mail, Digests, & Reminder Schedules
    apiMailStatus: async function (token) {
      await tmAuth_(token);
      return { ok: true, status: await tmMailStatusSummary_() };
    },

    apiMailOverview: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) {
        throw new Error('Mail center access is limited to administrator accounts.');
      }

      const [mail, cfg, schedSnap] = await Promise.all([
        tmMailStatusSummary_(),
        tmConfig_(),
        db.collection('reminderSchedule').get()
      ]);

      const schedule = [];
      schedSnap.forEach(d => {
        const s = d.data() || {};
        schedule.push({
          Role: String(s.Role || ''),
          Region: String(s.Region || ''),
          DayOfWeek: s.DayOfWeek === '' || s.DayOfWeek == null ? '' : Number(s.DayOfWeek),
          DayOfMonth: s.DayOfMonth === '' || s.DayOfMonth == null ? '' : Number(s.DayOfMonth),
          Active: tmYN_(s.Active)
        });
      });
      schedule.sort((a, b) => (b.Active === 'Y') - (a.Active === 'Y') || a.Role.localeCompare(b.Role) || a.Region.localeCompare(b.Region));

      const recentLogs = [];
      try {
        const logSnap = await db.collection('mailLog').limit(120).get();
        logSnap.forEach(d => {
          const x = d.data() || {};
          const dt = tmAsDate_(x.Timestamp);
          recentLogs.push({
            ts: dt ? dt.getTime() : 0,
            time: tmStamp_(x.Timestamp),
            type: String(x.Type || ''),
            toEmpCode: String(x.ToEmpCode || ''),
            toEmail: String(x.ToEmail || ''),
            subject: String(x.Subject || ''),
            result: String(x.Result || ''),
            error: String(x.Error || '')
          });
        });
        recentLogs.sort((a, b) => b.ts - a.ts);
      } catch (e) { /* ignore log read error */ }

      const queueItems = [];
      try {
        const qSnap = access.admin
          ? await db.collection('mailQueue').limit(100).get()
          : await db.collection('mailQueue').where('ToEmpCode', '==', access.code).limit(50).get();
        qSnap.forEach(d => {
          const x = d.data() || {};
          if (x.Status === 'SENT') return;
          const dt = tmAsDate_(x.CreatedAt);
          queueItems.push({
            ts: dt ? dt.getTime() : 0,
            time: tmStamp_(x.CreatedAt),
            type: String(x.Type || ''),
            toEmpCode: String(x.ToEmpCode || ''),
            toEmail: String(x.ToEmail || ''),
            subject: String(x.Subject || ''),
            status: String(x.Status || 'QUEUED'),
            attempts: Number(x.Attempts) || 0,
            error: String(x.LastError || '')
          });
        });
        queueItems.sort((a, b) => b.ts - a.ts);
      } catch (e) { /* ignore queue read error */ }

      return {
        ok: true,
        mail,
        config: {
          DAILY_RUN_HOUR: Number(cfg.DAILY_RUN_HOUR) || 9,
          ESCALATION_ENABLED: tmYN_(cfg.ESCALATION_ENABLED),
          EMAIL_GREETING: cfg.EMAIL_GREETING || TM_DEFAULTS.EMAIL_GREETING,
          EMAIL_SIGN_OFF: cfg.EMAIL_SIGN_OFF || TM_DEFAULTS.EMAIL_SIGN_OFF,
          relayConfigured: !!(window.EMAIL_CONFIG && window.EMAIL_CONFIG.appsScriptRelayUrl)
        },
        schedule,
        recentLogs: recentLogs.slice(0, 40),
        queueItems: queueItems.slice(0, 40)
      };
    },

    apiSendTaskMail: async function (token, id) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      const hier = await tmHierarchy_();
      const snap = await db.collection('tasks').doc(id).get();
      if (!snap.exists) throw new Error('Task no longer exists.');
      const t = snap.data();
      if (!tmCanSee_(access, t) || !tmCanRemind_(access, t)) throw new Error('You cannot send a reminder for this task.');

      const target = hier.byCode[String(t.AssignedTo)];
      if (!target || !tmIsEmail_(target.Email)) throw new Error('The assignee has no valid email address.');
      const cfg = await tmConfig_();
      const c = tmDigestContent_('TASK_ASSIGNMENT', [t], hier.byCode, cfg);
      const r = await tmLogAndSendMail_('ASSIGNMENT', [t.TaskID], target, c.title, c.html, c.text);
      return {
        ok: true,
        queued: !!r.queued,
        message: r.queued ? 'Mail relay is unavailable or quota reached; reminder queued.' : 'Reminder sent to ' + target.EmpName + '.'
      };
    },

    apiMailManagerOptions: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const h = await tmHierarchy_();
      const managers = Object.keys(h.byCode).map(c => h.byCode[c])
        .filter(m => m.Active === 'Y' && (h.children[m.EmpCode] || []).length)
        .map(m => ({ code: String(m.EmpCode), name: String(m.EmpName), email: String(m.Email || ''), employees: (h.children[m.EmpCode] || []).length }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { ok: true, managers };
    },

    apiSendTaskDigest: async function (token, audience, managerCodes, confirmRepeat) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      const admin = access.admin;
      if (!admin) throw new Error('Administrator access is required.');
      const h = await tmHierarchy_();
      const cfg = await tmConfig_();

      const allTasks = await tmFetchVisibleTasks_(access, 'team');
      const open = {};
      allTasks.forEach(t => { if (t.Status !== 'Completed') (open[String(t.AssignedTo)] = open[String(t.AssignedTo)] || []).push(t); });

      let type, recipients = [];
      if (audience === 'employees') {
        if (!admin && !(h.children[user.EmpCode] || []).length) throw new Error('Only an administrator or a Nazim with employees can email employee task summaries.');
        type = 'EMPLOYEE_TASK_DIGEST';
        const codes = admin ? Object.keys(h.byCode).filter(c => c !== String(user.EmpCode) && h.byCode[c].Active === 'Y') : Array.from(access.sub);
        recipients = codes.map(c => h.byCode[c]).filter(Boolean).map(person => ({ person, tasks: open[person.EmpCode] || [] }));
      } else if (audience === 'team') {
        if (!admin && !(h.children[user.EmpCode] || []).length) throw new Error('A Nazim account is required to prepare a combined team summary.');
        type = 'MANAGER_TASK_DIGEST';
        const tasks = [].concat(open[String(user.EmpCode)] || []);
        access.sub.forEach(c => (open[c] || []).forEach(t => tasks.push(t)));
        recipients = [{ person: user, tasks }];
      } else if (audience === 'managers') {
        if (!admin) throw new Error('Administrator access is required to email every Nazim.');
        type = 'MANAGER_TASK_DIGEST';
        const available = Object.keys(h.byCode).map(c => h.byCode[c]).filter(m => m.Active === 'Y' && (h.children[m.EmpCode] || []).length);
        const requested = Array.isArray(managerCodes) ? Array.from(new Set(managerCodes.map(String))) : available.map(m => String(m.EmpCode));
        if (!requested.length) throw new Error('Select at least one Nazim.');
        const byManagerCode = {};
        available.forEach(m => { byManagerCode[String(m.EmpCode)] = m; });
        const invalid = requested.filter(c => !byManagerCode[c]);
        if (invalid.length) throw new Error('Some selected Nazim codes are inactive or no longer manage employees: ' + invalid.slice(0, 10).join(', '));
        recipients = requested.map(c => byManagerCode[c]).map(m => {
          const codes = Object.keys(tmSubtreeFrom_(h.children, m.EmpCode, false));
          const tasks = [].concat(open[String(m.EmpCode)] || []);
          codes.forEach(c => (open[c] || []).forEach(t => tasks.push(t)));
          return { person: m, tasks };
        });
      } else {
        throw new Error('Unknown email audience.');
      }

      const today = tmDayKey_(new Date());
      const sentOrQueued = new Set();
      const allowRepeat = audience === 'managers' && admin && confirmRepeat === true;
      if (!allowRepeat) {
        const logSnap = await db.collection('mailLog').where('DayKey', '==', today).get();
        logSnap.forEach(d => { const x = d.data(); if (x.Type === type && x.Result === 'SENT') sentOrQueued.add(String(x.ToEmpCode)); });
      }

      const skipped = { noTasks: 0, noEmail: 0, alreadySent: 0 };
      let prepared = 0, sent = 0, queued = 0;

      for (const item of recipients) {
        const { person, tasks: owned } = item;
        if (!owned.length) { skipped.noTasks++; continue; }
        if (!tmIsEmail_(person.Email)) { skipped.noEmail++; continue; }
        if (!allowRepeat && sentOrQueued.has(String(person.EmpCode))) { skipped.alreadySent++; continue; }
        prepared++;
        const c = tmDigestContent_(type, owned, h.byCode, cfg);
        const mr = await tmLogAndSendMail_(type, owned.map(t => t.TaskID), person, c.title, c.html, c.text);
        if (mr.sent) sent++; else queued++;
        if (!allowRepeat) sentOrQueued.add(String(person.EmpCode));
      }

      await tmAudit_(user.EmpCode, 'MAIL_DIGEST_' + audience.toUpperCase(), '', { prepared, sent, queued, skipped });
      return { ok: true, prepared, sent, queued, skipped };
    },

    apiRunMailNow: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const qSnap = await db.collection('mailQueue').where('Status', '==', 'QUEUED').get();
      let sent = 0;
      for (const d of qSnap.docs) {
        const q = d.data();
        const res = await tmSendEmail_(q.ToEmail, q.Subject, q.BodyHtml, q.BodyText);
        if (res.ok) {
          await d.ref.update({ Status: 'SENT', LastError: '' });
          sent++;
        } else {
          await d.ref.update({ Attempts: (Number(q.Attempts) || 0) + 1, LastError: res.error || '' });
        }
      }
      return { ok: true, sent, newDigests: 0 };
    },

    apiRetryQueuedMailTomorrow: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const qSnap = await db.collection('mailQueue').where('Status', '==', 'FAILED').get();
      let retried = 0;
      const batch = db.batch();
      qSnap.forEach(d => {
        batch.update(d.ref, { Status: 'QUEUED', Attempts: 0, LastError: 'Retry requested by administrator.' });
        retried++;
      });
      if (retried) await batch.commit();
      return { ok: true, retried, message: retried ? `${retried} email(s) requeued.` : 'No failed emails needed retrying.' };
    },

    apiSendTestMail: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      if (!tmIsEmail_(user.Email)) throw new Error('Your admin account has no valid email address.');
      if (/@[^@]+\.(local|internal)$/i.test(String(user.Email).trim())) {
        throw new Error(`Your admin email (${user.Email}) is a placeholder address. Update it to a real email in Admin -> People first.`);
      }
      const cfg = await tmConfig_();
      const html = tmMailShell_(cfg, '<p><b>Result:</b> Firebase + Apps Script email relay is working.</p>', 'This is a test email from Task Management.');
      const res = await tmSendEmail_(user.Email, 'Test mail from ' + (cfg.APP_NAME || 'Task Management'), html, 'Test mail from Task Management.');
      if (!res.ok) throw new Error(res.error || 'Could not send test mail.');
      return { ok: true, message: 'Test email dispatched to ' + user.Email };
    },

    apiAdminSchedule: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const snap = await db.collection('reminderSchedule').get();
      const schedule = [];
      snap.forEach(d => {
        const s = d.data();
        schedule.push({
          Role: String(s.Role || ''),
          Region: String(s.Region || ''),
          DayOfWeek: s.DayOfWeek === '' || s.DayOfWeek == null ? '' : Number(s.DayOfWeek),
          DayOfMonth: s.DayOfMonth === '' || s.DayOfMonth == null ? '' : Number(s.DayOfMonth),
          Active: tmYN_(s.Active)
        });
      });
      const roles = await tmRoles_();
      const regions = await tmRegions_();
      return {
        ok: true,
        schedule,
        roles: roles.filter(r => r.Active).map(r => r.Role),
        regions: regions.filter(r => r.Active).map(r => r.Region)
      };
    },

    apiSaveSchedule: async function (token, items) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      if (!Array.isArray(items)) throw new Error('Nothing to save.');

      const validRoles = new Set((await tmRoles_()).map(r => r.Role));
      const validRegions = new Set((await tmRegions_()).map(r => r.Region));

      const clean = items.map((x, i) => {
        const dow = x.DayOfWeek === '' || x.DayOfWeek == null ? '' : Number(x.DayOfWeek);
        const dom = x.DayOfMonth === '' || x.DayOfMonth == null ? '' : Number(x.DayOfMonth);
        if (!validRoles.has(x.Role)) throw new Error(`Row ${i + 1}: choose a valid role.`);
        if (x.Region && !validRegions.has(x.Region)) throw new Error(`Row ${i + 1}: unknown region.`);
        if (dow === '' && dom === '') throw new Error(`Row ${i + 1}: choose a weekday or day of month.`);
        if (dow !== '' && (dow < 1 || dow > 7 || dow % 1)) throw new Error(`Row ${i + 1}: weekday must be 1..7.`);
        if (dom !== '' && (dom < 1 || dom > 31 || dom % 1)) throw new Error(`Row ${i + 1}: day of month must be 1..31.`);
        return { Role: x.Role, Region: x.Region || '', DayOfWeek: dow, DayOfMonth: dom, Active: tmYN_(x.Active) };
      });

      const oldSnap = await db.collection('reminderSchedule').get();
      const batch = db.batch();
      oldSnap.forEach(d => batch.delete(d.ref));
      clean.forEach((row, idx) => batch.set(db.collection('reminderSchedule').doc('sched-' + idx), row));
      await batch.commit();
      await tmAudit_(user.EmpCode, 'SCHEDULE_UPDATE', 'reminderSchedule', { count: clean.length });
      return { ok: true };
    },

    // 14. Admin Overview, Settings, People, Roles, Email Change Requests
    apiAdminOverview: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const cfg = await tmConfig_();
      const hier = await tmHierarchy_();
      const empCount = Object.keys(hier.byCode).filter(c => hier.byCode[c].Active === 'Y').length;

      // Reuse active delta-synced cache for pending/inProgress/overdue, and .count() for total Completed (avoids full collection scan)
      const [taskRes, completedTotal] = await Promise.all([
        tmGetVisibleTasks_(access, 'team'),
        (async () => {
          try {
            const q = db.collection('tasks').where('Status', '==', 'Completed');
            if (typeof q.count === 'function') {
              const agg = await q.count().get();
              return Number(agg.data().count) || 0;
            }
          } catch (ignore) {}
          return null;
        })()
      ]);

      const stats = { employees: empCount, people: empCount, tasks: 0, pending: 0, inProgress: 0, completed: 0, overdue: 0 };
      let recentCompleted = 0;
      (taskRes.tasks || []).forEach(t => {
        if (t.Status === 'Completed') recentCompleted++;
        else {
          if (t.Status === 'In Progress') stats.inProgress++; else stats.pending++;
          if (tmOverdue_(t.DueDate, t.Status)) stats.overdue++;
        }
      });
      stats.completed = completedTotal != null ? completedTotal : recentCompleted;
      stats.tasks = stats.pending + stats.inProgress + stats.completed;

      const mail = await tmMailStatusSummary_();
      const appUrl = (typeof window !== 'undefined' && window.location) ? window.location.href.split('#')[0].split('?')[0] : '';
      return {
        ok: true,
        mail,
        stats,
        urls: { system: 'https://console.firebase.google.com/project/' + window.FIREBASE_CONFIG.projectId + '/firestore', dashboard: 'https://console.firebase.google.com/project/' + window.FIREBASE_CONFIG.projectId + '/authentication', app: appUrl },
        timers: { daily: !!(window.EMAIL_CONFIG && window.EMAIL_CONFIG.appsScriptRelayUrl), dashboard: true },
        settings: {
          APP_NAME: cfg.APP_NAME,
          DAILY_RUN_HOUR: Number(cfg.DAILY_RUN_HOUR) || 9,
          SESSION_DAYS: Number(cfg.SESSION_DAYS) || 30,
          MIN_PASSWORD_LENGTH: Number(cfg.MIN_PASSWORD_LENGTH) || 8,
          ESCALATION_ENABLED: tmYN_(cfg.ESCALATION_ENABLED),
          ARCHIVE_AFTER_DAYS: Number(cfg.ARCHIVE_AFTER_DAYS) || 60,
          MAX_URGENT_TASKS: Number(cfg.MAX_URGENT_TASKS) || TM_DEFAULTS.MAX_URGENT_TASKS,
          MAX_HIGH_TASKS: Number(cfg.MAX_HIGH_TASKS) || TM_DEFAULTS.MAX_HIGH_TASKS,
          MAX_NORMAL_TASKS: cfg.MAX_NORMAL_TASKS === 0 || cfg.MAX_NORMAL_TASKS === '0' ? 0 : (Number(cfg.MAX_NORMAL_TASKS) || TM_DEFAULTS.MAX_NORMAL_TASKS),
          MAX_LOW_TASKS: cfg.MAX_LOW_TASKS === 0 || cfg.MAX_LOW_TASKS === '0' ? 0 : (Number(cfg.MAX_LOW_TASKS) || TM_DEFAULTS.MAX_LOW_TASKS),
          EMAIL_GREETING: cfg.EMAIL_GREETING || TM_DEFAULTS.EMAIL_GREETING,
          EMAIL_SIGN_OFF: cfg.EMAIL_SIGN_OFF || TM_DEFAULTS.EMAIL_SIGN_OFF
        },
        version: TM_VERSION,
        lastBackup: cfg.LAST_BACKUP || 'Never',
        lastArchive: cfg.ARCHIVE_AT ? tmStamp_(cfg.ARCHIVE_AT) : 'Never'
      };
    },

    apiSaveSettings: async function (token, s) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      s = s || {};
      const intVal = (key, label, min, max) => {
        const n = Number(s[key]);
        if (!isFinite(n) || n % 1 || n < min || n > max) throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
        return n;
      };
      const v = {
        APP_NAME: tmClip_(s.APP_NAME, 60),
        DAILY_RUN_HOUR: intVal('DAILY_RUN_HOUR', 'Reminder hour', 0, 23),
        SESSION_DAYS: intVal('SESSION_DAYS', 'Stay signed in (days)', 1, 180),
        MIN_PASSWORD_LENGTH: intVal('MIN_PASSWORD_LENGTH', 'Minimum password length', 6, 32),
        ESCALATION_ENABLED: tmYN_(s.ESCALATION_ENABLED),
        ARCHIVE_AFTER_DAYS: intVal('ARCHIVE_AFTER_DAYS', 'Archive completed tasks after (days)', 7, 365),
        MAX_URGENT_TASKS: intVal('MAX_URGENT_TASKS', 'Max open Urgent tasks per employee', 1, 20),
        MAX_HIGH_TASKS: intVal('MAX_HIGH_TASKS', 'Max open High tasks per employee', 1, 30),
        MAX_NORMAL_TASKS: intVal('MAX_NORMAL_TASKS', 'Max open Normal tasks per employee (0 = unlimited)', 0, 200),
        MAX_LOW_TASKS: intVal('MAX_LOW_TASKS', 'Max open Low tasks per employee (0 = unlimited)', 0, 200),
        EMAIL_GREETING: tmClip_(s.EMAIL_GREETING, 100) || TM_DEFAULTS.EMAIL_GREETING,
        EMAIL_SIGN_OFF: tmClip_(s.EMAIL_SIGN_OFF, 100) || TM_DEFAULTS.EMAIL_SIGN_OFF
      };
      if (!v.APP_NAME) throw new Error('Please enter an app name.');
      await db.collection('config').doc('app_config').set(v, { merge: true });
      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'SETTINGS_UPDATE', 'app_config', v);
      return { ok: true, timersReinstalled: false, settings: v };
    },

    apiAdminPeople: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const [hier, roles, regions, states, divisions] = await Promise.all([
        tmHierarchyLive_(),
        tmRolesLive_(),
        tmRegionsLive_(),
        tmStatesLive_(),
        tmDivisionsLive_()
      ]);
      const people = Object.values(hier.byCode).map(e => ({
        EmpCode: e.EmpCode, EmpName: e.EmpName, Nazim: e.Nazim, Division: e.Division,
        State: e.State || '', Region: e.Region, Role: e.Role, AppRole: e.AppRole || 'User',
        ViewAreaTasks: (e.AppRole && e.AppRole !== 'User') ? 'Y' : 'N',
        IsNazim: e.IsNazim === 'Y' ? 'Y' : 'N',
        Email: e.Email, Active: e.Active, LastLogin: tmStamp_(e.LastLogin)
      })).sort((a, b) => a.EmpName.localeCompare(b.EmpName));

      return {
        ok: true,
        people,
        roles: roles.filter(x => x.Active).map(x => x.Role),
        regions: regions.filter(x => x.Active).map(x => x.Region),
        indiaStates: TM_INDIA_STATES,
        states: states.filter(x => x.Active).map(x => ({ State: x.State, Region: x.Region })),
        divisions: divisions.filter(x => x.Active).map(x => ({ Division: x.Division, State: x.State, Region: x.Region })),
        appRoles: TM_APP_ROLES
      };
    },

    apiSavePerson: async function (token, input) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      input = input || {};
      const code = tmClip_(input.EmpCode, 30).toUpperCase();
      if (!code) throw new Error('Employee code is required.');

      const cfg = await tmConfig_();
      const hier = await tmHierarchyLive_();
      const existing = hier.byCode[code] || null;
      const isNew = !existing;

      const pRegion = tmClip_(input.Region, 60);
      const pState = tmClip_(input.State, 60);
      const pDivision = tmClip_(input.Division, 80);
      const p = {
        EmpCode: code,
        EmpName: tmClip_(input.EmpName, 100),
        Nazim: tmClip_(input.Nazim, 30).toUpperCase(),
        Division: pDivision,
        State: pState,
        Region: pRegion,
        Role: tmClip_(input.Role, 80),
        AppRole: tmDeriveAreaRole_(input.ViewAreaTasks, input.AppRole, pRegion, pState, pDivision),
        IsNazim: input.IsNazim === undefined ? (existing ? existing.IsNazim : 'N') : tmYN_(input.IsNazim),
        Email: tmClip_(input.Email, 254),
        Password: String(input.Password == null ? '' : input.Password),
        Active: isNew ? 'Y' : (input.Active === undefined ? existing.Active : tmYN_(input.Active))
      };

      const errs = await tmValidatePerson_(p, hier.byCode, cfg.MIN_PASSWORD_LENGTH);
      if (errs.length) throw new Error(errs.join('\n'));

      if (existing && (p.Active === 'N' || p.IsNazim === 'N')) {
        const activeTeam = Object.values(hier.byCode).filter(e => e.Nazim === code && e.Active === 'Y');
        if (p.Active === 'N' && existing.Active === 'Y') {
          if (code === user.EmpCode) throw new Error('You cannot switch off your own account.');
          if (activeTeam.length) {
            throw new Error(`This person still manages ${activeTeam.length} active employee(s). Reassign them to another Nazim first.`);
          }
        } else if (p.IsNazim === 'N' && activeTeam.length) {
          throw new Error(`This Nazim still manages ${activeTeam.length} active employee(s). Reassign them first before turning off Nazim.`);
        }
      }

      const authEmail = (existing && existing.AuthEmail) || authEmailFor_(code, p.Email);
      const data = {
        EmpCode: code,
        EmpName: p.EmpName,
        Nazim: p.Nazim,
        Division: p.Division,
        State: p.State,
        Region: p.Region,
        Role: p.Role,
        AppRole: p.AppRole,
        IsNazim: p.IsNazim,
        Email: p.Email,
        AuthEmail: authEmail,
        Active: p.Active,
        MustChangePassword: 'N',
        SessionVersion: existing ? String(existing.SessionVersion || '1') : '1'
      };

      if (isNew || !existing.AuthUid) {
        if (!p.Password || p.Password.length < 6) {
          throw new Error('Please enter an initial password of at least 6 characters.');
        }
        try {
          data.AuthUid = await createAuthUserAsAdmin_(authEmail, p.Password);
        } catch (err) {
          throw new Error(mapAuthError_(err));
        }
        data.CreatedAt = new Date();
      } else {
        data.AuthUid = existing.AuthUid;
        if (p.Active === 'N' && existing.Active === 'Y') {
          data.SessionVersion = tmId_('v');
        }
        if (p.Password) {
          if (code === user.EmpCode) {
            await fbAuth.currentUser.updatePassword(p.Password);
            if (window.CryptoVault) await window.CryptoVault.rewrapOnPasswordChange(db, code, p.Password);
          } else {
            await fbAuth.sendPasswordResetEmail(authEmail).catch(() => {});
            throw new Error('Existing users reset passwords via a secure email link. A password-reset email was sent to ' + authEmail + '.');
          }
        }
      }

      await db.collection('employees').doc(code).set(data, { merge: true });
      const roles = await tmRoles_();
      if (data.AuthUid) {
        await syncUserMapping_(data.AuthUid, data, roles, authEmail);
      }
      if ((isNew || !existing.AuthUid) && p.Password && window.CryptoVault && window.CryptoVault.provisionUserKey) {
        await window.CryptoVault.provisionUserKey(db, code, p.Password).catch(() => {});
      }

      // If Nazim or location changed on an existing employee, update State/Region/Division & WatcherCodes on their open tasks
      if (existing && (existing.Nazim !== p.Nazim || existing.Region !== p.Region || existing.State !== p.State || existing.Division !== p.Division)) {
        memoClear({ clearDirIdb: true });
        const freshHier = await tmHierarchyLive_();
        const taskSnap = await db.collection('tasks').where('AssignedTo', '==', code).where('Status', 'in', ['Pending', 'In Progress']).get();
        const batch = db.batch();
        let count = 0;
        const srvTs = tmServerTs_();
        taskSnap.forEach(d => {
          const t = d.data();
          if (t.Status !== 'Completed') {
            batch.update(d.ref, {
              Region: p.Region,
              State: p.State,
              Division: p.Division,
              WatcherCodes: getWatcherCodes_(code, t.AssignedBy, freshHier),
              UpdatedAt: srvTs
            });
            count++;
          }
        });
        if (count) await batch.commit().catch(() => {});
      }

      // If this user is an active Area Admin, wrap open encrypted tasks in their area for them (best effort)
      if (p.Active === 'Y' && p.AppRole !== 'User' && window.CryptoVault && window.CryptoVault.isUnlocked(user.EmpCode)) {
        try {
          const keySnap = await db.collection('userKeys').doc(code).get();
          const targetJwk = keySnap.exists && keySnap.data().publicKeyJwk;
          if (targetJwk) {
            const q = p.AppRole === 'Region Admin'
              ? db.collection('tasks').where('Region', '==', p.Region)
              : p.AppRole === 'State Admin'
                ? db.collection('tasks').where('Region', '==', p.Region).where('State', '==', p.State)
                : db.collection('tasks').where('Region', '==', p.Region).where('State', '==', p.State).where('Division', '==', p.Division);
            const tSnap = await q.get();
            const kb = db.batch();
            let kCnt = 0;
            for (const d of tSnap.docs) {
              const t = d.data();
              if (!t.IsConfidential || !t.KeyEnvelopes || t.KeyEnvelopes[code]) continue;
              try {
                const dek = await window.CryptoVault.unwrapDekFromEnvelopes(t.KeyEnvelopes, user.EmpCode);
                if (!dek) continue;
                const wrapped = await window.CryptoVault.wrapDekForRecipients(dek, { [code]: targetJwk });
                if (wrapped && wrapped[code]) {
                  const nextEnv = Object.assign({}, t.KeyEnvelopes, { [code]: wrapped[code] });
                  const nextAllowed = Array.from(new Set((t.AllowedCodes || []).concat([code])));
                  kb.update(d.ref, { KeyEnvelopes: nextEnv, AllowedCodes: nextAllowed });
                  kCnt++;
                }
              } catch (ignore) {}
            }
            if (kCnt) await kb.commit().catch(() => {});
          }
        } catch (ignore) {}
      }

      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, isNew ? 'PERSON_ADD' : 'PERSON_UPDATE', code, {});
      return { ok: true, created: isNew };
    },

    apiDeletePerson: async function (token, empCode) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const code = tmClip_(empCode, 30).toUpperCase();
      if (!code) throw new Error('Employee code is required.');
      if (code === String(user.EmpCode).toUpperCase()) throw new Error('You cannot delete your own account.');
      if (code === 'ADMIN') throw new Error('The primary ADMIN account cannot be deleted.');

      const hier = await tmHierarchyLive_();
      const target = hier.byCode[code];
      if (!target) throw new Error('Employee not found.');

      const reports = Object.values(hier.byCode).filter(e => String(e.Nazim || '').toUpperCase() === code);
      if (reports.length) {
        throw new Error(`This person still has ${reports.length} assigned report(s). Reassign their Nazim first.`);
      }

      const taskSnap = await db.collection('tasks')
        .where('AssignedTo', '==', code)
        .where('Status', 'in', ['Pending', 'In Progress'])
        .limit(1)
        .get();
      if (!taskSnap.empty) {
        throw new Error('This person still has open task(s). Reassign, complete, or delete their open tasks first.');
      }

      const batch = db.batch();
      batch.delete(db.collection('employees').doc(code));
      batch.delete(db.collection('authLookup').doc(code));
      batch.delete(db.collection('userKeys').doc(code));
      if (target.AuthUid) {
        batch.delete(db.collection('users').doc(target.AuthUid));
      }
      await batch.commit();

      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'PERSON_DELETE', code, { name: target.EmpName });
      return { ok: true, EmpCode: code, message: `${target.EmpName} (${code}) removed.` };
    },

    apiDeactivatePerson: async function (token, empCode) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const code = tmClip_(empCode, 30).toUpperCase();
      if (!code) throw new Error('Employee code is required.');
      if (code === String(user.EmpCode).toUpperCase()) throw new Error('You cannot deactivate your own account.');
      if (code === 'ADMIN') throw new Error('The primary ADMIN account cannot be deactivated.');

      const hier = await tmHierarchyLive_();
      const target = hier.byCode[code];
      if (!target) throw new Error('Employee not found.');

      const batch = db.batch();
      batch.update(db.collection('employees').doc(code), { Active: 'N' });
      if (target.AuthUid) {
        batch.update(db.collection('users').doc(target.AuthUid), { Active: 'N' });
      }
      await batch.commit();

      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'PERSON_DEACTIVATE', code, { name: target.EmpName });
      return { ok: true, EmpCode: code, message: `${target.EmpName} (${code}) marked inactive.` };
    },

    apiBulkDeletePeople: async function (token, empCodes) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const wanted = Array.isArray(empCodes)
        ? Array.from(new Set(empCodes.map(c => tmClip_(c, 30).toUpperCase()).filter(Boolean)))
        : [];
      if (!wanted.length || wanted.length > 100) throw new Error('Select between 1 and 100 people.');

      const meCode = String(user.EmpCode || '').toUpperCase();
      const hier = await tmHierarchyLive_();
      const failed = [];
      const preEligible = [];

      wanted.forEach(code => {
        if (code === meCode) { failed.push({ id: code, reason: 'You cannot delete your own account.' }); return; }
        if (code === 'ADMIN') { failed.push({ id: code, reason: 'The primary ADMIN account cannot be deleted.' }); return; }
        if (!hier.byCode[code]) { failed.push({ id: code, reason: 'Employee not found.' }); return; }
        preEligible.push(code);
      });

      const noOpenTasks = [];
      for (let i = 0; i < preEligible.length; i += 20) {
        const chunk = preEligible.slice(i, i + 20);
        const snaps = await Promise.all(chunk.map(code =>
          db.collection('tasks')
            .where('AssignedTo', '==', code)
            .where('Status', 'in', ['Pending', 'In Progress'])
            .limit(1)
            .get()
        ));
        snaps.forEach((snap, idx) => {
          const code = chunk[idx];
          if (!snap.empty) failed.push({ id: code, reason: `${code} still has open task(s).` });
          else noOpenTasks.push(code);
        });
      }

      // Iteratively peel leaves so a manager + all their reports selected together delete cleanly
      const allEmps = Object.values(hier.byCode);
      const deletedSet = new Set();
      let remaining = noOpenTasks.slice();
      let progressed = true;
      while (progressed && remaining.length) {
        progressed = false;
        const nextRemaining = [];
        for (const code of remaining) {
          const blockingReports = allEmps.filter(e => String(e.Nazim || '').toUpperCase() === code && !deletedSet.has(e.EmpCode));
          if (!blockingReports.length) {
            deletedSet.add(code);
            progressed = true;
          } else {
            nextRemaining.push(code);
          }
        }
        remaining = nextRemaining;
      }
      remaining.forEach(code => {
        failed.push({ id: code, reason: `${code} still has assigned report(s) that were not deleted.` });
      });

      const deletedCodes = Array.from(deletedSet);
      if (!deletedCodes.length) {
        throw new Error(failed[0] ? failed[0].reason : 'No selected people could be deleted.');
      }

      const ops = [];
      deletedCodes.forEach(code => {
        const target = hier.byCode[code];
        ops.push(db.collection('employees').doc(code));
        ops.push(db.collection('authLookup').doc(code));
        ops.push(db.collection('userKeys').doc(code));
        if (target && target.AuthUid) ops.push(db.collection('users').doc(target.AuthUid));
      });
      for (let i = 0; i < ops.length; i += 450) {
        const batch = db.batch();
        ops.slice(i, i + 450).forEach(ref => batch.delete(ref));
        await batch.commit();
      }

      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'PEOPLE_BULK_DELETE', 'employees', { count: deletedCodes.length, codes: deletedCodes });
      return {
        ok: true,
        deleted: deletedCodes.length,
        deletedCodes,
        failed,
        message: `${deletedCodes.length} person(s) removed.`
      };
    },

    apiSendPasswordReset: async function (token, empCode) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const snap = await db.collection('employees').doc(String(empCode).toUpperCase()).get();
      if (!snap.exists) throw new Error('Employee not found.');
      const targetEmail = snap.data().AuthEmail || snap.data().Email;
      if (!targetEmail) throw new Error('This employee does not have a valid email address.');
      await fbAuth.sendPasswordResetEmail(targetEmail);
      return { ok: true, message: 'Password reset link sent to ' + targetEmail };
    },

    apiAdminRoles: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const [roles, h] = await Promise.all([tmRolesLive_(), tmHierarchyLive_()]);
      const inUse = {};
      Object.keys(h.byCode).forEach(c => {
        if (h.byCode[c].Active === 'Y' && h.byCode[c].Role) inUse[h.byCode[c].Role] = (inUse[h.byCode[c].Role] || 0) + 1;
      });
      return { ok: true, roles, inUse };
    },

    apiSaveRoles: async function (token, roles) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      if (!Array.isArray(roles)) throw new Error('Nothing to save.');

      const seen = {};
      const clean = roles.map(r => ({
        Role: tmClip_(r.Role, 80),
        ParentRole: tmClip_(r.ParentRole, 80),
        Level: Number(r.Level) || 0,
        Chain: tmClip_(r.Chain || 'Custom', 30) || 'Custom',
        IsHeadOffice: tmYes_(r.IsHeadOffice),
        IsAdmin: tmYes_(r.IsAdmin),
        Active: tmYes_(r.Active)
      }));

      clean.forEach((r, i) => {
        if (!r.Role) throw new Error(`Row ${i + 1}: role name is empty.`);
        if (seen[r.Role.toLowerCase()]) throw new Error(`The role "${r.Role}" appears twice.`);
        seen[r.Role.toLowerCase()] = true;
      });

      const roleNameSet = new Set(clean.map(r => r.Role));
      const parentMap = {};
      clean.forEach(r => {
        if (r.ParentRole === r.Role) throw new Error(`Role "${r.Role}" cannot report to itself.`);
        if (r.ParentRole && !roleNameSet.has(r.ParentRole)) throw new Error(`Parent role "${r.ParentRole}" for "${r.Role}" does not exist.`);
        parentMap[r.Role] = r.ParentRole || '';
      });
      const roleCycle = tmFindCycle_(parentMap);
      if (roleCycle) throw new Error('Role hierarchy loop: ' + roleCycle.join(' -> ') + ' -> ' + roleCycle[0] + '.');

      // Compute tree depth as Level if not explicitly ordered (1 = top level)
      const depthOf = (name, trail = new Set()) => {
        if (!name || trail.has(name)) return 1;
        trail.add(name);
        const p = parentMap[name];
        return p ? 1 + depthOf(p, trail) : 1;
      };
      clean.forEach(r => {
        if (!r.Level || r.ParentRole) r.Level = depthOf(r.Role);
      });

      const h = await tmHierarchyLive_();
      const inUse = {};
      Object.keys(h.byCode).forEach(c => {
        if (h.byCode[c].Active === 'Y') inUse[h.byCode[c].Role] = (inUse[h.byCode[c].Role] || 0) + 1;
      });

      Object.keys(inUse).forEach(name => {
        const r = clean.find(x => x.Role === name);
        if (!r) throw new Error(`The role "${name}" is used by ${inUse[name]} employee(s) and cannot be removed.`);
        if (!r.Active) throw new Error(`The role "${name}" is used by ${inUse[name]} employee(s) and cannot be switched off.`);
      });

      const adminRoleNames = new Set(clean.filter(r => r.Active && r.IsAdmin).map(r => r.Role));
      const hasAdmin = Object.keys(h.byCode).some(c => h.byCode[c].Active === 'Y' && adminRoleNames.has(h.byCode[c].Role));
      if (!hasAdmin) throw new Error('At least one active employee must keep an administrator role.');

      const existingSnap = await db.collection('roles').get();
      const batch = db.batch();
      const keepSet = new Set(clean.map(r => r.Role));
      existingSnap.forEach(d => { if (!keepSet.has(d.id)) batch.delete(d.ref); });
      clean.forEach(r => batch.set(db.collection('roles').doc(r.Role), r));
      await batch.commit();

      // Sync IsAdmin / IsHeadOffice to /users/{uid}
      const usersSnap = await db.collection('users').get();
      const uBatch = db.batch();
      let uChanged = 0;
      usersSnap.forEach(d => {
        const u = d.data();
        const roleObj = clean.find(x => x.Role === u.Role && x.Active);
        if (roleObj) {
          const wantAdmin = u.Role === 'Admin' || u.Role === 'System Admin' || roleObj.IsAdmin;
          const wantHO = wantAdmin || roleObj.IsHeadOffice;
          if (u.IsAdmin !== wantAdmin || u.IsHeadOffice !== wantHO) {
            uBatch.update(d.ref, { IsAdmin: wantAdmin, IsHeadOffice: wantHO, UpdatedAt: new Date() });
            uChanged++;
          }
        }
      });
      if (uChanged) await uBatch.commit();

      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'ROLES_UPDATE', 'roles', { count: clean.length });
      return { ok: true };
    },

    apiBulkDeleteRoles: async function (token, roleNames) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const wanted = Array.isArray(roleNames)
        ? Array.from(new Set(roleNames.map(r => tmClip_(r, 80)).filter(Boolean)))
        : [];
      if (!wanted.length || wanted.length > 200) throw new Error('Select between 1 and 200 roles.');

      const [rolesList, h] = await Promise.all([tmRolesLive_(), tmHierarchyLive_()]);
      const byName = {};
      rolesList.forEach(r => { byName[r.Role] = r; });

      const inUse = {};
      Object.keys(h.byCode).forEach(c => {
        if (h.byCode[c].Active === 'Y' && h.byCode[c].Role) inUse[h.byCode[c].Role] = (inUse[h.byCode[c].Role] || 0) + 1;
      });

      const failed = [];
      const deletedNames = [];
      wanted.forEach(name => {
        if (!byName[name]) { failed.push({ id: name, reason: `Role "${name}" not found.` }); return; }
        if (name === 'Admin') { failed.push({ id: name, reason: 'The Admin role cannot be deleted.' }); return; }
        if (inUse[name]) { failed.push({ id: name, reason: `Role "${name}" is used by ${inUse[name]} employee(s).` }); return; }
        deletedNames.push(name);
      });

      if (!deletedNames.length) {
        throw new Error(failed[0] ? failed[0].reason : 'No selected roles could be deleted.');
      }

      const deletedSet = new Set(deletedNames);
      const surviving = rolesList.filter(r => !deletedSet.has(r.Role)).map(r => Object.assign({}, r));
      const adminRoleNames = new Set(surviving.filter(r => r.Active && (r.IsAdmin || r.Role === 'Admin' || r.Role === 'System Admin')).map(r => r.Role));
      const hasAdmin = Object.keys(h.byCode).some(c => h.byCode[c].Active === 'Y' && adminRoleNames.has(h.byCode[c].Role));
      if (!hasAdmin) throw new Error('At least one active employee must keep an administrator role.');

      const parentMap = {};
      surviving.forEach(r => {
        if (r.ParentRole && deletedSet.has(r.ParentRole)) r.ParentRole = '';
        parentMap[r.Role] = r.ParentRole || '';
      });
      const depthOf = (name, trail = new Set()) => {
        if (!name || trail.has(name)) return 1;
        trail.add(name);
        const p = parentMap[name];
        return p ? 1 + depthOf(p, trail) : 1;
      };

      const ops = [];
      deletedNames.forEach(name => ops.push({ type: 'del', ref: db.collection('roles').doc(name) }));
      surviving.forEach(r => {
        const nextLevel = r.ParentRole ? depthOf(r.Role) : 1;
        const orig = byName[r.Role];
        if (orig && (orig.ParentRole !== r.ParentRole || Number(orig.Level || 1) !== nextLevel)) {
          ops.push({ type: 'set', ref: db.collection('roles').doc(r.Role), data: Object.assign({}, r, { Level: nextLevel }) });
        }
      });

      for (let i = 0; i < ops.length; i += 450) {
        const batch = db.batch();
        ops.slice(i, i + 450).forEach(op => {
          if (op.type === 'del') batch.delete(op.ref);
          else batch.set(op.ref, op.data, { merge: true });
        });
        await batch.commit();
      }

      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'ROLES_BULK_DELETE', 'roles', { count: deletedNames.length, roles: deletedNames });
      return { ok: true, deleted: deletedNames.length, deletedNames, failed };
    },

    // 14a. Locations Hierarchy (India -> Region -> State -> Division)
    apiAdminLocations: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const [regions, states, divisions] = await Promise.all([tmRegionsLive_(), tmStatesLive_(), tmDivisionsLive_()]);
      return { ok: true, regions, states, divisions, indiaStates: TM_INDIA_STATES };
    },

    apiDeleteLocation: async function (token, kind, id) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const [hier, regions, states, divisions] = await Promise.all([tmHierarchyLive_(), tmRegionsLive_(), tmStatesLive_(), tmDivisionsLive_()]);
      const emps = Object.values(hier.byCode);

      if (kind === 'region') {
        const reg = regions.find(r => (r.id || r.Region) === id || r.Region === id);
        if (!reg) return { ok: true };
        if (states.some(s => s.Region === reg.Region)) throw new Error(`Remove states under "${reg.Region}" before deleting this Region.`);
        if (emps.some(e => e.Region === reg.Region)) throw new Error(`Employees are assigned to Region "${reg.Region}".`);
        await db.collection('regions').doc(reg.id || reg.Region).delete();
      } else if (kind === 'state') {
        const st = states.find(s => s.id === id);
        if (!st) return { ok: true };
        if (divisions.some(d => d.Region === st.Region && d.State === st.State)) throw new Error(`Remove divisions under "${st.State}" before deleting this State.`);
        if (emps.some(e => e.Region === st.Region && e.State === st.State)) throw new Error(`Employees are assigned to State "${st.State}".`);
        await db.collection('states').doc(st.id).delete();
      } else if (kind === 'division') {
        const dv = divisions.find(d => d.id === id);
        if (!dv) return { ok: true };
        if (emps.some(e => e.Region === dv.Region && e.State === dv.State && e.Division === dv.Division)) throw new Error(`Employees are assigned to Division "${dv.Division}".`);
        await db.collection('divisions').doc(dv.id).delete();
      } else {
        throw new Error('Unknown location type.');
      }
      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'LOCATION_DELETE', kind + ':' + id, {});
      return { ok: true };
    },

    apiBulkDeleteLocations: async function (token, items) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      if (!Array.isArray(items) || !items.length || items.length > 300) {
        throw new Error('Select between 1 and 300 locations.');
      }

      const [hier, regions, states, divisions] = await Promise.all([
        tmHierarchyLive_(),
        tmRegionsLive_(),
        tmStatesLive_(),
        tmDivisionsLive_()
      ]);
      const emps = Object.values(hier.byCode);

      const wantDivs = [];
      const wantStates = [];
      const wantRegions = [];
      const seenKeys = new Set();
      items.forEach(it => {
        const kind = String(it && it.kind || '');
        const id = String(it && it.id || '');
        if (!kind || !id) return;
        const key = kind + ':' + id;
        if (seenKeys.has(key)) return;
        seenKeys.add(key);
        if (kind === 'division') wantDivs.push({ kind, id, key });
        else if (kind === 'state') wantStates.push({ kind, id, key });
        else if (kind === 'region') wantRegions.push({ kind, id, key });
      });

      const deletedRefs = [];
      const deletedKeys = [];
      const failed = [];
      const deletedDivIds = new Set();
      const deletedStateIds = new Set();

      // 1. Divisions first
      wantDivs.forEach(it => {
        const dv = divisions.find(d => d.id === it.id);
        if (!dv) { failed.push({ id: it.key, reason: 'Division not found.' }); return; }
        if (emps.some(e => e.Region === dv.Region && e.State === dv.State && e.Division === dv.Division)) {
          failed.push({ id: it.key, reason: `Employees are assigned to Division "${dv.Division}".` });
          return;
        }
        deletedDivIds.add(dv.id);
        deletedRefs.push(db.collection('divisions').doc(dv.id));
        deletedKeys.push(it.key);
      });

      // 2. States next (ignoring divisions deleted above)
      const survivingDivs = divisions.filter(d => !deletedDivIds.has(d.id));
      wantStates.forEach(it => {
        const st = states.find(s => s.id === it.id);
        if (!st) { failed.push({ id: it.key, reason: 'State not found.' }); return; }
        if (survivingDivs.some(d => d.Region === st.Region && d.State === st.State)) {
          failed.push({ id: it.key, reason: `Remove divisions under "${st.State}" first.` });
          return;
        }
        if (emps.some(e => e.Region === st.Region && e.State === st.State)) {
          failed.push({ id: it.key, reason: `Employees are assigned to State "${st.State}".` });
          return;
        }
        deletedStateIds.add(st.id);
        deletedRefs.push(db.collection('states').doc(st.id));
        deletedKeys.push(it.key);
      });

      // 3. Regions last (ignoring states deleted above)
      const survivingStates = states.filter(s => !deletedStateIds.has(s.id));
      wantRegions.forEach(it => {
        const reg = regions.find(r => (r.id || r.Region) === it.id || r.Region === it.id);
        if (!reg) { failed.push({ id: it.key, reason: 'Region not found.' }); return; }
        if (survivingStates.some(s => s.Region === reg.Region)) {
          failed.push({ id: it.key, reason: `Remove states under "${reg.Region}" first.` });
          return;
        }
        if (emps.some(e => e.Region === reg.Region)) {
          failed.push({ id: it.key, reason: `Employees are assigned to Region "${reg.Region}".` });
          return;
        }
        deletedRefs.push(db.collection('regions').doc(reg.id || reg.Region));
        deletedKeys.push(it.key);
      });

      if (!deletedRefs.length) {
        throw new Error(failed[0] ? failed[0].reason : 'No selected locations could be deleted.');
      }

      for (let i = 0; i < deletedRefs.length; i += 450) {
        const batch = db.batch();
        deletedRefs.slice(i, i + 450).forEach(ref => batch.delete(ref));
        await batch.commit();
      }

      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'LOCATIONS_BULK_DELETE', 'locations', { count: deletedKeys.length });
      return { ok: true, deleted: deletedKeys.length, deletedKeys, failed };
    },

    apiClearUnusedLocations: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const [hier, regions, states, divisions] = await Promise.all([tmHierarchyLive_(), tmRegionsLive_(), tmStatesLive_(), tmDivisionsLive_()]);
      const emps = Object.values(hier.byCode);
      const batch = db.batch();
      let removed = 0;

      const keptDivs = [];
      divisions.forEach(d => {
        const used = emps.some(e => e.Region === d.Region && e.State === d.State && e.Division === d.Division);
        if (!used) { batch.delete(db.collection('divisions').doc(d.id)); removed++; }
        else keptDivs.push(d);
      });
      const keptStates = [];
      states.forEach(s => {
        const used = keptDivs.some(d => d.Region === s.Region && d.State === s.State) || emps.some(e => e.Region === s.Region && e.State === s.State);
        if (!used) { batch.delete(db.collection('states').doc(s.id)); removed++; }
        else keptStates.push(s);
      });
      regions.forEach(r => {
        const used = keptStates.some(s => s.Region === r.Region) || emps.some(e => e.Region === r.Region);
        if (!used) { batch.delete(db.collection('regions').doc(r.id || r.Region)); removed++; }
      });

      if (removed) await batch.commit();
      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'LOCATIONS_CLEANUP', 'locations', { removed });
      return { ok: true, removed };
    },

    apiSaveLocation: async function (token, kind, input) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      input = input || {};
      const active = input.Active === undefined ? true : tmYes_(input.Active);
      const now = new Date();

      if (kind === 'region') {
        const reg = tmClip_(input.Region, 60);
        if (!reg) throw new Error('Region name is required.');
        const id = input.id || reg;
        await db.collection('regions').doc(id).set({ Region: reg, Country: 'India', Active: active, UpdatedAt: now }, { merge: true });
        memoClear({ clearDirIdb: true });
        await tmRebuildDirectoryDoc_();
        await tmAudit_(user.EmpCode, 'LOCATION_SAVE', 'region:' + reg, { active });
        return { ok: true };
      }

      if (kind === 'state') {
        const reg = tmClip_(input.Region, 60);
        const st = tmClip_(input.State, 60);
        if (!reg) throw new Error('Select a parent Region first.');
        if (!st) throw new Error('State name is required.');
        const regions = await tmRegionsLive_();
        if (!regions.some(r => r.Region === reg)) throw new Error(`Region "${reg}" does not exist.`);
        const id = input.id || tmLocDocId_([reg, st]);
        await db.collection('states').doc(id).set({ Region: reg, State: st, Active: active, UpdatedAt: now }, { merge: true });
        memoClear({ clearDirIdb: true });
        await tmRebuildDirectoryDoc_();
        await tmAudit_(user.EmpCode, 'LOCATION_SAVE', 'state:' + st, { region: reg, active });
        return { ok: true };
      }

      if (kind === 'division') {
        const reg = tmClip_(input.Region, 60);
        const st = tmClip_(input.State, 60);
        const div = tmClip_(input.Division, 80);
        if (!reg) throw new Error('Select a parent Region first.');
        if (!st) throw new Error('Select a parent State first.');
        if (!div) throw new Error('Division name is required.');
        const states = await tmStatesLive_();
        if (!states.some(s => s.Region === reg && s.State === st)) throw new Error(`State "${st}" under Region "${reg}" does not exist.`);
        const id = input.id || tmLocDocId_([reg, st, div]);
        await db.collection('divisions').doc(id).set({ Region: reg, State: st, Division: div, Active: active, UpdatedAt: now }, { merge: true });
        memoClear({ clearDirIdb: true });
        await tmRebuildDirectoryDoc_();
        await tmAudit_(user.EmpCode, 'LOCATION_SAVE', 'division:' + div, { region: reg, state: st, active });
        return { ok: true };
      }

      throw new Error('Unknown location type.');
    },

    // 14b. Master Bulk Import (People, Roles, Task Templates, Locations)
    apiImportMeta: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      const [cfg, hier, roles, regions, states, divisions, tpls] = await Promise.all([
        tmConfigLive_(),
        tmHierarchyLive_(),
        tmRolesLive_(),
        tmRegionsLive_(),
        tmStatesLive_(),
        tmDivisionsLive_(),
        tmTemplates_()
      ]);
      return {
        ok: true,
        minPasswordLength: Math.min(Number(cfg.MIN_PASSWORD_LENGTH) || 8, 6),
        roles: roles.filter(r => r.Active).map(r => r.Role),
        allRoleNames: roles.map(r => r.Role),
        appRoles: TM_APP_ROLES,
        indiaStates: TM_INDIA_STATES,
        regions: regions.filter(r => r.Active).map(r => r.Region),
        states: states.filter(s => s.Active).map(s => ({ State: s.State, Region: s.Region })),
        divisions: divisions.filter(d => d.Active).map(d => ({ Division: d.Division, State: d.State, Region: d.Region })),
        existingCodes: Object.keys(hier.byCode),
        activeCodes: Object.values(hier.byCode).filter(e => e.Active === 'Y').map(e => e.EmpCode),
        meCode: String(user.EmpCode || ''),
        existingEmails: Object.values(hier.byCode).map(e => String(e.Email || '').toLowerCase()).filter(Boolean),
        existingTemplateTitles: tpls.map(t => t.title.toLowerCase()),
        peopleCount: Object.keys(hier.byCode).length
      };
    },

    apiImportLocations: async function (token, rows) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      if (!Array.isArray(rows) || !rows.length) throw new Error('No location rows provided.');
      if (rows.length > 300) throw new Error('You can import at most 300 location rows at once.');

      const [regions, states, divisions] = await Promise.all([tmRegionsLive_(), tmStatesLive_(), tmDivisionsLive_()]);
      const regSet = new Set(regions.map(r => r.Region.toLowerCase()));
      const regNameByLow = {};
      regions.forEach(r => { regNameByLow[r.Region.toLowerCase()] = r.Region; });
      const stateSet = new Set(states.map(s => (s.Region + '|' + s.State).toLowerCase()));
      const stateNameByLow = {};
      states.forEach(s => { stateNameByLow[(s.Region + '|' + s.State).toLowerCase()] = s.State; });
      const divSet = new Set(divisions.map(d => (d.Region + '|' + d.State + '|' + d.Division).toLowerCase()));

      const now = new Date();
      const writes = [];
      const results = [];
      let created = 0, skipped = 0, failed = 0;

      rows.forEach((raw, idx) => {
        const rowNum = Number(raw && raw._row) || (idx + 2);
        const regIn = tmClip_(raw && raw.Region, 60);
        const stIn = tmClip_(raw && raw.State, 60);
        const divIn = tmClip_(raw && raw.Division, 80);
        const active = raw.Active === undefined || raw.Active === '' ? true : tmYes_(raw.Active);

        if (!regIn) {
          failed++;
          results.push({ row: rowNum, key: '(blank)', status: 'FAILED', message: 'Region is required.' });
          return;
        }
        if (divIn && !stIn) {
          failed++;
          results.push({ row: rowNum, key: divIn, status: 'FAILED', message: 'State is required when specifying a Division.' });
          return;
        }

        let createdSomething = false;
        const regLow = regIn.toLowerCase();
        const regName = regNameByLow[regLow] || regIn;
        if (!regSet.has(regLow)) {
          regSet.add(regLow);
          regNameByLow[regLow] = regName;
          writes.push({ ref: db.collection('regions').doc(regName), data: { Region: regName, Country: 'India', Active: active, UpdatedAt: now } });
          createdSomething = true;
        }

        let stName = stIn;
        if (stIn) {
          const stLow = (regName + '|' + stIn).toLowerCase();
          stName = stateNameByLow[stLow] || stIn;
          if (!stateSet.has(stLow)) {
            stateSet.add(stLow);
            stateNameByLow[stLow] = stName;
            writes.push({ ref: db.collection('states').doc(tmLocDocId_([regName, stName])), data: { Region: regName, State: stName, Active: active, UpdatedAt: now } });
            createdSomething = true;
          }
        }

        if (divIn) {
          const divLow = (regName + '|' + stName + '|' + divIn).toLowerCase();
          if (!divSet.has(divLow)) {
            divSet.add(divLow);
            writes.push({ ref: db.collection('divisions').doc(tmLocDocId_([regName, stName, divIn])), data: { Region: regName, State: stName, Division: divIn, Active: active, UpdatedAt: now } });
            createdSomething = true;
          }
        }

        const label = [regName, stName, divIn].filter(Boolean).join(' > ');
        if (createdSomething) {
          created++;
          results.push({ row: rowNum, key: label, status: 'CREATED', message: 'Location hierarchy added.' });
        } else {
          skipped++;
          results.push({ row: rowNum, key: label, status: 'SKIPPED', message: 'Already exists.' });
        }
      });

      for (let i = 0; i < writes.length; i += 450) {
        const b = db.batch();
        writes.slice(i, i + 450).forEach(w => b.set(w.ref, w.data, { merge: true }));
        await b.commit();
      }
      if (writes.length) {
        memoClear({ clearDirIdb: true });
        await tmRebuildDirectoryDoc_();
        await tmAudit_(user.EmpCode, 'LOCATIONS_BULK_IMPORT', 'locations', { writes: writes.length, created });
      }
      return { ok: true, created, skipped, failed, results };
    },

    apiImportRoles: async function (token, rows) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      if (!Array.isArray(rows) || !rows.length) throw new Error('No role rows provided.');
      if (rows.length > 200) throw new Error('You can import at most 200 roles at once.');

      const existing = await tmRolesLive_();
      const seen = new Set(existing.map(r => r.Role.toLowerCase()));
      const batchSeen = new Set();
      const toCreate = [];
      const results = [];

      rows.forEach((raw, idx) => {
        const rowNum = Number(raw && raw._row) || (idx + 2);
        const roleName = tmClip_(raw && raw.Role, 80);
        if (!roleName) {
          results.push({ row: rowNum, key: '(blank)', status: 'FAILED', message: 'Role name is required.' });
          return;
        }
        const low = roleName.toLowerCase();
        if (seen.has(low)) {
          results.push({ row: rowNum, key: roleName, status: 'SKIPPED', message: 'Role already exists.' });
          return;
        }
        if (batchSeen.has(low)) {
          results.push({ row: rowNum, key: roleName, status: 'FAILED', message: 'Duplicate role name inside file.' });
          return;
        }
        batchSeen.add(low);
        const parentRole = tmClip_(raw.ParentRole, 80);
        const rec = {
          Role: roleName,
          ParentRole: parentRole,
          Level: Number(raw.Level) || (parentRole ? 2 : 1),
          Chain: tmClip_(raw.Chain || 'Custom', 30) || 'Custom',
          IsHeadOffice: tmYes_(raw.IsHeadOffice),
          IsAdmin: tmYes_(raw.IsAdmin),
          Active: raw.Active === undefined || raw.Active === '' ? true : tmYes_(raw.Active)
        };
        toCreate.push({ rowNum, rec });
      });

      if (toCreate.length) {
        const batch = db.batch();
        toCreate.forEach(item => {
          batch.set(db.collection('roles').doc(item.rec.Role), item.rec);
          results.push({ row: item.rowNum, key: item.rec.Role, status: 'CREATED', message: 'Role created.' });
        });
        await batch.commit();
        memoClear({ clearDirIdb: true });
        await tmRebuildDirectoryDoc_();
        await tmAudit_(user.EmpCode, 'ROLES_BULK_IMPORT', 'roles', { created: toCreate.length });
      }

      results.sort((a, b) => a.row - b.row);
      const created = results.filter(x => x.status === 'CREATED').length;
      const skipped = results.filter(x => x.status === 'SKIPPED').length;
      const failed = results.filter(x => x.status === 'FAILED').length;
      return { ok: true, created, skipped, failed, results };
    },

    apiImportTemplates: async function (token, rows) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      if (!Array.isArray(rows) || !rows.length) throw new Error('No task template rows provided.');
      if (rows.length > 200) throw new Error('You can import at most 200 task templates at once.');

      const [rolesList, existingTpls] = await Promise.all([tmRoles_(), tmTemplates_()]);
      const activeRoles = new Set(rolesList.filter(r => r.Active).map(r => r.Role));
      const existingTitles = new Set(existingTpls.map(t => t.title.toLowerCase()));
      const batchTitles = new Set();
      const toCreate = [];
      const results = [];
      const now = new Date();

      rows.forEach((raw, idx) => {
        const rowNum = Number(raw && raw._row) || (idx + 2);
        const title = tmClip_(raw && raw.Title, 200);
        if (!title) {
          results.push({ row: rowNum, key: '(blank)', status: 'FAILED', message: 'Title is required.' });
          return;
        }
        const low = title.toLowerCase();
        if (existingTitles.has(low)) {
          results.push({ row: rowNum, key: title, status: 'SKIPPED', message: 'A template with this title already exists.' });
          return;
        }
        if (batchTitles.has(low)) {
          results.push({ row: rowNum, key: title, status: 'FAILED', message: 'Duplicate template title inside file.' });
          return;
        }

        const all = tmYes_(raw.AllDesignations);
        const rawRoles = Array.isArray(raw.Roles)
          ? raw.Roles
          : String(raw.Roles || '').split(/[,;|]/).map(s => tmClip_(s, 80)).filter(Boolean);
        const roles = Array.from(new Set(rawRoles));
        const badRoles = roles.filter(r => !activeRoles.has(r));
        const active = raw.Active === undefined || raw.Active === '' ? 'Y' : tmYN_(raw.Active);

        if (!all && badRoles.length) {
          results.push({ row: rowNum, key: title, status: 'FAILED', message: 'Unknown or inactive role(s): ' + badRoles.join(', ') });
          return;
        }
        if (!all && !roles.length && active === 'Y') {
          results.push({ row: rowNum, key: title, status: 'FAILED', message: 'Specify Roles or set AllDesignations to Y.' });
          return;
        }

        batchTitles.add(low);
        const tplId = tmId_('TPL');
        toCreate.push({
          rowNum,
          tplId,
          rec: {
            TemplateID: tplId,
            Title: title,
            Description: tmClip_(raw.Description, 2000),
            Designations: all ? TM_TPL_ALL : JSON.stringify(roles),
            All: all,
            Roles: all ? [] : roles,
            Active: active,
            CreatedBy: user.EmpCode,
            CreatedAt: now,
            UpdatedAt: now
          }
        });
      });

      if (toCreate.length) {
        const batch = db.batch();
        toCreate.forEach(item => {
          batch.set(db.collection('taskTemplates').doc(item.tplId), item.rec);
          results.push({ row: item.rowNum, key: item.rec.Title, status: 'CREATED', message: 'Template created.' });
        });
        await batch.commit();
        await tmAudit_(user.EmpCode, 'TEMPLATES_BULK_IMPORT', 'taskTemplates', { created: toCreate.length });
      }

      results.sort((a, b) => a.row - b.row);
      const created = results.filter(x => x.status === 'CREATED').length;
      const skipped = results.filter(x => x.status === 'SKIPPED').length;
      const failed = results.filter(x => x.status === 'FAILED').length;
      return { ok: true, created, skipped, failed, results };
    },

    apiImportPeople: async function (token, rows) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      if (!Array.isArray(rows) || !rows.length) throw new Error('No employee rows provided.');
      if (rows.length > 100) throw new Error('You can import at most 100 people in one upload.');

      const [cfg, hier, rolesList, regionsList] = await Promise.all([
        tmConfigLive_(),
        tmHierarchyLive_(),
        tmRolesLive_(),
        tmRegionsLive_()
      ]);

      const workingByCode = Object.assign({}, hier.byCode);
      const batchCodes = new Set();
      const batchEmails = new Set();
      const existingEmails = new Set(Object.values(workingByCode).map(e => String(e.Email || '').toLowerCase()).filter(Boolean));
      const candidates = [];
      const results = [];

      rows.forEach((raw, idx) => {
        const rowNum = Number(raw && raw._row) || (idx + 2);
        const code = tmClip_(raw && raw.EmpCode, 30).toUpperCase();
        if (!code) {
          results.push({ row: rowNum, key: '(blank)', status: 'FAILED', message: 'Employee code is required.' });
          return;
        }
        if (workingByCode[code]) {
          results.push({ row: rowNum, key: code, status: 'SKIPPED', message: 'Employee code already exists.' });
          return;
        }
        if (batchCodes.has(code)) {
          results.push({ row: rowNum, key: code, status: 'FAILED', message: 'Duplicate employee code inside file.' });
          return;
        }
        const email = tmClip_(raw.Email, 254);
        const lowEmail = email.toLowerCase();
        if (lowEmail && (existingEmails.has(lowEmail) || batchEmails.has(lowEmail))) {
          results.push({ row: rowNum, key: code, status: 'FAILED', message: 'Email address is already in use.' });
          return;
        }
        batchCodes.add(code);
        if (lowEmail) batchEmails.add(lowEmail);

        const pRegion = tmClip_(raw.Region, 60);
        const pState = tmClip_(raw.State, 60);
        const pDivision = tmClip_(raw.Division, 80);
        const rawNazimFlag = raw.IsNazim === undefined || raw.IsNazim === null ? '' : String(raw.IsNazim).trim();
        const p = {
          EmpCode: code,
          EmpName: tmClip_(raw.EmpName, 100),
          Nazim: tmClip_(raw.Nazim, 30).toUpperCase(),
          Division: pDivision,
          State: pState,
          Region: pRegion,
          Role: tmClip_(raw.Role, 80),
          AppRole: tmDeriveAreaRole_(raw.ViewAreaTasks, raw.AppRole, pRegion, pState, pDivision),
          IsNazim: rawNazimFlag ? tmYN_(rawNazimFlag) : '',
          Email: email,
          Password: String(raw.Password == null ? '' : raw.Password),
          Active: 'Y'
        };
        candidates.push({ rowNum, p });
      });

      const referencedNazims = new Set(candidates.map(c => c.p.Nazim).filter(Boolean));
      candidates.forEach(c => {
        if (!c.p.IsNazim) c.p.IsNazim = referencedNazims.has(c.p.EmpCode) ? 'Y' : 'N';
      });

      // Stage valid candidate stubs so a subordinate can reference a Nazim created in the same file
      const candidateMap = {};
      candidates.forEach(c => { candidateMap[c.p.EmpCode] = c; });
      const combinedForValidation = Object.assign({}, workingByCode);
      candidates.forEach(c => { combinedForValidation[c.p.EmpCode] = Object.assign({}, c.p); });

      const validQueue = [];
      for (const item of candidates) {
        const errs = await tmValidatePerson_(item.p, combinedForValidation, cfg.MIN_PASSWORD_LENGTH);
        if (errs.length) {
          results.push({ row: item.rowNum, key: item.p.EmpCode, status: 'FAILED', message: errs[0] });
          delete combinedForValidation[item.p.EmpCode];
        } else {
          validQueue.push(item);
        }
      }

      // Topological sort so Nazims in the batch are created before their direct reports
      const ordered = [];
      const placed = new Set(Object.keys(workingByCode));
      const remaining = validQueue.slice();
      while (remaining.length) {
        let progressed = false;
        for (let i = 0; i < remaining.length; i++) {
          const item = remaining[i];
          if (!item.p.Nazim || placed.has(item.p.Nazim)) {
            ordered.push(item);
            placed.add(item.p.EmpCode);
            remaining.splice(i, 1);
            i--;
            progressed = true;
          }
        }
        if (!progressed) {
          // Remaining rows reference a Nazim that failed validation
          remaining.forEach(item => {
            results.push({ row: item.rowNum, key: item.p.EmpCode, status: 'FAILED', message: `Manager "${item.p.Nazim}" failed validation or was missing.` });
          });
          break;
        }
      }

      const activeRegions = new Set(regionsList.filter(r => r.Active).map(r => r.Region));
      let created = 0;
      for (const item of ordered) {
        const p = item.p;
        if (!activeRegions.has(p.Region)) {
          results.push({ row: item.rowNum, key: p.EmpCode, status: 'FAILED', message: `Region "${p.Region}" is invalid.` });
          continue;
        }
        if (p.Nazim && !workingByCode[p.Nazim]) {
          results.push({ row: item.rowNum, key: p.EmpCode, status: 'FAILED', message: `Manager "${p.Nazim}" was not created.` });
          continue;
        }
        const authEmail = authEmailFor_(p.EmpCode, p.Email);
        try {
          const authUid = await createAuthUserAsAdmin_(authEmail, p.Password);
          const empDoc = {
            EmpCode: p.EmpCode,
            EmpName: p.EmpName,
            Nazim: p.Nazim,
            Division: p.Division,
            State: p.State,
            Region: p.Region,
            Role: p.Role,
            AppRole: p.AppRole,
            IsNazim: p.IsNazim,
            Email: p.Email,
            AuthEmail: authEmail,
            AuthUid: authUid,
            Active: 'Y',
            MustChangePassword: 'N',
            SessionVersion: '1',
            CreatedAt: new Date()
          };
          await db.collection('employees').doc(p.EmpCode).set(empDoc, { merge: true });
          await syncUserMapping_(authUid, empDoc, rolesList, authEmail);
          if (window.CryptoVault && window.CryptoVault.provisionUserKey) {
            await window.CryptoVault.provisionUserKey(db, p.EmpCode, p.Password).catch(() => {});
          }
          workingByCode[p.EmpCode] = empDoc;
          created++;
          results.push({ row: item.rowNum, key: p.EmpCode, status: 'CREATED', message: `${p.EmpName} created.` });
        } catch (err) {
          results.push({ row: item.rowNum, key: p.EmpCode, status: 'FAILED', message: mapAuthError_(err) });
        }
      }

      if (created) {
        memoClear({ clearDirIdb: true });
        await tmRebuildDirectoryDoc_();
        await tmAudit_(user.EmpCode, 'PEOPLE_BULK_IMPORT', 'employees', { created });
      }
      results.sort((a, b) => a.row - b.row);
      const skipped = results.filter(x => x.status === 'SKIPPED').length;
      const failed = results.filter(x => x.status === 'FAILED').length;
      return { ok: true, created, skipped, failed, results };
    },

    apiImportTasks: async function (token, rows) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');
      if (!Array.isArray(rows) || !rows.length) throw new Error('No task rows provided.');
      if (rows.length > 200) throw new Error('You can import at most 200 tasks in one upload.');

      const isConfidential = true;
      if (!window.CryptoVault || !window.CryptoVault.isUnlocked(user.EmpCode)) {
        throw new Error('Unlock your encryption vault before importing confidential tasks.');
      }

      const [hier, cfg] = await Promise.all([tmHierarchyLive_(), tmConfigLive_()]);
      const directory = hier.byCode;
      const upperCodeMap = {};
      Object.keys(directory).forEach(c => { upperCodeMap[c.toUpperCase()] = c; });
      const limits = tmPriorityLimits_(cfg);

      const existingPrioCounts = {};
      const getOpenPrioCounts = async targetCode => {
        if (existingPrioCounts[targetCode]) return existingPrioCounts[targetCode];
        const counts = { Urgent: 0, High: 0, Normal: 0, Low: 0 };
        const teamCache = _TASK_CACHE[access.code + ':team'];
        let list = null;
        if (teamCache && (Date.now() - teamCache.ts) < TASK_CACHE_TTL_MS) {
          list = teamCache.tasks.filter(t => String(t.AssignedTo) === targetCode && String(t.Status || 'Pending') !== 'Completed');
        } else {
          const snap = await db.collection('tasks')
            .where('AssignedTo', '==', targetCode)
            .where('Status', 'in', ['Pending', 'In Progress'])
            .get();
          list = [];
          snap.forEach(d => list.push(d.data()));
        }
        list.forEach(t => {
          const pr = tmNormPriority_(t.Priority);
          counts[pr] = (counts[pr] || 0) + 1;
        });
        existingPrioCounts[targetCode] = counts;
        return counts;
      };

      const batchPrioCounts = {};
      const validSpecs = [];
      const results = [];

      for (let idx = 0; idx < rows.length; idx++) {
        const raw = rows[idx] || {};
        const rowNum = Number(raw._row) || (idx + 2);
        const title = tmClip_(raw.Title, 200);
        if (!title) {
          results.push({ row: rowNum, key: '(blank)', status: 'FAILED', message: 'Title is required.' });
          continue;
        }

        const rawTarget = tmClip_(raw.AssignedTo, 30).toUpperCase();
        const target = upperCodeMap[rawTarget] || rawTarget;
        const emp = directory[target];
        if (!target || !emp || emp.Active !== 'Y') {
          results.push({ row: rowNum, key: rawTarget || title, status: 'FAILED', message: `Active employee "${rawTarget || '(blank)'}" not found.` });
          continue;
        }

        const due = tmParseDay_(raw.DueDate) || tmAsDate_(raw.DueDate);
        if (!due) {
          results.push({ row: rowNum, key: title, status: 'FAILED', message: 'Valid DueDate is required (DD/MM/YYYY or YYYY-MM-DD).' });
          continue;
        }

        const prioRaw = String(raw.Priority == null ? '' : raw.Priority).trim();
        let priority = 'Normal';
        if (prioRaw) {
          const hit = TM_PRIORITIES.find(x => x.toLowerCase() === prioRaw.toLowerCase());
          if (!hit) {
            results.push({ row: rowNum, key: title, status: 'FAILED', message: `Invalid Priority "${prioRaw}". Use Urgent, High, Normal, or Low.` });
            continue;
          }
          priority = hit;
        }

        const statusRaw = String(raw.Status == null ? '' : raw.Status).trim();
        let status = 'Pending';
        if (statusRaw) {
          const hitSt = TM_STATUSES.find(x => x.toLowerCase() === statusRaw.toLowerCase());
          if (!hitSt) {
            results.push({ row: rowNum, key: title, status: 'FAILED', message: `Invalid Status "${statusRaw}". Use Pending, In Progress, or Completed.` });
            continue;
          }
          status = hitSt;
        }

        if ((priority === 'Urgent' || priority === 'High') && target === String(user.EmpCode)) {
          results.push({ row: rowNum, key: title, status: 'FAILED', message: 'Urgent and High priority cannot be set on self-assigned tasks.' });
          continue;
        }

        if (status !== 'Completed' && limits[priority] > 0) {
          const ex = await getOpenPrioCounts(target);
          const bMap = (batchPrioCounts[target] = batchPrioCounts[target] || { Urgent: 0, High: 0, Normal: 0, Low: 0 });
          const openTotal = (ex[priority] || 0) + (bMap[priority] || 0);
          if (openTotal + 1 > limits[priority]) {
            results.push({ row: rowNum, key: title, status: 'FAILED', message: `${target} reached active ${priority} limit (${limits[priority]}).` });
            continue;
          }
          bMap[priority]++;
        }

        validSpecs.push({
          rowNum,
          target,
          emp,
          title,
          description: tmClip_(raw.Description, 2000),
          due,
          priority,
          status
        });
      }

      const now = new Date();
      const targetKeyCache = {};
      const taskWrites = [];
      const subWrites = [];
      const createdTasks = [];

      for (const sp of validSpecs) {
        const emp = sp.emp;
        const watcherCodes = getWatcherCodes_(sp.target, user.EmpCode, hier);
        const taskId = 'TSK-' + tmDayKey_(now).replace(/-/g, '') + '-' + Math.random().toString(36).slice(2, 8).toUpperCase();

        if (!targetKeyCache[sp.target]) {
          const allowedCodes = await getAllowedKeyCodes_(sp.target, user.EmpCode, hier);
          const jwks = await fetchPublicKeys_(allowedCodes);
          if (!jwks[user.EmpCode] && window.CryptoVault.getPublicJwk && window.CryptoVault.getPublicJwk()) {
            jwks[user.EmpCode] = window.CryptoVault.getPublicJwk();
          }
          targetKeyCache[sp.target] = { allowedCodes, jwks };
        }
        const { allowedCodes, jwks } = targetKeyCache[sp.target];
        const dek = await window.CryptoVault.generateDek();
        const keyEnvelopes = await window.CryptoVault.wrapDekForRecipients(dek, jwks);
        const titleEnc = await window.CryptoVault.encryptText(dek, sp.title);
        const descEnc = sp.description ? await window.CryptoVault.encryptText(dek, sp.description) : null;

        const isSelf = sp.target === String(user.EmpCode);
        const receivedAt = sp.status === 'Pending' ? (isSelf ? now : null) : now;
        const completedAt = sp.status === 'Completed' ? now : null;

        const taskData = {
          TaskID: taskId,
          Title: '[Confidential Task]',
          Description: '',
          IsConfidential: true,
          TitleEnc: titleEnc,
          DescriptionEnc: descEnc,
          KeyEnvelopes: keyEnvelopes,
          AllowedCodes: allowedCodes,
          WatcherCodes: watcherCodes,
          AssignedBy: user.EmpCode,
          AssignedTo: sp.target,
          Region: emp.Region || '',
          State: emp.State || '',
          Division: emp.Division || '',
          DueDate: sp.due,
          Priority: sp.priority,
          Status: sp.status,
          ReceivedAt: receivedAt,
          CreatedAt: now,
          UpdatedAt: tmServerTs_(),
          CompletedAt: completedAt,
          ReopenCount: 0,
          LastReminderAt: null,
          ReminderCount: 0
        };

        taskWrites.push({ ref: db.collection('tasks').doc(taskId), data: taskData });
        subWrites.push({
          ref: db.collection('taskHistory').doc(),
          data: {
            Timestamp: now,
            TaskID: taskId,
            ActorEmpCode: user.EmpCode,
            ActorName: user.EmpName,
            Action: 'TASK_CREATED',
            Details: JSON.stringify({ assignedTo: sp.target, imported: true, confidential: isConfidential }),
            WatcherCodes: watcherCodes
          }
        });

        createdTasks.push({
          TaskID: taskId,
          Title: sp.title,
          Description: sp.description,
          IsConfidential: true,
          DecryptLocked: false,
          AssignedBy: String(user.EmpCode),
          AssignedByName: String(user.EmpName || user.EmpCode),
          AssignedTo: String(emp.EmpCode || sp.target),
          AssignedToName: String(emp.EmpName || sp.target),
          SelfAssigned: isSelf,
          GivenByNazim: !isSelf && String(emp.Nazim || '') === String(user.EmpCode),
          Region: String(emp.Region || ''),
          State: String(emp.State || ''),
          Division: String(emp.Division || ''),
          Due: tmDayKey_(sp.due),
          Priority: sp.priority,
          Status: sp.status,
          Overdue: tmOverdue_(sp.due, sp.status),
          Created: tmStamp_(now),
          Updated: tmStamp_(now),
          ReceivedAt: tmStamp_(receivedAt),
          NeedsAck: false,
          Completed: tmStamp_(completedAt),
          Reminders: 0,
          LastReminder: '',
          CanUpdate: tmCanUpdate_(access, taskData),
          CanManage: tmCanManage_(access, taskData),
          CanDelete: tmCanDelete_(access, taskData),
          CanRemind: tmCanRemind_(access, taskData),
          Mine: isSelf
        });

        results.push({ row: sp.rowNum, key: `${sp.target}: ${sp.title}`, status: 'CREATED', message: `${taskId} (${sp.status}, ${sp.priority})` });
      }

      if (taskWrites.length) {
        for (let i = 0; i < taskWrites.length; i += 450) {
          const b = db.batch();
          taskWrites.slice(i, i + 450).forEach(w => b.set(w.ref, w.data));
          await b.commit();
        }
        for (let i = 0; i < subWrites.length; i += 450) {
          const b = db.batch();
          subWrites.slice(i, i + 450).forEach(w => b.set(w.ref, w.data));
          await b.commit();
        }
        taskWrites.forEach(w => upsertTaskInCache_(Object.assign({ id: w.data.TaskID }, w.data, { UpdatedAt: now })));
        await tmAudit_(user.EmpCode, 'TASKS_BULK_IMPORT', 'tasks', { created: createdTasks.length });
      }

      results.sort((a, b) => a.row - b.row);
      const created = createdTasks.length;
      const skipped = results.filter(x => x.status === 'SKIPPED').length;
      const failed = results.filter(x => x.status === 'FAILED').length;
      return { ok: true, created, skipped, failed, results, createdTasks };
    },

    // 15. Password & Session
    apiChangePassword: async function (token, currentPw, newPw) {
      const { user, fbUser } = await tmAuth_(token);
      const cfg = await tmConfig_();
      const minLen = Number(cfg.MIN_PASSWORD_LENGTH) || 8;
      if (!newPw || String(newPw).length < minLen) throw new Error(`Password must be at least ${minLen} characters.`);
      if (String(newPw).toLowerCase() === user.EmpCode.toLowerCase()) throw new Error('Password cannot be the same as your employee code.');

      const cred = firebase.auth.EmailAuthProvider.credential(fbUser.email, currentPw);
      try {
        await fbUser.reauthenticateWithCredential(cred);
        await fbUser.updatePassword(newPw);
      } catch (err) {
        throw new Error(mapAuthError_(err));
      }

      if (window.CryptoVault) await window.CryptoVault.rewrapOnPasswordChange(db, user.EmpCode, newPw);
      const nextVer = tmId_('v');
      await db.collection('employees').doc(user.EmpCode).update({ SessionVersion: nextVer, MustChangePassword: 'N' });
      await db.collection('users').doc(fbUser.uid).update({ SessionVersion: nextVer });
      tmSetLocalSv_(nextVer);
      await tmAudit_(user.EmpCode, 'PASSWORD_CHANGE', '', {});
      memoClear();
      return { ok: true };
    },

    apiSignOut: async function () {
      if (window.CryptoVault) window.CryptoVault.clearSession();
      if (initFirebase() && fbAuth) await fbAuth.signOut().catch(() => {});
      tmClearLocalSv_();
      memoClear({ clearDirIdb: true });
      await idbCacheClearAll_();
      return { ok: true };
    },

    apiSignOutEverywhere: async function (token) {
      const { user, fbUser } = await tmAuth_(token);
      const nextVer = tmId_('v');
      await db.collection('employees').doc(user.EmpCode).update({ SessionVersion: nextVer });
      await db.collection('users').doc(fbUser.uid).update({ SessionVersion: nextVer });
      if (window.CryptoVault) window.CryptoVault.clearSession();
      await fbAuth.signOut().catch(() => {});
      tmClearLocalSv_();
      memoClear({ clearDirIdb: true });
      await idbCacheClearAll_();
      return { ok: true };
    },

    // 16. Archive, Backup, Self-Test, Repair & Demo Data
    apiArchiveCompletedTasks: async function (token, daysParam) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const cfg = await tmConfig_();
      const days = Number(daysParam) > 0 ? Number(daysParam) : (Number(cfg.ARCHIVE_AFTER_DAYS) || 60);
      const cutoffDate = new Date(Date.now() - days * 86400000);
      const cutoffDay = tmDayKey_(cutoffDate);
      const snap = await tmRunQueryWithFallback_(
        () => db.collection('tasks').where('Status', '==', 'Completed').where('CompletedAt', '<', cutoffDate).get(),
        () => db.collection('tasks').where('Status', '==', 'Completed').get()
      );
      const toArchive = [];
      const now = new Date();

      snap.forEach(d => {
        const t = d.data();
        const doneDate = tmAsDate_(t.CompletedAt) || tmAsDate_(t.UpdatedAt) || tmAsDate_(t.DueDate);
        const doneDay = doneDate ? tmDayKey_(doneDate) : '';
        if (doneDay && doneDay < cutoffDay) toArchive.push({ id: d.id, ref: d.ref, data: t });
      });

      if (!toArchive.length) {
        return { ok: true, archived: 0, message: `No completed tasks older than ${days} days to archive.` };
      }

      const monthlyRollup = {};
      toArchive.forEach(item => {
        const t = item.data;
        const cDt = tmAsDate_(t.CreatedAt);
        const fDt = tmAsDate_(t.CompletedAt) || tmAsDate_(t.UpdatedAt) || tmAsDate_(t.DueDate);
        const dDt = tmAsDate_(t.DueDate);
        if (cDt) {
          const cm = tmDayKey_(cDt).slice(0, 7);
          (monthlyRollup[cm] = monthlyRollup[cm] || { created: 0, completed: 0, completedOnTime: 0, completedLate: 0 }).created++;
        }
        if (fDt) {
          const fm = tmDayKey_(fDt).slice(0, 7);
          const rec = (monthlyRollup[fm] = monthlyRollup[fm] || { created: 0, completed: 0, completedOnTime: 0, completedLate: 0 });
          rec.completed++;
          if (!dDt || tmDayKey_(fDt) <= tmDayKey_(dDt)) rec.completedOnTime++;
          else rec.completedLate++;
        }
      });

      // Batch archive writes (2 ops per task -> 200 tasks = 400 ops per batch)
      for (let i = 0; i < toArchive.length; i += 200) {
        const b = db.batch();
        toArchive.slice(i, i + 200).forEach(item => {
          b.set(db.collection('taskArchive').doc(item.data.TaskID || item.id), Object.assign({}, item.data, { ArchivedAt: now }));
          b.delete(item.ref);
        });
        await b.commit();
      }

      // Persist closed-month archive rollups so Dashboard 6-month charts stay accurate after archival
      const inc = firebase.firestore.FieldValue.increment;
      const monthKeys = Object.keys(monthlyRollup);
      if (monthKeys.length) {
        const sb = db.batch();
        monthKeys.forEach(ym => {
          const r = monthlyRollup[ym];
          sb.set(db.collection('stats').doc('monthly_' + ym), {
            month: ym,
            created: inc(r.created || 0),
            completed: inc(r.completed || 0),
            completedOnTime: inc(r.completedOnTime || 0),
            completedLate: inc(r.completedLate || 0),
            updatedAt: tmServerTs_()
          }, { merge: true });
        });
        await sb.commit().catch(() => {});
      }

      removeTasksFromCache_(toArchive.map(item => item.data.TaskID || item.id));
      await db.collection('config').doc('app_config').set({ ARCHIVE_AT: now.toISOString() }, { merge: true });
      delete _MEMO['monthlyStats'];
      await tmRebuildDirectoryDoc_();
      await tmAudit_(user.EmpCode, 'TASKS_ARCHIVED', 'taskArchive', { count: toArchive.length, days });
      return { ok: true, archived: toArchive.length, message: `Archived ${toArchive.length} completed task(s) older than ${days} days.` };
    },

    apiRunBackupNow: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const cols = [
        'config', 'roles', 'regions', 'states', 'divisions',
        'employees', 'users', 'authLookup', 'userKeys',
        'tasks', 'taskHistory', 'taskTemplates', 'reminderSchedule',
        'stats', 'taskArchive'
      ];
      const payload = {
        schemaVersion: 2,
        exportedAt: new Date().toISOString(),
        exportedBy: user.EmpCode,
        projectId: window.FIREBASE_CONFIG.projectId,
        collections: {}
      };
      const counts = {};

      for (const c of cols) {
        try {
          const snap = await db.collection(c).get();
          payload.collections[c] = {};
          snap.forEach(d => { payload.collections[c][d.id] = tmSerializeVal_(d.data()); });
          counts[c] = snap.size;
        } catch (err) {
          if (c === 'authLookup' && payload.collections.employees) {
            const derived = {};
            Object.keys(payload.collections.employees).forEach(code => {
              const e = payload.collections.employees[code] || {};
              derived[code] = {
                email: authEmailFor_(code, e.AuthEmail || e.Email),
                migrated: !!e.AuthUid
              };
            });
            payload.collections[c] = derived;
            counts[c] = Object.keys(derived).length;
          } else {
            throw err;
          }
        }
      }

      const now = new Date();
      const stamp = tmStamp_(now);
      const name = 'TM_Firebase_Backup_' + tmDayKey_(now);
      await db.collection('systemBackups').doc(tmId_('BKP')).set({
        Name: name,
        CreatedBy: user.EmpCode,
        CreatedAt: now,
        TaskCount: counts.tasks || 0,
        EmployeeCount: counts.employees || 0,
        ArchiveCount: counts.taskArchive || 0
      }).catch(() => {});

      await db.collection('config').doc('app_config').set({ LAST_BACKUP: stamp }, { merge: true });
      memoClear();
      await tmAudit_(user.EmpCode, 'BACKUP_CREATED', name, { tasks: counts.tasks || 0, employees: counts.employees || 0 });
      return { ok: true, name, timestamp: stamp, counts, backup: payload };
    },

    apiRestoreBackup: async function (token, payload) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      if (!payload || typeof payload !== 'object' || !payload.collections || typeof payload.collections !== 'object') {
        throw new Error('Invalid backup file format.');
      }
      if (payload.projectId && window.FIREBASE_CONFIG && payload.projectId !== window.FIREBASE_CONFIG.projectId) {
        throw new Error(`Backup belongs to project "${payload.projectId}", not "${window.FIREBASE_CONFIG.projectId}".`);
      }

      const allowedCols = [
        'config', 'roles', 'regions', 'states', 'divisions',
        'employees', 'users', 'authLookup', 'userKeys',
        'tasks', 'taskHistory', 'taskTemplates', 'reminderSchedule',
        'stats', 'taskArchive'
      ];
      const ops = [];
      const restoredCounts = {};

      allowedCols.forEach(col => {
        const colMap = payload.collections[col];
        if (!colMap || typeof colMap !== 'object' || Array.isArray(colMap)) return;
        const docIds = Object.keys(colMap);
        if (!docIds.length) return;
        restoredCounts[col] = 0;
        docIds.forEach(docId => {
          const cleanId = String(docId || '').trim();
          if (!cleanId || cleanId.indexOf('/') >= 0) return;
          const docData = tmDeserializeVal_(colMap[docId]);
          if (!docData || typeof docData !== 'object' || Array.isArray(docData)) return;
          ops.push({ ref: db.collection(col).doc(cleanId), data: docData });
          restoredCounts[col]++;
        });
      });

      if (!ops.length) {
        throw new Error('No restorable documents found in this backup file.');
      }

      for (let i = 0; i < ops.length; i += 400) {
        const batch = db.batch();
        ops.slice(i, i + 400).forEach(op => { batch.set(op.ref, op.data); });
        await batch.commit();
      }

      memoClear({ clearDirIdb: true });
      await idbCacheClearAll_();
      await tmRebuildDirectoryDoc_().catch(() => {});
      await tmAudit_(user.EmpCode, 'BACKUP_RESTORED', String(payload.exportedAt || ''), restoredCounts);
      return { ok: true, totalDocs: ops.length, counts: restoredCounts };
    },

    apiRepair: async function (token) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const repaired = [];
      const roleSnap = await db.collection('roles').get();
      if (roleSnap.empty) {
        await db.collection('roles').doc('Admin').set({
          Role: 'Admin', ParentRole: '', Level: 1, Chain: 'Admin', IsHeadOffice: true, IsAdmin: true, Active: true
        });
        repaired.push('Initialized base Admin role');
      }

      const cfgRef = db.collection('config').doc('app_config');
      const cfgSnap = await cfgRef.get();
      if (!cfgSnap.exists) {
        await cfgRef.set(TM_DEFAULTS);
        repaired.push('Initialized app_config defaults');
      }

      // Repair missing WatcherCodes on tasks
      const hier = await tmHierarchyLive_();
      const tSnap = await db.collection('tasks').get();
      let fixedTasks = 0;
      const tb = db.batch();
      const srvTs = tmServerTs_();
      tSnap.forEach(d => {
        const t = d.data();
        if (!Array.isArray(t.WatcherCodes) || !t.WatcherCodes.length) {
          tb.update(d.ref, { WatcherCodes: getWatcherCodes_(t.AssignedTo, t.AssignedBy, hier), UpdatedAt: srvTs });
          fixedTasks++;
        }
      });
      if (fixedTasks) {
        await tb.commit();
        repaired.push(`Updated WatcherCodes on ${fixedTasks} task(s)`);
      }

      memoClear({ clearDirIdb: true });
      await idbCacheClearAll_();
      const rebuilt = await tmRebuildDirectoryDoc_();
      if (rebuilt) repaired.push('Rebuilt compiled directory cache');
      return { ok: true, repaired };
    },

    apiRunSelfTest: async function (token, includeLive) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      const started = Date.now();
      const items = [];
      const check = async (group, name, fn) => {
        try {
          const r = await fn();
          if (r && r.warn) items.push({ group, name, status: 'WARN', detail: String(r.warn) });
          else if (r === false) items.push({ group, name, status: 'FAIL', detail: 'Check returned false.' });
          else items.push({ group, name, status: 'PASS', detail: typeof r === 'string' ? r : '' });
        } catch (e) {
          items.push({ group, name, status: 'FAIL', detail: String((e && e.message) || e) });
        }
      };

      // 1. Logic Checks
      await check('Logic', 'Nazim vs Employee permissions', () => {
        const lead = { code: 'L', admin: false, headOffice: false, sub: new Set(['M']) };
        const member = { code: 'M', admin: false, headOffice: false, sub: new Set() };
        const outsider = { code: 'O', admin: false, headOffice: false, sub: new Set() };
        const task = { AssignedTo: 'M', AssignedBy: 'L', Status: 'Pending' };
        if (!tmCanSee_(member, task) || !tmCanUpdate_(member, task) || tmCanManage_(member, task)) throw new Error('Member permissions wrong');
        if (!tmCanManage_(lead, task) || !tmCanDelete_(lead, task)) throw new Error('Nazim permissions wrong');
        if (tmCanManage_(lead, { AssignedTo: 'L', AssignedBy: 'L', Status: 'Pending' })) throw new Error('Nazim self-edit should be false');
        if (tmCanSee_(outsider, task)) throw new Error('Outsider visibility should be false');
        return 'All permission checks passed';
      });

      await check('Logic', 'Circular manager loop detection', () => {
        const cycle = tmFindCycle_({ A: 'B', B: 'C', C: 'A' });
        if (!cycle || cycle.length !== 3) throw new Error('Cycle detection failed');
        if (tmFindCycle_({ A: '', B: 'A', C: 'B' }) !== null) throw new Error('Valid tree flagged as cycle');
        return 'Cycle detection accurate';
      });

      await check('Logic', 'WebCrypto AES-256-GCM encryption vault', async () => {
        if (!window.crypto || !window.crypto.subtle) return { warn: 'WebCrypto unavailable (requires HTTPS or localhost).' };
        if (!window.CryptoVault || !window.CryptoVault.isUnlocked(user.EmpCode)) return { warn: 'Vault locked in current tab; re-login or unlock to use confidential mode.' };
        const dek = await window.CryptoVault.generateDek();
        const enc = await window.CryptoVault.encryptText(dek, 'SelfTest-Secret');
        const dec = await window.CryptoVault.decryptText(dek, enc);
        if (dec !== 'SelfTest-Secret') throw new Error('Decrypt mismatch');
        return 'AES-256-GCM active & unlocked';
      });

      // 2. Setup Checks
      await check('Setup', 'Directory, roles & regions integrity', async () => {
        const h = await tmHierarchyLive_();
        const roles = await tmRoles_();
        const regs = await tmRegions_();
        const admins = Object.values(h.byCode).filter(e => e.Active === 'Y' && (e.Role === 'Admin' || e.Role === 'System Admin'));
        if (!roles.length || !regs.length) throw new Error('Missing roles or regions. Click Repair setup.');
        if (!admins.length) return { warn: 'No active Admin role user found.' };
        return `${Object.keys(h.byCode).length} employees, ${roles.length} roles, ${regs.length} regions`;
      });

      await check('Setup', 'Email relay configuration', () => {
        const cfg = window.EMAIL_CONFIG || {};
        if (!cfg.appsScriptRelayUrl) return { warn: 'Apps Script Email Relay URL is not configured in firebase-config.js.' };
        return 'Relay URL configured';
      });

      await check('Setup', 'Firebase App Check', () => {
        const cfg = window.APP_CHECK_CONFIG || {};
        if (!cfg.recaptchaSiteKey) return { warn: 'App Check site key is not configured yet in firebase-config.js.' };
        if (typeof firebase.appCheck !== 'function') return { warn: 'Firebase App Check SDK script is not loaded in index.html.' };
        return 'App Check active (' + (cfg.provider === 'enterprise' ? 'Fraud Defense / reCAPTCHA Enterprise' : 'reCAPTCHA v3') + ')';
      });

      await check('Setup', 'Directory & Delta sync cache', async () => {
        const bundle = await tmLoadDirectoryBundle_();
        const dirSnap = await db.collection('meta').doc('directory').get().catch(() => null);
        const hasCompiled = !!(dirSnap && dirSnap.exists && dirSnap.data() && dirSnap.data().employees);
        if (!hasCompiled) return { warn: 'Compiled directory cache not built yet. Click Repair setup to publish meta/directory.' };
        return `Compiled directory active (source: ${bundle.source || 'compiled'}, IndexedDB ${typeof indexedDB !== 'undefined' ? 'enabled' : 'unavailable'})`;
      });

      // 3. Live Firestore Check
      if (includeLive) {
        await check('Live', 'Create, update, and clean up test task', async () => {
          const r = await Backend.apiCreateTask(token, { title: 'TEST-SelfCheck', dueDate: tmDayKey_(new Date()), assignedTo: [user.EmpCode], description: 'Automated check', confidential: !!(window.CryptoVault && window.CryptoVault.isUnlocked(user.EmpCode)) });
          if (!r.ok || !r.taskId) throw new Error('Create failed');
          await Backend.apiUpdateTask(token, r.taskId, { status: 'Completed' });
          await db.collection('tasks').doc(r.taskId).delete();
          return 'Round-trip Firestore write/update/cleanup OK';
        });
      }

      const summary = { pass: 0, warn: 0, fail: 0, total: items.length, seconds: Math.round((Date.now() - started) / 100) / 10 };
      items.forEach(x => { summary[x.status.toLowerCase()]++; });
      return { ok: true, summary, items };
    },

    apiDemoData: async function (token, action) {
      const { user } = await tmAuth_(token);
      const access = await tmAccess_(user);
      if (!access.admin) throw new Error('Administrator access is required.');

      // Helper to purge DEMO- records
      const purgeDemo = async () => {
        let pCount = 0, tCount = 0;
        const empSnap = await db.collection('employees').get();
        const batch = db.batch();
        empSnap.forEach(d => {
          if (d.id.indexOf('DEMO-') === 0) {
            batch.delete(d.ref);
            batch.delete(db.collection('authLookup').doc(d.id));
            pCount++;
          }
        });
        const tSnap = await db.collection('tasks').get();
        const goneIds = [];
        tSnap.forEach(d => {
          const t = d.data();
          if (d.id.indexOf('TSK-DEMO-') === 0 || String(t.AssignedTo).indexOf('DEMO-') === 0) {
            batch.delete(d.ref);
            goneIds.push(d.id);
            tCount++;
          }
        });
        await batch.commit();
        memoClear({ clearDirIdb: true });
        await tmRebuildDirectoryDoc_();
        return { people: pCount, tasks: tCount };
      };

      if (action === 'remove') {
        const res = await purgeDemo();
        return Object.assign({ ok: true }, res);
      }

      await purgeDemo();
      const regs = (await tmRegions_()).filter(r => r.Active).map(r => r.Region);
      const region = regs[0] || 'Demo Region';
      const now = new Date();
      const demoPeople = [
        { EmpCode: 'DEMO-RAS', EmpName: 'Demo Region Supervisor', Nazim: '', Role: 'Region Accountant Supervisor' },
        { EmpCode: 'DEMO-AS', EmpName: 'Demo Accountant Supervisor', Nazim: 'DEMO-RAS', Role: 'Accountant Supervisor' },
        { EmpCode: 'DEMO-AC1', EmpName: 'Demo Accountant One', Nazim: 'DEMO-AS', Role: 'Accountant' },
        { EmpCode: 'DEMO-AC2', EmpName: 'Demo Accountant Two', Nazim: 'DEMO-AS', Role: 'Accountant' }
      ];
      const batch = db.batch();
      demoPeople.forEach(p => {
        batch.set(db.collection('employees').doc(p.EmpCode), {
          EmpCode: p.EmpCode, EmpName: p.EmpName, Nazim: p.Nazim, Division: 'Demo', Region: region,
          Role: p.Role, Email: `${p.EmpCode.toLowerCase()}@example.invalid`, Active: 'Y', SessionVersion: '1', CreatedAt: now
        });
      });
      await batch.commit();
      memoClear();
      const hier = await tmHierarchy_();

      const dayOffset = d => new Date(Date.now() + d * 86400000);
      const specs = [
        ['Prepare salary register', 'Prepare the monthly salary register.', 'DEMO-AC1', 'DEMO-AS', 3, 'In Progress'],
        ['Upload donor list', 'Update donor list in the system.', 'DEMO-AC1', 'DEMO-AS', -2, 'Pending'],
        ['Bank reconciliation', 'Match bank statement with ERP entries.', 'DEMO-AC2', 'DEMO-AS', 0, 'Pending'],
        ['File TDS return', 'Prepare and review quarterly TDS return.', 'DEMO-AC2', 'DEMO-AS', -5, 'In Progress'],
        ['Month-end closing checklist', 'Close the books for the month.', 'DEMO-AC2', 'DEMO-AS', -1, 'Completed']
      ];
      const tb = db.batch();
      specs.forEach((s, i) => {
        const id = 'TSK-DEMO-' + (1000 + i);
        tb.set(db.collection('tasks').doc(id), {
          TaskID: id, Title: s[0], Description: s[1], AssignedBy: s[3], AssignedTo: s[2],
          Region: region, Division: 'Demo', DueDate: dayOffset(s[4]), Status: s[5],
          IsConfidential: false, WatcherCodes: getWatcherCodes_(s[2], s[3], hier),
          ReceivedAt: s[5] === 'Pending' ? null : now,
          CreatedAt: now, UpdatedAt: now, CompletedAt: s[5] === 'Completed' ? now : null, LastReminderAt: null, ReminderCount: 0
        });
      });
      await tb.commit();
      memoClear({ clearDirIdb: true });
      await tmRebuildDirectoryDoc_();
      return { ok: true, password: 'Demo accounts (display/analytics only)', people: demoPeople.length, tasks: specs.length };
    }
  };

  window.FirebaseBackend = Backend;
  window.initFirebaseBackend = initFirebase;
})();
