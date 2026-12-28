// 3.6أ — فحوص المراجعة المستقلة (الجولة الأولى): سباقات العودة والحركة والنتيجة بالكود الحقيقي فوق القواعد المنشورة.
// كل سيناريو هنا كان يفشل قبل إصلاحه (أو يمرّ بقاعدة ناقصة): عاد بعد علامته وكتابة عودته ضاعت، تقدير ساعة الخادم سابقٌ
// بلحظة، صفحة المضيف لم تُطلق لوحتها، عودة وحركة بلحظة واحدة، الحركة الأخيرة وإعلان الغياب بلحظة، حركتان بعد اصطدام رقم،
// خروجٌ جماعي سقط كاتبه قبل نقل الدور، وانقطاع الاثنين معاً.
import { World, clock } from './harness.mjs';

const SEC = 1000;
const waitFor = async (w, cond, ms = 40000) => { for (let t = 0; t < ms && !cond(); t += 100) await w.run(100); return cond(); };
function suite(title) {
  const r = { title, pass: 0, fail: 0, known: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } if (r.verbose) console.log((cond ? '  ✅ ' : '  ❌ ') + msg); };
  return r;
}
const noErr = (r, w) => r.ok(w.errors.length === 0, 'بلا أخطاء JS' + (w.errors[0] ? ': ' + w.errors[0].slice(0, 150) : ''));
const noDeny = (r, w, label = '', ok = () => false) => {
  const d = w.server.denied.filter(x => !ok(x));
  r.ok(d.length === 0, `${label}لا رفض من القواعد` + (d[0] ? `: ${d[0].who} ${d[0].op} ${d[0].path}` : ''));
};
const endsOf = (c, kind) => c.ends.filter(e => e.kind === kind);
const room = (w, code) => w.server.getAt(`rooms/${code}`) || {};
const awayAt = (w, code, s) => { const v = w.server.getAt(`rooms/${code}/away/${s}`); return typeof v === 'number' ? v : null; };

async function duoMatch(w, { hostNoClock = false } = {}) {
  const A = await w.client('أحمد'), B = await w.client('باسل');
  if (hostNoClock) A.noClockInit = true;
  A.createDuoRoom(); await w.run(1200);
  const code = A.om.roomCode;
  B.joinCode(code);
  await waitFor(w, () => A.matches.length && B.matches.length, 8000);
  if (!hostNoClock) await w.run(12 * SEC);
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

// ── #1: عاد ينبض بعد علامة غيابه وكتابة عودته ضاعت — لا فوز بغيابه؛ وإن غاب ثانيةً: تُمحى العلامة القديمة (بخصمها) وتُكتب جديدة ──
export async function returnWriteLost(verbose = false) {
  const r = suite('المراجعة #1: عاد بعد علامة غيابه وضاعت كتابة عودته — القواعد ترفض فوزاً بغيابه؛ وغاب ثانيةً: علامة جديدة ومهلة جديدة'); r.verbose = verbose;
  {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    const noRet = () => null;
    A.om._writeReturn = noRet; B.om._writeReturn = noRet;        // لا أحد يمحو العلامة (كتابة العودة ضاعت أو رُفضت)
    B.drop({ offlineMs: 12 * SEC, serverDetectMs: 1500 });
    await waitFor(w, () => awayAt(w, code, 2) != null, 8000);
    const at = awayAt(w, code, 2);
    await waitFor(w, () => clock.now >= at + 31 * SEC, 40 * SEC);
    r.ok(w.server.getAt(`live/${code}/2`)?.t > at, 'باسل عاد ينبض بعد علامته');
    let res = null; A.safe(async () => { res = await A.om.writeMatchResult({ reason: 'absence', loser: 2, winner: 1 }); });
    await w.run(1500);
    r.ok(res === false && !room(w, code).result && room(w, code).status === 'playing', `فوزٌ بغياب لاعب حاضر رفضته القواعد (${res})`);
    r.ok(!endsOf(A, 'end').length && !endsOf(B, 'end').length, 'لا نهاية عند أحد');
    noDeny(r, w, '', d => d.path === `rooms/${code}` || d.path === '/' || /result/.test(d.path)); noErr(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    B.om._writeReturn = () => null;                               // عودته لا تُكتب من صفحته
    B.drop({ offlineMs: 6 * SEC, serverDetectMs: 1500 });
    await waitFor(w, () => awayAt(w, code, 2) != null, 8000);
    const at1 = awayAt(w, code, 2);
    await waitFor(w, () => w.server.getAt(`live/${code}/2`)?.t > at1, 10 * SEC);   // عاد ونبض
    await w.run(1500);
    // وغاب ثانيةً قبل أن يمحوها أحمد (4 ثوانٍ) — بصمت: نبضه الأحدث من العلامة باقٍ (لو مُحي، فالعلامة الأولى قائمة والقواعد تقبلها)
    B.drop({ offlineMs: 80 * SEC, serverDetectMs: 200 * SEC });
    await waitFor(w, () => { const a = awayAt(w, code, 2); return a != null && a > at1; }, 25 * SEC);
    const at2 = awayAt(w, code, 2);
    r.ok(at2 > at1 && w.server.getAt(`rooms/${code}/clock/budget/2`) < 90000, `العلامة القديمة مُحيت بخصمها وكُتبت جديدة (${at2 && Math.round((at2 - at1) / 1000)} ثانية بينهما، الرصيد ${w.server.getAt(`rooms/${code}/clock/budget/2`)})`);
    await waitFor(w, () => endsOf(A, 'end').length > 0, 45 * SEC);
    const res = room(w, code).result || {};
    r.ok(res.reason === 'absence' && res.loser === 2 && res.at >= at2 + 20000, `فوز بالغياب من العلامة الجديدة: ${JSON.stringify(res)}`);
    noDeny(r, w); noErr(r, w); w.dispose();
  }
  return r;
}

// ── #7: تقدير الجهاز لساعة الخادم منحرف (سابق أو متأخر بثانيتين) — عودته يكتبها هو وتُقبل (الخصم وسط نافذة القواعد) ──
export async function returnClockSkew(verbose = false) {
  const r = suite('المراجعة #7: العائد يقدّر ساعة الخادم سابقةً أو متأخرةً بثانيتين — كتابة عودته تُقبل من أول مرة'); r.verbose = verbose;
  for (const off of [2000, -2000]) {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    A.om._writeReturn = () => null;                                // العودة من صفحته وحدها (لا "عاد" يكتبها خصمه)
    B.serverOffset = off; B.om._serverOffset = off;   // (المستمع سلّم 0 حين سُجّل — نضبطه الآن)
    B.drop({ offlineMs: 10 * SEC, serverDetectMs: 1500 });
    await waitFor(w, () => awayAt(w, code, 2) != null, 8000);
    const at = awayAt(w, code, 2);
    const back = at + 10 * SEC;
    await waitFor(w, () => awayAt(w, code, 2) == null, 20 * SEC);
    const b = w.server.getAt(`rooms/${code}/clock/budget/2`);
    r.ok(awayAt(w, code, 2) == null && clock.now < back + 6000 && b < 90000, `${off > 0 ? 'سابقة' : 'متأخرة'}: العلامة مُحيت من صفحته (الرصيد ${b})`);
    noDeny(r, w, `${off > 0 ? 'سابقة' : 'متأخرة'}: `); noErr(r, w); w.dispose();
  }
  return r;
}

// ── #9: صفحة المضيف لم تُطلق لوحتها (أُغلقت بين الانضمام والإطلاق) — المنضمّ يكتب الساعة بعد 6 ثوانٍ فيُحكم بالغياب ──
export async function hostNeverLaunches(verbose = false) {
  const r = suite('المراجعة #9: المضيف لم يكتب ساعة المباراة (أُغلقت صفحته) — المنضمّ يكتبها بالقيم نفسها بعد 6 ثوانٍ، ثم فوز بالغياب'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w, { hostNoClock: true });
  A.closeTab();
  await waitFor(w, () => typeof w.server.getAt(`rooms/${code}/clock/startedAt`) === 'number', 10 * SEC);
  const c = w.server.getAt(`rooms/${code}/clock`) || {};
  r.ok(typeof c.startedAt === 'number' && c.currentPlayer === 1 && c.banks?.[1] === 180 && c.budget?.[1] === 90000, `الساعة كتبها باسل: ${JSON.stringify({ cp: c.currentPlayer, banks: c.banks, budget: c.budget })}`);
  await waitFor(w, () => endsOf(B, 'end').length > 0, 60 * SEC);
  const res = room(w, code).result || {};
  r.ok(res.reason === 'absence' && res.loser === 1 && res.by === 2, `فوز باسل بالغياب: ${JSON.stringify(res)}`);
  noDeny(r, w); noErr(r, w); w.dispose();
  // والمضيف كتبها متأخراً بعد باسل: تهيئته الثانية مرفوضة ولا تعيد الساعة
  {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w, { hostNoClock: true });
    await waitFor(w, () => typeof w.server.getAt(`rooms/${code}/clock/startedAt`) === 'number', 10 * SEC);
    const s0 = w.server.getAt(`rooms/${code}/clock/startedAt`);
    await w.run(3000);
    let ok = 'لم ترجع'; A.safe(() => A.om.initClock({ 1: 180, 2: 180 }, 1).then(() => { ok = 'قُبلت'; }, () => { ok = 'رُفضت'; }));
    await w.run(1500);
    r.ok(ok === 'رُفضت' && w.server.getAt(`rooms/${code}/clock/startedAt`) === s0, `تهيئة ثانية: ${ok} (البدء لم يتغيّر)`);
    w.dispose();
  }
  return r;
}

// ── #10: العودة ونقل الدور إلى العائد بلحظة واحدة (كلٌّ من نسخته) — لا ساعة موقوفة عالقة، بأي ترتيب وصلتا ──
export async function returnRacesTurnPass(verbose = false) {
  const r = suite('المراجعة #10: عودة الغائب وحركةٌ تنقل الدور إليه بلحظة واحدة — الساعة لا تبقى موقوفة، بأي ترتيب وصلتا الخادم'); r.verbose = verbose;
  for (const first of ['الحركة', 'العودة']) {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    const realRet = B.om._writeReturn.bind(B.om);
    B.om._writeReturn = () => null; A.om._writeReturn = () => null;   // نمسك العودة حتى لحظة الحركة
    B.drop({ offlineMs: 8 * SEC, serverDetectMs: 1500 });
    await waitFor(w, () => awayAt(w, code, 2) != null, 8000);
    await waitFor(w, () => w.server.getAt(`live/${code}/2`)?.t > awayAt(w, code, 2), 15 * SEC);
    await w.run(500);
    B.om._writeReturn = realRet;
    const move = () => A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 170, clock: true }));
    const ret = () => B.safe(() => { const p = B.om._writeReturn(2); p && p.catch(() => {}); });   // رفضها يعاد بعد 5 ثوانٍ (_once)
    if (first === 'الحركة') { move(); ret(); } else { ret(); move(); }
    await w.run(8 * SEC);   // إعادة المحاولة بعد 5 ثوانٍ
    const rm = room(w, code), c = rm.clock || {};
    r.ok(rm.away == null && c.pausedAt == null && c.currentPlayer === 2 && w.server.getAt(`log/${code}/0000`)?.key === 'h_0_0',
      `${first} أولاً: الغياب مُحي والساعة تعمل والدور لباسل (${JSON.stringify({ away: rm.away || null, paused: c.pausedAt ?? null, cp: c.currentPlayer })})`);
    noDeny(r, w, first + ' أولاً: ', d => /rooms\/[^/]+$|^\/$/.test(d.path)); noErr(r, w); w.dispose();
  }
  return r;
}

// ── #11: الحركة الأخيرة ونتيجة الغياب بلحظة — من سبق يحسم، وصاحب الحركة المرفوضة يرى النتيجة التي سبقتها لا فوزاً طبيعياً ──
// (3.6ب — قرار 3: كانت "أعلن النتيجة الآن" بعد نصف المهلة؛ صارت نتيجة الغياب عند انتهائها — السباق نفسه)
export async function finalRacesDeclare(verbose = false) {
  const r = suite('المراجعة #11: الحركة الأخيرة ونتيجة الغياب (انتهت مهلته) بلحظة — حُسمت بالسابقة، وصاحب الحركة المرفوضة يرى خسارته (لا فوزين)'); r.verbose = verbose;
  for (const first of ['الغياب', 'الحركة', 'الغياب وحركته بطيئة', 'الغياب والردود بطيئة']) {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    // أحمد متصل لكن نبضه لا يصل (علامة غيابه تُكتب) — ثم يلعب حركته الأخيرة لحظة يعلن باسل
    A.om._beat = () => {}; A.om._beatOkAt = 0;   // (لا نبض مؤكَّد حديث: لا يمحو علامته بنفسه)
    const realExpire = B.om._expireAbsent.bind(B.om); B.om._expireAbsent = () => null;   // نتيجة الغياب لحظة يختارها الفحص
    w.server.setAt(`live/${code}/1`, null); w.server.notify();
    await waitFor(w, () => awayAt(w, code, 1) != null, 10 * SEC);
    const at = awayAt(w, code, 1);
    await waitFor(w, () => clock.now >= at + 31 * SEC, 40 * SEC);
    w.fillLog(code); await w.run(200);
    let natural = 0;
    const final = () => { A.mods.state.gameFinished = true;
      A.safe(() => A.om.settleFinal(A.om.pushTurn({ key: '__final__', nextTurn: 1, final: { scores: { 1: 5, 2: 4 } } }), () => { natural++; })); };
    const declare = () => B.safe(() => realExpire(1));
    // "بلحظة": الثانية تُرسل قبل أن يصل مرسلَها خبرُ الأولى — بعد وصول الأولى الخادمَ بمللي ثانية
    // (البطيئة — إعادة المراجعة N3: كتابة أحمد تصل بعد 3.5 ثانية؛ كان حدّ 3 ثوانٍ ثابتاً فينتهي عنده طبيعياً)
    // (والردود البطيئة: كل ما يصل أحمد — الرفض ونتيجة باسل — بعد 3.5 ثانية؛ كان حدّ 3 ثوانٍ ينهيها عنده طبيعياً قبلها — C46)
    const slow = first.includes('بطيئة'), up0 = A.up, down0 = A.down;
    if (first === 'الغياب وحركته بطيئة') A.up = 3500;
    if (first === 'الغياب والردود بطيئة') A.down = 3500;
    if (first !== 'الحركة') { declare(); await w.run(B.up + 1); final(); } else { final(); await w.run(A.up + 1); declare(); }
    await w.run(slow ? 9 * SEC : 6 * SEC);
    A.up = up0; A.down = down0;
    const res = room(w, code).result || {};
    const eA = endsOf(A, 'end');
    if (first !== 'الحركة') {
      r.ok(res.reason === 'absence' && res.loser === 1, `${first} سبق: ${JSON.stringify(res)}`);
      r.ok(natural === 0 && eA.length === 1 && /انقطع اتصالك/.test(eA[0].title || ''), `أحمد يرى خسارته لا فوزاً طبيعياً ("${eA[0] && eA[0].title}"، طبيعية ${natural})`);
      r.ok(endsOf(B, 'end').length === 1 && /فزت/.test(endsOf(B, 'end')[0].title || ''), 'باسل يرى فوزه');
    } else {
      r.ok(res.reason === 'natural' && res.by === 1, `الحركة سبقت: ${JSON.stringify(res)}`);
      r.ok(natural === 1 && !eA.length, `أحمد: النهاية الطبيعية (${natural})`);
    }
    noErr(r, w); w.dispose();
  }
  return r;
}

// ── #12: حركتان متتاليتان والأولى اصطدم رقمها (تخطٍّ من غيري بلحظتها) — تصلان بترتيبهما ──
export async function movesKeepOrder(verbose = false) {
  const r = suite('المراجعة #12: حركتان متتاليتان والأولى اصطدم رقمها بحركة غيري — تصلان السجل بترتيبهما (لا دور معكوس)'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  B.safe(() => B.om.pushTurn({ key: 'v_9_9', nextTurn: 1 }));       // يأخذ الرقم 0000 قبل أن يراه أحمد
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 1 }));       // يصطدم فيُعاد برقم تالٍ
  A.safe(() => A.om.pushTurn({ key: 'h_0_1', nextTurn: 2 }));
  await w.run(4000);
  const mv = w.server.getAt(`log/${code}`) || {};
  const mine = Object.keys(mv).sort().filter(k => mv[k].by === 1).map(k => mv[k].key);
  r.ok(mine.join(',') === 'h_0_0,h_0_1' && Object.keys(mv).length === 3, `حركات أحمد بالترتيب: ${mine.join(',')} (${Object.keys(mv).length} في السجل)`);
  noErr(r, w); w.dispose();
  return r;
}

// ── #13: الجماعي — كاتب الخروج سقط قبل نقل الدور: الدور عالق على مقعد خرج — ينقله أصغر حاضر ──
export async function multiStuckTurn(verbose = false) {
  const r = suite('المراجعة #13 (الجماعي): خرج صاحب الدور ("انقطع") وسقط كاتب خروجه قبل نقل الدور — أصغر حاضر ينقله والساعة تعمل'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, C, code } = await multiMatch(w);
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 3, bankLeft: 175, clock: true }));   // الدور لكريم
  await w.run(1500);
  // من يكتب خروج كريم لا ينقل الدور (سقط بين الكتابتين)
  for (const X of [A, B]) X.om._expireAbsentMulti = async function (s) { return !!(await this._markOutAttempt((uid, p) => p.num === Number(s), 'dropped', {}))?.ok; };
  C.closeTab();
  await waitFor(w, () => w.server.getAt(`rooms/${code}/players/${C.uid}/active`) === false, 40 * SEC);
  const outAt = w.server.getAt(`rooms/${code}/players/${C.uid}/outAt`);
  r.ok(w.server.getAt(`rooms/${code}/clock/currentPlayer`) === 3, 'بعد خروجه مباشرة: الدور عند الخادم ما زال على مقعده');
  await waitFor(w, () => w.server.getAt(`rooms/${code}/clock/currentPlayer`) !== 3, 15 * SEC);
  const c = w.server.getAt(`rooms/${code}/clock`) || {};
  r.ok(c.currentPlayer === 1 && c.pausedAt == null && c.turnStartAt > outAt, `نُقل الدور لأحمد والساعة تعمل بعد ${Math.round((c.turnStartAt - outAt) / 1000)} ثانية`);
  const skips = Object.values(w.server.getAt(`log/${code}`) || {}).filter(m => m.key === '__skip__').length;
  r.ok(skips === 1, `نقلٌ واحد (${skips})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── #14: انقطعا معاً وعاد أحدهما أسرع بست ثوانٍ — لا يكتب غياب الآخر وهو ما زال يعيد الاتصال ──
export async function bothDropStaggered(verbose = false) {
  const r = suite('المراجعة #14: انقطع الاثنان معاً، وعاد باسل بعد أحمد بست ثوانٍ — لا علامة غياب ولا خصم لأحد'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  A.drop({ offlineMs: 20 * SEC, serverDetectMs: 1500 });
  B.drop({ offlineMs: 26 * SEC, serverDetectMs: 1500 });
  await w.run(45 * SEC);
  const rm = room(w, code), bud = rm.clock?.budget || {};
  r.ok(rm.away == null && bud[1] === 90000 && bud[2] === 90000 && rm.status === 'playing', `لا غياب ولا خصم (${JSON.stringify({ away: rm.away || null, bud })})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── #1 (تكملة): عاد لحظة وأحمد بلا شبكة (لم يرَ عودته فلم يمحُ علامته)، ثم غاب ثانيةً بصمت — أحمد حين يعود يجد علامة قديمة
// ونبضاً أحدث منها: يمحوها ويكتب جديدة (وإلا تُرفض كل نتيجة لها فلا تنتهي المباراة أبداً) ──
export async function staleMarkRewritten(verbose = false) {
  const r = suite('المراجعة #1: علامة غياب قديمة ونبضٌ أحدث منها (عاد لحظةً وخصمه بلا شبكة) ثم غاب بصمت — تُمحى وتُكتب جديدة، ثم فوز بالغياب'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  B.om._writeReturn = () => null;                                   // عودته لا تُكتب من صفحته
  B.drop({ offlineMs: 7 * SEC, serverDetectMs: 1500 });
  await waitFor(w, () => awayAt(w, code, 2) != null, 8000);
  const at1 = awayAt(w, code, 2);
  A.drop({ offlineMs: 16 * SEC, serverDetectMs: 200 * SEC });      // أحمد بلا شبكة طوال عودة باسل القصيرة
  await waitFor(w, () => w.server.getAt(`live/${code}/2`)?.t > at1, 10 * SEC);
  await w.run(1500);
  B.drop({ offlineMs: 90 * SEC, serverDetectMs: 200 * SEC });      // وغاب ثانيةً بصمت (نبضه الأحدث من العلامة باقٍ)
  await waitFor(w, () => { const a = awayAt(w, code, 2); return a != null && a > at1; }, 40 * SEC);
  const at2 = awayAt(w, code, 2);
  r.ok(at2 > at1 && w.server.getAt(`rooms/${code}/clock/budget/2`) < 90000, `العلامة القديمة مُحيت بخصمها وكُتبت جديدة (الرصيد ${w.server.getAt(`rooms/${code}/clock/budget/2`)})`);
  await waitFor(w, () => endsOf(A, 'end').length > 0, 45 * SEC);
  const res = room(w, code).result || {};
  r.ok(res.reason === 'absence' && res.loser === 2 && res.at >= at2 + 20000, `فوز بالغياب من العلامة الجديدة: ${JSON.stringify(res)}`);
  noDeny(r, w, '', d => /rooms\/[^/]+$|^\/?$/.test(d.path)); noErr(r, w); w.dispose();
  return r;
}

// ── #12 (تكملة، الجماعي): حركة معلّقة بلا شبكة ثم الأخيرة ثم "منتهية" — "منتهية" بعد الأخيرة، لا قبلها (كانت تُرفض الأخيرة) ──
export async function multiFinishAfterPending(verbose = false) {
  const r = suite('المراجعة #12 (الجماعي): حركتان معلّقتان بلا شبكة (والأخيرة منهما) ثم "منتهية" — تصل الحركتان أولاً ولا رفض'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, C, code } = await multiMatch(w);
  A.drop({ offlineMs: 4 * SEC, serverDetectMs: 200 * SEC });
  await w.run(300);
  A.safe(() => A.om.pushMultiMove('h_0_0', 1, Date.now()));
  A.safe(() => A.om.pushMultiMove('__final__', 2, Date.now()));
  A.mods.state.gameFinished = true; A.safe(() => A.om.markMultiFinished());
  await w.run(8 * SEC);
  const mv = w.server.getAt(`log/${code}`) || {};
  const keys = Object.keys(mv).sort().map(k => mv[k].key);
  r.ok(keys.join(',') === 'h_0_0,__final__' && room(w, code).status === 'finished', `السجل: ${keys.join(',')}، الحالة ${room(w, code).status}`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── إعادة المراجعة N4–N7 ──
export async function rereviewClient(verbose = false) {
  const r = suite('إعادة المراجعة: عدّاد الحركات لا ينحرف بعد مغادرة، والنفاد الجماعي ينقل الدور قبل الخروج، والمستعاد الخارج يعود خارجاً، والساعة الناقصة تُكمَّل'); r.verbose = verbose;
  // N4: حركة معلّقة بلا شبكة ثم مغادرة ثم عودة الشبكة — العدّاد صفر (لا سالب يُلغي الترتيب في المباراة التالية)
  {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    A.drop({ offlineMs: 5 * SEC, serverDetectMs: 200 * SEC });
    await w.run(300);
    A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2 }));
    A.safe(() => A.om.leaveRoom({ announce: false }));
    await w.run(9 * SEC);
    r.ok(A.om._turnPending === 0, `N4: العدّاد بعد المغادرة وحسم الحركة المعلّقة: ${A.om._turnPending}`);
    w.dispose();
  }
  // R4: كتابة نتيجة معلّقة بلا شبكة من مباراة سابقة تُحسم بعد بدء مباراة جديدة — عدّاد النتائج المعلّقة لا يصير سالباً
  {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    A.drop({ offlineMs: 5 * SEC, serverDetectMs: 200 * SEC });
    await w.run(300);
    A.safe(() => A.om.writeMatchResult({ reason: 'resign', loser: 1, winner: 2 }));
    A.safe(() => { A.om.stopMatchLive({ remove: false }); A.om.startMatchLive(code, 1); });   // مباراة جديدة (العدّاد من صفر)
    await w.run(8 * SEC);
    r.ok(A.om._resultPending === 0, `R4: عدّاد النتائج المعلّقة بعد حسم كتابة المباراة السابقة: ${A.om._resultPending}`);
    w.dispose();
  }
  // N5: نفد بنك كريم وحركته السابقة معلّقة — التخطّي (مع الساعة) يصل قبل خروجه، بلا رفض
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, code } = await multiMatch(w);
    A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 3, bankLeft: 175, clock: true }));
    await w.run(1500);
    C.drop({ offlineMs: 4 * SEC, serverDetectMs: 200 * SEC });
    await w.run(300);
    C.safe(() => C.om.pushTurn({ key: 'v_0_0', nextTurn: 3 }));     // حركة (مربع — يبقى الدور له) معلّقة بلا شبكة
    C.safe(() => C.mods.og.noteMyExitPending('time', C.om.timeOutSelfMulti(1)));
    await w.run(8 * SEC);
    const mv = Object.values(w.server.getAt(`log/${code}`) || {}).map(m => `${m.key}:${m.by}`);
    const seatC = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {};
    const c = w.server.getAt(`rooms/${code}/clock`) || {};
    r.ok(mv.includes('__skip__:3') && seatC.active === false && seatC.outReason === 'time' && c.currentPlayer === 1 && c.banks?.[3] === 0,
      `N5: التخطّي وصل ثم الخروج (${mv.join(' ')}؛ ${seatC.outReason}؛ الدور ${c.currentPlayer}، بنك كريم ${c.banks?.[3]})`);
    noDeny(r, w, 'N5: '); noErr(r, w); w.dispose();
  }
  // N6: خرج كريم ("نفد وقته") ثم مُحي مقعده — يستعيده خارجاً كما كان، لا نشطاً
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, code } = await multiMatch(w);
    C.safe(() => C.om.markSelfInactive());
    await w.run(1500);
    w.server.setAt(`rooms/${code}/players/${C.uid}`, null); w.server.notify();
    await w.run(3000);
    const seatC = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {};
    r.ok(seatC.num === 3 && seatC.active === false && seatC.outReason === 'time', `N6: مقعد كريم استُعيد خارجاً (${JSON.stringify(seatC)})`);
    w.server.denied = w.server.denied.filter(d => !(d.who === 'كريم' && String(d.path).startsWith('live/')));
    noDeny(r, w, 'N6: '); noErr(r, w); w.dispose();
  }
  // N7: ضاعت تهيئة المضيف وحدها ولعب حركته (ساعة بلا بدء) — المنضمّ يكتب البدء والرصيد فقط، والدور والبنوك كما هي
  {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w, { hostNoClock: true });
    A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 171, clock: true }));
    await waitFor(w, () => typeof w.server.getAt(`rooms/${code}/clock/startedAt`) === 'number', 10 * SEC);
    const c = w.server.getAt(`rooms/${code}/clock`) || {};
    r.ok(typeof c.startedAt === 'number' && c.currentPlayer === 2 && c.banks?.[1] === 171 && c.budget?.[1] === 90000 && c.budget?.[2] === 90000,
      `N7: البدء والرصيد كُتبا والدور والبنك كما هما (${JSON.stringify({ cp: c.currentPlayer, banks: c.banks, budget: c.budget })})`);
    noDeny(r, w, 'N7: '); noErr(r, w); w.dispose();
  }
  return r;
}

export const REVIEW36_ALL = (v) => [() => rereviewClient(v), () => staleMarkRewritten(v), () => multiFinishAfterPending(v), () => returnWriteLost(v), () => returnClockSkew(v), () => hostNeverLaunches(v), () => returnRacesTurnPass(v),
  () => finalRacesDeclare(v), () => movesKeepOrder(v), () => multiStuckTurn(v), () => bothDropStaggered(v)];
