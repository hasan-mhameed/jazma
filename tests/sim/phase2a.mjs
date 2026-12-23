// 2أ — المرحلة 2 (الأصدقاء): حالة "👁️ يشاهد" وكود المباراة في الحضور (يقرؤه الأصدقاء فيظهر زر "شاهد")، والمشاهدة من
// قائمة الأصدقاء (watchMatch: مباراة جارية فقط)، ونهاية المشاهدة "متصل" (لا "في مباراة" — مراجعة التصميم M8)، ولا يشاهد
// اللاعب مباراته من حسابه — بالكود الحقيقي (firebase.js + onlineGame.js + presence.js + inviteUI.js) فوق القواعد المنشورة
import { World } from './harness.mjs';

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
const P = (c) => c.world.server.getAt('users/' + c.uid + '/presence') || {};
const st = (c) => P(c).state;
const pc = (c) => P(c).c;

// مباراة ثنائية بالكود جارية
async function duoMatch(w, X, Y) {
  X.createDuoRoom(); await w.run(1200);
  const code = X.om.roomCode;
  Y.joinCode(code);
  await waitFor(w, () => X.matches.length && Y.matches.length, 8000);
  await w.run(4000);
  return code;
}
// كما يفعل main.js (watchFriendMatch) بعد إنهاء ما فيه اللاعب: شاشة الأونلاين ثم onlineUI.watchMatch(الكود)
// (الساعة وهمية: ننتظر النتيجة ونحن ندفع الوقت — null = نجحت، أو نص الخطأ)
async function watch(w, c, code, ms = 8000) {
  c.event('act', `👁️ شاهد ${code}`);
  let res;
  c.onlineUI.watchMatch(code).then(() => { res = null; }, (e) => { res = String((e && e.message) || e); });
  await waitFor(w, () => res !== undefined, ms);
  return res === undefined ? 'لم تنتهِ' : res;
}

// ── 1) الكود في الحضور طوال حياته: يُكتب مع المباراة والمشاهدة، ويُمحى مع النهاية والخروج والانقطاع ──
export async function presenceCodeLifecycle(verbose = false) {
  const r = suite('2أ: كود المباراة في الحضور — مع "في مباراة" و"يشاهد" فقط، ويُمحى مع النهاية والخروج وأمر الانقطاع؛ ومشاهد مباراة انتهت "متصل" لا "في مباراة"'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم'), D = await w.client('داني');
  const code = await duoMatch(w, A, B);
  r.ok(st(A) === 'playing' && pc(A) === code && st(B) === 'playing' && pc(B) === code, `اللاعبان "في مباراة" مع كودها (${st(A)} ${pc(A) === code}/${st(B)} ${pc(B) === code})`);
  // لعبة ضد الكمبيوتر: "في مباراة" بلا كود (لا تُشاهَد — قرار 10-أ)
  D.event('act', 'لعبة ضد الكمبيوتر'); D.mods.config.online = false; D.mods.state.gameFinished = false;
  D.el('board').classList.remove('hidden'); D.onlineUI.startPresenceSync();
  await w.run(1500);
  r.ok(st(D) === 'playing' && pc(D) == null, `ضد الكمبيوتر: "في مباراة" بلا كود (${st(D)} ${pc(D)})`);
  // المشاهد من زر الصديق — وأثناء التحميل "يشاهد" لا "🔵 في مباراة" ولو لحظة
  const k0 = C.presence.length;
  const err = await watch(w, C, code);
  await w.run(6000);
  const during = C.presence.slice(k0).map(x => x.s);
  r.ok(!during.includes('playing'), `أثناء تحميل المشاهدة: لا "في مباراة" عند أصدقائه (${during.join('→') || '—'})`);
  r.ok(err == null && C.mods.config.spectator === true, 'كريم يشاهد من زر الصديق' + (err ? `: ${err}` : ''));
  r.ok(st(C) === 'watching' && pc(C) === code, `المشاهد "👁️ يشاهد" مع كود المباراة (${st(C)} ${pc(C) === code ? '+كود' : pc(C)})`);
  r.ok(w.server.getAt(`rooms/${code}/spectators/${C.uid}`) != null, 'خانة المشاهد في الغرفة (العدّاد)');
  r.ok(C.onlineUI.activity() === 'done', `نشاط المشاهد "done" (الدعوات تصله وتُخرجه بهدوء — قرار 4): ${C.onlineUI.activity()}`);
  // باسل ينسحب: المشاهد يرى النهاية — المباراة انتهت عنده واللوحة ظاهرة تحت التنبيه
  B.withdraw();
  await w.run(5000);
  r.ok(C.mods.config.spectator === false && C.mods.state.gameFinished === true, `نهاية المشاهدة: انتهت عند المشاهد (spectator=${C.mods.config.spectator} fin=${C.mods.state.gameFinished})`);
  r.ok(st(C) === 'online' && pc(C) == null, `(مراجعة M8) بعد نهاية ما يشاهده: "متصل" بلا كود — لا "في مباراة" (${st(C)} ${pc(C)})`);
  r.ok(C.onlineUI.activity() === 'done', `ونشاطه "done" لا "playing" (كانت تُرفض دعواته): ${C.onlineUI.activity()}`);
  r.ok(st(A) === 'online' && pc(A) == null, `الفائز "متصل" والكود مُحي (${st(A)} ${pc(A)})`);
  const writes = C.presence.length;
  await w.run(4000);
  r.ok(C.presence.length === writes, 'لا كتابات حضور متكررة على شاشة نهاية المشاهدة');
  // مباراة جديدة، والمشاهد ينقطع (يغلق تبويبه): أمر الانقطاع يكتب "غير متصل" ويمحو الكود
  C.exitToMenu(); await w.run(1000);
  const A2 = await w.client('أيمن'), B2 = await w.client('بشير');
  const code2 = await duoMatch(w, A2, B2);
  r.ok(await watch(w, C, code2) == null, 'كريم يشاهد مباراة ثانية');
  await w.run(4000);
  r.ok(st(C) === 'watching' && pc(C) === code2, `الكود صار المباراة الثانية (${st(C)} ${pc(C) === code2 ? '+كود2' : pc(C)})`);
  C.drop({ offlineMs: 60_000, serverDetectMs: 500 });
  await w.run(3000);
  r.ok(st(C) === 'offline' && pc(C) == null, `انقطع المشاهد: أمر الانقطاع "غير متصل" ومحا الكود (${st(C)} ${pc(C)})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 2) زر "شاهد" (watchMatch): مباراة جارية فقط، والتنقّل بين مباراتين، ولا مباراتي من حسابي ──
export async function watchMatchEntry(verbose = false) {
  const r = suite('2أ: المشاهدة من قائمة الأصدقاء — مباراة جارية فقط (لا غرفة تنتظر أو لوبي أو منتهية)، والانتقال لمباراة أخرى يكتب كودها، ولا يشاهد اللاعب مباراته من حسابه'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
  const E = await w.client('عمر'), F = await w.client('فادي');
  // غرفة ثنائية تنتظر (لم تبدأ)
  E.createDuoRoom(); await w.run(1200);
  const waitingCode = E.om.roomCode;
  let err = await watch(w, C, waitingCode);
  r.ok(err && /لم تبدأ/.test(err) && C.mods.config.spectator !== true, `غرفة تنتظر: "لم تبدأ بعد" (${err})`);
  r.ok(w.server.getAt(`rooms/${waitingCode}/spectators/${C.uid}`) == null, 'ولا خانة مشاهد فيها');
  r.ok(C.onlineUI.activity() === 'idle' && st(C) === 'online', `ورجع كريم بلا مباراة (${C.onlineUI.activity()} ${st(C)})`);
  // (مراجعة الدفعة H2 — شبكة أمان) لاعب في غرفة (عمر ينتظر في غرفته) لا يتحوّل مشاهداً لغيرها — يترك مقعده فيخسر
  const E0 = E.om.roomCode;
  const errE = await watch(w, E, waitingCode);
  r.ok(errE && /في غرفة/.test(errE) && E.om.roomCode === E0 && !E.om.isSpectator, `صاحب غرفة تنتظر: "أنت في غرفة أو مباراة الآن" وبقي في غرفته (${errE})`);
  // لوبي جماعي (لم يبدأ)
  F.createCodeRoom(3); await w.run(600);
  const lobbyCode = F.codeShown();
  err = await watch(w, C, lobbyCode);
  r.ok(err && /لم تبدأ/.test(err), `لوبي جماعي: "لم تبدأ بعد" (${err})`);
  // مباراة جارية ثم أخرى
  const code1 = await duoMatch(w, A, B);
  r.ok(await watch(w, C, code1) == null, 'يشاهد المباراة الأولى');
  await w.run(3000);
  r.ok(pc(C) === code1, 'الكود في حضوره = الأولى');
  C.exitToMenu(); await w.run(800);
  r.ok(st(C) === 'online' && pc(C) == null && w.server.getAt(`rooms/${code1}/spectators/${C.uid}`) == null, `خرج: "متصل" بلا كود، وخانته في الأولى مُحيت (${st(C)} ${pc(C)})`);
  const G = await w.client('غسان'), H = await w.client('هاني');
  const code2 = await duoMatch(w, G, H);
  r.ok(await watch(w, C, code2) == null, 'يشاهد المباراة الثانية');
  await w.run(3000);
  r.ok(st(C) === 'watching' && pc(C) === code2, `الكود صار الثانية (${pc(C) === code2})`);
  // منتهية
  C.exitToMenu(); await w.run(500);
  H.withdraw(); await w.run(4000);
  err = await watch(w, C, code2);
  r.ok(err && /انتهت/.test(err), `مباراة انتهت: "انتهت هذه المباراة" (${err})`);
  // مباراتي من حسابي (تبويب ثانٍ بالحساب نفسه — 3.9 يوقف الأول): "هذه مباراتك"، ولا خانة مشاهد
  const A2 = await w.client('أحمد-تبويب2', { uid: A.uid });
  await w.run(1500);
  err = await watch(w, A2, code1);
  r.ok(err && /مباراتك/.test(err), `مباراتي من حسابي: "هذه مباراتك — لا تُشاهَد من حسابك" (${err})`);
  r.ok(w.server.getAt(`rooms/${code1}/spectators/${A.uid}`) == null, 'ولا خانة مشاهد باسمي في مباراتي');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 3) الدعوة والمشاهدة: من يشاهد تصله الدعوة ويقبلها (تُنهي مشاهدته)، ودعوتي وأنا أشاهد بعد سؤالي ──
export async function inviteWhileWatching(verbose = false) {
  const r = suite('2أ: الدعوة والمشاهدة — صديق يشاهد تصله دعوتي فيقبلها وتنتهي مشاهدته بهدوء (قرار 4)؛ وإرسالي دعوة وأنا أشاهد يسألني أولاً (قرار 10-هـ)'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم'), D = await w.client('داني');
  const code = await duoMatch(w, A, B);
  r.ok(await watch(w, C, code) == null, 'كريم يشاهد');
  await w.run(3000);
  // (مراجعة الدفعة L3) دعوة تصل وكريم ما زال يُحمّل مشاهدة (زر الكود): تظهر ولا تُرفض تلقائياً كمن يلعب
  {
    const E = await w.client('عمر'), F = await w.client('فادي'), G = await w.client('غسان');
    const codeEF = await duoMatch(w, E, F);
    G.watchCode(codeEF);
    D.invite(G);
    await w.run(3000);
    r.ok(!D.inviteEnds.includes('playing') && !!G.invitePopup(), `دعوة وصلت أثناء تحميل المشاهدة: ظهرت ولم تُرفض "في مباراة" (${D.inviteEnds.join() || '—'})`);
    G.el('invite-reject-btn')?.click(); await w.run(2000);
  }
  // داني يدعو كريم (يشاهد): تظهر الدعوة، والقبول يخرجه من المشاهدة إلى مباراة داني
  D.invite(C);
  await waitFor(w, () => !!C.invitePopup(), 6000);
  r.ok(!!C.invitePopup(), 'الدعوة ظهرت عند من يشاهد (لم تُرفض تلقائياً كمن يلعب)');
  C.acceptInvite();
  await waitFor(w, () => C.matches.length >= 2 && D.matches.length >= 1, 10000);
  await w.run(2000);
  r.ok(C.mods.config.spectator === false && st(C) === 'playing' && pc(C) === D.om.roomCode, `قبِل: خرج من المشاهدة إلى مباراة داني ("في مباراة" بكودها) (${st(C)})`);
  r.ok(w.server.getAt(`rooms/${code}/spectators/${C.uid}`) == null, 'وخانته في المباراة التي كان يشاهدها مُحيت');
  // باسل يشاهد مباراة كريم وداني، ثم يدعو أحمد: السؤال أولاً — "لا" تُبقيه يشاهد، و"نعم" ترسل الدعوة
  B.withdraw(); await w.run(4000);                 // مباراتهما تنتهي أولاً (لا انسحابان معاً)
  A.exitToMenu(); B.exitToMenu(); await w.run(1500);
  r.ok(await watch(w, B, C.om.roomCode) == null, 'باسل يشاهد مباراة كريم وداني');
  await w.run(3000);
  B.confirmAnswer = false;
  B.invite(A); await w.run(1500);
  r.ok(B.confirmAsked >= 1 && B.mods.config.spectator === true && !B.outgoing(), `"لا": لم تُرسَل الدعوة وبقي يشاهد (سُئل ${B.confirmAsked})`);
  B.confirmAnswer = true;
  B.invite(A);
  await waitFor(w, () => !!A.invitePopup(), 6000);
  r.ok(B.confirmAsked >= 2 && B.mods.config.spectator === false && !!A.invitePopup(), '"نعم": خرج من المشاهدة وأُرسلت الدعوة');
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

// ── 4) (مراجعة الدفعة H1 وM1) كود غرفة تنتظر لا يصل لأصدقائي أبداً: معالج اتصال مباراة جماعية سابقة كان يكتب "في مباراة"
//     وكود غرفتي الخاصة الجديدة وهي تنتظر (فيدخلها صديق بالكود)، ومشاهدة غرفة تنتظر بالكود كانت تنشر كودها ──
export async function waitingCodeNeverPublished(verbose = false) {
  const r = suite('2أ (مراجعة الدفعة): كود غرفة تنتظر لا يُنشر في حضوري — لا من معالج اتصال مباراة سابقة، ولا من مشاهدة غرفة لم تبدأ'); r.verbose = verbose;
  const w = new World(); w.quiet = true;
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
  A.createCodeRoom(3); await w.run(400);
  const code = A.codeShown();
  B.joinCode(code); await w.run(600); C.joinCode(code); await w.run(800);
  A.startCode();
  await waitFor(w, () => A.matches.length && B.matches.length && C.matches.length, 8000);
  await w.run(6000);
  C.drop({ offlineMs: 45000, serverDetectMs: 1500 });
  await w.run(48000);
  r.ok(C.mods.og.isOutOfMatch() === true && st(C) === 'watching' && pc(C) === code, `كريم خرج من المباراة ويتابعها: "يشاهد" بكودها (${st(C)})`);
  C.exitToMenu(); await w.run(3000);
  C.createDuoRoom(); await w.run(3000);
  const lobbyCode = C.om.roomCode;
  r.ok(!!lobbyCode && w.server.getAt(`rooms/${lobbyCode}/status`) === 'waiting', 'كريم ينتظر في غرفة خاصة جديدة');
  r.ok(st(C) !== 'playing' && pc(C) == null, `وهو ينتظر: لا "في مباراة" ولا كود غرفته (${st(C)} ${pc(C) === lobbyCode ? 'كود الغرفة!' : pc(C)})`);
  // انقطاع قصير وهو ينتظر: عودة الاتصال لا تكتب "في مباراة" باسم المباراة القديمة
  C.drop({ offlineMs: 2000, serverDetectMs: 300 });
  await w.run(8000);
  r.ok(st(C) !== 'playing' && pc(C) == null, `بعد انقطاع قصير وهو ينتظر: كذلك (${st(C)} ${pc(C)})`);
  // 2ب (2.5): زر "شاهد بالكود" أُزيل — لا مدخل يشاهد غرفة تنتظر (كل المداخل لمباراة جارية فقط)، فكودها لا يُنشر بالمشاهدة
  const E = await w.client('عمر'), F = await w.client('فادي');
  E.createDuoRoom(); await w.run(1200);
  const waitCode = E.om.roomCode;
  let err = null;
  F.om.joinAsSpectator(waitCode, { liveOnly: true }).then(() => { err = 'دخل'; }, (e) => { err = e.message; });
  await w.run(3000);
  r.ok(/لم تبدأ/.test(err || '') && F.mods.config.spectator !== true && w.server.getAt(`rooms/${waitCode}/spectators/${F.uid}`) == null,
    `مشاهدة غرفة تنتظر (مدخل المشاهدة لمباراة جارية فقط): رُفضت (${err})`);
  r.ok(pc(F) == null, `كود الغرفة المنتظرة لا يُنشر في حضوره (${st(F)} ${pc(F) === waitCode ? 'الكود!' : pc(F)})`);
  noDeny(r, w); noErr(r, w); w.dispose();
  return r;
}

export const PHASE2A_ALL = [presenceCodeLifecycle, watchMatchEntry, inviteWhileWatching, waitingCodeNeverPublished];
