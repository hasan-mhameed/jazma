// 2ب — المرحلة 2 (القائمة العامة): فهرس المباريات الجارية watch/<الكود> بالكود الحقيقي فوق القواعد المنشورة — يُدرجه لاعبوها حين
// تبدأ ساعتها (وقت البدء، النوع والحجم، الأسماء من الملف العام والمقاعد من الغرفة)، ويحدّثون عدد المشاهدين، ويُمحى حين تنتهي
// (ولو غادر لاعب جماعي قبلها)؛ والشاشة ترى الحيّة، وتخفي الجارية بلا نبض (لا يمحوها غريب)، وتمحو المنتهية
import { World, clock } from './harness.mjs';

const waitFor = async (w, cond, ms = 40000) => { for (let t = 0; t < ms && !cond(); t += 100) await w.run(100); return cond(); };
function suite(title) {
  const r = { title, pass: 0, fail: 0, known: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } if (r.verbose) console.log((cond ? '  ✅ ' : '  ❌ ') + msg); };
  return r;
}
const noErr = (r, w) => r.ok(w.errors.length === 0, 'بلا أخطاء JS' + (w.errors[0] ? ': ' + w.errors[0].slice(0, 150) : ''));
const noDeny = (r, w, label = '') => r.ok(w.server.denied.length === 0,
  `${label}لا رفض من القواعد` + (w.server.denied[0] ? `: ${w.server.denied[0].who} ${w.server.denied[0].op} ${w.server.denied[0].path}` : ''));
const W = (w, code) => w.server.getAt('watch/' + code);
const profName = (w, c) => { const n = w.server.getAt(`profiles/${c.uid}/name`); return typeof n === 'string' ? n : 'لاعب'; };

async function duoMatch(w, X, Y) {
  X.createDuoRoom(); await w.run(1200);
  const code = X.om.roomCode;
  Y.joinCode(code);
  await waitFor(w, () => X.matches.length && Y.matches.length, 8000);
  await w.run(4000);
  return code;
}
async function watch(w, c, code, ms = 8000) {
  c.event('act', `👁️ شاهد ${code}`);
  let res;
  c.onlineUI.watchMatch(code).then(() => { res = null; }, (e) => { res = String((e && e.message) || e); });
  await waitFor(w, () => res !== undefined, ms);
  return res === undefined ? 'لم تنتهِ' : res;
}
// وعد من دالة وحدة الفهرس (الساعة وهمية: لا ننتظره بـawait بل ندفع الوقت)
async function call(w, p, ms = 5000) {
  let out, done = false;
  p.then(v => { out = v; done = true; }, e => { out = 'خطأ: ' + (e && e.message || e); done = true; });
  await waitFor(w, () => done, ms);
  return out;
}

// ── 1) الثنائي: يُدرج مع بدء الساعة، وعدد المشاهدين يتحدّث، ويُمحى مع الانسحاب ──
export async function indexDuoLifecycle(verbose = false) {
  const r = suite('2ب: مباراة ثنائية في الفهرس — تُدرج مع بدء ساعتها (الوقت والأسماء والمقاعد كما في الغرفة)، وعدد المشاهدين يتحدّث، وتُمحى بالانسحاب'); r.verbose = verbose;
  const w = new World(); w.quiet = true; w.startSampler(100);
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
  const code = await duoMatch(w, A, B);
  await waitFor(w, () => !!W(w, code), 8000);
  const e = W(w, code) || {};
  const room = w.server.getAt('rooms/' + code) || {};
  r.ok(!!W(w, code), 'المباراة الجارية لم تُدرج في الفهرس');
  r.ok(typeof e.t === 'number' && e.t === room.clock?.startedAt && e.k === 'd' && e.rows === room.cfg?.rows && e.cols === room.cfg?.cols,
    `المدخل: وقت بدء الساعة والنوع والحجم كما في الغرفة (${JSON.stringify({ t: e.t === room.clock?.startedAt, k: e.k, rows: e.rows, cols: e.cols })})`);
  r.ok(e.p?.[A.uid]?.s === 1 && e.p?.[B.uid]?.s === 2 && e.p[A.uid].n === profName(w, A) && e.p[B.uid].n === profName(w, B) && Object.keys(e.p).length === 2,
    `اللاعبان بمقعديهما وأسماء ملفيهما العامين (${JSON.stringify(e.p)})`);
  r.ok((e.w || 0) === 0, 'بلا مشاهدين: العدد 0');
  r.ok(await watch(w, C, code) == null, 'كريم يشاهد');
  await w.run(4000);
  r.ok(W(w, code)?.w === 1, `مشاهد دخل: العدد في الفهرس 1 (${W(w, code)?.w})`);
  C.exitToMenu(); await w.run(4000);
  r.ok(W(w, code)?.w === 0, `خرج: العدد 0 (${W(w, code)?.w})`);
  // اللاعب يحدّث الصفحة/يعود: لا إدراج ثانٍ يغيّر شيئاً (معاملة "إن لم يوجد")، ولا رفض
  A.withdraw();
  await waitFor(w, () => !W(w, code), 8000);
  r.ok(!W(w, code), 'انتهت بالانسحاب: مُحي مدخلها');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 2) الجماعي: ثلاثة بمقاعدهم، ولاعب يغادر والباقون يكملون — المدخل باقٍ؛ تنتهي — يُمحى ──
export async function indexMultiLifecycle(verbose = false) {
  const r = suite('2ب: مباراة جماعية في الفهرس — بمقاعد startedWith، تبقى ما دامت جارية ولو غادر لاعب، وتُمحى حين تنتهي'); r.verbose = verbose;
  const w = new World(); w.quiet = true; w.startSampler(100);
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
  A.createCodeRoom(3); await w.run(400);
  const code = A.codeShown();
  B.joinCode(code); C.joinCode(code); await w.run(1500);
  A.startCode();
  await waitFor(w, () => A.matches.length && B.matches.length && C.matches.length, 12000);
  await waitFor(w, () => !!W(w, code), 10000);
  const e = W(w, code) || {};
  const sw = w.server.getAt(`rooms/${code}/startedWith`) || {};
  r.ok(e.k === 'm' && Object.keys(e.p || {}).length === 3 && [A, B, C].every(c => e.p[c.uid]?.s === sw[c.uid] && e.p[c.uid]?.n === profName(w, c)),
    `ثلاثة بمقاعدهم كما في startedWith وأسماء ملفاتهم (${JSON.stringify(e.p)})`);
  C.withdraw();
  await w.run(6000);
  r.ok(!!W(w, code) && w.server.getAt(`rooms/${code}/status`) === 'playing', 'غادر لاعب والباقيان يكملان: المدخل باقٍ');
  A.withdraw();
  await waitFor(w, () => !W(w, code), 10000);
  r.ok(!W(w, code), `انتهت (بقي واحد): مُحي مدخلها (الحالة ${w.server.getAt(`rooms/${code}/status`)})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 3) الشاشة: تقرأ الحيّة؛ جارية بلا نبض (أُغلقت صفحتا لاعبيها) تُخفى ولا يمحوها غريب؛ منتهية بقي مدخلها: تُمحى ──
export async function indexScreenStates(verbose = false) {
  const r = suite('2ب: شاشة المباريات — الحيّة تظهر؛ الجارية بلا نبض تُخفى ولا يمحوها غريب؛ مدخل مباراة منتهية يمحوه أول من يراه'); r.verbose = verbose;
  const w = new World(); w.quiet = true; w.startSampler(100);
  const A = await w.client('أحمد'), B = await w.client('باسل'), D = await w.client('داني');
  const code = await duoMatch(w, A, B);
  await waitFor(w, () => !!W(w, code), 8000);
  const list = await call(w, D.mods.fb.listLiveMatches());
  r.ok(Array.isArray(list) && list.some(x => x.code === code && x.k === 'd'), `قراءة الفهرس (أحدث 30) ترى المباراة (${Array.isArray(list) ? list.map(x => x.code).join() : list})`);
  r.ok(await call(w, D.mods.fb.liveMatchState(code)) === 'alive', 'نبض لاعبيها حديث: حيّة');
  // صفحتا اللاعبين أُغلقتا (لا أحد يكتب النهاية): نبض قديم والغرفة ما زالت "جارية"
  A.closeTab(); B.closeTab();
  await w.run(40_000);
  const s1 = await call(w, D.mods.fb.liveMatchState(code));
  r.ok(s1 === 'stale' && !!W(w, code), `بلا نبض حديث وما زالت "جارية": تُخفى (${s1}) ولا يمحو غريب مدخلها (${!!W(w, code)})`);
  // انتهت ومدخلها بقي (لم يُمحَ مع النهاية): أول من يراه يمحوه
  w.server.setAt(`rooms/${code}/status`, 'finished');
  const s2 = await call(w, D.mods.fb.liveMatchState(code));
  await w.run(1000);
  r.ok(s2 === 'gone' && !W(w, code), `منتهية: "gone" (${s2}) ومُحي مدخلها (${!W(w, code)})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 4) المقاعد يُثبتها نبض حديث بجلسة صاحبه (مراجعة H1، وجولة 3): نبض خصمي قديم من صفحة سابقة لا يُحسب، ونبض مقعدي من صفحتي
// السابقة لا يُحسب — لا كتابة تُرفض، والإدراج حين يصل النبض الحقيقي؛ والرجوع لمباراة مُدرجة يكتفي بالمدخل (N3) ──
export async function indexBeatsGuard(verbose = false) {
  const r = suite('2ب: الإدراج ينتظر نبضاً حديثاً لكل مقعد ونبض مقعدي من صفحتي هذه — لا كتابة تُرفض؛ والرجوع لمباراة مُدرجة لا يقرأ الغرفة'); r.verbose = verbose;
  const wd = (w) => w.server.denied.filter(d => String(d.path).startsWith('watch/'));
  // محاولة إدراج الآن (كحدث ساعة جديد) بعد انتهاء أي محاولة جارية
  const attempt = async (w, c, code) => {
    await waitFor(w, () => !c.om._watchListing, 8000);
    c.om._watchRetryAt = 0; c.om._ensureWatchEntry(code);
    await w.run(4000);
  };
  // (أ) نبض خصمي قديم (أقدم من 30 ثانية) بجلسة صفحة سابقة
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل');
    const beatB = B.om.startMatchLive.bind(B.om);
    B.om._ensureWatchEntry = () => {};       // أحمد وحده يُدرج
    B.om.startMatchLive = () => {};          // نبض باسل لم يبدأ بعد
    const code = await duoMatch(w, A, B);
    r.ok(!W(w, code) && wd(w).length === 0, `(أ) مقعد بلا نبض: لا إدراج ولا رفض (${wd(w).length})`);
    w.server.setAt(`live/${code}/2`, { t: clock.now - 60_000, s: 'oldpage1' });
    await attempt(w, A, code);
    r.ok(!W(w, code) && wd(w).length === 0, `(أ) نبض الخصم عمره دقيقة (صفحة سابقة بجلسة أخرى): لا يُحسب — لا إدراج ولا كتابة تُرفض (${wd(w).length} رفض)`);
    B.om.startMatchLive = beatB; beatB();
    await waitFor(w, () => !!W(w, code), 15000);
    const e = W(w, code) || {};
    r.ok(e.p?.[A.uid]?.s === 1 && e.p?.[B.uid]?.s === 2 && wd(w).length === 0, `(أ) بدأ نبضه: أُدرجت بالمقعدين بلا رفض (${JSON.stringify(e.p)})`);
    noErr(r, w); w.dispose();
  }
  // (ب) نبض مقعدي حديث لكنه من صفحتي السابقة (انتقلتُ للتوّ) — القواعد ترفضه، فلا ننتظر رفضها
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل');
    const beatA = A.om.startMatchLive.bind(A.om);
    B.om._ensureWatchEntry = () => {};
    A.om.startMatchLive = () => {};          // نبض صفحتي هذه لم يبدأ بعد
    const code = await duoMatch(w, A, B);
    w.server.setAt(`live/${code}/1`, { t: clock.now, s: 'oldpage2' });
    await attempt(w, A, code);
    r.ok(!W(w, code) && wd(w).length === 0, `(ب) نبض مقعدي حديث بجلسة صفحتي السابقة: لا إدراج ولا كتابة تُرفض (${wd(w).length} رفض)`);
    A.om.startMatchLive = beatA; beatA();
    await waitFor(w, () => !!W(w, code), 15000);
    r.ok(W(w, code)?.p?.[A.uid]?.s === 1 && wd(w).length === 0, '(ب) نبضت صفحتي: أُدرجت بلا رفض');
    noErr(r, w); w.dispose();
  }
  // (ج) الرجوع لمباراة مُدرجة (حدث ساعة جديد بعد تحديث، أو من الطرف الثاني): المدخل موجود ← انتهينا، بلا قراءة الغرفة والنبض
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل');
    const code = await duoMatch(w, A, B);
    await waitFor(w, () => !!W(w, code) && !A.om._watchListing && !B.om._watchListing, 10000);
    const n0 = (w.server.reads || []).length;
    B.om._watchListed = null; B.om._watchTriesCode = null;
    await attempt(w, B, code);
    const rd = (w.server.reads || []).slice(n0).filter(x => x.who === B.name).map(x => x.path);
    r.ok(B.om._watchListed === code && rd.includes('watch/' + code) && !rd.some(p => p.startsWith(`rooms/${code}`) || p.startsWith(`live/${code}`) || p.startsWith('profiles/')),
      `(ج) وجد المدخل فاكتفى: لا قراءة للغرفة ولا للنبض ولا للملفات (${JSON.stringify(rd)})`);
    noDeny(r, w); noErr(r, w); w.dispose();
  }
  return r;
}

export const PHASE2B_ALL = [indexDuoLifecycle, indexMultiLifecycle, indexScreenStates, indexBeatsGuard];
