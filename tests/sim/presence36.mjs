// 3.6أ — الحضور في المباراة الثنائية بالكود الحقيقي (firebase.js + onlineGame.js) فوق القواعد المنشورة:
// النبض، والغياب ومهلة العودة (30 ثانية)، و"أعلن النتيجة الآن" بعد نصفها، ورصيد الغياب (90 ثانية)، والساعة الموقوفة،
// وسجل الحركات الكامل، والنتيجة الواحدة التي تتحقق القواعد من سببها (غياب، إعلان، نفاد وقت، انسحاب، نهاية طبيعية).
import { World, clock } from './harness.mjs';

const SEC = 1000;
const waitFor = async (w, cond, ms = 40000) => { for (let t = 0; t < ms && !cond(); t += 100) await w.run(100); return cond(); };
function suite(title) {
  const r = { title, pass: 0, fail: 0, known: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } if (r.verbose) console.log((cond ? '  ✅ ' : '  ❌ ') + msg); };
  return r;
}
const noErr = (r, w) => r.ok(w.errors.length === 0, 'بلا أخطاء JS' + (w.errors[0] ? ': ' + w.errors[0].slice(0, 150) : ''));
const noDeny = (r, w, label = '') => r.ok(w.server.denied.length === 0,
  `${label}لا رفض من القواعد` + (w.server.denied[0] ? `: ${w.server.denied[0].who} ${w.server.denied[0].op} ${w.server.denied[0].path}` : ''));
const endsOf = (c, kind) => c.ends.filter(e => e.kind === kind);
const room = (w, code) => w.server.getAt(`rooms/${code}`) || {};

// مباراة ثنائية بالكود: أحمد (1) ينشئ وباسل (2) ينضم، ثم 12 ثانية — تجاوزنا أول 9 ثوانٍ من البدء (حضور)
async function duoMatch(w) {
  const A = await w.client('أحمد'), B = await w.client('باسل');
  A.createDuoRoom(); await w.run(1200);
  const code = A.om.roomCode;
  B.joinCode(code);
  await waitFor(w, () => A.matches.length && B.matches.length, 8000);
  await w.run(12 * SEC);
  return { A, B, code };
}
// متى كُتبت علامة غياب المقعد s (أو null)
const awayAt = (w, code, s) => { const v = w.server.getAt(`rooms/${code}/away/${s}`); return typeof v === 'number' ? v : null; };

// ── 1) الخصم يغلق تبويبه: شريط "بانتظار عودته" طوال المهلة، ثم فوز بالغياب (نتيجة واحدة يتحقق منها الخادم) ──
export async function duoCloseTabAbsence(verbose = false) {
  const r = suite('3.6أ: الخصم يغلق تبويبه — "بانتظار عودته" 30 ثانية، ثم فوز بالغياب بنتيجة واحدة وعمر غرفة متجدّد'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  r.ok(w.server.getAt(`live/${code}/1`)?.t > 0 && w.server.getAt(`live/${code}/2`)?.t > 0, 'الطرفان ينبضان في live/<الكود>');
  r.ok(w.server.getAt(`rooms/${code}/clock/startedAt`) > 0 && w.server.getAt(`rooms/${code}/clock/budget/2`) === 90000, 'بدء المباراة ورصيد الغياب في الساعة');
  B.closeTab();
  await waitFor(w, () => awayAt(w, code, 2) != null, 8000);
  const at = awayAt(w, code, 2);
  r.ok(at != null && w.server.getAt(`live/${code}/2`) == null, `غياب باسل كُتب بعد محو نبضه (${at ? 'نعم' : 'لا'})`);
  await w.run(1500);
  const b1 = A.mods.og.awayBannerState();
  r.ok(b1 && /باسل انقطع — بانتظار عودته 0:[23]\d/.test(b1.text) && !b1.declare, `الشريط عند أحمد: "${b1 && b1.text}" (زر الإعلان ${b1 && b1.declare ? 'ظاهر' : 'مخفي'})`);
  await waitFor(w, () => clock.now >= at + 16500, 20 * SEC);
  const b2 = A.mods.og.awayBannerState();
  r.ok(b2 && !b2.declare, 'بعد نصف المهلة: لا زر "أعلن النتيجة الآن" (3.6ب — قرار 3)');
  r.ok(!endsOf(A, 'end').length && room(w, code).status === 'playing', 'لا نهاية قبل انقضاء المهلة');
  await waitFor(w, () => endsOf(A, 'end').length > 0, 20 * SEC);
  const e = endsOf(A, 'end')[0], res = room(w, code).result || {};
  r.ok(e && /فزت! انقطع اتصال باسل ولم يعد/.test(e.title || '') && e.exitInfo?.[2] === 'انقطع', `الفائز: "${e && e.title}" ${JSON.stringify(e && e.exitInfo)}`);
  r.ok(res.reason === 'absence' && res.loser === 2 && res.by === 1 && res.at >= at + 30000 && room(w, code).status === 'finished',
    `النتيجة في الغرفة: ${JSON.stringify(res)}`);
  r.ok(Math.abs((w.server.getAt(`roomAge/${code}/t`) || 0) - res.at) < 50, 'عمر الغرفة تجدّد مع النتيجة (تبقى ساعة لمن يعود — 1.18)');
  await w.run(500);   // (محو النبض كتابةٌ في الطريق لحظة النهاية — 3.6أ R1: النهاية من مسار قبول الكتابة، بعد قراءة النتيجة)
  r.ok(A.mods.og.awayBannerState() == null && w.server.getAt(`live/${code}/1`) == null, 'بعد النهاية: الشريط اختفى ونبض الفائز مُحي');
  r.ok(Object.keys(A.om.awayInfo()).length === 0, `ولا بقايا غياب عند أحمد (${JSON.stringify(A.om.awayInfo())})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 2) انقطاع قصير يعود منه: تُمحى علامة غيابه ويُخصم من رصيده ما غاب، والمباراة تكمل ──
export async function duoBlipReturns(verbose = false) {
  const r = suite('3.6أ: انقطاع قصير (الخادم يلاحظه) ثم عودة — علامة الغياب تُمحى، والرصيد يُخصم بقدر الغياب، والمباراة تكمل'); r.verbose = verbose;
  for (const [who, label] of [['B', 'المنضم'], ['A', 'المضيف']]) {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    const D = who === 'A' ? A : B, S = who === 'A' ? B : A, d = who === 'A' ? 1 : 2;
    D.drop({ offlineMs: 8000, serverDetectMs: 1500 });
    await waitFor(w, () => awayAt(w, code, d) != null, 8000);
    const at = awayAt(w, code, d);
    r.ok(at != null, `${label}: علامة غيابه كُتبت (نبضه مُحي ودام محوه)`);
    await w.run(9000);
    const b = w.server.getAt(`rooms/${code}/clock/budget/${d}`);
    // (صاحب الدور — المضيف هنا — أوقفت علامتُه ساعته: يدفع ثواني الاكتشاف التسع أيضاً — المراجعة #8؛ والخصم بهامش 2.5 ثانية)
    const extra = d === 1 ? 9000 : 0;
    r.ok(awayAt(w, code, d) == null && b <= 90000 - extra && b > 90000 - extra - 9000, `${label}: عاد — العلامة مُحيت والرصيد ${b} (خُصم ${90000 - b} مللي ثانية)`);
    r.ok(room(w, code).status === 'playing' && !endsOf(A, 'end').length && !endsOf(B, 'end').length, `${label}: المباراة مستمرة بلا نهاية`);
    // يلعب بعد عودته: حركته تصل خصمه
    const n0 = S.om._moveN;
    D.safe(() => D.om.pushTurn({ key: 'h_0_0', nextTurn: d }));
    await w.run(1500);
    r.ok(S.om._moveN === n0 + 1 && w.server.getAt(`log/${code}/${String(n0).padStart(4, '0')}`)?.by === d, `${label}: حركته بعد العودة وصلت (${S.om._moveN})`);
    noDeny(r, w, label + ': '); noErr(r, w); w.dispose();
  }
  // يعود قبل أن يلاحظ الخادم (3 ثوانٍ): نبضه لم يُمحَ ولم يقدم 9 ثوانٍ — لا علامة أصلاً
  {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    B.drop({ offlineMs: 3000, serverDetectMs: 20000 });
    await w.run(25 * SEC);
    r.ok(awayAt(w, code, 2) == null && w.server.getAt(`rooms/${code}/clock/budget/2`) === 90000 && room(w, code).status === 'playing',
      'يعود قبل الخادم: لا غياب ولا خصم ولا نهاية');
    noDeny(r, w); noErr(r, w); w.dispose();
  }
  return r;
}

// ── 3) غياب أطول من المهلة: يخسر بالغياب، ويعرف ذلك حين يعود؛ وخروج الفائز بعدها صامت ──
export async function duoLongDropLoses(verbose = false) {
  const r = suite('3.6أ: غياب أطول من المهلة — خسارة بالغياب يعرفها العائد، وخروج الفائز بعد النهاية صامت'); r.verbose = verbose;
  for (const how of ['زر الخروج', 'إغلاق الصفحة']) {
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    B.drop({ offlineMs: 70 * SEC, serverDetectMs: 1500 });
    await waitFor(w, () => endsOf(A, 'end').length > 0, 50 * SEC);
    r.ok(endsOf(A, 'end').length === 1 && room(w, code).result?.reason === 'absence', `${how}: أحمد فاز بالغياب`);
    if (how === 'زر الخروج') A.withdraw(); else A.closeTab();
    await w.run(3000);
    r.ok(w.server.getAt(`rooms/${code}/leftBy`) == null && room(w, code).result?.loser === 2, `${how}: خروج الفائز بعد النهاية صامت (لا leftBy، والنتيجة كما هي)`);
    r.ok(endsOf(A, 'forfeit').length === 0, `${how}: لا خسارة على الفائز بخروجه بعد النهاية`);
    await w.run(40 * SEC);   // باسل يعود
    const e = endsOf(B, 'end');
    r.ok(e.length === 1 && /انقطع اتصالك ولم تعد خلال المهلة/.test(e[0].title || '') && e[0].exitInfo?.[2] === 'انقطع',
      `${how}: العائد يرى خسارته: "${e[0] && e[0].title}"`);
    noDeny(r, w, how + ': '); noErr(r, w); w.dispose();
  }
  return r;
}

// ── 3ب) انقطاع صامت: الخادم لا يلاحظه (اتصال نصف مفتوح — أمر الانقطاع لا يُنفَّذ) فيبقى نبضه في القاعدة قديماً ──
// الغياب يُكتشف من قِدَم النبض وحده (أقدم من 9 ثوانٍ بساعة الخادم)، لا من محوه — طفرة C1 (ABSENT_MS) نجت بدون هذا الفحص
export async function duoSilentDrop(verbose = false) {
  const r = suite('3.6أ: انقطاع صامت لا يلاحظه الخادم — نبضه يبقى قديماً، فيُكتب غيابه بعد 9 ثوانٍ من آخر نبض، ثم فوز بالغياب'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  B.drop({ offlineMs: 70 * SEC, serverDetectMs: 200 * SEC });
  await w.run(500);   // نبضٌ كان في الطريق قبل الانقطاع يصل
  const lastBeat = w.server.getAt(`live/${code}/2`)?.t;
  await waitFor(w, () => awayAt(w, code, 2) != null, 20 * SEC);
  const at = awayAt(w, code, 2);
  r.ok(at != null && w.server.getAt(`live/${code}/2`)?.t === lastBeat, `غيابه كُتب ونبضه ما زال في القاعدة كما هو (${at ? 'نعم' : 'لا'})`);
  r.ok(at != null && at - lastBeat > 9000 && at - lastBeat <= 12000, `بعد 9 ثوانٍ من آخر نبض، لا قبلها ولا بعيداً بعدها (${at && at - lastBeat} مللي ثانية)`);
  await waitFor(w, () => endsOf(A, 'end').length > 0, 40 * SEC);
  const res = room(w, code).result || {};
  r.ok(res.reason === 'absence' && res.loser === 2 && res.at >= at + 30000, `فوز بالغياب بعد المهلة: ${JSON.stringify(res)}`);
  await w.run(40 * SEC);   // يعود
  const e = endsOf(B, 'end');
  r.ok(e.length === 1 && /انقطع اتصالك ولم تعد خلال المهلة/.test(e[0].title || ''), `العائد يرى خسارته: "${e[0] && e[0].title}"`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 4) "أعلن النتيجة الآن": يُقبل بعد نصف المهلة فقط (القواعد بساعة الخادم) ──
export async function duoDeclareNow(verbose = false) {
  // 3.6ب (قرار 3، 2026-12-12): لا "أعلن النتيجة الآن" — الشريط بلا زر، وإعلانٌ مكتوب مباشرة (declare) أو غيابٌ قبل المهلة
  // كاملة ترفضهما القواعد؛ النتيجة بالغياب بعد 30 ثانية من علامته (كانت تُقبل بعد 15)
  const r = suite('3.6ب: بلا "أعلن النتيجة الآن" — لا زر، والإعلان أو الغياب قبل المهلة كاملة ترفضهما القواعد، والنتيجة بعد 30 ثانية'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  B.closeTab();
  await waitFor(w, () => awayAt(w, code, 2) != null, 8000);
  const at = awayAt(w, code, 2);
  await waitFor(w, () => clock.now >= at + 16500, 20 * SEC);
  const st = A.mods.og.awayBannerState();
  r.ok(st && !st.declare, `بعد نصف المهلة: الشريط بلا زر ("${st && st.text}")`);
  let dec = null, early = null;
  A.safe(() => A.om.writeMatchResult({ reason: 'declare', loser: 2, winner: 1 }).then(v => { dec = v; }));
  await w.run(1500);
  A.safe(() => A.om.writeMatchResult({ reason: 'absence', loser: 2, winner: 1 }).then(v => { early = v; }));
  await w.run(1500);
  r.ok(dec === false && early === false && !room(w, code).result && room(w, code).status === 'playing', `إعلان (${dec}) وغياب قبل 30 ثانية (${early}): رفضتهما القواعد`);
  w.server.denied.length = 0;
  await waitFor(w, () => endsOf(A, 'end').length > 0, 20 * SEC);
  const res = room(w, code).result || {};
  r.ok(res.reason === 'absence' && res.loser === 2 && res.at - at >= 30000 && res.at - at < 35000, `النتيجة بالغياب بعد ${Math.round((res.at - at) / 1000)} ثانية`);
  r.ok(/انقطع اتصال باسل/.test(endsOf(A, 'end')[0]?.title || ''), 'الفائز يرى فوزه');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 5) رصيد الغياب: غيابات متكرّرة تُخصم منه، والمهلة الفعلية = الأقل منه ومن 30 ثانية ──
export async function duoBudgetDepletes(verbose = false) {
  const r = suite('3.6أ: رصيد الغياب (90 ثانية للمباراة) — يُخصم مع كل عودة، وحين يقلّ تقصر المهلة الفعلية'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  const budgets = [];
  for (let i = 0; i < 3; i++) {
    // (28 ثانية: علامته بعد نحو 3.5 ثانية فيغيب نحو 24.5 ويُخصم نحو 22 — بهامش 2.5 — فيبقى بعد ثلاث نحو 24 ثانية،
    //  أقل من المهلة بفرق يُقاس: طفرة C3 — المهلة تتجاهل الرصيد — نجت حين بقي 29.7)
    B.drop({ offlineMs: 28 * SEC, serverDetectMs: 1500 });
    await w.run(36 * SEC);
    budgets.push(w.server.getAt(`rooms/${code}/clock/budget/2`));
  }
  r.ok(room(w, code).status === 'playing' && budgets[0] < 90000 && budgets[1] < budgets[0] && budgets[2] < budgets[1] && budgets[2] < 26000,
    `ثلاث غيابات (نحو 22 ثانية لكل) خُصمت: ${budgets.join(' ← ')}`);
  const left = budgets[2];
  B.drop({ offlineMs: 60 * SEC, serverDetectMs: 1500 });
  await waitFor(w, () => awayAt(w, code, 2) != null, 8000);
  const at = awayAt(w, code, 2);
  await waitFor(w, () => !!room(w, code).result, 40 * SEC);
  const res = room(w, code).result || {};
  r.ok(res.reason === 'absence' && res.at - at >= left && res.at - at < Math.min(30000, left) + 3000,
    `الغياب الرابع: نتيجة بعد ${Math.round((res.at - at) / 1000)} ثانية (الرصيد الباقي ${Math.round(left / 1000)} ثانية)`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 6) الساعة الموقوفة: غاب وهو صاحب الدور — بنكه حتى آخر نبض له، ثم تُستأنف من عودته ──
export async function duoClockPause(verbose = false) {
  const r = suite('3.6أ: غاب صاحب الدور — ساعته موقوفة (بنكه حتى آخر نبض له)، وتُستأنف من وقت عودته'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  // أحمد يلعب فينتقل الدور لباسل (الساعة معها في الكتابة نفسها)
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 170, clock: true }));
  await w.run(1500);
  const c0 = structuredClone(w.server.getAt(`rooms/${code}/clock`));
  r.ok(c0.currentPlayer === 2 && c0.banks[1] === 170 && w.server.getAt(`log/${code}/0000`)?.key === 'h_0_0' && w.server.getAt(`rooms/${code}/turn`) === 2,
    'الحركة والدور والساعة في كتابة واحدة');
  await w.run(5 * SEC);
  B.drop({ offlineMs: 20 * SEC, serverDetectMs: 1500 });
  await waitFor(w, () => awayAt(w, code, 2) != null, 8000);
  await w.run(500);
  const c1 = structuredClone(w.server.getAt(`rooms/${code}/clock`));
  const used = (c1.pausedAt ? 1 : 0);
  r.ok(typeof c1.pausedAt === 'number' && c1.banks[2] <= 180 - 5 && c1.banks[2] >= 180 - 8,
    `ساعته موقوفة وبنكه حتى آخر نبض له (${c1.banks[2]} من 180، موقوفة ${used})`);
  await w.run(26 * SEC);
  const c2 = w.server.getAt(`rooms/${code}/clock`);
  r.ok(c2.pausedAt == null && c2.turnStartAt > c1.pausedAt + 10000 && c2.banks[2] === c1.banks[2] && awayAt(w, code, 2) == null,
    `عاد: الساعة تُستأنف من وقت عودته وبنكه كما توقف (${JSON.stringify({ p: c2.pausedAt, dt: c2.turnStartAt - c1.pausedAt, b1: c1.banks[2], b2: c2.banks[2], away: awayAt(w, code, 2) })})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 7) سجل الحركات: حركتان وهو غائب تصلانه كلتاهما بالترتيب حين يعود (كان الثنائي يستمع لآخر حركة فقط) ──
export async function duoMoveLogCatchUp(verbose = false) {
  const r = suite('3.6أ (3.5): حركتان والخصم غائب تصلانه كلتاهما بترتيبهما حين يعود'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  const seen = [];
  const prev = B.om._cbMove;
  B.om._cbMove = (k, nt, by, bank) => { seen.push(k); prev && prev(k, nt, by, bank); };
  B.drop({ offlineMs: 12 * SEC, serverDetectMs: 1500 });
  await w.run(2000);
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 1 }));
  await w.run(800);
  A.safe(() => A.om.pushTurn({ key: 'h_0_1', nextTurn: 1 }));
  await w.run(14 * SEC);
  r.ok(Object.keys(w.server.getAt(`log/${code}`) || {}).filter(k => /^\d/.test(k)).join(',') === '0000,0001', 'السجل برقمي الحركتين');
  r.ok(seen.join(',') === 'h_0_0,h_0_1' && B.om._moveN === 2, `وصلتا باسل بالترتيب (${seen.join(',')})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 8) نفاد الوقت: نتيجة يقبلها الخادم إن نفد فعلاً وصاحبه حاضر؛ وإن غاب قبلها فهو غياب لا نفاد ──
export async function duoTimeout(verbose = false) {
  const r = suite('3.6أ: نفاد الوقت — يُقبل إن نفد بساعة الخادم وصاحبه حاضر، ويُرفض إن غاب قبله (غيابٌ بمهلته)'); r.verbose = verbose;
  for (const absent of [false, true]) {
    const label = absent ? 'غاب قبل النفاد' : 'حاضر';
    const w = new World(); w.quiet = true;
    const { A, B, code } = await duoMatch(w);
    A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 170, clock: true }));
    await w.run(1500);
    w.server.setAt(`rooms/${code}/clock/banks/2`, 6); w.server.notify();     // بنك باسل 6 ثوانٍ (أداة "قصّ الوقت")
    if (absent) B.closeTab();
    await w.run(7 * SEC);
    let ok = null; A.safe(() => A.om.claimTimeout(2).then(v => { ok = v; }));
    await w.run(15 * SEC);
    const res = room(w, code).result || {};
    if (!absent) {
      r.ok(ok === true && res.reason === 'timeout' && res.loser === 2 && endsOf(A, 'end').length === 1 && endsOf(B, 'end').length === 1,
        `${label}: نتيجة "نفد الوقت" (${JSON.stringify(res)})، والطرفان رأيا النهاية`);
      noDeny(r, w, label + ': ');
    } else {
      r.ok(res.reason !== 'timeout' && awayAt(w, code, 2) != null && typeof w.server.getAt(`rooms/${code}/clock/pausedAt`) === 'number',
        `${label}: لا "نفد الوقت" — غياب وساعته موقوفة (${JSON.stringify(res)})`);
      await waitFor(w, () => !!room(w, code).result, 40 * SEC);
      r.ok(room(w, code).result?.reason === 'absence', `${label}: انتهت بالغياب بعد مهلته`);
    }
    noErr(r, w); w.dispose();
  }
  return r;
}

// ── 8ب) نفد وقتي أنا وخصمي غائب: صفحتي تكتب خسارتي بالوقت (main.js → claimTimeout(مقعدي)) — لا أفوز بغيابه بعد مهلته ──
// (المراجعة الأخيرة M3: duoTimeout يطلبه الفائز وحده؛ لو تجاهلت صفحة الخاسر نفاد وقتها لفاز بغياب خصمه بعد 30 ثانية)
export async function duoSelfTimeoutOpponentAway(verbose = false) {
  const r = suite('3.6أ: نفد وقتي وخصمي غائب (أغلق صفحته) — صفحتي تكتب خسارتي بالوقت، لا فوز بغيابه بعد المهلة'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 170, clock: true }));
  await w.run(1500);
  w.server.setAt(`rooms/${code}/clock/banks/2`, 6); w.server.notify();     // بنك باسل 6 ثوانٍ
  A.closeTab();
  await waitFor(w, () => awayAt(w, code, 1) != null, 10 * SEC);
  r.ok(awayAt(w, code, 1) != null && w.server.getAt(`rooms/${code}/clock/pausedAt`) == null, 'أحمد غائب، والدور لباسل فساعته تعمل');
  await waitFor(w, () => { const c = w.server.getAt(`rooms/${code}/clock`) || {}; return clock.now >= c.turnStartAt + c.banks[2] * 1000; }, 10 * SEC);
  let ok = null; B.safe(() => B.om.claimTimeout(2).then(v => { ok = v; }));   // كما تفعل main.js حين ينفد بنكي
  await waitFor(w, () => !!room(w, code).result, 15 * SEC);
  await w.run(2000);   // ردّ الخادم والمستمع
  const res = room(w, code).result || {};
  r.ok(ok === true && res.reason === 'timeout' && res.loser === 2 && res.by === 2, `خسارتي بالوقت كتبتها صفحتي (${JSON.stringify(res)}، ${ok})`);
  r.ok(endsOf(B, 'end').length === 1, 'باسل رأى النهاية');
  await w.run(40 * SEC);
  r.ok(room(w, code).result?.reason === 'timeout' && endsOf(B, 'end').length === 1, `لا نتيجة أخرى بعد مهلة غياب أحمد (${JSON.stringify(room(w, code).result)})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 9) النهاية الطبيعية: نتيجتها مع الحركة الأخيرة — خاسرٌ لا يدّعي بعدها غياب الفائز ──
export async function duoNaturalEnd(verbose = false) {
  const r = suite('3.6أ: النهاية الطبيعية — النتيجة مع الحركة الأخيرة، والفائز يغلق صفحته بعدها فلا غياب ولا نتيجة أخرى'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  const last = w.fillLog(code); await w.run(200);
  B.safe(() => B.om.pushTurn({ key: '__final__', nextTurn: 2, final: { scores: { 1: 3, 2: 6 } } }));
  B.mods.state.gameFinished = true;
  await w.run(2000);
  const res = room(w, code).result || {};
  r.ok(res.reason === 'natural' && res.by === 2 && res.scores?.[2] === 6 && room(w, code).status === 'finished' && w.server.getAt(`log/${code}/${last}`)?.key === '__final__',
    `النتيجة الطبيعية والحركة الأخيرة في كتابة واحدة (${JSON.stringify(res)})`);
  r.ok(endsOf(A, 'end').length === 1, 'أحمد رأى النهاية من الحركة الأخيرة');
  B.closeTab();
  await w.run(60 * SEC);
  r.ok(room(w, code).result?.reason === 'natural' && awayAt(w, code, 2) == null, 'بعد إغلاق الفائز صفحته: لا غياب ولا نتيجة أخرى');
  // ولو حاول أحمد (أو صفحة قديمة) كتابة نتيجة غياب: القواعد ترفض (نتيجة واحدة)
  let ok = null; A.safe(() => A.om.writeMatchResult({ reason: 'absence', loser: 2, winner: 1 }).then(v => { ok = v; }));
  await w.run(1500);
  r.ok(ok === false && room(w, code).result?.reason === 'natural', 'نتيجة ثانية مرفوضة');
  noErr(r, w); w.dispose();
  return r;
}

// ── 10) لا حكم بلا اتصال (المراجعة H1): من عاد بعد انقطاعه لا يكتب غياب خصمه الحاضر ──
export async function duoNoJudgeOffline(verbose = false) {
  const r = suite('3.6أ (H1): جهاز عاد بعد انقطاع 20 ثانية لا يكتب غياب خصمٍ حاضر — يمحو علامته هو ويكمل'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  A.drop({ offlineMs: 20 * SEC, serverDetectMs: 1500 });
  await w.run(26 * SEC);
  r.ok(awayAt(w, code, 2) == null && awayAt(w, code, 1) == null && room(w, code).status === 'playing', 'لا علامة غياب لباسل، وعلامة أحمد مُحيت بعودته');
  r.ok(w.server.getAt(`rooms/${code}/clock/budget/1`) < 90000 && w.server.getAt(`rooms/${code}/clock/budget/2`) === 90000, 'خُصم من رصيد أحمد وحده');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 11) الانسحاب: نتيجة يكتبها المنسحب نفسه (والقواعد تمنع غيره من كتابتها باسمه) ──
export async function duoResignResult(verbose = false) {
  const r = suite('3.6أ: الانسحاب نتيجة يكتبها المنسحب — "انسحب" عند الفائز، ولا يكتبها غيره عنه'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duoMatch(w);
  let forged = null; A.safe(() => A.om.writeMatchResult({ reason: 'resign', loser: 2, winner: 1 }).then(v => { forged = v; }));
  await w.run(1500);
  r.ok(forged === false && !room(w, code).result, 'انسحاب باسم الخصم مرفوض');
  w.server.denied.length = 0;
  B.withdraw();
  await waitFor(w, () => endsOf(A, 'end').length > 0, 6000);
  await w.run(2000);
  const res = room(w, code).result || {};
  r.ok(res.reason === 'resign' && res.loser === 2 && res.by === 2 && w.server.getAt(`rooms/${code}/leftBy`) === 2, `النتيجة: ${JSON.stringify(res)}`);
  r.ok(/انسحب باسل/.test(endsOf(A, 'end')[0]?.title || '') && endsOf(B, 'forfeit').length === 1, 'الفائز يرى "انسحب"، والمنسحب خسارته مسجّلة');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 12) الجماعي: غاب صاحب الدور — ساعته موقوفة، وبعد المهلة يخرج ("انقطع") وينتقل الدور لمن بعده وتُستأنف الساعة؛
//        و"أعلن النتيجة الآن" يُخرجه بعد نصف المهلة (لا قبلها) ──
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
export async function multiAbsentTurnOwner(verbose = false) {
  const r = suite('3.6أ (الجماعي): غاب صاحب الدور — ساعته موقوفة، ثم يخرج بعد 30 ثانية (3.6ب: كالثنائي) وينتقل الدور وتُستأنف الساعة؛ ولا إخراج قبلها'); r.verbose = verbose;
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, code } = await multiMatch(w);
    A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 3, bankLeft: 175, clock: true }));   // الدور لكريم
    await w.run(1500);
    C.closeTab();
    await waitFor(w, () => awayAt(w, code, 3) != null, 8000);
    const at = awayAt(w, code, 3);
    await w.run(500);
    r.ok(typeof w.server.getAt(`rooms/${code}/clock/pausedAt`) === 'number', 'ساعة كريم موقوفة وهو غائب');
    const st = B.mods.og.awayBannerState();
    r.ok(st && /كريم انقطع — بانتظار عودته 0:(2\d|30)/.test(st.text) && !st.declare, `الشريط عند باسل بلا زر: "${st && st.text}"`);
    await waitFor(w, () => w.server.getAt(`rooms/${code}/players/${C.uid}/active`) === false, 40 * SEC);
    const seatC = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {};
    r.ok(seatC.outReason === 'dropped' && seatC.outAt - at >= 30000 && seatC.outAt - at < 35000, `خرج "انقطع" بعد ${Math.round((seatC.outAt - at) / 1000)} ثانية من غيابه`);
    await w.run(2000);
    const c = w.server.getAt(`rooms/${code}/clock`) || {};
    r.ok(c.currentPlayer === 1 && c.pausedAt == null && c.turnStartAt >= seatC.outAt, `الدور انتقل لأحمد والساعة تعمل (${c.currentPlayer}، موقوفة ${c.pausedAt != null})`);
    noDeny(r, w); noErr(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, code } = await multiMatch(w);
    C.closeTab();
    await waitFor(w, () => awayAt(w, code, 3) != null, 8000);
    const at = awayAt(w, code, 3);
    await waitFor(w, () => clock.now >= at + 21_000, 25 * SEC);
    // بعد 20 ثانية (كانت المهلة الجماعية، و10 كانت نصفها — "أعلن الآن"): إخراجه مكتوباً مباشرة ترفضه القواعد
    let early = null; B.safe(() => B.om._expireAbsentMulti(3).then(v => { early = v; }));
    await w.run(1500);
    r.ok(early === false && w.server.getAt(`rooms/${code}/players/${C.uid}/active`) !== false, `إخراجٌ بعد 20 ثانية (قبل 30) رفضته القواعد (${early})`);
    w.server.denied.length = 0;
    await waitFor(w, () => w.server.getAt(`rooms/${code}/players/${C.uid}/active`) === false, 20 * SEC);
    const seatC = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {};
    r.ok(seatC.outReason === 'dropped' && seatC.outAt - at >= 30000 && seatC.outAt - at < 35000, `أُخرج بعد المهلة كاملة: ${Math.round((seatC.outAt - at) / 1000)} ثانية`);
    noDeny(r, w); noErr(r, w); w.dispose();
  }
  return r;
}

// ── 13) 1.9: انقطع في اللوبي — "نعيد الاتصال…" ثم يستعيد مقعده؛ ومنشئٌ مُسحت غرفته يعيدها بالكود نفسه؛ وامتلأت أثناء غيابه ──
async function codeLobby(w, names, max = 3) {
  const cs = []; for (const n of names) cs.push(await w.client(n));
  const [A, ...rest] = cs;
  A.createCodeRoom(max); await w.run(400);
  const code = A.codeShown();
  for (const c of rest) { c.joinCode(code); await w.run(700); }
  return { cs, code };
}
const seatOf = (w, code, c) => w.server.getAt(`rooms/${code}/players/${c.uid}`);
export async function lobbyRejoin(verbose = false) {
  const r = suite('3.6أ (1.9): انقطاع في اللوبي — "نعيد الاتصال…" ثم المقعد يعود؛ ومنشئٌ مُسحت غرفته يعيدها بكودها؛ ومن امتلأت غرفته يُبلَّغ'); r.verbose = verbose;
  {
    const w = new World(); w.quiet = true;
    const { cs: [A, B, C], code } = await codeLobby(w, ['أحمد', 'باسل', 'كريم']);
    r.ok(A.lobbyList().length === 3, 'ثلاثة في اللوبي');
    B.drop({ offlineMs: 6000, serverDetectMs: 1500 });
    await w.run(3000);
    r.ok(seatOf(w, code, B) == null && /نعيد الاتصال/.test(B.el('multi-wait-hint').textContent) && !B.hidden('online-step-multi-lobby'),
      `باسل: مقعده أُزيل وهو يرى "${B.el('multi-wait-hint').textContent}" في اللوبي (لا رجوع للقائمة)`);
    await w.run(6000);
    r.ok(seatOf(w, code, B)?.num > 0 && B.el('multi-wait-hint').textContent === '' && /عدت للغرفة/.test(B.toasts()), 'عاد باسل: مقعده استُعيد');
    r.ok(A.lobbyList().length === 3 && A.lobbyList().some(p => p.name === 'باسل'), 'أحمد يرى باسل في اللوبي من جديد');
    A.startCode();
    r.ok(await waitFor(w, () => A.matches.length && B.matches.length && C.matches.length, 8000), 'بدأت المباراة للثلاثة');
    const sw = w.server.getAt(`rooms/${code}/startedWith`) || {};
    r.ok(Object.keys(sw).length === 3 && sw[A.uid] === 1 && typeof sw[B.uid] === 'number' && typeof sw[C.uid] === 'number', `startedWith سجّل الجالسين ومقاعدهم (${JSON.stringify(sw)})`);
    // أمر إزالة لوبي متأخر يمحو مقعد كريم بعد البدء: يستعيده برقمه المسجّل — وأول كتابة استعادة رُفضت (أو ضاعت): تُعاد
    // بعد 5 ثوانٍ ولو لم تتغيّر الغرفة (المراجعة #18 — كانت مرة واحدة فيبقى بلا مقعد للأبد)
    const n = sw[C.uid];
    let refused = 0;
    w.server.denyIf = (cl, writes) => cl === C && refused < 1 && writes.some(([p]) => String(p).includes(`/players/${C.uid}`)) && (++refused, true);
    w.server.setAt(`rooms/${code}/players/${C.uid}`, null); w.server.notify();
    await w.run(2000);
    r.ok(refused === 1 && seatOf(w, code, C) == null, `أول استعادة رُفضت (${refused})`);
    await w.run(6000);
    w.server.denyIf = null;
    r.ok(seatOf(w, code, C)?.num === n && seatOf(w, code, C)?.active === true, `كريم استعاد مقعده ${n} بعد إزالته لحظة البدء (بالمحاولة الثانية)`);
    w.server.denied = w.server.denied.filter(d => !(d.who === 'كريم' && String(d.path).includes(`players/${C.uid}`)));
    // (نبضُ كريم الذي كان في الطريق لحظة إزالة مقعده يُرفض بلا أثر — ثم يتوقف حتى يُستعاد المقعد)
    w.server.denied = w.server.denied.filter(d => !(d.who === 'كريم' && String(d.path).startsWith('live/')));
    noDeny(r, w); noErr(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true;
    const { cs: [A, B], code } = await codeLobby(w, ['أحمد', 'باسل']);
    B.leaveCode(); await w.run(1500);
    A.drop({ offlineMs: 8000, serverDetectMs: 1500 });
    await w.run(3000);
    w.server.setAt(`rooms/${code}`, null); w.server.notify();       // لوبي فارغ مسحه من صادفه في البحث
    await w.run(8000);
    r.ok(w.server.getAt(`rooms/${code}/players/${A.uid}/num`) === 1 && w.server.getAt(`rooms/${code}/status`) === 'lobby'
      && w.server.getAt(`roomAge/${code}/t`) > 0, 'المنشئ عاد فأعاد غرفته بالكود نفسه وعمر جديد');
    B.joinCode(code); await w.run(1500);
    r.ok(A.lobbyList().length === 2, 'وصديقه ينضم بالكود نفسه');
    noDeny(r, w); noErr(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true;
    const { cs: [A, B], code } = await codeLobby(w, ['أحمد', 'باسل'], 2);
    B.drop({ offlineMs: 8000, serverDetectMs: 1500 });
    await w.run(3000);
    const C = await w.client('كريم');
    C.joinCode(code); await w.run(1500);
    await w.run(6000);
    r.ok(B.hidden('online-step-multi-lobby') && /امتلأت الغرفة أثناء انقطاعك/.test(B.errorText()), `باسل عاد والغرفة ممتلئة: "${B.errorText()}"`);
    noErr(r, w); w.dispose();
  }
  return r;
}

// ── 14) pv (المراجعة H3): غرفة صفحة أقدم (بلا نسخة البروتوكول) لا يدخلها أحد — برسالة واضحة، ولا يُكتب فيها شيء ──
export async function oldVersionRoom(verbose = false) {
  const r = suite('3.6أ (H3): غرفة صفحة أقدم (بلا pv) — الانضمام بالكود يُرفض برسالة "نسخة أخرى"، والبحث العشوائي يتخطّاها'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const B = await w.client('باسل'), D = await w.client('دانة');
  const T = clock.now;
  w.server.setAt('rooms/AB2CD3EF', { cfg: { rows: 4, cols: 4 }, status: 'waiting', p1name: 'قديم', p1uid: 'uid_قديم', p2name: '', p2uid: '', createdAt: T, move: { key: '', by: 0, seq: 0 }, public: true });
  w.server.setAt('roomAge/AB2CD3EF', { t: T, k: 'tokold' }); w.server.setAt('ageList/tokold', T); w.server.setAt('ageCode/tokold', 'AB2CD3EF');
  w.server.setAt('openRooms/d/4/AB2CD3EF', { t: T, u: 'uid_قديم' });
  w.server.setAt('rooms/AB3CD4EF', { cfg: { rows: 4, cols: 4 }, status: 'lobby', multi: true, maxPlayers: 3, hostUid: 'uid_قديم', players: { 'uid_قديم': { name: 'قديم', num: 1, active: true } },
    playerCount: 1, turn: 1, move: { key: '', by: 0, seq: 0 }, createdAt: T });
  w.server.setAt('roomAge/AB3CD4EF', { t: T, k: 'tokold3' }); w.server.setAt('ageList/tokold3', T); w.server.setAt('ageCode/tokold3', 'AB3CD4EF');
  w.server.notify();
  B.joinCode('AB2CD3EF'); await w.run(1500);
  r.ok(/نسخة أخرى من اللعبة/.test(B.errorText()) && w.server.getAt('rooms/AB2CD3EF/p2uid') === '', `ثنائية قديمة: "${B.errorText()}"`);
  B.joinCode('AB3CD4EF'); await w.run(1500);
  r.ok(/نسخة أخرى من اللعبة/.test(B.errorText()) && !w.server.getAt(`rooms/AB3CD4EF/players/${B.uid}`), `لوبي قديم: "${B.errorText()}"`);
  await D.startSearch(2); await w.run(3000);
  r.ok(D.om.roomCode && D.om.roomCode !== 'AB2CD3EF' && w.server.getAt('rooms/AB2CD3EF/p2uid') === '' && D.om.playerNum === 1, 'البحث العشوائي تخطّى الغرفة القديمة وأنشأ غرفته');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

export const PRESENCE36_ALL = (v) => [() => oldVersionRoom(v), () => lobbyRejoin(v), () => multiAbsentTurnOwner(v), () => duoCloseTabAbsence(v), () => duoBlipReturns(v), () => duoLongDropLoses(v), () => duoSilentDrop(v), () => duoDeclareNow(v),
  () => duoBudgetDepletes(v), () => duoClockPause(v), () => duoMoveLogCatchUp(v), () => duoTimeout(v), () => duoSelfTimeoutOpponentAway(v), () => duoNaturalEnd(v),
  () => duoNoJudgeOffline(v), () => duoResignResult(v)];
