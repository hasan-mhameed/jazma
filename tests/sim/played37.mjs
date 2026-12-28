// 3.7 (الخبرة بقدر ما لُعب، والوقوف بلا لعب) وبقية 3.4 (نفاد الوقت في الجماعي يُعلن من الخادم) — v41.0
import vm from 'node:vm';
import fs from 'node:fs';
import { World, clock, PROJECT } from './harness.mjs';
import { loadGameEnd } from './results.mjs';

const SEC = 1000;
const waitFor = async (w, cond, ms = 40000) => { for (let t = 0; t < ms && !cond(); t += 100) await w.run(100); return cond(); };
function suite(title) {
  const r = { title, pass: 0, fail: 0, known: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } if (r.verbose) console.log((cond ? '  ✅ ' : '  ❌ ') + msg); };
  return r;
}
const noErr = (r, w) => r.ok(w.errors.length === 0, 'بلا أخطاء JS' + (w.errors[0] ? ': ' + w.errors[0].slice(0, 150) : ''));
const noDeny = (r, w, label = '') => { const d = w.server.denied; r.ok(d.length === 0, `${label}لا رفض من القواعد` + (d[0] ? `: ${d[0].who} ${d[0].op} ${d[0].path}` : '')); };
const endsOf = (c, kind) => c.ends.filter(e => e.kind === kind);
const room = (w, code) => w.server.getAt(`rooms/${code}`) || {};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ═════════ الوحدات الحقيقية ═════════
const XP_SRC = fs.readFileSync(PROJECT + '/js/xp.js', 'utf8');
const XP_PURE = XP_SRC.slice(XP_SRC.indexOf('export const XP_RULES'), XP_SRC.indexOf('// ── جلب XP الحالي'));
async function evalMod(src, linker = () => { throw new Error('no import'); }, g = {}) {
  const ctx = vm.createContext({ console, ...g }); g.ctx = ctx;
  const m = new vm.SourceTextModule(src, { context: ctx });
  await m.link(linker); await m.evaluate(); return m.namespace;
}
const realXP = () => evalMod(XP_PURE);
const realPlayed = async () => (await evalMod(fs.readFileSync(PROJECT + '/js/core/matchResult.js', 'utf8'))).playedFraction;

// ── 1) جدول الخبرة بعد القرارات، وضربها بما لُعب ──
export async function xpTable(verbose = false) {
  const r = suite('3.7: calcXP — ثنائي، جماعي 30/20/10 والأخير 0، تعادل القمة 25، المحلي 0، وبقدر ما لُعب'); r.verbose = verbose;
  const { calcXP } = await realXP(), playedFraction = await realPlayed();
  const x = o => calcXP({ gridSize: 4, players: 2, rank: 1, ...o });
  r.ok(x({ mode: 'online', result: 'win' }) === 25 && x({ mode: 'online', result: 'draw' }) === 12 && x({ mode: 'online', result: 'loss' }) === 0, 'الثنائي أونلاين كما كان: 25 / 12 / 0');
  r.ok(same(['easy', 'medium', 'nightmare'].map(d => x({ mode: 'ai', result: 'win', aiDifficulty: d })), [10, 20, 40])
    && same(['easy', 'medium', 'nightmare'].map(d => x({ mode: 'ai', result: 'draw', aiDifficulty: d })), [5, 10, 20]), 'ضد الكمبيوتر كما كان');
  r.ok(x({ mode: 'online', result: 'win', gridSize: 5 }) === 30 && x({ mode: 'online', result: 'win', gridSize: 6 }) === 35
    && x({ mode: 'ai', result: 'draw', aiDifficulty: 'easy', gridSize: 6 }) === 10 && x({ mode: 'online', result: 'win', gridSize: 3 }) === 25, 'زيادة حجم اللوحة كما كانت');
  // الجماعي أونلاين
  const m = (rank, players, o = {}) => x({ mode: 'online', players, rank, result: rank === 1 ? 'win' : 'loss', ...o });
  r.ok(m(1, 3) === 30 && m(2, 3) === 20 && m(3, 3, { last: true }) === 0, `3 لاعبين: 30 / 20 / 0 (${[m(1, 3), m(2, 3), m(3, 3, { last: true })]})`);
  r.ok(m(3, 4) === 10 && m(4, 4, { last: true }) === 0, '4 لاعبين: الثالث 10 والأخير 0');
  r.ok(x({ mode: 'online', players: 3, rank: 1, result: 'draw' }) === 25, 'تعادل على القمة: 25 لكل منهم (أكثر من الثاني)');
  r.ok(m(2, 3, { last: true }) === 0, 'تعادل على المركز الأخير: 0');
  r.ok(m(3, 4, { exited: true }) === 0 && m(2, 3, { exited: true }) === 0, 'خرج من المباراة: 0 ولو لم يكن الأخير');
  r.ok(m(1, 3, { gridSize: 6 }) === 40 && m(2, 3, { gridSize: 6 }) === 20, 'زيادة الحجم للفائز وحده في الجماعي');
  // المحلي
  r.ok(['win', 'draw', 'loss'].every(q => [4, 6].every(gridSize => x({ mode: 'local', result: q, gridSize }) === 0 && x({ mode: 'multi', result: q, players: 3, gridSize }) === 0)), 'المحلي (اثنان أو أكثر): بلا خبرة، ولا زيادة حجم اللوحة');
  // بقدر ما لُعب — أمثلة التصميم (4×4: 24 خطاً)
  const p = n => playedFraction(n, 4, 4);
  const duo = n => x({ mode: 'online', result: 'win', played: p(n) });
  r.ok(same([0, 10, 18, 20, 24].map(duo), [0, 10, 19, 21, 25]), `0 / 10 / 18 / 20 / 24 خطاً ← ${[0, 10, 18, 20, 24].map(duo)}`);
  r.ok(m(1, 3, { played: 0.5 }) === 15, 'آخر الباقين في الجماعي: بالنسبة نفسها');
  r.ok(x({ mode: 'online', result: 'win', played: 7 }) === 25 && x({ mode: 'online', result: 'win', played: -1 }) === 0, 'النسبة لا تتجاوز 0 و1');
  // خطوط اللوحة كما يبنيها boardRenderer: rows نقاط × cols نقاط
  for (const [n, t] of [[3, 12], [4, 24], [5, 40], [6, 60]]) r.ok(playedFraction(t, n, n) === 1 && playedFraction(t - 1, n, n) < 1, `${n}×${n}: ${t} خطاً`);
  r.ok(playedFraction(99, 3, 3) === 1, 'النسبة لا تتجاوز اللوحة');
  r.ok(playedFraction(5, undefined, 4) === 0 && playedFraction(NaN, 4, 4) === 0, 'مدخلات ناقصة: 0 لا NaN');
  return r;
}

// ── v41.1 (قرارك 2026-12-27/28): الخبرة سطر ثابت في نافذة النتيجة لكل من كسبها، وتحدي اليوم يفصّل الرقم ──
export async function xpRow411(verbose = false) {
  const r = suite('v41.1: سطر الخبرة الثابت في نافذة النتيجة — الثنائي والجماعي (كل مركز) والكمبيوتر والمحلي وتحدي اليوم'); r.verbose = verbose;
  const row = e => e.noteRows().filter(t => /خبرة/.test(t));
  const one = async (cfg, scores, daily) => { const e = await env(daily); await e.ns.endGame(cfg, scores, false); await e.flush(); await e.flush(); return row(e); };
  const mp = (...a) => Object.fromEntries(a.map(([uid, num, name, out]) => [uid, { name, num, uid, active: !out, ...(out ? { outReason: out, outAt: 1000 } : {}) }]));
  const mcfg = (me, players, n = 3, size = 4) => ({ aiMode: 'online', online: true, rows: size, cols: size, colors: COLORS, players: n, onlinePlayerNum: me, multiPlayers: players, onlinePlayerNames: Object.fromEntries(Object.values(players).map(p => [p.num, p.name])) });
  r.ok(same(await one(duoCfg(1), { 1: 5, 2: 4 }), ['⭐ +25 خبرة']), 'ثنائي: الفائز');
  r.ok(same(await one(duoCfg(2), { 1: 5, 2: 4 }), []), 'ثنائي: الخاسر بلا سطر خبرة');
  r.ok(same(await one({ ...duoCfg(1), rows: 3, cols: 3 }, { 1: 2, 2: 2 }), ['⭐ +12 خبرة']), 'ثنائي: التعادل');
  const full = mp(['a', 1, 'أ'], ['b', 2, 'ب'], ['c', 3, 'ج'], ['d', 4, 'د']), got = [];
  for (const me of [1, 2, 3, 4]) got.push((await one(mcfg(me, full, 4), { 1: 4, 2: 3, 3: 2, 4: 0 }))[0] || null);
  r.ok(same(got, ['⭐ +30 خبرة', '⭐ +20 خبرة', '⭐ +10 خبرة', null]), `جماعي من أربعة: ${JSON.stringify(got)}`);
  const ai = (d, n = 4) => ({ aiMode: 'ai', aiDifficulty: d, rows: n, cols: n, colors: COLORS, players: 2 });
  r.ok(same(await one(ai('nightmare', 6), { 1: 20, 2: 5 }), ['⭐ +50 خبرة']), 'الكمبيوتر الصعب 6×6: 50');
  r.ok(same(await one({ aiMode: 'human', rows: 4, cols: 4, colors: COLORS, players: 2, localPlayerNames: { 1: 'أ', 2: 'ب' } }, { 1: 5, 2: 4 }), []), 'محلي: بلا سطر');
  const D = (res) => ({ token: { date: 'x', startTime: 0 }, res });
  r.ok(same(await one(ai('nightmare', 6), { 1: 20, 2: 5 }, D({ gained: 70, base: 50, bonus: 20 })), ['⭐ +70 خبرة (50 للفوز + 20 للتحدي)']), 'تحدي اليوم: فوز مفصّل');
  r.ok(same(await one(ai('easy', 5), { 1: 8, 2: 8 }, D({ gained: 17, base: 7, bonus: 10 })), ['⭐ +17 خبرة (7 للتعادل + 10 للتحدي)']), 'تحدي اليوم: تعادل مفصّل');
  r.ok(same(await one(ai('easy', 5), { 1: 3, 2: 13 }, D({ gained: 5, base: 0, bonus: 5 })), ['⭐ +5 خبرة (لإكمال تحدي اليوم)']), 'تحدي اليوم: الخاسر يرى خبرته');
  r.ok(same(await one(ai('easy', 5), { 1: 13, 2: 3 }, D(null)), []), 'تحدي اليوم لم تُحفظ نتيجته (مسجّلة من قبل أو انقطاع): لا سطر خبرة');
  return r;
}

// ── 2) نافذة النتيجة الحقيقية (gameEnd.js) لكل سبب نهاية ──
const COLORS = ['#1', '#2', '#3', '#4'];
const duoCfg = (me = 1) => ({ aiMode: 'online', online: true, rows: 4, cols: 4, colors: COLORS, players: 2, onlinePlayerNum: me, onlineOpponentUid: 'opp', multiPlayers: null, onlinePlayerNames: { 1: 'أحمد', 2: 'باسل' } });
async function env(daily = null) {
  const e = await loadGameEnd({ stubs: { ...(daily ? { 'dailyChallengeUI.js': `export function isDailyActive() { return false; } export function takeDailyToken() { return ${JSON.stringify(daily.token)}; } export async function finishDailyChallenge() { return ${JSON.stringify(daily.res)}; }` } : {}), 'xp.js': XP_PURE + '\nexport async function addXP(n) { globalThis.__calls.push(["addXP", n]); return n > 0 ? { gained: n } : null; }' } });
  e.xp = () => e.calls.filter(c => c[0] === 'addXP').map(c => c[1]);
  e.coins = () => e.calls.filter(c => c[0] === 'coins').length;
  e.lines = n => { e.state.lines = new Set(Array.from({ length: n }, (_, i) => 'l' + i)); };
  e.flush = () => new Promise(res => setImmediate(() => setImmediate(res)));
  return e;
}
export async function endingsByReason(verbose = false) {
  const r = suite('3.7: نافذة النهاية الحقيقية — كل سبب نهاية قبل اكتمال اللوحة بنسبتها، والسجل فوز كامل، والعملات الضائعة تُقال'); r.verbose = verbose;
  for (const [why, args] of [['انسحب', [true, null, { 2: 'انسحب' }]], ['انقطع', [true, null, { 2: 'انقطع' }]], ['نفد وقته', [true, 2, null]]]) {
    for (const [n, want, row] of [[0, 0, 'بلا خبرة — انتهت قبل أن تُلعب'], [10, 10, '+10 خبرة (لُعب 42% من اللوحة)'], [23, 24, '+24 خبرة (لُعب 96% من اللوحة)']]) {
      const e = await env(); e.lines(n); e.setMatchCoins(6);
      await e.ns.endGame(duoCfg(1), { 1: 1, 2: 4 }, ...args, {}); await e.flush();
      const o = e.view();
      r.ok(same(e.xp(), [want]) && e.noteRows().some(t => t.includes(row)), `${why} بعد ${n} خطاً: خبرة ${e.xp()} (${want}) — "${e.noteRows()[0]}"`);
      r.ok(same(o.calls.find(c => c[0] === 'online')?.slice(0, 2), ['online', 'win']) && o.calls.some(c => c[0] === 'streak' && c[1] === 'win') && e.coins() === 1 && !e.noteRows().some(t => /ضاعت/.test(t)),
        `${why} بعد ${n}: فوز كامل في السجل والسلسلة، وعملاتي محفوظة`);
    }
  }
  // النهاية الطبيعية: كاملة دائماً — ولو صُفّرت خطوط اللوحة (خروج سريع) — وبلا سطر خبرة إضافي
  { const e = await env(); e.lines(0);
    await e.ns.endGame(duoCfg(1), { 1: 5, 2: 4 }, false); await e.flush();
    r.ok(same(e.xp(), [25]) && e.noteRows().filter(t => /خبرة/.test(t)).join() === '⭐ +25 خبرة', `اكتملت: 25 كاملة وسطرها بلا نسبة (${e.xp()}، ${e.noteRows()})`); }
  // لقطة النسبة لحظة النهاية: النافذة بعد 800ms ومن خرج خلالها صفّر اللوحة
  { const e = await env(); e.lines(12); const played = e.ns.playedNow(duoCfg(1)); e.lines(0);
    await e.ns.endGame(duoCfg(1), { 1: 1, 2: 0 }, true, 2, null, { played }); await e.flush();
    r.ok(same(e.xp(), [13]), `اللقطة (12 من 24) لا اللوحة المصفّرة: ${e.xp()}`); }
  // الخاسر: 0 بلا سطر خبرة، ونفاد وقت عادي يحفظ عملاته
  { const e = await env(); e.lines(12); e.setMatchCoins(9);
    await e.ns.endGame(duoCfg(1), { 1: 3, 2: 0 }, true, 1, null, {}); await e.flush();
    r.ok(same(e.xp(), [0]) && e.coins() === 1 && e.noteRows().length === 0, `نفد وقتي وأنا ألعب: خسارة، وعملاتي محفوظة (${e.xp()}، ${e.coins()})`); }
  // وقفتُ بلا لعب / انقطعتُ ولم أعد (الثنائي): عملاتي تضيع، والنافذة تقول كم ولماذا
  for (const [why, txt] of [['idle', /ضاعت 9 عملة.*الوقوف بلا لعب حتى نفاد الوقت يُحسب انسحاباً/], ['dropped', /ضاعت 9 عملة.*الانقطاع بلا عودة يُحسب انسحاباً/]]) {
    const e = await env(); e.lines(12); e.setMatchCoins(9);
    await e.ns.endGame(duoCfg(1), { 1: 3, 2: 0 }, true, null, { 1: 'x' }, { loseCoins: why }); await e.flush();
    r.ok(e.coins() === 0 && e.noteRows().some(t => txt.test(t)), `${why}: لا عملات، و"${e.noteRows().join(' | ')}"`);
    e.ns.resetMatchTimer(); e.setMatchCoins(3); e.lines(24);
    await e.ns.endGame(duoCfg(1), { 1: 5, 2: 4 }, false); await e.flush();
    r.ok(e.coins() === 1, `${why}: المباراة التالية تحفظ عملاتها (لا أثر باقٍ)`);
  }
  { const e = await env(); e.lines(12); e.setMatchCoins(0);
    await e.ns.endGame(duoCfg(1), { 1: 3, 2: 0 }, true, null, { 1: 'x' }, { loseCoins: 'idle' }); await e.flush();
    r.ok(!e.noteRows().some(t => /ضاعت/.test(t)), 'لا جواهر عنده: لا سطر "ضاعت 0"'); }
  // خروجي من الجماعي بنفاد الوقت: واقف / يلعب
  const mp = (...a) => Object.fromEntries(a.map(([uid, num, name, out]) => [uid, { name, num, uid, active: !out, ...(out ? { outReason: out, outAt: 1000 } : {}) }]));
  const mcfg = (me, players, n = 3) => ({ aiMode: 'online', online: true, rows: 4, cols: 4, colors: COLORS, players: n, onlinePlayerNum: me, multiPlayers: players, onlinePlayerNames: Object.fromEntries(Object.values(players).map(p => [p.num, p.name])) });
  for (const [idle, lost, commits] of [[true, 6, 0], [false, 0, 1]]) {
    const e = await env(); e.setMatchCoins(6); e.lines(10);
    const rec = e.ns.recordElimination(mcfg(3, mp(['a', 1, 'أ'], ['b', 2, 'ب'], ['c', 3, 'ج', 'time'])), { 1: 1, 2: 1, 3: 4 }, 'time', { idle });
    await rec.recorded; await e.flush();
    r.ok(rec.lost === lost && e.coins() === commits && same(e.xp(), [0]), `الجماعي، نفد وقتي ${idle ? 'واقفاً' : 'وأنا ألعب'}: ضاع ${rec.lost}، تثبيت العملات ${e.coins()}، خبرة ${e.xp()}`);
  }
  // خرجتُ وأنا الثاني من أربعة: 0 (لا 20)
  { const e = await env(); e.lines(10); const rec = e.ns.recordElimination(mcfg(2, mp(['a', 1, 'أ'], ['b', 2, 'ب', 'time'], ['c', 3, 'ج'], ['d', 4, 'د']), 4), { 1: 1, 2: 3, 3: 0, 4: 0 }, 'time', {}); await rec.recorded; await e.flush();
    r.ok(same(e.xp(), [0]), `خرجتُ بنفاد الوقت وأنا صاحب أعلى نقاط: ${e.xp()}`); }
  { const e = await env(); e.lines(24); await e.ns.endGame(mcfg(2, mp(['a', 1, 'أ'], ['b', 2, 'ب', 'time'], ['c', 3, 'ج'], ['d', 4, 'د', 'left']), 4), { 1: 5, 2: 3, 3: 1, 4: 0 }, false); await e.flush();
    r.ok(same(e.xp(), [0]), `النهاية وأنا خارج بنقاط الثاني: ${e.xp()}`); }
  // الجماعي بنهاية طبيعية: خبرة كل مركز عبر gameEnd الحقيقي (mode يبقى 'online' فلا يتوقف إنجاز "أول أونلاين")
  const full = mp(['a', 1, 'أ'], ['b', 2, 'ب'], ['c', 3, 'ج'], ['d', 4, 'د']);
  const got = [];
  for (const me of [1, 2, 3, 4]) { const e = await env(); await e.ns.endGame(mcfg(me, full, 4), { 1: 4, 2: 3, 3: 2, 4: 0 }, false); await e.flush(); got.push(e.xp()[0]); if (me === 2) r.ok(e.calls.some(c => c[0] === 'ach' && c[1] === 'online') && e.calls.some(c => c[0] === 'streak' && c[1] === 'loss'), 'الثاني: إنجازات "أونلاين" وسلسلته تنكسر كما كانت'); }
  r.ok(same(got, [30, 20, 10, 0]), `أربعة: ${got}`);
  { const g = []; for (const me of [1, 2, 3]) { const e = await env(); await e.ns.endGame(mcfg(me, mp(['a', 1, 'أ'], ['b', 2, 'ب'], ['c', 3, 'ج', 'time'])), { 1: 4, 2: 3, 3: 2 }, false); await e.flush(); g.push(e.xp()[0]); }
    r.ok(same(g, [30, 20, 0]), `ثلاثة وخرج الثالث، واكتملت: الثاني ليس الأخير (${g})`); }
  { const g = []; for (const me of [1, 2, 3]) { const e = await env(); await e.ns.endGame(mcfg(me, mp(['a', 1, 'أ'], ['b', 2, 'ب'], ['c', 3, 'ج'])), { 1: 4, 2: 4, 3: 1 }, false); await e.flush(); g.push(e.xp()[0]); }
    r.ok(same(g, [25, 25, 0]), `تعادل على القمة: ${g}`); }
  { const e = await env(); e.lines(6); await e.ns.endGame(mcfg(1, mp(['a', 1, 'أ'], ['b', 2, 'ب', 'left'], ['c', 3, 'ج', 'dropped'])), { 1: 0, 2: 1, 3: 0 }, true, null, null, {}); await e.flush();
    r.ok(same(e.xp(), [8]) && e.noteRows().some(t => t.includes('لُعب 25%')), `آخر الباقين بعد ربع اللوحة: ${e.xp()} (30 × 25%)`); }
  { const e = await env(); await e.ns.endGame({ aiMode: 'human', rows: 4, cols: 4, colors: COLORS, players: 2, localPlayerNames: { 1: 'أ', 2: 'ب' } }, { 1: 5, 2: 4 }, false); await e.flush();
    r.ok(same(e.xp(), [0]) && e.calls.some(c => c[0] === 'local' && c[1] === 'win') && e.calls.some(c => c[0] === 'history'), 'المحلي: لا خبرة، والسجل والإحصائيات كما كانت'); }
  return r;
}

// ── 3) المؤقّت الحقيقي (turnTimer.js): الوقوف، والتحذير، ومباراة بعد أونلاين ──
async function timerEnv() {
  let now = 1e9, id = 0; const timers = [];
  const g = { console, document: { getElementById: () => null, createElement: () => ({ classList: { add() {}, remove() {}, toggle() {} }, style: {} }), body: { appendChild() {} } },
    setInterval: (f, ms) => { const t = { id: ++id, f, ms, next: now + ms }; timers.push(t); return t.id; },
    clearInterval: i => { const k = timers.findIndex(t => t.id === i); if (k >= 0) timers.splice(k, 1); } };
  const ctx = vm.createContext(g);
  const S = { 'audioManager.js': 'export const audioManager = {};', 'state.js': 'export const state = { currentPlayer: 1 };', 'powers.js': 'export function getEffect() {} export function clearEffect() {}' };
  const mods = {}; const get = k => mods[k] ??= new vm.SourceTextModule(S[k] ?? fs.readFileSync(PROJECT + '/js/ui/turnTimer.js', 'utf8'), { context: ctx, identifier: k });
  const m = get('turnTimer.js'); await m.link(s => get(s.split('?')[0].split('/').pop())); await m.evaluate();
  const e = { T: m.namespace, state: get('state.js').namespace.state, audio: get('audioManager.js').namespace.audioManager, warns: [], empty: [], now: () => now, timers };
  e.run = sec => { const end = now + Math.round(sec * 1000); for (;;) { const t = timers.slice().sort((a, b) => a.next - b.next)[0]; if (!t || t.next > end) break; now = t.next; t.next += t.ms; t.f(); } now = end; };
  e.online = (me = 1, bank = 180) => { e.T.initTurnTimer({ enabled: true, mode: 'bank', players: 2, bankSeconds: bank, onBankEmpty() {} }); e.T.enableCentralClock(() => now, p => e.empty.push(p)); e.T.trackIdle(me, l => e.warns.push(l)); };
  e.clk = {}; e.clock = o => { e.clk = { ...e.clk, ...o }; e.T.applyClockState(JSON.parse(JSON.stringify(e.clk))); };
  e.turn = (p, banks) => { e.state.currentPlayer = p; e.clock({ currentPlayer: p, turnStartAt: now, ...(banks ? { banks } : {}) }); e.T.startTurnTimer(); };
  return e;
}
export async function idleRule(verbose = false) {
  const r = suite('3.7: الوقوف بلا لعب (turnTimer.js الحقيقي) — 60 ثانية منذ آخر فعل، والتحذير قبل 30، وما لا يُعدّ وقوفاً'); r.verbose = verbose;
  let e;
  // الحدّ
  for (const [bank, want] of [[60, true], [59, false], [180, true], [5, false]]) {
    e = await timerEnv(); e.online(1); e.turn(1, { 1: bank, 2: 180 }); e.run(bank + 1);
    r.ok(same(e.empty, [1]) && e.T.wasIdle() === want, `بدأ دوري وعندي ${bank} ثانية ولم ألعب: ${want ? 'واقف' : 'نفاد عادي'} (${e.T.wasIdle()})`);
  }
  // ع1: سلسلة مربعات تنتهي بالنفاد — الساعة لا تُكتب مع إكمال المربعات
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 65, 2: 180 });
  for (let i = 0; i < 6; i++) { e.run(10); e.T.noteMyAct(); e.T.stopTurnTimer(); e.T.startTurnTimer(); }
  e.run(6); r.ok(same(e.empty, [1]) && e.T.wasIdle() === false, 'ألعب سلسلة مربعات ونفد وقتي في آخرها: ليس وقوفاً (بنك بداية الدور 65)');
  // خط واحد ثم وقوف 60 فأكثر: واقف
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 100, 2: 180 }); e.run(20); e.T.noteMyAct(); e.run(81);
  r.ok(e.T.wasIdle() === true, 'خط ثم وقوف 80 ثانية: واقف');
  // ع2: الجماعي يكتب بنكي صفراً وينقل الدور قبل التسجيل
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 90, 2: 180 }); e.run(91); e.clock({ banks: { 1: 0, 2: 180 }, currentPlayer: 2, turnStartAt: e.now() });
  r.ok(e.T.wasIdle() === true, 'بعد كتابة بنكي صفراً ونقل الدور: ما زال معروفاً أني كنت واقفاً');
  // حدث ساعة لا يمسّ دوري (رصيد غياب لاعب آخر) لا يعيد العدّ إلى بداية الدور
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 70, 2: 180 }); e.run(30); e.T.noteMyAct(); e.clock({ budget: { 2: 60000 } }); e.run(41);
  r.ok(e.T.wasIdle() === false, 'حدث ساعة لا يخصّ دوري لا يرجع العدّ (كان بقي 40 عند آخر خط)');
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 70, 2: 180 }); e.run(20); e.clock({ budget: { 2: 60000 } }); e.run(51);
  r.ok(e.T.wasIdle() === true, 'وقفتُ 70 ثانية ووصل خلالها حدث ساعة لا يخصّني: ما زلتُ واقفاً');
  e = await timerEnv(); e.online(1); e.turn(2, { 1: 90, 2: 180 }); e.turn(1); e.run(91);
  r.ok(e.T.wasIdle() === true, 'بدأ دوري بعد دور غيري في اللحظة نفسها: العدّ بدأ');
  // انقطعتُ وعدت: العدّ من لحظة العودة
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 100, 2: 180 }); e.run(50); e.clock({ pausedAt: e.now(), banks: { 1: 50, 2: 180 } }); e.run(20); e.clock({ pausedAt: null, turnStartAt: e.now() }); e.T.startTurnTimer(); e.run(51);
  r.ok(same(e.empty, [1]) && e.T.wasIdle() === false, 'غبتُ وعدتُ وبقي لي 50: ليس وقوفاً');
  // شراء وقت: العدّ من الشراء
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 80, 2: 180 }); e.run(40); e.T.noteMyAct(); e.clock({ banks: { 1: 45, 2: 180 }, turnStartAt: e.now() }); e.run(46);
  r.ok(e.T.wasIdle() === false, 'اشتريتُ وقتاً ثم نفد: العدّ من الشراء');
  // صفحة جديدة رجعت لوسط الدور: من لحظة الرجوع لا من بنك بداية الدور
  e = await timerEnv(); e.online(1); e.state.currentPlayer = 1; e.clock({ currentPlayer: 1, turnStartAt: e.now() - 60000, banks: { 1: 100, 2: 180 } }); e.run(41);
  r.ok(same(e.empty, [1]) && e.T.wasIdle() === false, 'رجعتُ بصفحة جديدة وبقي 40 من 100: ليس وقوفاً');
  // المشاهد وغيري
  e = await timerEnv(); e.online(null); e.turn(1, { 1: 90, 2: 180 }); e.run(91); r.ok(e.T.wasIdle() === false && e.warns.length === 0, 'المشاهد: لا وقوف ولا تحذير');
  e = await timerEnv(); e.online(2); e.turn(1, { 1: 90, 2: 180 }); e.run(91); r.ok(e.T.wasIdle() === false && e.warns.length === 0, 'خصمي الواقف: لا يُحسب عليّ ولا تحذير عندي');
  // التحذير
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 90, 2: 180 }); e.run(59); r.ok(e.warns.length === 0, 'قبل آخر 30 ثانية: لا تحذير');
  e.run(2); r.ok(e.warns.at(-1) <= 30 && e.warns[0] === 30, `يظهر عند 30 (${e.warns[0]})`);
  e.run(10); const before = e.warns.at(-1); e.T.noteMyAct(); r.ok(before < 25 && e.warns.at(-1) === null, 'عدّ تنازلي، ويختفي مع أول فعل');
  const n = e.warns.length; e.run(5); r.ok(e.warns.length === n, 'ولا يعود بعده (بقي أقل من 60)');
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 50, 2: 180 }); e.run(51); r.ok(e.warns.length === 0, 'من لن يخسر شيئاً (بدأ بأقل من 60): لا تحذير');
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 90, 2: 180 }); e.run(91); r.ok(e.warns.at(-1) === null, 'نفد وقتي: التحذير يختفي');
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 90, 2: 180 }); e.run(65); const shown = e.warns.at(-1); e.T.stopTurnTimer(); r.ok(shown > 0 && e.warns.at(-1) === null, 'انتهت المباراة (خرج خصمي) والتحذير ظاهر: يختفي');
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 90, 2: 180 }); e.run(65); e.clock({ pausedAt: e.now(), banks: { 1: 25, 2: 180 } }); r.ok(e.warns.at(-1) === null, 'ساعتي أُوقفت (انقطعت): لا تحذير');
  // النفاد ينتظر الخادم (الجماعي): كل حدث ساعة يعيد العدّاد فيبلّغ من جديد — والصوت مرة واحدة لكل دور
  { e = await timerEnv(); let snd = 0; e.audio.playTimeout = () => { snd++; }; e.online(1); e.turn(1, { 1: 5, 2: 180 }); e.run(6);
    for (let k = 0; k < 3; k++) { e.clock({ budget: { 2: 60000 - k } }); e.run(1); }
    const calls = e.empty.length; e.turn(2, { 1: 0, 2: 3 }); e.run(4);
    r.ok(calls === 4 && snd === 2, `صوت النفاد مرة لكل دور (${calls} تبليغات في دوري، ${snd} صوتان لدورين)`); }
  // مباراة جديدة لا ترث
  e = await timerEnv(); e.online(1); e.turn(1, { 1: 90, 2: 180 }); e.run(91); e.online(1); r.ok(e.T.wasIdle() === false, 'مباراة جديدة: لا أثر من السابقة');
  return r;
}
export async function timerAfterOnline(verbose = false) {
  const r = suite('المؤقّت بعد مباراة أونلاين بلا تحديث الصفحة: عدّاد الـ15 ثانية بسرعته، والمحلية ببنك وقت لا تنتهي فوراً'); r.verbose = verbose;
  const e = await timerEnv(); const T = e.T;
  e.online(1); e.turn(2, { 1: 180, 2: 180 }); e.run(30); T.stopTurnTimer();
  let at = null; const t0 = e.now();
  T.initTurnTimer({ enabled: true, mode: 'perTurn', players: 2, onTimeout: () => { at = e.now(); } }); T.startTurnTimer(); e.run(20);
  r.ok(at - t0 === 15000, `ضد الكمبيوتر: الدور ${(at - t0) / 1000} ثانية (كان 3.75)`); T.stopTurnTimer();
  e.online(1); e.turn(2, { 1: 180, 2: 180 }); e.run(200); T.stopTurnTimer(); e.empty.length = 0;
  const local = []; const t1 = e.now(); e.state.currentPlayer = 1;
  T.initTurnTimer({ enabled: true, mode: 'bank', players: 2, bankSeconds: 180, onBankEmpty: p => local.push([p, e.now() - t1]) }); T.startTurnTimer(); e.run(100);
  r.ok(local.length === 0 && e.empty.length === 0 && T.getBank(1) === 80, `محلية ببنك وقت: بعد 100 ثانية بقي ${T.getBank(1)} (كانت تنتهي فوراً)`);
  e.run(81); r.ok(same(local, [[1, 180000]]), `وتنتهي بعد 180 ثانية (${JSON.stringify(local)})`);
  return r;
}

// ── 4) الجماعي: نفاد الوقت يُعلن ويُنقل الدور بعد اعتماد الخادم ──
async function multi3(w) {
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
  A.createCodeRoom(3); await w.run(400);
  const code = A.codeShown();
  B.joinCode(code); await w.run(600); C.joinCode(code); await w.run(800);
  A.startCode();
  await waitFor(w, () => A.matches.length && B.matches.length && C.matches.length, 8000);
  await w.run(12 * SEC);
  A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 3, bankLeft: 170, clock: true })); await w.run(1200);
  return { A, B, C, code };
}
// كما تستدعيه main.js من عدّاد كل صفحة لحظة يصل الصفر
function bankEmpty(c, p, log) {
  const seats = () => Object.values(c.mods.config.multiPlayers || {}).filter(q => q.active !== false && q.num !== p).map(q => q.num).sort();
  return c.safe(() => c.mods.og.multiBankEmpty(p, { nextAfter: () => seats().find(n => n > p) ?? seats()[0], showTurn: n => { c.mods.state.currentPlayer = n; log?.push(n); } }));
}
const setBank3 = (w, code, sec) => { w.server.setAt(`rooms/${code}/clock/banks/3`, sec); w.server.setAt(`rooms/${code}/clock/turnStartAt`, clock.now); w.server.notify(); };
const lossToast = /نفد وقت|خسر/;
export async function multiTimeoutConfirmed(verbose = false) {
  const r = suite('3.4 (الجماعي): نفاد الوقت — الإعلان ونقل الدور بعد أن يعتمد الخادم الخروج؛ ومن انقطع قبل النفاد بخمس ثوانٍ يعود ويكمل'); r.verbose = verbose;
  // (أ) حاضر نفد وقته: يُخرج نفسه، والدور ينتقل مرة، والباقون يُبلَّغون مرة
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const { A, B, C, code } = await multi3(w); setBank3(w, code, 5); await w.run(5050);
    let byOthers = 0; for (const c of [A, B]) { const f = c.om.markPlayerInactiveByNum; c.om.markPlayerInactiveByNum = function (...a) { byOthers++; return f.apply(this, a); }; }
    const turnsC = []; for (const c of [A, B, C]) bankEmpty(c, 3, c === C ? turnsC : null);
    r.ok(C.mods.og.isOutOfMatch() === true && turnsC[0] === 1, 'كريم: خارج والدور انتقل على شاشته فوراً (زر الخروج هادئ)');
    r.ok(!lossToast.test(A.toasts() + B.toasts()), 'الباقون: لا إعلان قبل اعتماد الخادم');
    await w.run(9 * SEC);
    const s = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {}, c = room(w, code).clock || {};
    const skips = Object.values(w.server.getAt(`log/${code}`) || {}).filter(m => m.key === '__skip__');
    r.ok(s.active === false && s.outReason === 'time' && skips.length === 1 && skips[0].by === 3 && c.currentPlayer === 1 && c.banks[3] === 0, `(أ) خرج "نفد وقته" وانتقل الدور مرة (${skips.length} تخطٍّ، الدور ${c.currentPlayer})`);
    r.ok(byOthers === 0, `(أ) أخرج نفسه — الآخرون انتظروه 4 ثوانٍ ولم يكتبوا (${byOthers})`);
    r.ok(/نفد وقت كريم — خرج من المباراة/.test(A.toasts()) && (A.toasts().match(/نفد وقت كريم/g) || []).length === 1 && /نفد وقت كريم/.test(B.toasts()), '(أ) إشعار واحد عند كلٍّ من الباقين');
    r.ok(endsOf(C, 'elim').length === 1 && endsOf(C, 'elim')[0].reason === 'time' && endsOf(C, 'elim')[0].idle === false, '(أ) خروجه مسجّل مرة');
    noDeny(r, w, '(أ) '); noErr(r, w); w.dispose();
  }
  // (ب) انقطع وفي بنكه 5 ثوانٍ: كل الصفحات (وصفحته) يصل عدّادها الصفر قبل اكتشاف غيابه — يعود خلال مهلته فيكمل
  for (const backAfter of [7, 16]) {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const { A, B, C, code } = await multi3(w); setBank3(w, code, 5); await w.run(300);
    C.drop({ offlineMs: backAfter * SEC, serverDetectMs: 1500 });
    await w.run(4900);
    const turnsC = []; for (const c of [A, B, C]) bankEmpty(c, 3, c === C ? turnsC : null);
    await waitFor(w, () => C.connected !== false, 20 * SEC); await w.run(1500);
    const s = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {}, c = room(w, code).clock || {};
    if (backAfter === 16) {
      await w.run(3000);
      const c2 = room(w, code).clock || {};
      r.ok(s.active !== false && c2.currentPlayer === 3 && c2.banks[3] > 0, `(ب) عاد بعد ${backAfter} ثانية: ما زال في المباراة ودوره له وبنكه ${c2.banks?.[3]}`);
      r.ok(C.mods.og.isOutOfMatch() === false && C.mods.state.currentPlayer === 3, '(ب) وصفحته: ليس خارجاً، والدور له على شاشته');
      r.ok(!lossToast.test(A.toasts() + B.toasts()) && !Object.values(w.server.getAt(`log/${code}`) || {}).some(m => m.key === '__skip__'), '(ب) لم يُعلَن خاسراً ولم يُنقل دوره');
      // ثم ينفد وقته حقاً وهو حاضر: يخرج كالعادة (لا يعلق)
      const c3 = room(w, code).clock; await w.run(Math.max(0, c3.turnStartAt + c3.banks[3] * 1000 - clock.now) + 50);
      for (const k of [A, B, C]) bankEmpty(k, 3);
      await w.run(10 * SEC);
      const s3 = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {};
      r.ok(s3.active === false && s3.outReason === 'time' && room(w, code).clock.currentPlayer === 1, `(ب) ثم نفد حقاً وهو حاضر: خرج وانتقل الدور (${s3.outReason})`);
    } else {
      // غياب قصير: الخادم علّمه غائباً لحظة لاحظ انقطاعه وأوقف وقته، وعاد بما بقي — ثم ينفد وهو حاضر: يخرج مرة ولا يعلق
      // (المراجعة م4: كان هذا التأكيد ينجح والدور عالق)
      for (let k = 0; k < 12; k++) {
        if ((w.server.getAt(`rooms/${code}/players/${C.uid}`) || {}).active === false) break;
        const cl = room(w, code).clock || {}; if (cl.currentPlayer !== 3) break;
        await w.run(Math.max(0, cl.turnStartAt + (cl.banks?.[3] || 0) * 1000 - clock.now) + 50);
        for (const x of [A, B, C]) bankEmpty(x, 3);
        await w.run(1500);
      }
      await w.run(6 * SEC);
      const s2 = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {}, c2 = room(w, code).clock || {};
      r.ok(s2.active === false && s2.outReason === 'time' && c2.currentPlayer === 1 && Object.values(w.server.getAt(`log/${code}`) || {}).filter(m => m.key === '__skip__').length === 1,
        `(ب) عاد بعد ${backAfter}: خرج بنفاد وقته والدور لغيره، مرة واحدة (${JSON.stringify({ a: s2.active ?? null, why: s2.outReason ?? null, cp: c2.currentPlayer })})`);
    }
    noErr(r, w); w.dispose();
  }
  // (ج) صفحته حاضرة (تنبض) لكنها لا تُخرج نفسها (عدّادها متجمّد): يُخرجه غيره بعد 4 ثوانٍ وينقل الدور مرة
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const { A, B, C, code } = await multi3(w); setBank3(w, code, 5); await w.run(5050);
    for (const c of [A, B]) bankEmpty(c, 3);
    await w.run(3900); r.ok((w.server.getAt(`rooms/${code}/players/${C.uid}`) || {}).active !== false && !lossToast.test(A.toasts()), '(ج) خلال أول 4 ثوانٍ: لا إخراج ولا إعلان');
    await w.run(9 * SEC);
    const s = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {}, c = room(w, code).clock || {}, sk = Object.values(w.server.getAt(`log/${code}`) || {}).filter(m => m.key === '__skip__');
    r.ok(s.active === false && s.outReason === 'time' && c.currentPlayer === 1 && c.banks[3] === 0 && sk.length === 1, `(ج) أخرجه غيره ونُقل الدور مرة (${sk.length}، الدور ${c.currentPlayer}، بنكه ${c.banks?.[3]})`);
    r.ok(/نفد وقت كريم/.test(A.toasts() + B.toasts()), '(ج) والإعلان بعد الاعتماد');
    noErr(r, w); w.dispose();
  }
  // (د) ضغط خروج فور نفاد وقته: خروج بسبب الوقت لا انسحاب
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const { A, B, C, code } = await multi3(w); setBank3(w, code, 5); await w.run(5050);
    for (const c of [A, B, C]) bankEmpty(c, 3);
    await w.run(100); C.withdraw(); await w.run(6 * SEC);
    const s = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {};
    r.ok(endsOf(C, 'forfeit').length === 0 && endsOf(C, 'elim').length === 1 && endsOf(C, 'elim')[0].reason === 'time' && s.outReason === 'time', `(د) خروج "نفد وقته" لا انسحاب (${s.outReason}، ${JSON.stringify(C.ends.map(e => e.kind + ':' + (e.reason || '')))})`);
    noErr(r, w); w.dispose();
  }
  // (ز) شبكة ماتت بصمت وفي بنكه 5 ثوانٍ: صفحته لا تعرف (تظنّ نفسها متصلة ونبضها معلّق) ويصل عدّادها الصفر — لا تُخرج نفسها،
  // والعدّاد يستدعي مع كل حدث ساعة؛ يعود خلال مهلته فيكمل
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const { A, B, C, code } = await multi3(w); setBank3(w, code, 5); await w.run(300);
    let outs = 0; const f = C.om.timeOutSelfMulti; C.om.timeOutSelfMulti = function (...a) { outs++; return f.apply(this, a); };
    C.drop({ offlineMs: 16 * SEC, serverDetectMs: 1500, clientDetectMs: 11 * SEC });
    await w.run(4900);
    for (let k = 0; k < 6; k++) { for (const c of [A, B, C]) bankEmpty(c, 3); await w.run(1000); }
    await waitFor(w, () => C.connected !== false, 20 * SEC); await w.run(5 * SEC);
    const s = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {}, c = room(w, code).clock || {};
    r.ok(outs === 0 && s.active !== false && c.currentPlayer === 3 && c.banks[3] > 0, `(ز) لم تُخرج نفسها (${outs})، وعاد ودوره له وبنكه ${c.banks?.[3]}`);
    r.ok(C.mods.og.isOutOfMatch() === false && C.mods.state.currentPlayer === 3 && !lossToast.test(A.toasts() + B.toasts()), '(ز) وصفحته في المباراة، ولم يُعلَن خاسراً');
    noErr(r, w); w.dispose();
  }
  // (ط) انقطع قبيل النفاد ولم يلاحظ الخادم بعد: الباقون لا يحاولون إخراجه (لا نبض له بعد النفاد) — يُحكم غائباً
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, code } = await multi3(w); setBank3(w, code, 5); await w.run(4800);
    let tries = 0; for (const c of [A, B]) { const f = c.om.markPlayerInactiveByNum; c.om.markPlayerInactiveByNum = function (...a) { tries++; return f.apply(this, a); }; }
    C.drop({ offlineMs: 22 * SEC, serverDetectMs: 21 * SEC }); await w.run(250);
    bankEmpty(A, 3); bankEmpty(B, 3); await w.run(6 * SEC);
    r.ok(tries === 0, `(ط) غائب لم يُكتشف بعد: لا محاولة إخراج بنفاد الوقت (${tries})`);
    r.ok(!lossToast.test(A.toasts() + B.toasts()), '(ط) ولا إعلان');
    w.dispose();
  }
  // (ح) العدّاد يصل الصفر أكثر من مرة (كل حدث ساعة يعيد تشغيله): خروج واحد وتخطٍّ واحد
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, code } = await multi3(w); setBank3(w, code, 5); await w.run(5050);
    let outs = 0; const f = C.om.timeOutSelfMulti; C.om.timeOutSelfMulti = function (...a) { outs++; return f.apply(this, a); };
    const turns = []; for (let k = 0; k < 8; k++) { for (const c of [A, B, C]) bankEmpty(c, 3, c === C ? turns : null); await w.run(250); }
    await w.run(8 * SEC);
    const skips = Object.values(w.server.getAt(`log/${code}`) || {}).filter(m => m.key === '__skip__').length;
    r.ok(outs === 1 && skips === 1 && turns.length === 1, `(ح) 8 نبضات عدّاد: خروج ${outs}، تخطٍّ ${skips}، نقل الدور على شاشته ${turns.length}`);
    noErr(r, w); w.dispose();
  }
  // (و) صفحة انقطعت ولم تعرف بعد (نبضها ظاهر عندها ولم يقبله الخادم): لا تُخرج نفسها قبل أن يُقبل نبض لها بعد النفاد
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, code } = await multi3(w); setBank3(w, code, 5); await w.run(5050);
    const exp = C.om._bankExpiry(3), live = C.om._live, ok = C.om._beatOkAt, off = C.om._serverOffset || 0;
    C.om._live = { ...live, 3: { ...(live || {})[3], t: exp + 500 } };
    C.om._beatOkAt = exp - off - 1000; const no = C.om.seatHereAfterEmpty(3);
    C.om._beatOkAt = exp - off + 100;  const yes = C.om.seatHereAfterEmpty(3);
    r.ok(no === false && yes === true, `(و) نبضي الظاهر محلياً لا يكفي حتى يقبله الخادم (${no}/${yes})`);
    C.om._live = live; C.om._beatOkAt = ok;
    let outs = 0; const f = C.om.timeOutSelfMulti; C.om.timeOutSelfMulti = function (...a) { outs++; return f.apply(this, a); };
    const g = C.om.seatHereAfterEmpty; C.om.seatHereAfterEmpty = () => false;
    bankEmpty(C, 3); await w.run(3 * SEC);
    r.ok(outs === 0 && (w.server.getAt(`rooms/${code}/players/${C.uid}`) || {}).active !== false, `(و) قبل ذلك: لا كتابة خروج (${outs})`);
    C.om.seatHereAfterEmpty = g; await w.run(5 * SEC);
    const s = w.server.getAt(`rooms/${code}/players/${C.uid}`) || {};
    r.ok(outs === 1 && s.active === false && s.outReason === 'time', `(و) وبعد قبوله: خرج مرة واحدة (${outs}، ${s.outReason})`);
    w.dispose();
  }
  // (هـ) الواقف في الجماعي: يصل "واقف" إلى التسجيل
  {
    const w = new World(); w.quiet = true;
    const { A, B, C, code } = await multi3(w); setBank3(w, code, 5); await w.run(5050);
    C.mods.ctx.__idle = true; for (const c of [A, B, C]) bankEmpty(c, 3); await w.run(8 * SEC);
    r.ok(endsOf(C, 'elim')[0]?.idle === true, `(هـ) خروج الواقف يُسجَّل واقفاً (${JSON.stringify(endsOf(C, 'elim')[0] || null)})`);
    w.dispose();
  }
  return r;
}

// ── 5) الثنائي: من يخسر جواهره، وعناوين آخر الباقين ──
export async function duoCoinsAndTitles(verbose = false) {
  const r = suite('3.7 (الثنائي): انقطع ولم يعد، ووقف بلا لعب ← جواهره تضيع؛ والفائز لا يتأثر؛ وعنوان آخر الباقين بسبب الخروج'); r.verbose = verbose;
  const duo = async (w) => {
    const A = await w.client('أحمد'), B = await w.client('باسل');
    A.createDuoRoom(); await w.run(1200); const code = A.om.roomCode; B.joinCode(code);
    await waitFor(w, () => A.matches.length && B.matches.length, 8000); await w.run(12 * SEC);
    A.mods.ctx.__played = 0.5; B.mods.ctx.__played = 0.5;
    return { A, B, code };
  };
  { const w = new World(); w.quiet = true; const { A, B, code } = await duo(w);
    B.drop({ offlineMs: 50 * SEC, serverDetectMs: 1500 });
    await waitFor(w, () => endsOf(A, 'end').length && endsOf(B, 'end').length, 70 * SEC); await w.run(1000);
    const a = endsOf(A, 'end')[0] || {}, b = endsOf(B, 'end')[0] || {};
    r.ok(room(w, code).result?.reason === 'absence' && b.loseCoins === 'dropped' && b.myResult === 'loss', `المنقطع عند عودته: جواهره تضيع (${b.loseCoins})`);
    r.ok(a.loseCoins === null && a.myResult === 'win' && a.played === 0.5, `الفائز: عملاته له، والخبرة بنسبة ${a.played}`);
    noErr(r, w); w.dispose(); }
  for (const idle of [true, false]) {
    const w = new World(); w.quiet = true; const { A, B, code } = await duo(w);
    A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 170, clock: true })); await w.run(1500);
    w.server.setAt(`rooms/${code}/clock/banks/2`, 6); w.server.notify(); await w.run(7 * SEC);
    A.mods.ctx.__idle = false; B.mods.ctx.__idle = idle;
    A.safe(() => A.om.claimTimeout(2)); B.safe(() => B.om.claimTimeout(2)); await w.run(12 * SEC);
    const a = endsOf(A, 'end')[0] || {}, b = endsOf(B, 'end')[0] || {};
    r.ok(b.loseCoins === (idle ? 'idle' : null) && a.loseCoins === null && a.played === 0.5, `نفد وقته ${idle ? 'واقفاً' : 'وهو يلعب'}: ${b.loseCoins}، والفائز ${a.loseCoins}، بنسبة ${a.played}`);
    noErr(r, w); w.dispose();
  }
  // (الفائز واقف عنده أيضاً؟ لا يُسأل: wasIdle للخاسر وحده)
  { const w = new World(); w.quiet = true; const { A, B, code } = await duo(w);
    A.safe(() => A.om.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 170, clock: true })); await w.run(1500);
    w.server.setAt(`rooms/${code}/clock/banks/2`, 6); w.server.notify(); await w.run(7 * SEC);
    A.mods.ctx.__idle = true; A.safe(() => A.om.claimTimeout(2)); await w.run(8 * SEC);
    r.ok((endsOf(A, 'end')[0] || {}).loseCoins === null, 'الفائز لا يخسر جواهره أبداً'); w.dispose(); }
  // عنوان آخر الباقين
  for (const [why, title] of [['time', 'نفد وقت باسل'], ['dropped', 'انقطع باسل ولم يعد'], ['left', 'انسحب باسل']]) {
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد'), B = await w.client('باسل');
    A.createCodeRoom(3); await w.run(400); const code = A.codeShown(); B.joinCode(code); await w.run(800); A.startCode();
    await waitFor(w, () => A.matches.length && B.matches.length, 8000); await w.run(2000);
    A.om._cbPlayerLeft?.({ [A.uid]: { name: 'أحمد', num: 1, active: true }, [B.uid]: { name: 'باسل', num: 2, active: false, outReason: why, outAt: clock.now } });
    await w.run(200);
    r.ok((endsOf(A, 'end')[0]?.title || '').includes(title), `${why}: "${endsOf(A, 'end')[0]?.title}"`);
    w.dispose();
  }
  return r;
}

// ── v41.1 (المراجعة، منخفض 1): غرفة عشوائية اكتملت وغادر أحدهم قبل وصول معاملة البدء — لا بدء بعدد أقل بلا تصويت ──
export async function fullStartNeeds(verbose = false) {
  const r = suite('v41.1: بدء غرفة مكتملة يشترط العدد المطلوب عند الخادم — والبدء اليدوي والتصويت كما كانا'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
  A.createCodeRoom(3); await w.run(600); const code = A.codeShown(); B.joinCode(code); await w.run(1000);
  A.safe(() => A.om.startMultiGame(null, 3)); await w.run(1500);
  r.ok(w.server.getAt(`rooms/${code}/status`) === 'lobby', `اثنان والمطلوب ثلاثة: لا بدء (${w.server.getAt(`rooms/${code}/status`)})`);
  C.joinCode(code); await w.run(1500); A.safe(() => A.om.startMultiGame(null, 3)); await w.run(1500);
  r.ok(w.server.getAt(`rooms/${code}/status`) === 'playing' && Object.keys(w.server.getAt(`rooms/${code}/startedWith`) || {}).length === 3, 'اكتملوا: بدأت بثلاثة');
  w.dispose();
  return r;
}

export const PLAYED37_ALL = [fullStartNeeds, xpRow411, xpTable, endingsByReason, idleRule, timerAfterOnline, multiTimeoutConfirmed, duoCoinsAndTitles];
