// 3.3هـ: يعيد كل سؤال سأله محرّك قواعدنا (في كل فحوص اللعبة) على محرّك Google الرسمي (Firebase Emulator) ويقارن الجواب.
// يشغّله run.cmd داخل "firebase emulators:exec" — المشروع تجريبي (demo-jazam): لا يلمس قاعدة بياناتك الحقيقية ولا يحتاج دخولاً.
// الناتج: emulator-results.json (أرسله) وملخص على الشاشة.
import fs from 'node:fs';
import zlib from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { initializeApp, setLogLevel } from 'firebase/app';
import { getDatabase, connectDatabaseEmulator, ref, update, set, get, onValue, runTransaction, query,
  orderByChild, orderByKey, orderByValue, startAt, endAt, equalTo, limitToFirst, limitToLast } from 'firebase/database';
import { shiftData, mapWrites, mapQuery } from './shift.mjs';

const hostEnv = process.env.FIREBASE_DATABASE_EMULATOR_HOST || '127.0.0.1:9000';
const [HOST, PORT] = [hostEnv.split(':')[0], Number(hostEnv.split(':')[1] || 9000)];
const PROJECT = process.env.GCLOUD_PROJECT || process.env.EMU_PROJECT || 'demo-jazam';
const NS = process.env.EMU_NS || `${PROJECT}-default-rtdb`;
const BASE = `http://${HOST}:${PORT}`;
const CASES = process.env.EMU_CASES || new URL('./cases.json.gz', import.meta.url);
const OUT = process.env.EMU_OUT || 'emulator-results.json';
const LIMIT = Number(process.env.EMU_LIMIT || 0);   // للتجربة فقط
const LEAD = 25;                                    // مللي ثانية بين حساب الإزاحة ووصول الكتابة للخادم (تقريباً)
const OP_TIMEOUT = 15000;

setLogLevel('silent');   // الحزمة تكتب تحذيراً لكل رفض — آلاف الأسطر بلا فائدة هنا
const t0 = Date.now();
const say = (s) => console.log(s);
async function admin(method, path, body) {
  const r = await fetch(`${BASE}${path}?ns=${NS}`, { method, headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' }, body });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${t.slice(0, 400)}`);
  return t;
}
const wrapRules = (r) => (r && typeof r === 'object' && r.rules !== undefined ? r : { rules: r });
const withTimeout = (p, ms = OP_TIMEOUT) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
const verdict = (e) => (/permission[_ ]denied/i.test(String(e && (e.code || '') + ' ' + (e.message || e))) ? 'denied' : 'error:' + String(e && e.message || e).slice(0, 200));

// تطبيق لكل مستخدم (الهوية من رمز وهمي كما في فحوصنا — mockUserToken)، وتطبيق بلا دخول
const dbs = new Map();
function dbFor(uid) {
  const key = uid == null ? '\u0000anon' : String(uid);
  if (dbs.has(key)) return dbs.get(key);
  const app = initializeApp({ projectId: PROJECT, databaseURL: `${BASE}?ns=${NS}` }, 'u' + dbs.size);
  const db = getDatabase(app);
  connectDatabaseEmulator(db, HOST, PORT, uid == null ? undefined : { mockUserToken: { sub: String(uid), user_id: String(uid) } });
  dbs.set(key, db);
  return db;
}
function buildQuery(r, q) {
  if (!q) return r;
  const cs = [];
  if (q.orderByChild) cs.push(orderByChild(q.orderByChild));
  else if (q.orderByValue) cs.push(orderByValue());
  else if (q.orderByKey) cs.push(orderByKey());
  if (q.startAt != null) cs.push(startAt(q.startAt));
  if (q.endAt != null) cs.push(endAt(q.endAt));
  if (q.equalTo != null) cs.push(equalTo(q.equalTo));
  if (q.limitToFirst != null) cs.push(limitToFirst(q.limitToFirst));
  if (q.limitToLast != null) cs.push(limitToLast(q.limitToLast));
  return cs.length ? query(r, ...cs) : r;
}

async function act(c, root, writesOrPath) {
  const delta = Date.now() + LEAD - c.now;
  await admin('PUT', '/.json', JSON.stringify(shiftData(root, delta) ?? null));
  const db = dbFor(c.uid);
  try {
    if (c.k === 'w') {
      const ws = mapWrites(writesOrPath, c.now, delta);
      if (ws.length === 1 && String(ws[0][0]).split('/').filter(Boolean).length === 0) await withTimeout(set(ref(db), ws[0][1]));
      else {
        const obj = {};
        for (const [p, v] of ws) obj[String(p).split('/').filter(Boolean).join('/')] = v;
        await withTimeout(update(ref(db), obj));
      }
    } else {
      await withTimeout(get(buildQuery(ref(db, writesOrPath), mapQuery(c.query, delta))));
    }
    return 'allowed';
  } catch (e) {
    const m = String(e && e.message || e);
    // رفض من الحزمة نفسها قبل الإرسال (مسار أو مفتاح أو استعلام غير صالح) — ليس جواب القواعد
    if (!/permission/i.test(m) && /(path|key|argument|invalid|ancestor|must|cannot|specified)/i.test(m) && !/timeout/.test(m)) return 'client:' + m.slice(0, 200);
    return verdict(e);
  }
}

// فحص دلالة مستقل: ترتيب الخادم بين مقارنة بصمة المعاملة والقواعد (نفحص الترتيبين في فحوصنا — هذا يقول أيّهما الحقيقي)
async function probeTxnOrder() {
  await admin('PUT', '/.settings/rules.json', JSON.stringify({ rules: { probeTx: { $k: { '.read': true, '.write': 'newData.val() === data.val() + 1' } } } }));
  await admin('PUT', '/.json', JSON.stringify({ probeTx: { a: 5 } }));
  const db = dbFor('txProbe');
  const r = ref(db, 'probeTx/a');
  let seen = null; const off = onValue(r, (s) => { seen = s.val(); });
  for (let i = 0; i < 50 && seen !== 5; i++) await new Promise((res) => setTimeout(res, 50));
  off();
  await admin('PUT', '/probeTx/a.json', '7');   // تغيير من الخادم لا يصل للعميل (لا مستمع الآن) — نسخته المحلية قديمة (5)
  let attempts = 0;
  try {
    const res = await withTimeout(runTransaction(r, (cur) => { attempts++; return (cur ?? 0) + 1; }, { applyLocally: false }));
    return { result: res.committed ? 'committed' : 'aborted', attempts, value: res.snapshot.val(), order: res.committed ? 'hash-first (القديم يُعاد ثم يُقبل)' : '?' };
  } catch (e) {
    return { result: verdict(e), attempts, order: verdict(e) === 'denied' ? 'rules-first (القديم يُرفض بالقواعد)' : '?' };
  }
}

async function main() {
  say('══ 3.3هـ: فحص قواعد جزم على محرّك Google الرسمي (Firebase Emulator) ══');
  say(`الخادم: ${BASE}  المشروع: ${PROJECT} (تجريبي)  الحالات: ${CASES}`);
  const pkg = JSON.parse(zlib.gunzipSync(fs.readFileSync(CASES)).toString('utf8'));
  let cases = pkg.cases; if (LIMIT) cases = cases.slice(0, LIMIT);
  say(`${cases.length} سؤالاً (${Object.keys(pkg.rules).length} نسخ قواعد)، صُنعت ${pkg.made}`);
  const res = { started: new Date().toISOString(), env: { node: process.version, platform: `${os.platform()} ${os.release()}`, project: PROJECT, ns: NS },
    counts: { total: 0, agree: 0, mismatch: 0, boundaryMismatch: 0, client: 0, error: 0, rulesRejected: 0 },
    rulesRejected: {}, mismatches: [], boundary: [], clientRejected: [], errors: [], probes: {}, bySrc: {} };
  let curRules = null, badRules = null;
  for (const c of cases) {
    if (c.rh !== curRules) {
      curRules = c.rh; badRules = null;
      try { await admin('PUT', '/.settings/rules.json', JSON.stringify(wrapRules(pkg.rules[c.rh]))); }
      catch (e) { badRules = e.message; res.rulesRejected[c.rh] = badRules; say(`⚠️ قواعد ${c.rh} رُفضت: ${badRules.slice(0, 200)}`); }
    }
    res.counts.total++;
    const src = (c.src || []).join('+') || '?';
    const bs = (res.bySrc[src] = res.bySrc[src] || { total: 0, mismatch: 0 }); bs.total++;
    if (badRules) { res.counts.rulesRejected++; continue; }
    let got;
    try { got = await act(c, pkg.roots[c.root], c.k === 'w' ? c.writes : c.path); }
    catch (e) { got = 'error:' + String(e.message || e).slice(0, 200); }
    const detail = () => ({ i: c.i, src, k: c.k, rules: c.rh, uid: c.uid, ours: c.ok ? 'allowed' : 'denied', google: got,
      ...(c.k === 'w' ? { writes: c.writes } : { path: c.path, query: c.query }), now: c.now, root: pkg.roots[c.root] });
    if (got === 'allowed' || got === 'denied') {
      if ((got === 'allowed') === c.ok) res.counts.agree++;
      else if (c.boundary) { res.counts.boundaryMismatch++; if (res.boundary.length < 100) res.boundary.push(detail()); }
      else { res.counts.mismatch++; bs.mismatch++; if (res.mismatches.length < 400) res.mismatches.push(detail()); }
    } else if (got.startsWith('client:')) { res.counts.client++; if (res.clientRejected.length < 100) res.clientRejected.push(detail()); }
    else { res.counts.error++; if (res.errors.length < 100) res.errors.push(detail()); }
    if (res.counts.total % 1000 === 0) say(`  ${res.counts.total}/${cases.length} — اتفاق ${res.counts.agree}، اختلاف ${res.counts.mismatch}، أخطاء ${res.counts.error}`);
  }
  try { res.probes.txnOrder = await probeTxnOrder(); } catch (e) { res.probes.txnOrder = { error: String(e.message || e) }; }
  res.seconds = Math.round((Date.now() - t0) / 1000);
  fs.writeFileSync(OUT, JSON.stringify(res, null, 1));
  const C = res.counts;
  say('');
  say(`النتيجة: ${C.total} سؤالاً — اتفاق ${C.agree}، اختلاف ${C.mismatch}، اختلاف على حدّ الثانيتين ${C.boundaryMismatch}، رفض من الحزمة ${C.client}، أخطاء ${C.error}، قواعد مرفوضة ${C.rulesRejected}`);
  say(`ترتيب المعاملة والقواعد على خادم Google: ${JSON.stringify(res.probes.txnOrder)}`);
  say(C.mismatch || C.error || C.rulesRejected ? '❗ يوجد ما يحتاج النظر — أرسل الملف ' + OUT : '✅ محرّك Google يوافق محرّكنا في كل الأسئلة — أرسل الملف ' + OUT + ' للتسجيل');
  say(`(الملف: ${path.resolve(OUT)}، والمدة ${res.seconds} ثانية)`);
  process.exit(0);
}
main().catch((e) => { console.error('❌ توقف الفحص:', e && e.stack || e); try { fs.writeFileSync(OUT, JSON.stringify({ fatal: String(e && e.stack || e) }, null, 1)); } catch {} process.exit(1); });
