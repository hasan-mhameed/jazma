// 🔬 فحوص firebase.js بحزمة Firebase الحقيقية (10.12.0، نفس نسخة الموقع) فوق خادم وهمي محلي.
// المحاكي (tests/sim) يختبر منطق اللعبة كله لكن بقاعدة بيانات مبسّطة؛ هنا نختبر ما لا يراه:
// سلوك الحزمة الداخلي — المعاملة تُلغى بكتابة محلية على مسارها أو بتطبيق أوامر الانقطاع محلياً لحظة
// الانقطاع، والإلغاء على مسار يشمل ما تحته، والكتابات تنتظر عودة الشبكة. (أُضيفت في مراجعة v35.7 الثانية)
// ومنذ v36.0: auth.js الحقيقي (التسجيل بإيميل) فوق وسيط يضيف زمن الشبكة — ترتيب الحزمة للعمليات المعلّقة عند أول اتصال.
// التشغيل: cd tests/realsdk && npm install && npm test
// فحص الطفرات: JAZAM_FIREBASE_JS=<نسخة قديمة من firebase.js> npm test  (يجب أن تفشل) — وكذلك JAZAM_INVITE_JS وJAZAM_AUTH_JS
import { pathToFileURL } from 'node:url';
import { FakeRTDB } from './fakertdb.mjs';
import { gen, genInvite, genAuth, genFriends, genPresence, genNumbers } from './gen.mjs';
import { ref as dbRef, update as dbUpdate, get as dbGet, onValue as dbOnValue, query as dbQuery, limitToLast as dbLimitToLast } from 'firebase/database';
import fsx from 'node:fs';
import { memberOnlyRooms } from '../shared/roomsOverlay.mjs';
import { RULES as PROJECT_RULES } from './fakertdb.mjs';
import net from 'node:net';
import { spawn } from 'node:child_process';

const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function suite(name) {
  const r = { name, pass: 0, fail: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push(msg); } };
  results.push(r);
  return r;
}

// عالم: خادم + ثلاثة أجهزة (أحمد A = المنشئ/المقعد 1، باسل B، كريم C) ومباراة جماعية جارية
async function liveMatch3({ start = true } = {}) {
  const S = new FakeRTDB(); const port = await S.listen();
  const devs = {};
  for (const d of ['A', 'B', 'C']) devs[d] = await import(pathToFileURL(gen(d, port)).href);
  const A = devs.A.onlineManager, B = devs.B.onlineManager, C = devs.C.onlineManager;
  const { code } = await A.createMultiRoom({ rows: 4, cols: 4 }, 'أحمد', 3);
  await B.joinMultiRoom(code, 'باسل'); await C.joinMultiRoom(code, 'كريم');
  await wait(200);
  if (start) { await A.startMultiGame(); await wait(700); }
  const seat = uid => S.getAt(`rooms/${code}/players/${uid}`) || {};
  const armedFor = uid => [...S.conns].reduce((n, c) => n + c.ondisc.filter(o => String(o.p).includes(`/players/${uid}`)).length, 0);
  // 3.6أ: أمر محو النبض (live/<الكود>/<المقعد>) — بديل ختم الانقطاع: الباقون يحكمون بالغياب من النبض
  const liveArmed = n => [...S.conns].reduce((k, c) => k + c.ondisc.filter(o => String(o.p).replace(/^\//, '') === `live/${code}/${n}`).length, 0);
  const beat = n => S.getAt(`live/${code}/${n}`);
  return { S, port, devs, A, B, C, code, seat, armedFor, liveArmed, beat };
}

// ── 1) زر الخروج بلا شبكة ثم العودة: لا مقعد عالق "نشط" ──
// (مراجعة v35.7 الثانية: معاملة الانسحاب تنتظر الشبكة، وعند العودة كان معالج العودة يمسح ختم الانقطاع
//  بكتابة على المقعد فيُلغي المعاملة، ثم تُلغى كل أوامر الانقطاع: مقعد نشط بلا ختم والباقون ينتظرون بنكه)
async function offlineExitThenReconnect() {
  const r = suite('زر الخروج بلا شبكة ثم العودة → المقعد يخرج (لا مقعد عالق)، والزر لا يعلّق');
  const W = await liveMatch3();
  const { B, devs, seat } = W;
  // معالج العودة كما في الواجهة، لكن بلا حارسها (نثبت أن firebase.js نفسه لا يكتب على مقعد ينسحب)
  B.onConnectionChange(c => { if (c) B.clearMyDisconnectMark(); });
  devs.B.__off(); await wait(300);
  const t0 = Date.now();
  const res = await Promise.race([B.leaveRoom({ announce: true }), wait(6000).then(() => 'hung')]);
  r.ok(res !== 'hung' && Date.now() - t0 < 1500, `زر الخروج بلا شبكة لا يعلّق (${res === 'hung' ? 'علّق' : (Date.now() - t0) + 'ms'})`);
  await wait(300); devs.B.__on(); await wait(2000);
  const s = seat('uB');
  r.ok(s.active === false, `بعد العودة: مقعد باسل خارج (${JSON.stringify({ active: s.active ?? null, why: s.outReason ?? null })})`);
  r.ok(s.outReason === 'left', `وسببه "انسحب" (${s.outReason ?? null})`);
  r.ok(W.armedFor('uB') === 0, `لا أوامر انقطاع باقية لمقعده بعد حسم انسحابه (${W.armedFor('uB')})`);
  W.S.close();
}

// ── 2) انقطاع لحظي بعد ضغط الخروج مباشرة: الانسحاب يُعاد ويُعتمد ──
// (Firebase يطبّق أوامر الانقطاع محلياً لحظة الانقطاع — كتابة على المقعد تُلغي المعاملة المنتظرة)
async function blipDuringWithdraw() {
  const r = suite('انقطاع لحظي أثناء الانسحاب → المعاملة تُعاد بعد العودة ويُعتمد "انسحب"');
  const W = await liveMatch3();
  const { B, devs, seat } = W;
  B.onConnectionChange(c => { if (c) B.clearMyDisconnectMark(); });
  const leaving = B.leaveRoom({ announce: true });
  devs.B.__off();                         // الشبكة تسقط لحظة الضغط، قبل أن يعتمد الخادم الانسحاب
  await wait(400); devs.B.__on();
  const res = await leaving;
  await wait(1500);
  const s = seat('uB');
  r.ok(s.active === false && s.outReason === 'left', `المقعد: "انسحب" (${JSON.stringify({ active: s.active ?? null, why: s.outReason ?? null })})`);
  r.ok(s.disconnectedAt == null, 'وختم الانقطاع الذي كتبه الخادم عند سقوط الشبكة مُسح مع الانسحاب');
  r.ok(res && res.withdraw && res.withdraw.ok === true, 'حُسم خلال انتظار الزر (عادت الشبكة بسرعة)');
  r.ok(W.armedFor('uB') === 0, `لا أوامر انقطاع باقية لمقعده (${W.armedFor('uB')})`);
  W.S.close();
}

// ── 3) الخروج العادي (بشبكة): يُعتمد فوراً مع القائمة، وتُلغى أوامر الانقطاع ──
async function onlineExit() {
  const r = suite('الانسحاب بشبكة سليمة → يُعتمد من أول محاولة مع قائمة الخادم');
  const W = await liveMatch3();
  const { B, seat } = W;
  const res = await B.leaveRoom({ announce: true });
  await wait(200);   // إلغاءات أوامر الانقطاع تُرسل بلا انتظار ردودها — نمهل الخادم لحظة لينفّذها بترتيبها
  const s = seat('uB');
  r.ok(res && res.withdraw && res.withdraw.ok === true && res.withdraw.players?.uB?.active === false, 'leaveRoom ترجع القائمة المعتمدة وفيها خروجه');
  r.ok(s.active === false && s.outReason === 'left' && typeof s.outAt === 'number', `المقعد: "انسحب" بلحظة خادم (${s.outReason ?? null})`);
  r.ok(W.armedFor('uB') === 0, `لا أوامر انقطاع باقية لمقعده (${W.armedFor('uB')})`);
  const a = seat('uA'), c = seat('uC');
  r.ok(a.active !== false && c.active !== false, 'أحمد وكريم ما زالا في المباراة');
  W.S.close();
}

// ── 4) (3.6أ) أوامر محو النبض مسلّحة لكل لاعب من لحظة البدء — للمنشئ (المقعد 1) أيضاً — وانقطاعه يمحو نبضه عند الخادم ──
// (كان: ختم الانقطاع disconnectedAt — وكان المنشئ يسلّحه ثم يلغي أوامر الغرفة كلها والإلغاء يشمل ما تحت المسار. النبض في
//  live/ خارج الغرفة: إلغاءات أوامر اللوبي عند البدء — rooms/<الكود>/... — لا تمسّه مهما تأخرت عن تسليحه)
async function creatorStamp() {
  const r = suite('3.6أ: أمر محو النبض مسلّح لكل لاعب من لحظة البدء (والمنشئ)، وانقطاع المنشئ يمحو نبضه عند الخادم ومقعده باقٍ');
  const W = await liveMatch3({ start: false });
  const { A, devs, seat, liveArmed, beat } = W;
  const pre = W.S.denied.length;   // (رفض الانضمام الأول بذاكرة باردة قبلها متوقَّع)
  for (const [d, M] of Object.entries({ A, B: W.B, C: W.C })) M.onMultiStart(() => M.startMatchLive());   // كما تفعل الواجهة عند البدء
  await A.startMultiGame();
  await wait(900);
  r.ok(liveArmed(1) >= 1 && liveArmed(2) >= 1 && liveArmed(3) >= 1, `أوامر محو النبض مسلّحة عند الخادم بعد إلغاءات اللوبي (${[1, 2, 3].map(liveArmed)})`);
  r.ok([1, 2, 3].every(n => typeof beat(n)?.t === 'number'), `النبضات عند الخادم بوقته (${[1, 2, 3].map(n => typeof beat(n)?.t)})`);
  devs.A.__off(); await wait(500);
  r.ok(beat(1) == null && beat(2) && beat(3), 'انقطاع المنشئ محا نبضه عند الخادم وحده (فيحكم الباقون بغيابه)');
  r.ok(seat('uA').num === 1 && seat('uA').active !== false && seat('uA').disconnectedAt == null, 'ومقعده باقٍ بلا ختم (الخروج بعد مهلة الغياب، لا بأمر انقطاع)');
  const dn = W.S.denied.slice(pre);
  r.ok(dn.length === 0, 'لا رفض' + (dn[0] ? `: ${JSON.stringify(dn[0])}` : ''));
  W.S.close();
}

// ── 5) نفد وقتي أثناء انقطاع لحظي: خروجي "نفد وقته" يُعاد ويُعتمد ──
async function timeoutDuringBlip() {
  const r = suite('نفاد وقتي مع انقطاع لحظي → خروج "نفد وقته" يُعاد ويُعتمد');
  const W = await liveMatch3();
  const { B, devs, seat } = W;
  const p = B.markSelfInactive();
  devs.B.__off(); await wait(400); devs.B.__on();
  const players = await Promise.race([p, wait(6000).then(() => 'hung')]);
  await wait(500);
  r.ok(players !== 'hung' && players && players.uB && players.uB.active === false, 'markSelfInactive ترجع القائمة وفيها خروجي');
  const s = seat('uB');
  r.ok(s.active === false && s.outReason === 'time', `المقعد: "نفد وقته" (${JSON.stringify({ active: s.active ?? null, why: s.outReason ?? null })})`);
  W.S.close();
}


// ── 6) نقرة خروج ثانية أثناء انتظار الانسحاب (رفع بطيء) ثم إغلاق الصفحة: لا مقعد عالق ──
// (مراجعة v35.7 الثالثة: النقرة الثانية كانت تسلك المسار الهادئ فتلغي كل أوامر الانقطاع — ومعها ختمي.
//  3.6أ: لا ختم — المقعد إما خرج، أو لا نبض له عند الخادم فيحكم الباقون بغيابه ثم يُخرجونه بعد المهلة)
async function secondExitClick() {
  const r = suite('نقرة خروج ثانية أثناء انتظار الانسحاب ثم إغلاق الصفحة → المقعد ليس عالقاً (خرج، أو لا نبض له فيُحكم بغيابه)');
  const W = await liveMatch3();
  const { S, B, devs, seat, liveArmed, beat } = W;
  for (const M of [W.A, B, W.C]) M.startMatchLive();
  await wait(600);
  // رفع بطيء لمعاملة الانسحاب وحدها: لا يصل الخادمَ قبل 6 ثوانٍ
  S.delayFor = m => (m.t === 'd' && m.d.a === 'p' && /"outReason":"left"/.test(JSON.stringify(m.d.b.d || ''))) ? 6000 : null;
  r.ok(liveArmed(2) >= 1 && typeof beat(2)?.t === 'number', 'قبل الخروج: نبضه عند الخادم وأمر محوه مسلّح');
  B.leaveRoom({ announce: true });            // النقرة الأولى (انسحاب مؤكَّد)
  await wait(1000);
  B.leaveRoom({ announce: false });           // النقرة الثانية أثناء الانتظار (المسار الهادئ)
  await wait(1000);
  devs.B.__off();                              // أُغلقت الصفحة والانسحاب لم يصل بعد
  await wait(1000);
  const s = seat('uB');
  r.ok(s.active === false || beat(2) == null,
    `المقعد ليس عالقاً: خارج أو بلا نبض (${JSON.stringify({ active: s.active ?? null, beat: beat(2) ? 'باقٍ' : 'مُحي' })})`);
  r.ok(beat(1) && beat(3), 'نبض الباقين لم يتأثر');
  W.S.close();
}

// ── 7) انقطاع بعد البدء مباشرة قبل وصول تأكيدات الخادم: الختم مسلّح رغم ذلك ──
// (مراجعة v35.7 الثالثة: كان الختم يُسلَّح بعد تأكيد الإلغاءات — والانقطاع قبل التأكيد يُسقط التأكيد
//  نهائياً فلا يُسلَّح أبداً؛ ومعالج العودة في الواجهة يُسجَّل بعد البدء بلحظات فيفوته رجوع سريع)
async function dropBeforeStartAcks() {
  const r = suite('انقطاع بعد البدء مباشرة قبل وصول التأكيدات → مقعده باقٍ، وأمر محو نبضه وصل بترتيبه فنُفّذ، وبعد العودة نبض جديد وأمر مسلّح');
  const W = await liveMatch3({ start: false });
  const { S, A, B, devs, seat, liveArmed, beat, code } = W;
  const pre = S.denied.length;
  // الخادم ينفّذ طلبات باسل بترتيبها فوراً، لكن ردوده عليها تتأخر (فيسبقها الانقطاع)
  S.replyDelayFor = m => (m.t === 'd' && (m.d.a === 'oc' || m.d.a === 'o' || m.d.a === 'p') && /\/players\/uB|^\/?live\//.test(String(m.d.b.p))) ? 1500 : null;
  let started = false; B.onMultiStart(() => { started = true; B.startMatchLive(); });
  await A.startMultiGame();
  for (let i = 0; i < 400 && !started; i++) await wait(5);
  await wait(50);
  const armedBefore = liveArmed(2), beatBefore = typeof beat(2)?.t === 'number';
  devs.B.__off();                              // انقطع بعد بدء المباراة عنده بـ50ms
  await wait(400);
  const s = seat('uB');
  r.ok(s.num === 2 && s.active !== false, 'مقعده باقٍ في المباراة (أمر إزالة اللوبي أُلغي قبل الانقطاع)');
  r.ok(armedBefore >= 1 && beatBefore && beat(2) == null, `أمر محو نبضه وصل بترتيبه ولو لم يصل تأكيده — فمحاه الخادم عند انقطاعه (${JSON.stringify({ armedBefore, beatBefore, after: beat(2) ? 'باقٍ' : 'مُحي' })})`);
  S.replyDelayFor = null;
  devs.B.__on(); await wait(1500);
  r.ok(liveArmed(2) >= 1 && typeof beat(2)?.t === 'number', `بعد عودته السريعة: نبض جديد وأمر محوه مسلّح على الاتصال الجديد (${liveArmed(2)})`);
  const dn = S.denied.slice(pre);
  r.ok(dn.length === 0, 'لا رفض' + (dn[0] ? `: ${JSON.stringify(dn[0])}` : ''));
  W.S.close();
}


// ── 8) مغادرة هادئة (بعد نهاية المباراة أو الخروج منها) وانقطاع أثناء انتظار ردود الخادم: لا تعليق ──
// (مراجعة v35.7 الرابعة: كانت تنتظر ردّ كل إلغاء؛ والانقطاع يُسقط الرد نهائياً فلا تنتهي أبداً — وحارس
//  زر الخروج يبقى مغلقاً حتى إعادة تحميل الصفحة)
async function quietLeaveDuringDrop() {
  const r = suite('مغادرة هادئة مع انقطاع أثناء انتظار ردود الخادم → تنتهي فوراً (زر الخروج لا يعلق)');
  const W = await liveMatch3();
  const { S, B, devs, code } = W;
  S.replyDelayFor = m => (m.t === 'd' && m.d.a === 'oc' && String(m.d.b.p).includes(code)) ? 1500 : null;
  let settled = false; const t0 = Date.now(); let took = null;
  B.leaveRoom({ announce: false }).then(() => { settled = true; took = Date.now() - t0; });
  await wait(50); devs.B.__off();
  await wait(500); devs.B.__on();
  await wait(1500);
  r.ok(settled, `المغادرة انتهت (${settled ? took + 'ms' : 'ما زالت معلّقة'})`);
  r.ok(B.roomCode == null, 'وحالة الغرفة صُفّرت (لا غرفة قديمة عالقة للبحث التالي)');
  W.S.close();
}

// ── 9) المشاهد يغادر مع انقطاع أثناء انتظار الرد: لا تعليق ──
async function spectatorLeaveDuringDrop() {
  const r = suite('مشاهد يغادر مع انقطاع أثناء انتظار الرد → تنتهي فوراً');
  const W = await liveMatch3();
  const { S, code } = W;
  const D = await import(pathToFileURL(gen('D', W.port)).href);
  await D.onlineManager.joinAsSpectator(code); await wait(400);
  S.replyDelayFor = m => (m.t === 'd' && m.d.a === 'oc' && String(m.d.b.p).includes('/spectators/')) ? 1500 : null;
  let settled = false;
  D.onlineManager.leaveSpectator().then(() => { settled = true; });
  await wait(50); D.__off(); await wait(500); D.__on(); await wait(1500);
  r.ok(settled && D.onlineManager.roomCode == null, `مغادرة المشاهدة انتهت (${settled ? 'نعم' : 'معلّقة'})`);
  W.S.close();
}

// ═════════ الثنائي: الانضمام والإلغاء الذرّيان (v35.8 — الخطوة 1.3) ═════════
// المعاملات تبدأ بذاكرة محلية باردة (لا مستمع على الغرفة عند المنضمّ، والمضيف يفصل مستمعيه قبل الإلغاء):
// هنا نتحقق بالحزمة الحقيقية أن "null أولاً" يُعاد بقيمة الخادم ولا يُسقط الانضمام/الإلغاء أو يحذف غرفة حيّة.
async function duoWorld(devList = ['A', 'B', 'C']) {
  const S = new FakeRTDB(); const port = await S.listen();
  const devs = {};
  for (const d of devList) devs[d] = await import(pathToFileURL(gen(d, port)).href);
  const M = Object.fromEntries(devList.map(d => [d, devs[d].onlineManager]));
  const room = code => S.getAt(`rooms/${code}`);
  const rooms = () => S.getAt('rooms') || {};
  const until = async (pred, ms = 3000) => { for (let i = 0; i < ms; i++) { if (pred()) return true; await wait(1); } return false; };
  return { S, port, devs, M, room, rooms, until };
}
const CFG = { rows: 4, cols: 4 };

// ── 10) منضمّان بنفس اللحظة لنفس المنتظر: واحد يدخل، والآخر ينشئ غرفته ──
async function duoTwoJoiners() {
  const r = suite('الثنائي: منضمّان بنفس اللحظة لنفس المنتظر → واحد فقط يدخل (معاملة بذاكرة باردة)');
  const W = await duoWorld();
  const { M, room, rooms } = W;
  const host = await M.A.findRandomMatch(CFG, 'أحمد');
  const code = host.code;
  const [rb, rc] = await Promise.all([M.B.findRandomMatch(CFG, 'باسل'), M.C.findRandomMatch(CFG, 'كريم')]);
  await wait(200);
  const guests = [rb, rc].filter(x => x.role === 'guest');
  const hosts = [rb, rc].filter(x => x.role === 'host');
  r.ok(host.role === 'host' && guests.length === 1 && hosts.length === 1, `واحد منضمّ وواحد منتظر (${rb.role}/${rc.role})`);
  const rm = room(code) || {};
  const gUid = rb.role === 'guest' ? 'uB' : 'uC';
  r.ok(rm.status === 'playing' && rm.p2uid === gUid && guests[0]?.code === code, `غرفة أحمد: خصم واحد متّسق (${rm.status}/${rm.p2uid})`);
  const other = hosts[0] ? room(hosts[0].code) : null;
  r.ok(other && other.status === 'waiting' && other.public === true && !other.p2uid, 'والآخر ينتظر في غرفته العامة');
  r.ok(!Object.values(rooms()).some(x => x && x.p2uid && !x.p1name), 'لا غرفة شبحية');
  W.S.close();
}

// ── 3.3ب-1: رقم غرفة جديد صادف غرفة قائمة لغيري — بالحزمة الحقيقية تحت قفل تقريبي ("اللاعبون وحدهم يكتبون"):
// الكتابة فوقها تُرفض (لا تعلق)، فيُجرَّب رقم آخر ويُنضمّ إليه، وغرفة الغريب سليمة، ولا أمر انقطاع يمسحها ──
async function roomCodeCollisionReal() {
  const r = suite('3.3ب-1: رقم غرفة مكرّر بالحزمة الحقيقية — رفضٌ ثم رقم آخر (ثنائي وجماعي)، وغرفة الغريب سليمة');
  const W = await duoWorld(['A', 'B', 'C']);
  const { S, M, room } = W;
  S.rules = memberOnlyRooms(PROJECT_RULES);
  const TAKEN = 'TAKEN234';   // 3.3ج-6: بالشكل الجديد (8 خانات)
  S.setAt('rooms/' + TAKEN, { cfg: { rows: 4, cols: 4 }, status: 'playing', p1name: 'غريب', p1uid: 'uX', p2name: 'آخر', p2uid: 'uY',
    createdAt: Date.now(), move: { key: 'h1', by: 1, seq: 1 } });
  const before = JSON.stringify(room(TAKEN));
  // 3.3ج-6: الرقم من crypto.getRandomValues — أول طلب بحجم رقم الغرفة (16 بايت) يُعطى بايتات TAKEN
  const forceOnce = () => {
    const c = globalThis.crypto, orig = c.getRandomValues, own = Object.prototype.hasOwnProperty.call(c, 'getRandomValues');
    const CH = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; let once = true;
    c.getRandomValues = function (a) {
      if (once && a.length === 16) { once = false; a.fill(0); [...TAKEN].forEach((ch, i) => { a[i] = CH.indexOf(ch); }); return a; }
      return orig.call(c, a);
    };
    return () => { if (own) c.getRandomValues = orig; else delete c.getRandomValues; };
  };
  let restore = forceOnce(), code = null;
  try { code = await M.A.createRoom(CFG, 'أحمد'); } catch (e) { r.ok(false, 'createRoom رمى: ' + e.message); } finally { restore(); }
  await wait(200);
  r.ok(code && code !== TAKEN && room(code)?.p1uid === 'uA' && room(code)?.status === 'waiting', `الثنائي: غرفة برقم آخر (${code})`);
  r.ok(/^[2-9A-HJKMNP-Z]{8}$/.test(String(code)), `(3.3ج-6) الرقم 8 خانات من حروف وأرقام بلا المتشابهة (${code})`);
  r.ok(S.denied.some(d => String(d.p).includes(TAKEN)), 'الكتابة فوق غرفة الغريب رُفضت فعلاً (الفحص اختبر شيئاً)');
  r.ok(JSON.stringify(room(TAKEN)) === before, 'غرفة الغريب لم تُمسّ');
  let joined = null; try { joined = await M.B.joinRoom(code, 'باسل'); } catch (e) { r.ok(false, 'الانضمام رمى: ' + e.message); }
  await wait(200);
  r.ok(joined && room(code)?.status === 'playing' && room(code)?.p2uid === 'uB', `باسل انضم بالرقم الجديد (${room(code)?.status}/${room(code)?.p2uid})`);
  restore = forceOnce(); let mc = null;
  try { mc = await M.C.createMultiRoom(CFG, 'كريم', 3); } catch (e) { r.ok(false, 'createMultiRoom رمى: ' + e.message); } finally { restore(); }
  await wait(200);
  r.ok(mc && mc.code !== TAKEN && room(mc.code)?.hostUid === 'uC' && room(mc.code)?.status === 'lobby', `الجماعي: لوبي برقم آخر (${mc && mc.code})`);
  r.ok(JSON.stringify(room(TAKEN)) === before, 'غرفة الغريب لم تُمسّ بعد الجماعي');
  // الانضمام بمعاملة من ليس لاعباً بعد، بذاكرة باردة: أول محاولة "تمسح" الغرفة على تخمين فارغ — والخادم هنا يقيّم القواعد
  // قبل مقارنة القيمة فيرفضها؛ فتُدفّأ الذاكرة وتُعاد (txnAsJoiner). باسل انضم أعلاه، وداني ينضم للوبي كريم الآن
  const deniedBefore = S.denied.length;
  const D = await import(pathToFileURL(gen('D', W.port)).href);
  let dj = null; try { dj = await D.onlineManager.joinMultiRoom(mc.code, 'داني'); } catch (e) { r.ok(false, 'joinMultiRoom رمى: ' + e.message); }
  await wait(200);
  r.ok(dj && dj.myNum === 2 && room(mc.code)?.players?.uD?.num === 2, `داني انضم للوبي كريم بمقعد 2 (${JSON.stringify(dj && dj.myNum)})`);
  // الخادم الذي يقيّم القواعد أولاً يرفض المحاولة الباردة (فتُختبَر الإعادة الدافئة)؛ والذي يقارن القيمة أولاً يعيدها
  // كقديمة (datastale) بلا رفض — والانضمام ينجح في الحالتين
  if (S.order === 'rules-first') r.ok(S.denied.slice(deniedBefore).some(d => String(d.p).includes(mc.code)), 'المحاولة الباردة رُفضت فعلاً ثم نجحت الإعادة (المسار مُختبَر)');
  else r.ok(!S.denied.slice(deniedBefore).some(d => String(d.p).includes(mc.code)), 'بترتيب "القيمة أولاً": انضمام بلا أي رفض');

  // لا أمر انقطاع مسجّل على رقم الغريب عند الخادم (رُفض لحظة تسجيله، وأُلغي احتياطاً) — إغلاق صفحة المنشئ لا يمسحها
  const odOnTaken = [...S.conns].flatMap(c => c.ondisc || []).filter(o => String(o.p).includes(TAKEN));
  r.ok(odOnTaken.length === 0, `أوامر انقطاع على غرفة الغريب: ${JSON.stringify(odOnTaken)}`);
  W.S.close();
}

// ── 3.3ب-1 (مراجعة): سباقات اللوبي الجماعي بالحزمة الحقيقية ──
// (أ) اللوبي بدأ بين قراءة المنضمّ ومعاملته — تحت القفل التقريبي: رسالة "ممتلئة أو بدأت" لا رفض خام
// (ب) منضمّان على آخر مقعد: الخاسر لا "ينضم" بمقعد الفائز (رقم من تشغيل سابق للمعاملة — خلل قديم)
// (ج) "مغادرة اللوبي" ثم إغلاق الصفحة قبل وصول كتابة المغادرة: لا مقعد شبح (أمر إزالة المقعد عند الانقطاع يبقى مسلّحاً)
async function lobbyRacesReal() {
  const r = suite('3.3ب-1: سباقات اللوبي الجماعي بالحزمة الحقيقية — بدأ أثناء الانضمام، آخر مقعد، ومغادرة ثم إغلاق');
  const devs = async (S, list) => { const M = {}, mods = {}; for (const d of list) { mods[d] = await import(pathToFileURL(gen(d + S.port, S.port)).href); M[d] = mods[d].onlineManager; } return { M, mods }; };
  // (أ)
  {
    const S = new FakeRTDB({ rules: memberOnlyRooms(PROJECT_RULES) }); S.port = await S.listen();
    const { M } = await devs(S, ['A', 'B', 'E']);
    const { code } = await M.A.createMultiRoom(CFG, 'أحمد', 3);
    await M.B.joinMultiRoom(code, 'باسل'); await wait(100);
    const orig = S.onMsg.bind(S);
    S.onMsg = (conn, m) => { orig(conn, m); if (m.d && m.d.a === 'g' && String(m.d.b && m.d.b.p).includes(code) && conn.uid === 'uE' + S.port) S.setAt(`rooms/${code}/status`, 'playing'); };
    let msg = 'joined'; try { await M.E.joinMultiRoom(code, 'إياد'); } catch (e) { msg = e.message; }
    r.ok(/ممتلئة أو بدأت/.test(msg) && !/permission/i.test(msg), `(أ) اللوبي بدأ بين القراءة والمعاملة: "${msg}"`);
    S.close();
  }
  // (ب)
  for (const [label, rules] of [['مفتوحة', PROJECT_RULES], ['مقفلة تقريبياً', memberOnlyRooms(PROJECT_RULES)]]) {
    let ghosts = 0, both = 0;
    for (let i = 0; i < 4; i++) {
      const S = new FakeRTDB({ rules }); S.port = await S.listen();
      const { M } = await devs(S, ['A', 'B', 'C']);
      const { code } = await M.A.createMultiRoom(CFG, 'أحمد', 2);
      await wait(50);
      const res = await Promise.allSettled([M.B.joinMultiRoom(code, 'باسل'), M.C.joinMultiRoom(code, 'كريم')]);
      await wait(150);
      const players = S.getAt(`rooms/${code}/players`) || {};
      const joined = res.map((x, j) => [['B', 'C'][j], x.status === 'fulfilled']);
      if (joined.some(([d, ok]) => ok && !players['u' + d + S.port])) ghosts++;
      if (joined.every(([, ok]) => ok)) both++;
      S.close();
    }
    r.ok(ghosts === 0 && both === 0, `(ب) [${label}] آخر مقعد: واحد فقط ينضم، والخاسر لا يظن أنه انضم (منضمّون وهميون في ${ghosts}/4، اثنان "انضمّا" في ${both}/4)`);
  }
  // (ج) — ومعها حالة "لم تصل قائمة اللوبي بعد" (مغادرة بعد الانضمام مباشرة): المغادرة تقرأ القائمة أولاً (رحلة)،
  // وأمر المقعد يجب أن يبقى مسلّحاً طوالها — لا يلغيه إلغاءٌ على مستوى الغرفة (مراجعة ثانية لـ3.3ب-1)
  for (const [delay, cold] of [[0, false], [3, false], [3, true]]) {
    const S = new FakeRTDB(); S.port = await S.listen();
    const { M, mods } = await devs(S, ['A', 'B', 'C']);
    const { code } = await M.A.createMultiRoom(CFG, 'أحمد', 4);
    await M.B.joinMultiRoom(code, 'باسل'); await M.C.joinMultiRoom(code, 'كريم'); await wait(300);
    S.delay = 1; S.replyDelayFor = () => 80; S.detectDelay = 50;   // الإطارات تُعالَج بترتيب وصولها، والردود تأخذ رحلة
    if (cold) M.B._lastPlayers = null;                              // لم تصل قائمة اللوبي بعد
    M.B.leaveRoom();
    await wait(delay);
    mods.B.__off();                                                 // أُغلقت الصفحة: الخادم ينفّذ أوامر انقطاع باسل
    await wait(600);
    const pl = S.getAt(`rooms/${code}/players`) || {};
    r.ok(!pl['uB' + S.port], `(ج) إغلاق بعد ${delay}ms من "مغادرة"${cold ? ' (قبل وصول قائمة اللوبي)' : ''}: مقعد باسل ${pl['uB' + S.port] ? 'بقي شبحاً' : 'أُزيل'}`);
    S.close();
  }
}

// ── 11) المنتظر يلغي وحده: المعاملة (بذاكرة باردة بعد فصل المستمعين) تحذف الغرفة ──
async function duoHostCancelAlone() {
  const r = suite('الثنائي: إلغاء المنتظر وحده → الغرفة تُحذف رغم أن ذاكرته صارت باردة');
  const W = await duoWorld(['A']);
  const { M, room } = W;
  const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
  await wait(100);
  const t0 = Date.now();
  await M.A.cancelRandomMatch();
  r.ok(Date.now() - t0 < 50, 'الإلغاء لا ينتظر الشبكة (الزر لا يعلق)');
  await wait(300);
  r.ok(room(code) == null, 'الغرفة حُذفت');
  r.ok(M.A.roomCode == null, 'وحالة الغرفة صُفّرت');
  W.S.close();
}

// ── 12) الانضمام يسبق الإلغاء بلحظة: المُلغي لا يُسحب لمباراة، والمباراة تُلغى قبل بدئها ──
async function duoCancelAfterJoin() {
  const r = suite('الثنائي: انضمام يسبق الإلغاء بلحظة → المُلغي لا يبدأ مباراة، والغرفة "أُلغيت قبل البدء"');
  const W = await duoWorld(['A', 'B']);
  const { S, M, room, until } = W;
  let joinedCalled = false;
  M.A.onOpponentJoined(() => { joinedCalled = true; });
  const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
  await wait(100);
  S.delay = 40;                                   // نافذة سباق أوسع: اللقطة تصل أحمد بعد 40ms
  const joining = M.B.findRandomMatch(CFG, 'باسل');
  const hit = await until(() => (room(code) || {}).status === 'playing');
  await M.A.cancelRandomMatch();                  // داخل النافذة: قبل أن تصله لقطة الانضمام
  const rb = await joining;
  await wait(600);
  const rm = room(code) || {};
  r.ok(hit && rb.role === 'guest', 'الانضمام اعتُمد أولاً');
  r.ok(!joinedCalled && M.A._gameStarted === false, 'المُلغي لم تبدأ له مباراة (لا "انضمّ خصم" بعد الإلغاء)');
  r.ok(rm.status === 'finished' && rm.abortedBy === 1, `الغرفة: أُلغيت قبل البدء بيد المنشئ (${rm.status}/${rm.abortedBy})`);
  r.ok(M.B.lastRoom() && M.B.lastRoom().abortedBy === 1, 'والمنضمّ يعرف ذلك من لقطته (تُبلغه الواجهة: لم تُحسب)');
  // 3.3ج-5ج: الغرفة باقية (ملغاة) — عمرها وتذكرتها يبقيان للتنظيف، ولا محاولة مرفوضة لمحوهما (تحذير في الـconsole)
  r.ok(ageBoundReal(S, code), '(5ج) الغرفة الملغاة باقية بعمرها وتذكرتها (يجدها التنظيف)');
  const aDenied = S.denied.filter(d => d.uid === 'uA' && d.a === 'm');
  r.ok(aDenied.length === 0, '(5ج) لا كتابة مرفوضة من المُلغي' + (aDenied[0] ? `: ${JSON.stringify(aDenied[0])}` : ''));
  W.S.close();
}

// ── 13) إلغاء وانضمام متزامنان بلا ترتيب مفروض: أي النتيجتين لكن بلا غرفة شبحية أبداً ──
async function duoCancelJoinSimultaneous() {
  const r = suite('الثنائي: إلغاء وانضمام متزامنان → نتيجة متّسقة دائماً، بلا غرفة شبحية');
  let ok = 0, n = 6;
  for (let i = 0; i < n; i++) {
    const W = await duoWorld(['A', 'B']);
    const { M, room, rooms } = W;
    const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
    await wait(50);
    const [rb] = await Promise.all([M.B.findRandomMatch(CFG, 'باسل'), M.A.cancelRandomMatch()]);
    await wait(500);
    const rm = room(code);
    const noGhost = !Object.values(rooms()).some(x => x && x.p2uid && !x.p1name);
    const consistent = rb.role === 'guest' ? (rm && rm.abortedBy === 1) : (rm == null && rb.role === 'host');
    if (noGhost && consistent && M.A._gameStarted === false) ok++;
    else r.notes.push(`جولة ${i}: ${rb.role} ${JSON.stringify(rm)}`);
    W.S.close();
  }
  r.ok(ok === n, `${ok}/${n} جولات متّسقة`);
}

// ── 14) الإلغاء بلا شبكة: لا يعلق، ويكمل عند العودة ──
async function duoCancelOffline() {
  const r = suite('الثنائي: إلغاء البحث بلا شبكة → يرجع فوراً (لا يعلق الزر)');
  const W = await duoWorld(['A']);
  const { M, devs } = W;
  await M.A.findRandomMatch(CFG, 'أحمد');
  await wait(100);
  devs.A.__off(); await wait(100);
  const res = await Promise.race([M.A.cancelRandomMatch().then(() => 'done'), wait(1500).then(() => 'hung')]);
  r.ok(res === 'done', `الإلغاء رجع (${res})`);
  devs.A.__on(); await wait(800);
  r.ok(!Object.values(W.rooms()).some(x => x && x.p1uid === 'uA'), 'لا غرفة منتظرة باقية باسمه بعد العودة');
  W.S.close();
}

// ── 15) الغرفة بالكود: منضمّان بنفس اللحظة → واحد يدخل والآخر "ممتلئة أو انتهت" ──
async function duoCodeTwoJoiners() {
  const r = suite('الثنائي بالكود: منضمّان بنفس اللحظة → واحد يدخل، والآخر يُرفض');
  const W = await duoWorld();
  const { M, room } = W;
  const code = await M.A.createRoom(CFG, 'أحمد');
  await wait(100);
  const res = await Promise.allSettled([M.B.joinRoom(code, 'باسل'), M.C.joinRoom(code, 'كريم')]);
  const ok = res.filter(x => x.status === 'fulfilled').length;
  const rej = res.filter(x => x.status === 'rejected');
  r.ok(ok === 1 && rej.length === 1, `دخل واحد (${ok})`);
  r.ok(rej[0] && /الغرفة ممتلئة أو انتهت/.test(String(rej[0].reason && rej[0].reason.message)), `والآخر: ${rej[0] && rej[0].reason && rej[0].reason.message}`);
  const rm = room(code) || {};
  const winner = res[0].status === 'fulfilled' ? 'uB' : 'uC';
  r.ok(rm.status === 'playing' && rm.p2uid === winner, `الغرفة بخصم واحد متّسق (${rm.p2uid})`);
  W.S.close();
}

// ── 16) صفحة المنتظر تُغلق بلحظة الانضمام: الخادم يمسح الغرفة، والمنضمّ يُبلَّغ "اختفت" ──
async function duoHostGoneAtJoin() {
  const r = suite('الثنائي: صفحة المنتظر أُغلقت بلحظة الانضمام → المنضمّ يُبلَّغ (لا انتظار للأبد)');
  const W = await duoWorld(['A', 'B']);
  const { S, M, devs, room, until } = W;
  const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
  await wait(100);
  S.delay = 40;
  let left = null;
  const joining = M.B.findRandomMatch(CFG, 'باسل');
  const hit = await until(() => (room(code) || {}).status === 'playing');
  devs.A.__off();                                  // قبل أن تصله لقطة الانضمام: أمر انقطاعه "امسح الغرفة"
  await joining;
  M.B.onOpponentLeft(rm => { left = rm; });
  await wait(800);
  r.ok(hit && room(code) == null, 'الخادم مسح الغرفة بأمر انقطاع المنشئ');
  r.ok(left && left.vanished === true && left.status === 'finished', `المنضمّ تلقّى "انتهت: اختفت الغرفة" (${JSON.stringify(left)})`);
  W.S.close();
}

// ═════════ مراجعة v35.8 المستقلة: أوامر المسح وردود المعاملات التي يُضيّعها الانقطاع ═════════
// (سيناريوهات المراجع نفسها: ghost / phantom / createdrop — تفشل كلها على v35.8 قبل الإصلاح)

// ── 17) الإلغاء ثم إغلاق الصفحة قبل وصول الحذف: أمر المسح يبقى حتى يُحسم الإلغاء ──
// (كان يُلغى أولاً، والمعاملة تبدأ بذاكرة باردة فتحتاج رحلتين: إغلاق بينهما ترك غرفة "تنتظر" عامة بلا صاحب
//  يدخلها الباحث التالي ويعلق بلا خصم ولا ساعة — تراجع عن v35.7 التي كانت تحذفها)
async function duoCancelThenClose() {
  const r = suite('الثنائي: إلغاء ثم إغلاق الصفحة قبل وصول الحذف → الخادم يمسح الغرفة (لا غرفة تنتظر بلا صاحب)');
  const W = await duoWorld(['A', 'B']);
  const { S, M, devs, room } = W;
  const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
  await wait(300);
  const aConn = [...S.conns].at(-1);                       // اتصال أحمد (باسل لم يتصل بعد)
  // كتابة معاملة الإلغاء (put ببصمة) لا تصل الخادم قبل إغلاق الصفحة
  S.delayFor = (m, conn) => (conn === aConn && m.t === 'd' && m.d.a === 'p' && m.d.b.h !== undefined) ? 2000 : null;
  M.A.cancelRandomMatch();
  await wait(150); devs.A.__off();                          // أُغلقت الصفحة
  await wait(600);
  const rm = room(code);
  r.ok(rm == null, `الخادم مسح الغرفة بأمر المسح الباقي (${rm ? rm.status + '/عامة=' + rm.public : 'محذوفة'})`);
  const rb = await M.B.findRandomMatch(CFG, 'باسل');
  r.ok(rb.role === 'host' && rb.code !== code, `الباحث التالي لا يدخلها — ينشئ غرفته (${rb.role}${rb.code === code ? ' في غرفة أحمد!' : ''})`);
  W.S.close();
}

// ── 18) الخادم اعتمد الانضمام وضاع ردّه بانقطاع: لا مباراة وهمية للمنتظر ──
// (Firebase يرفض معاملة أُرسلت إن انقطع الاتصال قبل ردّها — "لم أنضم" كانت خطأً: المنتظر يبدأ مباراة أمام خصم
//  يظن أنه لم ينضم، فينتظر بنك وقته كاملاً أو يخسر إن خرج. الآن: النتيجة غير معروفة → تُلغى قبل بدئها)
async function duoJoinAckLost() {
  const r = suite('الثنائي: الخادم اعتمد الانضمام وضاع ردّه بانقطاع → تُلغى المباراة قبل بدئها (لا خصم وهمي)');
  const W = await duoWorld(['A', 'B']);
  const { S, M, devs, room } = W;
  const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
  let aLeft = null; M.A.onOpponentLeft(rm => { aLeft = rm; });
  await wait(300);
  let bConn = null;
  S.replyDelayFor = (m, conn) => (conn === bConn && m.t === 'd' && m.d.a === 'p' && m.d.b.h !== undefined
    && /"status":"playing"/.test(JSON.stringify(m.d.b.d || ''))) ? 1500 : null;
  const joining = M.B.findRandomMatch(CFG, 'باسل');
  await wait(20); bConn = [...S.conns].at(-1);
  await wait(280); devs.B.__off();                          // الانضمام اعتُمد، وردّه لم يصل بعد
  await wait(600); devs.B.__on();
  const rb = await Promise.race([joining, wait(8000).then(() => ({ role: 'hung' }))]);
  await wait(1200);
  const rm = room(code) || {};
  r.ok(rm.status === 'finished' && rm.abortedBy === 2, `غرفة أحمد: أُلغيت قبل البدء (${rm.status}/${rm.abortedBy ?? '-'})`);
  r.ok(rb.role !== 'hung' && !(rb.role === 'guest' && rb.code === code), `باسل لا يُعدّ داخلها ولا يعلق بحثه (${rb.role})`);
  r.ok(aLeft && aLeft.abortedBy === 2, 'وأحمد يُبلَّغ: "ألغى الخصم قبل أن تبدأ المباراة" (لا ينتظر بنك وقت خصم غائب)');
  W.S.close();
}

// ── 18ب) نفسه بالغرفة بالكود: رسالة اتصال لا "ممتلئة"، والمنشئ لا يبقى أمام خصم غائب ──
async function duoCodeJoinAckLost() {
  const r = suite('الثنائي بالكود: ضاع رد الانضمام بانقطاع → "تعذّر الانضمام بسبب انقطاع الاتصال"، والمباراة تُلغى قبل بدئها');
  const W = await duoWorld(['A', 'B']);
  const { S, M, devs, room } = W;
  const code = await M.A.createRoom(CFG, 'أحمد');
  let aLeft = null; M.A.onOpponentLeft(rm => { aLeft = rm; });
  await wait(300);
  await M.B.getRoomType(code);                              // يفتح اتصال باسل أولاً
  const bConn = [...S.conns].at(-1);
  S.replyDelayFor = (m, conn) => (conn === bConn && m.t === 'd' && m.d.a === 'p' && m.d.b.h !== undefined
    && /"status":"playing"/.test(JSON.stringify(m.d.b.d || ''))) ? 1500 : null;
  const joining = M.B.joinRoom(code, 'باسل').then(() => 'joined', e => String(e && e.message));
  await wait(150); devs.B.__off();
  await wait(600); devs.B.__on();
  const res = await Promise.race([joining, wait(8000).then(() => 'hung')]);
  await wait(1200);
  const rm = room(code) || {};
  r.ok(/تعذّر الانضمام بسبب انقطاع الاتصال/.test(res), `باسل: ${res}`);
  r.ok(rm.status === 'finished' && rm.abortedBy === 2, `الغرفة أُلغيت قبل البدء (${rm.status}/${rm.abortedBy ?? '-'})`);
  r.ok(aLeft && aLeft.abortedBy === 2, 'والمنشئ يُبلَّغ بالإلغاء (لا ينتظر خصماً غائباً)');
  W.S.close();
}

// ── 19) انقطاع لحظي والإنشاء في الطريق: أمر المسح يُسلَّح ثانيةً بعد الإنشاء ──
// (الانقطاع يستهلك عند الخادم أمر المسح المسجّل قبل الإنشاء — على غرفة لم تُنشأ بعد — ثم يُعاد إرسال الإنشاء
//  بعد العودة فتبقى غرفة بلا أمر مسح؛ إغلاق الصفحة لاحقاً كان يتركها "تنتظر" بلا صاحب)
async function duoCreateBlip() {
  const r = suite('الثنائي: انقطاع لحظي أثناء إنشاء الغرفة → أمر المسح مسلّح بعد العودة (إغلاق الصفحة لاحقاً يمسحها)');
  for (const kind of ['random', 'code']) {
    const W = await duoWorld(['A']);
    const { S, M, devs, room } = W;
    await M.A.getRoomType('000000').catch(() => {});        // يفتح اتصال أحمد أولاً
    const aConn = [...S.conns].at(-1);
    let armed = true;
    S.delayFor = (m, conn) => (armed && conn === aConn && m.t === 'd' && m.d.a === 'p'
      && /"status":"waiting"/.test(JSON.stringify(m.d.b.d || ''))) ? 400 : null;
    const p = kind === 'random' ? M.A.findRandomMatch(CFG, 'أحمد') : M.A.createRoom(CFG, 'أحمد').then(code => ({ role: 'host', code }));
    await wait(100); devs.A.__off(); armed = false;         // الإنشاء في الطريق
    await wait(500); devs.A.__on();
    const res = await Promise.race([p, wait(8000).then(() => ({ role: 'hung' }))]);
    await wait(500);
    const ops = [...S.conns].reduce((n, c) => n + c.ondisc.filter(o => String(o.p).includes(res.code)).length, 0);
    const tag = kind === 'random' ? '(عشوائية) ' : '(بالكود) ';
    r.ok(res.role === 'host' && (room(res.code) || {}).status === 'waiting', tag + `الغرفة أُنشئت بعد العودة وتنتظر (${res.role})`);
    r.ok(ops >= 1, tag + `أمر مسحها مسلّح عند الخادم (${ops})`);
    devs.A.__off(); await wait(500);
    r.ok(room(res.code) == null, tag + 'وإغلاق الصفحة لاحقاً يمسحها (لا غرفة تنتظر بلا صاحب)');
    W.S.close();
  }
}

// ── 19ب) معاملة إلغاء المباراة قبل بدئها أُرسلت ثم انقطع الاتصال قبل ردّها: تُعاد بعد العودة ──
// (كانت محاولة واحدة: رفضُها بالانقطاع ترك المنتظر يلعب أمام خصم ألغى — ينتظر بنك وقته كاملاً)
async function duoAbortRetried() {
  const r = suite('الثنائي: إلغاء المباراة قبل بدئها ضاع بانقطاع قبل وصوله → يُعاد بعد العودة (المنتظر لا يبقى أمام غائب)');
  const W = await duoWorld(['A', 'B']);
  const { S, M, devs, room } = W;
  const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
  let aLeft = null; M.A.onOpponentLeft(rm => { aLeft = rm; });
  await wait(200);
  const rb = await M.B.findRandomMatch(CFG, 'باسل');
  await wait(300);
  M.B.disarmDuoDisconnect(); await wait(100);             // (نعزل الإعادة عن أمر "انقطع الخصم" في الثنائي)
  const bConn = [...S.conns].at(-1);
  S.delayFor = (m, conn) => (conn === bConn && m.t === 'd' && m.d.a === 'p' && m.d.b.h !== undefined) ? 2000 : null;
  M.B._abortDuoMatch(code, 2, 'uB');                       // كما يفعل المنضمّ الذي ألغى بحثه بلحظة انضمامه
  await wait(100); devs.B.__off();                          // الكتابة لم تصل الخادم، وردّها لن يصل
  await wait(500); S.delayFor = null; devs.B.__on();
  await wait(1500);
  const rm = room(code) || {};
  r.ok(rb.role === 'guest' && rm.status === 'finished' && rm.abortedBy === 2, `الإلغاء اعتُمد بعد العودة (${rm.status}/${rm.abortedBy ?? '-'})`);
  r.ok(aLeft && aLeft.abortedBy === 2, 'والمنتظر يُبلَّغ: ألغى الخصم قبل أن تبدأ المباراة');
  W.S.close();
}

// ── 19ج) منضمّ ألغى بحثه (abortedBy: 2) والمنتظر يعيد فتح غرفته — ثم يلغي هو بلحظتها: لا تعود "تنتظر" بعد مغادرته ──
// (معاملة الإلغاء الأولى تقرأ ذاكرته "منتهية" — بدون حذفها أيضاً كانت تنتهي محلياً بلا كتابة، ثم تصل إعادة الفتح
//  فتبقى غرفة عامة تنتظر بلا صاحب)
async function duoCancelDuringReopen() {
  const r = suite('الثنائي: المنتظر يلغي أثناء إعادة فتح غرفته → تُحذف (لا تعود "تنتظر" بعد مغادرته)');
  const W = await duoWorld(['A']);
  const { S, M, room } = W;
  const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
  await wait(300);
  const aConn = [...S.conns].at(-1);
  S.delayFor = (m, conn) => (conn === aConn && m.t === 'd' && m.d.a === 'p') ? 300 : null;   // بترتيبها، ببطء
  const rm0 = room(code);
  S.setAt('rooms/' + code, { ...rm0, status: 'finished', abortedBy: 2, p2uid: 'uX', p2name: 'زائر', public: false });
  S.broadcast('rooms/' + code);                             // منضمّ ألغى بحثه بلحظة انضمامه
  await wait(50);                                           // أُرسلت إعادة الفتح، والخادم لم يعالجها بعد
  M.A.cancelRandomMatch();                                  // يلغي وإعادة الفتح في الطريق
  await wait(1500);
  const rm = room(code);
  r.ok(rm == null, `الغرفة حُذفت (${rm ? rm.status + '/عامة=' + rm.public : 'محذوفة'})`);
  r.ok(!Object.values(W.rooms()).some(x => x && x.p1uid === 'uA' && x.status === 'waiting'), 'لا غرفة تنتظر باسمه بعد مغادرته');
  W.S.close();
}

// ── 20) انقطاع لحظي للمنتظر (قديم، كُشف أثناء إصلاحات المراجعة): الخادم ينفّذ أمر المسح فتختفي غرفته وهو ينتظر ──
// (كان ينتظر للأبد في غرفة لا يراها أحد: الباحث التالي ينشئ غرفته، وصديق الكود يرى "الغرفة غير موجودة!")
async function duoHostBlipRestores() {
  const r = suite('الثنائي: انقطاع لحظي للمنتظر → تعود غرفته كما كانت (عشوائية وبالكود) ويدخلها الخصم');
  for (const kind of ['random', 'code']) {
    const W = await duoWorld(['A', 'B']);
    const { S, M, devs, room } = W;
    const code = kind === 'random' ? (await M.A.findRandomMatch(CFG, 'أحمد')).code : await M.A.createRoom(CFG, 'أحمد');
    let started = false; M.A.onOpponentJoined(() => { started = true; });
    await wait(300);
    devs.A.__off(); await wait(300);
    const goneAtServer = room(code) == null;              // الخادم نفّذ أمر المسح عند السقوط
    devs.A.__on(); await wait(1500);
    const rm = room(code) || {};
    const ops = [...S.conns].reduce((n, c) => n + c.ondisc.filter(o => String(o.p).includes(code)).length, 0);
    const tag = kind === 'random' ? '(عشوائية) ' : '(بالكود) ';
    r.ok(goneAtServer && rm.status === 'waiting' && rm.p1uid === 'uA' && !rm.p2uid
      && (kind === 'code' || rm.public === true), tag + `اختفت عند السقوط ثم عادت تنتظر كما كانت (${rm.status || 'غير موجودة'})`);
    r.ok(ops >= 1, tag + `وأمر مسحها مسلّح على الاتصال الجديد (${ops})`);
    if (kind === 'random') {
      const rb = await M.B.findRandomMatch(CFG, 'باسل');
      r.ok(rb.role === 'guest' && rb.code === code, tag + `الباحث التالي يدخلها (${rb.role})`);
    } else {
      const res = await M.B.joinRoom(code, 'باسل').then(() => 'joined', e => String(e && e.message));
      r.ok(res === 'joined', tag + `صديق الكود يدخلها (${res})`);
    }
    await wait(400);
    r.ok(started && M.A._gameStarted === true, tag + 'وتبدأ مباراتهما عند المنتظر');
    W.S.close();
  }
}

// ── 21) (مراجعة v35.8 الثانية) المنتظر سقط اتصاله والخادم لم يلاحظ بعد، فدخل صديقه؛ ثم نفّذ الخادم أمر المسح (والصديق
// فيها)، وعاد المنتظر فأعاد غرفته "تنتظر" بلا خصم — الصديق يُبلَّغ ولا تمحو اللقطةُ اللاحقة ذلك ──
// (كانت لقطة الغرفة المُعادة تكتب "تنتظر" فوق "اختفت": يبني لوحة في غرفة ليس فيها، بلا ساعة ولا خصم، وخروجه
//  يُسجّل خسارة ويكتب "انسحب" في غرفة المنتظر فيعلق هو الآخر)
async function duoRestoreKeepsGuestOut() {
  const r = suite('الثنائي: غرفة أعادها منتظر بعد سقوطه بلحظة انضمام صديقه → الصديق يُبلَّغ "غادر الخصم قبل أن تبدأ" ولا يُمحى ذلك');
  for (const kind of ['code', 'random']) {
    const W = await duoWorld(['A', 'B']);
    const { S, M, devs, room } = W;
    const code = kind === 'code' ? await M.A.createRoom(CFG, 'أحمد') : (await M.A.findRandomMatch(CFG, 'أحمد')).code;
    await wait(300);
    await M.B.getRoomType(code);                           // اتصال الصديق جاهز
    S.detectDelay = 500;                                   // الخادم يلاحظ سقوط المنتظر بعد نصف ثانية
    devs.A.__off(); await wait(100);
    const joined = kind === 'code'
      ? await M.B.joinRoom(code, 'باسل').then(() => 'joined', e => 'ERR ' + e.message)
      : ((await M.B.findRandomMatch(CFG, 'باسل')).code === code ? 'joined' : 'other');
    let left = null; M.B.onOpponentLeft(rm => { left = rm; });
    const seen = [];
    for (let t = 0; t < 30; t++) {                          // الواجهة تسأل lastRoom كل 100ms (كتحضير اللوحة)
      if (t === 8) devs.A.__on();                           // يعود المنتظر بعد أن نفّذ الخادم أمر المسح
      const lr = M.B.lastRoom(); seen.push(lr ? (lr.vanished ? 'V' : lr.status[0]) : '-');
      await wait(100);
    }
    const rm = room(code) || {};
    const lr = M.B.lastRoom() || {};
    const tag = kind === 'code' ? '(بالكود) ' : '(عشوائية) ';
    r.ok(joined === 'joined', tag + `الصديق دخل قبل أن يلاحظ الخادم سقوط المنتظر (${joined})`);
    r.ok(rm.status === 'waiting' && !rm.p2uid && M.A._stillHostingDuo(code), tag + `المنتظر أعاد غرفته تنتظر بلا خصم (${rm.status || '-'})`);
    r.ok(lr.status === 'finished' && lr.vanished === true, tag + `الصديق: "اختفت" باقية بعد عودة الغرفة (${seen.join('')})`);
    r.ok(left && left.vanished === true, tag + 'وبُلِّغ بها (لا يبني لوحة في غرفة ليس فيها)');
    W.S.close();
  }
  // ورد الانضمام تأخر حتى بعد أن أُعيدت الغرفة: أول لقطة يراها الصديق هي الغرفة المُعادة "تنتظر" بلا مقعده
  {
    const W = await duoWorld(['A', 'B']);
    const { S, M, devs, room } = W;
    const code = await M.A.createRoom(CFG, 'أحمد');
    await wait(300);
    await M.B.getRoomType(code);
    const bConn = [...S.conns].at(-1);
    S.detectDelay = 300;
    S.replyDelayFor = (m, conn) => (conn === bConn && m.t === 'd' && m.d.a === 'p' && m.d.b.h !== undefined
      && /"status":"playing"/.test(JSON.stringify(m.d.b.d || ''))) ? 700 : null;
    devs.A.__off(); await wait(50);
    const joining = M.B.joinRoom(code, 'باسل').then(() => 'joined', e => 'ERR ' + e.message);
    await wait(350); devs.A.__on();                          // عاد المنتظر وأعاد غرفته قبل أن يصل رد الانضمام
    const joined = await joining;
    let left = null; M.B.onOpponentLeft(rm => { left = rm; });
    await wait(1500);
    const rm = room(code) || {};
    const lr = M.B.lastRoom() || {};
    r.ok(joined === 'joined' && rm.status === 'waiting' && !rm.p2uid, `(رد متأخر) الغرفة مُعادة تنتظر، والصديق ظن أنه دخل (${joined}/${rm.status || '-'})`);
    r.ok(lr.vanished === true && left && left.vanished === true, `(رد متأخر) أول لقطة بلا مقعده = "اختفت"، وبُلِّغ (${lr.status || '-'}/${lr.vanished ? 'V' : '-'})`);
    W.S.close();
  }
}

// ── 22) (مراجعة v35.8 الثالثة) الصديق المطرود أغلق صفحته قبل أن تُظهر الواجهة الرسالة: أمر "انتهت + انقطع" المسلّح
// على الغرفة كان يُكتب فوق غرفة المنتظر المُعادة — فتصير "منتهية" وهو ينتظر، ولا يدخلها أحد ──
async function duoEvictedGuestOp() {
  const r = suite('الثنائي: الصديق المطرود يغلق صفحته فوراً → غرفة المنتظر تبقى تنتظر (لا "منتهية" شاردة) ويدخلها غيره');
  const W = await duoWorld(['A', 'B', 'C']);
  const { S, M, devs, room } = W;
  const code = await M.A.createRoom(CFG, 'أحمد');
  await wait(300);
  const aConn = [...S.conns].at(-1);
  S.detectDelay = c => (c === aConn ? 1500 : 0);          // الخادم يلاحظ سقوط المنتظر متأخراً، والصديق فوراً
  await M.B.getRoomType(code);
  devs.A.__off(); await wait(100);
  const joined = await M.B.joinRoom(code, 'باسل').then(() => 'joined', e => 'ERR ' + e.message);
  await wait(1500);                                       // الخادم مسح الغرفة (والصديق فيها)
  devs.A.__on(); await wait(600);                         // المنتظر عاد وأعادها
  const lr = M.B.lastRoom() || {};
  devs.B.__off(); await wait(900);                        // أُغلقت صفحة الصديق قبل رسالة الواجهة
  const rm = room(code) || {};
  r.ok(joined === 'joined' && lr.vanished === true, `الصديق دخل ثم طُرد ("اختفت") (${joined})`);
  r.ok(rm.status === 'waiting' && !rm.p2uid && rm.dropped2 == null && M.A._stillHostingDuo(code),
    `غرفة المنتظر ما زالت تنتظر بلا علامات شاردة (${rm.status || '-'}${rm.dropped2 ? '/dropped2' : ''})`);
  const res = await M.C.joinRoom(code, 'كريم').then(() => 'joined', e => 'ERR ' + e.message);
  await wait(300);
  r.ok(res === 'joined' && M.A._gameStarted === true, `ويدخلها غيره وتبدأ مباراتهما (${res})`);
  W.S.close();
}

// ── 23) (مراجعة v35.8 الرابعة) صديقٌ انضمّ ثم سقط اتصاله بصمت (لا يصله مسح الغرفة فلا يُلغي أمره): الخادم مسح غرفة
// المنتظر عند سقوطه، ثم نفّذ أمر الصديق "انتهت + انقطع" فأنشأ عقدة بقايا بلا صاحب — كان المنتظر يعود فيجدها
// "موجودة" فلا يعيد غرفته، وينتظر للأبد في غرفة لا يدخلها أحد (الباحث التالي ينشئ غرفته بدل أن يدخلها) ──
async function duoOrphanNodeRestores() {
  const r = suite('الثنائي: أمر انقطاع صديقٍ سقط بصمت أنشأ بقايا بعد مسح غرفة المنتظر → المنتظر يعيد غرفته فوقها ويدخلها غيره');
  const W = await duoWorld(['A', 'B', 'C']);
  const { S, M, devs, room } = W;
  const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
  await wait(300);
  const aConn = [...S.conns].at(-1);
  await M.B.getRoomType(code);                              // اتصال الصديق جاهز
  const bConn = [...S.conns].at(-1);
  S.detectDelay = c => (c === aConn ? 1500 : c === bConn ? 2600 : 0);   // الخادم يلاحظ السقوطين متأخراً
  devs.A.__off(); await wait(100);
  const rb = await M.B.findRandomMatch(CFG, 'باسل');       // دخل قبل أن يلاحظ الخادم سقوط المنتظر
  await wait(60);                                           // وصل الخادمَ أمرُ انقطاعه
  devs.B.__off();                                           // ثم سقط اتصاله بصمت: لا يرى المسح فلا يُلغي أمره
  await wait(3400);                                         // مسح الغرفة (~1.5ث) ثم أمر الصديق (~2.6ث بعد سقوطه)
  const junk = room(code) || null;
  devs.A.__on(); await wait(2000);
  const rm = room(code) || {};
  r.ok(rb.role === 'guest' && rb.code === code, `الصديق دخل غرفة المنتظر (${rb.role})`);
  // 3.6أ: الصديق لم يعد يسلّح كتابة على الغرفة عند انقطاعه ("انتهت + انقطع" — الغياب يُحكم من النبض) فلا بقايا أصلاً؛
  // والفحص يبقى لعودة المنتظر فوق غرفة ممسوحة ودخول غيره (لو عاد أمرٌ كهذا يوماً: البقايا يجب أن تُكتب فوقها كما كان)
  r.ok(junk == null || (!junk.p1uid && junk.status === 'finished'), `قبل عودة المنتظر: لا بقايا (أو بقايا بلا صاحب) مكان غرفته (${JSON.stringify(junk)})`);
  r.ok(rm.status === 'waiting' && rm.p1uid === 'uA' && !rm.p2uid && rm.dropped2 == null && rm.public === true
    && M.A._stillHostingDuo(code), `عاد فأعاد غرفته فوقها تنتظر كما كانت (${rm.status || '-'}${rm.dropped2 ? '/dropped2' : ''})`);
  const rc = await M.C.findRandomMatch(CFG, 'كريم');
  await wait(400);
  r.ok(rc.role === 'guest' && rc.code === code && M.A._gameStarted === true, `والباحث التالي يدخلها وتبدأ مباراتهما (${rc.role})`);
  W.S.close();
}

// ── 24) (مراجعة v35.8 الرابعة) المنتظر يلغي وغرفته "منتهية" بلا خصم (كتابة شاردة) أو حلّت مكانها بقايا بلا صاحب →
// تُحذف مع إلغائه (كانت تبقى غرفة منتهية حتى يمسحها منظّف الغرف) ──
async function duoCancelStrayFinished() {
  const r = suite('الثنائي: المنتظر يلغي وغرفته "منتهية" بكتابة شاردة أو بقايا بلا صاحب → تُحذف (لا بقايا بعده)');
  for (const kind of ['stray', 'orphan']) {
    const W = await duoWorld(['A']);
    const { S, M, room } = W;
    const { code } = await M.A.findRandomMatch(CFG, 'أحمد');
    await wait(300);
    const aConn = [...S.conns].at(-1);
    S.delayFor = (m, conn) => (conn === aConn && m.t === 'd' && m.d.a === 'p') ? 300 : null;   // إعادة الفتح/الإعادة بطيئة
    const rm0 = room(code);
    S.setAt('rooms/' + code, kind === 'stray' ? { ...rm0, status: 'finished', dropped2: true }
                                              : { status: 'finished', dropped2: true });
    S.broadcast('rooms/' + code);
    await wait(50);                                         // إعادة الفتح (أو الإعادة) أُرسلت ولم تُعالَج بعد
    M.A.cancelRandomMatch();
    await wait(1500);
    const rm = room(code);
    const tag = kind === 'stray' ? '("منتهية" بلا خصم) ' : '(بقايا بلا صاحب) ';
    r.ok(rm == null, tag + `حُذفت مع الإلغاء (${rm ? JSON.stringify(rm).slice(0, 80) : 'محذوفة'})`);
    W.S.close();
  }
}

// ── 25) دعوات الأصدقاء (v35.9 — الخطوة 1.8): الحذف المشروط بمعاملة في invite.js ──
// سحب الدعوة من خانة الصديق (لا مستمع عليها = ذاكرة باردة)، ومسح الدعوة/الرد عند صاحبه: يعمل بذاكرة باردة
// (المعاملة تسأل الخادم بدل أن تنتهي على null محلي)، ولا يمسّ دعوة أو ردّاً غير المقصود (أحدث، أو لغيره)
async function inviteConditionalRemovals() {
  const r = suite('الدعوات: سحب الدعوة ومسحها ومسح الرد — بذاكرة باردة، ولا تمسّ غير المقصود');
  const S = new FakeRTDB(); const port = await S.listen();
  // 3.3أ-2: الدعوة وردّها بين صديقين فقط — نزرع صداقات متبادلة بين الثلاثة (الواقع: لا تُدعى إلا صديقاً)
  for (const [x, y] of [['uA', 'uB'], ['uA', 'uC'], ['uB', 'uC']]) {
    S.setAt(`users/${x}/friends/${y}`, { uid: y, name: y });
    S.setAt(`users/${y}/friends/${x}`, { uid: x, name: x });
  }
  const I = {};
  for (const d of ['A', 'B', 'C']) I[d] = await import(pathToFileURL(genInvite(d, port)).href);
  const cfg = { rows: 4, cols: 4 };
  // (أ) أحمد يسحب دعوته من خانة باسل ولا يستمع لها
  await I.A.sendGameInvite('uB', '111111', cfg);
  await I.A.withdrawInvite('uB', '111111');
  await wait(150);
  r.ok(S.getAt('invites/uB') == null, `(أ) السحب بذاكرة باردة نجح (${JSON.stringify(S.getAt('invites/uB'))})`);
  // (ب) لا يسحب دعوة غيره حلّت مكان دعوته
  await I.A.sendGameInvite('uB', '222222', cfg);
  await wait(5);
  await I.C.sendGameInvite('uB', '333333', cfg);
  await I.A.withdrawInvite('uB', '222222');
  await wait(150);
  r.ok(S.getAt('invites/uB')?.fromUid === 'uC', '(ب) سحب أحمد لم يمسّ دعوة كريم التي حلّت مكان دعوته');
  // (ج) المستلم يمسح الدعوة نفسها فقط (لا نسخة أحدث أعاد صاحبها إرسالها)
  let seen = null; const un = I.B.listenForInvites(v => { seen = v; });
  await wait(150);
  const inv1 = seen;
  await wait(5);
  await I.C.sendGameInvite('uB', '333333', cfg);
  await wait(150);
  await I.B.clearInviteIf(inv1);
  await wait(150);
  const now = S.getAt('invites/uB');
  r.ok(inv1 && now && now.roomCode === '333333' && now.sentAt !== inv1.sentAt, '(ج) مسح نسخة قديمة لم يمسح الأحدث');
  await I.B.clearInviteIf(seen);
  await wait(150);
  r.ok(S.getAt('invites/uB') == null, '(ج) ومسح الدعوة نفسها نجح');
  un();
  // (د) الرد: صاحب الدعوة يمسحه بذاكرة باردة، ولا يمسح ردّاً أحدث
  I.B.replyToInvite({ fromUid: 'uA', roomCode: '444444', sentAt: 1 }, 'rejected');
  await wait(150);
  const rep1 = S.getAt('inviteRejections/uA');
  await I.A.removeInviteReply(rep1);
  await wait(150);
  r.ok(rep1 && rep1.roomCode === '444444' && rep1.reason === 'rejected' && S.getAt('inviteRejections/uA') == null,
    '(د) الرد يحمل رمز الغرفة وسببه، ومسحه بذاكرة باردة نجح');
  I.B.replyToInvite({ fromUid: 'uA', roomCode: '555555', sentAt: 1 }, 'rejected');
  await wait(150);
  const rep2 = S.getAt('inviteRejections/uA');
  await wait(5);
  I.C.replyToInvite({ fromUid: 'uA', roomCode: '666666', sentAt: 1 }, 'playing');
  await wait(150);
  await I.A.removeInviteReply(rep2);
  await wait(150);
  r.ok(S.getAt('inviteRejections/uA')?.roomCode === '666666', '(د) مسح ردّ قديم لم يمسح الأحدث');
  S.close();
}

// وسيط TCP يضيف تأخيراً ثابتاً في الاتجاهين (زمن الرحلة)، ومدة تجهيز قبل أول بايت (DNS + TCP + TLS) — لنمذجة الجوال
function latencyProxy(targetPort, oneWayMs, setupMs = 0) {
  const srv = net.createServer(c => {
    const s = net.connect(targetPort, 'localhost');
    const t0 = Date.now();
    const pipe = (from, to) => from.on('data', d => setTimeout(() => { if (!to.destroyed) to.write(d); }, Math.max(oneWayMs, setupMs - (Date.now() - t0) + oneWayMs)));
    pipe(c, s); pipe(s, c);
    c.on('error', () => {}); s.on('error', () => {});
    c.on('close', () => s.destroy()); s.on('close', () => c.destroy());
  });
  // (2ب) منفذ الوسيط كمنفذ الخادم: لا يُعاد استعماله، والعميل الذي يتصل عبره يحمل اسم قاعدة بمنفذه — يُعرّف للخادم
  const once = () => new Promise(r => srv.listen(0, () => r(srv.address().port)));
  return (async () => {
    let port = await once();
    for (let i = 0; i < 50 && FakeRTDB.usedPorts.has(port); i++) { await new Promise(r => srv.close(() => r())); port = await once(); }
    FakeRTDB.usedPorts.add(port); FakeRTDB.aliases.set(port, targetPort);
    return { port, close: () => srv.close() };
  })();
}

// v36.0 (الخطوة 1.11، مراجعة 1.11 الثالثة): التسجيل بإيميل بـ auth.js الحقيقي والحزمة الحقيقية على شبكات بأزمنة مختلفة.
// أول دخول = اتصال بارد (لا طلبات قبله)؛ والحزمة ترسل الكتابات المعلّقة قبل القراءات المعلّقة عند الاتصال، فكتابة
// الاسم وحده بعد updateProfile كانت تسبق قراءة "هل الملف موجود؟" فيبقى الملف ناقصاً بلا uid (لا يصله طلب صداقة).
// المطلوب في كل الأزمنة: ملف كامل (uid/joinedAt/stats) واسمه ما كتبه — لا "لاعب".
async function registrationProfile() {
  const r = suite('التسجيل بإيميل (auth.js الحقيقي): ملف كامل باسمه على كل شبكة — بارد/دافئ، جوال/مكتب');
  const profiles = [
    ['آلية: الاسم يصل فور القراءات', { warm: false, oneWayMs: 5, setupMs: 0, upd: 0 }],
    ['4G: رحلة 80، تجهيز 220، الاسم 230', { warm: false, oneWayMs: 40, setupMs: 220, upd: 230 }],
    ['3G: رحلة 200، تجهيز 550، الاسم 400', { warm: false, oneWayMs: 100, setupMs: 550, upd: 400 }],
    ['مكتب: رحلة 30، تجهيز 80، الاسم 180', { warm: false, oneWayMs: 15, setupMs: 80, upd: 180 }],
    ['اتصال دافئ، 4G', { warm: true, oneWayMs: 40, setupMs: 220, upd: 230 }],
    ['اتصال دافئ، قراءات سريعة، الاسم بطيء 600', { warm: true, oneWayMs: 5, setupMs: 0, upd: 600 }],
  ];
  let i = 0;
  for (const [label, p] of profiles) {
    const S = new FakeRTDB(); const port = await S.listen();
    const P = await latencyProxy(port, p.oneWayMs, p.setupMs);
    const email = `sara${i + 1}@x.com`, uid = 'uid_' + email.replace(/\W/g, '_');
    const A = await import(pathToFileURL(genAuth('R' + (++i), P.port, uid)).href);   // هوية الجهاز عند الخادم = الحساب الذي سيُنشأ (القواعد)
    A.onUserChange(() => {}); A.onUserChange(() => {});          // كالتطبيق: main.js وpresence.js
    await wait(20);
    if (p.warm) await A.getUserProfile(uid);                     // شيء فتح الاتصال قبل التسجيل (ملفي أنا — 3.3أ: لا أقرأ ملف غيري)
    globalThis.__UPDATE_PROFILE_MS = p.upd;
    await A.registerWithEmail('سارة', email, 'Aa1!aaaa');
    await wait(Math.max(600, 4 * (2 * p.oneWayMs) + p.setupMs + 200));
    const prof = S.getAt(`users/${uid}`) || {};
    r.ok(prof.uid === uid && prof.joinedAt > 0 && !!prof.stats, `${label}: الملف ناقص [${Object.keys(prof).sort().join(', ')}]`);
    r.ok(prof.name === 'سارة', `${label}: الاسم ${JSON.stringify(prof.name)} (المطلوب سارة)`);
    P.close(); S.close();
  }
  globalThis.__UPDATE_PROFILE_MS = 0;
}


// ── الأصدقاء فوق قواعد الأمان المنشورة (v36.1 — الخطوة 1.13): friends.js الحقيقي على ثلاثة أجهزة ──
// القواعد القديمة (الإنتاج حتى 2026-10-19) كانت ترفض كل كتابة في ملف الآخر: لا طلب يصل، والقبول والحذف من طرف واحد.
// الآن: طلب = صندوقه + دليلي في ملفي، والقبول والحذف من الطرفين بكتابة واحدة — والخادم يطبّق القواعد على كل جهاز بهويته.
const OLD_RULES = JSON.parse(fsx.readFileSync(new URL('../shared/rules_prod_2026-10-19.json', import.meta.url), 'utf8'));
// 3.3أ: قواعد مرحلة النشر الأولى (profiles مُضافة، وusers ما زال مقروءاً) — نافذة التعايش التي تبقى فيها صفحات
// قديمة مفتوحة قبل قفل users في المرحلة الثانية (الصفحات القديمة تقرأ users فتعمل حتى القفل بعد تحديثها كلها)
const STAGE1_RULES = JSON.parse(fsx.readFileSync(new URL('../shared/rules_stage1_3.3a1.json', import.meta.url), 'utf8'));
const denies = async (p) => { try { await p; return false; } catch (e) { return /permission_denied/i.test(String(e && (e.code || e.message))); } };
async function friendsRealRules() {
  const r = suite('الأصدقاء (friends.js الحقيقي) فوق القواعد المنشورة: طلب ← قبول ← حذف من الطرفين، ولا دخول بلا طلب، والقواعد القديمة ترفض كاملاً');
  const S = new FakeRTDB(); const port = await S.listen();
  S.setAt('users/uA', { uid: 'uA', name: 'أحمد' }); S.setAt('users/uB', { uid: 'uB', name: 'باسل' }); S.setAt('users/uO', { uid: 'uO', name: 'عمر' });
  const A = await import(pathToFileURL(genFriends('A', port)).href);
  const B = await import(pathToFileURL(genFriends('B', port)).href);
  const X = await import(pathToFileURL(genFriends('X', port)).href);
  let reqs = [], aFriends = [];
  const unR = B.listenFriendRequests(x => { reqs = x; });
  const unA = A.listenFriends(x => { aFriends = x; });
  await wait(300);
  await A.sendFriendRequest('uB'); await wait(300);
  r.ok(!!S.getAt('users/uB/friendRequests/uA') && !!S.getAt('users/uA/sentRequests/uB'), 'الطلب ودليله لم يصلا الخادم');
  // 3.3ج-2: الطلب ودليله بوقت الخادم نفسه (قيمة serverTimestamp واحدة في الكتابة الواحدة)
  const sAt = S.getAt('users/uB/friendRequests/uA/sentAt'), tok = S.getAt('users/uA/sentRequests/uB');
  r.ok(typeof sAt === 'number' && sAt === tok && Math.abs(sAt - Date.now()) < 5000, `الطلب ودليله ليسا بوقت الخادم نفسه (${sAt} / ${tok})`);
  r.ok(reqs.some(q => q.uid === 'uA'), 'باسل لا يرى طلب أحمد');
  const res = await B.acceptFriendRequest('uA'); await wait(500);
  r.ok(res && res.ok === true, `القبول: ${JSON.stringify(res)}`);
  r.ok(!!S.getAt('users/uA/friends/uB') && !!S.getAt('users/uB/friends/uA') && !S.getAt('users/uB/friendRequests/uA'), 'لم تكتمل الصداقة من الطرفين أو بقي الطلب');
  r.ok(aFriends.some(f => f.uid === 'uB'), 'قائمة أحمد لا تُظهر باسل');
  r.ok(!S.getAt('users/uA/sentRequests/uB'), 'دليل الطلب بقي بعد القبول');
  r.ok(await denies(dbUpdate(dbRef(X.__db), { 'users/uA/friends/uX': { name: 'متطفّل' } })) && !S.getAt('users/uA/friends/uX'), 'غريب أضاف نفسه لقائمة أحمد بلا طلب');
  await A.removeFriend('uB'); await wait(400);
  r.ok(!S.getAt('users/uA/friends/uB') && !S.getAt('users/uB/friends/uA'), 'الحذف لم يكن من الطرفين');
  r.ok(await denies(dbUpdate(dbRef(B.__db), { 'users/uA/friends/uB': { name: 'باسل' } })) && !S.getAt('users/uA/friends/uB'), 'باسل أعاد نفسه لقائمة أحمد بعد الحذف بلا طلب جديد');
  // 3.3ج-2: الحذف يترك مهلة في ملف باسل — طلب أحمد الفوري يُرفض بسبب "مهلة" ومعه كم بقي، ولا يُكتب شيء
  r.ok(typeof S.getAt('users/uB/requestCooldown/uA') === 'number', `الحذف لم يترك مهلة (${JSON.stringify(S.getAt('users/uB/requestCooldown/uA'))})`);
  const dBefore = S.denied.length;
  let cdErr = null; try { await A.sendFriendRequest('uB'); } catch (e) { cdErr = e; } await wait(300);
  r.ok(S.denied.length === dBefore, `3.3ج-3: الطلب داخل المهلة كُتب فرفضه الخادم (تحذير في الـconsole) — ${JSON.stringify(S.denied.slice(dBefore))}`);
  r.ok(cdErr?.code === 'cooldown' && cdErr.waitMs > 9 * 60_000 && cdErr.waitMs <= 10 * 60_000 && !S.getAt('users/uB/friendRequests/uA') && !S.getAt('users/uA/sentRequests/uB'),
    `طلب فوري بعد الحذف: ${cdErr ? cdErr.code + ' ' + cdErr.waitMs : 'نجح'} (طلب ${!!S.getAt('users/uB/friendRequests/uA')}، دليل ${!!S.getAt('users/uA/sentRequests/uB')})`);
  S.setAt('users/uB/requestCooldown/uA', Date.now() - 11 * 60_000); await wait(100);   // مضت 10 دقائق
  // طلب قديم بلا دليل في ملف مرسله (من نسخة قبل v36.1)
  S.setAt('users/uB/friendRequests/uO', { uid: 'uO', name: 'عمر' }); await wait(200);
  const stale = await B.acceptFriendRequest('uO'); await wait(300);
  r.ok(stale && stale.reason === 'stale' && !S.getAt('users/uB/friendRequests/uO') && !S.getAt('users/uB/friends/uO') && !S.getAt('users/uO/friends/uB'),
    `طلب بلا دليل: ${JSON.stringify(stale)}`);
  // صداقة من طرف واحد (كأ وب بعد فحص 4): عند باسل أحمد، وعند أحمد لا — الإضافة من جديد تكملها
  S.setAt('users/uB/friends/uA', { uid: 'uA', name: 'أحمد' }); await wait(200);
  await A.sendFriendRequest('uB'); await wait(300);
  const rep = await B.acceptFriendRequest('uA'); await wait(400);
  r.ok(rep && rep.ok && !!S.getAt('users/uA/friends/uB') && !!S.getAt('users/uB/friends/uA'), `إصلاح صداقة من طرف واحد: ${JSON.stringify(rep)}`);
  // الدليل إذنٌ لمرة واحدة: زياد يرسل وصفحته مغلقة (لا تنظيف منها) — قبول باسل نفسه يستهلكه، فبعد حذف الصداقة لا يعود
  // باسل لقائمة زياد به؛ والرفض يستهلكه كذلك
  S.setAt('users/uZ', { uid: 'uZ', name: 'زياد' });
  const Z = await import(pathToFileURL(genFriends('Z', port)).href);
  await Z.sendFriendRequest('uB'); await wait(300);
  const zr = await B.acceptFriendRequest('uZ'); await wait(300);
  r.ok(zr && zr.ok && !!S.getAt('users/uZ/friends/uB') && !S.getAt('users/uZ/sentRequests/uB'), `القبول لم يستهلك الدليل (صفحة المرسل مغلقة): ${JSON.stringify(zr)}`);
  await B.removeFriend('uZ'); await wait(300);
  r.ok(await denies(dbUpdate(dbRef(B.__db), { 'users/uZ/friends/uB': { name: 'باسل' } })) && !S.getAt('users/uZ/friends/uB'),
    'بعد القبول والحذف: باسل أعاد نفسه لقائمة زياد بالدليل القديم');
  const twice = await B.acceptFriendRequest('uZ'); await wait(200);
  r.ok(twice && twice.reason === 'gone' && !S.getAt('users/uB/friends/uZ'), `قبول طلب لم يعد موجوداً ("لم يعد صالحاً" لا "نسخة قديمة"): ${JSON.stringify(twice)}`);
  await Z.sendFriendRequest('uB'); await wait(300);
  await B.rejectFriendRequest('uZ'); await wait(300);
  r.ok(!S.getAt('users/uB/friendRequests/uZ') && !S.getAt('users/uZ/sentRequests/uB'), 'الرفض أبقى الطلب أو دليله');
  r.ok(typeof S.getAt('users/uB/requestCooldown/uZ') === 'number', 'الرفض لم يترك مهلة في ملف باسل');
  let zErr = null; try { await Z.sendFriendRequest('uB'); } catch (e) { zErr = e; } await wait(200);
  r.ok(zErr?.code === 'cooldown' && !S.getAt('users/uB/friendRequests/uZ'), `طلب زياد فوراً بعد رفضه: ${zErr ? zErr.code : 'نجح'}`);
  // القواعد القديمة: كل عملية تُرفض كاملة (لا نصف كتابة)، والوعد يُرفض (الواجهة تقول "تعذّر")
  S.rules = OLD_RULES;
  r.ok(await denies(A.removeFriend('uB')), 'القواعد القديمة: الحذف لم يُرفض');
  await wait(300);
  r.ok(!!S.getAt('users/uA/friends/uB') && !!S.getAt('users/uB/friends/uA'), 'القواعد القديمة: حذف مرفوض كُتب نصفه');
  r.ok(!!(await dbGet(dbRef(A.__db, 'users/uA/friends/uB'))).val(), 'القواعد القديمة: نسخة أحمد المحلية لم تعد بعد رفض الحذف');
  S.setAt('users/uA/friends', null); S.setAt('users/uB/friends', null);
  r.ok(await denies(A.sendFriendRequest('uB')), 'القواعد القديمة: الطلب لم يُرفض');
  await wait(300);
  r.ok(!S.getAt('users/uB/friendRequests/uA') && !S.getAt('users/uA/sentRequests/uB'), 'القواعد القديمة: طلب مرفوض كُتب نصفه (الدليل بلا طلب)');
  unR(); unA();
  S.close();
}

// ── 3.3ج-2: الكود أولاً ثم القواعد — friends.js الجديد بالحزمة الحقيقية فوق قواعد v36.8 (المنشورة قبل هذه الدفعة):
// الإرسال بوقت الخادم، والقبول، والرفض (المهلة في ملفي)، وحذف الصديق — كتابته الأولى (مع المهلة في ملفه) ترفضها القواعد
// السابقة فيعيدها بدونها: لا رسالة "تعذّر" ولا نصف كتابة، والحالة المحلية بعد الرفض الأول تعود صحيحة ──
const C1_RULES = JSON.parse(fsx.readFileSync(new URL('../shared/rules_c1_v36.8.json', import.meta.url), 'utf8'));
async function friendsCodeFirstReal() {
  const r = suite('3.3ج-2: الكود الجديد فوق قواعد v36.8 (الكود أولاً ثم القواعد): إرسال وقبول ورفض وحذف صديق تعمل');
  const S = new FakeRTDB({ rules: C1_RULES }); const port = await S.listen();
  S.setAt('users/uA', { uid: 'uA', name: 'أحمد' }); S.setAt('users/uB', { uid: 'uB', name: 'باسل' }); S.setAt('users/uC', { uid: 'uC', name: 'كريم' });
  const A = await import(pathToFileURL(genFriends('A', port)).href);
  const B = await import(pathToFileURL(genFriends('B', port)).href);
  const C = await import(pathToFileURL(genFriends('C', port)).href);
  let aFriends = [];
  const unA = A.listenFriends(x => { aFriends = x; });
  await wait(300);
  await A.sendFriendRequest('uB'); await wait(300);
  r.ok(!!S.getAt('users/uB/friendRequests/uA') && typeof S.getAt('users/uA/sentRequests/uB') === 'number', 'الإرسال فوق قواعد v36.8 لم يصل');
  const acc = await B.acceptFriendRequest('uA'); await wait(400);
  r.ok(acc?.ok && !!S.getAt('users/uA/friends/uB') && !!S.getAt('users/uB/friends/uA'), `القبول فوق قواعد v36.8: ${JSON.stringify(acc)}`);
  await C.sendFriendRequest('uB'); await wait(300);
  await B.rejectFriendRequest('uC'); await wait(300);
  r.ok(!S.getAt('users/uB/friendRequests/uC') && typeof S.getAt('users/uB/requestCooldown/uC') === 'number', 'الرفض فوق قواعد v36.8 لم يتم أو بلا مهلة');
  let err = null; try { await A.removeFriend('uB'); } catch (e) { err = e; } await wait(500);
  r.ok(!err && !S.getAt('users/uA/friends/uB') && !S.getAt('users/uB/friends/uA'), `حذف صديق فوق قواعد v36.8: ${err ? err.code || err.message : 'تم'} (عندي ${!!S.getAt('users/uA/friends/uB')}، عنده ${!!S.getAt('users/uB/friends/uA')})`);
  r.ok(!aFriends.some(f => f.uid === 'uB'), 'قائمة أحمد المحلية ما زالت تُظهر باسل بعد الحذف');
  unA(); S.close();
}

// ── 3.3ج-2 (مراجعة L1): جهاز ساعته متقدّمة شهراً (عملية منفصلة بساعتها — الحزمة تقيس فرقها عن الخادم بها):
// (أ) مستقبِلٌ متقدّم: الطلب الواصل يظهر عنده ويبقى على الخادم (كان يُمسح لحظة وصوله فلا يراه ولا إشعار)؛
// (ب) مرسِلٌ متقدّم: دليله يبقى في ملفه وقبول صديقه يتمّ (كان دليله يُمسح فيقول القبول "نسخة قديمة") ──
function runSkewDevice(modPath, skewMs, mode, target = '', ms = 2500) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [new URL('./skewdevice.mjs', import.meta.url).pathname, pathToFileURL(modPath).href, String(skewMs), mode, target, String(ms)],
      { cwd: new URL('.', import.meta.url).pathname });
    let buf = ''; p.stdout.on('data', d => { buf += d; }); p.stderr.on('data', () => {});
    p.on('close', () => resolve(buf.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return { ev: 'raw', l }; } })));
  });
}
async function friendsClockSkewReal() {
  const r = suite('3.3ج-2: جهاز ساعته متقدّمة شهراً — الطلب الواصل يظهر ويبقى، ودليل المرسل يبقى وقبوله يتمّ (لا مسح بساعة الجهاز)');
  const DAY = 86_400_000;
  const S = new FakeRTDB(); const port = await S.listen();
  S.setAt('users/uA', { uid: 'uA', name: 'أحمد' }); S.setAt('users/uB', { uid: 'uB', name: 'باسل' }); S.setAt('users/uC', { uid: 'uC', name: 'كريم' });
  const A = await import(pathToFileURL(genFriends('A', port)).href);
  const B = await import(pathToFileURL(genFriends('B', port)).href);
  // (أ) باسل بجهاز متقدّم يستمع لطلباته، وأحمد يرسل
  const recv = runSkewDevice(genFriends('Bfast', port, { uid: 'uB' }), 31 * DAY, 'receiver', '', 2500);
  await wait(1200);
  await A.sendFriendRequest('uB');
  const evs = await recv;
  const snaps = evs.filter(e => e.ev === 'reqs');
  r.ok(!evs.some(e => e.ev === 'error') && snaps.length && snaps[snaps.length - 1].uids.includes('uA'),
    `(أ) الطلب لم يظهر عند المستقبل المتقدّم (${JSON.stringify(evs.slice(-4))})`);
  r.ok(!!S.getAt('users/uB/friendRequests/uA') && !!S.getAt('users/uA/sentRequests/uB'), '(أ) الطلب أو دليله مُسح من الخادم بساعة جهاز المستقبل');
  // (ب) كريم بجهاز متقدّم يرسل لباسل، وباسل (جهاز عادي) يقبل
  const sendEvs = await runSkewDevice(genFriends('Cfast', port, { uid: 'uC' }), 31 * DAY, 'sender', 'uB', 1500);
  r.ok(sendEvs.some(e => e.ev === 'sentOk') && !!S.getAt('users/uC/sentRequests/uB'), `(ب) دليل المرسل المتقدّم مُسح أو لم يُرسل (${JSON.stringify(sendEvs.slice(-3))})`);
  const acc = await B.acceptFriendRequest('uC'); await wait(400);
  r.ok(acc?.ok && !!S.getAt('users/uC/friends/uB') && !!S.getAt('users/uB/friends/uC'), `(ب) قبول طلب المرسل المتقدّم: ${JSON.stringify(acc)}`);
  S.close();
}

// ── 3.3ج-3: كتابات اللعب نفسها فوق قواعد الغرف (الحقول المعروفة وحدودها) — ما لا تمرّ به المحاكاة: الساعة (تهيئة،
// حركة، ±وقت)، وتوزيع العناصر، والحركة مع البنك، وسجل الحركات (جماعي وتخطّي الدور)، وتحديث البنك الفوري، وإشارة إعادة
// المباراة — كلها تُكتب كما يكتبها firebase.js الحقيقي ولا رفض واحد ──
async function gameplayWritesReal() {
  const r = suite('3.3ج-3: كتابات اللعب (الساعة، العناصر، الحركات، البنك، إعادة المباراة) فوق قواعد الغرف — لا رفض');
  const W = await duoWorld(['A', 'B']);
  const { S, M, room } = W;
  const code = await M.A.createRoom(CFG, 'أحمد'); await wait(150);
  await M.B.joinRoom(code, 'باسل'); await wait(300);
  r.ok(room(code)?.status === 'playing', `الانضمام: ${room(code)?.status}`);
  const before = S.denied.length;
  const step = async (name, fn) => { try { await fn(); } catch (e) { r.ok(false, `${name}: ${e && (e.code || e.message)}`); } await wait(150); };
  await step('تهيئة الساعة', () => M.A.initClock({ 1: 180, 2: 180 }, 1));
  await step('توزيع العناصر', () => M.A.shareElementMap({ '0,0': 'water', '0,2': 'water', '2,1': 'gem', '10,10': 'gem' }));
  await step('حركة مع البنك والساعة', () => M.A.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 172.4, clock: true }));
  await step('شراء وقت (3.8أ)', () => M.B.logPower('+time_extend', { seat: 2, value: 184 }));
  await step('شراء قصّ ثم استعماله', () => M.B.logPower('+time_reduce').then(() => M.B.logPower('time_reduce', { seat: 1, cut: 5 })));
  await step('حركة بلا نقل دور', () => M.B.pushMultiMove('v_1_1', 2, Date.now(), 149));
  await step('إعادة المباراة', () => M.B.sendRestart());
  await wait(300);
  const denied = S.denied.slice(before);
  r.ok(denied.length === 0, `رُفض من كتابات اللعب: ${JSON.stringify(denied)}`);
  const rm = room(code) || {};
  const lg = S.getAt(`log/${code}`) || {}, m0 = lg['0000'] || {};
  r.ok(rm.clock?.currentPlayer === 2 && rm.clock?.banks?.[1] === 167 && rm.clock?.banks?.[2] === 184 && typeof rm.clock?.turnStartAt === 'number', `الساعة: ${JSON.stringify(rm.clock)}`);
  r.ok(rm.elementMap?.['2,1'] === 'gem' && rm.moves == null && m0.bank === 172.4 && m0.by === 1 && m0.key === 'h_0_0' && rm.signals?.restart === 2 && rm.turn === 2,
    `العناصر/الحركة/الإشارة: ${JSON.stringify({ e: rm.elementMap, m: m0, s: rm.signals, t: rm.turn })}`);
  r.ok(Object.keys(lg).join(',') === '0000,0001,0002,0003,0004' && Object.values(lg).every(m => typeof m.t === 'number' && Math.abs(m.t - Date.now()) < 20000) && lg['0003'].pw === 'time_reduce',
    `السجل بأرقامه وبوقت القاعدة (3.8أ): ${JSON.stringify(lg)}`);
  W.S.close();
}

// ── 3.3ج-4: الخبرة والسلسلة والجواهر (xp.js وachievements.js وwallet.js الحقيقية) بالحزمة الحقيقية فوق القواعد — صفحة جديدة
// ذاكرتها باردة (لا مستمع على الخبرة): المعاملة بلا قيمة معروفة تبدأ بتخمين فارغ فتقترح "المكسب وحده" — والقواعد (الخبرة لا
// تنقص، السلسلة +1 فقط) ترفضه إن قيّمها الخادم قبل مقارنة البصمة (الترتيب غير موثّق — نفحص الاثنين). وصفحتان معاً تُحسبان ──
async function numbersRealC4() {
  const r = suite('3.3ج-4: الخبرة والسلسلة والجواهر بالحزمة الحقيقية فوق القواعد — صفحة باردة لا تُرفض، وصفحتان معاً تُحسبان');
  const S = new FakeRTDB(); const port = await S.listen();
  S.setAt('users/uA', { uid: 'uA', name: 'أ', xp: 500, coins: 50, stats: { currentStreak: 4 } });
  S.setAt('profiles/uA', { name: 'أ', photo: '', xp: 500 });
  globalThis.document ??= { getElementById: () => null };
  const P1 = genNumbers('N1', port, 'uA'), P2 = genNumbers('N2', port, 'uA');
  const X1 = await import(pathToFileURL(P1.xp).href), X2 = await import(pathToFileURL(P2.xp).href);
  const AC = await import(pathToFileURL(P1.achievements).href), W = await import(pathToFileURL(P1.wallet).href);
  const t = async (name, fn) => { try { return await fn(); } catch (e) { r.ok(false, `${name}: ${e && (e.code || e.message)}`); return null; } };
  const g = await t('الخبرة', () => X1.addXP(50)); await wait(150);
  r.ok(g && g.totalXP === 550 && S.getAt('users/uA/xp') === 550 && S.getAt('profiles/uA/xp') === 550 && S.denied.length === 0,
    `صفحة باردة: ${JSON.stringify(g && g.totalXP)} → ${S.getAt('users/uA/xp')}/${S.getAt('profiles/uA/xp')} (المطلوب 550)، رفض: ${JSON.stringify(S.denied)}`);
  // صفحتان معاً: اقتراح الثانية مبني على قيمة سبقتها الأولى — بترتيب "القواعد أولاً" يُرفض مرة ويُعاد على الجديدة (ويُقبل
  // معه رفض خبرة عامة متأخرة)؛ المهم أن تُحسب الخبرتان
  await Promise.all([t('صفحة 1', () => X1.addXP(30)), t('صفحة 2', () => X2.addXP(20))]); await wait(300);
  r.ok(S.getAt('users/uA/xp') === 600 && S.getAt('profiles/uA/xp') === 600, `صفحتان معاً: ${S.getAt('users/uA/xp')}/${S.getAt('profiles/uA/xp')} (المطلوب 600)`);
  r.ok(S.denied.every(d => (d.a === 'p' && d.p === '/users/uA/xp') || d.a === 'm'), `رفض غير متوقع (صفحتان): ${JSON.stringify(S.denied)}`);
  const d0 = S.denied.length;
  const s = await t('السلسلة', () => AC.updateStreak('win')); await wait(150);
  r.ok(s === 5 && S.getAt('users/uA/stats/currentStreak') === 5 && S.denied.length === d0, `السلسلة من صفحة باردة: ${s} → ${S.getAt('users/uA/stats/currentStreak')} (المطلوب 5)`);
  const AC2 = await import(pathToFileURL(P2.achievements).href);
  await Promise.all([t('سلسلة 1', () => AC.updateStreak('win')), t('سلسلة 2', () => AC2.updateStreak('win'))]); await wait(300);
  r.ok(S.getAt('users/uA/stats/currentStreak') === 7, `فوزان معاً من صفحتين: ${S.getAt('users/uA/stats/currentStreak')} (المطلوب 7)`);
  const d1 = S.denied.length;
  W.resetMatchCoins(); W.addMatchCoins(9);
  const c = await t('الجواهر', () => W.commitMatchCoins()); const sp = await t('الصرف', () => W.spendCoins(8)); await wait(150);
  r.ok(c && c.earned === 9 && sp === true && S.getAt('users/uA/coins') === 51, `الجواهر: +${c && c.earned}، صرف ${sp}، الرصيد ${S.getAt('users/uA/coins')} (المطلوب 51)`);
  r.ok(S.denied.length === d1, `رفض غير متوقع (الجواهر): ${JSON.stringify(S.denied.slice(d1))}`);
  S.close();
}

// ── 3.3ج-4 (مراجعة): نتيجة تحدي اليوم حُفظت وضاع ردّ الخادم مع انقطاع — الحزمة تعيد إرسالها بعد العودة، والنتيجة لا تُكتب
// فوقها (القواعد) فتُرفض الإعادة: الحفظ يُعدّ ناجحاً (المحفوظ هو المحاولة نفسها) لا "مسجّلة من قبل" بلا خبرة؛ ومحاولة أخرى
// بنتيجة مختلفة تُرفض ومعها السبب "already" ──
async function dailyLostAckReal() {
  const r = suite('3.3ج-4: نتيجة تحدي اليوم وردّ الخادم ضائع مع انقطاع — تُعدّ محفوظة، ومحاولة أخرى "مسجّلة من قبل"');
  const S = new FakeRTDB(); const port = await S.listen();
  S.setAt('users/uA', { uid: 'uA', name: 'أ' });
  const D = await import(pathToFileURL(genNumbers('DL', port, 'uA').daily).href);
  await wait(300);
  const day = D.todayStr(), sq = D.boardSquares(D.getDailyConfig(day).gridSize);
  // الخادم يطبّق الكتابة ويؤخّر ردّها حتى بعد سقوط الاتصال
  S.replyDelayFor = (m) => (m.d && m.d.a === 'p' && /dailyChallenges/.test(m.d.b.p)) ? 1500 : null;
  const p = D.saveDailyResult('win', sq - 2, 2, 42, 'أ', day).then(() => 'ok', e => 'rejected:' + (e && (e.daily || e.code || e.message)));
  await wait(200); D.__off(); await wait(300); S.replyDelayFor = null; D.__on();
  const outcome = await p; await wait(300);
  const stored = S.getAt(`dailyChallenges/${day}/results/uA`);
  r.ok(stored && stored.result === 'win' && stored.myScore === sq - 2, `النتيجة لم تُحفظ: ${JSON.stringify(stored)}`);
  r.ok(S.denied.some(d => /dailyChallenges/.test(String(d.p))), 'الإعادة بعد العودة لم تحدث (الفحص لا يختبر الردّ الضائع)');
  r.ok(outcome === 'ok', `الحفظ بردّ ضائع: ${outcome} (المطلوب ناجح — المحفوظ هو المحاولة نفسها)`);
  const again = await D.saveDailyResult('loss', 0, sq, 30, 'أ', day).then(() => 'ok', e => (e && e.daily) || 'rejected');
  r.ok(again === 'already' && S.getAt(`dailyChallenges/${day}/results/uA/result`) === 'win', `محاولة ثانية بنتيجة أخرى: ${again} (المطلوب already)، المحفوظ ${S.getAt(`dailyChallenges/${day}/results/uA/result`)}`);
  S.close();
}

// ── 3.3ج-5أ: طلب صداقة حُفظ وضاع ردّ الخادم مع انقطاع — الحزمة تعيد إرساله بعد العودة، والقواعد لا تقبل طلباً فوق طلب أحدث
// من 10 دقائق فترفض الإعادة: الإرسال يُعدّ ناجحاً (الطلب في صندوقه) لا "تعذّر الإرسال" ──
async function friendLostAckReal() {
  const r = suite('3.3ج-5أ: طلب صداقة وردّ الخادم ضائع مع انقطاع — يُعدّ مرسلاً (الطلب في صندوقه)، وطلب لمن لا ملف له فشل حقيقي');
  const S = new FakeRTDB(); const port = await S.listen();
  S.setAt('users/uA', { uid: 'uA', name: 'أحمد' }); S.setAt('users/uB', { uid: 'uB', name: 'باسل' });
  const A = await import(pathToFileURL(genFriends('LA', port, { uid: 'uA' })).href);
  await A.getFriends(); await wait(200);                       // اتصال قائم قبل الإرسال
  // الخادم يطبّق كتابة الطلب (متعددة المسارات) ويؤخّر ردّها حتى بعد سقوط الاتصال
  S.replyDelayFor = (m) => (m.d && m.d.a === 'm' && JSON.stringify(m.d.b && m.d.b.d || {}).includes('friendRequests')) ? 1500 : null;
  const p = A.sendFriendRequest('uB').then(() => 'ok', e => 'rejected:' + (e && (e.code || e.message)));
  await wait(400); A.__off(); await wait(300); S.replyDelayFor = null; A.__on();
  const outcome = await p; await wait(300);
  r.ok(!!S.getAt('users/uB/friendRequests/uA') && typeof S.getAt('users/uA/sentRequests/uB') === 'number', 'الطلب ودليله لم يُحفظا');
  r.ok(S.denied.some(d => d.a === 'm'), `الإعادة بعد العودة لم تحدث أو لم تُرفض (الفحص لا يختبر الردّ الضائع): ${JSON.stringify(S.denied)}`);
  r.ok(outcome === 'ok', `الإرسال بردّ ضائع: ${outcome} (المطلوب ناجح — الطلب في صندوقه)`);
  const none = await A.sendFriendRequest('uNobody').then(() => 'ok', e => 'rejected:' + (e && (e.code || e.message)));
  r.ok(/^rejected:/.test(none) && !/cooldown/.test(none), `طلب لمن لا ملف له: ${none} (المطلوب فشل حقيقي)`);
  S.close();
}

// ── 3.3ج-4: الدخول يكتب الملف العام (الاسم والصورة، والخبرة = الخاصة) وصفحة أخرى بالحساب نفسه تكسب خبرة بين قراءته
// وكتابته: الخبرة المقروءة صارت قديمة فترفضها القواعد — وحدها؛ الاسم والصورة يُكتبان (كتابة واحدة للثلاثة كانت تُرفض كلها) ──
async function profileSyncRaceReal() {
  const r = suite('3.3ج-4: مزامنة الملف العام عند الدخول وصفحة أخرى تكسب خبرة في اللحظة نفسها — الاسم يُكتب والخبرة القديمة وحدها تُرفض');
  const S = new FakeRTDB(); const port = await S.listen();
  const email = 'race@x.com', uid = 'uid_' + email.replace(/\W/g, '_');
  S.setAt(`users/${uid}`, { uid, name: 'سارة', xp: 500, joinedAt: 1, stats: { ai: { wins: 0, losses: 0 } } });
  S.setAt(`profiles/${uid}`, { name: 'قديم', photo: '', xp: 500 });
  const A = await import(pathToFileURL(genAuth('PS', port, uid)).href);
  const X2 = await import(pathToFileURL(genNumbers('PS2', port, uid).xp).href);
  A.onUserChange(() => {});
  await wait(50);
  let holding = true, held = 0;
  // قراءات ملف الدخول تُجاب بقيمتها لحظة وصولها للخادم، بعد نصف ثانية (شبكة بطيئة) — وفيها تكسب الصفحة الأخرى
  S.replyDelayFor = (m) => (holding && m.d && m.d.a === 'g' && String(m.d.b && m.d.b.p).replace(/^\//, '') === `users/${uid}` ? (held++, 500) : null);
  globalThis.__UPDATE_PROFILE_MS = 0;
  const reg = A.registerWithEmail('سارة', email, 'Aa1!aaaa').catch(e => e);
  await wait(150);
  await X2.addXP(10);
  holding = false;
  await reg; await wait(1200);
  r.ok(held > 0, 'قراءة ملف الدخول لم تُحجز (الفحص لا يختبر السباق)');
  r.ok(S.getAt(`profiles/${uid}/name`) === 'سارة', `الاسم العام: ${S.getAt(`profiles/${uid}/name`)} (المطلوب سارة)`);
  r.ok(S.getAt(`profiles/${uid}/xp`) === 510 && S.getAt(`users/${uid}/xp`) === 510, `الخبرة: ${S.getAt(`users/${uid}/xp`)}/${S.getAt(`profiles/${uid}/xp`)} (المطلوب 510 في المكانين)`);
  r.ok(S.denied.length > 0 && S.denied.every(d => d.a === 'm' && /profiles/.test(String(d.p))), `الرفض المتوقع (الخبرة القديمة وحدها): ${JSON.stringify(S.denied)}`);
  S.close();
}

// ── 3.3أ-3: المحادثة (chat.js الحقيقي) بالحزمة الحقيقية فوق القواعد المنشورة — الطرفان من مفتاح المحادثة: الاستماع
// (استعلام limitToLast) والإرسال (push يُحلّ بمرجع الرسالة) وتعليم الوصول/القراءة (كتابة متعددة المسارات)، ومن ليس
// طرفاً لا يقرأ ولا يستمع ولا يكتب، ومن ليس صديقاً لا يرسل، والرسالة لا تُعدَّل، وبعد حذف الصداقة يبقى التاريخ ──
async function chatRealRules() {
  const r = suite('المحادثة (chat.js الحقيقي) فوق القواعد المنشورة (3.3أ-3): لطرفيها فقط، الرسالة لصديق، والمستلم يعلّمها مقروءة');
  const S = new FakeRTDB(); const port = await S.listen();
  S.setAt('users/uA', { uid: 'uA', name: 'أحمد', friends: { uB: { name: 'باسل' } } });
  S.setAt('users/uB', { uid: 'uB', name: 'باسل', friends: { uA: { name: 'أحمد' } } });
  S.setAt('users/uC', { uid: 'uC', name: 'كريم' });
  const src = new URL('../../js/chat.js', import.meta.url).pathname;
  const A = await import(pathToFileURL(genFriends('A', port, { src })).href);
  const B = await import(pathToFileURL(genFriends('B', port, { src })).href);
  const C = await import(pathToFileURL(genFriends('C', port, { src })).href);
  let aMsgs = [], bMsgs = [];
  const unA = A.listenMessages('uB', m => { aMsgs = m; });
  const unB = B.listenMessages('uA', m => { bMsgs = m; });
  await wait(300);
  const key = await A.sendMessage('uB', 'مرحبا'); await wait(400);
  r.ok(typeof key === 'string' && S.getAt(`chats/uA_uB/${key}/fromUid`) === 'uA' && S.getAt(`chats/uA_uB/${key}/status`) === 'sent',
    `الرسالة لم تصل الخادم كما يجب (المفتاح ${JSON.stringify(key)}، ${JSON.stringify(S.getAt('chats/uA_uB'))})`);
  r.ok(bMsgs.some(m => m.text === 'مرحبا'), 'باسل لا يرى رسالة أحمد (استماعه رُفض؟)');
  B.markDelivered('uA'); await wait(300);
  r.ok(S.getAt(`chats/uA_uB/${key}/status`) === 'delivered', `تعليم "وصلت" لم يُكتب (${S.getAt(`chats/uA_uB/${key}/status`)})`);
  B.markRead('uA', bMsgs[bMsgs.length - 1]?.ts); await wait(400);   // 3.3ج-1: "قرأتُ حتى" وقت أحدث رسالة ظهرت
  r.ok(S.getAt(`chats/uA_uB/${key}/status`) === 'read' && S.getAt('users/uB/lastRead/uA_uB') === S.getAt(`chats/uA_uB/${key}/ts`),
    `تعليم "قُرئت" لم يُكتب (${S.getAt(`chats/uA_uB/${key}/status`)}، آخر قراءة ${S.getAt('users/uB/lastRead/uA_uB')})`);
  r.ok(aMsgs.find(m => m.id === key)?.status === 'read', 'أحمد لا يرى "قُرئت" على رسالته');
  // المرسل لا يعلّم رسالته بنفسه، ولا يعدّل نصها بعد إرسالها
  r.ok(await denies(dbUpdate(dbRef(A.__db), { [`chats/uA_uB/${key}/text`]: 'معدّلة' })) && S.getAt(`chats/uA_uB/${key}/text`) === 'مرحبا',
    'تعديل نص الرسالة بعد إرسالها قُبل');
  // كريم ليس طرفاً: لا يقرأ ولا يستمع ولا يقرأ كل المحادثات، ولا يرسل لأحمد (ليس صديقه)
  // get() المرفوضة في الحزمة: رسالة الخطأ "Permission denied" بلا code (الكتابة: permission_denied)
  const deniesGet = p => p.then(() => false, e => /permission[_ ]denied/i.test(String(e && (e.code || e.message))));
  r.ok(await deniesGet(dbGet(dbRef(C.__db, 'chats/uA_uB'))) && await deniesGet(dbGet(dbRef(C.__db, 'chats'))), 'كريم قرأ محادثة ليست له أو كل المحادثات');
  let leaked = null, cancelled = false;
  const unC = dbOnValue(dbQuery(dbRef(C.__db, 'chats/uA_uB'), dbLimitToLast(10)), s => { leaked = s.val(); }, () => { cancelled = true; });
  await wait(400);
  r.ok(leaked == null && cancelled, `كريم استمع لمحادثة ليست له (بيانات: ${JSON.stringify(leaked)}، أُلغي: ${cancelled})`);
  r.ok(await denies(C.sendMessage('uA', 'هاي')), 'كريم (ليس صديقاً) أرسل لأحمد');
  await wait(200);
  r.ok(!S.getAt('chats/uA_uC'), 'رسالة كريم المرفوضة بقيت على الخادم');
  r.ok(await denies(dbUpdate(dbRef(C.__db), { [`chats/uA_uB/${key}/status`]: 'sent' })), 'كريم غيّر حالة رسالة في محادثة ليست له');
  // بعد حذف الصداقة: التاريخ يبقى لطرفيه، والإرسال يُرفض
  S.setAt('users/uA/friends', null); S.setAt('users/uB/friends', null); await wait(100);
  r.ok(await denies(A.sendMessage('uB', 'بعد الحذف')), 'بعد حذف الصداقة: الإرسال لم يُرفض');
  r.ok((await dbGet(dbRef(B.__db, 'chats/uA_uB'))).exists(), 'بعد حذف الصداقة: التاريخ لم يعد مقروءاً');
  unA(); unB(); unC();
  S.close();
}

// ── 3.3ج-1 (مراجعة، الجولة 3): "قرأتُ حتى" بنسخة الحزمة المحلية (ما لا يحاكيه المستوى الأول): (أ) فتحٌ وإغلاق بلا شبكة
// من النسخة المحلية ورسالة وصلت في الغياب → تبقى غير مقروءة؛ (ب) حسابٌ بجهازين: الثاني قرأ أبعد، والأول بلا شبكة ونسخته
// أقدم يفتح ويغلق → لا يرجع "قرأتُ حتى" للوراء على الخادم ولا عند الأول بعد عودته؛ (ج) رسالتي → "قرأتُ حتى" وقتها الحقيقي ──
async function chatLastReadReal() {
  const r = suite('3.3ج-1: "قرأتُ حتى" بالحزمة الحقيقية — فتح بلا شبكة لا يقرأ رسائل الغياب، وجهاز بنسخة أقدم لا يُرجعها للوراء');
  const S = new FakeRTDB(); const port = await S.listen();
  S.setAt('users/uA', { uid: 'uA', name: 'أحمد', friends: { uB: { name: 'باسل' } } });
  S.setAt('users/uB', { uid: 'uB', name: 'باسل', friends: { uA: { name: 'أحمد' } } });
  const src = new URL('../../js/chat.js', import.meta.url).pathname;
  const A  = await import(pathToFileURL(genFriends('A', port, { src })).href);
  const B1 = await import(pathToFileURL(genFriends('B1', port, { src, uid: 'uB' })).href);
  const B2 = await import(pathToFileURL(genFriends('B2', port, { src, uid: 'uB' })).href);
  // فتح المحادثة كما يفعل chatUI: كل لقطة → "قرأتُ حتى" وقت أحدث رسالة ظاهرة
  const openChat = M => M.listenMessages('uA', msgs => { const n = msgs.length ? msgs[msgs.length - 1].ts : null; M.markAsRead('uA', n); M.markRead('uA', n); });
  const LR = () => S.getAt('users/uB/lastRead/uA_uB');
  const tsOf = k => S.getAt(`chats/uA_uB/${k}/ts`);
  const unN = B1.listenMessages('uA', () => {});              // مستمع الإشعارات الدائم عند الجهاز الأول (يُبقي النسخة المحلية)
  let b1View = null; const unL = B1.listenLastRead(m => { b1View = m.uA_uB ?? null; });   // ما تعرضه شارة غير المقروء عنده
  await wait(300);
  const k1 = await A.sendMessage('uB', 'م1'); await wait(400);
  // (أ) بلا شبكة: فتح وإغلاق من النسخة المحلية، ورسالة تصل في الغياب
  B1.__off(); await wait(100);
  let un = openChat(B1); await wait(150); un();
  const k2 = await A.sendMessage('uB', 'م2 في الغياب'); await wait(250);
  B1.__on(); await wait(700);
  r.ok(LR() === tsOf(k1) && LR() < tsOf(k2), `(أ) "قرأتُ حتى" ${LR()} — المطلوب وقت م1 ${tsOf(k1)} (م2 في الغياب ${tsOf(k2)} تبقى غير مقروءة)`);
  // (ب) الجهاز الأول بلا شبكة (نسخته حتى م2)؛ الجهاز الثاني يقرأ م3؛ ثم الأول يفتح ويغلق من نسخته الأقدم ويعود
  B1.__off(); await wait(100);
  const k3 = await A.sendMessage('uB', 'م3'); await wait(250);
  un = openChat(B2); await wait(500); un();
  r.ok(LR() === tsOf(k3), `(ب) الجهاز الثاني قرأ م3 و"قرأتُ حتى" ${LR()} (المطلوب ${tsOf(k3)})`);
  un = openChat(B1); await wait(150); un();
  B1.__on(); await wait(900);
  r.ok(LR() === tsOf(k3), `(ب) جهاز بنسخة أقدم أرجع "قرأتُ حتى" للوراء على الخادم: ${LR()} (المطلوب ${tsOf(k3)} — وقت م2 ${tsOf(k2)})`);
  r.ok(b1View === tsOf(k3), `(ب) الجهاز الأول بعد عودته يعرض "قرأتُ حتى" ${b1View} لا قيمة الخادم ${tsOf(k3)} (شارة غير مقروء خاطئة عنده)`);
  // (ج) رسالتي في محادثة مفتوحة: "قرأتُ حتى" ينتهي على وقتها الحقيقي من الخادم (لا التقدير المحلي قبله)
  un = openChat(B2); await wait(400);
  const k4 = await B2.sendMessage('uA', 'رسالتي'); await wait(600); un();
  r.ok(LR() === tsOf(k4), `(ج) بعد رسالتي "قرأتُ حتى" ${LR()} — المطلوب وقتها على الخادم ${tsOf(k4)}`);
  const lrWrites = S.log.filter(l => l.startsWith('merge') && l.includes('lastRead')).length;
  // (د) لا تكرار: "قرأتُ حتى" تُكتب حين تتقدّم فقط (كانت تُكتب مرتين في كل لقطة — 12 كتابة ورفضان هنا بدل 4 ورفض)
  r.ok(lrWrites + S.denied.length <= 6, `(د) "قرأتُ حتى" كُتبت ${lrWrites} مرة ورُفضت ${S.denied.length} — تكرار لا يتقدّم`);
  unN(); unL();
  S.close();
}

// ── 31) (v36.1 — الخطوة 1.14) الحضور يصحّح نفسه بالحزمة الحقيقية: الحزمة تُظهر الكتابة محلياً فوراً وتطبّق أوامر
// الانقطاع محلياً لحظة الانقطاع — ما لا يحاكيه المحاكي. (أ) الخادم ينفّذ أمر الاتصال القديم بعد عودة الاتصال
// (يلاحظ سقوطه متأخراً)، (ب) صفحة ثانية بالحساب نفسه تكتب حالتها الأدنى، (ج) ثم تُغلق — والصديق يرى الصحيح ──
async function presenceHealsReal() {
  const r = suite('الحضور (presence.js الحقيقي): أمر انقطاع قديم بعد العودة، وصفحة ثانية بالحساب نفسه تكتب ثم تُغلق → يصحّح نفسه بلا تعارك (1.14)');
  const S = new FakeRTDB(); const port = await S.listen();
  const info = console.info; console.info = () => {};
  const mods = [];
  try {
    const load = async (dev, uid) => { const m = await import(pathToFileURL(genPresence(dev, port, uid)).href); mods.push(m); return m; };
    // 3.3أ: الحضور يقرؤه أصدقاء صاحبه فقط — نجعل المتابِع F صديقاً لأحمد وباسل (في قائمتيهما) ليقرأ حالتيهما
    S.setAt('users/uA/friends/uF', { uid: 'uF', name: 'صديق' });
    S.setAt('users/uB/friends/uF', { uid: 'uF', name: 'صديق' });
    const F = await load('F', 'uF');                              // صديق يتابع الحالتين كما تعرضهما قائمته
    F.__setUser({ uid: 'uF' }); F.initPresence();
    const seen = { uA: [], uB: [] };
    F.watchPresence('uA', p => seen.uA.push(p.state)); F.watchPresence('uB', p => seen.uB.push(p.state));
    const st = u => S.getAt(`users/${u}/presence/state`);
    const merges = u => S.log.filter(l => l.startsWith(`merge users/${u}/presence `)).length;
    const report = m => (typeof m.presenceReport === 'function' ? m.presenceReport() : null);
    // (أ) أحمد في مباراة، وسقط اتصاله لحظة؛ الخادم يلاحظ سقوط الاتصال القديم بعد 2.5ث — بعد أن عاد
    const A = await load('A', 'uA');
    A.__setUser({ uid: 'uA' }); A.initPresence();
    await wait(500);
    A.setMyPresence('playing'); await wait(300);
    r.ok(st('uA') === 'playing' && seen.uA.at(-1) === 'playing', `(أ) قبل الانقطاع: "في مباراة" (${st('uA')})`);
    const aConn = [...S.conns].find(c => c.uid === 'uA');
    S.detectDelay = c => (c === aConn ? 2500 : 0);
    A.__off(); await wait(150); A.__on();
    await wait(1500);
    r.ok(st('uA') === 'playing', `(أ) عاد الاتصال: كتب حالته (${st('uA')})`);
    const m0 = merges('uA');
    await wait(1300);                                           // ~2.95ث: الخادم نفّذ أمر الاتصال القديم
    const stale = st('uA');
    await wait(2500);
    r.ok(stale === 'offline' && seen.uA.includes('offline'), `(أ) الخادم كتب "غير متصل" متأخراً والصديق رآه — الحالة التي يُصلحها الفحص (${stale})`);
    r.ok(st('uA') === 'playing' && seen.uA.at(-1) === 'playing', `(أ) صحّحت الصفحة حالتها والصديق يراها "في مباراة" (${st('uA')} / ${seen.uA.at(-1)})`);
    r.ok(merges('uA') - m0 === 1 && report(A)?.heals === 1, `(أ) كتابة تصحيح واحدة (${merges('uA') - m0}، تصحيحات ${report(A)?.heals})`);
    S.detectDelay = 0;
    // (ب) باسل في مباراة على صفحة، ثم فتح صفحة ثانية بالحساب نفسه (حالتها "متصل") — تكتب فوقه
    const B1 = await load('B1', 'uB'), B2 = await load('B2', 'uB');
    B1.__setUser({ uid: 'uB' }); B1.initPresence(); await wait(400);
    B1.setMyPresence('playing'); await wait(300);
    B2.__setUser({ uid: 'uB' }); B2.initPresence();
    await wait(400);
    r.ok(st('uB') === 'online', `(ب) الصفحة الثانية كتبت "متصل" فوق "في مباراة" (${st('uB')})`);
    await wait(2200);
    r.ok(st('uB') === 'playing' && seen.uB.at(-1) === 'playing', `(ب) الصفحة التي في المباراة صحّحت: "في مباراة" (${st('uB')})`);
    const mb = merges('uB');
    await wait(6000);
    r.ok(merges('uB') === mb && st('uB') === 'playing', `(ب) لا تعارك بين الصفحتين: لا كتابات في 6ث (${merges('uB') - mb})`);
    r.ok(report(B2)?.heals === 0 && report(B1)?.heals === 1, `(ب) الثانية لم تكتب فوق الأعلى، والأولى صحّحت مرة (${report(B2)?.heals}/${report(B1)?.heals})`);
    // (ج) أُغلقت الصفحة الثانية (أمر انقطاعها يكتب "غير متصل") والأولى ما زالت في المباراة
    B2.__off();
    await wait(400);
    const after = st('uB');
    await wait(6200);                                           // تصحيح ثانٍ خلال دقيقتين: بعد 5ث (تباعد)
    r.ok(after === 'offline' && st('uB') === 'playing' && seen.uB.at(-1) === 'playing',
      `(ج) أُغلقت الثانية: "غير متصل" لحظةً ثم "في مباراة" (${after} ← ${st('uB')})`);
    // التقرير بلا معرّف الحساب
    const rep = report(B1);
    r.ok(!!rep && !rep.text.includes('uB') && rep.connected === true && rep.pending === 0, `التقرير: متصل، بلا كتابات معلّقة، وبلا معرّف الحساب`);
  } finally {
    console.info = info;
    for (const m of mods) { try { m.__off(); } catch {} }
    S.close();
  }
}


// ── 32) (مراجعة v36.1) تعايش النسخ: صفحات v36.0 تبقى مفتوحة عند الناس بعد نشر القواعد ورفع v36.1 (لا تتحدّث إلا بإعادة
// تحميلها) — الملفات القديمة نفسها من tests/fixtures/v36.0 ──
const FIX36 = new URL('../fixtures/v36.0/', import.meta.url);
async function mixedVersions() {
  const r = suite('تعايش النسخ (صفحات v36.0 مفتوحة في نافذة النشر الأولى — profiles مُضافة وusers مقروء): لا طلب بلا دليل، قبول وحذف قديمان يكتملان من الطرفين، و"في مباراة" من صفحة قديمة لا تمحوها صفحة جديدة');
  // 3.3أ: الصفحات القديمة تقرأ users (البحث، وقبولها يقرأ ملف المرسل) — تعمل في المرحلة الأولى؛ وقفل المرحلة
  // الثانية يأتي بعد تحديث كل الصفحات (ومصفوفة rules.mjs تثبت أن القفل يمنع قراءة ملف الغير)
  const S = new FakeRTDB({ rules: STAGE1_RULES }); const port = await S.listen();
  const info = console.info; console.info = () => {};
  const mods = [];
  const load = async (file) => { const m = await import(pathToFileURL(file).href); mods.push(m); return m; };
  try {
    S.setAt('users/uA', { uid: 'uA', name: 'أحمد' }); S.setAt('users/uB', { uid: 'uB', name: 'باسل' });
    const oldA = await load(genFriends('oA', port, { uid: 'uA', src: new URL('friends.js', FIX36) }));
    const newA = await load(genFriends('nA', port, { uid: 'uA' }));
    const oldB = await load(genFriends('oB', port, { uid: 'uB', src: new URL('friends.js', FIX36) }));
    // (1) إرسال من صفحة قديمة: يُرفض كما في القواعد السابقة — لا طلب بلا دليل يصنع قبولُه صداقةً من طرف واحد
    r.ok(await denies(oldA.sendFriendRequest('uB')) && !S.getAt('users/uB/friendRequests/uA'), '(1) صفحة قديمة أنشأت طلباً بلا دليل');
    // (2) طلب من v36.1 تقبله صفحة قديمة (ثلاث كتابات متتالية، طرفها أولاً): يكتمل من الطرفين، ودليله يُنظَّف بعد اكتمالها
    const unA = newA.listenFriends(() => {}); await wait(200);
    await newA.sendFriendRequest('uB'); await wait(300);
    const acc = await oldB.acceptFriendRequest('uA').then(() => 'ok', e => 'ERR ' + (e.code || e.message)); await wait(800);
    r.ok(acc === 'ok' && !!S.getAt('users/uA/friends/uB') && !!S.getAt('users/uB/friends/uA') && !S.getAt('users/uB/friendRequests/uA'),
      `(2) قبول صفحة قديمة لطلب جديد لم يكتمل من الطرفين (${acc})`);
    r.ok(!S.getAt('users/uA/sentRequests/uB'), '(2) دليل الطلب بقي بعد اكتمال الصداقة (التنظيف لم يعمل)');
    // (3) حذف من صفحة قديمة (كتابتان متتاليتان): من الطرفين
    const rm = await oldB.removeFriend('uA').then(() => 'ok', e => 'ERR ' + (e.code || e.message)); await wait(300);
    r.ok(rm === 'ok' && !S.getAt('users/uA/friends/uB') && !S.getAt('users/uB/friends/uA'), `(3) حذف صفحة قديمة لم يكن من الطرفين (${rm})`);
    unA();
    // (4) الحضور: صفحة v36.1 خاملة وصفحة v36.0 بالحساب نفسه تبدأ مباراة — الجديدة لا تمحو "في مباراة" (كانت تظنّها كتابةً لها)
    const N = await load(genPresence('pN', port, 'uP'));
    const O = await load(genPresence('pO', port, 'uP', { src: new URL('presence.js', FIX36) }));
    const st = () => S.getAt('users/uP/presence/state');
    N.__setUser({ uid: 'uP' }); N.initPresence(); await wait(400);
    O.__setUser({ uid: 'uP' }); O.initPresence(); await wait(400);
    O.setMyPresence('playing'); await wait(300);
    r.ok(st() === 'playing', `(4) الصفحة القديمة كتبت "في مباراة" (${st()})`);
    await wait(6000);
    r.ok(st() === 'playing' && N.presenceReport().heals === 0, `(4) الصفحة الجديدة محت "في مباراة" (${st()}، تصحيحات ${N.presenceReport().heals})`);
    O.setMyPresence('online'); await wait(300);
    r.ok(st() === 'online', `(4) انتهت مباراة الصفحة القديمة: "متصل" (${st()})`);
  } finally {
    console.info = info;
    for (const m of mods) { try { m.__off(); } catch {} }
    S.close();
  }
}

// ── 33) (مراجعة v36.1) قبولان بنفس اللحظة من صفحتين بالحساب نفسه، ورفضٌ في صفحة وقبولٌ من بطاقة قديمة في أخرى ──
async function twoTabAccept() {
  const r = suite('قبولان بنفس اللحظة من صفحتين بالحساب نفسه: الاثنان "تم" والصداقة من الطرفين بلا بقايا؛ ورفضٌ ثم قبول من بطاقة قديمة: "لم يعد صالحاً"');
  const S = new FakeRTDB(); const port = await S.listen();
  const mods = [];
  const load = async (file) => { const m = await import(pathToFileURL(file).href); mods.push(m); return m; };
  try {
    S.setAt('users/uA', { uid: 'uA', name: 'أحمد' }); S.setAt('users/uB', { uid: 'uB', name: 'باسل' }); S.setAt('users/uC', { uid: 'uC', name: 'كريم' });
    const A = await load(genFriends('tA', port, { uid: 'uA' }));
    const C = await load(genFriends('tC', port, { uid: 'uC' }));
    const B1 = await load(genFriends('tB1', port, { uid: 'uB' })), B2 = await load(genFriends('tB2', port, { uid: 'uB' }));
    await A.sendFriendRequest('uB'); await wait(300);
    const settle = p => p.then(v => v, e => ({ err: e.code || e.message }));
    const [x, y] = await Promise.all([settle(B1.acceptFriendRequest('uA')), settle(B2.acceptFriendRequest('uA'))]);
    await wait(300);
    r.ok(x && x.ok === true && y && y.ok === true, `القبولان: ${JSON.stringify(x)} / ${JSON.stringify(y)}`);
    r.ok(!!S.getAt('users/uA/friends/uB') && !!S.getAt('users/uB/friends/uA') && !S.getAt('users/uB/friendRequests/uA') && !S.getAt('users/uA/sentRequests/uB'),
      'الصداقة ليست من الطرفين أو بقي الطلب أو دليله');
    await C.sendFriendRequest('uB'); await wait(300);
    await B1.rejectFriendRequest('uC'); await wait(300);
    const z = await settle(B2.acceptFriendRequest('uC')); await wait(200);
    r.ok(z && z.ok === false && z.reason === 'gone' && !S.getAt('users/uB/friends/uC') && !S.getAt('users/uC/friends/uB'),
      `رفضٌ ثم قبول من بطاقة قديمة: ${JSON.stringify(z)}`);
  } finally {
    for (const m of mods) { try { m.__off(); } catch {} }
    S.close();
  }
}

// 3.3ج-5ج: العمر بتذكرته — بذرة كما يكتبها الكود، والتحقق من الربط
const seedAgeReal = (S, code, t, tok = 'seed' + code) => { S.setAt('roomAge/' + code, { t, k: tok }); S.setAt('ageList/' + tok, t); S.setAt('ageCode/' + tok, code); };
const ageBoundReal = (S, code) => { const a = S.getAt('roomAge/' + code); return !!a && typeof a.k === 'string' && typeof a.t === 'number'
  && S.getAt('ageList/' + a.k) === a.t && S.getAt('ageCode/' + a.k) === code; };
const ageGoneReal = (S, code, tok = 'seed' + code) => S.getAt('roomAge/' + code) == null && S.getAt('ageList/' + tok) == null && S.getAt('ageCode/' + tok) == null;
// ── 3.3ج-5ب: الفهرس والأعمار بالحزمة الحقيقية — استعلام الحزمة على السلك كما تفحصه القواعد، والكتابة متعددة المسارات ──
async function roomIndexReal() {
  const r = suite('3.3ج-5ب: البحث من فهرس الغرف المفتوحة والتنظيف من الأعمار بالحزمة الحقيقية — لا قراءة لشجرة الغرف كلها');
  const W = await duoWorld(['A', 'B']);
  const { S, M, devs, room } = W;
  try {
    const host = await M.A.findRandomMatch(CFG, 'أحمد');
    const code = host.code;
    const e = S.getAt(`openRooms/d/4/${code}`);
    r.ok(host.role === 'host' && e && e.u === 'uA' && typeof e.t === 'number' && S.getAt(`roomAge/${code}/t`) === room(code)?.createdAt && ageBoundReal(S, code),
      `المنتظر: الغرفة وعمرها ومدخلها في كتابة واحدة (${JSON.stringify(e)})`);
    const rb = await M.B.findRandomMatch(CFG, 'باسل');
    await wait(400);
    r.ok(rb.role === 'guest' && rb.code === code, `الثاني وجده من الفهرس (${rb.role})`);
    r.ok(S.getAt(`openRooms/d/4/${code}`) == null, 'المدخل مُحي بعد الانضمام');
    const gets = S.gets || [];
    const idx = gets.find(g => g.p === 'openRooms/d/4');
    r.ok(idx && idx.q && idx.q.i === 't' && idx.q.l === 10 && idx.q.vf === 'l', `استعلام الحزمة على السلك: الأقدم أولاً بحدّ 10 (${JSON.stringify(idx && idx.q)})`);
    r.ok(!gets.some(g => g.p === 'rooms' || g.p === '' || g.p === 'openRooms' || (g.p.startsWith('openRooms') && !g.q)), 'لا قراءة لشجرة الغرف أو للفهرس كاملاً');
    // التنظيف: غرفة أقدم من ساعة مع عمرها، وعمر بلا غرفة، وغرفة الحديثة باقية
    const old = Date.now() - 2 * 3600 * 1000;
    S.setAt('rooms/777777', { cfg: { rows: 4, cols: 4 }, status: 'playing', p1name: 'س', p1uid: 'uX', p2name: 'ص', p2uid: 'uY', createdAt: old, move: { key: '', by: 0, seq: 0 } });
    seedAgeReal(S, '777777', old); seedAgeReal(S, '888888', old);
    // 2ب: ونبضها ومدخلها في فهرس المباريات الجارية (صفحات لاعبيها ماتت والغرفة بقيت "جارية") — يُمحيان معها
    S.setAt('live/777777', { 1: { t: old, s: 'sx1' }, 2: { t: old, s: 'sx2' } });
    S.setAt('watch/777777', { t: old, k: 'd', rows: 4, cols: 4, p: { uX: { n: 'س', s: 1 }, uY: { n: 'ص', s: 2 } }, w: 0 });
    const liveTok = S.getAt(`roomAge/${code}/k`);
    await devs.A.cleanupOldRooms(); await wait(300);
    r.ok(S.getAt('rooms/777777') == null && ageGoneReal(S, '777777') && ageGoneReal(S, '888888'), 'القديم مُسح مع عمره وتذكرته (5ج)');
    r.ok(S.getAt('live/777777') == null && S.getAt('watch/777777') == null, `(2ب) ونبضها ومدخلها في فهرس المباريات الجارية مُحيا معها (${JSON.stringify({ live: !!S.getAt('live/777777'), watch: !!S.getAt('watch/777777') })})`);
    r.ok(room(code) && ageBoundReal(S, code), 'الغرفة الحديثة وعمرها وتذكرتها باقية');
    const ga = gets.find(g => g.p === 'ageList');
    r.ok(ga && ga.q && ga.q.i === '.value' && ga.q.l === 20 && typeof ga.q.ep === 'number' && ga.q.ep <= Date.now() - 3600 * 1000,
      `استعلام قائمة الأعمار على السلك: بقيمتها، بحدّ 20، وما تجاوز الساعة فقط (${JSON.stringify(ga && ga.q)})`);
    r.ok(gets.some(g => g.p === 'ageCode/seed777777') && !gets.some(g => g.p === 'ageCode/' + liveTok) && !gets.some(g => g.p.startsWith('roomAge')),
      '(5ج) رقم القديمة قُرئ من تذكرتها، ورقم الحديثة لم يُطلب، والعمر (بالأرقام) لم يُقرأ');
    // الرفض الوحيد المتوقَّع: محاولة الانضمام الأولى بذاكرة باردة (txnAsJoiner — قبل الإعادة الدافئة، ترتيب القواعد أولاً)
    const unexpected = S.denied.filter(d => !(d.a === 'p' && d.p === `/rooms/${code}` && d.uid === 'uB'));
    r.ok(unexpected.length === 0, 'لا رفض من القواعد للفهرس أو الأعمار أو الإنشاء' + (unexpected[0] ? `: ${JSON.stringify(unexpected[0])}` : ''));
  } finally { for (const d of Object.values(devs)) { try { d.__off(); } catch {} } S.close(); }
}

// ── 2ب: فهرس المباريات الجارية بالحزمة الحقيقية — الإدراج "إن لم يوجد" (معاملة بذاكرة باردة)، والاستعلام على السلك أحدث 30
// مرتّبة بالوقت، وعدد المشاهدين من لاعب، والمحو مع النهاية، والشاشة تمحو مدخل مباراة منتهية — بلا رفض ──
async function liveIndexReal() {
  const r = suite('2ب: فهرس المباريات الجارية بالحزمة الحقيقية — إدراج مرة واحدة من اللاعبين، استعلام أحدث 30 بالوقت على السلك، عدد المشاهدين، محو مع النهاية — بلا رفض');
  const W = await duoWorld(['A', 'B', 'C']);
  const { S, M, devs, room, until } = W;
  try {
    S.setAt('profiles/uA', { name: 'أحمد', photo: '', xp: 0 }); S.setAt('profiles/uB', { name: 'باسل', photo: '', xp: 0 });
    const host = await M.A.findRandomMatch(CFG, 'أحمد');
    const code = host.code;
    await M.B.findRandomMatch(CFG, 'باسل');
    await until(() => room(code)?.status === 'playing');
    const d0 = S.denied.length;
    M.A.startMatchLive(); M.B.startMatchLive();      // كما تفعل الواجهة مع اللوحة: نبض كل مقعد بجلسة صاحبه (يُثبت المقعد للفهرس)
    await M.A.initClock({ 1: 180, 2: 180 }, 1);
    await until(() => typeof room(code)?.clock?.startedAt === 'number');
    const t0 = room(code).clock.startedAt;
    // مستمع الساعة عند كلٍّ منهما يُدرجها (كاتب الساعة يرى أولاً تقديراً محلياً لوقت البدء — يُقرأ من الخادم بعد لحظة)
    await until(() => !!S.getAt('watch/' + code) && M.A._watchListed === code && M.B._watchListed === code, 6000);
    const e = S.getAt('watch/' + code) || {};
    r.ok(e.t === t0 && e.k === 'd' && e.rows === 4 && e.cols === 4 && e.p?.uA?.n === 'أحمد' && e.p?.uA?.s === 1 && e.p?.uB?.n === 'باسل' && e.p?.uB?.s === 2,
      `المدخل كما في الغرفة والملفات العامة (${JSON.stringify(e)})`);
    r.ok(M.A._watchListed === code && M.B._watchListed === code, 'اللاعبان كلاهما يعرفان أنها مُدرجة (الثاني وجدها فلم يكتب فوقها)');
    // الشاشة (حساب ثالث): أحدث 30 مرتّبة بالوقت على السلك، والمباراة فيها
    S.gets = [];
    const list = await devs.C.listLiveMatches();
    const q = (S.gets || []).find(g => g.p === 'watch');
    r.ok(list.some(x => x.code === code) && q && q.q && q.q.i === 't' && q.q.l === 30 && q.q.vf === 'r',
      `استعلام الشاشة على السلك: بالوقت، أحدث 30 (${JSON.stringify(q && q.q)})`);
    r.ok(!(S.gets || []).some(g => g.p === 'watch' && !g.q), 'لا قراءة للفهرس كله');
    // عدد المشاهدين من لاعب (بعد هدوء ثانية ونصف)
    S.setAt(`rooms/${code}/spectators/uC`, { name: 'كريم', at: Date.now() });
    M.A._lastSpecCount = 1; M.A._syncWatchW(code);
    await until(() => S.getAt(`watch/${code}/w`) === 1, 4000);
    r.ok(S.getAt(`watch/${code}/w`) === 1, `عدد المشاهدين في الفهرس 1 (${S.getAt(`watch/${code}/w`)})`);
    // انتهت: يُمحى المدخل (مستمع حالة الغرفة عند اللاعبين)
    S.setAt(`rooms/${code}/status`, 'finished'); S.broadcast(`rooms/${code}/status`);
    await until(() => S.getAt('watch/' + code) == null, 4000);
    r.ok(S.getAt('watch/' + code) == null, 'انتهت: مُحي المدخل');
    // مدخل مباراة منتهية بقي (لاعبوها أُغلقت صفحاتهم): الشاشة تمحوه — بلا رفض
    S.setAt('watch/' + code, e); S.setAt(`live/${code}`, null);
    const st = await devs.C.liveMatchState(code);
    await until(() => S.getAt('watch/' + code) == null, 3000);
    r.ok(st === 'gone' && S.getAt('watch/' + code) == null, `الشاشة: منتهية → "gone" ومُحي مدخلها (${st})`);
    const denied = S.denied.slice(d0);
    r.ok(denied.length === 0, 'لا رفض' + (denied[0] ? `: ${JSON.stringify(denied[0])}` : ''));
  } finally { for (const d of Object.values(devs)) { try { d.__off(); } catch {} } S.close(); }
}

// ── 3.3ج-5ب (مراجعة): التنظيف بوقت الخادم لا بساعة الجهاز — جهاز ساعته متقدّمة ساعتين أو متأخرة ساعتين ──
// (متقدّمة: استعلامٌ بساعة الجهاز يطلب أعماراً "حديثة" فترفضه القواعد؛ متأخرة: لا يرى ما تجاوز الساعة فعلاً)
async function roomCleanSkewReal() {
  const r = suite('3.3ج-5ب: تنظيف الغرف من جهاز ساعته مزاحة ±ساعتين — بوقت الخادم: القديم يُمسح والحديث يبقى، بلا رفض');
  for (const skew of [2 * 3600 * 1000, -2 * 3600 * 1000]) {
    const S = new FakeRTDB(); const port = await S.listen();
    try {
      const now = Date.now();
      const room = (t) => ({ cfg: { rows: 4, cols: 4 }, status: 'finished', p1name: 'س', p1uid: 'uX', p2name: 'ص', p2uid: 'uY', createdAt: t, move: { key: '', by: 0, seq: 0 } });
      S.setAt('rooms/700001', room(now - 90 * 60000)); seedAgeReal(S, '700001', now - 90 * 60000);
      S.setAt('rooms/700002', room(now - 10 * 60000)); seedAgeReal(S, '700002', now - 10 * 60000);
      const res = await new Promise(resolve => {
        const p = spawn(process.execPath, [new URL('./skewclean.mjs', import.meta.url).pathname, pathToFileURL(gen('K' + (skew > 0 ? 'p' : 'm'), port)).href, String(skew)],
          { cwd: new URL('.', import.meta.url).pathname });
        let buf = ''; p.stdout.on('data', d => { buf += d; }); p.stderr.on('data', () => {});
        p.on('close', () => resolve(buf));
      });
      const tag = skew > 0 ? 'متقدّمة' : 'متأخرة';
      r.ok(/"done"/.test(res), `${tag}: التنظيف اكتمل (${res.trim().slice(0, 80)})`);
      r.ok(S.getAt('rooms/700001') == null && ageGoneReal(S, '700001'), `${tag}: الغرفة الأقدم من ساعة (بوقت الخادم) مُسحت مع عمرها وتذكرتها`);
      r.ok(S.getAt('rooms/700002') && ageBoundReal(S, '700002'), `${tag}: الحديثة باقية بتذكرتها`);
      r.ok(S.denied.length === 0, `${tag}: لا رفض من القواعد` + (S.denied[0] ? `: ${JSON.stringify(S.denied[0])}` : ''));
    } finally { S.close(); }
  }
}

// ── 3.6أ: كتابات الحضور بالحزمة الحقيقية فوق القواعد — النبض بوقت الخادم، وأمر محوه يُطبَّق محلياً عند الانقطاع بعد
// إشعار "غير متصل" (فلا يعيد نبضه وهو بلا شبكة)، والغياب مع إيقاف ساعة صاحب الدور، والعودة (محو الغياب + خصم الرصيد +
// استئناف الساعة)، والنتيجة الواحدة ثم توقّف النبض — كلها كما يكتبها firebase.js الحقيقي ولا رفض واحد ──
async function presenceWritesReal() {
  const r = suite('3.6أ: كتابات الحضور (نبض، غياب يوقف الساعة، عودة تخصم الرصيد وتستأنف، نتيجة) بالحزمة الحقيقية فوق القواعد — لا رفض');
  const W = await duoWorld(['A', 'B']);
  const { S, M, devs, room } = W;
  try {
    const code = await M.A.createRoom(CFG, 'أحمد'); await wait(150);
    await M.B.joinRoom(code, 'باسل'); await wait(300);
    const pre = S.denied.length;   // (رفض الانضمام الأول بذاكرة باردة قبلها متوقَّع)
    await M.A.initClock({ 1: 180, 2: 180 }, 1); await wait(200);
    M.A.startMatchLive(); M.B.startMatchLive();
    await wait(600);
    const lv = n => S.getAt(`live/${code}/${n}`);
    r.ok(typeof lv(1)?.t === 'number' && typeof lv(2)?.t === 'number' && Math.abs(lv(1).t - Date.now()) < 3000, `النبضان عند الخادم بوقته (${JSON.stringify([lv(1), lv(2)])})`);
    const c0 = room(code).clock || {};
    r.ok(typeof c0.startedAt === 'number' && c0.budget?.[1] === 90000 && c0.budget?.[2] === 90000, `الساعة: بدء بوقت الخادم ورصيد غياب 90 ثانية لكلٍّ (${JSON.stringify({ s: c0.startedAt, b: c0.budget })})`);
    const applied = []; M.B.onMove((key) => applied.push(key));   // ما يطبّقه باسل من حركات أحمد
    await M.A.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 170, clock: true }); await wait(200);
    // المباراة بدأت قبل 20 ثانية (أول 9 ثوانٍ حضور)
    S.setAt(`rooms/${code}/clock/startedAt`, Date.now() - 20000); S.broadcast(`rooms/${code}/clock/startedAt`);
    await wait(200);
    devs.B.__off();
    await wait(400);
    r.ok(lv(2) == null, 'انقطاع باسل محا نبضه عند الخادم');
    r.ok(M.B._online === false && !(M.B._live || {})[2], `عند باسل: "غير متصل" ونبضه مُحي محلياً (${JSON.stringify({ online: M.B._online })})`);
    const ok1 = await W.until(() => typeof room(code)?.away?.[2] === 'number', 8000);
    const rm1 = JSON.parse(JSON.stringify(room(code) || {}));   // (لقطة — الخادم الوهمي يعيد كائنه الحيّ)
    r.ok(ok1 && typeof rm1.clock?.pausedAt === 'number' && rm1.clock.banks[2] <= 180 && rm1.clock.banks[2] >= 175,
      `أحمد كتب غيابه وأوقف ساعته (الدور له) ببنكه حتى آخر نبض: ${JSON.stringify({ away: rm1.away, p: rm1.clock?.pausedAt, b: rm1.clock?.banks })}`);
    await wait(1500);
    devs.B.__on();
    const ok2 = await W.until(() => { const x = room(code) || {}; return x.away == null && x.clock?.pausedAt == null; }, 9000);
    const rm2 = room(code) || {};
    const used = 90000 - (rm2.clock?.budget?.[2] ?? 90000);
    r.ok(ok2 && used >= 1500 && used <= 24000 && typeof lv(2)?.t === 'number',
      `عاد: الغياب مُحي والساعة استؤنفت وخُصم من رصيده ما غاب (${used} مللي ثانية)، ونبضه عاد (${JSON.stringify({ away: rm2.away, p: rm2.clock?.pausedAt, b: rm2.clock?.budget })})`);
    r.ok(rm2.clock?.turnStartAt > rm1.clock?.pausedAt, `الاستئناف من لحظة العودة (turnStartAt بعد الإيقاف): ${JSON.stringify({ p: rm1.clock?.pausedAt, t: rm2.clock?.turnStartAt })}`);
    r.ok(used >= 9000 - 2500, `العودة الموقوفة دفعت ثواني الاكتشاف التسع (بهامش 2.5 ثانية): ${used}`);
    // المراجعة #19: حركة مُحيت وأُعيدت برقمها نفسه (عبث بالسجل) — الحزمة الحقيقية تطلق child_added ثانية؛ لا تُطبَّق مرتين
    S.setAt(`log/${code}/0000`, null); S.broadcast(`log/${code}/0000`); await wait(200);
    S.setAt(`log/${code}/0000`, { key: 'v_3_3', by: 1, seq: 1 }); S.broadcast(`log/${code}/0000`); await wait(300);
    r.ok(applied.join(',') === 'h_0_0', `حركة أُعيدت برقم طُبّق لا تُطبَّق ثانية (${JSON.stringify(applied)})`);
    const res = await M.A.writeMatchResult({ reason: 'resign', loser: 1, winner: 2 }, { leftBy: 1 });
    await wait(600);
    const rm3 = room(code) || {};
    r.ok(res === true && rm3.result?.reason === 'resign' && rm3.result.by === 1 && typeof rm3.result.at === 'number' && rm3.status === 'finished',
      `النتيجة الواحدة: ${JSON.stringify(rm3.result)} / ${rm3.status}`);
    r.ok(S.getAt(`live/${code}`) == null && M.A._liveCode == null && M.B._liveCode == null, 'بعد النتيجة: النبض توقّف ومُحي عند الجهازين');
    r.ok(await M.B.writeMatchResult({ reason: 'resign', loser: 2, winner: 1 }) === false, 'نتيجة ثانية لا تُكتب');
    const denied = S.denied.slice(pre).filter(d => !(d.a === 'm' && d.uid === 'uB'));   // (النتيجة الثانية المرفوضة عمداً)
    r.ok(denied.length === 0, 'لا رفض' + (denied[0] ? `: ${JSON.stringify(denied[0])}` : ''));
  } finally { for (const d of Object.values(devs)) { try { d.__off(); } catch {} } S.close(); }
}

// ── 3.6أ (المراجعة #15): نبضي يُرفض وأنا متصل (مقعدي لم يعد لي) — الحزمة تكتبه محلياً ثم تتراجع فيراه مستمعي ممحواً؛
// كان يعيده فوراً بلا نهاية (كتابة كل رحلة). الآن: مرة في الثانية على الأكثر، وتتوقف بعد 5 رفضات متتالية ──
async function beatDeniedNoLoop() {
  const r = suite('3.6أ: نبضٌ يُرفض وأنا متصل لا يدور بلا نهاية (إعادة مرة في الثانية، وتتوقف بعد 5 رفضات)');
  const W = await duoWorld(['A', 'B']);
  const { S, M, devs } = W;
  try {
    const code = await M.A.createRoom(CFG, 'أحمد'); await wait(150);
    await M.B.joinRoom(code, 'باسل'); await wait(300);
    await M.A.initClock({ 1: 180, 2: 180 }, 1); await wait(200);
    M.A.startMatchLive(); M.B.startMatchLive();
    await wait(600);
    // نبض باسل يُرفض من الآن (قاعدة النبض بلا مقعده — كما لو لم يعد له) وصفحته لا تعلم، ونمحو نبضه القائم فيراه مستمعه ممحواً
    const R2 = JSON.parse(JSON.stringify(S.rules));
    const lw = R2.rules.live.$code.$seat;
    lw['.write'] = `auth.uid !== 'uB' && (${lw['.write']})`;
    S.rules = R2;
    const d0 = S.denied.length;
    S.setAt(`live/${code}/2`, null); S.broadcast(`live/${code}/2`);
    await wait(4000);
    const tries = S.denied.slice(d0).filter(d => d.uid === 'uB' && String(d.p).includes(`/live/${code}/2`)).length;
    r.ok(tries >= 1 && tries <= 8, `محاولات النبض المرفوضة في 4 ثوانٍ: ${tries} (المطلوب 1–8)`);
  } finally { for (const d of Object.values(devs)) { try { d.__off(); } catch {} } S.close(); }
}

// ── 3.6أ (إعادة المراجعة R1 وN3): الحزمة الحقيقية تعرض الكتابة محلياً قبل ردّ الخادم — فنتيجةٌ أكتبها ويرفضها الخادم
// (عاد الغائب ينبض، أو سبقتها نتيجة غيري) كانت تصل مستمعي كأنها حُسمت: "فزت" ويتوقف نبضي والمباراة عند الخادم جارية.
// الآن: نتيجتي لا يُعمل بها قبل قبولها، ورُفضت = ما عند الخادم فعلاً ──
async function ownResultUnconfirmed() {
  const r = suite('3.6أ: نتيجتي قبل أن يقبلها الخادم لا يُعمل بها (الحزمة تعرضها محلياً) — رُفضت: لا "فزت" ونبضي مستمر؛ وحركتي الأخيرة المرفوضة لإعلانٍ سبقها = خسارتي');
  // (أ) أعلن غياب خصمه وقد عاد ينبض (نبضه وصل الخادم ولم يصله): رُفض الإعلان — لا نتيجة عنده ولا "خرج الخصم" من مستمع
  // الغرفة (إعادة المراجعة R1b)، ونبضه مستمر. بالمنشئ والمنضمّ (مستمعا غرفة مختلفان)
  for (const writer of ['A', 'B']) {
    const W = await duoWorld(['A', 'B']);
    const { S, M, devs } = W;
    try {
      const code = await M.A.createRoom(CFG, 'أحمد'); await wait(150);
      await M.B.joinRoom(code, 'باسل'); await wait(300);
      await M.A.initClock({ 1: 180, 2: 180 }, 1); await wait(200);
      const X = M[writer], V = writer === 'A' ? M.B : M.A, vSeat = writer === 'A' ? 2 : 1, me = 3 - vSeat;
      V._beat = () => {};
      M.A.startMatchLive(); M.B.startMatchLive(); await wait(500);
      const now = Date.now();
      S.setAt(`rooms/${code}/clock/startedAt`, now - 90000); S.broadcast(`rooms/${code}/clock/startedAt`);
      S.setAt(`rooms/${code}/away/${vSeat}`, now - 31000); S.setAt(`live/${code}/${vSeat}`, null);
      if (vSeat === 1) S.setAt(`rooms/${code}/clock/pausedAt`, now - 31000);   // (الدور لأحمد الغائب: ساعته موقوفة)
      S.broadcast(`rooms/${code}/away/${vSeat}`); S.broadcast(`live/${code}/${vSeat}`); S.broadcast(`rooms/${code}/clock/pausedAt`);
      await wait(400);
      const seen = [];
      X.onMatchResult((res) => seen.push('result:' + res.reason));
      X.onOpponentLeft((room) => seen.push('left:' + room.status + '/' + (room.result && room.result.reason)));
      X._absTimer && clearInterval(X._absTimer);
      S.setAt(`live/${code}/${vSeat}`, { t: Date.now(), s: 'b' });          // عاد: نبضه عند الخادم ولم يصل الكاتب بعد
      const ok = await X.writeMatchResult({ reason: 'absence', loser: vSeat, winner: me });   // (3.6ب: بلا "أعلن الآن" — نتيجة الغياب)
      await wait(1500);
      r.ok(ok === false && S.getAt(`rooms/${code}/result`) == null && S.getAt(`rooms/${code}/status`) === 'playing', `(أ) ${writer}: نتيجة الغياب رُفضت (عاد ينبض) والمباراة جارية (${ok})`);
      r.ok(seen.length === 0 && X._matchResult == null && X._liveCode === code && typeof S.getAt(`live/${code}/${me}`)?.t === 'number',
        `(أ) ${writer}: لا "فزت" ولا "خرج الخصم" عنده ونبضه مستمر (${JSON.stringify({ seen, mr: X._matchResult && X._matchResult.reason, live: X._liveCode === code })})`);
    } finally { for (const d of Object.values(devs)) { try { d.__off(); } catch {} } S.close(); }
  }
  // (ب) حركة أحمد الأخيرة وإعلان باسل غيابه بلحظة (0 و3 و8 مللي ثانية بينهما): الإعلان سبق ← أحمد يرى خسارته لا نهاية طبيعية
  for (const gap of [0, 3, 8]) {
    const W = await duoWorld(['A', 'B']);
    const { S, M, devs } = W;
    try {
      const code = await M.A.createRoom(CFG, 'أحمد'); await wait(150);
      await M.B.joinRoom(code, 'باسل'); await wait(300);
      await M.A.initClock({ 1: 180, 2: 180 }, 1); await wait(200);
      M.A._beat = () => {};
      M.A.startMatchLive(); M.B.startMatchLive(); await wait(500);
      const now = Date.now();
      S.setAt(`rooms/${code}/clock/startedAt`, now - 60000); S.broadcast(`rooms/${code}/clock/startedAt`);
      // (3.6ب — قرار 3: بلا "أعلن الآن"؛ نتيجة الغياب بعد المهلة كاملة — علامته قبل 31 ثانية)
      S.setAt(`rooms/${code}/away/1`, now - 31000); S.setAt(`rooms/${code}/clock/pausedAt`, now - 31000); S.setAt(`live/${code}/1`, null);
      S.broadcast(`rooms/${code}/away/1`); S.broadcast(`rooms/${code}/clock/pausedAt`); S.broadcast(`live/${code}/1`);
      await wait(400);
      M.A.onMatchResult((res) => { M.A.onMatchResult(null); M.A.onAwayChange(null); });   // كـhandleDuoResult ← stopDuoLive
      let finalDenied = null; M.A.onFinalDenied((res) => { finalDenied = res.reason; });
      let natural = 0, settled = null;
      M.B.writeMatchResult({ reason: 'absence', loser: 1, winner: 2 });
      if (gap) await wait(gap);
      const push = M.A.pushTurn({ key: '__final__', nextTurn: 1, final: { scores: { 1: 5, 2: 4 } } });
      await M.A.settleFinal(push, () => { natural++; }).then(v => { settled = v; });
      const res = S.getAt(`rooms/${code}/result`) || {};
      if (res.reason === 'absence') r.ok(settled === 'result' && natural === 0 && finalDenied === 'absence', `(ب) ${gap}ms: نتيجة الغياب سبقت وأحمد يرى خسارته (${JSON.stringify({ settled, natural, finalDenied })})`);
      else r.ok(res.reason === 'natural' && settled === 'natural' && natural === 1, `(ب) ${gap}ms: الحركة سبقت فالنهاية طبيعية (${JSON.stringify({ server: res.reason, settled, natural })})`);
    } finally { for (const d of Object.values(devs)) { try { d.__off(); } catch {} } S.close(); }
  }
}

// ── 3.6ب (3.9): صفحة ثانية بالحساب نفسه تأخذ الجلسة وسط مباراة — بالحزمة الحقيقية فوق القواعد: القديمة تلغي أمر محو النبض
// قبل أن تقطع اتصالها (فلا يمحو الخادم نبض المقعد الذي تكمله الجديدة)، وكتابتها بمعرّفها القديم تُرفض، والجديدة تعود للمباراة
// وتنبض وتلعب؛ وصفحة متوقفة في لوبي تغادره (لا مقعد شبح) ──
async function sessionTakeoverReal() {
  const r = suite('3.6ب (3.9): صفحة ثانية بالحساب نفسه تأخذ الجلسة — القديمة تلغي أمر محو النبض ثم تقطع اتصالها، وكتابتها القديمة تُرفض، والجديدة تعود وتلعب؛ ولوبي القديمة يُغادَر');
  const S = new FakeRTDB(); const port = await S.listen();
  const devs = {};
  try {
    devs.A = await import(pathToFileURL(gen('A', port)).href);
    devs.B = await import(pathToFileURL(gen('B', port)).href);
    devs.A2 = await import(pathToFileURL(gen('A2', port, { uid: 'uA' })).href);
    const A = devs.A.onlineManager, B = devs.B.onlineManager, A2 = devs.A2.onlineManager;
    const until = async (pred, ms = 3000) => { for (let i = 0; i < ms; i += 5) { if (pred()) return true; await wait(5); } return false; };
    const code = await A.createRoom(CFG, 'أحمد'); await wait(150);
    await B.joinRoom(code, 'باسل'); await wait(300);
    const pre = S.denied.length;
    await A.initClock({ 1: 180, 2: 180 }, 1); await wait(200);
    A._gameStarted = true;   // (الواجهة: بدأت المباراة عند المنشئ)
    A.startMatchLive(); B.startMatchLive(); await wait(600);
    const sA = devs.A.pageSession();
    r.ok(S.getAt('users/uA/session/id') === sA && S.getAt(`live/${code}/1`)?.s === sA, 'الصفحة الأولى أخذت الجلسة عند الإنشاء ونبضها بمعرّفها');
    await A.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 170, clock: true }); await wait(200);
    r.ok(S.getAt(`log/${code}/0000`)?.s === sA, 'حركتها بمعرّفها قُبلت');
    let lost = null; A.onSessionLost((why) => { lost = why; });
    // الثانية تأخذ الجلسة (بعد "نعم، انقلها هنا")
    r.ok(await A2.takeSession() === true, 'الثانية أخذت الجلسة');
    const went = await until(() => A.isDormant() && lost === 'lost', 3000);
    await wait(500);
    const openA = [...S.conns].filter(c => c.uid === 'uA' && !c.closed).length;
    r.ok(went && openA === 1, `القديمة توقفت (${lost}) وقطعت اتصالها (اتصالات الحساب المفتوحة: ${openA} — الجديدة وحدها)`);
    r.ok(S.getAt(`live/${code}/1`)?.s === sA, 'الخادم لم يمحُ نبض المقعد عند قطع اتصال القديمة (أمر المحو أُلغي قبله)');
    const info = await A2.rejoinMatch(code);
    r.ok(info.seat === 1 && info.moves.length === 1 && info.moves[0].key === 'h_0_0', `الجديدة عادت لمقعدها والسجل معها (${JSON.stringify({ seat: info.seat, n: info.moves.length })})`);
    A2.startMatchLive(); await wait(600);
    const s2 = devs.A2.pageSession();
    r.ok(S.getAt(`live/${code}/1`)?.s === s2, 'الجديدة تنبض بمعرّفها');
    const applied = []; B.onMove((k) => applied.push(k));
    await B.pushTurn({ key: 'v_0_0', nextTurn: 1, bankLeft: 175, clock: true }); await wait(200);
    await A2.pushTurn({ key: 'h_1_1', nextTurn: 2, bankLeft: 165, clock: true }); await wait(300);
    r.ok(S.getAt(`log/${code}/0002`)?.s === s2 && applied.includes('h_1_1'), 'حركة الجديدة قُبلت ووصلت الخصم');
    // صفحة قديمة "متجمّدة" لم تلحظ: تعود للاتصال وتكتب بمعرّفها القديم — مرفوض
    devs.A.__on(); await wait(300);
    const d0 = S.denied.length;
    let denied = false;
    try { await dbUpdate(dbRef(devs.A.__db), { [`log/${code}/0003`]: { key: 'h_2_2', by: 1, seq: 1, s: sA } }); } catch { denied = true; }
    try { await dbUpdate(dbRef(devs.A.__db), { [`live/${code}/1`]: { t: { '.sv': 'timestamp' }, s: sA } }); } catch { denied = denied && true; }
    await wait(200);
    r.ok(denied && !S.getAt(`log/${code}/0003`) && S.getAt(`live/${code}/1`)?.s === s2 && S.denied.length - d0 >= 2, 'كتابة القديمة بمعرّفها (حركة ونبض) رُفضت');
    devs.A.__off();
    // 2ب (حدّ مقبول): الخصم يُدرج المباراة في الفهرس ونبض مقعدي ما زال بجلسة الصفحة القديمة (انتقلتُ للتوّ) — القواعد ترفض
    // (المقعد يُثبته نبض صاحبه بجلسته الحالية) ويُعاد الإدراج بعد مهلة بنبض الجديدة؛ رفض واحد على مدخل الفهرس متوقَّع هنا
    const watchDenied = S.denied.slice(pre, d0).filter(d => d.uid === 'uB' && String(d.p) === `/watch/${code}`);
    r.ok(watchDenied.length <= 1, `رفض الفهرس في لحظة الانتقال مرة واحدة على الأكثر (${watchDenied.length})`);
    const unexpected = S.denied.slice(pre, d0).filter(d => !(d.uid === 'uA' && String(d.p).includes(`live/${code}/1`)) && !watchDenied.includes(d));
    r.ok(unexpected.length === 0, 'لا رفض غير متوقّع' + (unexpected[0] ? `: ${JSON.stringify(unexpected[0])}` : ''));
  } finally { for (const d of Object.values(devs)) { try { d.__off(); } catch {} } S.close(); }
  // (ب) لوبي جماعي: صفحة أخرى أخذت الحساب — القديمة تغادر مقعدها (لا مقعد شبح ينتظره الباقون)
  {
    const S2 = new FakeRTDB(); const port2 = await S2.listen();
    const d2 = {};
    try {
      d2.A = await import(pathToFileURL(gen('A', port2)).href);
      d2.B = await import(pathToFileURL(gen('B', port2)).href);
      d2.B2 = await import(pathToFileURL(gen('B2', port2, { uid: 'uB' })).href);
      const A = d2.A.onlineManager, B = d2.B.onlineManager, B2 = d2.B2.onlineManager;
      const { code } = await A.createMultiRoom({ rows: 4, cols: 4 }, 'أحمد', 3);
      await B.joinMultiRoom(code, 'باسل'); await wait(300);
      r.ok(!!S2.getAt(`rooms/${code}/players/uB`), '(ب) باسل في اللوبي');
      await B2.takeSession();
      let gone = false; for (let i = 0; i < 600 && !gone; i++) { await wait(5); gone = !S2.getAt(`rooms/${code}/players/uB`); }
      r.ok(gone && B.isDormant() && S2.getAt(`rooms/${code}/players/uA`), '(ب) صفحة باسل القديمة غادرت مقعدها واللوبي باقٍ لأحمد');
    } finally { for (const d of Object.values(d2)) { try { d.__off(); } catch {} } S2.close(); }
  }
}

// ── 2أ (المرحلة 2): كود المباراة في الحضور بالحزمة الحقيقية فوق القواعد المنشورة — يُكتب مع "يشاهد" و"في مباراة"، ويتبدّل
// مع مباراة أخرى بالحالة نفسها، ويمحوه أمر الانقطاع عند الخادم، ويعود مع عودة الاتصال، ويُمحى مع "متصل"؛ والصديق يقرؤه ──
async function presenceCodeReal() {
  const r = suite('2أ: كود المباراة في الحضور (presence.js الحقيقي) — مع "يشاهد"/"في مباراة" فقط، يتبدّل، ويمحوه أمر الانقطاع، ويعود بعد العودة، والصديق يقرؤه — بلا رفض');
  const S = new FakeRTDB(); const port = await S.listen();
  const info = console.info; console.info = () => {};
  const mods = [];
  try {
    const load = async (dev, uid) => { const m = await import(pathToFileURL(genPresence(dev, port, uid)).href); mods.push(m); return m; };
    S.setAt('users/uA/friends/uF', { uid: 'uF', name: 'صديق' });
    const F = await load('cF', 'uF'); F.__setUser({ uid: 'uF' }); F.initPresence();
    const seen = []; F.watchPresence('uA', p => seen.push({ s: p.state, c: p.c ?? null, code: F.presenceCode(p) }));
    const A = await load('cA', 'uA'); A.__setUser({ uid: 'uA' }); A.initPresence();
    await wait(500);
    const P = () => S.getAt('users/uA/presence') || {};
    // ما تثق به بطاقة الصديق: كود مع "في مباراة" أو "يشاهد" فقط، وبطول تقبله القاعدة
    r.ok(F.presenceCode({ state: 'online', c: 'K7Q4M3XP' }) == null && F.presenceCode({ state: 'offline', c: 'K7Q4M3XP' }) == null
      && F.presenceCode({ state: 'watching', c: 'K7Q4M3XP' }) === 'K7Q4M3XP' && F.presenceCode({ state: 'playing', c: 'K7Q4M3XP' }) === 'K7Q4M3XP'
      && F.presenceCode({ state: 'playing', c: 'x'.repeat(17) }) == null && F.presenceCode(null) == null
      && F.presenceCode({ state: 'watching', c: 'a/../b' }) == null && F.presenceCode({ state: 'watching', c: 'k7q4m3xp' }) == null
      && F.presenceCode({ state: 'watching', c: '123456' }) === '123456',
      'presenceCode: كود بقي مع "متصل" أو "غير متصل" (نسخة أقدم) يُوثق به، أو كود أطول من 16 أو بغير صيغة رقم الغرفة (مسار مصنوع)');
    const d0 = S.denied.length;
    A.setMyPresence('watching', 'فحص', 'K7Q4M3XP'); await wait(300);
    r.ok(P().state === 'watching' && P().c === 'K7Q4M3XP', `"يشاهد" مع الكود عند الخادم (${JSON.stringify(P())})`);
    r.ok(seen.at(-1)?.code === 'K7Q4M3XP', `الصديق قرأ الكود (زر "شاهد معه") (${JSON.stringify(seen.at(-1))})`);
    A.setMyPresence('watching', 'فحص', 'ZZZZ2222'); await wait(300);
    r.ok(P().c === 'ZZZZ2222' && seen.at(-1)?.code === 'ZZZZ2222', `مباراة أخرى بالحالة نفسها: الكود تبدّل (${P().c})`);
    // صفحة أخرى (أو نسخة أقدم) كتبت فوقه: كوداً قديماً بالحالة نفسها، ثم "متصل" بحالة أدنى — يصحّحه التصحيح الذاتي
    S.setAt('users/uA/presence/c', 'OLDCODE1'); S.broadcast('users/uA/presence/c');
    await wait(2500);
    r.ok(P().state === 'watching' && P().c === 'ZZZZ2222', `كود قديم كُتب فوقه بالحالة نفسها: صُحّح (${JSON.stringify(P())})`);
    S.setAt('users/uA/presence', { state: 'online', lastSeen: Date.now(), by: 'other999:online' }); S.broadcast('users/uA/presence');
    await wait(6500);   // التصحيح الثاني بعد 5 ثوانٍ (تباعد متزايد — لا عاصفة كتابات)
    r.ok(P().state === 'watching' && P().c === 'ZZZZ2222', `صفحة أخرى بحالة أدنى ("متصل") كتبت فوقه: "يشاهد" أعلى فصُحّح (${JSON.stringify(P())})`);
    A.setMyPresence('playing', 'فحص', 'x'.repeat(17)); await wait(300);
    r.ok(P().state === 'playing' && P().c == null, `كود لا تقبله القاعدة: "في مباراة" بلا كود (لا رفض) (${JSON.stringify(P())})`);
    A.setMyPresence('playing', 'فحص', 'K7Q4M3XP'); await wait(300);
    A.__off(); await wait(400);
    r.ok(P().state === 'offline' && P().c == null, `انقطع: أمر الانقطاع عند الخادم "غير متصل" ومحا الكود (${JSON.stringify(P())})`);
    r.ok(seen.at(-1)?.code == null, 'والصديق لم يعد يرى زر المشاهدة');
    A.__on(); await wait(1200);
    r.ok(P().state === 'playing' && P().c === 'K7Q4M3XP', `عاد: كتب حالته وكوده من جديد (${JSON.stringify(P())})`);
    A.setMyPresence('online', 'فحص'); await wait(300);
    r.ok(P().state === 'online' && P().c == null && seen.at(-1)?.code == null, `"متصل": الكود مُحي (${JSON.stringify(P())})`);
    const denied = S.denied.slice(d0);
    r.ok(denied.length === 0, 'لا رفض' + (denied[0] ? `: ${JSON.stringify(denied[0])}` : ''));
  } finally { console.info = info; for (const m of mods) { try { m.__off(); } catch {} } S.close(); }
}

// ── 3.8أ: سجل المباراة بالحزمة الحقيقية — (أ) خط وصل وضاع ردّه بانقطاع: الحزمة تعيده فيُرفض، فلا يُكتب ثانية برقم جديد؛ (ب) قيدان
// بلحظة واحدة على الرقم نفسه (شراء أداة تأخّر، وخط الخصم): من رُفض قيده يصله قيد غيره بالرقم نفسه (child_changed) — كان يضيع ──
async function matchLogReal() {
  const r = suite('3.8أ: السجل بالحزمة الحقيقية — خط ضاع ردّه يبقى مرة واحدة، وقيدان على رقم واحد لا يضيع أحدهما عند الآخر، والسجل لا يُمحى');
  const W = await duoWorld(['A', 'B']);
  const { S, M, devs, room } = W;
  try {
    const code = await M.A.createRoom(CFG, 'أحمد'); await wait(150);
    await M.B.joinRoom(code, 'باسل'); await wait(300);
    M.A._gameStarted = true;
    await M.A.initClock({ 1: 180, 2: 180 }, 1); await wait(150);
    const gotA = [], gotB = []; M.A.onMove((k) => gotA.push(k)); M.B.onMove((k) => gotB.push(k)); M.A.onTool((by, pw) => gotA.push(pw)); M.B.onTool((by, pw) => gotB.push(pw));
    const nums = () => Object.keys(S.getAt(`log/${code}`) || {}).filter(k => /^\d{4}$/.test(k));
    // (أ) الردّ لا يصل، ثم انقطاع وعودة
    const isLog = (m) => m.d && m.d.a === 'm' && Object.keys((m.d.b && m.d.b.d) || {}).some(k => k.startsWith(`log/${code}/0`));
    let lost = 0; S.replyDelayFor = (m) => (isLog(m) && !lost++ ? 60000 : null);
    let done = null; M.A.pushTurn({ key: 'h_0_0', nextTurn: 2, bankLeft: 170, clock: true }).then(v => { done = v; });
    await wait(300);
    r.ok(nums().length === 1 && done === null, `وصل القاعدة والردّ معلّق (${nums()}، ${done})`);
    devs.A.__off(); await wait(300); S.replyDelayFor = null; devs.A.__on();
    await W.until(() => done !== null, 9000); await wait(300);
    r.ok(done === true && nums().join() === '0000' && gotB.join() === 'h_0_0' && M.A._moveN === 1, `أُعيد فرُفض ولم يُكتب ثانية: ${JSON.stringify({ done, n: nums(), gotB, next: M.A._moveN })}`);
    // (ب) أحمد يشتري أداة وباسل يلعب بلحظة واحدة: كتابة أحمد تتأخر في الطريق
    S.delayFor = (m, conn) => (isLog(m) && conn.uid === 'uA' ? 400 : null);
    const p1 = M.A.logPower('+time_reduce'), p2 = M.B.pushTurn({ key: 'v_0_0', nextTurn: 1, bankLeft: 171, clock: true });
    const both = await Promise.all([p1, p2]); S.delayFor = null; await wait(500);
    const lg = S.getAt(`log/${code}`) || {};
    r.ok(both.join() === 'true,true' && lg['0001']?.key === 'v_0_0' && lg['0002']?.pw === '+time_reduce' && nums().length === 3, `القيدان في السجل (${JSON.stringify(Object.fromEntries(Object.entries(lg).map(([k, m]) => [k, m.pw || m.key])))})`);
    r.ok(gotA.join() === 'v_0_0' && gotB.join() === 'h_0_0,+time_reduce', `خط باسل وصل أحمد ولو سبقه إلى الرقم (${gotA} | ${gotB})`);
    // خطٌّ معروض محلياً رُفض نهائياً: يُبلَّغ به مع السجل كما هو، ورقمه يبقى التالي (لا فراغ يوقف قيودي عند الباقين)
    const lostL = []; M.A.onLineLost((m, log) => lostL.push([m.key.length, log.map(x => x.pw || x.key).join()]));
    const bad = await M.A.pushTurn({ key: 'x'.repeat(17), nextTurn: 2 }); await wait(200);
    r.ok(bad === false && JSON.stringify(lostL) === JSON.stringify([[17, 'h_0_0,v_0_0,+time_reduce']]) && M.A._moveN === 3, `رفض نهائي (${JSON.stringify({ bad, lostL, n: M.A._moveN })})`);
    await M.A.pushTurn({ key: 'h_0_1', nextTurn: 2, bankLeft: 160, clock: true }); await wait(300);
    r.ok(nums().join() === '0000,0001,0002,0003' && gotB[gotB.length - 1] === 'h_0_1', `الخط التالي بلا فراغ (${nums()} | ${gotB})`);
    // (ج) محو قيد أو تعديله من لاعب في المباراة
    const d0 = S.denied.length, { update: up, ref: rf } = await import('firebase/database');
    let ok = 0; for (const w of [{ [`log/${code}/0000`]: null }, { [`log/${code}`]: null }, { [`log/${code}/0000/key`]: 'x' }]) { try { await up(rf(devs.B.__db), w); ok++; } catch {} }
    r.ok(ok === 0 && nums().length === 4 && S.denied.length - d0 === 3, `محو السجل أو تعديله مرفوض (${ok})`);
  } finally { for (const d of Object.values(devs)) { try { d.__off(); } catch {} } S.close(); }
}

const all = [offlineExitThenReconnect, blipDuringWithdraw, onlineExit, creatorStamp, timeoutDuringBlip,
  secondExitClick, dropBeforeStartAcks, quietLeaveDuringDrop, spectatorLeaveDuringDrop,
  duoTwoJoiners, duoHostCancelAlone, duoCancelAfterJoin, duoCancelJoinSimultaneous, duoCancelOffline,
  duoCodeTwoJoiners, duoHostGoneAtJoin,
  duoCancelThenClose, duoJoinAckLost, duoCodeJoinAckLost, duoCreateBlip, duoAbortRetried, duoCancelDuringReopen,
  duoHostBlipRestores, duoRestoreKeepsGuestOut, duoEvictedGuestOp, duoOrphanNodeRestores, duoCancelStrayFinished,
  inviteConditionalRemovals, registrationProfile, friendsRealRules, presenceHealsReal, mixedVersions, twoTabAccept,
  chatRealRules, chatLastReadReal, roomCodeCollisionReal, lobbyRacesReal, friendsCodeFirstReal, friendsClockSkewReal, gameplayWritesReal, matchLogReal, presenceWritesReal, beatDeniedNoLoop, ownResultUnconfirmed, sessionTakeoverReal, numbersRealC4, profileSyncRaceReal, dailyLostAckReal, friendLostAckReal, roomIndexReal, roomCleanSkewReal, presenceCodeReal, liveIndexReal];
// ONLY=اسم1,اسم2 npm test — تشغيل فحوص بعينها (للتطوير وفحص الطفرات)
const pick = process.env.ONLY ? all.filter(f => process.env.ONLY.split(',').includes(f.name)) : all;
console.log('\n🔬 firebase.js بحزمة Firebase الحقيقية');
for (const f of pick) {
  try { await f(); }
  catch (e) { const r = suite(f.name); r.ok(false, 'استثناء: ' + (e && (e.stack || e))); }
  const r = results[results.length - 1];
  console.log(`${r.fail ? '❌' : '✅'} ${r.name} — ${r.pass}/${r.pass + r.fail}`);
  r.notes.forEach(n => console.log('     ❌ ' + n));
}
const failed = results.filter(r => r.fail).length;
console.log(failed ? `❌ فشل ${failed} فحص` : '✅ كل فحوص الحزمة الحقيقية نجحت');
process.exit(failed ? 1 : 0);
