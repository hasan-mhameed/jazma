// 3.3هـ: بعد تعديل محرّك القواعد — يعيد تقييم حالات حزمة سابقة بالمحرّك الحالي ويقارن بجواب Google الفعلي في نتائجها
// التشغيل: node tests/emulator/reeval.mjs <cases.json.gz من الحزمة> <emulator-results.json من المستخدم>
// المتوقع: disagreeGoogle فارغة (عدا الحدّ ورفض الحزمة)، وchanged = الأسئلة التي قصدها التعديل فقط
import fs from 'node:fs';
import zlib from 'node:zlib';
const [KIT, RES] = process.argv.slice(2);
const ENGINE = new URL('../shared/rulesEngine.mjs', import.meta.url).href, SHIFT = new URL('./kit/shift.mjs', import.meta.url).href;
const { checkWrite, canRead } = await import(ENGINE);
const { mapWrites } = await import(SHIFT);
const pkg = JSON.parse(zlib.gunzipSync(fs.readFileSync(KIT)).toString('utf8'));
const res = JSON.parse(fs.readFileSync(RES, 'utf8'));
const google = new Map();   // i → جواب Google حين يخالف ok المسجّل (اختلاف/حدّ)، أو 'client'
for (const m of res.mismatches) google.set(m.i, m.google);
for (const m of res.boundary) google.set(m.i, m.google);
for (const m of res.clientRejected) google.set(m.i, 'client');
let n = 0, sameAsOld = 0, changed = [], agreeGoogle = 0, disagreeGoogle = [], boundary = 0, client = 0;
for (const c of pkg.cases) {
  n++;
  const rules = pkg.rules[c.rh], root = pkg.roots[c.root];
  const ok = c.k === 'w' ? checkWrite(rules, mapWrites(c.writes, c.now, 0), { uid: c.uid, root, now: c.now }).ok
                         : canRead(rules, c.path, { uid: c.uid, root, now: c.now, query: c.query });
  if (ok === c.ok) sameAsOld++; else changed.push({ i: c.i, src: c.src, old: c.ok, now: ok });
  const g = google.has(c.i) ? google.get(c.i) : (c.ok ? 'allowed' : 'denied');
  if (g === 'client') { client++; continue; }
  if (c.boundary && google.has(c.i)) { boundary++; continue; }
  if ((g === 'allowed') === ok) agreeGoogle++; else disagreeGoogle.push({ i: c.i, src: c.src, google: g, ours: ok });
}
console.log(JSON.stringify({ cases: n, sameAsOld, changed, agreeGoogle, boundary, client, disagreeGoogle }, null, 1));
