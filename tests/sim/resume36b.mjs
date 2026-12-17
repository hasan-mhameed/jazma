// 3.6ب — بين الصفحات بالكود الحقيقي (firebase.js + onlineGame.js) فوق القواعد المنشورة: العودة لمباراة جارية من صفحة جديدة
// (تحديث، أو جهاز آخر) من سجلها والأدوات فيه، والجلسة الواحدة (3.9: "انقلها هنا؟" قبل الأخذ، والصفحة التي فقدتها تتوقف ولا
// تكتب)، ومؤشر المباراة والخسارة المؤقتة (1.18: تبقى لمن أغلق صفحته، وتُستبدل بالنتيجة، وتُمحى لمباراة لم تُحسب)
import { World, clock } from './harness.mjs';

const SEC = 1000;
const waitFor = async (w, cond, ms = 40000) => { for (let t = 0; t < ms && !cond(); t += 100) await w.run(100); return cond(); };
function suite(title) {
  const r = { title, pass: 0, fail: 0, known: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } if (r.verbose) console.log((cond ? '  ✅ ' : '  ❌ ') + msg); };
  return r;
}
const noErr = (r, w) => r.ok(w.errors.length === 0, 'بلا أخطاء JS' + (w.errors[0] ? ': ' + w.errors[0].slice(0, 150) : ''));
// رفض القواعد: لا شيء — إلا ما يُسمح به صراحةً (نبضٌ في الطريق من صفحة فقدت الجلسة للتوّ — لا أثر له)
const noDeny = (r, w, label = '', allow = () => false) => {
  const d = w.server.denied.filter(x => !allow(x));
  r.ok(d.length === 0, `${label}لا رفض من القواعد` + (d[0] ? `: ${d[0].who} ${d[0].op} ${d[0].path}` : ''));
};
const endsOf = (c, kind) => c.ends.filter(e => e.kind === kind);
const room = (w, code) => w.server.getAt(`rooms/${code}`) || {};
const awayAt = (w, code, s) => { const v = w.server.getAt(`rooms/${code}/away/${s}`); return typeof v === 'number' ? v : null; };
const ptrOf = (w, c) => w.server.getAt(`users/${c.uid}/match`);
const h2h = (w, c, opp, h) => w.server.getAt(`users/${c.uid}/stats/online/${opp.uid}/history/${h}`);
const sessId = (w, c) => w.server.getAt(`users/${c.uid}/session/id`);
const replayed = (c) => (c.ctx.__replayed || []).map(x => x.key || x.pw).join(',');
// قرار 2026-12-16: الرجوع بلا سؤال — ننتظر بناء المباراة ونسجّل أي سؤال ظهر في الطريق، ومراحل الغطاء (معتم ثم مغبّش ثم يزول)
async function waitResumed(w, c, ms = 5000) {
  const seen = { asked: null, covers: [] };
  const note = () => {
    if (c.choice() && !seen.asked) seen.asked = c.choice();
    const cv = c.cover(), k = cv ? (cv.see ? 'see' : 'solid') : 'none';
    if (seen.covers[seen.covers.length - 1] !== k) seen.covers.push(k);
  };
  await waitFor(w, () => { note(); return c.matches.length > 0; }, ms);
  for (let t = 0; t < 2500; t += 100) { note(); await w.run(100); }
  note();
  return seen;
}
// ما يصل صفحةً من حركات حيّة (بعد بنائها)
function watchMoves(c) {
  const seen = [];
  const hook = () => {
    const prev = c.om._cbMove;
    if (!prev || prev.__w) return;
    const f = (k, nt, by, bank) => { seen.push(k); prev(k, nt, by, bank); };
    f.__w = true; c.om._cbMove = f;
  };
  return { seen, hook };
}

// مباراة ثنائية بالكود: أحمد (1) ينشئ وباسل (2) ينضم، ثم 12 ثانية (تجاوزنا أول 9 ثوانٍ من البدء)
async function duoMatch(w) {
  const A = await w.client('أحمد'), B = await w.client('باسل');
  A.createDuoRoom(); await w.run(1200);
  const code = A.om.roomCode;
  B.joinCode(code);
  await waitFor(w, () => A.matches.length && B.matches.length, 8000);
  await w.run(12 * SEC);
  return { A, B, code };
}
async function multiMatch(w) {
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
  A.createCodeRoom(3); await w.run(400);
  const code = A.codeShown();
  B.joinCode(code); await w.run(600); C.joinCode(code); await w.run(800);
  A.startCode();
  await waitFor(w, () => A.matches.length && B.matches.length && C.matches.length, 8000);
  await w.run(12 * SEC);
  return { A, B, C, code };
}
// حركات قبل التحديث: أحمد يكمل مربعاً (يلعب ثانية) ثم يستعمل سمكة ثم يلعب وينقل الدور، وباسل يلعب
async function someMoves(w, A, B) {
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 1 })); await w.run(300);
  A.safe(() => A.om.logPower('water')); await w.run(300);
  A.safe(() => A.om.pushTurn({ key: 'h_0_1', nextTurn: 2, clock: true, bankLeft: 170 })); await w.run(300);
  B.safe(() => B.om.pushTurn({ key: 'v_0_0', nextTurn: 1, clock: true, bankLeft: 175 })); await w.run(600);
}

// ── 1) المؤشر والخسارة المؤقتة عند البدء (1.18 + قرار 5) ──
export async function pointerAtStart(verbose = false) {
  const r = suite('3.6ب: عند البدء — مؤشر مباراتي (الكود والمقعد) وخسارة مؤقتة ضد الخصم عند الطرفين، والجلسة مأخوذة والنبض والحركة بمعرّفها'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  for (const [P, O, seat] of [[A, B, 1], [B, A, 2]]) {
    const p = ptrOf(w, P) || {};
    r.ok(p.c === code && p.s === seat && p.m === false && p.k === 'o' && p.o === O.uid && typeof p.t === 'number', `${P.name}: المؤشر ${JSON.stringify(p)}`);
    r.ok(h2h(w, P, O, p.h)?.r === 'l' && w.server.getAt(`users/${P.uid}/stats/online/${O.uid}/name`) === O.name, `${P.name}: الخسارة المؤقتة ضد ${O.name} بمفتاح المؤشر`);
    r.ok(sessId(w, P) === P.mods.fb.pageSession() && w.server.getAt(`live/${code}/${seat}`)?.s === sessId(w, P), `${P.name}: الجلسة لصفحته ونبضه بمعرّفها`);
  }
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, clock: true, bankLeft: 170 })); await w.run(600);
  r.ok(w.server.getAt(`rooms/${code}/moves/0000`)?.s === sessId(w, A), 'الحركة تحمل معرّف الجلسة');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 2) تحديث الصفحة وسط المباراة (قرار 2026-12-16): غطاء من لحظة الفتح، والرجوع بلا سؤال — البناء من السجل والأداة المستعملة، وتكمل حتى النهاية ──
export async function reloadResumeDuo(verbose = false) {
  const r = suite('3.6ب (قرار 5، وقرار 2026-12-16): تحديث الصفحة وسط المباراة — غطاء "جاري الرجوع" من لحظة الفتح (لا قائمة) ثم الرجوع بلا سؤال: اللوحة من السجل مع الأداة المستعملة، مغبّشة لحظةً ثم تكمل حتى نهايتها'); r.verbose = verbose;
  for (const fast of [false, true]) {
    const label = fast ? 'تحديث سريع (نبض الصفحة السابقة ما زال حديثاً)' : 'تحديث عادي';
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    await someMoves(w, A, B);
    const h = ptrOf(w, A).h;
    // الصفحة تُغلق (التحديث)، والجديدة في التبويب نفسه (تخزينه نفسه). السريع: الخادم لم يمحُ نبضها بعد
    A.closeTab(fast ? 5000 : 80);
    if (!fast) await w.run(200);
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
    r.ok(/جاري الرجوع للمباراة/.test(A2.bootCover?.text || '') && A2.bootCover?.see === false, `${label}: الغطاء من لحظة فتح الصفحة (${JSON.stringify(A2.bootCover)})`);
    const wb = watchMoves(B);
    const seen = await waitResumed(w, A2);
    r.ok(!seen.asked, `${label}: بلا سؤال${seen.asked ? ` — ظهر "${seen.asked.slice(0, 60)}"` : ''}`);
    r.ok(seen.covers.join('>') === 'solid>see>none', `${label}: الغطاء معتم ثم مغبّش فوق اللوحة ثم زال (${seen.covers.join('>')})`);
    r.ok(sessId(w, A) === A2.mods.fb.pageSession(), `${label}: الصفحة الجديدة أخذت الجلسة (لا صفحة أخرى تلعب)`);
    const wa = watchMoves(A2); wa.hook(); wb.hook();
    r.ok(replayed(A2) === 'h_0_0,water,h_0_1,v_0_0', `${label}: السجل أُعيد بصمت بترتيبه والأداة فيه (${replayed(A2)})`);
    r.ok(A2.om.roomCode === code && A2.om.playerNum === 1 && A2.om._moveN === 4 && A2.mods.config.onlinePlayerNum === 1
      && A2.mods.config.onlinePlayerNames?.[2] === 'باسل', `${label}: عاد لمقعده (${A2.om.playerNum}) ورقم الحركة التالية ${A2.om._moveN}`);
    r.ok(w.server.getAt(`live/${code}/1`)?.s === A2.mods.fb.pageSession() && room(w, code).status === 'playing', `${label}: الصفحة الجديدة تنبض والمباراة جارية`);
    if (fast) {   // أمر انقطاع الصفحة السابقة يمحو النبض بعد 5 ثوانٍ: الجديدة تعيده فوراً، ولا غياب يُحكم
      await w.run(6000);
      r.ok(w.server.getAt(`live/${code}/1`)?.s === A2.mods.fb.pageSession() && awayAt(w, code, 1) == null, `${label}: محو النبض المتأخر أُعيد ولا غياب`);
    }
    A2.safe(() => A2.om.pushTurn({ key: 'h_1_0', nextTurn: 2, clock: true, bankLeft: 160 })); await w.run(800);
    B.safe(() => B.om.pushTurn({ key: 'v_1_0', nextTurn: 1, clock: true, bankLeft: 170 })); await w.run(800);
    r.ok(wb.seen.join(',') === 'h_1_0' && wa.seen.join(',') === 'v_1_0' && w.server.getAt(`rooms/${code}/moves/0004`)?.s === A2.mods.fb.pageSession(),
      `${label}: الحركات بعد العودة تصل الطرفين (باسل: ${wb.seen}، أحمد: ${wa.seen})`);
    r.ok(ptrOf(w, A2)?.h === h && h2h(w, A, B, h)?.r === 'l', `${label}: المؤشر والخسارة المؤقتة كما هما حتى النهاية`);
    // (اللوحة في المحاكي بديل: نهاية صاحب الحركة الأخيرة من لوحته — كما في duoNaturalEnd — والخصم من الحركة نفسها)
    A2.safe(() => A2.om.pushTurn({ key: '__final__', nextTurn: 1, final: { scores: { 1: 6, 2: 3 } } }));
    A2.mods.state.gameFinished = true;
    await w.run(2500);
    r.ok(room(w, code).result?.reason === 'natural' && room(w, code).result?.by === 1 && endsOf(B, 'end').length === 1, `${label}: النتيجة الطبيعية من الصفحة الجديدة، والخصم رأى النهاية`);
    noDeny(r, w, label + ': '); noErr(r, w); w.dispose();
  }
  return r;
}

// ── 2ب) المنضمّ (المقعد 2) يستعمل أداة ويشتري أخرى ثم يحدّث الصفحة (مراجعة M1: كانت أدواته لا تُكتب في السجل) ──
export async function joinerToolReload(verbose = false) {
  const r = suite('3.6ب (مراجعة M1): المنضمّ يستعمل سمكة ويشتري أداة ثم يحدّث الصفحة — أدواته في السجل فيعود مخزونه كما كان'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, clock: true, bankLeft: 170 })); await w.run(400);
  let ok1 = null, ok2 = null;
  B.safe(() => B.om.logPower('water').then(v => { ok1 = v; })); await w.run(300);
  B.safe(() => B.om.logPower('+time_reduce').then(v => { ok2 = v; })); await w.run(300);
  B.safe(() => B.om.pushTurn({ key: 'v_0_0', nextTurn: 2 })); await w.run(500);
  r.ok(ok1 === true && ok2 === true && w.server.getAt(`rooms/${code}/moves/0001`)?.pw === 'water' && w.server.getAt(`rooms/${code}/moves/0001`)?.by === 2,
    `أدوات المنضمّ في السجل (${ok1}/${ok2})`);
  B.closeTab(80); await w.run(300);
  const B2 = await w.client('باسل²', { uid: B.uid, tab: B.tab, resume: true });
  const seen = await waitResumed(w, B2);
  r.ok(!seen.asked && replayed(B2) === 'h_0_0,water,+time_reduce,v_0_0' && B2.om.playerNum === 2, `بلا سؤال، والسجل أُعيد بأدواته (${replayed(B2)})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 2ج) الصفحة القديمة تستيقظ بعد نقل المباراة وانتهائها (مراجعة H1): لا تعرض النهاية ولا تسجّلها، وتتوقف ──
export async function oldPageWakes(verbose = false) {
  const r = suite('3.6ب (مراجعة H1): هاتف في الخلفية، والمباراة انتقلت للحاسوب وانتهت هناك — حين يعود الهاتف للاتصال يتوقف بلا "فزت" ولا تسجيل ولا كتابة'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  B.drop({ offlineMs: 40 * SEC, serverDetectMs: 1500 });
  await w.run(3000);
  const B2 = await w.client('باسل-حاسوب', { uid: B.uid, resume: true });
  r.ok(!B2.bootCover, 'الحاسوب جهاز آخر بلا تلميح: لا غطاء عند الفتح');
  const seen = await waitResumed(w, B2);
  r.ok(!seen.asked && B2.matches.length > 0 && seen.covers.join('>') === 'none>solid>see>none', `الحاسوب: رجع بلا سؤال (نبض الهاتف انقطع)، والغطاء حين بدأت العودة (${seen.covers.join('>')})`);
  A.withdraw();
  await waitFor(w, () => endsOf(B2, 'end').length > 0, 8000);
  await w.run(2500);
  r.ok(room(w, code).result?.reason === 'resign' && /انسحب أحمد/.test(endsOf(B2, 'end')[0]?.title || ''), `الحاسوب رأى فوزه (${JSON.stringify(room(w, code).result)} / ${JSON.stringify(B2.ends)})`);
  await w.run(40 * SEC);
  r.ok(/حسابك مفتوح في مكان آخر/.test(B.dormantText() || '') && endsOf(B, 'end').length === 0, `الهاتف توقف بلا نهاية (${endsOf(B, 'end').length})`);
  r.ok(room(w, code).result?.reason === 'resign' && room(w, code).result?.loser === 1, 'النتيجة كما هي');
  // (نبضٌ أرسله الهاتف لحظة عودة اتصاله قبل أن يصله تغيّر الجلسة: مرفوض بلا أثر)
  noDeny(r, w, '', d => d.who === 'باسل' && d.path === `live/${code}/2`); noErr(r, w); w.dispose();
  return r;
}

// ── 3) جهاز آخر والمباراة تُلعب: "انقلها هنا؟" قبل الأخذ؛ نعم = القديم يتوقف ولا يكتب، والجديد يكمل بلا غياب ──
export async function secondDeviceMoveHere(verbose = false) {
  const r = suite('3.6ب (قرار 6 و3.9): جهاز آخر والمباراة تُلعب — "انقلها هنا؟" قبل أخذ الجلسة؛ نعم: القديمة "حسابك مفتوح في مكان آخر" بلا كتابة، والجديدة تكمل بلا غياب'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  await someMoves(w, A, B);
  const oldSess = sessId(w, A);
  const A2 = await w.client('أحمد-جوال', { uid: A.uid, resume: true });
  await waitFor(w, () => A2.choice(), 5000);
  const q = A2.choice() || '';
  r.ok(/في مكان آخر/.test(q) && /انقلها هنا/.test(q) && /أكمل هناك/.test(q), `السؤال: "${q.slice(0, 90)}…"`);
  r.ok(/مباراتك تُلعب في مكان آخر/.test(A2.cover()?.text || '') && A2.cover()?.see === false, `السؤال فوق غطاء معتم لا فوق القائمة (${JSON.stringify(A2.cover())})`);
  await w.run(10000);
  r.ok(/مباراتك تُلعب في مكان آخر/.test(A2.cover()?.text || '') && !A2.cover()?.stalled, 'سؤال ظاهر 10 ثوانٍ: الغطاء تحته لا يصير "الاتصال بطيء" (ننتظر اللاعب لا الشبكة)');
  r.ok(sessId(w, A) === oldSess && w.server.getAt(`live/${code}/1`)?.s === oldSess && !A.dormantText() && awayAt(w, code, 1) == null,
    'قبل الجواب: الجلسة والنبض للصفحة القديمة، ولا شيء توقف');
  A2.answer(true); await w.run(20);
  r.ok(/جاري نقل المباراة إلى هنا/.test(A2.cover()?.text || ''), `بعد "نعم": "${A2.cover()?.text}"`);
  const seenM = await waitResumed(w, A2, 6000);
  r.ok(!seenM.asked && !A2.cover(), `بعد النقل: لا سؤال ثانٍ والغطاء زال (${seenM.covers.join('>')})`);
  await waitFor(w, () => A.dormantText(), 3000);
  r.ok(/حسابك مفتوح في مكان آخر/.test(A.dormantText() || '') && /العب هنا/.test(A.dormantText() || '') && A.wentOffline === true,
    `القديمة: "${(A.dormantText() || '').slice(0, 60)}…" وقطعت اتصالها`);
  r.ok(sessId(w, A) === A2.mods.fb.pageSession() && w.server.getAt(`live/${code}/1`)?.s === A2.mods.fb.pageSession(), 'الجلسة والنبض للجديدة');
  r.ok(replayed(A2) === 'h_0_0,water,h_0_1,v_0_0', `الجديدة بُنيت من السجل (${replayed(A2)})`);
  // الصفحة القديمة لا تكتب بعد الآن (متوقفة) — ومحاولة كتابة منها لا تصل
  let late = null; A.safe(() => A.om.pushTurn({ key: 'h_2_2', nextTurn: 2 }).then(v => { late = v; }));
  await w.run(1500);
  r.ok(late === false && !w.server.getAt(`rooms/${code}/moves/0004`), 'حركة من الصفحة المتوقفة لم تُكتب');
  const wb = watchMoves(B); wb.hook();
  A2.safe(() => A2.om.pushTurn({ key: 'h_1_0', nextTurn: 2, clock: true, bankLeft: 160 })); await w.run(800);
  r.ok(wb.seen.join(',') === 'h_1_0', 'حركة الجديدة تصل الخصم');
  await w.run(20 * SEC);
  r.ok(awayAt(w, code, 1) == null && room(w, code).status === 'playing', 'لا غياب يُحكم على المقعد أثناء النقل وبعده');
  // (نبضٌ من القديمة كان في الطريق لحظة أخذ الجلسة: يُرفض بلا أثر)
  noDeny(r, w, '', d => d.who === 'أحمد' && d.path === `live/${code}/1`); noErr(r, w); w.dispose();
  return r;
}

// ── 3ب) "تكرار التبويب" (نسخة تخزينه والأصل يلعب): مكان آخر — "انقلها هنا؟" لا "ارجع للمباراة" (ولا "انسحب منها") ──
export async function duplicatedTab(verbose = false) {
  const r = suite('3.6ب: "تكرار التبويب" والأصل يلعب — نسخة تخزينه لا تجعله "تحديثاً": يُسأل "انقلها هنا؟" (لا "ارجع" ولا "انسحب")'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  const copy = { _m: { ...A.tab._m }, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
  const A2 = await w.client('أحمد-نسخة', { uid: A.uid, tab: copy, device: A.device, resume: true });
  r.ok(/جاري الرجوع للمباراة/.test(A2.bootCover?.text || ''), 'الجهاز نفسه: الغطاء من لحظة الفتح');
  await waitFor(w, () => A2.choice(), 5000);
  const q = A2.choice() || '';
  r.ok(/انقلها هنا/.test(q) && !/انسحب منها/.test(q) && /مباراتك تُلعب في مكان آخر/.test(A2.cover()?.text || ''), `السؤال: "${q.slice(0, 90)}…" فوق الغطاء`);
  r.ok(sessId(w, A) === A.mods.fb.pageSession() && w.server.getAt(`live/${code}/1`)?.s === A.mods.fb.pageSession(), 'الأصل ما زال صاحب الجلسة والنبض');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 4) جهاز آخر والجواب "لا": الجديدة تتوقف والقديمة تكمل ──
export async function secondDeviceDeclines(verbose = false) {
  const r = suite('3.6ب (قرار 6): جهاز آخر (للدردشة مثلاً) والجواب "لا — أكمل هناك" — الجديدة تتوقف، والقديمة تكمل مباراتها بجلستها'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  const oldSess = sessId(w, A);
  const A2 = await w.client('أحمد-جوال', { uid: A.uid, resume: true });
  await waitFor(w, () => A2.choice(), 5000);
  A2.answer(false);
  await waitFor(w, () => A2.dormantText(), 4000);
  await w.run(1000);
  r.ok(/مباراتك تكمل في المكان الآخر/.test(A2.dormantText() || '') && A2.wentOffline === true && !A2.cover(), `الجديدة: "${(A2.dormantText() || '').slice(0, 50)}…" (والغطاء رُفع)`);
  r.ok(sessId(w, A) === oldSess && !A.dormantText(), 'الجلسة بقيت للقديمة ولم تتوقف');
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, clock: true, bankLeft: 170 })); await w.run(800);
  r.ok(w.server.getAt(`rooms/${code}/moves/0000`)?.key === 'h_0_0' && awayAt(w, code, 1) == null, 'القديمة تلعب كما كانت');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 5) صفحة ثانية بلا مباراة جارية: تأخذ الحساب فوراً، والقديمة تتوقف (وغرفتها المنتظرة تُلغى) ──
export async function secondPageNoMatch(verbose = false) {
  const r = suite('3.6ب (3.9): صفحة ثانية بلا مباراة جارية — تأخذ الحساب بلا سؤال، والقديمة "حسابك مفتوح في مكان آخر" وغرفتها المنتظرة تُلغى'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد');
  A.createDuoRoom(); await w.run(1500);
  const code = A.om.roomCode;
  r.ok(room(w, code).status === 'waiting', 'غرفة القديمة تنتظر');
  const A2 = await w.client('أحمد²', { uid: A.uid, resume: true });
  await waitFor(w, () => A.dormantText(), 5000);
  await w.run(2000);
  r.ok(!A2.choice() && sessId(w, A) === A2.mods.fb.pageSession() && !A2.bootCover && !A2.cover(), 'الجديدة أخذت الجلسة بلا سؤال ولا غطاء');
  r.ok(/حسابك مفتوح في مكان آخر/.test(A.dormantText() || '') && A.wentOffline === true, 'القديمة توقفت');
  r.ok(!w.server.getAt(`rooms/${code}`) && !w.server.getAt(`openRooms/d/4/${code}`), 'غرفتها المنتظرة أُلغيت (لا غرفة بلا صاحب)');
  // والجديدة تلعب: تنشئ غرفة
  A2.createDuoRoom(); await w.run(1500);
  r.ok(A2.om.roomCode && room(w, A2.om.roomCode).p1uid === A.uid, 'الجديدة أنشأت غرفتها');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 6) الانسحاب بعد الرجوع (قرار 2026-12-16): لا سؤال "انسحب منها" — الصفحة الجديدة ترجع، والانسحاب بزر الخروج: نتيجة "انسحاب"،
//      وخسارة واحدة في مدخل الخسارة المؤقتة نفسه، والمؤشر والتلميح يُمحيان ──
export async function resignFromNewPage(verbose = false) {
  const r = suite('3.6ب (قرار 2026-12-16): الانسحاب بعد الرجوع بزر الخروج — الخصم يرى "انسحاب" فوزاً، وخسارة واحدة في مدخل الخسارة المؤقتة نفسه، والمؤشر وتلميح الجهاز يُمحيان'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  const h = ptrOf(w, A).h;
  r.ok(JSON.parse(A.device.getItem('jz_match') || 'null')?.u === A.uid, 'تلميح الجهاز كُتب عند البدء');
  A.closeTab(80); await w.run(300);
  const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
  const seen = await waitResumed(w, A2);
  r.ok(!seen.asked && A2.matches.length === 1 && !room(w, code).result, 'رجع للمباراة بلا سؤال');
  A2.withdraw();
  await waitFor(w, () => endsOf(B, 'end').length > 0, 8000);
  await w.run(2000);
  const res = room(w, code).result || {};
  r.ok(res.reason === 'resign' && res.loser === 1 && res.by === 1, `النتيجة: ${JSON.stringify(res)}`);
  r.ok(/انسحب أحمد/.test(endsOf(B, 'end')[0]?.title || ''), `الخصم: "${endsOf(B, 'end')[0]?.title}"`);
  const hist = w.server.getAt(`users/${A.uid}/stats/online/${B.uid}/history`) || {};
  r.ok(!ptrOf(w, A) && h2h(w, A, B, h)?.r === 'l' && Object.keys(hist).length === 1, `المؤشر مُحي وخسارة واحدة في المدخل نفسه (${JSON.stringify(hist)})`);
  r.ok(endsOf(A2, 'forfeit').length === 1 && A2.device.getItem('jz_match') === null, 'تسجيل الانسحاب مرة، وتلميح الجهاز مُحي');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 7) انتهت وأنا غائب: نتيجتها الحقيقية في المدخل نفسه (خسارة بالغياب، أو فوز بانسحاب الخصم) ──
export async function endedWhileAway(verbose = false) {
  const r = suite('3.6ب (1.18): مباراة انتهت وأنا غائب — الصفحة الجديدة تكتب نتيجتها الحقيقية في مدخل الخسارة المؤقتة (خسارة بالغياب / فوز بانسحاب الخصم)'); r.verbose = verbose;
  for (const how of ['absence', 'oppResigns']) {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    const h = ptrOf(w, A).h;
    A.closeTab(80);
    if (how === 'absence') await waitFor(w, () => room(w, code).result, 50 * SEC);
    else { await w.run(2000); B.withdraw(); await waitFor(w, () => room(w, code).result, 8000); }
    await w.run(1500);
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
    await w.run(3000);
    const want = how === 'absence' ? 'l' : 'w';
    r.ok(!A2.choice() && !ptrOf(w, A) && h2h(w, A, B, h)?.r === want, `${how}: المدخل ${JSON.stringify(h2h(w, A, B, h))} (المتوقع ${want}) والمؤشر مُحي`);
    r.ok(!!A2.bootCover && !A2.cover() && A2.device.getItem('jz_match') === null, `${how}: غطاء الفتح رُفع (لا مباراة يُرجع لها) وتلميح الجهاز مُحي`);
    r.ok(new RegExp(`انتهت مباراتك ضد باسل أثناء غيابك — ${want === 'w' ? '🏆 فزت' : '😔 خسرت'}`).test(A2.toasts()), `${how}: الإشعار`);
    r.ok(Object.keys(w.server.getAt(`users/${A.uid}/stats/online/${B.uid}/history`) || {}).length === 1, `${how}: مدخل واحد ضد باسل (لا مدخل ثانٍ)`);
    noDeny(r, w, how + ': ', d => d.path === `rooms/${code}/result`); noErr(r, w); w.dispose();
  }
  return r;
}

// ── 8) الجماعي: تحديث وسط المباراة والعودة، وحركته تصل الجميع ──
export async function multiReloadResume(verbose = false) {
  const r = suite('3.6ب (الجماعي): تحديث الصفحة وسط المباراة — الرجوع بلا سؤال (قرار 2026-12-16) فتُبنى من السجل (والقائمة) وتصل حركاته الجميع، بلا خروج "انقطع"'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, C, code } = await multiMatch(w);
  const pc = ptrOf(w, C) || {};
  r.ok(pc.c === code && pc.s === 3 && pc.m === true && pc.k === 'm' && w.server.getAt(`users/${C.uid}/stats/multi/history/${pc.h}`)?.rank === 3,
    `مؤشر كريم والمركز الأخير المؤقت (${JSON.stringify(pc)})`);
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, clock: true, bankLeft: 175 })); await w.run(500);
  B.safe(() => B.om.pushTurn({ key: 'h_0_1', nextTurn: 3, clock: true, bankLeft: 175 })); await w.run(500);
  C.closeTab(80); await w.run(300);
  const C2 = await w.client('كريم²', { uid: C.uid, tab: C.tab, resume: true });
  const seen = await waitResumed(w, C2);
  r.ok(!seen.asked && seen.covers.join('>') === 'solid>see>none', `بلا سؤال، والغطاء معتم ثم مغبّش ثم زال (${seen.covers.join('>')})`);
  r.ok(replayed(C2) === 'h_0_0,h_0_1' && C2.om.playerNum === 3 && C2.om._isMulti && Object.keys(C2.mods.config.multiPlayers || {}).length === 3,
    `بُني من السجل (${replayed(C2)}) بمقعده والقائمة كاملة`);
  const wa = watchMoves(A), wb = watchMoves(B); wa.hook(); wb.hook();
  C2.safe(() => C2.om.pushTurn({ key: 'h_1_1', nextTurn: 1, clock: true, bankLeft: 170 })); await w.run(800);
  r.ok(wa.seen.join(',') === 'h_1_1' && wb.seen.join(',') === 'h_1_1', 'حركته تصل الاثنين');
  await w.run(40 * SEC);
  r.ok(w.server.getAt(`rooms/${code}/players/${C.uid}/active`) !== false && room(w, code).status === 'playing', 'لم يُخرَج "انقطع"');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 8ب) الجماعي: الانسحاب بعد الرجوع بزر الخروج — خروجي "انسحب" والمباراة تكمل للباقين ──
export async function multiResignFromNewPage(verbose = false) {
  const r = suite('3.6ب (الجماعي، قرار 2026-12-16): الرجوع بلا سؤال ثم الانسحاب بزر الخروج — خروجي "انسحب" يراه الباقون والمباراة تكمل لهم، والمؤشر يُمحى');
  r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, C, code } = await multiMatch(w);
  C.closeTab(80); await w.run(300);
  const C2 = await w.client('كريم²', { uid: C.uid, tab: C.tab, resume: true });
  const seen = await waitResumed(w, C2);
  r.ok(!seen.asked && C2.matches.length === 1, 'رجع بلا سؤال');
  C2.withdraw();
  await waitFor(w, () => w.server.getAt(`rooms/${code}/players/${C.uid}/active`) === false, 8000);
  await w.run(1500);
  const seat = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {};
  r.ok(seat.active === false && seat.outReason === 'left', `مقعد كريم: ${JSON.stringify(seat)}`);
  r.ok(/كريم انسحب من المباراة/.test(A.toasts()) && /كريم انسحب من المباراة/.test(B.toasts()) && room(w, code).status === 'playing', 'الباقون رأوا انسحابه والمباراة تكمل');
  r.ok(!ptrOf(w, C) && endsOf(C2, 'forfeit').length === 1, 'المؤشر مُحي وتسجيل الانسحاب مرة');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 9) مباراة لم تُحسب (اختفت غرفتها وهي جارية): الخسارة المؤقتة والمؤشر يُمحيان ──
export async function vanishedDiscards(verbose = false) {
  const r = suite('3.6ب (1.18): اختفت غرفة مباراة جارية (لم تُحسب) — "انقطعت المباراة" والخسارة المؤقتة والمؤشر يُمحيان عند الطرفين؛ ومؤشر غرفته مُسحت (بعد ساعة) يُمحى وتبقى الخسارة'); r.verbose = verbose;
  {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, clock: true, bankLeft: 170 })); await w.run(600);
    const hA = ptrOf(w, A).h, hB = ptrOf(w, B).h;
    w.server.setAt(`rooms/${code}`, null); w.server.notify();
    await w.run(2000);
    r.ok(/انقطعت المباراة/.test(A.toasts()) && /انقطعت المباراة/.test(B.toasts()), 'الطرفان: "انقطعت المباراة"');
    r.ok(!ptrOf(w, A) && !ptrOf(w, B) && !h2h(w, A, B, hA) && !h2h(w, B, A, hB), 'المؤشران والخسارتان المؤقتتان مُحيت');
    noErr(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    const h = ptrOf(w, A).h;
    A.closeTab(80); await w.run(40 * SEC);
    w.server.setAt(`rooms/${code}`, null); w.server.notify();   // (التنظيف بعد ساعة)
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
    await w.run(3000);
    r.ok(!A2.choice() && !A2.cover() && !ptrOf(w, A) && h2h(w, A, B, h)?.r === 'l', 'غرفة مُسحت: المؤشر مُحي والخسارة باقية (والغطاء رُفع)');
    r.ok(/أُغلقت قبل أن تعود إليها — بقيت خسارة/.test(A2.toasts()), 'وإشعار بأن الخسارة بقيت');
    noErr(r, w); w.dispose();
  }
  {   // (مراجعة L1) أُلغيت قبل أن تبدأ (abortedBy) وصفحتي مغلقة: لم تُحسب — المؤقتة تُمحى
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    const h = ptrOf(w, A).h;
    A.closeTab(80); await w.run(300);
    w.server.setAt(`rooms/${code}/status`, 'finished'); w.server.setAt(`rooms/${code}/abortedBy`, 2); w.server.notify();
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
    await w.run(3000);
    r.ok(!ptrOf(w, A) && !h2h(w, A, B, h) && !A2.cover() && /أُلغيت قبل أن تبدأ — لم تُحسب/.test(A2.toasts()), 'أُلغيت قبل البدء: المؤشر والخسارة المؤقتة مُحيا');
    noErr(r, w); w.dispose();
  }
  return r;
}

// ── 9ب) جماعي بلاعبَين انتهى وأنا غائب (مراجعة M2): خرج الآخر وأنا باقٍ = فوز في المدخل نفسه ──
export async function multi2EndedWhileAway(verbose = false) {
  const r = suite('3.6ب (مراجعة M2): مباراة جماعية بلاعبَين انتهت وأنا غائب (انسحب الآخر) — الصفحة الجديدة تكتب فوزي في مدخل الخسارة المؤقتة'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد'), B = await w.client('باسل');
  A.createCodeRoom(3); await w.run(400);
  const code = A.codeShown();
  B.joinCode(code); await w.run(800);
  A.startCode();
  await waitFor(w, () => A.matches.length && B.matches.length, 8000);
  await w.run(12 * SEC);
  const p = ptrOf(w, A) || {};
  r.ok(p.k === 'o' && p.o === B.uid && h2h(w, A, B, p.h)?.r === 'l', `مؤشر أحمد: خسارة مؤقتة ضد باسل (${JSON.stringify(p)})`);
  A.closeTab(80); await w.run(2000);
  B.withdraw(); await w.run(5000);
  const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
  await waitFor(w, () => endsOf(A2, 'end').length > 0, 8000);
  const e = endsOf(A2, 'end')[0] || {};
  r.ok(!A2.choice() && e.myResult === 'win' && /فزت بالمباراة! انسحب باسل/.test(e.title || ''), `بلا سؤال: عاد فرأى فوزه (${JSON.stringify({ t: e.title, res: e.myResult })})`);
  // (التسجيل في مدخل المؤقتة نفسه: gameEnd الحقيقي — tests/ui provisionalRecord؛ وهنا المؤشر للمباراة)
  r.ok(A2.mods.config._prov?.h === p.h && A2.mods.config._prov?.k === 'o', 'التسجيل يكتب في مفتاح الخسارة المؤقتة نفسه');
  noErr(r, w); w.dispose();
  {   // مقعد الآخر مُحي (لا "خرج"): الرجوع بلا سؤال، والنهاية كما في المباراة الحية نفسها (فحصناها: مقعد يُمحى وأنا ألعب = فوز)
    const w2 = new World(); w2.quiet = true;
    const A = await w2.client('أحمد'), B = await w2.client('باسل');
    A.createCodeRoom(3); await w2.run(400);
    const code = A.codeShown();
    B.joinCode(code); await w2.run(800);
    A.startCode();
    await waitFor(w2, () => A.matches.length && B.matches.length, 8000);
    await w2.run(12 * SEC);
    A.closeTab(80); await w2.run(300);
    B.closeTab(80); w2.server.setAt(`rooms/${code}/players/${B.uid}`, null); w2.server.notify();
    const A2 = await w2.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
    const seen = await waitResumed(w2, A2);
    const e2 = endsOf(A2, 'end');
    r.ok(!seen.asked && A2.matches.length === 1 && e2.length === 1 && /فزت بالمباراة! انسحب خصمك/.test(e2[0].title || ''), `مقعد مُحي: رجوع بلا سؤال والنهاية كالمباراة الحية (${JSON.stringify(e2.map(e => e.title))})`);
    w2.dispose();
  }
  return r;
}

// ── 10) تلميح الجهاز بلا مباراة (قديم)، أو لحساب آخر، أو أقدم من ساعتين: لا غطاء عالق ──
export async function hintEdges(verbose = false) {
  const r = suite('3.6ب (قرار 2026-12-16): تلميح "كنتُ في مباراة" على الجهاز بلا مباراة، أو لحساب آخر، أو أقدم من ساعتين — الغطاء يُرفع أو لا يظهر، والتلميح القديم يُمحى'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const dev = (u, ago = 0) => {
    const d = { _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
    d.setItem('jz_match', JSON.stringify({ u, t: clock.now - ago })); return d;
  };
  const A = await w.client('أحمد', { device: dev('uid_أحمد'), resume: true });
  r.ok(/جاري الرجوع/.test(A.bootCover?.text || ''), 'تلميح لهذا الحساب: الغطاء عند الفتح');
  await w.run(3000);
  r.ok(!A.cover() && !A.choice() && A.device.getItem('jz_match') === null && A.matches.length === 0, 'بلا مباراة: الغطاء رُفع والتلميح مُحي (القائمة)');
  const B = await w.client('باسل', { device: dev('uid_غيره'), resume: true, up: 10 * SEC });
  await w.run(1000);
  r.ok(!B.cover() && !B.choice(), 'تلميح لحساب آخر على الجهاز: الغطاء رُفع فوراً بعد معرفة الحساب (لا ينتظر التحقق البطيء)');
  await w.run(25 * SEC);
  await w.run(2000);
  r.ok(JSON.parse(B.device.getItem('jz_match') || 'null')?.u === 'uid_غيره', '(مراجعة) صفحة حساب آخر بلا مباراة لا تمحو تلميح صاحبه على الجهاز المشترك');
  const C = await w.client('كريم', { device: dev('uid_كريم', 3 * 3600 * SEC), resume: true });
  r.ok(!C.bootCover, 'تلميح أقدم من ساعتين: لا غطاء');
  await w.run(2000);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 11) تعذّرت العودة (المباراة انتهت بين التحقق والبناء مثلاً): الغطاء لا يعلق — يُرفع، والقائمة، والسبب في إشعار ──
export async function rejoinFailsNoStuckCover(verbose = false) {
  const r = suite('3.6ب (قرار 2026-12-16): تعذّر بناء المباراة بعد التحقق — الغطاء يُرفع (لا شاشة عالقة تحجب النقر)، وتظهر القائمة وسبب الفشل'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  A.closeTab(80); await w.run(300);
  const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
  r.ok(!!A2.bootCover, 'الغطاء عند الفتح');
  A2.om.rejoinMatch = async () => { throw new Error('تعذّرت العودة للمباراة (فحص)'); };
  await w.run(3000);
  r.ok(!A2.cover() && !A2.choice() && A2.matches.length === 0, `الغطاء رُفع بلا سؤال ولا مباراة (${JSON.stringify(A2.cover())})`);
  r.ok(/تعذّرت العودة للمباراة \(فحص\)/.test(A2.toasts()) && !A2.el('setup-screen').classList.contains('hidden'), 'السبب في إشعار، والقائمة ظاهرة');
  noErr(r, w); w.dispose();
  return r;
}

// ── 12) (مراجعة M1/M2) شبكة بطيئة أو مقطوعة، أو بناء يفشل: الغطاء لا يعلق — "الاتصال بطيء" وزر "القائمة" بعد 8 ثوانٍ ──
export async function stalledCover(verbose = false) {
  const r = suite('3.6ب (مراجعة الغطاء): شبكة بطيئة (تلميح قديم بلا مباراة / مباراة جارية والقراءة تنتظر / بناء العودة يتعطّل) أو بناء يرمي — "الاتصال بطيء" وزر "القائمة" يرفعه ويعيد القائمة، والمباراة الجارية تبقى ("حدّث للرجوع")، ولا غطاء عالق'); r.verbose = verbose;
  {   // (أ) تلميح بقي بلا مباراة، والطلبات تصل بعد 45 ثانية
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد');
    A.device.setItem('jz_match', JSON.stringify({ u: A.uid, t: clock.now - 10 * 60 * SEC }));
    A.closeTab(80); await w.run(500);
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true, up: 45 * SEC });
    await w.run(5 * SEC);
    r.ok(A2.cover() && !A2.cover().stalled, '(أ) 5 ثوانٍ: الغطاء ينتظر');
    await w.run(4 * SEC);
    r.ok(A2.cover()?.stalled && /الاتصال بطيء/.test(A2.cover()?.text || ''), `(أ) بعد 8 ثوانٍ: "الاتصال بطيء" وزر "القائمة" (${JSON.stringify(A2.cover())})`);
    r.ok(A2.mods.og.pressCoverMenu() === true, '(أ) ضغط "القائمة"');
    await w.run(500);
    r.ok(!A2.cover() && !A2.hidden('setup-screen'), '(أ) الغطاء رُفع والقائمة ظاهرة');
    await w.run(100 * SEC);
    r.ok(!A2.cover() && !A2.choice() && A2.matches.length === 0 && !/مباراتك ما زالت جارية/.test(A2.toasts()) && A2.device.getItem('jz_match') === null,
      '(أ) وصل الرد: لا مباراة — لا غطاء ولا إشعار، والتلميح مُحي');
    noErr(r, w); w.dispose();
  }
  {   // (ب) مباراة جارية وقراءة المباراة تتعطّل 30 ثانية: "القائمة" أثناءها — القائمة فوراً، ولا تُبنى المباراة بعد وصول الرد
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    A.closeTab(80); await w.run(300);
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
    const orig = A2.om.rejoinMatch.bind(A2.om);
    A2.om.rejoinMatch = async (...a) => { await new Promise(res => clock.setTimeout(res, 30 * SEC)); return orig(...a); };
    await waitFor(w, () => A2.cover()?.stalled, 15 * SEC);
    r.ok(A2.cover()?.stalled && !A2.hidden('online-screen'), '(ب) البناء ينتظر: "الاتصال بطيء" فوق شاشة اللعب الفارغة');
    A2.mods.og.pressCoverMenu(); await w.run(500);
    r.ok(!A2.cover() && !A2.hidden('setup-screen') && A2.hidden('online-screen'), '(ب) "القائمة": القائمة فوراً لا شاشة لعب فارغة');
    await w.run(40 * SEC);
    r.ok(A2.matches.length === 0 && A2.om.roomCode !== code && /مباراتك ما زالت جارية ومهلة غيابك تجري — حدّث الصفحة/.test(A2.toasts()) && !A2.cover() && !A2.hidden('setup-screen'),
      `(ب) وصل الرد بعد الإلغاء: لا بناء ولا حالة مباراة، وإشعار "ما زالت جارية" (${A2.om.roomCode})`);
    noErr(r, w); w.dispose();
  }
  {   // (ج) "القائمة" والتحقق نفسه ينتظر (الطلبات بطيئة): بعد الرد — الجلسة لهذه الصفحة، و"ما زالت جارية"، ولا بناء
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    A.closeTab(80); await w.run(300);
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true, up: 20 * SEC });
    await waitFor(w, () => A2.cover()?.stalled, 15 * SEC);
    A2.mods.og.pressCoverMenu(); await w.run(500);
    r.ok(!A2.cover() && !A2.hidden('setup-screen'), '(ج) "القائمة" أثناء التحقق: القائمة');
    await w.run(90 * SEC);
    r.ok(A2.matches.length === 0 && /مباراتك ما زالت جارية|انتهت مباراتك ضد باسل/.test(A2.toasts()) && sessId(w, A) === A2.mods.fb.pageSession(),
      '(ج) بعد الرد: لا بناء، والإشعار، والجلسة لهذه الصفحة');
    noErr(r, w); w.dispose();
  }
  {   // (ه) تلميح بلا مباراة، والتحقق سريع لكن كتابة الجلسة بطيئة: الغطاء يُرفع بعد التحقق لا بعد الجلسة
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد');
    A.device.setItem('jz_match', JSON.stringify({ u: A.uid, t: clock.now - 60 * SEC }));
    A.closeTab(80); await w.run(500);
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
    const take = A2.om.takeSession.bind(A2.om);
    A2.om.takeSession = async (...a) => { await new Promise(res => clock.setTimeout(res, 30 * SEC)); return take(...a); };
    await w.run(2 * SEC);
    r.ok(!A2.cover() && !A2.hidden('setup-screen'), `(ه) لا مباراة: الغطاء رُفع بعد التحقق مباشرة (الجلسة ما زالت تُكتب) (${JSON.stringify(A2.cover())})`);
    await w.run(35 * SEC);
    noErr(r, w); w.dispose();
  }
  {   // (و) المباراة تُلعب في مكان آخر والطلبات بطيئة: "القائمة" أثناء التحقق — لا سؤال بعدها ولا أخذ للجلسة (تلك تكمل)
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    const s0 = sessId(w, A);
    const A2 = await w.client('أحمد-جوال', { uid: A.uid, resume: true, up: 20 * SEC });
    A2.mods.og.showResumeCover();          // (جهاز آخر بلا تلميح: الغطاء يظهر حين تبدأ العودة — هنا نثبّته لنفحص الإلغاء أثناء التحقق)
    await waitFor(w, () => A2.cover()?.stalled, 15 * SEC);
    A2.mods.og.pressCoverMenu(); await w.run(500);
    await w.run(90 * SEC);
    r.ok(!A2.choice() && A2.matches.length === 0 && sessId(w, A) === s0 && !A.dormantText(), '(و) بعد الرد: لا "انقلها هنا؟"، والجلسة بقيت للصفحة التي تلعب');
    noErr(r, w); w.dispose();
  }
  {   // (ز) مباراة جارية هنا، وكتابة الجلسة بطيئة: "القائمة" قبل أن تُكتب — بعدها لا بناء، و"ما زالت جارية"
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    A.closeTab(80); await w.run(300);
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
    const take = A2.om.takeSession.bind(A2.om);
    A2.om.takeSession = async (...a) => { await new Promise(res => clock.setTimeout(res, 30 * SEC)); return take(...a); };
    await waitFor(w, () => A2.cover()?.stalled, 15 * SEC);
    A2.mods.og.pressCoverMenu(); await w.run(500);
    await w.run(40 * SEC);
    r.ok(A2.matches.length === 0 && /مباراتك ما زالت جارية ومهلة غيابك تجري — حدّث الصفحة/.test(A2.toasts()) && !A2.cover() && !A2.hidden('setup-screen'), '(ز) بعد كتابة الجلسة: لا بناء، والإشعار، والقائمة');
    noErr(r, w); w.dispose();
  }
  {   // (ح) (مراجعة ثانية) "انقلها هنا" على جوال بطيء ثم "القائمة" قبل أن تُكتب الجلسة: النقل أُرسل — القديمة تتوقف والجوال يعود
    //      للمباراة رغم الضغط (لا يبقى الجهازان بلا لاعب فتُخسر بالغياب)
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    const A2 = await w.client('أحمد-جوال', { uid: A.uid, resume: true, up: 10 * SEC });
    await waitFor(w, () => A2.choice(), 90 * SEC);
    A2.answer(true);
    await waitFor(w, () => A2.cover()?.stalled, 15 * SEC);
    r.ok(A2.cover()?.stalled, '(ح) بعد "نعم": "الاتصال بطيء" والجلسة لم تُكتب بعد');
    A2.mods.og.pressCoverMenu();
    await waitFor(w, () => A2.matches.length > 0, 60 * SEC);
    await w.run(60 * SEC);
    const res = room(w, code).result;
    r.ok(!!A.dormantText() && A2.matches.length === 1 && A2.om.roomCode === code && !res && room(w, code).status === 'playing',
      `(ح) القديمة توقفت والجوال عاد للمباراة، ولا خسارة بالغياب (${JSON.stringify(res || null)})`);
    noErr(r, w); w.dispose();
  }
  {   // (د) البناء يرمي (غرفة بلا إعداداتها): لا غطاء عالق، وإشعار
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    A.closeTab(80); await w.run(300);
    w.server.setAt(`rooms/${code}/cfg`, null);
    const A2 = await w.client('أحمد²', { uid: A.uid, tab: A.tab, resume: true });
    await w.run(5 * SEC);
    r.ok(!A2.cover() && /تعذّر بناء المباراة — حدّث الصفحة/.test(A2.toasts()), `(د) البناء رمى: الغطاء رُفع والإشعار (${JSON.stringify(A2.cover())})`);
    w.dispose();
  }
  return r;
}

export const RESUME36B_ALL = (v) => [() => pointerAtStart(v), () => reloadResumeDuo(v), () => joinerToolReload(v), () => oldPageWakes(v), () => secondDeviceMoveHere(v), () => duplicatedTab(v), () => secondDeviceDeclines(v),
  () => secondPageNoMatch(v), () => resignFromNewPage(v), () => endedWhileAway(v), () => multiReloadResume(v), () => multiResignFromNewPage(v), () => vanishedDiscards(v), () => multi2EndedWhileAway(v), () => hintEdges(v), () => rejoinFailsNoStuckCover(v), () => stalledCover(v)];
