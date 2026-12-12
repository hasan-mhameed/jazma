// دفعة الثغرات (2026-12-02): عمر الغرفة يتجدّد عند بدء المباراة وكل 30 دقيقة أثناءها، و1.16 (الجماعية "منتهية" عند
// نهايتها)، ورسالة صحيحة إن اختفت غرفة مباراة جارية — بالكود الحقيقي (firebase.js + onlineGame.js) فوق القواعد المنشورة
import { World, clock, isRoomCodeShape } from './harness.mjs';

const MIN = 60 * 1000;
const waitFor = async (w, cond, ms = 40000) => { for (let t = 0; t < ms && !cond(); t += 100) await w.run(100); return cond(); };
function suite(title) {
  const r = { title, pass: 0, fail: 0, known: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } if (r.verbose) console.log((cond ? '  ✅ ' : '  ❌ ') + msg); };
  return r;
}
const noErr = (r, w) => r.ok(w.errors.length === 0, 'بلا أخطاء JS' + (w.errors[0] ? ': ' + w.errors[0].slice(0, 150) : ''));
const denied = (w, filter = () => true) => w.server.denied.filter(filter);
const age = (w, code) => w.server.getAt(`roomAge/${code}`) || {};
const ageBound = (w, code) => { const a = age(w, code); return typeof a.k === 'string' && typeof a.t === 'number'
  && w.server.getAt('ageList/' + a.k) === a.t && w.server.getAt('ageCode/' + a.k) === code; };
const pairGone = (w, k) => w.server.getAt('ageList/' + k) === null && w.server.getAt('ageCode/' + k) === null;
const MIDGAME = /انقطعت المباراة — أُغلقت الغرفة قبل نهايتها، ولم تُحسب/;

async function codeRoom(w, host, max) {
  host.createCodeRoom(max); await w.run(400);
  const code = host.codeShown();
  if (!isRoomCodeShape(code)) throw new Error('لم يُنشأ كود: ' + code);
  return code;
}
// منظّف من لاعب آخر يفتح اللعبة (لا ننتظره: يكمل مع تقدّم الساعة)
async function cleanupBy(w, c) { c.safe(() => c.mods.fb.cleanupOldRooms()); await w.run(3000); }

// ── 1) الثنائي بالكود: انتظار 50 دقيقة ثم مباراة — العمر يتجدّد عند البدء وكل 30 دقيقة، فالتنظيف لا يمسحها وهم يلعبون ──
export async function duoAgeRenewal(verbose = false) {
  const r = suite('دفعة الثغرات: غرفة ثنائية انتظرت 50 دقيقة — عمرها يتجدّد عند البدء (تذكرة جديدة والقديمة تُمحى) وكل 30 دقيقة، والتنظيف لا يمسحها أثناء اللعب'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
  A.createDuoRoom(); await w.run(1200);
  const code = A.om.roomCode, k0 = age(w, code).k, t0 = age(w, code).t;
  r.ok(isRoomCodeShape(code) && ageBound(w, code), `غرفة بعمرها وتذكرتها (${code})`);
  await w.run(50 * MIN);
  B.joinCode(code);
  r.ok(await waitFor(w, () => A.matches.length && B.matches.length, 8000), 'بدأت المباراة بعد 50 دقيقة انتظار');
  await w.run(2000);
  const a1 = age(w, code);
  r.ok(a1.k !== k0 && ageBound(w, code) && a1.t > t0 + 49 * MIN && Math.abs(a1.t - clock.now) < 10_000, `العمر تجدّد عند البدء (${Math.round((a1.t - t0) / MIN)} دقيقة بعد الإنشاء)`);
  r.ok(pairGone(w, k0), 'والتذكرة القديمة مُحيت في الكتابة نفسها (لا بقايا للتنظيف)');
  await w.run(15 * MIN);                          // 65 دقيقة بعد الإنشاء
  await cleanupBy(w, C);
  r.ok(w.server.getAt(`rooms/${code}/status`) === 'playing' && ageBound(w, code), 'بعد 65 دقيقة من الإنشاء والتنظيف يعمل: الغرفة باقية (كانت تُمسح وهم يلعبون)');
  await w.run(16 * MIN);                          // 31 دقيقة بعد البدء
  const a2 = age(w, code);
  r.ok(a2.k !== a1.k && pairGone(w, a1.k) && ageBound(w, code) && a2.t > a1.t + 29 * MIN, 'وتجدّد بعد 30 دقيقة من اللعب');
  await w.run(45 * MIN); await cleanupBy(w, C);   // مباراة طويلة جداً (نادرة): ما زالت تتجدّد
  r.ok(w.server.getAt(`rooms/${code}/status`) === 'playing' && age(w, code).t > a2.t, 'مباراة فوق الساعة والنصف ما زالت باقية ومتجدّدة');
  r.ok(!B.ends.length && !A.ends.length && !MIDGAME.test(A.toasts() + B.toasts()), 'لا نهاية ولا رسالة اختفاء');
  r.ok(denied(w).length === 0, 'لا رفض من القواعد' + (w.server.denied[0] ? `: ${w.server.denied[0].op} ${w.server.denied[0].path}` : ''));
  // بعد المغادرة يتوقف التجديد (لا كتابات على غرفة تُركت)
  A.withdraw(); await w.run(3000);
  r.ok(A.om._ageTimer == null, 'المغادرة توقف مؤقّت التجديد فوراً (لا ينتظر دورته التالية)');
  const a3 = age(w, code).k;
  await w.run(35 * MIN);
  r.ok(A.om._ageTimer == null && (age(w, code).k === a3 || age(w, code).k === undefined), 'بعد المغادرة لا تجديد');
  noErr(r, w); w.dispose();
  // المراجعة L1: النهاية الطبيعية توقف التجديد (المنشئ على شاشة النتيجة لا يُبقي غرفة منتهية حيّة)
  {
    const w2 = new World(); w2.quiet = true;
    const A2 = await w2.client('أحمد'), B2 = await w2.client('باسل');
    A2.createDuoRoom(); await w2.run(1200);
    B2.joinCode(A2.om.roomCode);
    await waitFor(w2, () => A2.matches.length && B2.matches.length, 8000); await w2.run(2000);
    const running = A2.om._ageTimer != null;
    B2.safe(() => B2.om.pushMove('__final__', 999)); B2.mods.state.gameFinished = true; await w2.run(2000);
    r.ok(running && A2.om._ageTimer == null && A2.ends.length === 1, `النهاية الطبيعية أوقفت تجديد المنشئ (كان يعمل ${running}، بعدها ${A2.om._ageTimer != null})`);
    noErr(r, w2); w2.dispose();
  }
  return r;
}

// ── 2) الجماعي بالكود: لوبي 50 دقيقة ثم بدء — المضيف يجدّد؛ ومضيف ورث التاج يجدّد بلا تذكرة قديمة (يمحوها التنظيف وحدها) ──
export async function multiAgeRenewal(verbose = false) {
  const r = suite('دفعة الثغرات: غرفة جماعية انتظرت في اللوبي 50 دقيقة — المضيف يجدّد عمرها عند البدء؛ ومن ورث التاج يجدّد والتذكرة القديمة يمحوها التنظيف وحدها'); r.verbose = verbose;
  // (أ) المنشئ مضيف
  {
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد'), B = await w.client('باسل'), D = await w.client('داني');
    const code = await codeRoom(w, A, 3);
    const k0 = age(w, code).k;
    B.joinCode(code); await w.run(800);
    await w.run(50 * MIN);
    A.startCode();
    r.ok(await waitFor(w, () => A.matches.length && B.matches.length, 8000), '(أ) بدأت بعد 50 دقيقة في اللوبي');
    await w.run(2000);
    r.ok(age(w, code).k !== k0 && ageBound(w, code) && pairGone(w, k0), '(أ) المضيف جدّد العمر ومحا التذكرة القديمة');
    await w.run(15 * MIN); await cleanupBy(w, D);
    r.ok(w.server.getAt(`rooms/${code}/status`) === 'playing', '(أ) بعد 65 دقيقة من الإنشاء: الغرفة باقية');
    r.ok(denied(w).length === 0, '(أ) لا رفض' + (w.server.denied[0] ? `: ${w.server.denied[0].op} ${w.server.denied[0].path}` : ''));
    noErr(r, w); w.dispose();
  }
  // (ب) المنشئ غادر اللوبي فورث التاج غيره: يجدّد بتذكرة جديدة (لا يعرف القديمة)، والتنظيف بعد ساعتها يمحوها وحدها
  {
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم'), D = await w.client('داني');
    const code = await codeRoom(w, A, 3);
    const k0 = age(w, code).k;
    B.joinCode(code); await w.run(600); C.joinCode(code); await w.run(800);
    A.leaveCode(); await w.run(2000);
    await w.run(50 * MIN);
    r.ok(B.startBtnVisible(), '(ب) التاج انتقل لباسل');
    B.startCode();
    r.ok(await waitFor(w, () => B.matches.length && C.matches.length, 8000), '(ب) بدأت بلاعبَين');
    await w.run(2000);
    const k1 = age(w, code).k;
    r.ok(k1 !== k0 && ageBound(w, code), '(ب) المضيف الجديد جدّد العمر');
    r.ok(!pairGone(w, k0), '(ب) والتذكرة القديمة باقية (لا يعرفها)');
    await w.run(15 * MIN); await cleanupBy(w, D);
    r.ok(w.server.getAt(`rooms/${code}/status`) === 'playing' && ageBound(w, code) && age(w, code).k === k1,
      `(ب) التنظيف بعد ساعتها لم يمسّ الغرفة ولا عمرها الجديد (${w.server.getAt(`rooms/${code}/status`)}، مربوط ${ageBound(w, code)}، ${age(w, code).k === k1})`);
    r.ok(pairGone(w, k0), '(ب) ومحا التذكرة القديمة وحدها');
    const other = denied(w, d => !String(d.path).startsWith('rooms/' + code) && d.path !== '');
    r.ok(other.length === 0 && w.server.denied.length <= 1, `(ب) لا رفض إلا محاولة واحدة متوقّعة (مسح الغرفة مع التذكرة القديمة): ${w.server.denied.map(d => d.op + ' ' + d.path).join(' | ')}`);
    noErr(r, w); w.dispose();
  }
  return r;
}

// ── 2ب) المراجعة M1: بحث جماعي عشوائي — المنتظر 50 دقيقة يغلق صفحته قبل البدء فيبدأ الباقون بلا مقعد 1 (hostNum لا يُكتب في
// البحث العشوائي) — أصغر مقعد نشط يجدّد، والتنظيف لا يمسحها أثناء المباراة؛ ويتولّى غيره إن خرج ──
export async function multiSearchRenewal(verbose = false) {
  const r = suite('المراجعة M1: بحث جماعي — المنتظر 50 دقيقة أغلق صفحته وبدأ الباقون: أصغر مقعد نشط يجدّد العمر، وينتقل التجديد إن خرج'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم'), D = await w.client('داني'), E = await w.client('إياد');
  await A.startSearch(4); await w.run(3000);
  const code = A.om.roomCode;
  await w.run(50 * MIN);
  await B.startSearch(4); await w.run(2000);
  const k0 = age(w, code).k;
  await C.startSearch(4); await w.run(2000);
  A.closeTab(); await w.run(2000);                // مقعد 1 يُزال بالانقطاع (hostNum لا يُكتب في البحث العشوائي)
  await D.startSearch(4); await w.run(2000);
  const iv = clock.setInterval(() => { for (const c of [B, C, D]) if (c.approvalVisible() && !c._acc) { c._acc = 1; c.accept(); } }, 200);
  const started = await waitFor(w, () => B.matches.length && C.matches.length && D.matches.length, 90000);
  clock.clearInterval(iv);
  await w.run(3000);
  const k1 = age(w, code).k;
  r.ok(started && w.server.getAt(`rooms/${code}/players/${A.uid}`) == null, 'بدأت بالثلاثة بلا المنتظر الأول (أغلق صفحته)');
  r.ok(k1 !== k0 && ageBound(w, code), 'العمر تجدّد عند البدء (أصغر مقعد نشط)');
  await w.run(14 * MIN); await cleanupBy(w, E);
  r.ok(w.server.getAt(`rooms/${code}/status`) === 'playing', 'بعد 14 دقيقة لعب (65 من الإنشاء) والتنظيف يعمل: باقية');
  // من يجدّد خرج (انسحب): التالي يتولّى عند الموعد التالي
  const lowest = [B, C, D].sort((x, y) => x.om.playerNum - y.om.playerNum)[0];
  lowest.withdraw(); await w.run(5000);
  const k2 = age(w, code).k;
  await w.run(31 * MIN);
  r.ok(age(w, code).k !== k2 && ageBound(w, code) && w.server.getAt(`rooms/${code}/status`) === 'playing', 'خرج من كان يجدّد: تولّى التالي بعد 30 دقيقة');
  const other = denied(w, d => !String(d.path).startsWith('rooms/' + code) && !String(d.path).startsWith('ageList/'));
  r.ok(other.length === 0, 'لا رفض غير متوقّع' + (other[0] ? `: ${other[0].op} ${other[0].path}` : ''));
  noErr(r, w); w.dispose();
  return r;
}

// ── 3) 1.16: الجماعية "منتهية" عند نهايتها (طبيعية أو آخر الباقين)، والمشاهدة بكودها تُرفض ──
export async function multiFinishedMark(verbose = false) {
  const r = suite('1.16: نهاية المباراة الجماعية تعلّم غرفتها "منتهية" (طبيعية وآخر الباقين) — المشاهدة بكودها تقول "انتهت هذه المباراة!"، ولا عقدة فوق غرفة مُسحت'); r.verbose = verbose;
  const match3 = async (w) => {
    const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
    const code = await codeRoom(w, A, 3);
    B.joinCode(code); await w.run(600); C.joinCode(code); await w.run(800);
    A.startCode();
    const ok = await waitFor(w, () => A.matches.length && B.matches.length && C.matches.length, 8000);
    await w.run(3000);
    return { A, B, C, code, ok };
  };
  // لا انتظار مباشر: الطلب يمرّ بساعة المحاكي — نشغّلها حتى يُحسم
  const spectate = async (w, D, code) => {
    let out = null;
    D.om.joinAsSpectator(code).then(() => { out = 'دخل'; }, (e) => { out = String(e && e.message || e); });
    await waitFor(w, () => out !== null, 5000);
    return out;
  };
  // (أ) نهاية طبيعية: آخر حركة عند صاحبها (المحرّك الحقيقي يعلّمها بعد إرسالها) وعند الباقين
  {
    const w = new World(); w.quiet = true;
    const { A, code, ok } = await match3(w);
    r.ok(ok && w.server.getAt(`rooms/${code}/status`) === 'playing', '(أ) بدأت');
    // مشاهد أثناء اللعب: لا يعلّم الغرفة ولا يجدّد عمرها (لا كتابة منه أصلاً)
    const E = await w.client('إياد');
    const inE = await spectate(w, E, code);
    const k0 = age(w, code).k, n0 = w.server.denied.length;
    let em = null, er = null;
    E.safe(async () => { em = await E.om.markMultiFinished(); }); E.safe(async () => { er = await E.om._renewRoomAge(code); });
    await w.run(2000);
    r.ok(inE === 'دخل' && em === false && er === false && w.server.getAt(`rooms/${code}/status`) === 'playing' && age(w, code).k === k0 && w.server.denied.length === n0,
      `(أ) المشاهد لا يكتب: دخل ${inE}، تعليم ${em}، تجديد ${er}، الحالة ${w.server.getAt(`rooms/${code}/status`)}، رفض ${w.server.denied.length - n0}`);
    A.safe(() => A.om.pushMultiMove('__final__', 2, Date.now()));
    A.mods.state.gameFinished = true; A.safe(() => A.om.markMultiFinished());   // كـboardRenderer الحقيقي عند صاحب الحركة
    await w.run(2000);
    r.ok(w.server.getAt(`rooms/${code}/status`) === 'finished', `(أ) الغرفة "منتهية" (${w.server.getAt(`rooms/${code}/status`)})`);
    const D = await w.client('داني');
    const msg = await spectate(w, D, code);
    r.ok(/انتهت هذه المباراة/.test(msg), `(أ) المشاهدة بالكود: "${msg}"`);
    r.ok(denied(w).length === 0, '(أ) لا رفض' + (w.server.denied[0] ? `: ${w.server.denied[0].op} ${w.server.denied[0].path}` : ''));
    noErr(r, w); w.dispose();
  }
  // (ب) آخر الباقين: انسحب الاثنان فبقي أحمد — نافذته وغرفته "منتهية"
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, code, ok } = await match3(w);
    r.ok(ok, '(ب) بدأت');
    B.withdraw(); await w.run(3000); C.withdraw(); await w.run(5000);
    r.ok(A.ends.length === 1 && w.server.getAt(`rooms/${code}/status`) === 'finished', `(ب) فاز آخر الباقين والغرفة "منتهية" (${w.server.getAt(`rooms/${code}/status`)})`);
    r.ok(A.om._ageTimer == null, '(ب) ولا تجديد لعمرها بعد النهاية');
    noErr(r, w); w.dispose();
  }
  // (ب2) نفسه وتعليم الغرفة لا يعمل (معطّل هنا): نافذة النهاية وحدها توقف التجديد — كل طبقة توقفه بنفسها
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, ok } = await match3(w);
    A.om.markMultiFinished = async () => false;
    B.withdraw(); await w.run(3000); C.withdraw(); await w.run(5000);
    r.ok(ok && A.ends.length === 1 && A.om._ageTimer == null, `(ب2) نهاية آخر الباقين توقف التجديد بنفسها (نهاية ${A.ends.length}، مؤقّت ${A.om._ageTimer != null})`);
    noErr(r, w); w.dispose();
  }
  // (ج) غرفة مُسحت قبل أن يصلها التعليم: لا تُنشأ عقدة "status" وحدها
  {
    const w = new World(); w.quiet = true;
    const { A, code, ok } = await match3(w);
    w.server.setAt('rooms/' + code, null); w.server.notify(); await w.run(500);
    let res = null; A.safe(async () => { res = await A.om.markMultiFinished(); }); await w.run(1500);
    // (نبضٌ في الطريق لحظة المسح يُرفض بلا أثر — لا يُنشئ عقدة؛ النبض يتوقف حين تصل الصفحةَ لقطةُ المسح)
    r.ok(ok && res === false && w.server.getAt('rooms/' + code) === null && denied(w, d => !String(d.path).startsWith('live/')).length === 0,
      `(ج) لا عقدة فوق غرفة مُسحت ولا محاولة كتابة (${JSON.stringify(w.server.getAt('rooms/' + code))}، رفض ${denied(w).map(d => d.op + ' ' + d.path).join(' | ')})`);
    w.dispose();
  }
  return r;
}

// ── 4) غرفة مباراة جارية اختفت: "انقطعت المباراة" لا "غادر الخصم قبل أن تبدأ" (ثنائي وجماعي) ──
export async function midgameRoomGone(verbose = false) {
  const r = suite('دفعة الثغرات: غرفة مباراة جارية اختفت (بعد حركة) — الطرفان يريان "انقطعت المباراة"، بلا نتيجة لأحد؛ والجماعية مثلها'); r.verbose = verbose;
  {
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد'), B = await w.client('باسل');
    A.createDuoRoom(); await w.run(1200);
    const code = A.om.roomCode;
    B.joinCode(code);
    r.ok(await waitFor(w, () => A.matches.length && B.matches.length, 8000), 'بدأت الثنائية');
    await w.run(2000);
    A.safe(() => A.om.pushMove('0,0-0,1', 1)); await w.run(1500);
    A.om.stopAgeRenewal = () => {};   // إيقاف الواجهة معطّل: طبقة Firebase وحدها توقف التجديد حين تختفي الغرفة
    w.server.setAt('rooms/' + code, null); w.server.notify(); await w.run(3000);
    r.ok(MIDGAME.test(A.toasts()) && MIDGAME.test(B.toasts()), `الطرفان: "انقطعت المباراة" (أحمد: ${A.toasts().slice(-300)}، باسل: ${/انقطعت/.test(B.toasts())})`);
    r.ok(!/قبل أن تبدأ/.test(A.toasts() + B.toasts()) && !A.ends.length && !B.ends.length, 'لا "قبل أن تبدأ" ولا نتيجة');
    r.ok(A.om._ageTimer == null, 'ولا تجديد لعمر غرفة اختفت');
    noErr(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
    const code = await codeRoom(w, A, 3);
    B.joinCode(code); await w.run(600); C.joinCode(code); await w.run(800);
    A.startCode();
    r.ok(await waitFor(w, () => A.matches.length && B.matches.length && C.matches.length, 8000), 'بدأت الجماعية');
    await w.run(3000);
    w.server.setAt('rooms/' + code, null); w.server.notify(); await w.run(3000);
    r.ok([A, B, C].every(c => MIDGAME.test(c.toasts()) && c.mods.state.gameFinished === true), 'الجماعية: الثلاثة يرون "انقطعت المباراة" والمباراة عندهم مغلقة');
    r.ok(![A, B, C].some(c => /انقطع اتصال الخصم/.test(c.toasts())), 'لا "انقطع اتصال الخصم" (لا أحد انقطع)');
    r.ok([A, B, C].every(c => c.om._ageTimer == null), 'ولا تجديد لعمر غرفة اختفت');
    noErr(r, w); w.dispose();
  }
  return r;
}

export const GAPS_ALL = (verbose) => [() => duoAgeRenewal(verbose), () => multiAgeRenewal(verbose), () => multiSearchRenewal(verbose), () => multiFinishedMark(verbose), () => midgameRoomGone(verbose)];
