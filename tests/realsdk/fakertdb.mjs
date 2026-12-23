// خادم Firebase RTDB وهمي صغير (بروتوكول الاتصال v5) لحزمة Firebase الحقيقية في Node.
// البصمات (hash) من nodeFromJSON الخاص بالحزمة نفسها، فتُفحص المعاملات كما عند الخادم الحقيقي.
// (بناه المراجع المستقل في مراجعة v35.7 الثانية، وضُمّ للمشروع كطبقة فحص ثانية)
import http from 'node:http';
import Websocket from 'faye-websocket';
import { __nodeFromJSON } from './.gen/sdk-hash.mjs';   // يولّده prepare.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkWrite, canRead } from '../shared/rulesEngine.mjs';
import { applyQuery, queryForRules } from '../shared/queryOps.mjs';
// استعلام الحزمة الحقيقية على السلك (q في طلب الاستماع/القراءة — 3.3ج-5ب) ← قيود: i الفهرس ('.value'/'.key'/اسم الابن)،
// l الحدّ وvf جهته ('l' الأولى، 'r' الأخيرة)، sp/ep قيمتا البداية والنهاية
function wireQuery(q) {
  if (!q || typeof q !== 'object') return [];
  const out = [];
  if (q.i === '.value') out.push({ type: 'orderByValue' });
  else if (q.i === '.key') out.push({ type: 'orderByKey' });
  else if (typeof q.i === 'string' && q.i !== '.priority') out.push({ type: 'orderByChild', child: q.i });
  if (q.sp !== undefined) out.push({ type: 'startAt', v: q.sp, ...(q.sn != null && q.sn !== '[MIN_NAME]' ? { k: q.sn } : {}) });
  if (q.ep !== undefined) out.push({ type: 'endAt', v: q.ep });
  if (typeof q.l === 'number') out.push({ type: q.vf === 'r' ? 'limitToLast' : 'limitToFirst', n: q.l });
  return out;
}

// قواعد الأمان المنشورة (v36.1 — الخطوة 1.13): الخادم الوهمي يطبّقها على كل طلب كما يفعل Firebase — بهوية الجهاز
// من رمز المصادقة الوهمي (mockUserToken في connectDatabaseEmulator). المشروع المفحوص: JAZAM_DIR أو جذر المشروع.
const PROJECT = process.env.JAZAM_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const RULES = JSON.parse(fs.readFileSync(path.join(PROJECT, 'database.rules.json'), 'utf8'));
const jwtSub = (tok) => { try { const p = JSON.parse(Buffer.from(String(tok).split('.')[1], 'base64url').toString('utf8')); return p.sub || p.user_id || null; } catch { return null; } };

const parts = p => String(p || '').split('/').filter(Boolean);
const clone = v => (v == null ? null : JSON.parse(JSON.stringify(v)));
function norm(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) { const n = norm(v[k]); if (n !== null) o[k] = n; } return Object.keys(o).length ? o : null; }
  return v;
}
function resolveSV(v, now) {
  if (v && typeof v === 'object') { if (v['.sv'] === 'timestamp') return now; const o = {}; for (const k of Object.keys(v)) o[k] = resolveSV(v[k], now); return o; }
  return v;
}
export class FakeRTDB {
  // detectDelay: الخادم يلاحظ سقوط اتصال بعد مهلة (كالخادم الحقيقي مع الجوال) — أوامر onDisconnect تُنفَّذ متأخرة
  // rules: قواعد الأمان (الافتراضي: database.rules.json للمشروع؛ null = بلا قواعد). denied: ما رُفض { conn, a, p }
  // order (3.3ب-2): ترتيب الخادم بين مقارنة قيمة المعاملة (hash) وقواعد الأمان — غير موثّق في Firebase، فنفحص الاثنين:
  // 'rules-first' (الافتراضي، الأشدّ: معاملة بتخمين قديم قد تُرفض بدل أن تُعاد) أو 'hash-first' (القديم يُعاد أولاً).
  // 3.3هـ (2026-12-01): محرّك Google الرسمي (Emulator) **hash-first** — المعاملة بتخمين قديم تُعاد ثم تُقبل (فحص ترتيب المعاملة)؛
  // نُبقي الترتيبين: الحقيقي، والأشدّ (يكشف كوداً لا يحتمل رفض معاملة).
  // JAZAM_RTDB_ORDER=hash-first npm test — الحزمة كلها بالترتيب الآخر
  constructor({ rules = RULES, order = process.env.JAZAM_RTDB_ORDER || 'rules-first' } = {}) { this.order = order; this.root = null; this.conns = new Set(); this.log = []; this.delay = 5; this.delayFor = null; this.replyDelayFor = null; this.detectDelay = 0; this.rules = rules; this.denied = []; }
  close() { for (const c of this.conns) { try { c.ws.close(); } catch {} } try { this.srv.close(); } catch {} }
  getAt(p) { let c = this.root; for (const k of parts(p)) { if (c == null || typeof c !== 'object') return null; c = c[k]; if (c === undefined) return null; } return c ?? null; }
  setAt(p, v) {
    const ks = parts(p); v = norm(v);
    if (!ks.length) { this.root = v; return; }
    if (this.root == null || typeof this.root !== 'object') { if (v === null) return; this.root = {}; }
    let c = this.root; const st = [];
    for (let i = 0; i < ks.length - 1; i++) { const k = ks[i]; if (c[k] == null || typeof c[k] !== 'object') { if (v === null) return; c[k] = {}; } st.push([c, k]); c = c[k]; }
    const last = ks[ks.length - 1]; if (v === null) delete c[last]; else c[last] = clone(v);
    for (let i = st.length - 1; i >= 0; i--) { const [par, k] = st[i]; if (par[k] && typeof par[k] === 'object' && !Object.keys(par[k]).length) delete par[k]; }
    if (this.root && typeof this.root === 'object' && !Object.keys(this.root).length) this.root = null;
  }
  hash(p) { return __nodeFromJSON(clone(this.getAt(p))).hash(); }
  // 2ب (2026-12-23): منفذ لا يُعاد استعماله داخل العملية — عميلٌ بقي من فحص سابق يعيد الاتصال بمنفذه القديم، فإن أعطاه النظام
  // لخادم فحص لاحق (تحت حمل) دخل عليه بنبض غرفة لا وجود لها هناك فأربك الفحص (رُصد مرة: 3.6ب علِق مع نبض مرفوض كل 3 ثوانٍ)
  async listen(port = 0) {
    for (let i = 0; ; i++) {
      this.srv = http.createServer();
      this.srv.on('upgrade', (req, sock, body) => {
        // (مراجعة 2ب جولة 3) اسم القاعدة jazam_<العملية>_<المنفذ> (gen.mjs): اتصال باسم خادم آخر — عميل بقي من فحص سابق أو من
        // عملية فحص أخرى أعطاها النظام هذا المنفذ قبلنا — يُرفض. (اسم بغير هذه الصيغة يُقبل: المتصفح والحزمة لهما أسماؤهما)
        const m = /^jazam_(\d+)_(\d+)$/.exec(new URL(req.url || '/', 'http://x').searchParams.get('ns') || '');
        if (m && (Number(m[1]) !== process.pid || (FakeRTDB.aliases.get(Number(m[2])) ?? Number(m[2])) !== this.port)) { this.foreign = (this.foreign || 0) + 1; try { sock.destroy(); } catch {} return; }
        if (Websocket.isWebSocket(req)) this.accept(new Websocket(req, sock, body));
      });
      await new Promise(r => this.srv.listen(port, () => { this.port = this.srv.address().port; r(); }));
      if (port || !FakeRTDB.usedPorts.has(this.port) || i >= 50) break;
      await new Promise(r => this.srv.close(() => r()));
    }
    FakeRTDB.usedPorts.add(this.port);
    return this.port;
  }
  static usedPorts = new Set();
  static aliases = new Map();   // منفذ وسيط (latencyProxy) ← منفذ الخادم خلفه
  send(conn, msg, ms = null) { if (!conn.closed) setTimeout(() => { if (!conn.closed) conn.ws.send(JSON.stringify(msg)); }, typeof ms === 'number' ? ms : this.delay); }
  accept(ws) {
    const conn = { ws, listens: new Set(), ondisc: [], closed: false, id: Math.random().toString(36).slice(2, 7), paused: false, queue: [], uid: null };
    this.conns.add(conn);
    ws.send(JSON.stringify({ t: 'c', d: { t: 'h', d: { ts: Date.now(), v: '5', h: `localhost:${this.port}`, s: 'sess_' + conn.id } } }));
    // delayFor(msg, conn): تأخير رسالة بعينها (رفع بطيء، تأكيد يتأخر حتى يسبقه انقطاع) — وإلا this.delay
    ws.on('message', ev => {
      const s = String(ev.data); if (s.length <= 6) return;
      const m = JSON.parse(s);
      const d = this.delayFor ? this.delayFor(m, conn) : null;
      setTimeout(() => this.onMsg(conn, m), typeof d === 'number' ? d : this.delay);
    });
    ws.on('close', () => {
      conn.closed = true; this.conns.delete(conn);
      // detectDelay: رقم لكل الاتصالات، أو دالة (conn) => ms لاتصال بعينه
      const dd = typeof this.detectDelay === 'function' ? this.detectDelay(conn) : this.detectDelay;
      if (dd) setTimeout(() => this.runOnDisconnect(conn), dd); else this.runOnDisconnect(conn);
    });
  }
  runOnDisconnect(conn) {
    const now = Date.now(); const changed = [];
    for (const o of conn.ondisc) {
      if (o.a === 'o') { this.setAt(o.p, resolveSV(o.d, now)); changed.push(o.p); }
      else for (const [k, v] of Object.entries(o.d || {})) { const cp = parts(o.p).concat(parts(k)).join('/'); this.setAt(cp, resolveSV(v, now)); changed.push(cp); }
    }
    this.log.push(`ondisconnect(${conn.id}) ran ${conn.ondisc.length} ops`);
    conn.ondisc = [];
    changed.forEach(p => this.broadcast(p));
  }
  broadcast(changed) {
    for (const c of this.conns) {
      const pushes = new Set();
      for (const L of c.listens) {
        const lp = parts(L), cp = parts(changed);
        const n = Math.min(lp.length, cp.length);
        if (lp.slice(0, n).join('/') !== cp.slice(0, n).join('/')) continue;
        pushes.add(cp.length >= lp.length ? cp.join('/') : lp.join('/'));
      }
      const arr = [...pushes].filter(p => ![...pushes].some(q => q !== p && (p + '/').startsWith(q + '/') && q.length < p.length));
      for (const p of arr) this.send(c, { t: 'd', d: { a: 'd', b: { p: '/' + p, d: clone(this.getAt(p)) } } });
    }
  }
  // replyDelayFor(msg): تأخير **الرد** وحده (الطلب نُفّذ بترتيبه لكن تأكيده لم يصل قبل الانقطاع)
  reply(conn, r, s = 'ok', d = {}, ms = null) { this.send(conn, { t: 'd', d: { r, b: { s, d } } }, ms); }
  onMsg(conn, m) {
    if (conn.closed || m.t !== 'd') return;
    const { r, a, b } = m.d;
    const now = Date.now();
    const rd = this.replyDelayFor ? this.replyDelayFor(m, conn) : null;
    // المصادقة: هوية الاتصال من الرمز (لقواعد الأمان)
    if (a === 'auth' || a === 'gauth') { conn.uid = jwtSub(b && b.cred); return this.reply(conn, r, 'ok', { auth: { uid: conn.uid } }, rd); }
    if (a === 'unauth') { conn.uid = null; return this.reply(conn, r, 'ok', {}, rd); }
    // قواعد الأمان: قراءة (استماع/قراءة) وكتابة (put/merge، وأوامر الانقطاع لحظة تسجيلها) — رفض = permission_denied
    if (this.order === 'hash-first' && a === 'p' && b && b.h !== undefined && b.h !== this.hash(parts(b.p).join('/'))) {
      this.log.push(`put ${parts(b.p).join('/')} datastale (hash-first)`); return this.reply(conn, r, 'datastale', 'hash mismatch', rd);
    }
    if (this.rules) {
      const deny = () => { this.denied.push({ conn: conn.id, uid: conn.uid, a, p: b && b.p, d: (() => { try { return JSON.stringify(b && b.d).slice(0, 400); } catch { return ''; } })() }); this.log.push(`DENIED ${a} ${b && b.p} (${conn.uid})`); return this.reply(conn, r, 'permission_denied', 'Permission denied', rd); };
      if ((a === 'q' || a === 'g') && !canRead(this.rules, b.p, { uid: conn.uid, root: this.root, now, query: queryForRules(wireQuery(b.q)) })) return deny();
      if (a === 'p' || a === 'o') {
        const cw = checkWrite(this.rules, [[b.p, resolveSV(b.d, now)]], { uid: conn.uid, root: this.root, now });
        if (!cw.ok) { this._why = { path: cw.path, validate: !!cw.validate }; const x = deny(); this.denied[this.denied.length - 1].why = this._why; return x; }
      }
      if (a === 'm' || a === 'om') {
        const writes = Object.entries(b.d || {}).map(([k, v]) => [parts(b.p).concat(parts(k)).join('/'), resolveSV(v, now)]);
        if (!checkWrite(this.rules, writes, { uid: conn.uid, root: this.root, now }).ok) return deny();
      }
    }
    if (a === 'q') { const p = parts(b.p).join('/'); conn.listens.add(p); this.send(conn, { t: 'd', d: { a: 'd', b: { p: '/' + p, d: clone(this.getAt(p)) } } }); return this.reply(conn, r, 'ok', {}, rd); }
    if (a === 'n') { conn.listens.delete(parts(b.p).join('/')); return this.reply(conn, r, 'ok', {}, rd); }
    if (a === 'p') {
      const p = parts(b.p).join('/');
      if (b.h !== undefined && b.h !== this.hash(p)) { this.log.push(`put ${p} datastale`); return this.reply(conn, r, 'datastale', 'hash mismatch', rd); }
      this.setAt(p, resolveSV(b.d, now)); this.log.push(`put ${p}${b.h !== undefined ? ' (txn)' : ''} ok`); this.broadcast(p); return this.reply(conn, r, 'ok', {}, rd);
    }
    if (a === 'm') {
      const p = parts(b.p).join('/');
      for (const [k, v] of Object.entries(b.d || {})) { const cp = parts(p).concat(parts(k)).join('/'); this.setAt(cp, resolveSV(v, now)); this.broadcast(cp); }
      this.log.push(`merge ${p} ${JSON.stringify(b.d)}`); return this.reply(conn, r, 'ok', {}, rd);
    }
    if (a === 'o' || a === 'om') { conn.ondisc.push({ a, p: b.p, d: b.d }); return this.reply(conn, r, 'ok', {}, rd); }
    if (a === 'oc') { const p = parts(b.p).join('/'); conn.ondisc = conn.ondisc.filter(o => { const op = parts(o.p).join('/'); return !(op === p || op.startsWith(p + '/')); }); this.log.push(`oncancel ${p}`); return this.reply(conn, r, 'ok', {}, rd); }
    if (a === 'g') {
      const qc = wireQuery(b.q);
      (this.gets = this.gets || []).push({ p: parts(b.p).join('/'), q: b.q || null, uid: conn.uid });   // 3.3ج-5ب: كل قراءة (لفحص "لا قراءة كاملة")
      return this.reply(conn, r, 'ok', clone(applyQuery(this.getAt(b.p), qc)), rd);
    }
    return this.reply(conn, r, 'ok', {}, rd);   // s (stats), auth, unauth, appcheck ...
  }
}
