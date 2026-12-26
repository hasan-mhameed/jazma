// تشغيل فحوص أمان النصوص والحساب (v36.0 — الخطوتان 1.10 و1.11):
//   npm test     (أو: node --experimental-vm-modules --no-warnings run.mjs [--only=كلمة])
// (1) الحارس الثابت: لا قيمة غير مُهرَّبة تُدرج في HTML في أي ملف من js/
// (2) العرض الحقيقي: كل واجهة تعرض أسماء/رسائل/أرقاماً يكتبها غيرنا، بكودها الحقيقي في صفحة اللعبة (jsdom)
// (3) اللعبة كاملة: main.js الحقيقي فوق Firebase وهمي — الدخول والخروج وتغيّر الحساب وترقية الضيف والأصدقاء
// (4) قواعد الأمان المنشورة (v36.1): database.rules.json يُفحص وحده، واللعبة كلها تعمل فوقه (الوهمي يطبّقه)
import { runGuard } from './guard.mjs';
import { guardProbes } from './guardProbes.mjs';
import { ALL } from './render.mjs';
import { APP_ALL } from './app.mjs';
import { RULES_ALL } from './rules.mjs';
import { SW_ALL } from './sw.mjs';
import { ROOMCODE_ALL } from './roomCode.mjs';
import { CSP_ALL } from './csp.mjs';
import { DAILY_ALL } from './daily.mjs';

const only = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);
// --fn=اسم_دالة,اسم — يشغّل هذه الدوال وحدها من قسم "اللعبة" (--only يشغّل القسم كله ويعرض المطابق)
const fnOnly = (process.argv.find(a => a.startsWith('--fn=')) || '').slice(5).split(',').filter(Boolean);
// اسم قسم (القواعد/sw/csp/عرض/اللعبة/daily) يشغّل ذلك القسم وحده — كلمة من العنوان تشغّل الكل وتعرض ما يطابق (للطفرات: قسم واحد أسرع)
const SECTION = { 'القواعد': 'rules', sw: 'sw', csp: 'sw', 'عرض': 'render', 'اللعبة': 'app', daily: 'daily', guard: 'guard' }[only] || null;
const skip = (s) => SECTION !== null && SECTION !== s;
let bad = 0;

if (!only || 'الحارس'.includes(only) || only === 'guard') {
  console.log('\n🛡️ الحارس الثابت (كل ملفات js/)');
  const g = runGuard();
  const ok = !g.findings.length;
  console.log(`${ok ? '✅' : '❌'} لا قيمة غير آمنة تصل إلى HTML أو رابط أو CSS أو شيفرة — ${g.files} ملفاً، ${g.findings.length} موضع غير آمن`);
  g.findings.forEach(f => console.log('     ❌ ' + f));
  if (!ok) bad++;
  const pr = guardProbes();
  console.log(`${pr.fail ? '❌' : '✅'} ${pr.title} — ${pr.pass}/${pr.pass + pr.fail}`);
  pr.notes.forEach(n => console.log('     ' + n));
  if (pr.fail) bad++;
}

console.log('\n🔐 قواعد الأمان المنشورة (database.rules.json)');
for (const t of (skip('rules') ? [] : RULES_ALL)) {
  const r = await t();
  if (only && !r.title.includes(only) && only !== 'القواعد') continue;
  console.log(`${r.fail ? '❌' : '✅'} ${r.title} — ${r.pass}/${r.pass + r.fail}`);
  r.notes.forEach(n => console.log('     ' + n));
  if (r.fail) bad++;
}

console.log('\n⚙️ service worker (3.3ج-5ج) ورقم الغرفة (3.3ج-6) وسياسة CSP (3.3د)');
for (const t of (skip('sw') ? [] : [...SW_ALL, ...ROOMCODE_ALL, ...CSP_ALL])) {
  const r = await t();
  if (only && !r.title.includes(only) && only !== 'sw' && !(only === 'csp' && r.title.startsWith('3.3د'))) continue;
  console.log(`${r.fail ? '❌' : '✅'} ${r.title} — ${r.pass}/${r.pass + r.fail}`);
  r.notes.forEach(n => console.log('     ' + n));
  if (r.fail) bad++;
}

console.log('\n🔤 العرض الحقيقي بأسماء ورسائل خبيثة (jsdom + صفحة اللعبة)');
for (const t of (skip('render') ? [] : ALL)) {
  const r = await t();
  if (only && !r.title.includes(only) && only !== 'عرض') continue;
  console.log(`${r.fail ? '❌' : '✅'} ${r.title} — ${r.pass}/${r.pass + r.fail}`);
  r.notes.forEach(n => console.log('     ' + n));
  if (r.fail) bad++;
}

console.log('\n🎮 اللعبة كاملة (main.js الحقيقي فوق Firebase وهمي): الحساب والخروج والأصدقاء وأسماء الآخرين');
for (const t of (skip('app') ? [] : APP_ALL)) {
  if (fnOnly.length && !fnOnly.includes(t.name)) continue;
  const r = await t();
  if (only && !r.title.includes(only) && only !== 'اللعبة') continue;
  console.log(`${r.fail ? '❌' : '✅'} ${r.title} — ${r.pass}/${r.pass + r.fail}`);
  r.notes.forEach(n => console.log('     ' + n));
  if (r.fail) bad++;
}

console.log('\n📅 تحدي اليوم (دفعة الثغرات 2026-12-02): المحاولة والخروج والكمبيوتر وحجم اللوحة');
for (const t of (skip('daily') ? [] : DAILY_ALL)) {
  if (fnOnly.length && !fnOnly.includes(t.name)) continue;
  const r = await t();
  if (only && !r.title.includes(only) && only !== 'daily') continue;
  console.log(`${r.fail ? '❌' : '✅'} ${r.title} — ${r.pass}/${r.pass + r.fail}`);
  r.notes.forEach(n => console.log('     ' + n));
  if (r.fail) bad++;
}

console.log(bad ? `\n❌ فشل ${bad} فحص` : '\n✅ كل فحوص أمان النصوص والحساب نجحت');
process.exit(bad ? 1 : 0);
