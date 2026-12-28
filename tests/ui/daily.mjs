// دفعة الثغرات (2026-12-02) — تحدي اليوم: المحاولة من "ابدأ التحدي"، والخروج خسارة، والكمبيوتر من بذرة اليوم، وحجم
// اللوحة يتغيّر كل يوم (كان يتغيّر بالشهر: مولّد البذرة القديم). الوحدات الحقيقية في صفحة اللعبة (jsdom) فوق Firebase وهمي
// يطبّق القواعد المنشورة نفسها، والعامل aiWorker.js الحقيقي في vm (يختار ما تختاره الصفحة بالبذرة نفسها).
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { boot, PROJECT } from './harness.mjs';
import { RULES, C1_RULES, bootApp, pixiStub } from './app.mjs';

const ME = { uid: 'me', displayName: 'أنا', email: 'me@x.com', photoURL: '', isAnonymous: false, providerData: [] };
const DAY = 86_400_000;
function checker(title) {
  const r = { title, pass: 0, fail: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } };
  return r;
}
const dayAt = (base, k) => new Date(Date.parse(base + 'T12:00:00Z') + k * DAY).toISOString().slice(0, 10);
// المولّد القديم كما كان (قبل الدفعة) — الأيام قبل DAILY_V2_FROM تبقى عليه حرفياً
function legacyCfg(day) {
  let s = parseInt(day.replace(/-/g, ''), 10);
  const rand = () => { s = (s * 1664525 + 1013904223) & 0xffffffff; return (s >>> 0) / 0xffffffff; };
  const gridSize = [4, 4, 4, 5, 5, 6][Math.floor(rand() * 6)];
  const difficulty = ['easy', 'medium', 'medium', 'nightmare'][Math.floor(rand() * 4)];
  const elementSeed = Math.floor(rand() * 0x100000000) >>> 0;
  return { gridSize, difficulty, elementSeed };
}

// ── (1) الإعداد من التاريخ: القديم كما هو قبل الانتقال، والجديد يتغيّر كل يوم بنسبة الكود ──
async function dailyGenerator() {
  const r = checker('دفعة الثغرات: لوحة تحدي اليوم — الأيام السابقة كما لُعبت، ومن يوم الانتقال تتغيّر كل يوم (نصف/ثلث/سدس)، ونتيجة صفحة لم تتحدّث تُقبل أيام الانتقال');
  const H = boot({ firebase: true, polyfills: true, rules: RULES });
  try {
    const DC = await H.import('js/dailyChallenge.js');
    const V2 = DC.DAILY_V2_FROM;
    r.ok(/^\d{4}-\d{2}-\d{2}$/.test(V2), `يوم الانتقال ليس تاريخاً: ${V2}`);
    // الأيام قبله: الحجم والصعوبة وبذرة الأدوات كما ولّدها الكود القديم حرفياً (نتائجها ومتصدروها لا يتغيّرون)
    let same = 0, n = 0;
    for (let k = -200; k < 0; k++) {
      const d = dayAt(V2, k), a = DC.getDailyConfig(d), b = legacyCfg(d); n++;
      if (a.gridSize === b.gridSize && a.difficulty === b.difficulty && a.elementSeed === b.elementSeed) same++;
    }
    r.ok(same === n, `أيام قبل الانتقال تغيّرت لوحتها: ${same}/${n}`);
    r.ok(DC.getDailyConfig(dayAt(V2, -1)).gridSize === 5 || dayAt(V2, -1) < '2026-12-01',
      'الخلل نفسه لم يعد يظهر في الفحص (كانون الأول 2026 كله 5×5 بالقديم) — الفحص لا يختبر شيئاً');
    // من يوم الانتقال: سنتان — النسبة، ولا شهر بحجم واحد، والبذور مختلفة يوماً بيوم
    const cnt = { 4: 0, 5: 0, 6: 0 }, months = new Map(), el = new Set(), ai = new Set();
    let run = 0, maxRun = 0, prev = null, diffs = { easy: 0, medium: 0, nightmare: 0 };
    for (let k = 0; k < 730; k++) {
      const d = dayAt(V2, k), c = DC.getDailyConfig(d);
      cnt[c.gridSize]++; diffs[c.difficulty]++; el.add(c.elementSeed); ai.add(c.aiSeed);
      const m = d.slice(0, 7); if (!months.has(m)) months.set(m, new Set()); months.get(m).add(c.gridSize);
      run = c.gridSize === prev ? run + 1 : 1; prev = c.gridSize; maxRun = Math.max(maxRun, run);
    }
    const p = (x) => x / 730;
    r.ok(p(cnt[4]) > 0.42 && p(cnt[4]) < 0.58 && p(cnt[5]) > 0.26 && p(cnt[5]) < 0.41 && p(cnt[6]) > 0.10 && p(cnt[6]) < 0.24,
      `النسبة ليست نصف/ثلث/سدس: ${JSON.stringify(cnt)}`);
    r.ok(p(diffs.easy) > 0.18 && p(diffs.easy) < 0.32 && p(diffs.medium) > 0.42 && p(diffs.medium) < 0.58, `الصعوبة ليست ربع/نصف/ربع: ${JSON.stringify(diffs)}`);
    const fullMonths = [...months.entries()].filter(([m]) => m > V2.slice(0, 7));
    r.ok(fullMonths.length >= 20 && fullMonths.every(([, s]) => s.size >= 2), `شهرٌ كامل بحجم واحد (خلل المولّد القديم): ${fullMonths.filter(([, s]) => s.size < 2).map(([m]) => m).join(', ')}`);
    r.ok(maxRun <= 25, `أطول تتابع بحجم واحد ${maxRun} يوماً`);
    r.ok(el.size === 730 && ai.size === 730, `بذور متكرّرة بين الأيام: أدوات ${el.size}، كمبيوتر ${ai.size}`);
    const c1 = DC.getDailyConfig(dayAt(V2, 10)), c2 = DC.getDailyConfig(dayAt(V2, 10));
    r.ok(JSON.stringify(c1) === JSON.stringify(c2) && c1.date === dayAt(V2, 10), 'الإعداد ليس واحداً لليوم نفسه');
    // أيام الانتقال (3): فوز بلوحة المولّد القديم (صفحة لم تتحدّث) يُقبل؛ وبعدها لا
    const win = (d, g) => ({ result: 'win', myScore: (g - 1) ** 2, oppScore: 0, duration: 60, name: 'أ', ts: Date.parse(d + 'T10:00:00Z') });
    const diffDays = (from, to) => { const out = []; for (let k = from; k < to; k++) { const d = dayAt(V2, k); if (legacyCfg(d).gridSize !== DC.getDailyConfig(d).gridSize) out.push(d); } return out; };
    const inT = diffDays(0, 3), after = diffDays(3, 60);
    r.ok(inT.every(d => DC.isValidDailyWin(win(d, legacyCfg(d).gridSize), d) && DC.isValidDailyWin(win(d, DC.getDailyConfig(d).gridSize), d)),
      `أيام الانتقال: فوز بلوحة صفحة لم تتحدّث رُفض (${inT.join(', ')})`);
    r.ok(after.length > 0 && after.every(d => !DC.isValidDailyWin(win(d, legacyCfg(d).gridSize), d) && DC.isValidDailyWin(win(d, DC.getDailyConfig(d).gridSize), d)),
      `بعد الانتقال: لوحة المولّد القديم ما زالت تُقبل، أو الجديدة تُرفض (${after.slice(0, 5).join(', ')})`);
    r.ok(!DC.isValidDailyWin({ ...win(V2, DC.getDailyConfig(V2).gridSize), myScore: 1, oppScore: 2 }, V2) && !DC.isValidDailyWin({ ...win(V2, 4), result: 'loss' }, V2),
      'فوز بنقاط أقل أو خسارة صار فوزاً في المتصدرين');
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  // المراجعة L4: متصدرو يوم انتقال — فوز لوحة اليوم أولاً، ولو كانت نقاط لوحة المولّد القديم (الأكبر) أكثر
  {
    const H2 = boot({ firebase: true, polyfills: true, rules: RULES });
    try {
      const DC0 = await H2.import('js/dailyChallenge.js');
      const V2 = DC0.DAILY_V2_FROM;
      let d = null; for (let k = 0; k < 3 && !d; k++) { const x = dayAt(V2, k); if (legacyCfg(x).gridSize > DC0.getDailyConfig(x).gridSize) d = x; }
      if (!d) { r.ok(true, ''); }
      else {
        H2.fb.serverSkew = Date.parse(d + 'T12:00:00Z') - Date.now();
        const H3 = boot({ firebase: true, polyfills: true, rules: RULES }); H3.fb.serverSkew = H2.fb.serverSkew;
        H3.fb.auth.currentUser = JSON.parse(JSON.stringify(ME));
        const DC = await H3.import('js/dailyChallenge.js'); await H3.settle(0, 10);
        const sqNew = (DC.getDailyConfig(d).gridSize - 1) ** 2, sqOld = (legacyCfg(d).gridSize - 1) ** 2, ts = Date.parse(d + 'T10:00:00Z');
        H3.fb.set(`dailyChallenges/${d}/results/old`, { result: 'win', myScore: sqOld, oppScore: 0, duration: 30, name: 'قديم', ts });
        H3.fb.set(`dailyChallenges/${d}/results/new`, { result: 'win', myScore: sqNew - 1, oppScore: 1, duration: 90, name: 'جديد', ts });
        const lb = await DC.getDailyLeaderboard();
        r.ok(DC.todayStr() === d && lb.length === 2 && lb[0].uid === 'new', `يوم الانتقال ${d}: الترتيب ${lb.map(x => x.uid + ':' + x.myScore).join(', ')} (فوز لوحة اليوم أولاً)`);
        H3.close();
      }
    } catch (e) { r.ok(false, 'L4: ' + String(e.stack || e).split('\n')[0]); }
    H2.close();
  }
  return r;
}

// ── (2) الكمبيوتر ببذرة اليوم: الحالة نفسها ← الحركة نفسها، في الصفحة وفي العامل ──
function loadWorker() {
  const src = fs.readFileSync(path.join(PROJECT, 'js/ai/aiWorker.js'), 'utf8');
  let out = null;
  const self = { postMessage: (m) => { out = m; } };
  const ctx = vm.createContext({ self, Math, Set, Map, Array, Object, Number, JSON, Infinity, console, performance });
  vm.runInContext(src, ctx);
  return (data) => { out = null; self.onmessage({ data }); return out; };
}
function allLines(n) {
  const L = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (c + 1 < n) L.push(`${r},${c}-${r},${c + 1}`);
    if (r + 1 < n) L.push(`${r},${c}-${r + 1},${c}`);
  }
  return L;
}
async function dailyAiSeed() {
  const r = checker('دفعة الثغرات: كمبيوتر تحدي اليوم من بذرة اليوم — الحالة نفسها تلقى الردّ نفسه (الصفحة والعامل)، وبلا بذرة عشوائي كما كان');
  const H = boot({ firebase: true, polyfills: true, rules: RULES });
  try {
    const { AIPlayer } = await H.import('js/ai/aiPlayer.js');
    const { state } = await H.import('js/core/state.js');
    const RNG = await H.import('js/core/rng.js');
    const worker = loadWorker();
    let rs = 7; const rnd = () => { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs / 0x7fffffff; };
    const states = [];
    for (const n of [4, 5, 6]) for (let i = 0; i < 25; i++) {
      const L = allLines(n).filter(() => rnd() < 0.15 + 0.6 * (i / 25));
      states.push({ cfg: { rows: n, cols: n }, lines: L });
    }
    let same = 0, parity = 0, total = 0, differs = 0, decided = 0; const mis = {};
    for (const diff of ['easy', 'medium', 'nightmare']) {
      for (const s of states) {
        state.lines = new Set(s.lines);
        const a = new AIPlayer(diff, 123456789), b = new AIPlayer(diff, 123456789), c = new AIPlayer(diff, 987654321);
        const ma = JSON.stringify(a.makeMove(s.cfg)), mb = JSON.stringify(b.makeMove(s.cfg)), mc = JSON.stringify(c.makeMove(s.cfg));
        const w = worker({ lines: s.lines, cfg: s.cfg, difficulty: diff, reqId: 1, rngSeed: RNG.mixSeed(123456789, s.lines.length) });
        total++; if (ma === mb) same++; if (w && JSON.stringify(w.move) === ma) parity++; else mis[diff] = (mis[diff] || 0) + 1;
        if (ma !== 'null') decided++; if (ma !== mc) differs++;
      }
    }
    r.ok(same === total, `البذرة نفسها والحالة نفسها ← حركتان مختلفتان: ${same}/${total}`);
    r.ok(parity === total, `العامل والصفحة اختارا غير الحركة نفسها بالبذرة نفسها: ${parity}/${total} ${JSON.stringify(mis)}`);
    // "صعب" بالبذرة لا يتبع سرعة الجهاز: ساعة تقفز ثانية مع كل قراءة (جهاز بطيء جداً) ← الحركة نفسها؛ وبلا بذرة يتوقف مبكراً كما كان
    const src = fs.readFileSync(path.join(PROJECT, 'js/ai/aiWorker.js'), 'utf8');
    const { DAILY_NODE_BUDGET } = await H.import('js/ai/aiPlayer.js');
    r.ok(Number(/const DAILY_NODE_BUDGET = (\d+);/.exec(src)?.[1]) === DAILY_NODE_BUDGET && DAILY_NODE_BUDGET > 0, `حدّ العقد في العامل غير حدّ الصفحة: ${DAILY_NODE_BUDGET}`);
    const deep = states.filter(s => s.lines.length > 0).slice(20, 45);
    let stable = 0, slowDiff = 0;
    const realPerf = H.win.performance.now.bind(H.win.performance);
    for (const s of deep) {
      state.lines = new Set(s.lines);
      const normal = JSON.stringify(new AIPlayer('nightmare', 77).makeMove(s.cfg));
      let fake = 0; H.win.performance.now = () => (fake += 1000);
      const slow = JSON.stringify(new AIPlayer('nightmare', 77).makeMove(s.cfg));
      const slowFree = JSON.stringify(new AIPlayer('nightmare').makeMove(s.cfg));
      H.win.performance.now = realPerf;
      const free = JSON.stringify(new AIPlayer('nightmare').makeMove(s.cfg));
      if (normal === slow) stable++; if (slowFree !== free) slowDiff++;
    }
    r.ok(stable === deep.length, `"صعب" بالبذرة تغيّر مع سرعة الجهاز: ${stable}/${deep.length}`);
    r.ok(slowDiff > 0, `"صعب" بلا بذرة لم يعد يتبع الوقت (الفحص لا يفرّق): ${slowDiff}`);
    r.ok(decided > total * 0.8 && differs > 0, `بذرة أخرى لا تغيّر شيئاً (الفحص لا يختبر العشوائية): ${differs} مختلفة من ${total}`);
    // بلا بذرة: Math.random كما كان (المباريات العادية ضد الكمبيوتر)
    const realRandom = H.win.Math.random; let calls = 0;
    H.win.Math.random = () => { calls++; return 0.01; };
    state.lines = new Set(states[3].lines);
    new AIPlayer('easy').makeMove(states[3].cfg);
    const unseeded = calls; calls = 0;
    new AIPlayer('easy', 42).makeMove(states[3].cfg);
    H.win.Math.random = realRandom;
    r.ok(unseeded > 0 && calls === 0, `بلا بذرة لا يستعمل Math.random (${unseeded})، أو ببذرة يستعمله (${calls})`);
    // الطلب للعامل يحمل البذرة (بذرة اليوم + عدد الخطوط) — وبلا بذرة لا شيء
    const sent = [];
    H.win.Worker = class { constructor() {} addEventListener() {} removeEventListener() {} postMessage(m) { sent.push(m); } };
    state.lines = new Set(states[10].lines);
    new AIPlayer('medium', 5).makeMoveAsync(states[10].cfg); new AIPlayer('medium').makeMoveAsync(states[10].cfg);
    r.ok(sent.length === 2 && sent[0].rngSeed === RNG.mixSeed(5, states[10].lines.length) && sent[1].rngSeed === null,
      `بذرة الطلب للعامل: ${JSON.stringify(sent.map(m => m.rngSeed))}`);
    // إعادة المراجعة N2: عامل لم يُحمَّل (حدث error) — الطلب المعلّق يُحسب في الصفحة فوراً (لا انتظار 20 ثانية)، والطلبات
    // التالية لا تمرّ بالعامل؛ وعامل سليم يردّ بعد ذلك لا يُفسد شيئاً. ومثله messageerror
    for (const ev of ['error', 'messageerror']) {
      H.win.Worker = class {
        constructor() { this.l = {}; this.posted = 0; this.dead = false; }
        addEventListener(t, f) { (this.l[t] ||= new Set()).add(f); }
        removeEventListener(t, f) { this.l[t]?.delete(f); }
        postMessage() { this.posted++; }
        terminate() { this.dead = true; }
        fire(t, data) { for (const f of [...(this.l[t] || [])]) f({ data }); }
      };
      state.lines = new Set(states[12].lines);
      const want = JSON.stringify(new AIPlayer('nightmare', 9).makeMove(states[12].cfg));
      const ai = new AIPlayer('nightmare', 9), wk = ai._worker;
      let got = null; const t0 = Date.now();
      const p1 = ai.makeMoveAsync(states[12].cfg).then(m => { got = m; });
      await new Promise(res => setTimeout(res, 20));
      const waited = got === null;
      wk.fire(ev);
      await p1;
      const fast = Date.now() - t0 < 3000;
      wk.fire('message', { reqId: 1, move: 'خطأ' });          // ردّ متأخر من عامل مُهمَل: لا أثر
      const m2 = await ai.makeMoveAsync(states[12].cfg);
      r.ok(waited && JSON.stringify(got) === want && fast && wk.dead && wk.posted === 1 && ai._worker === null && JSON.stringify(m2) === want && ai._pending.size === 0,
        `عامل لم يُحمَّل (${ev}): انتظر ${waited}، الحركة ${JSON.stringify(got)}/${want}، سريع ${fast}، أُنهي ${wk.dead}، أُرسل له ${wk.posted}، التالية ${JSON.stringify(m2)}`);
      // عامل سليم: الردّ يُؤخذ منه، وخطأ بعده لا يعيد الطلب المنتهي
      const ok = new AIPlayer('medium', 3), wk2 = ok._worker;
      const p3 = ok.makeMoveAsync(states[12].cfg);
      wk2.fire('message', { reqId: 99, move: 'غيره' }); wk2.fire('message', { reqId: 1, move: 'منه' });
      const m3 = await p3; wk2.fire(ev);
      r.ok(m3 === 'منه' && ok._worker === null && ok._pending.size === 0, `عامل سليم (${ev}): الحركة ${JSON.stringify(m3)}`);
    }
    // الإرسال للعامل يرمي (DataCloneError مثلاً): الحساب في الصفحة فوراً؛ والحساب في الصفحة يرمي: لا طلب معلّق للأبد
    {
      H.win.Worker = class { addEventListener() {} removeEventListener() {} postMessage() { throw new Error('clone'); } terminate() {} };
      state.lines = new Set(states[12].lines);
      const want = JSON.stringify(new AIPlayer('medium', 4).makeMove(states[12].cfg));
      const ai = new AIPlayer('medium', 4), t0 = Date.now();
      const m = await ai.makeMoveAsync(states[12].cfg);
      r.ok(JSON.stringify(m) === want && Date.now() - t0 < 3000 && ai._pending.size === 0, `الإرسال يرمي: ${JSON.stringify(m)}/${want}، ${Date.now() - t0}ms`);
      const bad = new AIPlayer('medium', 4); bad.makeMove = () => { throw new Error('boom'); };
      const t1 = Date.now(), mb = await bad.makeMoveAsync(states[12].cfg);
      r.ok(mb === null && Date.now() - t1 < 3000 && bad._pending.size === 0, `الحساب في الصفحة يرمي: ${JSON.stringify(mb)}، ${Date.now() - t1}ms`);
    }
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── (3) المحاولة من "ابدأ التحدي" فوق القواعد المنشورة ──
async function dailyAttemptUI() {
  const r = checker('دفعة الثغرات: محاولة تحدي اليوم تُسجَّل عند البدء (مرة واحدة، بوقت الخادم)، والخروج خسارة بلا خبرة، وبلا اتصال أو قبل نشر القواعد لا يبدأ');
  const mk = async ({ cold = false, rules = RULES, data = {} } = {}) => {
    const H = boot({ firebase: true, polyfills: true, cold, rules });
    H.fb.set('users/me', { uid: 'me', name: 'أنا', xp: 300 }); H.fb.set('profiles/me', { name: 'أنا', photo: '', xp: 300 });
    for (const [p, v] of Object.entries(data)) H.fb.set(p, v);
    H.fb.auth.currentUser = JSON.parse(JSON.stringify(ME));
    await H.loaded();
    const A = await H.import('js/auth.js'); A.onUserChange(() => {}); await H.settle(0, 10);
    const DC = await H.import('js/dailyChallenge.js'), UI = await H.import('js/ui/dailyChallengeUI.js');
    const T = { H, DC, UI, started: 0, ai: null };
    UI.initDailyChallengeUI({ onGameStart: (ai) => { T.started++; T.ai = ai; }, getAiPlayer: () => null });
    await H.settle(0, 10);
    T.click = async (wait = 10) => { H.doc.getElementById('daily-start-btn').click(); await H.settle(0, wait); };
    T.toasts = (t) => [...H.doc.body.children].filter(e => e.tagName === 'DIV' && !e.id && e.textContent.includes(t)).length;
    T.alerts = () => H.errors.filter(e => e.startsWith('alert: ')).length;
    return T;
  };
  {
    const T = await mk();
    const { H, DC, UI } = T;
    try {
      const day = DC.todayStr(), AT = `dailyChallenges/${day}/attempts/me`, RES = `dailyChallenges/${day}/results/me`;
      const t0 = Date.now();
      await T.click();
      const at = H.fb.get(AT);
      r.ok(T.started === 1 && typeof at?.t === 'number' && Math.abs(at.t - t0) < 60_000 && /^[0-9a-f]{24}$/.test(at.n) && UI.isDailyActive() === true,
        `البدء: بدأ ${T.started}، المحاولة ${JSON.stringify(at)}، نشط ${UI.isDailyActive()}`);
      r.ok(T.ai && T.ai._seed === DC.getDailyConfig(day).aiSeed, `كمبيوتر التحدي بلا بذرة اليوم: ${T.ai && T.ai._seed}`);
      r.ok(await DC.dailyStartState(day) === 'played' && H.fb.get(RES) == null, 'محاولة ظهرت لوحتها (بلا نتيجة) لا تُعدّ "لعبت اليوم"');
      await T.click();
      r.ok(T.started === 1 && JSON.stringify(H.fb.get(AT)) === JSON.stringify(at) && T.alerts() === 1, `بدء ثانٍ بعد محاولة: بدأ ${T.started}، تنبيه ${T.alerts()}`);
      const xp0 = H.fb.get('users/me/xp');
      const ok = await UI.forfeitDailyChallenge(2, 5); await H.settle(0, 10);
      const v = H.fb.get(RES);
      r.ok(ok === true && v?.result === 'loss' && v.myScore === 2 && v.oppScore === 5 && H.fb.get('users/me/xp') === xp0 && UI.isDailyActive() === false,
        `الخروج: ${ok} ${JSON.stringify(v)}، الخبرة ${H.fb.get('users/me/xp')}/${xp0}`);
      r.ok(await UI.forfeitDailyChallenge(9, 0) === false && H.fb.get(RES + '/myScore') === 2, 'خروج ثانٍ كتب نتيجة');
      // نقرتان سريعتان (يوم جديد للمحاولة): محاولة واحدة وبدء واحد
      H.fb.set(AT, null); H.fb.set(RES, null); UI.cancelDailyChallenge();
      H.doc.getElementById('daily-start-btn').click(); H.doc.getElementById('daily-start-btn').click(); await H.settle(0, 10);
      r.ok(T.started === 2 && typeof H.fb.get(AT)?.n === 'string' && H.fb.get(AT).n !== at.n && T.alerts() === 1, `نقرتان: بدأ ${T.started}، تنبيهات ${T.alerts()}`);
      r.ok(H.errors.filter(e => !e.startsWith('alert: ')).length === 0, 'أخطاء: ' + H.errors.join(' | ').slice(0, 300));
    } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // محاولة سبقت من صفحة أو جهاز آخر (بلا نتيجة): لا بدء
  {
    const T = await mk();
    try {
      T.H.fb.set(`dailyChallenges/${T.DC.todayStr()}/attempts/me`, { t: Date.now() - 60_000, n: 'f0e1d2c3b4a5968778695a4b' });
      let sends = 0; T.H.fb.getWriteDelay = (p) => (p.includes('/attempts/') ? (sends++, 0) : 0);
      await T.click();
      r.ok(T.started === 0 && T.alerts() === 1 && sends === 0, `محاولة سابقة: بدأ ${T.started}، تنبيه ${T.alerts()}، كتابات ${sends}`);
    } catch (e) { r.ok(false, 'سابقة: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  const mark = (T) => { try { return T.H.win.localStorage.getItem('jazam-daily-pending'); } catch { return 'X'; } };
  // بلا اتصال: لا يُرسل شيء (Firebase كان سيرسلها حين يعود الاتصال: محاولة لتحدٍّ لم يبدأ)، ولا بدء، وتنبيه
  {
    const T = await mk({ cold: true });
    try {
      await T.click(); await T.H.settle(400, 5);
      const day = T.DC.todayStr();
      r.ok(T.started === 0 && T.toasts('يحتاج اتصالاً') === 1, `بلا اتصال: بدأ ${T.started}، تنبيه ${T.toasts('يحتاج اتصالاً')}`);
      let direct = null; T.DC.startDailyAttempt(day).then(v => { direct = v; });
      await T.H.settle(400, 6);
      r.ok(direct === 'offline' && mark(T) == null, `الإرسال نفسه بلا اتصال: ${direct}، العلامة ${mark(T)}`);
      T.H.fb.connect(); await T.H.settle(0, 20);
      r.ok(T.H.fb.get(`dailyChallenges/${day}/attempts/me`) == null, 'محاولة أُرسلت بعد عودة الاتصال لتحدٍّ لم يبدأ');
    } catch (e) { r.ok(false, 'بلا اتصال: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  // المراجعة M2: ردّ بطيء — "الاتصال بطيء" بلا بدء، والعلامة تبقى؛ ونقرة والكتابة لم تصل بعد لا تُرسل محاولة ثانية بمُعرّف
  // جديد (المراجعة N1)؛ وحين تصل المحاولة تستأنف النقرة التالية التحدي (لا "لعبت اليوم")
  const NC = 'a1b2c3d4e5f6a7b8c9d0e1f2', OTHER = '0f1e2d3c4b5a69788796a5b4';
  {
    const T = await mk();
    try {
      const day = T.DC.todayStr(), AT = `dailyChallenges/${day}/attempts/me`;
      let sends = 0;
      T.H.fb.getWriteDelay = (p) => (p === AT ? (sends++, 14_000) : 0);
      await T.click(0); await T.H.settle(500, 2);
      const early = mark(T);                                    // العلامة قبل أي ردّ (إغلاق الصفحة الآن لا يُضيع المحاولة)
      await T.H.settle(500, 16);                                // ~9 ثوانٍ: مهلة الثماني ثوانٍ انقضت والكتابة لم تصل
      const m1 = mark(T);
      r.ok(early != null && early === m1, `العلامة لم تُكتب قبل الإرسال: ${early} / ${m1}`);
      r.ok(T.started === 0 && T.toasts('الاتصال بطيء') === 1 && T.H.fb.get(AT) == null && /^me\|[0-9-]+\|[0-9a-f]{24}\|\d+$/.test(m1 || ''),
        `ردّ بطيء: بدأ ${T.started}، تنبيه ${T.toasts('الاتصال بطيء')}، العلامة ${m1}`);
      // والكتابة الأولى ما زالت في الطريق — ولو قالت العلامة إنها أقدم من دقيقتين (N1c: الحزمة تحفظها ما دامت الصفحة مفتوحة)
      const [mu, md, mn] = m1.split('|');
      T.H.win.localStorage.setItem('jazam-daily-pending', `${mu}|${md}|${mn}|${Date.now() - 150_000}`);
      await T.click();
      r.ok(T.started === 0 && T.toasts('الاتصال بطيء') === 2 && sends === 1 && mark(T)?.split('|')[2] === mn && T.H.fb.get(AT) == null,
        `نقرة والمحاولة في الطريق: بدأ ${T.started}، تنبيه ${T.toasts('الاتصال بطيء')}، إرسال ${sends}، العلامة ${mark(T)}`);
      // صفحة أخرى من المتصفح كتبت فوق علامتنا — محاولتنا تبقى لنا (هذه الصفحة أرسلتها)
      T.H.win.localStorage.setItem('jazam-daily-pending', `me|${day}|${OTHER}|${Date.now()}`);
      await T.H.settle(500, 12);                                // وصلت الكتابة
      T.H.fb.getWriteDelay = null;
      const got = T.H.fb.get(AT);
      await T.click();
      r.ok(got?.n === m1.split('|')[2] && T.started === 1 && T.alerts() === 0, `بعد وصولها: استئناف (المحاولة ${JSON.stringify(got)}، بدأ ${T.started}، تنبيه ${T.alerts()})`);
      r.ok(mark(T) == null, `العلامة لم تُمحَ بعد ظهور اللوحة: ${mark(T)}`);
    } catch (e) { r.ok(false, 'ردّ بطيء: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  // العلامة والمحاولة: المُعرّف يقرّر لا الوقت (المراجعة N1). ردّ ضاع (محاولتنا بمُعرّفنا) = استئناف؛ ومحاولة بمُعرّف آخر —
  // صفحة ثانية أو جهاز آخر، ولو بعد علامتنا بلحظة — = "لعبت اليوم"؛ وعلامة بلا محاولة: حديثة = "بطيء" بلا إرسال، وأقدم من
  // دقيقتين = بدء جديد (كتابة لم تُرسل قط)؛ وعلامة لحساب آخر لا تُحسب
  for (const [label, markUid, markAge, attempt, want] of [
    ['ردّ ضائع', 'me', 0, (now) => ({ t: now + 1000, n: NC }), 'start'],
    ['صفحة ثانية بعدنا بلحظة', 'me', 0, (now) => ({ t: now + 500, n: OTHER }), 'played'],
    ['جهاز آخر سبق', 'me', 0, (now) => ({ t: now - 60_000, n: OTHER }), 'played'],
    ['محاولتنا وعلامة حساب آخر', 'other', 0, (now) => ({ t: now + 1000, n: NC }), 'played'],
    ['علامة حديثة بلا محاولة', 'me', 30_000, null, 'slow'],
    ['علامة أقدم من دقيقتين بلا محاولة', 'me', 150_000, null, 'fresh'],
    ['علامة حساب آخر بلا محاولة', 'other', 0, null, 'fresh'],
    ['علامة من المستقبل بلا محاولة (ساعة الجهاز رجعت)', 'me', -60_000, null, 'fresh'],
    ['علامة الأمس الحديثة بلا محاولة (بعد منتصف الليل)', 'me@yday', 0, null, 'fresh'],
  ]) {
    const T = await mk();
    try {
      const day = T.DC.todayStr(), now = Date.now(), AT = `dailyChallenges/${day}/attempts/me`;
      const yday = new Date(Date.parse(day + 'T12:00:00Z') - 86_400_000).toISOString().slice(0, 10);
      const [mu, md] = markUid === 'me@yday' ? ['me', yday] : [markUid, day];
      try { T.H.win.localStorage.setItem('jazam-daily-pending', `${mu}|${md}|${NC}|${now - markAge}`); } catch {}
      if (attempt) T.H.fb.set(AT, attempt(now));
      const before = JSON.stringify(T.H.fb.get(AT));
      let sends = 0; T.H.fb.getWriteDelay = (p) => (p === AT ? (sends++, 0) : 0);
      await T.click();
      const after = T.H.fb.get(AT);
      const okState = want === 'start' ? T.started === 1 && T.alerts() === 0 && JSON.stringify(after) === before
        : want === 'played' ? T.started === 0 && T.alerts() === 1 && JSON.stringify(after) === before
        : want === 'slow' ? T.started === 0 && T.toasts('الاتصال بطيء') === 1 && after == null
        : T.started === 1 && typeof after?.n === 'string' && after.n !== NC;
      const ok = okState && sends === (want === 'fresh' ? 1 : 0);
      r.ok(ok, `${label}: بدأ ${T.started}، تنبيه ${T.alerts()}، بطيء ${T.toasts('الاتصال بطيء')}، كتابات ${sends}، المحاولة ${JSON.stringify(after)} (المطلوب ${want})`);
    } catch (e) { r.ok(false, label + ': ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  // سباق صفحتين (المراجعة N1): كتابتنا في الطريق وصفحة أخرى تسجّل محاولتها قبلها — تُرفض كتابتنا، والمُعرّف ليس لنا: "لعبت اليوم".
  // وعلامتنا تُمحى؛ أما علامة صفحة أخرى كتبت فوقها (محاولتها هي التي وصلت) فتبقى لها (إعادة المراجعة N1b)
  for (const otherMark of [false, true]) {
    const T = await mk();
    try {
      const day = T.DC.todayStr(), AT = `dailyChallenges/${day}/attempts/me`, OM = `me|${day}|${OTHER}|${Date.now()}`;
      T.H.fb.getWriteDelay = (p) => (p === AT ? 3000 : 0);
      T.H.doc.getElementById('daily-start-btn').click(); await T.H.settle(500, 2);
      T.H.fb.set(AT, { t: Date.now(), n: OTHER });
      if (otherMark) T.H.win.localStorage.setItem('jazam-daily-pending', OM);
      await T.H.settle(500, 8);
      r.ok(T.started === 0 && T.alerts() === 1 && T.H.fb.get(AT)?.n === OTHER && mark(T) === (otherMark ? OM : null),
        `سباق صفحتين${otherMark ? ' (علامة الأخرى بعدنا)' : ''}: بدأ ${T.started}، تنبيه ${T.alerts()}، المحاولة ${JSON.stringify(T.H.fb.get(AT))}، العلامة ${mark(T)}`);
    } catch (e) { r.ok(false, 'سباق صفحتين: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  // إعادة المراجعة N1a: صفحتان من المتصفح نفسه (العلامة مشتركة) تبدآن معاً؛ الثانية كتبت العلامة أخيراً ووصلت كتابتها أولاً —
  // الأولى تُرفض، ومحاولة الثانية ليست لها ولو طابقت العلامة: "سبقتها"، لا "سُجّلت" (كانت الصفحتان تفتحان اللوحة)
  {
    const T = await mk();
    try {
      const day = T.DC.todayStr(), AT = `dailyChallenges/${day}/attempts/me`;
      let k = 0;
      T.H.fb.getWriteDelay = (p) => (p === AT ? (k++ === 0 ? 400 : 0) : 0);
      const out = [];
      T.DC.startDailyAttempt(day).then(v => out.push(['tab1', v]));
      await T.H.settle(5, 2);
      T.DC.startDailyAttempt(day).then(v => out.push(['tab2', v]));
      await T.H.settle(100, 40);
      const m = mark(T);
      r.ok(JSON.stringify(out) === '[["tab2","ok"],["tab1","already"]]' && m != null && m.split('|')[2] === T.H.fb.get(AT)?.n,
        `صفحتان والعلامة مشتركة: ${JSON.stringify(out)}، المحاولة ${JSON.stringify(T.H.fb.get(AT))}، العلامة ${m}`);
    } catch (e) { r.ok(false, 'صفحتان: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  // إعادة المراجعة N1d: صفحتان من المتصفح نفسه (نسختان من الوحدة، والعلامة والقاعدة مشتركتان): بدء بطيء في الأولى، ثم وصلت
  // الكتابة فاستأنفتها الثانية بالعلامة وأظهرت اللوحة — الأولى لا تستأنفها مرة ثانية بما أرسلته ("لعبت اليوم")؛ وعلامة "ظهرت"
  // لمحاولة أخرى (يوم سابق أو مُعرّف آخر) لا تمنع استئناف محاولتنا
  {
    const T = await mk();
    try {
      const DC1 = T.DC, DC2 = await T.H.import('js/./dailyChallenge.js');
      const day = DC1.todayStr(), AT = `dailyChallenges/${day}/attempts/me`;
      T.H.fb.getWriteDelay = (p) => (p === AT ? 9500 : 0);
      let r1 = null; DC1.startDailyAttempt(day).then(v => { r1 = v; });
      await T.H.settle(500, 18);
      const inflight2 = await DC2.dailyStartState(day);
      await T.H.settle(500, 6); T.H.fb.getWriteDelay = null;
      const s2 = await DC2.dailyStartState(day);
      if (s2 === 'resume') DC2.dailyBoardShown(day);
      const s1 = await DC1.dailyStartState(day);
      r.ok(DC1 !== DC2 && r1 === 'slow' && inflight2 === 'pending' && s2 === 'resume' && s1 === 'played',
        `بدء بطيء وصفحتان: الأولى ${r1}، الثانية والكتابة في الطريق ${inflight2}، بعد وصولها ${s2}، ثم الأولى ${s1} (المطلوب played)`);
    } catch (e) { r.ok(false, 'صفحتان بعد بطء: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  {
    const T = await mk();
    try {
      const day = T.DC.todayStr(), now = Date.now();
      T.H.win.localStorage.setItem('jazam-daily-pending', `me|${day}|${NC}|${now}`);
      T.H.win.localStorage.setItem('jazam-daily-shown', `me|${day}|${OTHER}`);
      T.H.fb.set(`dailyChallenges/${day}/attempts/me`, { t: now + 1000, n: NC });
      await T.click();
      r.ok(T.started === 1 && T.alerts() === 0 && T.H.win.localStorage.getItem('jazam-daily-shown') === `me|${day}|${NC}`,
        `علامة "ظهرت" لمحاولة أخرى: بدأ ${T.started}، تنبيه ${T.alerts()}، العلامة ${T.H.win.localStorage.getItem('jazam-daily-shown')}`);
    } catch (e) { r.ok(false, 'ظهرت لأخرى: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  // تخزين المتصفح معطّل (وضع خاص يرمي): التحدي يبدأ، ونقرة ثانية بعد ظهور اللوحة "لعبت اليوم" (لا تعتمد على العلامات وحدها)
  {
    const T = await mk();
    try {
      Object.defineProperty(T.H.win, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
      await T.click();
      const first = T.started;
      await T.click();
      r.ok(first === 1 && T.started === 1 && T.alerts() === 1, `بلا تخزين: البدء ${first}، ثم بدأ ${T.started}، تنبيه ${T.alerts()}`);
    } catch (e) { r.ok(false, 'بلا تخزين: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  // ردّ ضائع حقيقي: الكتابة وصلت وطُبّقت، وضاع ردّها، فأعادتها الحزمة فرُفضت — محاولتنا (مُعرّف هذه الكتابة): تبدأ اللوحة.
  // ومثلها ونتيجةٌ لليوم وُجدت قبل الرفض (لعبها تبويب آخر بالعلامة): "لعبت اليوم" لا لوحة ثانية
  for (const withResult of [false, true]) {
    const T = await mk();
    try {
      const day = T.DC.todayStr(), AT = `dailyChallenges/${day}/attempts/me`;
      T.H.fb.lostReply = (p) => (p === AT ? 3000 : 0);
      await T.click(0); await T.H.settle(500, 2);
      if (withResult) T.H.fb.set(`dailyChallenges/${day}/results/me`, { result: 'loss', score: 0, opponentScore: 0, gridSize: 4, duration: 5, xp: 0, timestamp: Date.now() });
      await T.H.settle(500, 6);
      const ok = withResult ? T.started === 0 && T.alerts() === 1 : T.started === 1 && T.alerts() === 0 && T.toasts('تعذّر') === 0;
      r.ok(ok, `ردّ ضائع${withResult ? ' ونتيجة قبله' : ''}: بدأ ${T.started}، تنبيه ${T.alerts()}، فشل ${T.toasts('تعذّر')}، المحاولة ${JSON.stringify(T.H.fb.get(AT))}`);
    } catch (e) { r.ok(false, 'ردّ ضائع: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  // بقية N1: قفل المتصفح (Web Locks) — القرار والإرسال وظهور اللوحة كلها داخله: صفحة ثانية تنتظر حتى يحسم الأول
  {
    const T = await mk();
    try {
      const day = T.DC.todayStr(), AT = `dailyChallenges/${day}/attempts/me`;
      const held = []; let atRelease = null;
      Object.defineProperty(T.H.win.navigator, 'locks', { configurable: true, value: {
        // كالمتصفح: request(name, callback) أو request(name, options, callback) — وغير ذلك TypeError
        request: (name, a, b) => {
          const fn = b === undefined ? a : b, opts = b === undefined ? {} : a;
          if (typeof fn !== 'function' || (opts !== null && typeof opts !== 'object')) return Promise.reject(new TypeError('locks.request'));
          return new Promise((res, rej) => held.push({ name, opts, go: () => Promise.resolve().then(fn).then((v) => { atRelease = T.started; res(v); }, rej) }));
        } } });
      await T.click();
      const waiting = held.length === 1 && held[0].name === 'jazam-daily-start' && T.started === 0 && T.H.fb.get(AT) == null && mark(T) == null;
      held[0]?.go(); await T.H.settle(0, 20);
      const sig = typeof T.H.win.AbortSignal?.timeout !== 'function' || held[0]?.opts?.signal instanceof T.H.win.AbortSignal;
      r.ok(waiting && T.started === 1 && atRelease === 1 && sig && T.H.fb.get(AT)?.n && mark(T) == null,
        `القفل: انتظر ${waiting} (${held.map(h => h.name)})، بدأ ${T.started}، وعند تحريره ${atRelease}، المهلة ${sig}، المحاولة ${JSON.stringify(T.H.fb.get(AT))}`);
    } catch (e) { r.ok(false, 'القفل: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  // الكود قبل القواعد (قواعد بلا attempts): المحاولة تُرفض — لا يبدأ التحدي، وتنبيه بالفشل (ترتيب النشر: القواعد أولاً)
  {
    const T = await mk({ rules: C1_RULES });
    try {
      await T.click();
      r.ok(T.started === 0 && T.toasts('تعذّر بدء التحدي') === 1 && mark(T) == null, `قبل القواعد: بدأ ${T.started}، تنبيه ${T.toasts('تعذّر بدء التحدي')}، العلامة ${mark(T)}`);
      await T.click();
      r.ok(T.started === 0 && T.toasts('تعذّر بدء التحدي') === 2 && T.toasts('الاتصال بطيء') === 0, `قبل القواعد، نقرة ثانية: فشل ${T.toasts('تعذّر بدء التحدي')}، بطيء ${T.toasts('الاتصال بطيء')}`);
    } catch (e) { r.ok(false, 'قبل القواعد: ' + String(e.stack || e).split('\n')[0]); }
    T.H.close();
  }
  return r;
}

// ── (4) زر الخروج في اللعبة كاملة: تأكيد، ثم خسارة بنقاط لحظتها؛ والإلغاء يُبقي التحدي ──
// ── 3.6أ: عدّاد التحدي التالي (قرار المستخدم 2026-12-03) — ساعة الخادم تقترب من منتصف ليل UTC ──
async function dailyCountdown() {
  const r = checker('3.6أ: عدّاد "التحدي الجاي بعد" من ساعة الخادم — في النافذة ورسالة "لعبت اليوم"، وعند الصفر تُرسم النافذة بتحدي اليوم الجديد، وعدّاد واحد يتوقف حين تُغلق');
  const H = boot({ firebase: true, polyfills: true, rules: RULES });
  const real = Date.now(), MARGIN = 6000;
  const nd = new Date(real); let midnight = Date.UTC(nd.getUTCFullYear(), nd.getUTCMonth(), nd.getUTCDate() + 1);
  H.fb.serverSkew = (midnight - MARGIN) - real;     // الخادم: قبل منتصف ليل UTC بست ثوانٍ (ساعة الجهاز أيّاً كانت)
  const day = new Date(midnight - MARGIN).toISOString().slice(0, 10), next = new Date(midnight + 1000).toISOString().slice(0, 10);
  const label = d => new Date(d + 'T12:00:00Z').toLocaleDateString('ar', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const live = new Set();
  const si = H.win.setInterval.bind(H.win), ci = H.win.clearInterval.bind(H.win);
  H.win.setInterval = (fn, ms, ...a) => { const id = si(fn, ms, ...a); if (ms === 1000) live.add(id); return id; };
  H.win.clearInterval = (id) => { live.delete(id); return ci(id); };
  try {
    H.fb.set('users/me', { uid: 'me', name: 'أنا', xp: 300 }); H.fb.set('profiles/me', { name: 'أنا', photo: '', xp: 300 });
    H.fb.auth.currentUser = JSON.parse(JSON.stringify(ME));
    await H.loaded();
    const A = await H.import('js/auth.js'); A.onUserChange(() => {}); await H.settle(0, 10);
    const DC = await H.import('js/dailyChallenge.js'), UI = await H.import('js/ui/dailyChallengeUI.js');
    UI.initDailyChallengeUI({ onGameStart: () => {}, getAiPlayer: () => null });
    await H.settle(0, 10);
    const $ = id => H.doc.getElementById(id);
    const secs = () => { const m = /^⏳ التحدي الجاي بعد (\d\d):(\d\d):(\d\d)$/.exec($('daily-next')?.textContent || ''); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; };
    const base = live.size;
    $('daily-btn').click(); await H.settle(0, 20);
    r.ok(DC.todayStr() === day && secs() !== null && secs() >= 1 && secs() <= 6, `قبل منتصف الليل: اليوم ${DC.todayStr()}/${day}، العدّاد "${$('daily-next')?.textContent}"`);
    r.ok($('daily-info').querySelector('.daily-date')?.textContent === '📅 ' + label(day), `تاريخ النافذة ليس يوم التحدي: "${$('daily-info').querySelector('.daily-date')?.textContent}"`);
    r.ok(!$('daily-start-btn').disabled && live.size === base + 1, `الزر ${$('daily-start-btn').disabled ? 'معطّل' : 'مفعّل'}، عدّادات ${live.size - base}`);
    // جهاز آخر لعب تحدي اليوم والنافذة مفتوحة هنا: "ابدأ التحدي" ← رسالة "لعبت اليوم" ومعها العدّاد
    H.fb.set(`dailyChallenges/${day}/results/me`, { result: 'win', myScore: 5, oppScore: 4, duration: 60, name: 'أنا' });
    $('daily-start-btn').click(); await H.settle(0, 20);
    const al = H.errors.filter(e => e.startsWith('alert: '));
    r.ok(al.length === 1 && /^alert: لعبت التحدي اليوم — التحدي الجاي بعد 00:00:0[0-6] 📅$/.test(al[0]), `رسالة "لعبت اليوم": ${JSON.stringify(al)}`);
    $('daily-btn').click(); await H.settle(0, 20);         // فتح ثانٍ والنافذة مفتوحة: عدّاد واحد
    r.ok($('daily-start-btn').disabled && live.size === base + 1, `بعد إعادة الفتح: الزر ${$('daily-start-btn').disabled ? 'معطّل' : 'مفعّل'} (لعبت)، عدّادات ${live.size - base}`);
    // الصفر: يومٌ جديد بساعة الخادم — النافذة تُرسم وحدها: تاريخ اليوم الجديد، والزر مفعّل، والعدّاد من 24 ساعة
    for (let i = 0; i < 60 && DC.todayStr() !== next; i++) await H.settle(200, 1);
    await H.settle(300, 5);
    const s = secs();
    r.ok(DC.todayStr() === next && s !== null && s > 86_390 && s <= 86_400, `بعد الصفر: اليوم ${DC.todayStr()}/${next}، العدّاد "${$('daily-next')?.textContent}"`);
    r.ok($('daily-info').querySelector('.daily-date')?.textContent === '📅 ' + label(next) && !$('daily-start-btn').disabled && $('daily-start-btn').textContent === '🚀 ابدأ التحدي',
      `النافذة لم تتحدّث لليوم الجديد: "${$('daily-info').querySelector('.daily-date')?.textContent}"، الزر "${$('daily-start-btn').textContent}"`);
    r.ok(live.size === base + 1, `عدّادات بعد الصفر ${live.size - base} (المطلوب 1)`);
    $('close-daily-btn').click(); await H.settle(0, 5);
    const t1 = $('daily-next')?.textContent; await H.settle(1100, 1);
    r.ok(live.size === base && $('daily-next')?.textContent === t1, `بعد الإغلاق: عدّادات ${live.size - base}، النص تغيّر ${$('daily-next')?.textContent !== t1}`);
    r.ok(H.errors.filter(e => !e.startsWith('alert: ')).length === 0, 'أخطاء: ' + H.errors.filter(e => !e.startsWith('alert: ')).slice(0, 2).join(' | '));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

async function dailyExitButton() {
  const r = checker('دفعة الثغرات: زر الخروج من تحدي اليوم (اللعبة كاملة) — يسأل أولاً، والخروج خسارة بنقاط لحظتها، والتراجع يُبقي التحدي');
  const H = await bootApp({ data: { 'users/me': { uid: 'me', name: 'أنا', xp: 100 } } });
  try {
    H.win.PIXI = pixiStub();
    H.doc.getElementById('daily-btn').click(); await H.settle(0, 10);
    H.doc.getElementById('daily-start-btn').click(); await H.settle(0, 20);
    const DC = await H.import('js/dailyChallenge.js'), UI = await H.import('js/ui/dailyChallengeUI.js');
    const { state } = await H.import('js/core/state.js');
    const day = DC.todayStr(), RES = `dailyChallenges/${day}/results/me`;
    r.ok(UI.isDailyActive() === true, 'التحدي لم يبدأ (الفحص لا يختبر شيئاً)');
    const asked = [];
    H.win.confirm = (m) => { asked.push(m); return false; };
    H.doc.getElementById('restart').click(); await H.settle(0, 20);
    r.ok(asked.length === 1 && /تحدي اليوم/.test(asked[0]) && /خسارة/.test(asked[0]) && UI.isDailyActive() === true && H.fb.get(RES) == null,
      `التراجع: سؤال ${asked.length} "${asked[0] || ''}"، نشط ${UI.isDailyActive()}، نتيجة ${JSON.stringify(H.fb.get(RES))}`);
    state.scores[1] = 3; state.scores[2] = 1;
    H.win.confirm = (m) => { asked.push(m); return true; };
    H.doc.getElementById('restart').click(); await H.settle(0, 30);
    const v = H.fb.get(RES);
    r.ok(v?.result === 'loss' && v.myScore === 3 && v.oppScore === 1 && UI.isDailyActive() === false && H.fb.get('users/me/xp') === 100,
      `الخروج: ${JSON.stringify(v)}، نشط ${UI.isDailyActive()}، الخبرة ${H.fb.get('users/me/xp')}`);
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── (5) الربط الثابت: نهاية الجماعية الطبيعية في boardRenderer الحقيقي تعلّم الغرفة "منتهية" (1.16) — المحاكي يستبدل
// اللوحة ببديل (tests/sim/harness.mjs) يفعل الشيء نفسه؛ هذا يتأكد أن الحقيقي والبديل متطابقان ──
async function gapsWiring() {
  const r = checker('دفعة الثغرات (1.16): النهاية الطبيعية في boardRenderer الحقيقي تعلّم الغرفة الجماعية "منتهية"، وبديل المحاكي يفعل مثله');
  const src = fs.readFileSync(path.join(PROJECT, 'js/ui/boardRenderer.js'), 'utf8');
  const end = src.indexOf('state.gameFinished = true; // المباراة انتهت طبيعياً');
  const block = end >= 0 ? src.slice(end, src.indexOf('endGame(cfg, state.scores);', end) + 30) : '';
  r.ok(/if \(cfg\.aiMode === 'online' && cfg\.multiPlayers\) onlineManager\.markMultiFinished\(\)/.test(block),
    'boardRenderer: النهاية الطبيعية لا تعلّم الجماعية "منتهية" (أو بلا شرط أونلاين/جماعي)');
  r.ok(block.indexOf('markMultiFinished') < block.indexOf('endGame(') && src.indexOf('pushMultiMove(obj.key') < end,
    'boardRenderer: التعليم ليس بعد إرسال الحركة الأخيرة وقبل نافذة النتيجة');
  r.ok(/if \(cfg\.aiMode === 'online'\) onlineManager\.stopAgeRenewal\(\)/.test(block),
    'boardRenderer: النهاية الطبيعية لا توقف تجديد عمر الغرفة (المراجعة L1)');
  const sim = fs.readFileSync(new URL('../sim/harness.mjs', import.meta.url), 'utf8');
  r.ok(/'boardRenderer\.js':[\s\S]{0,700}cfg\.aiMode === 'online'\) onlineManager\.stopAgeRenewal\(\);[\s\S]{0,120}cfg\.aiMode === 'online' && cfg\.multiPlayers\) onlineManager\.markMultiFinished\(\)/.test(sim),
    'بديل اللوحة في المحاكي لا يفعل ما يفعله الحقيقي');
  return r;
}

// ── v41.0 (مراجعة الدفعة ع1): التحدي بلا مؤقّت مهما كانت المباراة قبله في الصفحة نفسها — كان يرث مؤقّتها فينتهي وحده
// "نفد الوقت" وتضيع محاولة اليوم ──
async function dailyNoTimer() {
  const r = checker('v41.0: تحدي اليوم بعد مباراة بمؤقّت بلا تحديث الصفحة (ضد الكمبيوتر، محلي ببنك وقت، أونلاين) — بلا مؤقّت، ولا ينتهي وحده');
  for (const kind of ['ai', 'local', 'online']) {
    const H = await bootApp({ data: { 'users/me': { uid: 'me', name: 'أنا', xp: 0 } } });
    const $ = id => H.doc.getElementById(id);
    try {
      H.win.PIXI = pixiStub(); H.win.confirm = () => true;
      const { state } = await H.import('js/core/state.js'), TT = await H.import('js/ui/turnTimer.js'), UI = await H.import('js/ui/dailyChallengeUI.js');
      if (kind === 'local') [...H.doc.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('محليون')).click();
      $('timer-toggle-row').click(); await H.settle(0, 3);
      if (kind === 'local') H.doc.querySelectorAll('#timer-mode-row .chip')[1]?.click();
      $('start-game').click(); await H.settle(20, 10);
      r.ok(TT.isTimerEnabled() === true && TT.getTimerMode() === (kind === 'local' ? 'bank' : 'perTurn'), `${kind}: المباراة قبله بمؤقّت (${TT.getTimerMode()})`);
      if (kind === 'local') TT.setBank(1, 1);
      if (kind === 'online') {   // أثر مباراة أونلاين: ساعة مركزية بقي فيها لي ثانية
        TT.initTurnTimer({ enabled: true, mode: 'bank', players: 2, bankSeconds: 180, onBankEmpty() {} });
        TT.enableCentralClock(() => Date.now(), () => { state.gameFinished = true; });
        TT.applyClockState({ currentPlayer: 1, banks: { 1: 1, 2: 100 }, turnStartAt: Date.now() });
      }
      $('restart').click(); await H.settle(20, 15);
      $('daily-btn').click(); await H.settle(0, 10); $('daily-start-btn').click(); await H.settle(10, 20);
      r.ok(UI.isDailyActive() === true && TT.isTimerEnabled() === false && H.doc.querySelectorAll('.shop-btn').length === 0,
        `${kind}: التحدي بدأ بلا مؤقّت ولا متجر (${UI.isDailyActive()}، ${TT.isTimerEnabled()}، ${H.doc.querySelectorAll('.shop-btn').length})`);
      for (let i = 0; i < 25; i++) await H.settle(100, 1);
      r.ok(UI.isDailyActive() === true && !state.gameFinished && state.currentPlayer === 1, `${kind}: بعد 2.5 ثانية بلا لعب ما زال جارياً ودوره لي (${state.gameFinished}، ${state.currentPlayer})`);
    } catch (e) { r.ok(false, kind + ' خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  return r;
}

// ── v41.1: خبرة تحدي اليوم سطر ثابت مفصّل في نافذة النتيجة الحقيقية، والإشعار العابر للترقية وحدها، وشريط الخبرة يُحدَّث ──
async function dailyXpRow() {
  const r = checker('v41.1: تحدي اليوم حتى نافذة النتيجة — سطر الخبرة المفصّل = ما زاد فعلاً، والإشعار العابر عند الترقية فقط');
  for (const [name, start] of [['بلا ترقية', 5000], ['مع ترقية', 95]]) {
    const H = await bootApp({ data: { 'users/me': { uid: 'me', name: 'أنا', xp: start } } });
    const $ = id => H.doc.getElementById(id);
    try {
      H.win.PIXI = pixiStub(); H.win.confirm = () => true;
      const DC = await H.import('js/dailyChallenge.js'), X = await H.import('js/xp.js'), G = await H.import('js/ui/gameEnd.js');
      const c = DC.getDailyConfig(), base = X.calcXP({ mode: 'ai', result: 'win', aiDifficulty: c.difficulty, gridSize: c.gridSize }), sum = base + X.XP_RULES.daily.win, sq = (c.gridSize - 1) ** 2;
      const lvUp = X.getLevelFromXP(start + sum).current.level > X.getLevelFromXP(start).current.level;
      $('daily-btn').click(); await H.settle(0, 10); $('daily-start-btn').click(); await H.settle(10, 20);
      const barBefore = $('xp-text').textContent;
      const now0 = H.win.Date.now; H.win.Date.now = () => now0.call(H.win.Date) + 90_000;   // لُعب 90 ثانية (القواعد ترفض فوزاً في أقل من 5 ثوانٍ)
      await G.endGame({ aiMode: 'ai', aiDifficulty: c.difficulty, online: false, rows: c.gridSize, cols: c.gridSize, players: 2, multiPlayers: null, colors: ['#f00', '#00f'] }, { 1: sq, 2: 0 });
      await H.settle(0, 30); for (let i = 0; i < 20; i++) await H.settle(100, 2);
      const row = H.doc.querySelector('#winner-details .xp-row')?.textContent;
      r.ok(row === `⭐ +${sum} خبرة (${base} للفوز + 20 للتحدي)` && Number(H.fb.get('users/me/xp')) === start + sum, `${name}: السطر "${row}"، والخبرة ${start} ← ${H.fb.get('users/me/xp')}`);
      r.ok(!!$('xp-gain-popup') === lvUp && lvUp === (start === 95), `${name}: الإشعار العابر ${lvUp ? 'يجب أن يظهر' : 'يجب ألا يظهر'} (${!!$('xp-gain-popup')})`);
      if (!lvUp) r.ok($('xp-text').textContent !== barBefore, `${name}: شريط الخبرة محدَّث (${barBefore} ← ${$('xp-text').textContent})`);
      r.ok(H.errors.length === 0, `${name}: أخطاء ${JSON.stringify(H.errors).slice(0, 200)}`);
    } catch (e) { r.ok(false, name + ' خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  return r;
}

export const DAILY_ALL = [dailyXpRow, dailyNoTimer, dailyGenerator, dailyAiSeed, dailyAttemptUI, dailyCountdown, dailyExitButton, gapsWiring];
