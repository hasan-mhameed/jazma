// محاكي متعدد اللاعبين: يشغّل firebase.js + onlineGame.js الحقيقيين لكل لاعب
// في سياق vm منفصل (DOM مستقل)، فوق Firebase وهمي في الذاكرة وساعة افتراضية مشتركة.
// التشغيل: node --experimental-vm-modules <scenario>.mjs
import vm from 'node:vm';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import FakeTimers from '@sinonjs/fake-timers';
import { checkWrite, canRead } from '../shared/rulesEngine.mjs';
import { applyQuery, queryForRules, Q } from '../shared/queryOps.mjs';

// جذر المشروع: مجلّدان فوق هذا الملف (tests/sim → الجذر)، أو JAZAM_DIR لفحص نسخة أخرى
export const PROJECT = process.env.JAZAM_DIR || fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
export const clock = FakeTimers.createClock(Date.UTC(2026, 8, 19, 12, 0, 0), 1e7);
// قواعد الأمان (3.3ب-1): الخادم الوهمي يطبّق database.rules.json نفسه الذي يُنشر — كل كتابة وقراءة ومستمع وأمر
// انقطاع بهوية لاعبها (uid). JAZAM_SIM_RULES=off للتشغيل بلا قواعد (للمقارنة)، أو ملف قواعد آخر بمساره
export const RULES = process.env.JAZAM_SIM_RULES === 'off' ? null
  : JSON.parse(fs.readFileSync(process.env.JAZAM_SIM_RULES || (PROJECT + '/database.rules.json'), 'utf8'));
const DENIED = () => Object.assign(new Error('PERMISSION_DENIED: Permission denied'), { code: 'PERMISSION_DENIED' });
// كل رفض في كل العوالم (للملخّص في نهاية run-all: رفضٌ صامت قد يخفي سلوكاً متدهوراً)
export const ALL_DENIED = [];
const T0 = clock.now;
const rel = () => ((clock.now - T0) / 1000).toFixed(2).padStart(7);

// ═════════ أدوات بيانات Firebase ═════════
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isSV = v => v && typeof v === 'object' && !Array.isArray(v) && v['.sv'] === 'timestamp';
function resolveSV(v, now) {
  if (isSV(v)) return now;
  if (v && typeof v === 'object') {
    const o = Array.isArray(v) ? [] : {};
    for (const k of Object.keys(v)) o[k] = resolveSV(v[k], now);
    return o;
  }
  return v;
}
// التخزين: null يحذف، الكائنات الفارغة تختفي، المصفوفات تُخزَّن كمفاتيح أرقام
function normalize(v) {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) {
    const o = {}; v.forEach((x, i) => { const n = normalize(x); if (n !== null) o[i] = n; });
    return Object.keys(o).length ? o : null;
  }
  if (typeof v === 'object') {
    const o = {}; for (const k of Object.keys(v)) { const n = normalize(v[k]); if (n !== null) o[k] = n; }
    return Object.keys(o).length ? o : null;
  }
  return v;
}
// القراءة: مفاتيح أرقام كثيفة → مصفوفة بفجوات null (سلوك Firebase الحقيقي)
function toRead(v) {
  if (v === null || v === undefined || typeof v !== 'object') return v ?? null;
  const keys = Object.keys(v); const out = {};
  for (const k of keys) out[k] = toRead(v[k]);
  if (keys.length && keys.every(k => /^(0|[1-9]\d*)$/.test(k))) {
    const max = Math.max(...keys.map(Number));
    if (keys.length * 2 > max) {
      const arr = []; for (let i = 0; i <= max; i++) arr.push(out[i] === undefined ? null : out[i]);
      return arr;
    }
  }
  return out;
}
function makeSnap(key, val) {
  const v = val === undefined ? null : val;
  return {
    key,
    exists: () => v !== null,
    val: () => clone(v),
    forEach(cb) {
      if (v && typeof v === 'object') for (const k of Object.keys(v)) {
        if (v[k] == null) continue;
        if (cb(makeSnap(k, clone(v[k]))) === true) return true;
      }
      return false;
    },
    child(p) {
      let c = v; for (const k of p.split('/')) c = (c && typeof c === 'object') ? c[k] : null;
      return makeSnap(p.split('/').pop(), c ?? null);
    },
  };
}

// ═════════ خادم Firebase وهمي ═════════
class Server {
  constructor(world) { this.world = world; this.root = null; this.valueL = new Set(); this.childL = new Set(); this.keySeq = 0; this.writes = 0;
    this.rules = RULES; this.denied = []; }
  // قواعد الأمان: هل يكتب/يقرأ هذا اللاعب؟ (writes بقيمها بعد ختم الخادم). الرفض يُسجَّل للتشخيص
  // denyIf(client, writes, op) → true: رفض إضافي يحقنه سيناريو (مثل غرفة قائمة لغيري برقم مكرّر — 3.3ب-1)
  allowWrite(client, writes, op) {
    if (this.denyIf && this.denyIf(client, writes, op)) {
      const d = { who: client.name, uid: client.uid, op, path: writes[0]?.[0], at: clock.now, injected: true };
      this.denied.push(d); client.event('DENIED', `${op} ${d.path} (محقون)`); return false;
    }
    if (!this.rules) return true;
    const res = checkWrite(this.rules, writes, { uid: client.uid, root: this.root, now: clock.now });
    if (!res.ok) { const d = { who: client.name, uid: client.uid, op, path: res.path, at: clock.now }; this.denied.push(d); ALL_DENIED.push(d); client.event('DENIED', `${op} ${res.path}`); }
    if (!res.ok && process.env.SIM_TRACE_DENY && String(res.path).startsWith(process.env.SIM_TRACE_DENY)) console.log('TRACE_DENY', client.name, client.uid, op, res.path, JSON.stringify(writes), 'ROOM', JSON.stringify(this.getAt('rooms/' + String(res.path).split('/')[1])), 'AGE', JSON.stringify(this.getAt('roomAge/' + String(res.path).split('/')[1])), '\n' + this.world.timeline.slice(-25).join('\n'));
    return res.ok;
  }
  allowRead(client, path, op, q = null) {
    if (!this.rules || String(path).startsWith('.info')) return true;
    const ok = canRead(this.rules, path, { uid: client.uid, root: this.root, now: clock.now, query: queryForRules(q || []) });
    if (!ok) { const d = { who: client.name, uid: client.uid, op, path, at: clock.now }; this.denied.push(d); ALL_DENIED.push(d); client.event('DENIED', `${op} ${path}`); }
    return ok;
  }
  parts(p) { return String(p || '').split('/').filter(Boolean); }
  getAt(p) {
    let cur = this.root;
    for (const k of this.parts(p)) { if (cur == null || typeof cur !== 'object') return null; cur = cur[k]; if (cur === undefined) return null; }
    return cur === undefined ? null : cur;
  }
  setAt(p, value) {
    const keys = this.parts(p); const v = normalize(value);
    if (keys[0] === 'live') this.liveWrites = (this.liveWrites || 0) + 1; else this.writes++;   // 3.6أ: النبض يُعدّ وحده
    if (!keys.length) { this.root = v; return; }
    if (this.root == null || typeof this.root !== 'object') { if (v === null) return; this.root = {}; }
    let cur = this.root; const stack = [];
    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i];
      if (cur[k] == null || typeof cur[k] !== 'object') { if (v === null) return; cur[k] = {}; }
      stack.push([cur, k]); cur = cur[k];
    }
    const last = keys[keys.length - 1];
    if (v === null) delete cur[last]; else cur[last] = clone(v);
    for (let i = stack.length - 1; i >= 0; i--) {
      const [par, k] = stack[i];
      if (par[k] && typeof par[k] === 'object' && !Object.keys(par[k]).length) delete par[k];
    }
    if (this.root && typeof this.root === 'object' && !Object.keys(this.root).length) this.root = null;
  }
  genKey() { return '-K' + String(++this.keySeq).padStart(6, '0'); }
  notify() {
    for (const L of this.valueL) {
      if (L.dead) continue;
      if (!L.client.connected) continue;   // غير المتصل لا يستلم؛ يُعاد تزامنه عند عودته (drop)
      const v = toRead(clone(this.getAt(L.path)));
      const ser = JSON.stringify(v);
      if (ser === L.lastSer) continue;       // لا حدث بلا تغيير (سلوك Firebase)
      L.lastSer = ser;
      const c = L.client;
      // الترتيب كـFirebase: تحديث لا يسبق اللقطة الأولى لمستمع جديد (v35.8 — كان تحديث يصل بعد رحلة
      // واحدة يسبق لقطة التسجيل التي تحتاج رحلتين، فتكتب اللقطةُ القديمة فوقه)
      const delay = Math.max(c.down, (L.readyAt || 0) - clock.now);
      clock.setTimeout(() => { if (!L.dead && c.connected) c.safe(() => L.cb(makeSnap(L.key, v))); }, delay);
    }
    for (const C of this.childL) {
      if (C.dead) continue;
      if (!C.client.connected) continue;   // غير المتصل لا يستلم؛ يستلم ما فاته عند عودته (drop) — مراجعة v35.7
      const cur = this.getAt(C.path);
      if (C.removed) {
        const now = cur && typeof cur === 'object' ? cur : {}, c = C.client;
        for (const [k, v] of [...C.removed]) if (now[k] === undefined) { C.removed.delete(k); clock.setTimeout(() => { if (!C.dead && c.connected) c.safe(() => C.cb(makeSnap(k, v))); }, c.down); }
        for (const k of Object.keys(now)) C.removed.set(k, clone(now[k]));
        continue;
      }
      if (!cur || typeof cur !== 'object') continue;
      if (C.changed) {
        for (const k of Object.keys(cur).sort()) {
          const ser = JSON.stringify(cur[k]), was = C.changed.get(k);
          C.changed.set(k, ser);
          if (was === undefined || was === ser) continue;
          const v = clone(cur[k]), c = C.client;
          clock.setTimeout(() => { if (!C.dead && c.connected) c.safe(() => C.cb(makeSnap(k, v))); }, c.down);
        }
        continue;
      }
      for (const k of Object.keys(cur).sort()) if (!C.seen.has(k)) {
        C.seen.add(k); const v = clone(cur[k]); const c = C.client;
        const delay = Math.max(c.down, (C.readyAt || 0) - clock.now);
        clock.setTimeout(() => { if (!C.dead && c.connected) c.safe(() => C.cb(makeSnap(k, v))); }, delay);
      }
    }
  }
  // صفحة أُغلقت (dead) لا تكتب شيئاً بعد إغلاقها ولا تكمل: طلب لم يصل الخادم قبل الإغلاق يضيع
  // (v35.8 — كان بحث جارٍ في صفحة مغلقة يكمل وينشئ غرفة منتظرة بلا صاحب: غير واقعي)
  // writes: [[path, value]] — تُطبَّق كلها أو لا شيء (كتابة متعددة المسارات ذرّية)، بعد فحص القواعد لحظة وصولها
  // 3.6أ: كتابة جهاز غير متصل تنتظر عودته (كالحزمة: تُرسل عند الاتصال) — كانت تصل الخادم والجهاز "منقطع"، فلا يغيب نبضه أبداً
  write(client, writes, op = 'write') {
    // 3.6أ: نبض المباراة (كل 3 ثوانٍ) لا يُعدّ في "كتابات الهدوء" — يُعدّ وحده
    if (writes.length === 1 && String(writes[0][0]).startsWith('live/')) client.liveWrites = (client.liveWrites || 0) + 1;
    // 2ب: فهرس المباريات الجارية (إدراج مرة وعدد المشاهدين ومحو بالنهاية) يُعدّ وحده — ليس "كتابات هدوء" ولا بحثاً
    else if (writes.every(([p]) => String(p).startsWith('watch/'))) client.watchWrites = (client.watchWrites || 0) + 1;
    else client.writes = (client.writes || 0) + 1;
    return new Promise((res, rej) => {
      const send = () => clock.setTimeout(() => {
        if (client.dead) return;
        const resolved = writes.map(([p, v]) => [p, resolveSV(clone(v), clock.now)]);
        if (!this.allowWrite(client, resolved, op)) { clock.setTimeout(() => rej(DENIED()), client.down); return; }
        for (const [p, v] of resolved) this.setAt(p, v);
        this.notify(); clock.setTimeout(res, client.down);
      }, client.up);
      if (client.connected || client.dead) send(); else (client.waiters ||= []).push(send);
    });
  }
  transaction(client, path, fn) {
    if (String(path).startsWith('watch/')) client.watchWrites = (client.watchWrites || 0) + 1;   // 2ب: يُعدّ وحده
    else client.writes = (client.writes || 0) + 1;
    return new Promise((res, rej) => {
      clock.setTimeout(() => {
        if (client.dead) return;
        // المعاملة تقرأ مسارها (Firebase يستمع إليه): بلا صلاحية قراءة تُرفض كلها (3.3ج-1 — قراءة الدعوات صارت لصاحبها ومرسلها)
        if (!this.allowRead(client, path, 'transaction-read')) { clock.setTimeout(() => rej(DENIED()), client.down); return; }
        const cur = toRead(clone(this.getAt(path)));
        let out;
        try { out = fn(cur); } catch (e) { rej(e); return; }
        if (out === undefined) { clock.setTimeout(() => res({ committed: false, snapshot: makeSnap(path, cur) }), client.down); return; }
        const val = resolveSV(clone(out), clock.now);
        if (!this.allowWrite(client, [[path, val]], 'transaction')) { clock.setTimeout(() => rej(DENIED()), client.down); return; }
        this.setAt(path, val); this.notify();
        const now = toRead(clone(this.getAt(path)));
        clock.setTimeout(() => res({ committed: true, snapshot: makeSnap(path, now) }), client.down);
      }, client.up);
    });
  }
  addValue(client, path, cb, errCb) {
    // قراءة مرفوضة: المستمع يُلغى (كـFirebase: لا بيانات، ومعالج الخطأ إن وُجد)
    if (!this.allowRead(client, path, 'listen')) {
      if (errCb) clock.setTimeout(() => client.safe(() => errCb(DENIED())), client.up + client.down);
      return () => {};
    }
    const L = { client, path, cb, key: this.parts(path).pop() || null, dead: false, lastSer: undefined };
    if (path === '.info/connected') {
      client.connL.push(L);
      clock.setTimeout(() => { if (!L.dead) client.safe(() => cb(makeSnap('connected', client.connected))); }, 1);
      return () => { L.dead = true; };
    }
    if (path === '.info/serverTimeOffset') {
      // client.serverOffset: تقدير هذا الجهاز لساعة الخادم منحرف (موجب = يظنها متقدّمة) — المراجعة #7
      clock.setTimeout(() => { if (!L.dead) client.safe(() => cb(makeSnap('serverTimeOffset', client.serverOffset || 0))); }, 1);
      return () => { L.dead = true; };
    }
    const v = toRead(clone(this.getAt(path)));
    L.lastSer = JSON.stringify(v);
    L.readyAt = clock.now + client.up + client.down;
    this.valueL.add(L);
    clock.setTimeout(() => { if (!L.dead) client.safe(() => cb(makeSnap(L.key, v))); }, client.up + client.down);
    return () => { L.dead = true; this.valueL.delete(L); };
  }
  addChild(client, path, cb, errCb, changed = false, removed = false) {
    if (!this.allowRead(client, path, 'listen')) {
      if (errCb) clock.setTimeout(() => client.safe(() => errCb(DENIED())), client.up + client.down);
      return () => {};
    }
    const C = { client, path, cb, seen: new Set(), dead: false, readyAt: clock.now + client.up + client.down, changed: changed ? new Map() : null, removed: removed ? new Map() : null };
    const cur = this.getAt(path);
    const initial = cur && typeof cur === 'object' ? Object.keys(cur).sort() : [];
    initial.forEach(k => C.seen.add(k));
    const snapVals = initial.map(k => [k, clone(cur[k])]);
    if (changed) for (const [k, v] of snapVals) C.changed.set(k, JSON.stringify(v));
    else if (removed) for (const [k, v] of snapVals) C.removed.set(k, v);
    else clock.setTimeout(() => { if (!C.dead) for (const [k, v] of snapVals) client.safe(() => cb(makeSnap(k, v))); }, client.up + client.down);
    this.childL.add(C);
    return () => { C.dead = true; this.childL.delete(C); };
  }
}

// تنفيذ أوامر onDisconnect على خادم (حقيقي أو نسخة ظلّ محلية)
function applyOps(srv, ops) {
  for (const o of ops) {
    if (o.op === 'remove') srv.setAt(o.path, null);
    else if (o.op === 'set') srv.setAt(o.path, resolveSV(clone(o.v), clock.now));
    else if (o.op === 'update') for (const [k, v] of Object.entries(o.v)) srv.setAt(o.path + '/' + k, resolveSV(clone(v), clock.now));
  }
}

function makeFdb(server, client) {
  const cleanPath = p => String(p || '').replace(/^\/+|\/+$/g, '');
  return {
    getDatabase: () => ({}),
    ref: (db, p = '') => { const path = cleanPath(p); return { path, key: path.split('/').pop() || null }; },
    serverTimestamp: () => ({ '.sv': 'timestamp' }),
    // استعلامات القراءة (3.3ج-5ب): القيود تُحمل على المرجع، وget يطبّقها ويفحص القواعد بها
    ...Q,
    // get() أثناء الانقطاع ينتظر العودة ثم يقرأ من الخادم (كـ Firebase: لا جواب من شبكة غائبة)
    get: (r) => new Promise((res, rej) => {
      const go = () => clock.setTimeout(() => {
        if (!server.allowRead(client, r.path, r.q ? 'get-query' : 'get', r.q)) { clock.setTimeout(() => rej(DENIED()), client.down); return; }
        server.reads = server.reads || [];
        server.reads.push({ who: client.name, path: r.path, q: r.q || null, at: clock.now });
        const v = toRead(clone(applyQuery(server.getAt(r.path), r.q || []))); clock.setTimeout(() => res(makeSnap(r.key, v)), client.down);
      }, client.up);
      if (client.connected || client.dead) go(); else (client.waiters ||= []).push(go);
    }),
    set: (r, v) => server.write(client, [[r.path, v]], 'set'),
    update: (r, obj) => {
      if (/^users\/[^/]+\/presence$/.test(r.path) && obj && obj.state && !client.dead) {
        client.presence.push({ at: clock.now, s: obj.state }); client.event('PRES', obj.state);
      }
      const ws = Object.entries(obj).map(([k, v]) => [(r.path + '/' + k).split('/').filter(Boolean).join('/'), v]);
      // 3.3هـ: كالحزمة الحقيقية — مسار أبٌ لمسار آخر في update نفسه يُرفض قبل الإرسال
      for (const [a] of ws) for (const [b] of ws) if (a !== b && (a === '' || b.startsWith(a + '/')))
        return Promise.reject(new Error(`update failed: values argument contains a path /${a} that is ancestor of another path /${b}`));
      return server.write(client, ws, 'update');
    },
    remove: (r) => server.write(client, [[r.path, null]], 'remove'),
    push: (r) => { const key = server.genKey(); return { path: r.path + '/' + key, key }; },
    runTransaction: (r, fn) => server.transaction(client, r.path, fn),
    onValue: (r, cb, errCb) => server.addValue(client, r.path, cb, typeof errCb === 'function' ? errCb : null),
    onChildAdded: (r, cb, errCb) => server.addChild(client, r.path, cb, typeof errCb === 'function' ? errCb : null),
    // 3.8أ: محتوى مفتاحٍ وصل من قبل تبدّل
    onChildChanged: (r, cb, errCb) => server.addChild(client, r.path, cb, typeof errCb === 'function' ? errCb : null, true),
    onChildRemoved: (r, cb, errCb) => server.addChild(client, r.path, cb, typeof errCb === 'function' ? errCb : null, false, true),
    off: () => {},
    // 3.6ب (3.9): صفحة متوقفة تقطع اتصالها — الخادم ينفّذ ما بقي من أوامر انقطاعها، ولا يصلها شيء بعدها
    goOffline: () => { client.event('act', 'قطع الاتصال (صفحة متوقفة)'); client.wentOffline = true; client.connected = false; client.fireOnDisconnect(150); },
    // أوامر الانقطاع: القواعد تُفحص لحظة التسجيل (كـFirebase: "The server checks security to make sure the user
    // can perform the write event requested") — وتُنفَّذ لاحقاً كما سُجّلت بلا فحص جديد
    onDisconnect: (r) => {
      const reg = (op, writes) => {
        const resolved = writes.map(([p, v]) => [p, resolveSV(clone(v), clock.now)]);
        if (!server.allowWrite(client, resolved, 'onDisconnect.' + op.op)) return Promise.reject(DENIED());
        client.onDisc.push(op); return Promise.resolve();
      };
      return {
      remove: () => reg({ path: r.path, op: 'remove' }, [[r.path, null]]),
      set: (v) => reg({ path: r.path, op: 'set', v }, [[r.path, v]]),
      update: (v) => reg({ path: r.path, op: 'update', v }, Object.entries(v || {}).map(([k, x]) => [r.path + '/' + k, x])),
      cancel: () => { client.onDisc = client.onDisc.filter(o => !(o.path === r.path || o.path.startsWith(r.path + '/'))); return Promise.resolve(); },
      };
    },
  };
}

// ═════════ DOM وهمي ═════════
class FakeClassList {
  constructor() { this.s = new Set(); }
  add(...c) { c.forEach(x => this.s.add(x)); }
  remove(...c) { c.forEach(x => this.s.delete(x)); }
  toggle(c, force) { const want = force === undefined ? !this.s.has(c) : !!force; if (want) this.s.add(c); else this.s.delete(c); return want; }
  contains(c) { return this.s.has(c); }
}
class FakeElement {
  constructor(doc, tag, id) {
    this.doc = doc; this.tagName = String(tag || 'div').toUpperCase(); this.id = id || '';
    this.classList = new FakeClassList(); this.style = {}; this.dataset = {}; this.children = [];
    this._h = {}; this._html = ''; this.value = ''; this.disabled = false;
    this.offsetWidth = 0; this.parentNode = null; this.attributes = {};
  }
  get textContent() { return String(this.innerHTML).replace(/<[^>]+>/g, ''); }
  set textContent(v) { this._html = String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;'); this.children = []; }
  get innerHTML() { return this._html + this.children.map(c => c.outerHTML).join(''); }
  set innerHTML(v) { this._html = String(v ?? ''); this.children = []; }
  get outerHTML() { const t = this.tagName.toLowerCase(); return `<${t} class="${this.className}">${this.innerHTML}</${t}>`; }
  set className(v) { this.classList = new FakeClassList(); String(v).split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c)); }
  get className() { return [...this.classList.s].join(' '); }
  get parentElement() { return this.parentNode; }
  addEventListener(t, fn) { (this._h[t] ||= []).push(fn); }
  removeEventListener(t, fn) { this._h[t] = (this._h[t] || []).filter(f => f !== fn); }
  dispatch(t) {
    const ev = { type: t, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} };
    const outs = [];
    for (const fn of (this._h[t] || [])) outs.push(this.doc.client.safe(() => fn.call(this, ev)));
    return Promise.all(outs);
  }
  click() { return this.dispatch('click'); }
  appendChild(c) { this.children.push(c); c.parentNode = this; this.doc.onAppend(this, c); return c; }
  append(...cs) { cs.forEach(c => this.appendChild(c)); }
  prepend(c) { return this.appendChild(c); }
  removeChild(c) { this.children = this.children.filter(x => x !== c); c.parentNode = null; return c; }
  remove() { this.parentNode?.removeChild(this); }
  insertBefore(c) { return this.appendChild(c); }
  replaceWith() {}
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  focus() {} blur() {} scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; }
  closest() { return null; }
  contains() { return false; }
  cloneNode() { return new FakeElement(this.doc, this.tagName, this.id); }
}
const INITIALLY_HIDDEN = ['search-countdown', 'ai-suggest-box', 'approval-modal', 'start-countdown',
  'online-step-searching', 'online-step-multi-count', 'online-step-multi-lobby', 'online-step-random-count',
  'online-step-lobby', 'online-step-playing', 'online-error', 'multi-start-btn',
  'board', 'invite-notification', 'winner-screen'];   // اللوحة ونافذة الدعوة مخفيتان في البداية (v35.9)
class FakeDocument {
  constructor(client) {
    this.client = client; this.els = new Map();
    this.body = new FakeElement(this, 'body'); this.documentElement = new FakeElement(this, 'html');
    for (const id of INITIALLY_HIDDEN) this.getElementById(id).classList.add('hidden');
  }
  onAppend(parent, child) { if (parent === this.body && child.textContent) this.client.event('toast', child.textContent); }
  getElementById(id) {
    if (!this.els.has(id)) { const el = new FakeElement(this, 'div', id); if (id === 'grid-size') el.value = '4'; this.els.set(id, el); }
    return this.els.get(id);
  }
  createElement(tag) { return new FakeElement(this, tag); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  addEventListener() {} removeEventListener() {}
}

// ═════════ العالم واللاعبون ═════════
const STUBS = {
  'audioManager.js': `export const audioManager = new Proxy({}, { get: () => () => {} });`,
  'scoreboard.js': `export function updateScoreboard() {}`,
  'config.js': `export const config = {};`,
  // اللوحة: الحركة الخاصة "__final__" تكمل اللوحة (كما يفعل boardRenderer عند آخر مربع: تُعلَّم
  // المباراة منتهية ثم تُستدعى النهاية الطبيعية مباشرة) — v35.7
  // دفعة الثغرات (1.16): وكالحقيقي — الجماعية تُعلَّم "منتهية" عند نهايتها الطبيعية
  'boardRenderer.js': `import { state } from './state.js'; import { endGame } from './gameEnd.js'; import { onlineManager } from './firebase.js';
    export function applyOnlineMove(key, cfg, nextTurn, by, bank, silent) {
      if (silent) (globalThis.__replayed ||= []).push({ key, by });
      else (globalThis.__live ||= []).push({ key, by, nextTurn });   // 3.8أ: ما وصل اللوحة حيّاً، والدور كما حسبه الحَكَم
      if (key === '__final__' && !state.gameFinished) { state.gameFinished = true;
        if (cfg.aiMode === 'online') onlineManager.stopAgeRenewal();
        if (cfg.aiMode === 'online' && cfg.multiPlayers) onlineManager.markMultiFinished().catch(() => {});
        endGame(cfg, state.scores || {}); } }
    export function undoLine(key) { (globalThis.__undone ||= []).push(key); return true; }
    export function skipInactiveTurn() {} export function waitForRender() { return Promise.resolve(); }
    export function boardReady() { return Promise.resolve(); }
    export function replayPower(by, pw) { (globalThis.__replayed ||= []).push({ pw, by }); }`,
  'turnTimer.js': `export function setBank() {} export function applyClockState() {} export function stopTurnTimer() {}
    export function isTimerEnabled() { return false; } export function startTurnTimer() {}
    export function wasIdle() { return !!globalThis.__idle; }`,   // 3.7: الحقيقي في tests/sim/played37.mjs
  'state.js': `export const state = {};`,
  // 3.8أ: فحوص الشبكة تلعب بخطوط رمزية ('h_0_0') — حَكَمها يقبل كل قيد مرة ويأخذ الدور كما كُتب. والحَكَم الحقيقي بخيار judge
  // (تعريفا السجل كما في core/replay.js — تستعملهما firebase.js الحقيقية)
  'replay.js': `export const logKey = (n) => String(n).padStart(4, '0'); export function logSequence(log) { const out = []; for (let m; (m = log && log[logKey(out.length)]); ) out.push(m); return out; }
export const entryId = (m) => m.by + '|' + m.seq + '|' + m.key + '|' + (m.pw || '');
export function createJudge() { let turn = 1; const ids = new Set(); return { feed(m) { const id = [m.by, m.seq, m.key, m.pw || ''].join('|');
      if (ids.has(id)) return { ok: false, why: 'dup', turn }; ids.add(id); if (typeof m.nextTurn === 'number') turn = m.nextTurn; return { ok: true, turn: m.nextTurn }; }, drop() {} }; }
    export const isInnocent = (w) => w === 'dup' || w === 'stale';`,
  'auth.js': `export function getCurrentUser() { return globalThis.__user; } export function onUserChange() {}`,
  // نافذة النهاية: نلتقط كل نهاية (ومعها من خرج والعنوان) وكل تسجيل انسحاب — v35.6
  // + v35.7: تسجيل الخروج من مباراة جماعية جارية (السبب والمركز)، والترتيب النهائي من
  //   matchResult الحقيقي (المركز الذي يُسجَّل ويُعرض فعلاً)
  'gameEnd.js': `import { computeMatchResult } from './matchResult.js';
    export function playedNow() { return typeof globalThis.__played === 'number' ? globalThis.__played : 0; }
    const rk = R => R.ranking.map(r => ({ player: r.player, rank: r.rank, exited: r.exited }));
    export async function endGame(cfg, scores, forced, loser, exitInfo, opts) {
      // كـgameEnd.js الحقيقي (v35.7): النهاية الطبيعية بالجماعي أونلاين تُحسب بعد لحظة (يُفحص في results.mjs)
      if (!forced && cfg.aiMode === 'online' && cfg.multiPlayers) await new Promise(res => setTimeout(res, 0));
      const R = computeMatchResult(cfg, scores || {}, { exitInfo, loserPlayer: loser });
      globalThis.__onEnd({ kind: 'end', forced: !!forced, exitInfo: exitInfo || null, title: (opts && opts.title) || null, played: opts ? opts.played : undefined, loseCoins: (opts && opts.loseCoins) || null,
        myRank: R.myRank, myResult: R.myResult, ranking: rk(R) }); }
    export async function recordForfeit(cfg, scores) {
      const me = cfg ? cfg.onlinePlayerNum : null;
      const R = computeMatchResult(cfg, scores || {}, { exitInfo: { [me]: 'انسحب' } });
      globalThis.__onEnd({ kind: 'forfeit', me, myRank: R.myRank });
      // كالحقيقي (3.6ب — 1.18): الخسارة في مدخل الخسارة المؤقتة نفسه (وهو "l" أصلاً) ثم يُمحى المؤشر — بعد "ما زلتُ صاحب الحساب؟"
      if (cfg && cfg._prov && typeof cfg._afterRecord === 'function' && (typeof cfg._stillMine !== 'function' || await cfg._stillMine()))
        cfg._afterRecord(cfg._prov.h); }
    export function recordElimination(cfg, scores, reason, opts) {
      const pend = opts && opts.pending ? { exitInfo: { [cfg.onlinePlayerNum]: 'x' } } : {};
      const R = computeMatchResult(cfg, scores || {}, pend);
      if (R.me == null) return null;
      globalThis.__onEnd({ kind: 'elim', reason, silent: !!(opts && opts.silent), idle: !!(opts && opts.idle), me: R.me, myRank: R.myRank, count: R.count, ranking: rk(R) });
      return { R, coins: Promise.resolve({ earned: 0, total: null }), recorded: Promise.resolve(null) }; }`,
  // 2أ (قرار 2): نهاية المشاهدة تكشف أدوات اللاعبين (شريط الأدوات — عرض فقط)
  'powersUI.js': `export const __inv = []; export function refreshInventory(cfg) { __inv.push(!!(cfg && cfg.spectator)); } export function initPowersUI() {}`,
  'firebase-app.js': `export function initializeApp() { return {}; } export function getApps() { return []; }`,
  'firebase-database.js': `const F = globalThis.__fdb; export const { getDatabase, ref, set, get, onValue, update, onDisconnect, remove, off, runTransaction, onChildAdded, onChildChanged, onChildRemoved, push, serverTimestamp, query, orderByChild, orderByValue, limitToFirst, limitToLast, startAt, endAt, goOffline } = F;`,
};
const REAL = { 'firebase.js': '/js/firebase.js', 'onlineGame.js': '/js/ui/onlineGame.js', 'matchResult.js': '/js/core/matchResult.js',
  'turnManager.js': '/js/ui/turnManager.js',    // النص الظاهر فوق اللوحة (فحص v35.7)
  'inviteUI.js': '/js/ui/inviteUI.js', 'invite.js': '/js/invite.js',    // دعوات الأصدقاء (v35.9)
  'presence.js': '/js/presence.js',     // الحضور الحقيقي: ما يكتبه هو ما يراه الأصدقاء (v35.9)
  'safeText.js': '/js/ui/safeText.js',  // تهريب النصوص الحقيقي (v36.0 — 1.10)
  'roomCode.js': '/js/core/roomCode.js',   // رقم الغرفة 8 خانات (3.3ج-6)
  'powers.js': '/js/core/powers.js', 'specialSquares.js': '/js/core/specialSquares.js', 'utils.js': '/js/utils.js',   // 3.8أ
  'presenceRules.js': '/js/core/presenceRules.js' }; // 3.6أ: الحضور والمهلة ورصيد الغياب
// 3.3ج-6: شكل رقم الغرفة الجديد (8 خانات من 31 رمزاً بلا 0/O و1/I/L)
export const isRoomCodeShape = (c) => /^[2-9A-HJKMNP-Z]{8}$/.test(String(c));

export class World {
  constructor() { this.server = new Server(this); this.clients = []; this.timeline = []; this.errors = []; this.quiet = false; }
  log(who, kind, msg) { const line = `${rel()}s  ${who.padEnd(6)} ${kind.padEnd(7)} ${msg}`; this.timeline.push(line); if (!this.quiet) console.log(line); }
  async client(name, opts = {}) {
    const c = new Client(this, name, opts);
    // 3.3ب-1: لاعبو المحاكي أصدقاء متبادلون (كما في الواقع: الدعوة وردّها بين صديقين فقط — قواعد 3.3أ-2)
    // تُزرع كبيانات خادم (لا تمرّ بالقواعد). friends:false = لاعب غريب عن الكل
    if (opts.friends !== false) for (const o of this.clients) if (o.uid !== c.uid && o.friendsAll !== false) {
      this.server.setAt(`users/${c.uid}/friends/${o.uid}`, { name: o.name });
      this.server.setAt(`users/${o.uid}/friends/${c.uid}`, { name: c.name });
    }
    if (opts.friends === false) c.friendsAll = false;
    await c.boot(); this.clients.push(c); return c;
  }
  startSampler(ms = 100) {
    this._sampler = clock.setInterval(() => this.clients.forEach(c => c.sample()), ms);
  }
  async run(ms) { await clock.tickAsync(ms); }
  // إنهاء العالم: كل اللاعبين "موتى" + مسح كل المؤقّتات وإعادة الساعة (لتشغيلات متتالية)
  dispose() { this.clients.forEach(c => { c.dead = true; }); clock.reset(); }
  rooms() { return clone(this.server.getAt('rooms')) || {}; }
  // 3.8أ: القواعد لا تقبل "نهاية طبيعية" قبل أن يكون في السجل قيود بعدد خطوط اللوحة — الفحوص الرمزية تملؤه إلا الأخير
  fillLog(code) {
    const c = this.server.getAt(`rooms/${code}/cfg`) || {}, n = c.rows * (c.cols - 1) + c.cols * (c.rows - 1);
    for (let i = 0; i < n - 1; i++) { const p = `log/${code}/${String(i).padStart(4, '0')}`; if (!this.server.getAt(p)) this.server.setAt(p, { key: 'f' + i, by: 1, seq: -1 - i, s: 'fill0001', t: clock.now }); }
    this.server.notify();
    return String(n - 1).padStart(4, '0');
  }
}

class Client {
  constructor(world, name, { up = 30, down = 30, uid, tab = null, resume = false, device = null, judge = false } = {}) {
    this.realJudge = judge;   // 3.8أ: حَكَم السجل الحقيقي (core/replay.js)
    this.world = world; this.name = name; this.uid = uid || ('uid_' + name);
    // 3.6ب: تخزين التبويب (sessionStorage) — صفحة تُحدَّث في التبويب نفسه تأخذ تخزين سابقتها (tab)، وresume: الصفحة تبدأ
    // بالتحقق من مباراتي (checkResume كما يفعل main.js بعد الدخول) لا بأخذ الجلسة مباشرة
    this.tab = tab || { _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
    // تخزين الجهاز (localStorage — يبقى بعد إغلاق التطبيق): التبويب نفسه = الجهاز نفسه، أو جهاز يُمرَّر صراحة (نسخة تبويب)
    this.device = device || this.tab.__dev || { _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
    if (!this.tab.__dev) this.tab.__dev = this.device;
    this.resumeMode = resume;
    this.up = up; this.down = down; this.connected = true; this.connL = []; this.onDisc = [];
    this.last = ''; this.matches = []; this.ends = []; this.presence = [];
  }
  event(kind, msg) { this.world.log(this.name, kind, msg); }
  safe(fn) {
    if (this.dead) return;
    try {
      const r = fn();
      if (r && typeof r.then === 'function') return r.then(undefined, e => this.error(e));
      return r;
    } catch (e) { this.error(e); }
  }
  error(e) { const m = (e && (e.stack || e.message)) || String(e); this.world.errors.push(`${this.name}: ${m}`); this.event('ERROR', String(m).split('\n').slice(0, 3).join(' | ')); }
  async boot() {
    const doc = new FakeDocument(this);
    const self = this;
    const g = {
      document: doc,
      navigator: { clipboard: { writeText() { return Promise.resolve(); } }, onLine: true },
      crypto: { getRandomValues: (a) => globalThis.crypto.getRandomValues(a) },   // 3.3ج-6: رقم الغرفة والتذكرة من crypto كالمتصفح
      setTimeout: (f, ms, ...a) => clock.setTimeout(() => self.safe(() => f(...a)), ms),
      clearTimeout: id => clock.clearTimeout(id),
      setInterval: (f, ms, ...a) => clock.setInterval(() => self.safe(() => f(...a)), ms),
      clearInterval: id => clock.clearInterval(id),
      requestAnimationFrame: f => clock.setTimeout(() => self.safe(() => f(clock.now)), 16),
      cancelAnimationFrame: id => clock.clearTimeout(id),
      Date: clock.Date,
      performance: { now: () => clock.now - T0 },
      localStorage: this.device,
      sessionStorage: this.tab,
      location: { reload: () => self.event('act', 'تحديث الصفحة (زر)') },
      console: { log() {}, warn() {}, info() {}, debug() {}, error: (...a) => self.event('cerr', a.map(String).join(' ').slice(0, 200)) },
      __fdb: makeFdb(this.world.server, this),
      __user: { uid: this.uid, displayName: this.name },
      __onEnd: (e) => {
        if (self.dead) return;
        self.ends.push({ at: clock.now, ...e });
        self.event('END', e.kind === 'end' ? `نافذة النتيجة: "${e.title || 'نهاية طبيعية'}" خرج=${JSON.stringify(e.exitInfo)} مركزي=${e.myRank}`
          : e.kind === 'elim' ? `تسجيل خروجي (${e.reason}) — المركز ${e.myRank} من ${e.count}`
          : `تسجيل خسارة الانسحاب — المركز ${e.myRank}`);
      },
    };
    g.window = g; g.globalThis = g;
    this.doc = doc;
    this.ctx = vm.createContext(g);
    const cache = new Map();
    const getMod = (key) => {
      if (cache.has(key)) return cache.get(key);
      let src;
      if (key === 'replay.js' && self.realJudge) src = fs.readFileSync(PROJECT + '/js/core/replay.js', 'utf8');
      else if (REAL[key]) src = fs.readFileSync(PROJECT + REAL[key], 'utf8');
      else if (STUBS[key] !== undefined) src = STUBS[key];
      else throw new Error('no module: ' + key);
      const m = new vm.SourceTextModule(src, { context: this.ctx, identifier: `${this.name}:${key}` });
      cache.set(key, m); return m;
    };
    const keyOf = spec => spec.split('?')[0].split('/').pop();
    const root = getMod('onlineGame.js');
    await root.link(async (spec) => getMod(keyOf(spec)));
    await root.evaluate();
    // دعوات الأصدقاء (v35.9): inviteUI.js وinvite.js الحقيقيان فوق نفس firebase.js
    const invRoot = getMod('inviteUI.js');
    await invRoot.link(async (spec) => getMod(keyOf(spec)));
    await invRoot.evaluate();
    this.mods = { og: root.namespace, fb: getMod('firebase.js').namespace, config: getMod('config.js').namespace.config, ctx: this.ctx,
      state: getMod('state.js').namespace.state, inv: invRoot.namespace };
    this.om = this.mods.fb.onlineManager;
    this.mods.pres = getMod('presence.js').namespace;
    this.mods.pres.initPresence();
    const client = this;
    // كما يفعل main.js (launchGame) عند بدء كل مباراة: مباراة جديدة = غير منتهية، واللوحة ظاهرة
    const onGameStart = () => {
      client.mods.state.gameFinished = false;
      client.el('board').classList.remove('hidden');
      client.onlineUI.startPresenceSync();   // كما في main.js (launchGame) — الحضور يتبع المباراة (v35.9)
      const cfg = client.mods.config;
      const nums = client.om._isMulti
        ? Object.values(cfg.multiPlayers || {}).map(p => p.num).sort()
        : [1, 2];
      // كما يفعل main.js (نمط البنك أونلاين): أصغر مقعد يهيّئ الساعة — 3.6أ: ومعها بدء المباراة بساعة الخادم ورصيد الغياب
      // (بنك اللوحة بحجمها كما في TIME_BANKS — القواعد تشترطه لغرف 38)
      const banks = {}; nums.forEach(n => { banks[n] = ({ 3: 120, 4: 180, 5: 240, 6: 300 })[cfg.rows] || 180; });
      if (cfg._resuming) {
        // 3.6ب: العودة لمباراة جارية — الساعة قائمة عند الخادم (كما في main.js)
      } else if (!client.noClockInit && nums.length && cfg.onlinePlayerNum === Math.min(...nums)) {
        client.safe(() => client.om.initClock(banks, Math.min(...nums)));
      } else if (!client.noClockInit && !client.noClockFallback && nums.length) {
        // كما في main.js (المراجعة #9): غيره يكتبها بعد مهلة إن لم تُكتب
        const sorted = nums.slice().sort((a, b) => a - b);
        client.safe(() => client.om.ensureClock(banks, sorted[0], 5000 + 1000 * Math.max(1, sorted.indexOf(cfg.onlinePlayerNum))));
      }
      client.matches.push({ at: clock.now, num: cfg.onlinePlayerNum, nums, turn: client.mods.state.currentPlayer, room: client.om.roomCode });
      client.event('MATCH', `بدأت مباراة غرفة=${client.om.roomCode} أنا=${cfg.onlinePlayerNum} اللاعبون=[${nums}] الدور الأول=${client.mods.state.currentPlayer}`);
    };
    this.onlineUI = this.mods.og.initOnlineGame({
      onGameStart,
      gameSetupApi: { startAIGame: (size, diff) => client.event('AI', `لعب ضد الكمبيوتر (${diff})`) },
      // كما في main.js (3.6ب): صفحة أخرى أخذت الحساب — دعوة تنتظر تُلغى قبل قطع الاتصال
      onDormant: (why) => { client.event('DORMANT', why); return client.mods.inv.resetInvites(); },
      // 2ب (قرار 10-و): كود مباراة بدأت في خانة الانضمام — "بدأت — تشاهدها؟" (watchAnswer: الجواب، والافتراضي نعم)
      confirmWatch: (msg) => { client.watchAsked = (client.watchAsked || 0) + 1; client.event('ASK', `${msg} — ${client.watchAnswer === false ? 'لا' : 'نعم'}`); return client.watchAnswer !== false; },
    });
    // 3.6ب: كما يفعل main.js بعد الدخول — تأخذ الصفحة الحساب (checkResume: بعد التحقق من مباراة تركتها)
    // (وقبلها كما في main.js — قرار 2026-12-16: غطاء "جاري الرجوع" لحظة فتح الصفحة إن كان على الجهاز تلميح مباراة، ويُرفع
    // إن كان لحساب آخر)
    if (this.resumeMode) {
      this.mods.og.bootResumeCover(); this.mods.og.coverForUser(this.uid);
      this.bootCover = this.cover();
      this.resumeP = this.onlineUI.checkResume();
    }
    else this.safe(() => this.om.takeSession());
    // دعوات الأصدقاء: نفس الخطافات التي يمرّرها main.js (الشاشات هنا خطوات الأونلاين، والرسائل تُسجَّل)
    this.inviteEnds = []; this.joinFails = [];
    const turnInd = this.el('online-turn-indicator');
    this.mods.inv.initInvites({
      activity: () => client.onlineUI.activity(),
      goIdle: async (kind) => {
        if (kind === 'waiting') return await client.onlineUI.cancelWaiting();
        if (kind === 'done') { await client.exitToMenu(); return client.onlineUI.activity() === 'idle'; }
        return kind === 'idle';
      },
      myName: () => client.name,
      // 2أ (قرار 10-هـ): كما في main.js — إرسال دعوة وأنا أشاهد مباراة جارية يسأل أولاً (confirmAnswer: جواب السؤال)
      confirmLeave: () => {
        let watching = false;
        try { watching = client.mods.og.matchPresence().state === 'watching' && !client.el('board').classList.contains('hidden'); } catch {}
        if (!watching) return true;
        client.confirmAsked = (client.confirmAsked || 0) + 1;
        client.event('ASK', `دعوتك تُنهي مشاهدتك — ${client.confirmAnswer === false ? 'لا' : 'نعم'}`);
        return client.confirmAnswer !== false;
      },
      prepareInviterConfig: () => {
        const cfg = client.mods.config;
        cfg.rows = cfg.cols = 4; cfg.players = 2; cfg.online = true; cfg.onlinePlayerNum = 1;
        return cfg;
      },
      onWaiting: (code, fname, secs) => {
        client.event('INV', `أرسل دعوة لـ${fname} (غرفة ${code}) — بانتظار الرد ${secs}ث`);
        client.el('room-code-display').classList.add('hidden');
        client.onlineUI.showStep('lobby');
        client.el('lobby-status-text').textContent = `بانتظار ${fname}... ⏳ ${secs}`;
      },
      onWaitTick: (left, fname) => { client.el('lobby-status-text').textContent = `بانتظار ${fname}... ⏳ ${left}`; },
      onOpponentJoined: (opp) => {
        const cfg = client.mods.config;
        cfg.onlinePlayerNames = { 1: client.name, 2: opp };
        client.onlineUI.showStep('playing');
        client.mods.og.launchOnlineGame(1, turnInd, onGameStart);
      },
      onInviteAbandoned: () => { client.event('INV', 'أُلغيت دعوتي (تركت شاشة الانتظار)'); },
      onInviteEnded: (reason, fname) => {
        client.inviteEnds.push(reason);
        client.event('INV', `انتهت دعوتي لـ${fname}: ${reason}`);
        client.onlineUI.showStep('name');
        client.mods.inv.showInviteAlert(client.mods.inv.inviteEndText(reason, fname));
      },
      onJoining: () => {
        const cfg = client.mods.config;
        cfg.online = true; cfg.onlinePlayerNum = 2;
        client.onlineUI.showStep('playing');
      },
      onJoined: (roomData, inv) => {
        const cfg = client.mods.config;
        cfg.rows = roomData.cfg.rows; cfg.cols = roomData.cfg.cols; cfg.players = 2;
        cfg.onlinePlayerNames = { 1: roomData.p1name || inv.fromName, 2: client.name };
        client.mods.og.launchOnlineGame(2, turnInd, onGameStart);
      },
      onJoinFailed: (msg) => {
        client.joinFails.push(msg);
        client.event('INV', `فشل قبول الدعوة: ${msg}`);
        client.onlineUI.showStep('name');
        client.mods.inv.showInviteAlert(msg);
      },
    });
  }
  // زر الخروج بعد نهاية المباراة (أو من مباراة جارية = انسحاب) — كما يفعل main.js (exitOnce → handleExitClick):
  // خروج واحد في كل مرة، ومن يطلبه أثناء خروج جارٍ ينتظر الخروج نفسه
  exitToMenu() {
    if (this._exitP) return this._exitP;
    this.event('act', 'خروج للقائمة');
    this._exitP = (async () => {
      // 👁️ المشاهد: كما في main.js — مغادرة المشاهدة وحدها (لا مسار اللاعبين: لا إشارة إنهاء ولا انسحاب)
      if (this.mods.config.spectator) { try { await this.om.leaveSpectator(); } catch {} try { this.mods.pres.setMyPresence('online', 'خروج'); } catch {} }
      else await this.mods.og.leaveOnlineMatch();
      const cfg = this.mods.config;
      cfg.online = false; cfg.multiPlayers = null; cfg.spectator = false;
      this.el('board').classList.add('hidden');
      this.onlineUI.showStep('name');
    })().finally(() => { this._exitP = null; });
    return this._exitP;
  }
  // تسجيل الخروج كما في main.js (v35.9): beforeLogout = resetInvites (ننتظره قليلاً) ثم يصير المستخدم null
  // late=true: نحاكي ترتيباً أسوأ — المستخدم صار null قبل أن تُنهى الدعوة (شبكة الأمان في firebase.js/invite.js)
  async signOut({ late = false } = {}) {
    this.event('act', 'تسجيل الخروج' + (late ? ' (المستخدم null أولاً)' : ''));
    if (late) { this.ctx.__user = null; this.mods.inv.resetInvites(); return; }
    await Promise.race([this.mods.inv.resetInvites(), new Promise(r => clock.setTimeout(r, 1500))]);
    this.ctx.__user = null;
    this.mods.inv.resetInvites();
  }
  // ── دعوات الأصدقاء ──
  invite(friend) { this.event('act', `دعوة ${friend.name}`); return this.safe(() => this.mods.inv.startInvite({ uid: friend.uid, name: friend.name })); }
  acceptInvite() { this.event('act', 'قبول الدعوة'); this.el('invite-accept-btn').click(); }
  rejectInvite() { this.event('act', 'رفض الدعوة'); this.el('invite-reject-btn').click(); }
  invitePopup() { return this.hidden('invite-notification') ? '' : this.el('invite-text').textContent; }
  outgoing() { return this.mods.inv.outgoingInvite(); }
  lobbyText() { return this.el('lobby-status-text').textContent; }
  el(id) { return this.doc.getElementById(id); }
  hidden(id) { return this.el(id).classList.contains('hidden'); }
  visibleStep() {
    const steps = ['name', 'lobby', 'playing', 'searching', 'multi-count', 'multi-lobby', 'random-count'];
    return steps.filter(s => !this.hidden('online-step-' + s)).join('+') || '-';
  }
  sample() {
    const strip = s => String(s).replace(/<br>/g, ' ⏎ ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const cd = this.hidden('search-countdown') ? '' : `عدّاد[${this.el('search-countdown').textContent}]`;
    const ai = this.hidden('ai-suggest-box') ? '' : 'صندوق-الكمبيوتر';
    const ap = this.hidden('approval-modal') ? '' : `تصويت[${this.el('approval-timer').textContent} ${strip(this.el('approval-players').innerHTML)}]`;
    const txt = this.visibleStep().includes('searching') ? strip(this.el('searching-text').innerHTML) : '';
    const lob = this.visibleStep().includes('multi-lobby')
      ? `لوبي[${this.lobbyList().map(p => p.num + ':' + p.name + (p.host ? '👑' : '')).join(' ')}]${this.hidden('multi-start-btn') ? '' : ' +زر-البدء'}` : '';
    const err = this.hidden('online-error') ? '' : `خطأ[${this.el('online-error').textContent}]`;
    const inv = this.hidden('invite-notification') ? '' : `إشعار-دعوة[${this.el('invite-text').textContent}]`;
    const s = [this.visibleStep(), txt, lob, err, cd, ai, ap, inv].filter(Boolean).join(' | ');
    // نسجّل تغيّر الحالة، مع ضغط تغيّر رقم العدّاد وحده (نسجّل أول وآخر قيمة)
    const key = s.replace(/عدّاد\[[^\]]*\]/, 'عدّاد[#]').replace(/تصويت\[⏳ \d+/, 'تصويت[⏳ #');
    if (key !== this.lastKey) { this.lastKey = key; this.event('ui', s); this.cdSeen = []; }
    const m = cd.match(/⏳ (\d+)/);
    if (m && this.world.traceCountdown && m[1] !== this.lastCd) this.event('cd', m[1]);
    this.lastCd = m ? m[1] : null;
    this.last = s;
  }
  // ── أفعال المستخدم ──
  async startSearch(wanted) {
    this.el('player-name-input').value = this.name;
    this.event('act', `بحث عشوائي (${wanted} لاعبين)`);
    await this.el('random-match-btn').click();
    const label = wanted === 2 ? 'لاعبان' : `${wanted} لاعبين`;
    const chip = this.el('random-count-chips').children.slice().reverse().find(c => c.textContent === label);
    if (!chip) throw new Error('chip not found ' + label);
    await chip.click();
    this.el('random-search-start').click();   // لا ننتظر — البحث يعمل في الخلفية
  }
  // الأفعال لا تُنتظر: معالجاتها تحتاج تقدّم الساعة (w.run) لتكتمل
  // طبقة العدّ 3-2-1 تغطي الشاشة كلها (position:fixed; inset:0) → تمنع أي نقرة تحتها
  blocked(what) { if (this.hidden('start-countdown')) return false; this.event('act', `(${what}: محجوبة بطبقة 3-2-1)`); return true; }
  accept() { if (this.blocked('موافقة')) return; this.event('act', 'موافقة'); this.el('approval-accept').click(); }
  reject() { if (this.blocked('رفض')) return; this.event('act', 'رفض/خروج من التصويت'); this.el('approval-reject').click(); }
  dismissAI() { if (this.blocked('أكمل الانتظار')) return; this.event('act', 'أكمل الانتظار'); this.el('ai-suggest-dismiss').click(); }
  cancelSearch() { if (this.blocked('إلغاء')) return; this.event('act', 'إلغاء البحث'); this.el('cancel-search-btn').click(); }
  countdownVisible() { return !this.hidden('search-countdown'); }
  // ── الغرفة بالكود ──
  createCodeRoom(max) {
    this.el('player-name-input').value = this.name;
    this.event('act', `إنشاء غرفة بالكود (${max})`);
    this.el('create-multi-btn').click();
    const chip = this.el('multi-count-chips').children.find(c => c.textContent === `${max} لاعبين`);
    if (!chip) throw new Error('chip not found ' + max);
    chip.click();
    this.el('multi-create-confirm').click();
  }
  // الرقم كما يُعرض (K7Q4-M3XP) بلا الشرطة = رقم الغرفة نفسه (3.3ج-6)؛ codeText: النص المعروض كما هو
  codeShown() { return this.el('multi-code-display').textContent.replace(/-/g, ''); }
  codeText() { return this.el('multi-code-display').textContent; }
  // ── الغرفة الثنائية بالكود (v35.8) ──
  createDuoRoom() {
    this.el('player-name-input').value = this.name;
    this.event('act', 'إنشاء غرفة ثنائية بالكود');
    this.el('create-room-btn').click();
  }
  duoCodeShown() { return this.el('room-code-display').textContent.replace(/-/g, ''); }
  duoCodeText() { return this.el('room-code-display').textContent; }
  cancelDuoRoom() { this.event('act', 'إلغاء الغرفة الثنائية'); this.el('cancel-room-btn').click(); }
  // 2ب (2.5): المشاهدة بالكود صارت عبر خانة الانضمام ("بدأت — تشاهدها؟" ← نعم)
  watchCode(code) { this.event('act', `مشاهدة بالكود ${code}`); this.joinCode(code); }
  joinCode(code) {
    this.el('player-name-input').value = this.name;
    this.el('room-code-input').value = code;
    this.event('act', `انضمام بالكود ${code}`);
    this.el('join-room-btn').click();
  }
  startCode() { if (this.blocked('ابدأ')) return; this.event('act', 'ابدأ المباراة (زر المضيف)'); this.el('multi-start-btn').click(); }
  leaveCode() { this.event('act', 'مغادرة اللوبي'); this.el('multi-lobby-leave').click(); }
  lobbyList() {
    return this.el('multi-players-list').children.map(ch => {
      const h = ch.innerHTML;
      return { num: Number((h.match(/mp-num">(\d+)</) || [])[1]), name: (h.match(/mp-name">([^<]*)</) || [])[1], host: h.includes('👑') };
    });
  }
  startBtnVisible() { return !this.hidden('multi-start-btn') && !this.hidden('online-step-multi-lobby'); }
  errorText() { return this.hidden('online-error') ? '' : this.el('online-error').textContent; }
  // إغلاق التبويب: الخادم ينفّذ أوامر onDisconnect، والعميل يتوقّف كلياً
  closeTab(serverDetectMs = 150) {
    this.event('act', 'إغلاق التبويب');
    try { this.tab.setItem('jz_left', this.mods.fb.pageSession()); } catch {}   // 3.6ب: كـpagehide في المتصفح
    this.dead = true; this.connected = false;
    this.fireOnDisconnect(serverDetectMs);
  }
  // انقطاع عابر: الخادم يلاحظ الانقطاع وينفّذ أوامر onDisconnect (تُستهلك كما في Firebase)،
  // والصفحة تبقى مفتوحة وتستقبل ما بعده (كأنها عادت للاتصال) — v35.6
  blip(serverDetectMs = 150) {
    this.event('act', 'انقطاع عابر للشبكة');
    this.fireOnDisconnect(serverDetectMs);
  }
  fireOnDisconnect(serverDetectMs) {
    const ops = this.onDisc.slice(); this.onDisc = [];
    const srv = this.world.server;
    clock.setTimeout(() => { applyOps(srv, ops); srv.notify(); }, serverDetectMs);
  }
  // انقطاع حقيقي كما يفعل Firebase SDK (اكتشفه مراجع v35.6):
  // 1) لحظة يكتشف الجهاز انقطاعه: .info/connected = false، ثم يطبّق أوامر onDisconnect الخاصة به
  //    **محلياً** على مستمعيه (يرى "انتهت" قبل الجميع) — دون أن يصل شيء للخادم.
  // 2) الخادم يلاحظ الانقطاع لاحقاً (serverDetectMs) فينفّذ الأوامر للجميع.
  // 3) العودة (offlineMs): الاتصال يرجع ويُعاد تزامن مستمعيه مع حالة الخادم الحقيقية،
  //    وتكتمل قراءات get() المعلّقة.
  drop({ offlineMs = 3000, serverDetectMs = 1500, clientDetectMs = 0 } = {}) {
    this.event('act', `انقطاع شبكة (${offlineMs / 1000}ث، الخادم يلاحظ بعد ${serverDetectMs / 1000}ث)`);
    const ops = this.onDisc.slice(); this.onDisc = [];
    const srv = this.world.server;
    this.connected = false;
    // clientDetectMs: الصفحة لا تعرف أنها انقطعت إلا بعده (شبكة ماتت بصمت) — كتاباتها معلّقة وتظنّ نفسها متصلة
    const tell = () => {
      if (this.connected || this.dead) return;
      this.connL.forEach(L => { if (!L.dead) this.safe(() => L.cb(makeSnap('connected', false))); });
      const shadow = new Server(this.world); shadow.root = clone(srv.root);
      applyOps(shadow, ops);
      for (const L of srv.valueL) {
        if (L.dead || L.client !== this) continue;
        const v = toRead(clone(shadow.getAt(L.path))); const ser = JSON.stringify(v);
        if (ser === L.lastSer) continue;
        L.lastSer = ser;
        clock.setTimeout(() => { if (!L.dead) this.safe(() => L.cb(makeSnap(L.key, v))); }, 1);
      }
    };
    if (clientDetectMs) clock.setTimeout(tell, clientDetectMs); else tell();
    clock.setTimeout(() => { applyOps(srv, ops); srv.notify(); }, serverDetectMs);
    clock.setTimeout(() => {
      if (this.dead) return;
      this.connected = true;
      this.connL.forEach(L => { if (!L.dead) this.safe(() => L.cb(makeSnap('connected', true))); });
      // ما فات يُسلَّم دفعةً واحدة، وكما في Firebase SDK: أحداث الأبناء (child_added على moves) قبل
      // حدث القيمة على الأصل (الغرفة/قائمة اللاعبين) — مراجعة v35.7
      for (const C of srv.childL) {
        if (C.dead || C.client !== this) continue;
        const cur = srv.getAt(C.path);
        if (C.removed) {      // ما مُحي أثناء انقطاعه
          const now = cur && typeof cur === 'object' ? cur : {};
          for (const [k, v] of [...C.removed]) if (now[k] === undefined) { C.removed.delete(k); this.safe(() => C.cb(makeSnap(k, v))); }
          for (const k of Object.keys(now)) C.removed.set(k, clone(now[k]));
          continue;
        }
        if (!cur || typeof cur !== 'object') continue;
        if (C.changed) {      // وما تبدّل محتواه
          for (const k of Object.keys(cur).sort()) { const ser = JSON.stringify(cur[k]), was = C.changed.get(k); C.changed.set(k, ser); if (was !== undefined && was !== ser) { const v = clone(cur[k]); this.safe(() => C.cb(makeSnap(k, v))); } }
          continue;
        }
        for (const k of Object.keys(cur).sort()) if (!C.seen.has(k)) {
          C.seen.add(k); const v = clone(cur[k]); this.safe(() => C.cb(makeSnap(k, v)));
        }
      }
      for (const L of srv.valueL) {
        if (L.dead || L.client !== this) continue;
        const v = toRead(clone(srv.getAt(L.path))); const ser = JSON.stringify(v);
        if (ser === L.lastSer) continue;
        L.lastSer = ser;
        this.safe(() => L.cb(makeSnap(L.key, v)));
      }
      (this.waiters || []).splice(0).forEach(go => go());
    }, offlineMs);
  }
  // 3.6ب: السؤال الظاهر (العودة لمباراة / نقلها هنا) وجوابه، ونافذة الصفحة المتوقفة
  choice() { return this.mods.og.choiceState(); }
  answer(yes) { this.event('act', `جواب السؤال: ${yes ? 'نعم' : 'لا'}`); return this.mods.og.answerChoice(yes); }
  dormantText() { return this.mods.og.sessionOverlayState(); }
  cover() { return this.mods.og.resumeCoverState(); }
  // زر الخروج أثناء المباراة — نفس ما يستدعيه main.js (تسجيل الخسارة ثم المغادرة)
  withdraw() { this.event('act', 'انسحاب بالزر'); this.safe(() => this.mods.og.leaveOnlineMatch()); }
  // نصوص الرسائل المنبثقة التي ظهرت لهذا اللاعب (من سجل الأحداث)
  toasts() { return this.world.timeline.filter(l => l.includes(` ${this.name.padEnd(6)} toast`)).join('\n'); }
  approvalVisible() { return !this.hidden('approval-modal'); }
}

process.on('unhandledRejection', e => { console.log('UNHANDLED', e && (e.stack || e)); });
