// سيناريوهات تحضير قفل الغرف (3.3ب-1): الكود الحقيقي (firebase.js + onlineGame.js) فوق قواعد الأمان
// كل دالة ترجع { pass, fail, notes[] } — لا تطبع إلا عند verbose
import vm from 'node:vm';
import { World, clock, RULES, isRoomCodeShape } from './harness.mjs';
import { memberOnlyRooms } from '../shared/roomsOverlay.mjs';

const waitFor = async (w, cond, ms = 40000) => { for (let t = 0; t < ms && !cond(); t += 100) await w.run(100); return cond(); };
function suite(title) {
  const r = { title, pass: 0, fail: 0, known: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } if (r.verbose) console.log((cond ? '  ✅ ' : '  ❌ ') + msg); };
  return r;
}
const noErr = (r, w) => r.ok(w.errors.length === 0, 'بلا أخطاء JS' + (w.errors[0] ? ': ' + w.errors[0].slice(0, 150) : ''));
const crownOf = c => c.lobbyList().find(p => p.host)?.num;
const roomDenials = w => w.server.denied.filter(d => String(d.path).startsWith('rooms'));

// قواعد "اللاعبون وحدهم يكتبون في غرفتهم" (تقريب لما ستفرضه 3.3ب-2 — tests/shared/roomsOverlay.mjs)
const memberOnly = () => memberOnlyRooms(RULES);

// ── 1) المنشئ يغادر لوبي الغرفة بالكود: إزالته ونقل التاج بكتابة واحدة وهو ما زال لاعباً فيها ──
export async function lobbyLeaveUnderMemberRules(verbose = false) {
  const r = suite('3.3ب-1: المنشئ يغادر اللوبي الجماعي — إزالته والعدّاد والتاج بكتابة واحدة يقبلها "اللاعبون وحدهم يكتبون"'); r.verbose = verbose;
  const w = new World(); w.quiet = true; w.startSampler(100);
  w.server.rules = memberOnly();
  const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
  A.createCodeRoom(4); await w.run(400);
  const code = A.codeShown();
  r.ok(isRoomCodeShape(code), `أُنشئت الغرفة (${code})`);
  B.joinCode(code); await w.run(600); C.joinCode(code); await w.run(800);
  A.leaveCode(); await w.run(1500);
  const room = w.server.getAt('rooms/' + code) || {};
  r.ok(roomDenials(w).length === 0, `رُفضت كتابة على الغرفة: ${JSON.stringify(roomDenials(w).map(d => [d.who, d.op, d.path]))}`);
  r.ok(!(room.players || {})[A.uid] && Object.keys(room.players || {}).length === 2, `المغادر خرج من القائمة (${Object.keys(room.players || {})})`);
  r.ok(room.hostNum === 2 && room.playerCount === 2, `التاج والعدّاد على الخادم: hostNum=${room.hostNum} playerCount=${room.playerCount} (المطلوب 2 و2)`);
  r.ok(crownOf(B) === 2 && crownOf(C) === 2 && B.startBtnVisible() && !C.startBtnVisible(), `التاج لباسل عند الاثنين وزر البدء عنده وحده (${crownOf(B)}/${crownOf(C)})`);
  B.startCode();
  r.ok(await waitFor(w, () => B.matches.length && C.matches.length, 8000), 'الوريث بدأ المباراة');
  // آخر من في اللوبي يغادر: الغرفة تُحذف (حذف لوبي فارغ)
  const D = await w.client('داني'), E = await w.client('إياد');
  D.createCodeRoom(3); await w.run(400);
  const code2 = D.codeShown();
  E.joinCode(code2); await w.run(800);
  E.leaveCode(); await w.run(1500);
  const r2 = w.server.getAt('rooms/' + code2) || {};
  r.ok(Object.keys(r2.players || {}).length === 1 && r2.hostNum === 1 && r2.playerCount === 1, `منضمّ غادر: بقي المنشئ وحده (${JSON.stringify({ n: Object.keys(r2.players || {}).length, h: r2.hostNum, c: r2.playerCount })})`);
  D.leaveCode(); await w.run(1500);
  r.ok(w.server.getAt('rooms/' + code2) == null, 'آخر من في اللوبي غادر: الغرفة حُذفت');
  // آخر اثنين يغادران بنفس اللحظة (كلٌّ يرى الآخر في قائمته): لا تبقى عقدة لوبي فارغة
  const F = await w.client('فادي'), G = await w.client('غسان');
  F.createCodeRoom(3); await w.run(400);
  const code3 = F.codeShown();
  G.joinCode(code3); await w.run(800);
  F.leaveCode(); await w.run(10); G.leaveCode(); await w.run(2000);
  r.ok(w.server.getAt('rooms/' + code3) == null, `آخر اثنين غادرا معاً: الغرفة حُذفت (${JSON.stringify(w.server.getAt('rooms/' + code3))?.slice(0, 80)})`);
  r.ok(roomDenials(w).length === 0, `رفض على الغرف: ${JSON.stringify(roomDenials(w).map(d => [d.who, d.op, d.path]))}`);
  noErr(r, w);
  w.dispose(); return r;
}

// رقم الغرفة التالي عند لاعب = الرقم المطلوب (مرة واحدة)، ثم عشوائي كالعادة
// 3.3ج-6: الرقم من crypto.getRandomValues (8 خانات من 31 رمزاً): أول طلب بحجم رقم الغرفة (16 بايت) يُعطى بايتات الرقم المطلوب
function forceNextCode(c, code) {
  const CH = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const idx = JSON.stringify([...code].map(ch => CH.indexOf(ch)));
  vm.runInContext(`(() => { const orig = crypto.getRandomValues; let once = true;
    crypto.getRandomValues = (a) => { if (once && a.length === 16) { once = false; a.fill(0); ${idx}.forEach((v, i) => { a[i] = v; }); return a; } return orig(a); }; })()`, c.ctx);
}
// غرفة قائمة لغيري برقم ستصادفه — وكتابة إنشائها فوقها مرفوضة (كما ستفعل قواعد 3.3ب-2 بغرفة ليست لي).
// الرفض للإنشاء (set، ومنذ 3.3ج-5ب كتابة متعددة المسارات update: الغرفة وعمرها ومدخلها معاً) وحده عمداً: أمر "امسح الغرفة عند الانقطاع" المسلّح قبل الإنشاء يُقبل تسجيله — فإن لم يُلغِه
// الكود بعد الرفض، يمسح إغلاقُ الصفحة غرفةَ الغريب (يُفحص أدناه — مراجعة 3.3ب-1)
function foreignRoom(w, code, owner) {
  const room = { cfg: { rows: 4, cols: 4 }, status: 'playing', p1name: 'غريب', p1uid: owner, p2name: 'آخر', p2uid: 'uid_آخر',
    createdAt: clock.now, move: { key: 'h1', by: 1, seq: 1 } };
  w.server.setAt('rooms/' + code, room);
  w.server.denyIf = (client, writes, op) => (op === 'set' || op === 'update') && client.uid !== owner
    && writes.some(([p]) => { const q = String(p).replace(/^\/+/, ''); return q === 'rooms/' + code || q.startsWith('rooms/' + code + '/'); });
  return JSON.stringify(room);
}

// ── 2) رقم غرفة صادف غرفة قائمة لغيري: لا كتابة فوقها، ورقم آخر، والمباراة تكمل ──
export async function roomCodeCollision(verbose = false) {
  const r = suite('3.3ب-1: رقم غرفة جديد صادف غرفة قائمة لغيري — لا يكتب فوقها ويجرّب رقماً آخر (ثنائي بالكود، عشوائي، جماعي)'); r.verbose = verbose;
  const TAKEN = 'TAKEN234';   // 3.3ج-6: بالشكل الجديد
  // (أ) الغرفة الثنائية بالكود
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل');
    const before = foreignRoom(w, TAKEN, 'uid_غريب');
    forceNextCode(A, TAKEN);
    A.createDuoRoom(); await w.run(800);
    const code = A.duoCodeShown();
    r.ok(isRoomCodeShape(code) && code !== TAKEN, `(أ) رقم آخر ظهر للمنشئ (${code})`);
    r.ok(JSON.stringify(w.server.getAt('rooms/' + TAKEN)) === before, '(أ) غرفة الغريب لم تُمسّ');
    r.ok(w.server.denied.some(d => d.injected && (d.op === 'set' || d.op === 'update')), '(أ) محاولة الكتابة فوقها رُفضت فعلاً (السيناريو اختبر شيئاً)');
    B.joinCode(code);
    r.ok(await waitFor(w, () => A.matches.length && B.matches.length, 8000), '(أ) باسل انضم بالرقم الظاهر وبدأت المباراة');
    r.ok(A.matches[0]?.room === code && B.matches[0]?.room === code, `(أ) في الغرفة الجديدة (${A.matches[0]?.room})`);
    A.closeTab(); await w.run(2000);
    r.ok(JSON.stringify(w.server.getAt('rooms/' + TAKEN)) === before, '(أ) إغلاق تبويب المنشئ لم يمسح غرفة الغريب (لا أمر انقطاع عليها)');
    noErr(r, w); w.dispose();
  }
  // (ب) البحث العشوائي الثنائي: لا غرفة تنتظر → ينشئ غرفة عامة
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل');
    const before = foreignRoom(w, TAKEN, 'uid_غريب');
    forceNextCode(A, TAKEN);
    await A.startSearch(2); await w.run(1500);
    r.ok(A.om.roomCode && A.om.roomCode !== TAKEN && w.server.getAt('rooms/' + A.om.roomCode)?.status === 'waiting', `(ب) غرفة عامة برقم آخر تنتظر (${A.om.roomCode})`);
    r.ok(JSON.stringify(w.server.getAt('rooms/' + TAKEN)) === before, '(ب) غرفة الغريب لم تُمسّ');
    await B.startSearch(2);
    r.ok(await waitFor(w, () => A.matches.length && B.matches.length, 8000), '(ب) باسل وجدها وبدأت المباراة');
    A.closeTab(); await w.run(2000);
    r.ok(JSON.stringify(w.server.getAt('rooms/' + TAKEN)) === before, '(ب) إغلاق تبويب المنشئ لم يمسح غرفة الغريب (أمر المسح على رقمها أُلغي)');
    noErr(r, w); w.dispose();
  }
  // (ج) الغرفة الجماعية بالكود
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل');
    const before = foreignRoom(w, TAKEN, 'uid_غريب');
    forceNextCode(A, TAKEN);
    A.createCodeRoom(3); await w.run(800);
    const code = A.codeShown();
    r.ok(isRoomCodeShape(code) && code !== TAKEN, `(ج) رقم آخر ظهر للمنشئ (${code})`);
    r.ok(JSON.stringify(w.server.getAt('rooms/' + TAKEN)) === before, '(ج) غرفة الغريب لم تُمسّ');
    B.joinCode(code); await w.run(1000);
    r.ok(B.lobbyList().length === 2 && crownOf(B) === 1, `(ج) باسل في اللوبي مع المنشئ (${B.lobbyList().map(p => p.num + ':' + p.name)})`);
    noErr(r, w); w.dispose();
  }
  return r;
}

// ── 3) 3.3ج-6: رقم الغرفة 8 خانات — يُعرض مقسوماً، ويُقبل كما يكتبه الناس، والخاطئ يُرفض قبل أي قراءة ──
export async function codeFormatJoin(verbose = false) {
  const r = suite('3.3ج-6: رقم الغرفة 8 خانات — يُعرض مقسوماً (K7Q4-M3XP)، ويُقبل بحروف صغيرة وبشرطة أو فراغات، والخاطئ يُرفض قبل أي قراءة'); r.verbose = verbose;
  const waitFor = async (w, cond, ms = 8000) => { for (let t = 0; t < ms && !cond(); t += 100) await w.run(100); return cond(); };
  const roomReads = (w, who) => (w.server.reads || []).filter(x => x.who === who && String(x.path).startsWith('rooms/'));
  const messy = (c) => ' ' + c.slice(0, 4).toLowerCase() + ' - ' + c.slice(4).toLowerCase() + ' ';
  // (أ) ثنائي بالكود
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل');
    A.createDuoRoom(); await w.run(1200);
    const code = A.om.roomCode, shown = A.duoCodeText();
    r.ok(isRoomCodeShape(code) && shown === code.slice(0, 4) + '-' + code.slice(4), `(أ) الرقم 8 خانات ويُعرض مقسوماً (${shown})`);
    w.server.reads = [];
    for (const bad of ['ABC', 'O0I1L23A', code + 'Z', 'AB/C.D#E', '1234567']) {
      B.joinCode(bad); await w.run(300);
      r.ok(/8 خانات/.test(B.errorText()) && roomReads(w, B.name).length === 0 && B.om.roomCode !== code, `(أ) رقم خاطئ "${bad}": رسالة واضحة ولا قراءة ولا انضمام`);
    }
    B.joinCode(messy(code));
    r.ok(await waitFor(w, () => A.matches.length && B.matches.length), '(أ) انضمّ بحروف صغيرة وبشرطة وفراغات، وبدأت المباراة');
    noErr(r, w); w.dispose();
  }
  // (ب) جماعي بالكود
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل');
    A.createCodeRoom(3); await w.run(1200);
    const code = A.om.roomCode, shown = A.codeText();
    r.ok(isRoomCodeShape(code) && shown === code.slice(0, 4) + '-' + code.slice(4), `(ب) لوبي الجماعي برقم 8 خانات مقسوم (${shown})`);
    B.joinCode(messy(code)); await w.run(1500);
    r.ok(B.om.roomCode === code && B.codeText() === shown, `(ب) انضمّ للوبي بالرقم كما يكتبه الناس، ويرى الرقم نفسه مقسوماً (${B.codeText()})`);
    noErr(r, w); w.dispose();
  }
  // (ج) المشاهدة بالكود: الرقم الخاطئ يُرفض قبل أي قراءة، والصحيح بحروف صغيرة يكفي
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل'), C = await w.client('كريم');
    A.createDuoRoom(); await w.run(1200);
    const code = A.om.roomCode;
    B.joinCode(code);
    await waitFor(w, () => A.matches.length && B.matches.length);
    w.server.reads = [];
    C.el('room-code-input').value = 'O0I1L23A'; C.el('spectate-btn').click(); await w.run(300);
    r.ok(/8 خانات/.test(C.errorText()) && roomReads(w, C.name).length === 0, '(ج) مشاهدة برقم خاطئ: رسالة واضحة ولا قراءة');
    C.el('room-code-input').value = messy(code); C.el('spectate-btn').click(); await w.run(1500);
    r.ok(roomReads(w, C.name).some(x => x.path === 'rooms/' + code) && C.om.isSpectator === true && C.om.roomCode === code,
      '(ج) المشاهدة بالرقم بحروف صغيرة وشرطة دخلت المباراة');
    noErr(r, w); w.dispose();
  }
  // (د) (مراجعة ج-6) دعوة برقم بشكل غير صالح (يكتبه الصديق) لا تُعرض ولا تُقرأ غرفتها
  {
    const w = new World(); w.quiet = true; w.startSampler(100);
    const A = await w.client('أحمد'), B = await w.client('باسل');
    await w.run(500);
    w.server.reads = [];
    w.server.setAt('invites/' + B.uid, { fromUid: A.uid, fromName: 'أحمد', roomCode: 'AB/CD', cfg: { rows: 4, cols: 4 }, sentAt: clock.now });
    w.server.notify(); await w.run(2000);
    const listening = [...(w.server.valueL || [])].some(L => L && String(L.path || '').startsWith('rooms/AB'));
    r.ok(B.hidden('invite-notification') && !listening && !(w.server.reads || []).some(x => x.who === B.name && String(x.path).startsWith('rooms/')),
      '(د) دعوة برقم مصطنع: لا تُعرض ولا يُستمع لغرفتها ولا تُقرأ');
    r.ok(w.server.getAt('invites/' + B.uid) === null, '(د) ويمحوها المستلم كبقايا تالفة (كما الدعوة بلا رقم)');
    noErr(r, w); w.dispose();
  }
  return r;
}

// ── 4) 3.3ج-6 (مراجعة L3): الغرفة الخاصة لا تنتظر فوق 55 دقيقة ولا تُعاد بعدها — بعد الساعة يُقرأ رقمها من الأعمار ──
export async function codeHostExpiry(verbose = false) {
  const r = suite('3.3ج-6: انتظار الغرفة الخاصة حدّه 55 دقيقة — تُلغى مع عمرها وتذكرتها ويُبلَّغ صاحبها، ولا تُعاد بعدها'); r.verbose = verbose;
  const MIN = 60 * 1000;
  // (أ) المؤقّت: بعد 55 دقيقة تُلغى الغرفة وعمرها وتذكرتها، والشاشة ترجع برسالة
  {
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد');
    A.createDuoRoom(); await w.run(1200);
    const code = A.om.roomCode, k = w.server.getAt(`roomAge/${code}/k`);
    await w.run(50 * MIN);
    r.ok(w.server.getAt('rooms/' + code) !== null && A.om.roomCode === code, '(أ) بعد 50 دقيقة ما زالت تنتظر');
    await w.run(6 * MIN);
    r.ok(w.server.getAt('rooms/' + code) === null && w.server.getAt('roomAge/' + code) === null
      && w.server.getAt('ageList/' + k) === null && w.server.getAt('ageCode/' + k) === null,
      '(أ) بعد 55 دقيقة: الغرفة وعمرها وتذكرتها مُحيت');
    r.ok(!A.hidden('online-step-name') && /انتهت مدة انتظار الغرفة/.test(A.errorText()), `(أ) رجع لشاشة الاسم برسالة واضحة (${A.errorText()})`);
    noErr(r, w); w.dispose();
  }
  // (ب) لا إعادة بعد المدة: صفحة جُمّد مؤقّتها (تبويب في الخلفية) ومسح المنظّف غرفتها بعد الساعة — لا تعود (رقمها معروف)
  {
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد');
    A.createDuoRoom(); await w.run(1200);
    const code = A.om.roomCode;
    clock.clearTimeout(A.om._hostTimer);            // مؤقّت الصفحة على ساعة المحاكي
    await w.run(61 * MIN);
    r.ok(w.server.getAt('rooms/' + code) !== null && A.om.roomCode === code, '(ب) المؤقّت مجمَّد: ما زالت تنتظر بعد الساعة');
    w.server.setAt('rooms/' + code, null); w.server.notify();   // المنظّف مسحها (عمرها فوق ساعة)
    await w.run(3000);
    r.ok(w.server.getAt('rooms/' + code) === null, '(ب) لم تُعَد بعد المدة (كانت ستُعاد "حديثة" برقم معروف)');
    r.ok(!A.hidden('online-step-name') && /انتهت مدة انتظار الغرفة/.test(A.errorText()), '(ب) وصاحبها أُبلغ ورجع لشاشة الاسم');
    noErr(r, w); w.dispose();
  }
  // (ج) قبل المدة تبقى الإعادة كما هي (انقطاع لحظي بعد 10 دقائق)
  {
    const w = new World(); w.quiet = true;
    const A = await w.client('أحمد');
    A.createDuoRoom(); await w.run(1200);
    const code = A.om.roomCode;
    await w.run(10 * MIN);
    w.server.setAt('rooms/' + code, null); w.server.notify();
    await w.run(3000);
    r.ok(w.server.getAt(`rooms/${code}/status`) === 'waiting' && A.om.roomCode === code, '(ج) قبل المدة: الغرفة المختفية تُعاد كما كانت');
    noErr(r, w); w.dispose();
  }
  return r;
}

