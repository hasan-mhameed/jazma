// يجهّز ملف الحالات للـEmulator: يحوّل ما يساوي now إلى وقت الخادم، ويعلّم حالات الحدّ (جواب محرّكنا يتغيّر بين now±2000)،
// ويتأكد أن الإزاحة نفسها لا تغيّر جواب محرّكنا (سلامة التحويل قبل شحنه)
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
const ENGINE = process.argv[2], IN = process.argv[3], OUT = process.argv[4];
const { checkWrite, canRead } = await import(ENGINE);
const { mapWrites, shiftData, mapQuery } = await import(new URL('./kit/shift.mjs', import.meta.url).href);
const d = JSON.parse(fs.readFileSync(IN, 'utf8'));
const roots = {}, rootId = new Map(), out = [];
const rid = (root) => { const j = JSON.stringify(root ?? null); let id = rootId.get(j); if (!id) { id = crypto.createHash('sha1').update(j).digest('hex').slice(0, 10); rootId.set(j, id); roots[id] = root ?? null; } return id; };
const W = 2000, stats = { skipInfo: 0, svChanged: 0, boundary: 0, shiftBroken: 0, overlap: 0, total: 0 };
const overlaps = (ws) => { const ps = ws.map(([p]) => String(p).split('/').filter(Boolean).join('/')); return ps.some((a, i) => ps.some((b, j) => i !== j && (a === b || b.startsWith(a + '/') || a === ''))); };
let n = 0;
for (const c of d.cases) {
  const rules = d.rules[c.rh];
  if (c.k === 'r' && String(c.path).replace(/^\//, '').startsWith('.info')) { stats.skipInfo++; continue; }
  // وقت ليس وقتاً حقيقياً (فحوص وحدة بـnow صغير مثل 1): لا يُنقل لساعة الـEmulator — يُستثنى ويُعدّ
  if (!(c.now >= 1e12 && c.now <= 4e12)) { stats.skipFakeNow = (stats.skipFakeNow || 0) + 1; continue; }
  const delta = 123_456_789;   // إزاحة تجريبية: الجواب يجب ألا يتغيّر
  let okSv, lo, hi, shifted;
  if (c.k === 'w') {
    const ws = mapWrites(c.writes, c.now, 0);
    okSv = checkWrite(rules, ws, { uid: c.uid, root: c.root, now: c.now }).ok;
    lo = checkWrite(rules, ws, { uid: c.uid, root: c.root, now: c.now - W }).ok;
    hi = checkWrite(rules, ws, { uid: c.uid, root: c.root, now: c.now + W }).ok;
    shifted = checkWrite(rules, mapWrites(c.writes, c.now, delta), { uid: c.uid, root: shiftData(c.root, delta), now: c.now + delta }).ok;
  } else {
    okSv = c.ok;
    lo = canRead(rules, c.path, { uid: c.uid, root: c.root, now: c.now - W, query: c.query });
    hi = canRead(rules, c.path, { uid: c.uid, root: c.root, now: c.now + W, query: c.query });
    shifted = canRead(rules, c.path, { uid: c.uid, root: shiftData(c.root, delta), now: c.now + delta, query: mapQuery(c.query, delta) });
  }
  const boundary = lo !== okSv || hi !== okSv;
  if (okSv !== c.ok) stats.svChanged++;
  if (boundary) stats.boundary++;
  if (shifted !== okSv) stats.shiftBroken++;
  const ov = c.k === 'w' && overlaps(c.writes); if (ov) stats.overlap++;
  out.push({ i: ++n, k: c.k, rh: c.rh, root: rid(c.root), uid: c.uid, ...(c.k === 'w' ? { writes: c.writes } : { path: c.path, query: c.query }),
    now: c.now, ok: okSv, okRaw: c.ok, boundary, overlap: ov || undefined, src: c.src });
  stats.total++;
}
// فحوص دلالة مستقلة (أسئلة مفتوحة من مراجعات ج-3 وج-4 وج-6): قواعد صغيرة، وجواب محرّكنا هو المتوقع — اختلاف Google = فجوة في محرّكنا
const NOWP = 1_900_000_000_000;
const PROBES = [
  // .validate الأب يُشغَّل حين يُكتب ابنه أو يُحذف (عليه تعتمد حماية هويّة الغرفة)
  ['parentValidate-childWrite', { p: { '.write': true, '.validate': "newData.hasChildren(['a', 'b'])" } }, { p: { a: 1, b: 2 } }, [['p/a', 5]]],
  ['parentValidate-childDelete', { p: { '.write': true, '.validate': "newData.hasChildren(['a', 'b'])" } }, { p: { a: 1, b: 2 } }, [['p/b', null]]],
  ['parentValidate-childWriteBreaks', { p: { '.write': true, '.validate': "newData.child('a').val() < 10" } }, { p: { a: 1, b: 2 } }, [['p/a', 50]]],
  ['validate-wholeDelete', { p: { '.write': true, '.validate': "newData.hasChildren(['a', 'b'])" } }, { p: { a: 1, b: 2 } }, [['p', null]]],
  // المعامل الثلاثي (قواعد ج-4)
  ['ternary-true', { p: { '.write': "newData.val() === (auth.uid === 'x' ? 1 : 2)" } }, null, [['p', 1]], 'x'],
  ['ternary-false', { p: { '.write': "newData.val() === (auth.uid === 'x' ? 1 : 2)" } }, null, [['p', 2]], 'x'],
  ['ternary-else', { p: { '.write': "newData.val() === (auth.uid === 'x' ? 1 : 2)" } }, null, [['p', 2]], 'y'],
  // مقارنة null برقم (ج-6): محرّكنا false — Google: false أم خطأ يُسقط القاعدة؟
  ['nullGreater-negated', { p: { '.write': "!(data.child('t').val() > 5)" } }, null, [['p', 1]]],
  ['nullLess-negated', { p: { '.write': "!(data.child('t').val() < 5)" } }, null, [['p', 1]]],
  ['nullGreater-or', { p: { '.write': "data.child('t').val() > 5 || newData.val() === 1" } }, null, [['p', 1]]],
  ['nullGuarded', { p: { '.write': "data.child('t').isNumber() && data.child('t').val() > 5" } }, null, [['p', 1]]],
  ['nullEquals', { p: { '.write': "data.child('t').val() == null" } }, null, [['p', 1]]],
  ['nullNotEquals', { p: { '.write': "data.child('t').val() != 3" } }, null, [['p', 1]]],
  // نص برقم
  ['stringVsNumber', { p: { '.write': "!(newData.val() > 5)" } }, null, [['p', 'abc']]],
  // now وقيمة وقت الخادم
  ['svEqualsNow', { p: { '.write': 'newData.val() === now' } }, null, [['p', NOWP]]],
  ['svChildEqualsNow', { p: { '.write': "newData.child('t').val() === now" } }, null, [['p', { t: NOWP, x: 1 }]]],
  // تعدد المسارات ذرّي: مسار مرفوض يرفض الكل
  ['multiPathAtomic', { a: { '.write': true }, b: { '.write': false } }, null, [['a', 1], ['b', 1]]],
  // .write أعمق لا يمنح الأعلى
  ['deeperNoGrant', { p: { c: { '.write': true } } }, null, [['p', { c: 1 }]]],
  // $other: false
  ['otherFalse', { p: { '.write': true, a: { '.validate': true }, $other: { '.validate': false } } }, null, [['p', { a: 1, z: 2 }]]],
  // دوال النصوص
  ['strReplaceAll', { p: { '.write': "newData.val().replace('a', '') === 'bc'" } }, null, [['p', 'abca']]],
  ['strBeginsWith', { p: { $k: { '.write': "$k.beginsWith('u_') && newData.val().length <= 3" } } }, null, [['p/u_1', 'abc']]],
  // 3.8أ: مفتاح القيد أربعة أرقام
  ['strMatchesYes', { p: { $k: { '.write': '$k.matches(/^[0-9][0-9][0-9][0-9]$/)' } } }, null, [['p/0012', 1]]],
  ['strMatchesNo', { p: { $k: { '.write': '$k.matches(/^[0-9][0-9][0-9][0-9]$/)' } } }, null, [['p/00a2', 1]]],
  ['strMatchesLong', { p: { $k: { '.write': '$k.matches(/^[0-9][0-9][0-9][0-9]$/)' } } }, null, [['p/00123', 1]]],
  ['strContains', { p: { '.write': "newData.val().contains('_')" } }, null, [['p', 'a_b']]],
  // الجولة الثانية (بعد أن أثبتت الأولى أن مقارنة null برقم خطأ): التقصير، والنصوص، والمنطقي، والمساواة غير الصارمة، والجمع مع null
  ['orShortCircuit', { p: { '.write': "newData.val() === 1 || data.child('t').val() > 5" } }, null, [['p', 1]]],
  ['andShortCircuitNeg', { p: { '.write': "!(newData.val() === 2 && data.child('t').val() > 5)" } }, null, [['p', 1]]],
  ['ternaryLazy', { p: { '.write': "newData.val() === 1 ? true : data.child('t').val() > 5" } }, null, [['p', 1]]],
  ['relStrings', { p: { '.write': "newData.val() > 'abc'" } }, null, [['p', 'abd']]],
  ['relNullNullNeg', { p: { '.write': "!(data.child('a').val() < data.child('b').val())" } }, null, [['p', 1]]],
  ['eqLooseNumStr', { p: { '.write': 'newData.val() == 1' } }, null, [['p', '1']]],
  ['neqLooseNumStr', { p: { '.write': "newData.val() != '1'" } }, null, [['p', 1]]],
  ['concatNull', { p: { '.write': "newData.val() === data.child('t').val() + 'x'" } }, null, [['p', 'nullx']]],
  ['numPlusStr', { p: { '.write': "newData.val() === 1 + 'a'" } }, null, [['p', '1a']]],
  ['lengthOfNullNeg', { p: { '.write': "!(data.child('t').val().length > 3)" } }, null, [['p', 1]]],
  ['nullEqNull', { p: { '.write': "data.child('t').val() === null" } }, null, [['p', 1]]],
  // الجولة الثالثة: ما بقي مجهولاً — منطقي في مقارنة وجمع وقت التنفيذ، وnull + رقم، والمساواة الصارمة مع المنطقي
  ['relBoolRuntimeNeg', { p: { '.write': "!(newData.val() > root.child('b').val())" } }, { b: true }, [['p', 1]]],
  ['boolPlusStr', { p: { '.write': "newData.val() === root.child('b').val() + 'x'" } }, { b: true }, [['p', 'truex']]],
  ['nullPlusNum', { p: { '.write': "newData.val() === data.child('t').val() + 1" } }, null, [['p', 1]]],
  ['numPlusNum', { p: { '.write': 'newData.val() === 2 + 3' } }, null, [['p', 5]]],
  ['eqBoolStrict', { p: { '.write': 'newData.val() == true' } }, null, [['p', 'true']]],
  ['eqNumNum', { p: { '.write': 'newData.val() == 5' } }, null, [['p', 5]]],
  // الجولة الرابعة: الثالثة أثبتت أن true + 'x' ليست 'truex' — هل هي خطأ (يرفض حتى تحت != أي نص) أم نص آخر (يُقبل)؟ ومثلها
  // منطقي + رقم، وعقدة بأبناء + نص (val() عند Google قيمة خاصة لا كائن)، ونص + رقم بالترتيب المعكوس
  ['boolPlusStrAny', { p: { '.write': "root.child('b').val() + 'x' != 'zz'" } }, { b: true }, [['p', 1]]],
  ['boolPlusNumAny', { p: { '.write': "root.child('b').val() + 1 != -1" } }, { b: false }, [['p', 1]]],
  ['objPlusStrAny', { p: { '.write': "root.child('o').val() + 'x' != 'zz'" } }, { o: { a: 1 } }, [['p', 1]]],
  ['strPlusNum', { p: { '.write': "newData.val() === 'a' + 1" } }, null, [['p', 'a1']]],
  // الجولة الخامسة (3.6أ): قواعد الحضور تحسب بـ- و* و/ — (now - away) * 2 >= المهلة، وbank * 1000، و(now - turnStartAt) / 1000.
  // المحرّك يجعلها لأرقام فقط (null أو نص خطأ يرفض): هل Google كذلك؟ وهل الأولوية والقسمة العشرية كما في JS؟
  ['mulNum', { p: { '.write': 'newData.val() === 2 * 3' } }, null, [['p', 6]]],
  ['divNumFrac', { p: { '.write': 'newData.val() === 7 / 2' } }, null, [['p', 3.5]]],
  ['mulPrecedence', { p: { '.write': 'newData.val() === 1 + 2 * 3' } }, null, [['p', 7]]],
  ['unaryMinus', { p: { '.write': 'newData.val() === -1' } }, null, [['p', -1]]],
  ['mulNowDiffOk', { p: { '.write': '(now - newData.val()) * 2 >= 30000' } }, null, [['p', NOWP - 20000]]],
  ['mulNowDiffEarly', { p: { '.write': '(now - newData.val()) * 2 >= 30000' } }, null, [['p', NOWP - 5000]]],
  ['minusNullNeg', { p: { '.write': "!(now - data.child('t').val() < 5)" } }, null, [['p', 1]]],
  ['mulNullNeg', { p: { '.write': "!(data.child('t').val() * 2 > 5)" } }, null, [['p', 1]]],
  ['mulNullOr', { p: { '.write': "data.child('t').val() * 2 != 7 || newData.val() === 1" } }, null, [['p', 1]]],
  ['divNullNeg', { p: { '.write': "!(data.child('t').val() / 2 > 1)" } }, null, [['p', 1]]],
  ['minusStrNeg', { p: { '.write': "!(newData.val() - 1 > 5)" } }, null, [['p', 'abc']]],
  ['mulGuarded', { p: { '.write': "(data.child('t').isNumber() && data.child('t').val() * 2 >= 4) || newData.val() === 1" } }, null, [['p', 1]]],
];
for (const [name, r, root, writes, uid = 'probeUser'] of PROBES) {
  const rules = { rules: r };
  const id = 'probe_' + crypto.createHash('sha1').update(JSON.stringify(rules)).digest('hex').slice(0, 8);
  d.rules[id] = rules;
  const ok = checkWrite(rules, mapWrites(writes, NOWP, 0), { uid, root, now: NOWP }).ok;
  out.push({ i: ++n, k: 'w', rh: id, root: rid(root), uid, writes, now: NOWP, ok, okRaw: ok, boundary: false, src: ['probe:' + name] });
  stats.total++;
  console.log('probe', name, ok ? 'allowed' : 'denied');
}
// ترتيب: حسب القواعد ثم الجذر — أقل رفع للقواعد وأقل إعادة بذر
out.sort((a, b) => (a.rh < b.rh ? -1 : a.rh > b.rh ? 1 : a.root < b.root ? -1 : a.root > b.root ? 1 : a.i - b.i));
const pkg = { made: new Date().toISOString(), rules: d.rules, roots, cases: out };
fs.writeFileSync(OUT, zlib.gzipSync(JSON.stringify(pkg), { level: 9 }));
console.log(JSON.stringify(stats), 'roots', Object.keys(roots).length, 'bytes', fs.statSync(OUT).size);
