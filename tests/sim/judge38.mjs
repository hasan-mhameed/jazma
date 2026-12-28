// 3.8أ — سجل المباراة وحَكَمه (js/core/replay.js): الحَكَم وحده (مع حكم ثانٍ كُتب بطريقة أخرى)، ثم فوق الشبكة والقواعد
import vm from 'node:vm';
import fs from 'node:fs';
import { World, clock, PROJECT } from './harness.mjs';

const SEC = 1000;
const waitFor = async (w, cond, ms = 40000) => { for (let t = 0; t < ms && !cond(); t += 100) await w.run(100); return cond(); };
function suite(title) {
  const r = { title, pass: 0, fail: 0, known: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } if (r.verbose) console.log((cond ? '  ✅ ' : '  ❌ ') + msg); };
  return r;
}
const noErr = (r, w, l = '') => r.ok(w.errors.length === 0, l + 'بلا أخطاء JS' + (w.errors[0] ? ': ' + w.errors[0].slice(0, 200) : ''));
const noDeny = (r, w, label = '') => { const d = w.server.denied; r.ok(d.length === 0, `${label}لا رفض من القواعد` + (d[0] ? `: ${d[0].who} ${d[0].op} ${d[0].path}` : '')); };
const J = JSON.stringify;

let _mod = null;
export async function realReplay() {
  if (_mod) return _mod;
  const ctx = vm.createContext({ console });
  const load = (f) => new vm.SourceTextModule(fs.readFileSync(PROJECT + f, 'utf8'), { context: ctx, identifier: f });
  const m = load('/js/core/replay.js'), u = load('/js/utils.js');
  await m.link(async () => u); await m.evaluate();
  return (_mod = m.namespace);
}
function rng(a) { return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// حكم ثانٍ مستقل: يعدّ المربعات من اللوحة كلها بعد كل خط (بطيء وواضح) — يُقارن به الحَكَم في مباريات عشوائية
function slowReferee(rows, cols, seats, map) {
  const L = new Set(), owner = {}, st = { turn: seats[0], scores: Object.fromEntries(seats.map(s => [s, 0])), fish: Object.fromEntries(seats.map(s => [s, 0])), extra: false, out: new Set() };
  const has = (r1, c1, r2, c2) => L.has(`${r1},${c1}-${r2},${c2}`);
  const next = (s) => { let i = seats.indexOf(s); for (let k = 0; k < seats.length; k++) { i = (i + 1) % seats.length; if (!st.out.has(seats[i])) return seats[i]; } return s; };
  return { st, next, L, useFish() { st.fish[st.turn]--; st.extra = true; },
    line(k) { L.add(k); let got = 0;
      for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) { const id = `${r},${c}`; if (owner[id]) continue;
        if (has(r, c, r, c + 1) && has(r + 1, c, r + 1, c + 1) && has(r, c, r + 1, c) && has(r, c + 1, r + 1, c + 1)) { owner[id] = st.turn; st.scores[st.turn]++; got++; if (map[id] === 'water') st.fish[st.turn]++; } }
      if (!got && !st.extra) st.turn = next(st.turn); st.extra = false; return got; } };
}
export async function judgePure(verbose = false) {
  const r = suite('الحَكَم (core/replay.js): مباريات قانونية عشوائية كاملة يقبلها كلها ويحسبها كحكم ثانٍ مستقل، وكل خط مدسوس في غير الدور يرفضه بلا أثر'); r.verbose = verbose;
  const { createJudge, boardLines, entryId, isInnocent } = await realReplay();
  r.ok([[3, 12], [4, 24], [5, 40], [6, 60]].every(([n, c]) => boardLines(n, n).size === c) && boardLines(4, 6).size === 4 * 5 + 6 * 3, 'عدد خطوط كل لوحة');
  let games = 0, bad = 0, forged = 0, forgedOk = 0, fishUsed = 0, outs = 0; const why = [];
  for (let g = 0; g < 400; g++) {
    const R = rng(g + 1), n = 3 + (g % 4), seats = [[1, 2], [1, 2, 3], [1, 2, 3, 4], [2, 4]][Math.floor(R() * 4)], multi = seats.length > 2 || seats[0] !== 1;
    const map = {}; for (let i = 0; i < n - 1; i++) for (let c = 0; c < n - 1; c++) { const x = R(); if (x < 0.25) map[`${i},${c}`] = 'water'; else if (x < 0.4) map[`${i},${c}`] = 'gem'; }
    const outAt = {}; let t = 1000, seq = 0;
    const j = createJudge({ rows: n, cols: n, seats, multi, map, isOut: (s, m) => outAt[s] != null && outAt[s] <= m.t });
    const ref = slowReferee(n, n, seats, map), keys = [...boardLines(n, n).keys()];
    const E = (by, key, o = {}) => ({ by, key, seq: ++seq, t: (t += 5), ...o });
    const feed = (m, label) => { const v = j.feed(m); if (!v.ok) { bad++; if (why.length < 4) why.push(`لعبة ${g} ${label}: ${J(v)} ${J(m)}`); } return v; };
    while (ref.L.size < keys.length) {
      const s = ref.st.turn;
      // مدسوس: خط لغير صاحب الدور، أو على خط مرسوم، أو سمكة بلا سمكة، أو نقل دور لغير صاحبه — لا يُقبل ولا يغيّر الحالة
      if (R() < 0.25) {
        const other = seats.filter(x => x !== s && !ref.st.out.has(x)), before = J(j.state());
        const free = keys.filter(k => !ref.L.has(k)), kind = Math.floor(R() * 4), o = other[Math.floor(R() * other.length)];
        const m = kind === 0 && o ? E(o, free[0]) : kind === 1 && ref.L.size ? E(s, [...ref.L][0]) : kind === 2 && !ref.st.fish[s] ? E(s, '__pw__', { pw: 'water' }) : o && !outAt[s] ? E(o, '__skip__', { nextTurn: o, w: s }) : null;
        if (m) { forged++; const v = j.feed(m); if (!v.ok && !(v.why === 'dup') && J(j.state()) === before && v.turn === s) forgedOk++; else if (why.length < 4) why.push(`مدسوس قُبل ${kind} ${J(v)} ${before} ${J(j.state())}`); }
      }
      // خروج لاعب من الجماعي: قبل دوره بلا نقل، أو في دوره مع نقل
      if (multi && seats.length - ref.st.out.size > 2 && R() < 0.03) {
        const cand = seats.filter(x => !ref.st.out.has(x)), x = cand[Math.floor(R() * cand.length)];
        outs++;
        if (x === s) { ref.st.extra = false; const selfSkip = R() < 0.5; if (selfSkip) feed(E(x, '__skip__', { nextTurn: 0, w: x }), 'نقل عن نفسه'); ref.st.out.add(x); outAt[x] = ++t; ref.st.turn = ref.next(x);
          if (!selfSkip && R() < 0.5) { const by = ref.st.turn; feed(E(by, '__skip__', { nextTurn: by, w: x }), 'نقل عن خارج'); const v = j.feed(E(by, '__skip__', { nextTurn: by, w: x })); if (v.ok || !isInnocent(v.why)) { bad++; why.push('نقل ثانٍ ' + J(v)); } }
        } else { ref.st.out.add(x); outAt[x] = ++t; }
        continue;
      }
      if (ref.st.fish[s] > 0 && !ref.st.extra && R() < 0.4) { feed(E(s, '__pw__', { pw: 'water' }), 'سمكة'); ref.useFish(); fishUsed++; }
      if (R() < 0.05) feed(E(seats[Math.floor(R() * seats.length)], '__pw__', { pw: '+time_reduce' }), 'أداة وقت');
      const free = keys.filter(k => !ref.L.has(k)), k = free[Math.floor(R() * free.length)], m = E(s, k, { nextTurn: 9 });
      const v = feed(m, 'خط'); ref.line(k);
      if (v.ok && (v.turn !== ref.st.turn && ref.L.size < keys.length)) { bad++; if (why.length < 4) why.push(`لعبة ${g}: الدور ${v.turn} لا ${ref.st.turn}`); }
      const d = j.feed(m); if (d.ok || d.why !== 'dup') { bad++; if (why.length < 4) why.push('التكرار ' + J(d)); }
    }
    const z = j.state(); if (!j.over() || J(z.scores) !== J(ref.st.scores) || J(z.fish) !== J(ref.st.fish)) { bad++; if (why.length < 4) why.push(`لعبة ${g}: ${J(z)} ${J(ref.st)}`); }
    if (j.feed(E(seats[0], keys[0])).why !== 'over') bad++;
    games++;
  }
  r.ok(bad === 0, `${games} مباراة قانونية كاملة: لا رفض ولا فرق (${bad}) ${why.join(' | ')}`);
  r.ok(forged > 1500 && forgedOk === forged, `قيود مدسوسة رُفضت كلها بلا أثر: ${forgedOk}/${forged} ${why.join(' | ')}`);
  r.ok(fishUsed > 300 && outs > 50, `السمك والخروج مرّا فعلاً (${fishUsed}، ${outs})`);
  // حالات بعينها
  const j2 = (o = {}) => createJudge({ rows: 3, cols: 3, seats: [1, 2], map: { '0,0': 'water' }, ...o });
  { const j = j2(); r.ok(j.feed({ by: 1, seq: 1, key: 'x' }).why === 'line' && j.feed({ by: 3, seq: 1, key: '0,0-0,1' }).why === 'seat' && j.feed(null).why === 'seat' && j.feed({ by: 1, seq: 1, key: '__skip__' }).why === 'skip' && j.feed({ by: 2, seq: 1, key: '__skip__', nextTurn: 2 }).why === 'skip' && j.turn() === 1, 'خط ليس في اللوحة، ومقعد غريب، ونقل الدور في الثنائي'); }
  { const j = j2({ map: null }); r.ok(j.feed({ by: 1, seq: 1, key: '__pw__', pw: 'water' }).ok && j.feed({ by: 1, seq: 2, key: '0,0-0,1' }).turn === 1, 'خريطة لم تصل: لا حكم على السمك (لا إنذار كاذب)'); }
  { const j = j2(); const L = ['0,0-0,1', '0,0-1,0', '1,0-1,1']; L.forEach((k, i) => j.feed({ by: 1 + (i % 2), seq: i, key: k }));
    r.ok(j.feed({ by: 2, seq: 9, key: '0,1-1,1' }).turn === 2 && j.state().fish[2] === 1 && j.feed({ by: 2, seq: 10, key: '__pw__', pw: 'water' }).ok && j.feed({ by: 2, seq: 11, key: '__pw__', pw: 'water' }).why === 'fish'
      && j.feed({ by: 2, seq: 12, key: '1,1-1,2' }).turn === 2 && j.feed({ by: 2, seq: 13, key: '1,1-2,1' }).turn === 1, 'سمكة: تُكسب بمربعها، وتعطي خطاً إضافياً واحداً، ولا ثانية بلا سمكة'); }
  { // خرج بعد أن كُتب القيد: كان ما زال فيها
    const outs = { 2: 50 }, j = createJudge({ rows: 3, cols: 3, seats: [1, 2, 3], multi: true, map: {}, isOut: (s, m) => outs[s] != null && outs[s] <= m.t });
    j.feed({ by: 1, seq: 1, key: '0,0-0,1', t: 10 });
    r.ok(j.turn() === 2 && j.feed({ by: 3, seq: 2, key: '1,0-1,1', t: 40 }).why === 'turn' && j.feed({ by: 3, seq: 3, key: '1,0-1,1', t: 60 }).ok && j.turn() === 1, 'خط التالي قبل خروج صاحب الدور مرفوض، وبعده مقبول'); }
  r.ok(entryId({ by: 1, seq: 5, key: 'k' }) === '1|5|k|' && entryId({ by: 1, seq: 5, key: '__pw__', pw: 'water' }) === '1|5|__pw__|water', 'هوية القيد');
  return r;
}

// ═════════ فوق الشبكة والقواعد (الحَكَم الحقيقي) ═════════
const K = ['0,0-0,1', '0,0-1,0', '1,0-1,1', '0,1-1,1', '0,1-0,2', '0,2-1,2', '1,1-1,2', '1,2-1,3', '2,2-2,3', '3,0-3,1'];
async function duo(w) {
  const A = await w.client('أحمد', { judge: true }), B = await w.client('باسل', { judge: true });
  A.createDuoRoom(); await w.run(1200);
  const code = A.om.roomCode;
  // اللوحة الحقيقية تبثّ خريطة العناصر عند بدء مالكها — هنا يزرعها الفحص
  w.server.setAt(`rooms/${code}/elementMap`, { '0,0': 'water', '2,2': 'gem' }); w.server.notify();
  B.joinCode(code);
  await waitFor(w, () => A.matches.length && B.matches.length, 8000);
  A.mods.config._sharedElementMap = { '0,0': 'water', '2,2': 'gem' };
  await w.run(12 * SEC);
  return { A, B, code };
}
const live = (c) => c.mods.ctx.__live || [];
const logOf = (w, code) => { const l = w.server.getAt(`log/${code}`) || {}; return Object.keys(l).filter(k => /^\d{4}$/.test(k)).sort().map(k => l[k]); };
const push = (c, o) => c.safe(() => c.om.pushTurn(o));
// صفحة معدّلة: تكتب القيد مباشرة بمقعدها وجلستها (ما تقبله القواعد)
const forge = (w, c, code, o) => { const n = String(logOf(w, code).length).padStart(4, '0'); return w.server.write(c, [[`log/${code}/${n}`, { by: c.om.playerNum, seq: clock.now, s: c.mods.fb.pageSession(), t: { '.sv': 'timestamp' }, ...o }]], 'forge').then(() => true, () => false); };

export async function judgeDuoNet(verbose = false) {
  const r = suite('الثنائي: خطّ في غير الدور من صفحة معدّلة لا يصل لوحة الخصم ويُبلَّغ عنه، والدور لا يُسرق بـnextTurn، والمباراة تكمل'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duo(w);
  push(A, { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(500);
  r.ok(J(live(B)) === J([{ key: K[0], by: 1, nextTurn: 2 }]), `الخط القانوني وصل (${J(live(B))})`);
  // أحمد يلعب ثانية في دور باسل
  r.ok(await (async () => { const p = forge(w, A, code, { key: K[4], nextTurn: 1 }); await w.run(500); return p; })() === true, 'القواعد وحدها تقبله (الدور لا تعرفه)');
  r.ok(live(B).length === 1 && /وصل خط من أحمد في غير دوره/.test(B.toasts()), `لا يصل اللوحة، والخصم يعرف (${J(live(B))} ${B.toasts()})`);
  push(B, { key: K[1], nextTurn: 1, bankLeft: 170, clock: true }); await w.run(500);
  // خطّ قانوني لكنه يدّعي أن الدور بقي له
  { const p = forge(w, A, code, { key: K[2], nextTurn: 1 }); await w.run(500); await p; }
  r.ok(live(B).length === 2 && live(B)[1].key === K[2] && live(B)[1].nextTurn === 2, `الدور يُحسب من الخطوط لا مما كتبه صاحبها (${J(live(B)[1])})`);
  // باسل يكمل المربع ويكسب سمكة ويستعملها: لا إنذار عند أحمد
  push(B, { key: K[3], nextTurn: 2 }); await w.run(300);
  B.safe(() => B.om.logPower('water')); push(B, { key: K[5], nextTurn: 2 }); await w.run(500);
  push(B, { key: K[6], nextTurn: 1, bankLeft: 160, clock: true }); await w.run(800);
  r.ok(J(live(A).map(m => [m.key, m.nextTurn])) === J([[K[1], 1], [K[3], 2], [K[5], 2], [K[6], 1]]), `المربع والسمكة عند الخصم بلا إنذار (${J(live(A))})`);
  r.ok(!/في غير دوره/.test(A.toasts()), 'لا إنذار كاذب عند أحمد');
  // سمكة ليست عنده ثم خط ثانٍ
  push(A, { key: K[7], nextTurn: 2, bankLeft: 165, clock: true }); await w.run(300);
  { const p = forge(w, B, code, { key: '__pw__', pw: 'water' }); await w.run(300); await p; }
  push(B, { key: K[8], nextTurn: 2 }); await w.run(300);
  { const n0 = live(A).length; const p = forge(w, B, code, { key: K[9], nextTurn: 2 }); await w.run(500); await p; r.ok(live(A).length === n0 && live(A)[n0 - 1].nextTurn === 1, 'سمكة لم تُكسب لا تعطي خطاً ثانياً'); }
  const L = logOf(w, code); r.ok(L.every(m => typeof m.t === 'number' && Math.abs(m.t - clock.now) < 60 * SEC && m.s) && L.every((m, i) => !i || m.t >= L[i - 1].t), 'لكل قيد وقت القاعدة، بالترتيب');
  { const cb = B.om._cbMove, n0 = live(B).length; B.om._cbMove = null; push(A, { key: '2,0-3,0', nextTurn: 2, bankLeft: 150, clock: true }); await w.run(500);
    const held = live(B).length === n0; B.om.onMove(cb); r.ok(held && live(B).length === n0 + 1, 'خط وصل قبل أن تجهز اللوحة يُسلَّم لحظة جهوزها'); }
  noErr(r, w); noDeny(r, w); w.dispose(); return r;
}

export async function judgeResumeWatch(verbose = false) {
  const r = suite('العائد من صفحة جديدة والمشاهد يحكمان بالحَكَم نفسه: ما رُفض حيّاً لا يُرسم عندهما، والدور الصحيح'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duo(w);
  push(A, { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(400);
  { const p = forge(w, A, code, { key: K[4], nextTurn: 1 }); await w.run(400); await p; }
  push(B, { key: K[1], nextTurn: 1, bankLeft: 170, clock: true }); await w.run(400);
  // مشاهد يدخل الآن
  const V = await w.client('فاتن', { judge: true });
  let err = null; V.safe(() => V.onlineUI.watchMatch(code).catch(e => { err = e; }));
  await waitFor(w, () => (V.mods.ctx.__replayed || []).length >= 2, 15 * SEC); await w.run(1500);
  const vr = (V.mods.ctx.__replayed || []).map(m => m.key);
  r.ok(!err && V.mods.config.spectator === true && J(vr) === J([K[0], K[1]]) && live(V).length === 0, `المشاهد بنى القانوني وحده، ولا يُعاد عليه (${J(vr)} ${J(live(V))} ${err || ''})`);
  // باسل يحدّث صفحته
  B.closeTab(); await w.run(600);
  const B2 = await w.client('باسل', { uid: B.uid, tab: B.tab, resume: true, judge: true });
  await waitFor(w, () => (B2.mods.ctx.__replayed || []).length >= 2, 20 * SEC); await w.run(1500);
  const warned = () => (w.timeline.filter(l => /في غير دوره/.test(l)).length), wn = warned();
  const rep = (B2.mods.ctx.__replayed || []).map(m => m.key);
  r.ok(J(rep) === J([K[0], K[1]]), `أُعيد بناء القانوني وحده (${J(rep)})`);
  push(A, { key: K[2], nextTurn: 2, bankLeft: 165, clock: true }); await w.run(800);
  r.ok(live(B2).length === 1 && live(B2)[0].key === K[2] && live(B2)[0].nextTurn === 2 && live(V).length === 1 && live(V)[0].nextTurn === 2 && warned() === wn, `الخط التالي يصل العائد والمشاهد حيّاً بدوره الصحيح (${J(live(B2))} ${J(live(V))})`);
  noErr(r, w); w.dispose(); return r;
}

export async function judgeClock(verbose = false) {
  const r = suite('الساعة في السجل: شراء الوقت وقصّه قيدٌ وساعة في كتابة واحدة، ووقت الخصم لا يُصفَّر، والغياب والعودة مسجّلان'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duo(w);
  const ck = () => w.server.getAt(`rooms/${code}/clock`) || {};
  push(A, { key: K[0], nextTurn: 2, bankLeft: 160, clock: true }); await w.run(500);
  const full = ck().banks[2];
  B.safe(() => B.om.logPower('+time_extend', { seat: 2, value: full + 5 })); await w.run(400);
  r.ok(ck().banks[2] === full + 5 && logOf(w, code)[1]?.pw === '+time_extend' && ck().m === '0001', `شراء 5 ثوانٍ (${J(ck().banks)} ${ck().m})`);
  B.safe(() => B.om.logPower('time_reduce', { seat: 1, cut: 5 })); await w.run(400);
  r.ok(ck().banks[1] === 155 && logOf(w, code)[2]?.pw === 'time_reduce', `قصّ 5 من بنك الخصم كما هو عند الخادم (${J(ck().banks)})`);
  noDeny(r, w, 'الأدوات: ');
  // صفحة معدّلة تصفّر وقت الخصم ثم تعلن نفاده — كان يُقبل
  const w1 = async (ws) => { const p = w.server.write(B, ws, 'forge').then(() => true, () => false); await w.run(200); return p; };
  r.ok(await w1([[`rooms/${code}/clock/banks/1`, 0]]) === false && await w1([[`rooms/${code}/clock/banks/2`, 999]]) === false && ck().banks[1] === 155, 'تصفير وقت الخصم أو زيادة وقتي بلا قيد: مرفوض');
  w.server.denied.length = 0;
  // بنك لا يتجاوز ما عند الخادم (قيمة محلية أكبر بلحظة)
  push(B, { key: K[1], nextTurn: 1, bankLeft: full + 9, clock: true }); await w.run(500);
  r.ok(ck().currentPlayer === 1 && ck().banks[2] === full + 5, `بنكي لا يُكتب أكبر مما عند الخادم (${J(ck().banks)})`);
  noDeny(r, w, 'الدور: ');
  // غياب أحمد في دوره وعودته
  A.drop({ offlineMs: 16 * SEC, serverDetectMs: 1000 });
  await waitFor(w, () => w.server.getAt(`rooms/${code}/away/1`) != null, 20 * SEC); const at = w.server.getAt(`rooms/${code}/away/1`);
  await waitFor(w, () => w.server.getAt(`rooms/${code}/away/1`) == null, 30 * SEC); await w.run(500);
  const lg = w.server.getAt(`log/${code}`) || {}, a = Object.entries(lg).find(([k]) => k.startsWith('a_1_')), b = Object.entries(lg).find(([k]) => k.startsWith('b_1_'));
  r.ok(a && a[1].w === 1 && a[1].t === at && a[1].by === 2 && b && b[1].a === at && b[1].t > at && b[1].w === 1, `الغياب والعودة في السجل بوقتيهما (${J(a)} ${J(b)})`);
  push(A, { key: K[2], nextTurn: 2, bankLeft: 100, clock: true }); await w.run(600);
  r.ok(live(B).length === 2 && live(B)[1].key === K[2], 'واللعب يكمل بعد العودة');
  noErr(r, w); noDeny(r, w); w.dispose(); return r;
}

// خط وصل القاعدة وضاع ردّه بانقطاع: الحزمة تعيده فيُرفض (رقمه مكتوب) — كان يُكتب ثانية برقم جديد
export async function judgeLostAck(verbose = false) {
  const r = suite('خط وصل وضاع ردّه بانقطاع: يبقى في السجل مرة واحدة، والدور والخصم سليمان — ولو وصل السجلَ مرتين يُحسب مرة'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duo(w);
  // الحزمة تعيد الكتابة نفسها: نحاكيه بكتابة القيد نفسه في الخادم قبل أن تصل كتابته
  const real = w.server.write.bind(w.server); let twice = 0;
  w.server.write = (c, ws, op) => {
    if (c === A && !twice && ws.some(([p]) => /^log\/[^/]+\/\d{4}$/.test(p))) { twice++; return real(c, ws, op).then(() => real(c, ws, op)); }   // الأولى نجحت، والمعادة تُرفض
    return real(c, ws, op);
  };
  let ok = null; A.safe(() => A.om.pushTurn({ key: K[0], nextTurn: 2, bankLeft: 175, clock: true }).then(v => { ok = v; }));
  await w.run(1500);
  r.ok(ok === true && logOf(w, code).length === 1 && A.om._moveN === 1, `مرة واحدة في السجل (${logOf(w, code).length}، ${ok}، ${A.om._moveN})`);
  push(B, { key: K[1], nextTurn: 1, bankLeft: 175, clock: true }); await w.run(500);
  r.ok(live(A).length === 1 && live(B).length === 1, 'واللعب يكمل');
  // أربعة قيود من الخصم تسبق خطي واحداً بعد الآخر: ليست رفضاً له
  {
    const before = w.server.write; let k = 0, done = null;
    w.server.write = (c, ws, op) => {
      const at = c === A && ws.find(([p]) => /^log\/[^/]+\/\d{4}$/.test(p));
      if (at && k < 4) { k++; w.server.setAt(at[0], { key: '__pw__', pw: '+time_reduce', by: 2, seq: 5000 + k, s: B.mods.fb.pageSession(), t: clock.now }); w.server.notify(); }
      return before(c, ws, op);
    };
    A.safe(() => A.om.pushTurn({ key: K[2], nextTurn: 2, bankLeft: 160, clock: true }).then(v => { done = v; })); await w.run(4000); w.server.write = before;
    r.ok(done === true && k === 4 && live(B).length === 2 && live(B)[1].key === K[2], `أربعة سبقوه إلى الرقم ووصل (${done}، ${k}، ${J(live(B))})`);
  }
  // صفحة أقدم كتبته مرتين برقمين: الثاني يُتجاهل بلا اتهام
  const m0 = logOf(w, code)[1]; w.server.setAt(`log/${code}/${String(logOf(w, code).length).padStart(4, '0')}`, { ...m0 }); w.server.notify(); await w.run(400);
  r.ok(live(A).length === 1 && !/في غير دوره/.test(A.toasts() + B.toasts()), 'تكرار الكتابة نفسها: لا يُرسم ثانية ولا يُتهم صاحبه');
  noErr(r, w); w.dispose(); return r;
}

// صفحة معدّلة تحجز أرقاماً بعيدة في السجل ("9999"): كان الرقم التالي عند خصمها 10000 فتُرفض كل خطوطه وينفد وقته
export async function judgeFarNumbers(verbose = false) {
  const r = suite('أرقام بعيدة يحجزها كود معدّل في السجل: لا تُحسب حتى يمتلئ ما قبلها، والخصم يكمل خطوطه، والعائد والمشاهد مثله'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B, code } = await duo(w);
  const raw = async (n, o) => { const p = w.server.write(B, [[`log/${code}/${n}`, { by: 2, seq: 900 + Number(n), s: B.mods.fb.pageSession(), t: { '.sv': 'timestamp' }, ...o }]], 'forge').then(() => true, (e) => String(e && e.message || e)); await w.run(300); return p; };
  r.ok(await raw('9999', { key: K[9], nextTurn: 2 }) === true && await raw('0003', { key: K[8], nextTurn: 2 }) === true, 'القيدان في السجل (القواعد لا تعرف الرقم التالي)');
  r.ok(live(A).length === 0 && A.om._moveN === 0, `لم يصلا اللوحة، والرقم التالي كما هو (${A.om._moveN})`);
  push(A, { key: K[0], nextTurn: 2, bankLeft: 170, clock: true }); await w.run(500);
  push(B, { key: K[1], nextTurn: 1, bankLeft: 170, clock: true }); await w.run(500);
  push(A, { key: K[2], nextTurn: 2, bankLeft: 160, clock: true }); await w.run(700);
  // امتلأ ما قبل 0003: الآن دور باسل، فقيده المحجوز خطٌّ له في دوره
  r.ok(live(A).map(m => m.key).join() === [K[1], K[8]].join() && live(B).map(m => m.key).join() === [K[0], K[2]].join() && A.om._moveN === 4, `الخطوط كلها وصلت، والمحجوز حُسب حين جاء رقمه (${J(live(A).map(m => m.key))} ${A.om._moveN})`);
  push(A, { key: K[3], nextTurn: 2, bankLeft: 150, clock: true }); await w.run(700);
  r.ok(live(B).length === 3 && w.server.getAt(`log/${code}/0004`)?.key === K[3], `الخصم يكتب بالرقم التالي (${J(Object.keys(w.server.getAt(`log/${code}`)))})`);
  // العائد والمشاهد: من السجل المتصل وحده
  const V = await w.client('ضياء', { judge: true });
  V.watchCode(code); await waitFor(w, () => V.mods.config.spectator === true, 8000); await w.run(2500);
  let hist = null; V.om.fetchMovesHistory().then(h => { hist = h; }); await w.run(500);
  r.ok(V.mods.config.spectator === true && hist && hist.length === 5, `المشاهد يقرأ المتصل وحده (${hist && hist.length})`);
  A.closeTab(); await w.run(600);
  const A2 = await w.client('أحمد', { uid: A.uid, tab: A.tab, resume: true, judge: true });
  await waitFor(w, () => (A2.mods.ctx.__replayed || []).length >= 5, 20 * SEC); await w.run(1500);
  r.ok((A2.mods.ctx.__replayed || []).length === 5 && A2.om._moveN === 5, `العائد: خمسة خطوط، ورقمه التالي 5 (${(A2.mods.ctx.__replayed || []).length}، ${A2.om._moveN})`);
  noErr(r, w); w.dispose(); return r;
}

// ثلاثة في غرفة بالكود، لوحة rows×rows، واللعب جارٍ
async function trio(w, { map = { '0,0': 'gem' } } = {}) {
  const A = await w.client('أحمد', { judge: true }), B = await w.client('باسل', { judge: true }), C = await w.client('كريم', { judge: true });
  A.createCodeRoom(3); await w.run(400);
  const code = A.codeShown();
  B.joinCode(code); await w.run(600); C.joinCode(code); await w.run(800);
  A.startCode();
  await waitFor(w, () => A.matches.length, 4000);
  if (map) { w.server.setAt(`rooms/${code}/elementMap`, map); w.server.notify(); }
  await waitFor(w, () => A.matches.length && B.matches.length && C.matches.length, 12000);
  if (map) A.mods.config._sharedElementMap = map;
  await w.run(12 * SEC);
  const at = (n) => [A, B, C].find(x => x.om.playerNum === n);
  return { A, B, C, code, P: [null, at(1), at(2), at(3)] };
}
const seatDb = (w, code, n) => Object.values(w.server.getAt(`rooms/${code}/players`) || {}).find(p => p && p.num === n) || {};

// مباراة ثانية في الصفحة نفسها: حَكَم جديد (خطوط الأولى ليست مرسومة فيها)
export async function judgeSecondMatch(verbose = false) {
  const r = suite('مباراة ثانية بنفس الصفحة: حَكَمها يبدأ من لوحة فارغة'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const { A, B } = await duo(w);
  push(A, { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(400); push(B, { key: K[1], nextTurn: 1, bankLeft: 175, clock: true }); await w.run(500);
  B.withdraw(); await w.run(4000); A.mods.og.leaveOnlineMatch(); await w.run(1500);
  const C = await w.client('كريم', { judge: true }), n = live(A).length, m = A.matches.length;
  A.createDuoRoom(); await w.run(1200); const code = A.om.roomCode; w.server.setAt(`rooms/${code}/elementMap`, { '0,0': 'gem' }); w.server.notify(); C.joinCode(code);
  await waitFor(w, () => A.matches.length > m && C.matches.length, 9000); await w.run(12 * SEC);
  push(A, { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(500); push(C, { key: K[1], nextTurn: 1, bankLeft: 175, clock: true }); await w.run(600);
  r.ok(live(C).length === 1 && live(A).length === n + 1 && live(A)[n].key === K[1] && live(A)[n].nextTurn === 1, `خطوط الثانية تصل (${J(live(A).slice(n))} ${J(live(C))})`);
  noErr(r, w); w.dispose(); return r;
}

// المراجعة C1: مباراة بثلاثة حتى آخر خط — القواعد كانت تجمع نقاط المقعدين 1 و2 وحدهما فترفض الخط الأخير ونتيجته
export async function judgeMultiEnd(verbose = false) {
  const r = suite('الجماعي (ثلاثة) حتى آخر خط: نقاط الثلاثة، والخط الأخير ونتيجته يُقبلان ويصلان الجميع'); r.verbose = verbose;
  const { createJudge, boardLines } = await realReplay();
  const w = new World(); w.quiet = true;
  const { P, code } = await trio(w);
  const cfg = w.server.getAt(`rooms/${code}/cfg`), keys = [...boardLines(cfg.rows, cfg.cols).keys()];
  // ترتيب خطوط ينتهي بنقاط للثلاثة (يُختار بالحَكَم نفسه قبل اللعب)
  let order = null;
  for (let s = 1; s < 400 && !order; s++) {
    const R = rng(s), k = [...keys].sort(() => R() - 0.5), j = createJudge({ rows: cfg.rows, cols: cfg.cols, seats: [1, 2, 3], multi: true, map: {} });
    const o = k.map((key, i) => { const by = j.turn(); j.feed({ by, key, seq: i }); return { by, key, next: j.turn(), scores: j.state().scores }; });
    const z = o[o.length - 1].scores; if (z[1] > 0 && z[2] > 0 && z[3] > 1) order = o;
  }
  for (const [i, o] of order.entries()) {
    const last = i === order.length - 1;
    push(P[o.by], { key: o.key, nextTurn: o.next, ...(o.next !== o.by ? { bankLeft: 100, clock: true } : {}), ...(last ? { final: { scores: o.scores } } : {}) });
    await w.run(250);
  }
  await w.run(1500);
  const rm = w.server.getAt(`rooms/${code}`), z = order[order.length - 1];
  r.ok(rm.status === 'finished' && rm.result?.reason === 'natural' && J(rm.result.scores) === J(z.scores), `النتيجة بنقاط الثلاثة (${J(rm.result)})`);
  r.ok(logOf(w, code).length === keys.length && [1, 2, 3].every(n => live(P[n]).length === keys.length - order.filter(o => o.by === n).length), `كل الخطوط عند كل الثلاثة (${[1, 2, 3].map(n => live(P[n]).length)})`);
  r.ok([1, 2, 3].every(n => !/في غير دوره/.test(P[n].toasts())), 'لا إنذار كاذب');
  noErr(r, w); noDeny(r, w); w.dispose(); return r;
}

// المراجعة H1، M4، M5: خروج لاعب في دوره وما يليه
export async function judgeExitRaces(verbose = false) {
  const r = suite('الجماعي وخروج صاحب الدور: نقل متأخر لا يأخذ الدور ممن وصله، وساعة جهاز متأخرة لا ترفض خطي، وخط رُفض نهائياً يعود الحَكَم بعده للسجل'); r.verbose = verbose;
  {
    const w = new World(); w.quiet = true; const { P, code } = await trio(w);
    push(P[1], { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(500);
    P[2].safe(() => P[2].om.leaveRoom({ announce: true })); await w.run(700);
    push(P[3], { key: K[4], nextTurn: 1, bankLeft: 170, clock: true }); await w.run(300);     // خط 3 يسبق نقل الدور بلحظة
    { const p = forge(w, P[1], code, { key: '__skip__', w: 2, nextTurn: 3 }); await w.run(500); await p; }
    push(P[1], { key: K[5], nextTurn: 3, bankLeft: 160, clock: true }); await w.run(3500);
    r.ok(live(P[3]).length === 2 && live(P[3])[1].key === K[5] && live(P[3])[1].nextTurn === 3 && !/في غير دوره/.test(P[3].toasts()), `الدور بقي لصاحبه بعد نقل متأخر (${J(live(P[3]))} ${P[3].toasts()})`);
    // نقل الدور عن حاضر: لا أثر له
    push(P[3], { key: K[6], nextTurn: 1, bankLeft: 150, clock: true }); await w.run(500);
    { const p = forge(w, P[3], code, { key: '__skip__', w: 1, nextTurn: 3 }); await w.run(300); await p; }
    push(P[1], { key: K[7], nextTurn: 3, bankLeft: 150, clock: true }); await w.run(3500);
    r.ok(live(P[3]).length === 3 && live(P[3])[2].key === K[7], 'ونقل الدور عن لاعب حاضر لا يأخذ دوره');
    noErr(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true; const { P, code } = await trio(w);
    push(P[1], { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(500);
    P[2].safe(() => P[2].om.leaveRoom({ announce: true })); await w.run(6000);
    const sk = logOf(w, code).filter(m => m.key === '__skip__'), c = w.server.getAt(`rooms/${code}/clock`);
    r.ok(sk.length === 1 && sk[0].w === 2 && sk[0].nextTurn === 3 && c.currentPlayer === 3 && c.m === '0001', `الدور العالق على من خرج يُنقل عنه باسم مقعده (${J(sk)})`);
    noErr(r, w); noDeny(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true; const { P, code } = await trio(w);
    push(P[1], { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(500);
    P[2].safe(() => P[2].om.leaveRoom({ announce: true })); await w.run(1500);
    const outAt = seatDb(w, code, 2).outAt, v = P[3].om._judge({ by: 3, seq: 77, key: K[4], t: outAt - 1500 });   // كما يصل خطي من الحزمة قبل تأكيده: وقته تقدير جهازي
    r.ok(typeof outAt === 'number' && v.ok === true && v.turn === 1, `خطي وساعة جهازي متأخرة 1.5 ثانية (${J(v)})`);
    const u = P[1].om._judge({ by: 3, seq: 78, key: K[5], t: outAt - 1500 }); r.ok(u.ok === false && u.why === 'turn', 'وخط غيري بوقت قبل الخروج مرفوض');
    noErr(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true; const { P, code } = await trio(w);
    push(P[1], { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(500);
    const X = P[2], uid2 = X.uid;
    // 2 يرسم بلا شبكة (الحَكَم عنده رآه: نسخة الحزمة المحلية)، ويُخرَج لغيابه، ثم يعود
    X.drop({ offlineMs: 45 * SEC, serverDetectMs: 1000 }); await w.run(300);
    X.om._judge({ by: 2, seq: 5, key: K[4], t: clock.now }); push(X, { key: K[4], nextTurn: 3, bankLeft: 170, clock: true });
    await waitFor(w, () => seatDb(w, code, 2).active === false, 60 * SEC); await waitFor(w, () => X.connected, 60 * SEC); await w.run(4000);
    r.ok((X.mods.ctx.__undone || []).join() === K[4], `خطي المرفوض مُحي من لوحتي (${J(X.mods.ctx.__undone)})`);
    const n0 = live(X).length;
    push(P[3], { key: K[4], nextTurn: 1, bankLeft: 170, clock: true }); await w.run(800);
    push(P[1], { key: K[5], nextTurn: 3, bankLeft: 160, clock: true }); await w.run(3500);
    r.ok(live(X).length === n0 + 2 && live(X)[n0].key === K[4] && live(X)[n0 + 1].key === K[5] && !/في غير دوره/.test(X.toasts()), `وخطوط الباقين تصلني، ولو على المكان نفسه (${J(live(X).slice(n0))} ${X.toasts()})`); void uid2;
    noErr(r, w); w.dispose();
  }
  return r;
}

// المراجعة H2، M3: غرفة من قبل التحديث، وخريطة عناصر لم تصل
export async function judgeOldRoomNoMap(verbose = false) {
  const r = suite('غرفة بدأت قبل التحديث: لا عودة إليها ولا مشاهدة، والسبب ظاهر — وخريطة عناصر لم تصل الضيف: لوحته بلا عناصر وبلا إنذار كاذب'); r.verbose = verbose;
  {
    const w = new World(); w.quiet = true; const { A, B, code } = await duo(w);
    push(A, { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(400);
    B.closeTab(); await w.run(300); w.server.setAt(`rooms/${code}/pv`, 37); w.server.notify();
    const B2 = await w.client('باسل', { uid: B.uid, tab: B.tab, resume: true, judge: true }); await w.run(6000);
    r.ok((B2.mods.ctx.__replayed || []).length === 0 && !B2.matches.length && /تحدّثت اللعبة أثناء مباراتك/.test(B2.toasts()), `لا عودة بلوحة فارغة (${B2.toasts()})`);
    { const w2 = new World(); w2.quiet = true; const X = await duo(w2); X.B.closeTab(); await w2.run(300); w2.server.setAt(`rooms/${X.code}/elementMap`, null); w2.server.notify();
      const Y = await w2.client('باسل', { uid: X.B.uid, tab: X.B.tab, resume: true, judge: true }); await waitFor(w2, () => Y.mods.config.onlinePlayerNum === 2 && Y.om.roomCode, 15 * SEC); await w2.run(2500);
      r.ok(Y.mods.config._mapMissing === true && Y.om._judge({ by: 1, seq: 1, key: '__pw__', pw: 'water', t: clock.now }).ok, 'عائد قبل بثّ الخريطة: لا يحكم على السمك'); w2.dispose(); }
    const V = await w.client('فاتن', { judge: true }); let why = null; V.safe(() => V.om.spectateCheck(code).then(x => { why = x; })); await w.run(600);
    r.ok(/قبل تحديث اللعبة/.test(why || ''), `ولا مشاهدة (${why})`);
    w.server.setAt(`rooms/${code}/pv`, 39); w.server.notify(); V.safe(() => V.om.spectateCheck(code).then(x => { why = x; })); await w.run(600);
    r.ok(/حدّث الصفحة/.test(why || ''), 'وغرفة أحدث: حدّث الصفحة');
    noErr(r, w); w.dispose();
  }
  {
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد', { judge: true }), B = await w.client('باسل', { judge: true });
    A.createDuoRoom(); await w.run(1200); B.joinCode(A.om.roomCode);
    await waitFor(w, () => A.matches.length && B.matches.length, 15000); await w.run(12 * SEC);
    A.mods.config._sharedElementMap = { '0,0': 'water' };          // المالك يعرف خريطته، ولم تصل الضيف
    r.ok(J(B.mods.config._sharedElementMap) === '{}' && B.mods.config._mapMissing === true && !A.mods.config._mapMissing, `لوحة الضيف بلا عناصر (${J(B.mods.config._sharedElementMap)})`);
    push(A, { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(300); push(B, { key: K[1], nextTurn: 1, bankLeft: 175, clock: true }); await w.run(300);
    push(A, { key: K[8], nextTurn: 2, bankLeft: 170, clock: true }); await w.run(300); push(B, { key: K[2], nextTurn: 1, bankLeft: 170, clock: true }); await w.run(300);
    push(A, { key: K[3], nextTurn: 1 }); await w.run(300); A.safe(() => A.om.logPower('water')); push(A, { key: K[5], nextTurn: 1 }); await w.run(300); push(A, { key: K[6], nextTurn: 2, bankLeft: 160, clock: true }); await w.run(500);
    r.ok(live(B).length === 5 && live(B)[4].key === K[6] && live(B)[4].nextTurn === 2 && !/في غير دوره/.test(B.toasts()), `سمكة المالك عند الضيف بلا إنذار (${J(live(B).map(m => [m.key, m.nextTurn]))})`);
    noErr(r, w); noDeny(r, w); w.dispose();
  }
  return r;
}

export async function judgeMulti(verbose = false) {
  const r = suite('الجماعي: خط في غير الدور يُرفض عند الجميع بعد مهلة خبر الخروج، وخروج صاحب الدور لا يُحسب مخالفة لمن بعده، وإخراج نافد الوقت كتابة واحدة'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد', { judge: true }), B = await w.client('باسل', { judge: true }), C = await w.client('كريم', { judge: true });
  A.createCodeRoom(3); await w.run(400);
  const code = A.codeShown();
  B.joinCode(code); await w.run(600); C.joinCode(code); await w.run(800);
  A.startCode();
  await waitFor(w, () => A.matches.length, 4000); w.server.setAt(`rooms/${code}/elementMap`, { '0,0': 'gem' }); w.server.notify();
  await waitFor(w, () => A.matches.length && B.matches.length && C.matches.length, 12000);
  A.mods.config._sharedElementMap = { '0,0': 'gem' };
  await w.run(12 * SEC);
  const at = (n) => [A, B, C].find(x => x.om.playerNum === n), P1 = at(1), P2 = at(2), P3 = at(3);
  push(P1, { key: K[0], nextTurn: 2, bankLeft: 175, clock: true }); await w.run(500);
  r.ok(live(P2).length === 1 && live(P3).length === 1 && live(P3)[0].nextTurn === 2, 'الأول وصل الاثنين');
  // 3 يلعب في دور 2
  { const p = forge(w, P3, code, { key: K[4], nextTurn: 1 }); await w.run(1000); await p; }
  r.ok(live(P1).length === 0 && live(P2).length === 1 && !/في غير دوره/.test(P2.toasts()), 'ينتظر خبر خروج لحظة');
  await w.run(2500);
  r.ok(live(P1).length === 0 && live(P2).length === 1 && /في غير دوره/.test(P1.toasts()) && /في غير دوره/.test(P2.toasts()), 'ثم يُرفض عند الاثنين');
  // 2 ينسحب في دوره، و3 يلعب بعده بلا نقل دور مسجّل
  P2.safe(() => P2.leaveRoomBtn ? P2.leaveRoomBtn() : P2.om.leaveRoom({ announce: true })); await w.run(1500);
  push(P3, { key: K[5], nextTurn: 1, bankLeft: 170, clock: true }); await w.run(3500);
  r.ok(live(P1).length === 1 && live(P1)[0].key === K[5] && live(P1)[0].nextTurn === 1, `خط من يلي المنسحب مقبول (${J(live(P1))})`);
  noErr(r, w); w.dispose(); return r;
}
export const JUDGE38_ALL = [judgePure, judgeDuoNet, judgeResumeWatch, judgeClock, judgeLostAck, judgeFarNumbers, judgeMulti, judgeMultiEnd, judgeExitRaces, judgeOldRoomNoMap, judgeSecondMatch];
