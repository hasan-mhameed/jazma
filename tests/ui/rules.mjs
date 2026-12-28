// قواعد الأمان نفسها التي تُنشر (database.rules.json) — ما تسمح به وما ترفضه (v36.1 — الخطوة 1.13)
// كل سطر سلوكٌ مقصود: أي تعديل على القواعد يكسر سطراً هنا قبل أن يصل الإنتاج.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PROJECT } from './harness.mjs';
import { checkWrite, canRead } from '../shared/rulesEngine.mjs';

const load = p => JSON.parse(fs.readFileSync(p, 'utf8'));
// 3.6ب: نسخة البروتوكول 37، وجلسة كل لاعب (users/<uid>/session) — النبض والحركة يحملان معرّفها
const PV = 37;
const SID = { A: 'sessA0001', B: 'sessB0001', C: 'sessC0001', V: 'sessV0001' };
const sessOf = (uid, t = 1) => ({ id: SID[uid], t });
export const RULES_FILE = path.join(PROJECT, 'database.rules.json');

function checker(title) {
  const r = { title, pass: 0, fail: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } };
  return r;
}

export function rulesMatrix() {
  const r = checker('قواعد الأمان المنشورة: كل واحد يكتب في ملفه، وفي ملف غيره ما يخصّه فقط (1.13)');
  let NEW, OLD;
  try { NEW = load(RULES_FILE); } catch (e) { r.ok(false, 'database.rules.json غير موجود أو ليس JSON سليماً: ' + e.message); return r; }
  OLD = load(new URL('../shared/rules_prod_2026-10-19.json', import.meta.url));
  const base = { users: {
    A: { name: 'أ', friends: { B: { uid: 'B', name: 'ب' } }, session: sessOf('A') },
    B: { name: 'ب', friends: { A: { uid: 'A', name: 'أ' } }, session: sessOf('B') },
    V: { name: 'ضحية', session: sessOf('V') },
  } };
  const W = (rules, uid, writes, root = base) => checkWrite(rules, writes, { uid, root }).ok;
  // 3.3ج-2: الطلب ودليله بوقت الخادم (SV = serverTimestamp كما يكتبه الكود)، والدليل يصلح 30 يوماً
  const SV = { '.sv': 'timestamp' };
  const REQ = (extra = {}) => ({ name: 'أ', sentAt: SV, ...extra });
  const withToken = JSON.parse(JSON.stringify(base)); withToken.users.B.sentRequests = { A: Date.now() - 60_000 };
  // ملفي
  r.ok(W(NEW, 'A', [['users/A/xp', 5]]), 'لا أكتب في ملفي');
  r.ok(!W(NEW, 'A', [['users/B/xp', 5]]), 'أكتب في ملف غيري');
  r.ok(!W(NEW, 'A', [['users/B', { name: 'x' }]]), 'أستبدل ملف غيري كاملاً');
  // طلب الصداقة
  r.ok(W(NEW, 'A', [['users/B/friendRequests/A', REQ()], ['users/A/sentRequests/B', SV]]), 'طلب صداقة (الصندوق + دليلي) مرفوض');
  r.ok(!W(NEW, 'A', [['users/B/friendRequests/C', REQ({ name: 'ج' })], ['users/C/sentRequests/B', SV]]), 'أكتب طلباً باسم غيري');
  r.ok(!W(NEW, 'A', [['users/B/sentRequests/A', SV]]), 'أكتب دليل طلب في ملف غيري');
  r.ok(W(NEW, 'A', [['users/B/friendRequests/A', null]]), 'سحب طلب غير موجود (كما يكتبه حذف صديق بلا طلب قائم) رُفض');
  // الطلب لا يُقبل إلا ومعه دليله في ملف مرسله بالكتابة نفسها (نسخة أقدم مفتوحة بعد نشر القواعد كانت تُنشئ طلباً بلا
  // دليل، فيصنع قبولُها بنسختها صداقةً من طرف واحد — مراجعة v36.1)، ولمستخدم موجود فقط (لا عُقد بأي مفتاح)
  r.ok(!W(NEW, 'A', [['users/B/friendRequests/A', REQ()]]), 'طلب بلا دليل (كما تكتبه نسخة أقدم) قُبل');
  r.ok(!W(NEW, 'A', [['users/Z9/friendRequests/A', REQ()], ['users/A/sentRequests/Z9', SV]]), 'طلب لمفتاح لا مستخدم له أنشأ عقدة جديدة');
  const withReqOld = JSON.parse(JSON.stringify(base)); withReqOld.users.B.friendRequests = { A: { name: 'أ', sentAt: 5 } };
  r.ok(!W(NEW, 'A', [['users/B/friendRequests/A/name', 'أ2'], ['users/A/sentRequests/B', SV]], withReqOld), 'تعديل حقل في طلب قائم قُبل (الطلب يُكتب كاملاً بوقته — 3.3ج-2)');
  // كتابة على مستوى الأب أو حقل داخل مدخل غيري
  r.ok(!W(NEW, 'A', [['users/B/friends', { A: { uid: 'A', name: 'أ' } }]], withToken) && !W(NEW, 'A', [['users/B/friendRequests', { A: REQ() }], ['users/A/sentRequests/B', SV]]),
    'كتابة قائمة أصدقاء غيري أو صندوقه كاملاً');
  r.ok(W(NEW, 'A', [['users/B/friends/A/name', 'أ2']], withToken) && !W(NEW, 'A', [['users/B/friends/A/name', 'أ2']]),
    'تعديل حقل مدخلي في قائمة غيري: يتبع الدليل نفسه');
  r.ok(!W(NEW, 'A', [['users/B/friends/V/name', 'x']], withToken), 'تعديل مدخل غيري في قائمة أحد');
  // القبول: إضافة نفسي لقائمة من أرسل لي — بدليله في ملفه فقط
  r.ok(W(NEW, 'A', [['users/A/friends/B', { uid: 'B', name: 'ب' }], ['users/B/friends/A', { uid: 'A', name: 'أ' }], ['users/A/friendRequests/B', null]], withToken),
    'قبول طلب له دليل في ملف مرسله مرفوض');
  r.ok(!W(NEW, 'A', [['users/B/friends/A', { uid: 'A', name: 'أ' }]]), 'أضيف نفسي لقائمة من لم يرسل لي');
  const forged = JSON.parse(JSON.stringify(base)); forged.users.A.friendRequests = { V: { name: 'ضحية' } };
  r.ok(!W(NEW, 'A', [['users/V/friends/A', { uid: 'A', name: 'أ' }]], forged), 'طلب مزوَّر في صندوقي يدخلني قائمة غيري');
  r.ok(!W(NEW, 'A', [['users/B/friends/C', { uid: 'C', name: 'ج' }]], withToken), 'أضيف غيري لقائمة أحد');
  // الدليل لمرة واحدة: المستقبل يحذفه (يستهلكه بالقبول أو الرفض) ولا يكتبه، ولا يمسّه غيره
  r.ok(W(NEW, 'A', [['users/B/sentRequests/A', null]], withToken), 'المستقبل لا يستطيع حذف دليل الطلب إليه (استهلاكه)');
  r.ok(!W(NEW, 'A', [['users/B/sentRequests/A', 2]], withToken) && !W(NEW, 'A', [['users/B/sentRequests/C', null]], withToken),
    'المستقبل يعدّل دليلاً أو يحذف دليلاً ليس له');
  const accept = checkWrite(NEW, [['users/A/friends/B', { uid: 'B', name: 'ب' }], ['users/B/friends/A', { uid: 'A', name: 'أ' }],
    ['users/A/friendRequests/B', null], ['users/B/sentRequests/A', null]], { uid: 'A', root: withToken });
  r.ok(accept.ok && accept.newRoot.users.B.sentRequests == null, 'القبول مع استهلاك الدليل بكتابة واحدة مرفوض');
  const removed = accept.ok ? checkWrite(NEW, [['users/A/friends/B', null], ['users/B/friends/A', null]], { uid: 'A', root: accept.newRoot }) : { ok: false };
  r.ok(removed.ok && !W(NEW, 'A', [['users/B/friends/A', { uid: 'A', name: 'أ' }]], removed.newRoot),
    'بعد القبول ثم الحذف: يعيد نفسه لقائمة المرسل بالدليل القديم (لم يُستهلك)');
  // الحذف: أزيل نفسي من قائمة صديقي، وكل شيء بكتابة واحدة
  r.ok(W(NEW, 'A', [['users/A/friends/B', null], ['users/B/friends/A', null], ['users/B/friendRequests/A', null], ['users/A/sentRequests/B', null]]),
    'الحذف من الطرفين (مع سحب طلبي إليه) مرفوض');
  r.ok(!W(NEW, 'A', [['users/B/friends/V', null]]), 'أحذف غيري من قائمة أحد');
  r.ok(!W(NEW, 'A', [['users/A/friends/B', null], ['users/B/xp', 0]]), 'كتابة متعددة فيها مسار مرفوض تمرّ (يجب أن تُرفض كلها)');
  // بلا دخول: لا شيء
  r.ok(!W(NEW, null, [['users/A/xp', 1]]) && !W(NEW, null, [['rooms/1', { a: 1 }]]) && !canRead(NEW, 'users', { uid: null }), 'زائر بلا دخول يقرأ أو يكتب');
  // ── 3.3أ (الخصوصية): من يقرأ ماذا ──────────────────────────────────
  const R = (rules, uid, p, root = base) => canRead(rules, p, { uid, root });
  // الملف العام profiles: يقرؤه كل مسجّل، ويكتبه صاحبه فقط
  r.ok(R(NEW, 'A', 'profiles') && R(NEW, 'A', 'profiles/B') && R(NEW, 'B', 'profiles/A'), 'الملف العام profiles لا يقرؤه كل مسجّل');
  r.ok(!R(NEW, null, 'profiles/A') && !R(NEW, null, 'profiles'), 'زائر بلا دخول يقرأ الملفات العامة');
  r.ok(W(NEW, 'A', [['profiles/A', { name: 'أ', xp: 0 }]]) && !W(NEW, 'A', [['profiles/B', { name: 'x' }]]), 'الملف العام: لا يكتبه إلا صاحبه');
  // الملف الكامل users لصاحبه وحده — لا الغير ولا الإيميل ولا الكل دفعة واحدة
  const withEmail = JSON.parse(JSON.stringify(base)); withEmail.users.B.email = 'b@x.com'; withEmail.users.A.email = 'a@x.com';
  r.ok(R(NEW, 'A', 'users/A', withEmail) && R(NEW, 'A', 'users/A/xp') && R(NEW, 'A', 'users/A/email', withEmail), 'لا أقرأ ملفي الكامل');
  r.ok(!R(NEW, 'A', 'users/B', withEmail) && !R(NEW, 'A', 'users/B/xp') && !R(NEW, 'A', 'users/B/email', withEmail), 'أقرأ ملف غيري أو إيميله');
  r.ok(!R(NEW, 'A', 'users'), 'أقرأ كل الملفات دفعة واحدة (users)');
  // الحضور: لأصدقاء صاحبه فقط (ب يحمل أ في قائمته، والضحية لا)، ولصاحبه
  const withPres = JSON.parse(JSON.stringify(base)); withPres.users.B.presence = { state: 'online' }; withPres.users.V.presence = { state: 'online' };
  r.ok(R(NEW, 'A', 'users/B/presence', withPres), 'الصديق لا يقرأ حضور صديقه');
  r.ok(R(NEW, 'B', 'users/B/presence', withPres), 'صاحبه لا يقرأ حضوره');
  r.ok(!R(NEW, 'A', 'users/V/presence', withPres), 'من ليس صديقاً يقرأ الحضور');
  r.ok(!R(NEW, null, 'users/B/presence', withPres), 'زائر بلا دخول يقرأ الحضور');
  // friends/<أنا> وsentRequests/<أنا>: يقرؤها الطرف المعني وحده (هل أنا صديقه؟ ودليل القبول) — لا القائمة/الصندوق كاملاً
  r.ok(R(NEW, 'A', 'users/B/friends/A', withToken), 'لا أقرأ مدخلي في قائمة من يُفترض صداقته');
  r.ok(!R(NEW, 'A', 'users/B/friends/V', withToken), 'أقرأ مدخل غيري في قائمة أحد');
  r.ok(R(NEW, 'A', 'users/B/sentRequests/A', withToken), 'لا أقرأ دليل الطلب الموجَّه إليّ');
  r.ok(!R(NEW, 'A', 'users/B/sentRequests/C', withToken), 'أقرأ دليلاً ليس إليّ');
  r.ok(!R(NEW, 'A', 'users/B/friends', withToken) && !R(NEW, 'A', 'users/B/sentRequests', withToken) && !R(NEW, 'A', 'users/B/friendRequests', withToken),
    'أقرأ قائمة أصدقاء غيري أو صندوق أدلته/طلباته كاملاً');
  // ── 3.3أ-2: الدعوة للأصدقاء + الحدود + إغلاق chatStatus ───────────────
  // ── 3.3ب-2: الغرف — لا يكتب فيها إلا لاعبوها؛ والمشاهد في خانته؛ والغريب: ينشئ، أو ينضم مضيفاً نفسه، أو ينظّف ──
  const T0 = 1_800_000_000_000;
  // 3.6أ (H3): كل غرفة جديدة بنسخة البروتوكول pv 36، والمنضمّ يكتب نسخته بنفسه
  const duoWaiting = { cfg: { rows: 4, cols: 4 }, status: 'waiting', p1name: 'أ', p1uid: 'A', p2name: '', p2uid: '', createdAt: T0, move: { key: '', by: 0, seq: 0 }, pv: PV };
  const duoPlaying = { ...duoWaiting, status: 'playing', p2name: 'ب', p2uid: 'B', public: false };
  const lobby = { cfg: { rows: 4, cols: 4 }, status: 'lobby', multi: true, maxPlayers: 3, hostUid: 'A', players: { A: { name: 'أ', num: 1, active: true } },
    playerCount: 1, turn: 1, move: { key: '', by: 0, seq: 0 }, createdAt: T0, pv: PV };
  // 3.3ج-6: لكل غرفة عمرها (حديث) — القواعد لا تسمح بالانضمام لغرفة بلا عمر أو عمرها فوق ساعة
  const withRooms = (rooms) => { const b = JSON.parse(JSON.stringify(base)); b.rooms = JSON.parse(JSON.stringify(rooms));
    b.roomAge = Object.fromEntries(Object.keys(rooms).map(c => [c, { t: T0, k: 'f' + c }])); return b; };
  const RW = (uid, writes, root, now = T0 + 60_000) => checkWrite(NEW, writes, { uid, root, now }).ok;
  const rooms0 = withRooms({ '111111': duoWaiting, '222222': duoPlaying, '333333': lobby });
  // القراءة (3.3ج-5ب): الغرفة برقمها لكل مسجّل (الانضمام والمشاهدة بالكود والدعوات) — وشجرة الغرف كلها لا أحد
  r.ok(!canRead(NEW, 'rooms', { uid: 'V', root: rooms0 }) && canRead(NEW, 'rooms/222222', { uid: 'V', root: rooms0 }),
    'شجرة الغرف كلها مقروءة (غرفة يملؤها أحدهم يُنزّلها الجميع)، أو الغرفة برقمها غير مقروءة لمسجّل');
  r.ok(!canRead(NEW, 'rooms', { uid: null, root: rooms0 }) && !RW(null, [['rooms/999999', duoWaiting]], rooms0), 'زائر بلا دخول يقرأ أو ينشئ غرفة');
  // الإنشاء: غرفتي أنا فقط (منشئها = أنا، تنتظر، بلا خصم) — لا فوق غرفة قائمة لغيري، ولا باسم غيري
  r.ok(RW('A', [['rooms/444444', duoWaiting]], rooms0) && RW('A', [['rooms/444444', { ...duoWaiting, public: true }]], rooms0), 'إنشاء غرفة ثنائية (بالكود/عامة) مرفوض');
  r.ok(RW('A', [['rooms/444444', lobby]], rooms0), 'إنشاء لوبي جماعي مرفوض');
  r.ok(!RW('V', [['rooms/222222', { ...duoWaiting, p1uid: 'V', p1name: 'ضحية' }]], rooms0) && !RW('V', [['rooms/333333', { ...lobby, hostUid: 'V', players: { V: { name: 'x', num: 1 } } }]], rooms0),
    'إنشاء فوق غرفة قائمة لغيري قُبل (رقم مكرّر يخرب مباراته)');
  r.ok(!RW('V', [['rooms/444444', duoWaiting]], rooms0) && !RW('V', [['rooms/444444', { ...duoWaiting, p1uid: 'V', p2uid: 'B', status: 'playing' }]], rooms0)
    && !RW('V', [['rooms/444444', { ...duoWaiting, p1uid: 'V', p2uid: 'B' }]], rooms0), 'إنشاء غرفة باسم غيري أو بخصم جاهز (ولو "تنتظر") قُبل');
  r.ok(RW('A', [['rooms/444444', null]], rooms0), 'أمر "امسح غرفتي عند الانقطاع" قبل إنشائها (حذف لا شيء) مرفوض — حماية v35.8 تضيع');
  // بقايا بلا صاحب (أمر انقطاع شارد بعد المسح): يُعاد إنشاء الغرفة فوقها، ويحذفها أي أحد
  const withOrphan = withRooms({ '555555': { status: 'finished', dropped2: true } });
  r.ok(RW('A', [['rooms/555555', duoWaiting]], withOrphan) && RW('V', [['rooms/555555', null]], withOrphan), 'عقدة بقايا: لا تُعاد الغرفة فوقها أو لا تُنظَّف');
  // الانضمام الثنائي: أضيف نفسي خصماً لغرفة تنتظر (كما تكتبه المعاملة: الغرفة كاملة)، لا غير
  const join = (uid) => ({ ...duoWaiting, p2name: 'ب', p2uid: uid, p2pv: PV, status: 'playing', public: false });
  r.ok(RW('B', [['rooms/111111', join('B')]], rooms0), 'انضمام ثنائي لغرفة تنتظر مرفوض');
  r.ok(!RW('V', [['rooms/222222', join('V')]], rooms0), 'انضمام لمباراة جارية (لها خصم) قُبل');
  r.ok(!RW('B', [['rooms/111111', join('C')]], rooms0), 'أضفتُ غيري خصماً قُبل');
  r.ok(!RW('B', [['rooms/111111', { ...join('B'), p1uid: 'B' }]], rooms0) && !RW('B', [['rooms/111111', { ...join('B'), cfg: { rows: 7, cols: 7 } }]], rooms0),
    'انضمام يغيّر المنشئ أو حجم اللوحة قُبل');
  r.ok(!RW('V', [['rooms/111111', null]], rooms0) && !RW('V', [['rooms/111111/status', 'finished']], rooms0) && !RW('V', [['rooms/222222/move', { key: 'x', by: 1, seq: 9 }]], rooms0),
    'غريب يحذف غرفة تنتظر أو ينهيها أو يحرّك في مباراة جارية');
  // الانضمام الجماعي: أضيف نفسي للوبي بمقعد ضمن الحد (كما تكتبه المعاملة)، دون تغيير مضيفه أو حدّه
  const ljoin = (uid, num = 2, extra = {}) => ({ ...lobby, players: { ...lobby.players, [uid]: { name: 'ب', num, active: true, pv: PV } }, playerCount: 2, ...extra });
  r.ok(RW('B', [['rooms/333333', ljoin('B')]], rooms0), 'انضمام للوبي جماعي مرفوض');
  r.ok(!RW('B', [['rooms/333333', ljoin('C')]], rooms0), 'أضفتُ غيري للوبي قُبل');
  r.ok(!RW('B', [['rooms/333333', ljoin('B', 2, { hostUid: 'B' })]], rooms0) && !RW('B', [['rooms/333333', ljoin('B', 2, { maxPlayers: 4 })]], rooms0)
    && !RW('B', [['rooms/333333', ljoin('B', 4)]], rooms0), 'انضمام يسرق المضيف أو يرفع الحد أو بمقعد خارجه قُبل');
  r.ok(!RW('B', [['rooms/333333', ljoin('B', 2, { status: 'playing' })]], rooms0), 'انضمام يبدأ المباراة قُبل');
  const lobbyStarted = withRooms({ '333333': { ...lobby, status: 'playing' } });
  r.ok(!RW('B', [['rooms/333333', ljoin('B', 2, { status: 'playing' })]], lobbyStarted) && !RW('B', [['rooms/333333', ljoin('B')]], lobbyStarted),
    'انضمام لمباراة جماعية بدأت (أو بإرجاعها "لوبي") قُبل');
  // ── 3.3ج-3: المنضمّ لا يمسّ غيره — ولا حقول مجهولة في الغرفة، وكل حقل بنوعه وحدّه ──
  // الثنائي: لا يغيّر اسم المنشئ، ولا يضيف مقاعد لوبي أو علامات نهاية (انسحاب/إلغاء/انقطاع) مع انضمامه
  r.ok(!RW('B', [['rooms/111111', { ...join('B'), p1name: 'مزوّر' }]], rooms0), 'انضمام ثنائي يغيّر اسم المنشئ قُبل');
  r.ok(!RW('B', [['rooms/111111', { ...join('B'), leftBy: 1 }]], rooms0) && !RW('B', [['rooms/111111', { ...join('B'), abortedBy: 1 }]], rooms0)
    && !RW('B', [['rooms/111111', { ...join('B'), dropped1: true }]], rooms0) && !RW('B', [['rooms/111111', { ...join('B'), players: { B: { name: 'ب', num: 1 } } }]], rooms0),
    'انضمام ثنائي ومعه علامة نهاية (انسحب/ألغى/انقطع المنشئ) أو مقاعد لوبي قُبل');
  r.ok(RW('B', [['rooms/111111', { ...join('B'), public: false }]], withRooms({ '111111': { ...duoWaiting, public: true } })), 'انضمام لغرفة عامة (تصير خاصة) رُفض');
  // 3.6أ (H3): صفحة قديمة (بلا نسختها) لا تنضم ولا تنشئ، ولا ينضم أحد لغرفة صفحة قديمة
  { const oldRoom = { ...duoWaiting }; delete oldRoom.pv; const oldLobby = { ...lobby }; delete oldLobby.pv;
    const noPv = { ...join('B') }; delete noPv.p2pv;
    const lNoPv = ljoin('B'); delete lNoPv.players.B.pv;
    r.ok(!RW('B', [['rooms/111111', noPv]], rooms0) && !RW('B', [['rooms/333333', lNoPv]], rooms0), '3.6أ: انضمام بلا نسخة البروتوكول (صفحة قديمة) قُبل');
    r.ok(!RW('A', [['rooms/999999', oldRoom]], rooms0) && !RW('A', [['rooms/999998', oldLobby]], rooms0), '3.6أ: إنشاء غرفة بلا نسخة البروتوكول (صفحة قديمة) قُبل');
    r.ok(!RW('B', [['rooms/111111', { ...join('B'), pv: undefined }]], withRooms({ '111111': oldRoom })) && !RW('B', [['rooms/333333', { ...ljoin('B') }]], withRooms({ '333333': oldLobby })),
      '3.6أ: انضمام لغرفة صفحة قديمة قُبل');
    r.ok(!RW('A', [['rooms/222222/pv', PV + 1]], rooms0), '3.6أ: نسخة الغرفة تغيّرت بعد إنشائها');
    // 3.6ب: صفحة 3.6أ (pv 36 — لا تكتب الجلسة ولا الأدوات في السجل) لا تنشئ ولا تنضم
    r.ok(!RW('A', [['rooms/999999', { ...duoWaiting, pv: 36 }]], rooms0) && !RW('A', [['rooms/999998', { ...lobby, pv: 36 }]], rooms0)
      && !RW('B', [['rooms/111111', { ...join('B'), p2pv: 36 }]], rooms0)
      && !RW('B', [['rooms/333333', { ...ljoin('B', 2), pv: 36 }]], withRooms({ '333333': { ...lobby, pv: 36 } }))
      && !RW('B', [['rooms/333333', (() => { const x = ljoin('B'); x.players.B.pv = 36; return x; })()]], rooms0),
      '3.6ب: صفحة 3.6أ (نسخة 36) أنشأت أو انضمت (أو انضمّ أحد لغرفتها)'); }
  // الجماعي: مقعد المضيف يبقى باسمه ورقمه؛ ولا يغيّر المنضمّ مقعد غيره ولا يضيف مقعداً لغيره
  const lobby2 = { ...lobby, players: { ...lobby.players, C: { name: 'ج', num: 2, active: true } }, playerCount: 2 };
  const rooms2 = withRooms({ '333333': lobby2 });
  const ljoin2 = (players, extra = {}) => ({ ...lobby2, players: { ...lobby2.players, B: { name: 'ب', num: 3, active: true, pv: PV }, ...players }, playerCount: 3, ...extra });
  r.ok(RW('B', [['rooms/333333', ljoin2({})]], rooms2), 'انضمام للوبي فيه لاعبان مرفوض');
  r.ok(!RW('B', [['rooms/333333', ljoin2({ A: { name: 'مزوّر', num: 1, active: true } })]], rooms2) && !RW('B', [['rooms/333333', ljoin2({ A: { name: 'أ', num: 3, active: true } })]], rooms2),
    'المنضمّ غيّر اسم المضيف أو رقم مقعده');
  const noHost = ljoin2({}); delete noHost.players.A;
  r.ok(!RW('B', [['rooms/333333', noHost]], rooms2), 'المنضمّ أسقط المضيف من اللوبي');
  r.ok(!RW('B', [['rooms/333333', ljoin2({ C: { name: 'ج', num: 2, active: false } })]], rooms2) && !RW('B', [['rooms/333333', ljoin2({ C: { name: 'ج', num: 2, active: true, waiting: true } })]], rooms2)
    && !RW('B', [['rooms/333333', ljoin2({ C: { name: 'مزوّر', num: 2, active: true } })]], rooms2), 'المنضمّ غيّر مقعد لاعب آخر (أخرجه/علّقه/سمّاه)');
  r.ok(!RW('B', [['rooms/333333', ljoin2({ V: { name: 'وهمي', num: 4, active: true } }, { maxPlayers: 3 })]], rooms2), 'المنضمّ أضاف مقعداً لغيره');
  const hostGone = withRooms({ '333333': { ...lobby2, players: { C: { name: 'ج', num: 2, active: true } }, playerCount: 1, hostNum: 2 } });
  r.ok(RW('B', [['rooms/333333', { ...lobby2, players: { C: { name: 'ج', num: 2, active: true }, B: { name: 'ب', num: 1, active: true, pv: PV } }, playerCount: 2, hostNum: 2 }]], hostGone),
    'لوبي غادره مضيفه (المعرّف القديم باقٍ): الانضمام رُفض');
  // أعضاء الغرفة يكتبون مقاعد غيرهم كما يكتبها الكود: بدء المباراة يزيل "منتظر"، وإخراج من نفد وقته أو انقطع
  const playingMulti = withRooms({ '333333': { ...lobby2, status: 'playing', players: { A: { name: 'أ', num: 1, active: true }, C: { name: 'ج', num: 2, active: true, waiting: true } } } });
  // 3.6أ: إخراج غيري "انقطع" بعد نصف مهلة غيابه (away) فقط، و"نفد وقته" بشرط النفاد — لا بلا سبب
  const playingMultiAway = JSON.parse(JSON.stringify(playingMulti)); playingMultiAway.rooms['333333'].away = { 2: T0 + 60_000 - 31_000 };
  // 3.6ب (قرار 1): المهلة كاملة 30 ثانية في الجماعي أيضاً — قبلها (كانت تكفي 10، نصف 20) لا يُخرَج
  const playingMultiAway20 = JSON.parse(JSON.stringify(playingMulti)); playingMultiAway20.rooms['333333'].away = { 2: T0 + 60_000 - 20_000 };
  r.ok(!RW('A', [['rooms/333333/players/C', { name: 'ج', num: 2, active: false, outReason: 'dropped', outAt: T0 + 60_000 }]], playingMultiAway20),
    'إخراج غائب جماعي ("انقطع") بعد 20 ثانية قُبل — المهلة 30 للجميع (3.6ب)');
  r.ok(RW('A', [['rooms/333333/players/C', { name: 'ج', num: 2, active: true }]], playingMulti)
    && RW('A', [['rooms/333333/players/C', { name: 'ج', num: 2, active: false, outReason: 'dropped', outAt: T0 + 60_000 }]], playingMultiAway)
    && RW('C', [['rooms/333333/players/C/disconnectedAt', T0]], playingMulti), 'عضو لا يكتب مقعد غيره كما يكتبه الكود (بدء/إخراج بعد غيابه) أو مقعده');
  r.ok(!RW('A', [['rooms/333333/players/C', { name: 'ج', num: 2, active: false, outReason: 'dropped', outAt: T0 }]], playingMulti)
    && !RW('A', [['rooms/333333/players/C', { name: 'ج', num: 2, active: false, outReason: 'time', outAt: T0 }]], playingMulti)
    && !RW('A', [['rooms/333333/players/C', { name: 'ج', num: 2, active: false, outReason: 'left', outAt: T0 }]], playingMultiAway),
    '3.6أ: إخراج غيري بلا غياب (أو "نفد وقته" بلا نفاد، أو "انسحب" باسمه) قُبل');
  // الحقول المعروفة فقط (حتى للأعضاء)، وكل حقل بنوعه وحدّه
  const m = (path, v, root = rooms0, uid = 'A') => RW(uid, [[`rooms/222222/${path}`, v]], root);
  r.ok(!m('junk', 'x'.repeat(5000)) && !m('players/A/junk', 1, playingMulti, 'A') && !RW('A', [['rooms/333333/players/A/junk', 1]], playingMulti), 'حقل مجهول في الغرفة أو في مقعد قُبل');
  r.ok(m('move', { key: 'h_0_0', by: 1, seq: 5, bank: 170.5, nextTurn: 2 }) && !m('move', { key: 'x'.repeat(65), by: 1, seq: 5 }) && !m('move', { key: 'h', by: 1, seq: 5, extra: 1 })
    && !m('move', { key: 'h', by: 9, seq: 5 }), 'الحركة: كما يكتبها الكود رُفضت، أو مفتاح طويل/حقل غريب/لاعب خارج الحد قُبل');
  // 3.6أ: سجل الحركات برقمها — كل رقم مرة واحدة، وصاحب الحركة مقعدُ كاتبها
  r.ok(m('moves/0001', { key: '__skip__', by: 1, seq: 6, nextTurn: 2, s: SID.A }) && !m('moves/0001', { key: 'h', by: 1, seq: 6, s: SID.A, junk: 'x' }), 'سجل الحركات: الصحيح رُفض أو حقل غريب قُبل');
  r.ok(!m('moves/0001', { key: 'h', by: 2, seq: 6, nextTurn: 1, s: SID.A }), '3.6أ: حركة باسم مقعد غير كاتبها قُبلت');
  { const had = JSON.parse(JSON.stringify(rooms0)); had.rooms['222222'].moves = { '0000': { key: 'h', by: 1, seq: 1 } };
    r.ok(!m('moves/0000', { key: 'v', by: 1, seq: 2, s: SID.A }, had) && m('moves/0001', { key: 'v', by: 1, seq: 2, s: SID.A }, had), '3.6أ: حركة كُتبت فوق رقم مأخوذ (أو التالي رُفض)'); }
  r.ok(m('clock', { banks: { 1: 180, 2: 180 }, currentPlayer: 1, turnStartAt: T0 + 60_000, startedAt: T0 + 60_000, budget: { 1: 90000, 2: 90000 } })
    && !m('clock', { banks: { 1: 180 }, currentPlayer: 1, turnStartAt: T0 + 60_000, x: 1 })
    && !m('clock/banks/1', -5) && !m('clock/banks/1', 'كثير'), 'الساعة: الصحيحة رُفضت أو حقل غريب/بنك سالب أو نص قُبل');
  r.ok(m('elementMap', { '0,0': 'water', '10,10': 'gem' }) && !m('elementMap', { '0,0': 'قنبلة' }) && !m('elementMap', { ['x'.repeat(40)]: 'gem' }),
    'العناصر: الصحيحة رُفضت أو نوع مجهول/مفتاح طويل قُبل');
  r.ok(m('approval', { state: 'asking', available: 3, wanted: 3, startedAt: T0, decisions: { 1: 'pending', 2: 'accepted' } }) && !m('approval/decisions/1', 'ربما')
    && !m('approval', { state: 'asking', junk: 1 }) && !m('approval/state', 'x'.repeat(17)), 'التصويت: الصحيح رُفض أو قرار مجهول/حقل غريب/حالة طويلة قُبل');
  r.ok(m('bankUpdate', { player: 2, bank: 150, seq: T0, by: 1 }) && !m('bankUpdate', { player: 2, bank: 150, seq: T0, by: 1, x: 1 }) && m('signals', { restart: 1, ts: T0 }) && !m('signals', { restart: 1, ts: T0, x: 1 }),
    'تحديث البنك/إشارة الإعادة: الصحيح رُفض أو حقل غريب قُبل');
  // مراجعة ج-3 (M1): بعد الانضمام يصير المنضمّ عضواً — فهويّة الغرفة لا تتغيّر لأيّ كاتب: منشئها ومضيفها، واسم المنشئ إلا
  // بيده، واسم المقعد ورقمه إلا بيد صاحبه (حذف مقعد غيره وإضافة مقعد وهمي: يبقيان لإعادة البناء مع 3.8)
  r.ok(!m('p1name', 'مزوّر', rooms0, 'B') && !m('p1uid', 'B', rooms0, 'B') && m('p1name', 'أ2', rooms0, 'A'), 'المنضمّ الثنائي غيّر اسم المنشئ أو المنشئ نفسه بعد انضمامه، أو المنشئ لم يغيّر اسمه');
  const inLobby = withRooms({ '333333': lobby2 });
  r.ok(!RW('C', [['rooms/333333/players/A/name', 'مزوّر']], inLobby) && !RW('C', [['rooms/333333/players/A/num', 3]], inLobby) && !RW('C', [['rooms/333333/hostUid', 'C']], inLobby)
    && RW('A', [['rooms/333333/players/A/name', 'أ2']], inLobby) && RW('C', [['rooms/333333/players/C/name', 'ج2']], inLobby),
    'عضو اللوبي غيّر اسم المضيف أو رقمه أو صار هو المضيف، أو صاحب المقعد لم يغيّر اسمه');
  // مراجعة ج-3 (الجولة 2): ".validate" لا يعمل على حقل يُحذف — فالهويّة لا تُمحى أيضاً: لا حذف لمنشئ الغرفة أو مضيفها أو اسم المنشئ،
  // ولا لاسم مقعد غيرك أو رقمه (داخل كتابة الانضمام وبعدها). حذف مقعد غيرك كله: يبقى لإعادة البناء مع 3.8
  const noP1name = join('B'); delete noP1name.p1name;
  r.ok(!RW('B', [['rooms/111111', noP1name]], rooms0), 'انضمام ثنائي يحذف اسم المنشئ قُبل');
  r.ok(!RW('B', [['rooms/333333', ljoin2({ A: { active: true } })]], rooms2) && !RW('B', [['rooms/333333', ljoin2({ C: { name: 'ج', active: true } })]], rooms2),
    'انضمام جماعي يمحو اسم المضيف ورقمه (يبقى مقعده فارغاً) أو رقم لاعب آخر قُبل');
  r.ok(!m('p1uid', null, rooms0, 'B') && !RW('C', [['rooms/333333/hostUid', null]], inLobby) && !RW('C', [['rooms/333333/players/A/num', null]], inLobby)
    && !RW('C', [['rooms/333333/players/A/name', null]], inLobby), 'عضو حذف منشئ الغرفة أو مضيفها أو اسم/رقم مقعد غيره');
  r.ok(RW('C', [['rooms/333333/players/C/waiting', null]], withRooms({ '333333': { ...lobby2, players: { ...lobby2.players, C: { name: 'ج', num: 2, active: true, waiting: true } } } })),
    'صاحب المقعد لم يحذف حقلاً من مقعده (منتظر)');
  // حدود مفاتيح سجل الحركات والبنوك والقرارات (مفاتيح push ‏20 حرفاً، والأرقام 0..4)
  r.ok(!m('moves/' + 'x'.repeat(33), { key: 'h', by: 1, seq: 1, s: SID.A }) && m('moves/' + 'x'.repeat(32), { key: 'h', by: 1, seq: 1, s: SID.A }) && !m('clock/banks/12', 5) && !m('approval/decisions/10', 'pending') && m('approval/decisions/0', 'pending'),
    'مفتاح طويل في سجل الحركات/البنوك/القرارات قُبل، أو القرار 0 رُفض');
  // لوبي بلا مضيف مسجّل (مشوّه): لا انضمام — كما يفعل الخادم (child(null) خطأ تقييم يرفض)
  const noHostUid = { ...lobby2 }; delete noHostUid.hostUid;
  r.ok(!RW('B', [['rooms/333333', { ...noHostUid, players: { ...lobby2.players, B: { name: 'ب', num: 3, active: true, pv: PV } }, playerCount: 3 }]], withRooms({ '333333': noHostUid })),
    'انضمام للوبي بلا مضيف مسجّل قُبل');
  r.ok(m('turn', 2) && !m('turn', 9) && m('leftBy', 2) && m('dropped2', true) && !m('dropped2', 'نعم') && m('abortedBy', 1) && !m('public', 'نعم') && !m('hostNum', 7) && !m('playerCount', 99),
    'حقول الحالة: القيم الصحيحة رُفضت أو قيمة خارج نوعها/حدّها قُبلت');
  // اللاعبون: يكتبون كل شيء في غرفتهم (حركات، ساعة، خروج غيرهم بعد مهلته، إنهاء، حذف) — حدّ مقبول (3.8)
  const lobby3 = withRooms({ '333333': { ...lobby, players: { A: { name: 'أ', num: 1 }, B: { name: 'ب', num: 2 }, C: { name: 'ج', num: 3 } }, status: 'playing' } });
  r.ok(RW('B', [['rooms/222222/move', { key: 'h1', by: 2, seq: 3 }], ['rooms/222222/clock/currentPlayer', 1]], rooms0) && RW('A', [['rooms/222222', { ...duoPlaying, status: 'finished', leftBy: 1 }]], rooms0),
    'لاعب الثنائي لا يحرّك أو لا ينهي مباراته');
  const lobby3away = JSON.parse(JSON.stringify(lobby3)); lobby3away.rooms['333333'].away = { 3: T0 + 60_000 - 31_000 };
  r.ok(RW('B', [['rooms/333333/players/C', { name: 'ج', num: 3, active: false, outReason: 'dropped' }]], lobby3away) && RW('C', [['rooms/333333/players/C', null], ['rooms/333333/playerCount', 2], ['rooms/333333/hostNum', 1]], lobby3),
    'لاعب جماعي لا يُخرج غيره بعد مهلته أو لا يغادر بكتابة واحدة');
  // (3.6أ — إعادة المراجعة R3: غرفة مباراة جارية لا يحذفها لاعبها؛ المعاملة بذاكرة باردة تُعاد دافئة بعد الرفض — _roomTxnReliably)
  r.ok(RW('A', [['rooms/111111', null]], rooms0) && !RW('B', [['rooms/222222', null]], rooms0), 'اللاعب لا يحذف غرفته المنتظرة، أو يحذف مباراته الجارية');
  // المشاهد: خانته فقط، وفي غرفة موجودة — لا يحرّك ولا يغيّر الساعة
  r.ok(RW('V', [['rooms/222222/spectators/V', { name: 'مشاهد', at: T0 }]], rooms0) && RW('V', [['rooms/222222/spectators/V', null]], rooms0), 'المشاهد لا يكتب/يحذف خانته');
  r.ok(!RW('V', [['rooms/222222/spectators/B', { name: 'x' }]], rooms0), 'المشاهد يكتب خانة غيره');
  r.ok(!RW('V', [['rooms/222222/moves/k1', { key: '__skip__', by: 1, nextTurn: 2 }]], rooms0) && !RW('V', [['rooms/222222/clock/currentPlayer', 2]], rooms0),
    'المشاهد يحرّك أو يغيّر الساعة');
  r.ok(!RW('V', [['rooms/999999/spectators/V', { name: 'مشاهد' }]], rooms0), 'خانة مشاهد في غرفة غير موجودة (تُنشئ بقايا) قُبلت');
  // خانة المشاهد بشكلها فقط (مراجعة ب-2): الاسم إلزامي، والوقت رقم، ولا حقول أخرى — وإلا يعلّق أي مسجّل حمولة كبيرة
  // في أي مباراة جارية يعيد تنزيلها كل لاعب مع كل كتابة
  r.ok(RW('V', [['rooms/222222/spectators/V/name', 'مشاهد'], ['rooms/222222/spectators/V/at', T0]], rooms0), 'كتابة خانة المشاهد كما يكتبها الكود (update) مرفوضة');
  r.ok(!RW('V', [['rooms/222222/spectators/V', { name: 'م', junk: 'x'.repeat(1000) }]], rooms0) && !RW('V', [['rooms/222222/spectators/V', { at: T0 }]], rooms0)
    && !RW('V', [['rooms/222222/spectators/V', { name: 'م', at: 'أمس' }]], rooms0), 'خانة مشاهد بحقل غريب أو بلا اسم أو بوقت ليس رقماً قُبلت');
  // وقت الإنشاء لا يُبعَد للمستقبل (غرفة لا يحذفها التنظيف أبداً) — بسماحٍ لفرق ساعة الجهاز (10 دقائق)
  r.ok(RW('A', [['rooms/444444', { ...duoWaiting, createdAt: T0 + 60_000 + 300_000 }]], rooms0) && !RW('A', [['rooms/444444', { ...duoWaiting, createdAt: T0 + 86_400_000 }]], rooms0),
    'وقت إنشاء بعيد في المستقبل قُبل (أو فرق ساعة معقول رُفض)');
  // التنظيف (أي مسجّل): الأقدم من ساعة (بوقت الخادم)، واللوبي الفارغ، والبقايا — لا غيرها. 2ب (تصحيح قبل القائمة العامة):
  // المنتهية للتوّ لا يمحوها غريب — يمحوها لاعبوها، أو المنظّف بعد ساعة (كان أي من يعرف كودها يمحوها لحظة انتهائها، فيرجع
  // لاعب غائب لا يجد نتيجته وتبقى خسارته المؤقتة ولو فاز)
  const fin = withRooms({ '666666': { ...duoPlaying, status: 'finished' }, '777777': { ...lobby, players: null } });
  r.ok(RW('V', [['rooms/777777', null]], fin), 'تنظيف لوبي فارغ مرفوض');
  r.ok(!RW('V', [['rooms/666666', null]], fin) && RW('A', [['rooms/666666', null]], fin) && RW('B', [['rooms/666666', null]], fin),
    '2ب: غريب محا غرفة انتهت للتوّ (أو رُفض لاعبوها)');
  r.ok(RW('V', [['rooms/666666', null]], fin, T0 + 2 * 3600_000), '2ب: المنظّف لا يمحو غرفة منتهية بعد ساعة من آخر تجديد لعمرها');
  r.ok(RW('V', [['rooms/222222', null]], rooms0, T0 + 3_700_000) && !RW('V', [['rooms/222222', null]], rooms0, T0 + 3_500_000),
    'حدّ الساعة في التنظيف خاطئ (أقدم من ساعة يُحذف، والأحدث لا)');
  // دفعة الثغرات (2026-12-02): عمر الغرفة يتجدّد عند البدء وكل 30 دقيقة — غرفة أُنشئت قبل ساعة وعمرها جُدّد للتوّ مباراةٌ
  // جارية: لا يمحوها غريب (ولا التنظيف بتذكرة قديمة لها)؛ وعمرٌ قديم أو بلا عمر = كما كان
  const renewedAt = (t) => { const b = JSON.parse(JSON.stringify(rooms0)); b.roomAge = { '222222': { t, k: 'tokNew' } };
    b.ageList = { tokNew: t, tokOld: T0 }; b.ageCode = { tokNew: '222222', tokOld: '222222' }; return b; };
  const LATE = T0 + 3_700_000;
  r.ok(!RW('V', [['rooms/222222', null]], renewedAt(LATE - 100_000), LATE)
    && !RW('V', [['rooms/222222', null], ['roomAge/222222', null], ['ageList/tokOld', null], ['ageCode/tokOld', null]], renewedAt(LATE - 100_000), LATE)
    && RW('V', [['ageList/tokOld', null], ['ageCode/tokOld', null]], renewedAt(LATE - 100_000), LATE),
    'غرفة جارية جُدّد عمرها تُمحى (غريبٌ، أو التنظيف بتذكرتها القديمة)، أو التذكرة القديمة وحدها لا تُمحى');
  r.ok(RW('V', [['rooms/222222', null]], renewedAt(T0 - 100), LATE) && RW('V', [['rooms/222222', null], ['roomAge/222222', null], ['ageList/tokNew', null], ['ageCode/tokNew', null]], renewedAt(T0 - 100), LATE),
    'غرفة عمرها قديم (لم تُجدَّد) لم تعد تُمحى');
  // حدود الشكل
  r.ok(!RW('A', [['rooms/444444', { ...duoWaiting, p1name: 'ن'.repeat(129) }]], rooms0) && !RW('A', [['rooms/444444', { ...duoWaiting, cfg: { rows: 99, cols: 4 } }]], rooms0)
    && !RW('A', [['rooms/444444', { ...lobby, maxPlayers: 9 }]], rooms0) && !RW('A', [['rooms/222222/status', 'مخترقة']], rooms0)
    && !RW('A', [['rooms/333333/players/A/name', 'ن'.repeat(129)]], rooms0) && !RW('V', [['rooms/222222/spectators/V', { name: 'ن'.repeat(129) }]], rooms0),
    'حدود الشكل (الاسم 128، اللوحة 2..12، الحد 2..4، الحالة، اسم المشاهد) لم تُطبَّق');
  // حذف دعوة/ردّ غير موجود: لا شيء (removeIf على خانة فرغت) — بلا رفض صامت
  r.ok(W(NEW, 'A', [['invites/B', null]]) && W(NEW, 'A', [['inviteRejections/B', null]]), 'حذف دعوة/ردّ غير موجود رُفض');
  // ── 3.3أ-3: المحادثة لطرفيها فقط — الطرفان من مفتاحها نفسه (معرّفا اللاعبين مرتّبين: A_B) ──
  // رسالة كما يكتبها الكود (chat.js → sendMessage)
  const MSG = (from, extra = {}) => ({ fromUid: from, fromName: 'اسم', text: 'مرحبا', ts: 1, status: 'sent', ...extra });
  const withChat = JSON.parse(JSON.stringify(base));
  withChat.chats = { A_B: { m0: { fromUid: 'B', fromName: 'ب', text: 'أهلاً', ts: 1, status: 'sent' } },
                     B_V: { v0: { fromUid: 'V', text: 'سرّ', ts: 1, status: 'sent' } } };
  // القراءة: طرفاها (أياً كان ترتيبهما في المفتاح) — لا غيرهما ولا كل المحادثات دفعة واحدة ولا زائر
  r.ok(R(NEW, 'A', 'chats/A_B', withChat) && R(NEW, 'B', 'chats/A_B', withChat) && R(NEW, 'A', 'chats/A_B/m0', withChat),
    'طرفا المحادثة لا يقرآنها');
  r.ok(!R(NEW, 'A', 'chats/B_V', withChat) && !R(NEW, 'A', 'chats/B_V/v0', withChat) && !R(NEW, 'V', 'chats/A_B', withChat),
    'أقرأ محادثة لست طرفاً فيها');
  r.ok(!R(NEW, 'A', 'chats', withChat), 'أقرأ كل المحادثات دفعة واحدة (chats)');
  r.ok(!R(NEW, null, 'chats/A_B', withChat), 'زائر بلا دخول يقرأ محادثة');
  // مفاتيح تشبه المعرّف ولا تطابقه: AA_B وB_AA ليستا لـA (المعرّف كاملاً قبل _ أو بعده)
  r.ok(!R(NEW, 'A', 'chats/AA_B') && !R(NEW, 'A', 'chats/B_AA') && !R(NEW, 'A', 'chats/XA') && !R(NEW, 'A', 'chats/A'),
    'مفتاح يحتوي معرّفي جزئياً اعتُبرت طرفاً فيه');
  // الإرسال: رسالة جديدة لصديق (يحملني في قائمته)، باسمي الحقيقي — من الطرفين
  r.ok(W(NEW, 'A', [['chats/A_B/m1', MSG('A')]], withChat) && W(NEW, 'B', [['chats/A_B/m2', MSG('B')]], withChat),
    'رسالة بين صديقين مرفوضة');
  r.ok(!W(NEW, 'A', [['chats/A_B/m1', MSG('B')]], withChat), 'رسالة بانتحال الطرف الآخر قُبلت');
  r.ok(!W(NEW, 'A', [['chats/A_V/m1', MSG('A')]], withChat), 'رسالة لمن ليس صديقي قُبلت');
  r.ok(!W(NEW, 'V', [['chats/A_B/m1', MSG('V')]], withChat) && !W(NEW, 'A', [['chats/B_V/m1', MSG('A')]], withChat),
    'كتبتُ في محادثة لست طرفاً فيها');
  // مفتاح بلا _ أو لنفسي: لا شهادة صداقة من "طرف آخر" (A_A تُرفض ما دام لا أحد يحمل نفسه في قائمته — ولو فعل
  // فلا يقرؤها غيره، فلا ضرر)؛ وشرط "طرفٌ فيها" مستقل عن الشهادة: ب يحمل الضحية، ومع ذلك لا تكتب في مفتاح "B"
  r.ok(!W(NEW, 'A', [['chats/A_A/m1', MSG('A')]], withChat), 'رسالة لنفسي (A_A) قُبلت بلا مدخل لنفسي في قائمتي');
  const bListsV = JSON.parse(JSON.stringify(withChat)); bListsV.users.B.friends.V = { name: 'ضحية' };
  r.ok(!W(NEW, 'V', [['chats/B/x', MSG('V')]], bListsV) && !W(NEW, 'V', [['chats/A_B/x', MSG('V')]], bListsV),
    'كتبتُ في مفتاح لست طرفاً فيه لأن صاحبه يحملني في قائمته');
  r.ok(!W(NEW, null, [['chats/A_B/m1', MSG('A')]], withChat), 'زائر بلا دخول يرسل');
  // صداقة من طرف واحد (قديمة): أحمله في قائمتي وهو لا يحملني — لا تكفي (الشهادة من قائمة المستلم)
  const oneSided = JSON.parse(JSON.stringify(withChat)); oneSided.users.A.friends.V = { name: 'ضحية' };
  r.ok(!W(NEW, 'A', [['chats/A_V/m1', MSG('A')]], oneSided), 'صداقة من طرفي وحدي سمحت بالإرسال');
  // بعد حذف الصداقة: التاريخ يبقى لطرفيه، ولا رسائل جديدة
  const unfriended = JSON.parse(JSON.stringify(withChat)); delete unfriended.users.A.friends; delete unfriended.users.B.friends;
  r.ok(R(NEW, 'A', 'chats/A_B', unfriended) && !W(NEW, 'A', [['chats/A_B/m1', MSG('A')]], unfriended),
    'بعد حذف الصداقة: التاريخ لم يعد مقروءاً أو ما زال الإرسال ممكناً');
  r.ok(W(NEW, 'A', [['chats/A_B/m0/status', 'read']], unfriended), 'بعد حذف الصداقة: المستلم لا يعلّم رسالة قديمة مقروءة');
  // الرسالة بعد إرسالها: لا تُعدَّل ولا تُحذف ولا تُستبدل المحادثة كاملة
  r.ok(!W(NEW, 'B', [['chats/A_B/m0/text', 'معدّلة']], withChat) && !W(NEW, 'A', [['chats/A_B/m0/text', 'معدّلة']], withChat),
    'تعديل نص رسالة بعد إرسالها قُبل');
  r.ok(!W(NEW, 'B', [['chats/A_B/m0', MSG('B', { text: 'بديلة' })]], withChat), 'استبدال رسالة موجودة قُبل');
  r.ok(!W(NEW, 'B', [['chats/A_B/m0', null]], withChat) && !W(NEW, 'A', [['chats/A_B/m0', null]], withChat), 'حذف رسالة قُبل');
  r.ok(!W(NEW, 'A', [['chats/A_B', null]], withChat) && !W(NEW, 'A', [['chats/A_B', { m9: MSG('A') }]], withChat),
    'حذف المحادثة كاملة أو استبدالها قُبل');
  // الحالة (وصلت/قُرئت): يغيّرها مستلم الرسالة فقط، وبقيم معروفة، وعلى رسالة موجودة
  r.ok(W(NEW, 'A', [['chats/A_B/m0/status', 'delivered']], withChat) && W(NEW, 'A', [['chats/A_B/m0/status', 'read']], withChat),
    'المستلم لا يعلّم الرسالة وصلت/قُرئت');
  r.ok(!W(NEW, 'B', [['chats/A_B/m0/status', 'read']], withChat), 'المرسل يعلّم رسالته قُرئت');
  r.ok(!W(NEW, 'V', [['chats/A_B/m0/status', 'read']], withChat), 'غريب يغيّر حالة رسالة');
  r.ok(!W(NEW, 'A', [['chats/A_B/m0/status', 'مخترقة']], withChat), 'حالة بقيمة غير معروفة قُبلت');
  r.ok(!W(NEW, 'A', [['chats/A_B/m0/status', null]], withChat), 'حذف حالة رسالة قُبل');
  r.ok(!W(NEW, 'A', [['chats/A_B/ghost/status', 'read']], withChat), 'حالة على رسالة غير موجودة أنشأت عقدة');
  // كما يكتبها markRead: عدّة حالات بكتابة واحدة متعددة المسارات
  r.ok(W(NEW, 'A', [['chats/A_B/m0/status', 'read'], ['users/A/lastRead/A_B', 5]], withChat), 'تعليم القراءة (كما يكتبه الكود) مرفوض');
  // الحدود والحقول
  r.ok(!W(NEW, 'A', [['chats/A_B/m2', MSG('A', { text: 'x'.repeat(2001) })]], withChat), 'رسالة أطول من الحدّ (2000) قُبلت');
  r.ok(!W(NEW, 'A', [['chats/A_B/m3', MSG('A', { fromName: 'ن'.repeat(129) })]], withChat), 'اسم مرسل أطول من الحدّ (128) قُبل');
  r.ok(!W(NEW, 'A', [['chats/A_B/m4', MSG('A', { ts: 'أمس' })]], withChat), 'وقت رسالة ليس رقماً قُبل');
  r.ok(!W(NEW, 'A', [['chats/A_B/m6', MSG('A', { status: 'x' })]], withChat), 'رسالة جديدة بحالة غير معروفة قُبلت');
  r.ok(!W(NEW, 'A', [['chats/A_B/m7', MSG('A', { extra: 'حقل غريب' })]], withChat), 'رسالة بحقل غير معروف قُبلت');
  // الحقول الأساسية إلزامية عند الإنشاء (fromUid وtext وts)، والحالة عند الإنشاء "sent" أو غائبة — لا "قُرئت" مسبقاً
  // (الشرط في .write لا في .validate على الرسالة: Firebase يقيّم .validate الآباء في تحديث status وحده، فتنكسر رسالة قديمة ناقصة)
  const noText = MSG('A'); delete noText.text; const noTs = MSG('A'); delete noTs.ts; const noStatus = MSG('A'); delete noStatus.status;
  r.ok(!W(NEW, 'A', [['chats/A_B/m8', noText]], withChat) && !W(NEW, 'A', [['chats/A_B/m9', noTs]], withChat)
    && !W(NEW, 'A', [['chats/A_B/m10', { fromUid: 'A' }]], withChat), 'رسالة بلا نص أو بلا وقت قُبلت');
  r.ok(W(NEW, 'A', [['chats/A_B/m11', noStatus]], withChat), 'رسالة بلا حالة (تُعدّ "sent") رُفضت');
  r.ok(!W(NEW, 'A', [['chats/A_B/m12', MSG('A', { status: 'read' })]], withChat) && !W(NEW, 'A', [['chats/A_B/m13', MSG('A', { status: 'delivered' })]], withChat),
    'المرسل أنشأ رسالته "مقروءة/وصلت" مسبقاً');
  // رسالة قديمة ناقصة الحقول (من قبل الحدود): المستلم ما زال يعلّمها مقروءة
  const legacy = JSON.parse(JSON.stringify(withChat)); legacy.chats.A_B.old = { fromUid: 'B', text: 'قديمة' };
  r.ok(W(NEW, 'A', [['chats/A_B/old/status', 'read']], legacy), 'رسالة قديمة بلا وقت/حالة: تعليمها مقروءة رُفض');
  // الدعوة: أدعو صديقاً باسمي فقط — لا غيرَ صديق ولا بانتحال مرسل؛ والمستلم يمسح خانته والمرسل يسحب دعوته
  r.ok(W(NEW, 'A', [['invites/B', { fromUid: 'A', fromName: 'أ', roomCode: '123456', sentAt: 1 }]]), 'دعوة صديق (باسمي) مرفوضة');
  r.ok(!W(NEW, 'A', [['invites/V', { fromUid: 'A', fromName: 'أ', roomCode: '1', sentAt: 1 }]]), 'دعوتُ مَن ليس صديقي (ليست في قائمته)');
  r.ok(!W(NEW, 'A', [['invites/B', { fromUid: 'C', fromName: 'ج', roomCode: '1', sentAt: 1 }]]), 'دعوة بانتحال مرسل آخر قُبلت');
  r.ok(W(NEW, 'B', [['invites/B', null]]), 'المستلم لا يمسح دعوته من خانته');
  const withInvite = JSON.parse(JSON.stringify(base)); withInvite.invites = { B: { fromUid: 'A', roomCode: '1' } };
  r.ok(W(NEW, 'A', [['invites/B', null]], withInvite), 'المرسل لا يسحب دعوته هو');
  r.ok(!W(NEW, 'C', [['invites/B', null]], withInvite), 'غريب يسحب دعوة غيره');
  // ردّ الدعوة بين صديقين فقط (كالدعوة)، باسم الرافض الحقيقي؛ وصاحب الدعوة يمسح ردّاً وصله
  r.ok(W(NEW, 'A', [['inviteRejections/B', { rejectedBy: 'A', name: 'أ', ts: 1, roomCode: '1' }]]), 'الرافض يردّ على دعوة صديقه مرفوض');
  r.ok(!W(NEW, 'A', [['inviteRejections/V', { rejectedBy: 'A', name: 'أ', ts: 1 }]]), 'ردٌّ على مَن ليس صديقي قُبل');
  r.ok(!W(NEW, 'A', [['inviteRejections/B', { rejectedBy: 'C', name: 'ج', ts: 1 }]]), 'ردّ بانتحال رافض آخر قُبل');
  r.ok(W(NEW, 'A', [['inviteRejections/A', null]]), 'صاحب الدعوة لا يمسح ردّاً في خانته');
  // chatStatus (غير مستعملة) مغلقة تماماً
  r.ok(!canRead(NEW, 'chatStatus', { uid: 'A' }) && !W(NEW, 'A', [['chatStatus/x', { t: 1 }]]), 'chatStatus لم تُغلق');
  // حدود الملف العام والطلب
  r.ok(!W(NEW, 'A', [['profiles/A', { name: 'ن'.repeat(129) }]]), 'اسم عام أطول من الحدّ (128) قُبل');
  r.ok(!W(NEW, 'A', [['profiles/A', { xp: 'كثير' }]]), 'خبرة ليست رقماً قُبلت');
  r.ok(W(NEW, 'A', [['users/B/friendRequests/A', REQ()], ['users/A/sentRequests/B', SV]]) && !W(NEW, 'A', [['users/B/friendRequests/A', REQ({ name: 'ن'.repeat(129) })], ['users/A/sentRequests/B', SV]]),
    'حدّ اسم الطلب (128) لم يُطبَّق');
  // ── 3.3ج-1: تحدي اليوم والدعوات والمحادثة — حدود الحقول، ومن يقرأ الدعوة، ووقت الرسالة ──
  const T1 = 1_800_000_000_000;
  const RW1 = (uid, writes, root = base) => checkWrite(NEW, writes, { uid, root, now: T1 }).ok;
  const RD1 = (uid, p, root) => canRead(NEW, p, { uid, root, now: T1 });
  // تحدي اليوم: نتيجتي بشكلها كما يكتبها الكود، والمتصدرون يقرؤها كل مسجّل — لا نتيجة غيري ولا حقول/أرقام خارج الحد
  const daily = { result: 'win', myScore: 9, oppScore: 7, duration: 95, name: 'أ', ts: T1 };
  r.ok(canRead(NEW, 'dailyChallenges/2026-11-12/results', { uid: 'A' }) && RW1('A', [['dailyChallenges/2026-11-12/results/A', daily]]) && !RW1('A', [['dailyChallenges/2026-11-12/results/B', daily]]),
    'تحدي اليوم: نتيجتي لا تُكتب أو نتيجة غيري تُكتب أو المتصدرون لا يُقرؤون');
  r.ok(!RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, result: 'بطل' }]]) && !RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, myScore: 9999 }]])
    && !RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, duration: -5 }]]) && !RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, extra: 'x'.repeat(500) }]])
    && !RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, oppScore: 9999 }]]) && !RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, duration: 90_000 }]])
    && !RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, ts: 'أمس' }]]) && !RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, name: 'ن'.repeat(129) }]]),
    'تحدي اليوم: نتيجة بقيمة غير معروفة أو نقاط/مدة خارج الحد أو حقل غريب أو وقت ليس رقماً أو اسم طويل قُبلت');
  // ساعة جهاز متقدّمة (مراجعة ج-1): الأوقات التي لا ترتّب شيئاً (الدعوة، الردّ) بلا سقف — لا يُفشل جهازٌ ساعته متقدّمة.
  // 3.3ج-4: ونتيجة التحدي بوقت الخادم بالضبط (الكود يكتبه serverTimestamp منذ ج-1 — فساعة الجهاز لا تدخل): وقت آخر مرفوض
  r.ok(RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, ts: SV }]]) && !RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, ts: T1 + 3_600_000 }]])
    && !RW1('A', [['dailyChallenges/2026-11-12/results/A', { ...daily, ts: T1 - 86_400_000 }]]), 'نتيجة التحدي بوقت الخادم رُفضت، أو بوقت آخر (ساعة الجهاز/أمس) قُبلت');
  // الدعوة: لا يقرؤها إلا صاحب الخانة ومرسلها (فيها رمز غرفة الدعوة) — ولا أحد يقرأ كل الدعوات
  const inv = { fromUid: 'A', fromName: 'أ', roomCode: '123456', cfg: { rows: 4, cols: 4 }, sentAt: T1 };
  const withInv = JSON.parse(JSON.stringify(base)); withInv.invites = { B: inv }; withInv.inviteRejections = { A: { rejectedBy: 'B', name: 'ب', ts: T1, roomCode: '123456', reason: 'rejected' } };
  r.ok(RD1('B', 'invites/B', withInv) && RD1('A', 'invites/B', withInv), 'الدعوة لا يقرؤها صاحب خانتها أو مرسلها');
  r.ok(!RD1('V', 'invites/B', withInv) && !RD1('V', 'invites', withInv) && !RD1('B', 'invites', withInv), 'غريب يقرأ دعوة غيره، أو أحد يقرأ كل الدعوات');
  r.ok(RD1('A', 'inviteRejections/A', withInv) && RD1('B', 'inviteRejections/A', withInv) && !RD1('V', 'inviteRejections/A', withInv) && !RD1('V', 'inviteRejections', withInv),
    'الردّ لا يقرؤه صاحبه أو رافضه، أو يقرؤه غريب');
  r.ok(RW1('A', [['invites/B', inv]]) && !RW1('A', [['invites/B', { ...inv, extra: 1 }]]) && !RW1('A', [['invites/B', { ...inv, cfg: { rows: 99, cols: 4 } }]])
    && !RW1('A', [['invites/B', { ...inv, cfg: { rows: 4, cols: 4, junk: 'x' } }]]) && !RW1('A', [['invites/B', { ...inv, cfg: { rows: 1, cols: 4 } }]])
    && !RW1('A', [['invites/B', { ...inv, cfg: 'x'.repeat(1000) }]]) && !RW1('A', [['invites/B', { ...inv, cfg: { rows: 4 } }]]) && !RW1('A', [['invites/B', { ...inv, sentAt: 'أمس' }]]),
    'شكل الدعوة: الصحيحة مرفوضة، أو حقل غريب/لوحة خارج الحد أو ناقصة أو نصّاً/وقت ليس رقماً قُبل');
  r.ok(RW1('A', [['invites/B', { ...inv, sentAt: T1 + 3_600_000 }]]) && RW1('A', [['inviteRejections/B', { rejectedBy: 'A', name: 'أ', ts: T1 + 3_600_000, roomCode: '1', reason: 'rejected' }]]),
    'دعوة/ردّ من جهاز ساعته متقدّمة ساعة رُفض');
  const rej = { rejectedBy: 'A', name: 'أ', ts: T1, roomCode: '1', reason: 'playing' };
  r.ok(RW1('A', [['inviteRejections/B', rej]]) && !RW1('A', [['inviteRejections/B', { ...rej, reason: 'شتيمة' }]]) && !RW1('A', [['inviteRejections/B', { ...rej, extra: 1 }]])
    && !RW1('A', [['inviteRejections/B', { ...rej, ts: 'أمس' }]]), 'شكل الردّ: الصحيح مرفوض، أو سبب غير معروف/حقل غريب/وقت ليس رقماً قُبل');
  // الرسالة: وقتها رقم لا يتجاوز وقت الخادم بأكثر من 10 دقائق (رسالة "من المستقبل" كانت تبقى الأخيرة للأبد)
  const chatRoot = JSON.parse(JSON.stringify(base));
  const msg1 = (ts) => ({ fromUid: 'A', fromName: 'أ', text: 'مرحبا', ts, status: 'sent' });
  r.ok(RW1('A', [['chats/A_B/x1', msg1(T1)]], chatRoot) && RW1('A', [['chats/A_B/x2', msg1(T1 + 600_000)]], chatRoot) && !RW1('A', [['chats/A_B/x3', msg1(T1 + 600_001)]], chatRoot)
    && !RW1('A', [['chats/A_B/x4', msg1(T1 + 86_400_000)]], chatRoot), 'وقت الرسالة: الآن أو حدّ الدقائق العشر مرفوض، أو ما بعده/"من المستقبل" (يوم) قُبل');
  r.ok(JSON.stringify(NEW.rules.chats.$key['.indexOn']) === '["ts"]', 'فهرس ts على المحادثة غير موجود (الاستعلام بالوقت ينزّل المحادثة كاملة)');
  // "قرأتُ حتى" لا يرجع للوراء (مراجعة ج-1، الجولة 3): جهاز فتح المحادثة بلا شبكة من نسخة أقدم لا يُرجع رسائل قرأها
  // جهاز آخر "غير مقروءة" — إلا إن كانت القيمة المخزّنة في المستقبل (ساعة نسخة قديمة متقدّمة كتبت Date.now()) فتُصحَّح
  const lr = v => { const t = JSON.parse(JSON.stringify(base)); if (v !== undefined) t.users.A.lastRead = { A_B: v }; return t; };
  r.ok(RW1('A', [['users/A/lastRead/A_B', T1 - 5]], lr()) && RW1('A', [['users/A/lastRead/A_B', T1 - 5]], lr(T1 - 9))
    && RW1('A', [['users/A/lastRead/A_B', T1 - 5]], lr(T1 - 5)), '"قرأتُ حتى": أول كتابة، أو تقدّم، أو القيمة نفسها مرفوضة');
  r.ok(!RW1('A', [['users/A/lastRead/A_B', T1 - 9]], lr(T1 - 5)), '"قرأتُ حتى" رجع للوراء (جهاز بلا شبكة من نسخة أقدم)');
  r.ok(RW1('A', [['users/A/lastRead/A_B', T1 - 9]], lr(T1 + 3_600_000)) && RW1('A', [['users/A/lastRead/A_B', T1 - 9]], lr('x')),
    '"قرأتُ حتى" مخزّنة في المستقبل (ساعة قديمة) أو ليست رقماً لا تُصحَّح');
  r.ok(!RW1('A', [['users/A/lastRead/A_B', 'أمس']], lr()) && !RW1('B', [['users/A/lastRead/A_B', T1]], lr()),
    '"قرأتُ حتى" ليست رقماً، أو يكتبها غير صاحبها، قُبلت');
  r.ok(RW1('A', [['users/A/lastRead', null]], lr(T1)), 'حذف "قرأتُ حتى" (ملفي) رُفض');
  // ── 3.3ج-2: طلبات الصداقة — بوقت الخادم، والدليل 30 يوماً، ومهلة 10 دقائق بعد الرفض/السحب/الحذف ──
  const T2 = 1_900_000_000_000, MIN = 60_000, DAY = 86_400_000;
  const RW2 = (uid, writes, root = base) => checkWrite(NEW, writes, { uid, root, now: T2 }).ok;
  const RD2 = (uid, p, root) => canRead(NEW, p, { uid, root, now: T2 });
  const tree = (fn) => { const t = JSON.parse(JSON.stringify(base)); fn(t.users); return t; };
  const send = (root, req = REQ(), tok = SV) => RW2('A', [['users/B/friendRequests/A', req], ['users/A/sentRequests/B', tok]], root);
  // الإرسال: الطلب ودليله بوقت الخادم معاً؛ ووقت الجهاز (نسخة أقدم) أو أحدهما وحده مرفوض
  r.ok(send(base) && !send(base, REQ({ sentAt: T2 - 5 }), T2 - 5) && !send(base, REQ({ sentAt: T2 - 5 })) && !send(base, REQ(), T2 - 5),
    'الطلب: بوقت الخادم مرفوض، أو بوقت الجهاز (كله أو بعضه) قُبل');
  // الدليل يُكتب مع الطلب نفسه: دليلٌ قديم باقٍ في ملفي لا يكفي لطلب جديد (فيبقى عمر الدليل عمر الطلب)
  r.ok(!RW2('A', [['users/B/friendRequests/A', REQ()]], tree(u => { u.A.sentRequests = { B: T2 - DAY }; })), 'طلب جديد بدليل قديم باقٍ (بلا دليل معه) قُبل');
  // الشكل: حقوله المعروفة فقط، والمعرّف هو المرسل، والاسم ووقت الإرسال إلزاميان
  r.ok(!send(base, REQ({ extra: 'x' })) && !send(base, REQ({ uid: 'V' })) && send(base, REQ({ uid: 'A', photo: 'p' })) && !send(base, { sentAt: SV })
    && !send(base, REQ({ photo: 'x'.repeat(1025) })), 'شكل الطلب: حقل غريب/معرّف غير المرسل/بلا اسم/صورة طويلة قُبل، أو الصحيح رُفض');
  // المهلة: بعد رفض/سحب/حذف بأقل من 10 دقائق لا طلب جديد للشخص نفسه، وبعدها يُقبل
  const cool = (at) => tree(u => { u.B.requestCooldown = { A: at }; });
  r.ok(!send(cool(T2 - 5 * MIN)) && !send(cool(T2 - 10 * MIN)) && send(cool(T2 - 10 * MIN - 1)), 'المهلة: طلب قبل مرور 10 دقائق قُبل، أو بعدها رُفض');
  r.ok(RW2('C', [['users/B/friendRequests/C', REQ({ name: 'ج' })], ['users/C/sentRequests/B', SV]], tree(u => { u.B.requestCooldown = { A: T2 }; u.C = { name: 'ج' }; })),
    'مهلة فلان منعت طلب شخص آخر');
  // لا طلب فوق طلب أحدث من 10 دقائق (إعادة الإرسال المتكررة كانت إشعاراً كل مرة)، وفوق الأقدم يُقبل (إعادة بعد انتهاء المدة)
  const pending = (at) => tree(u => { u.B.friendRequests = { A: { name: 'أ', sentAt: at } }; });
  r.ok(!send(pending(T2 - 5 * MIN)) && send(pending(T2 - 31 * DAY)) && send(tree(u => { u.B.friendRequests = { A: { name: 'أ' } }; })),
    'طلب فوق طلب قائم أحدث من 10 دقائق قُبل، أو فوق طلب قديم/بلا وقت رُفض');
  // سحب طلبي القائم من صندوقه: لا يمرّ إلا ومعه المهلة بوقت الخادم (وإلا: سحب وإعادة = إشعار كل مرة)
  const withReq = pending(T2 - DAY);
  r.ok(!RW2('A', [['users/B/friendRequests/A', null]], withReq) && RW2('A', [['users/B/friendRequests/A', null], ['users/B/requestCooldown/A', SV]], withReq)
    && !RW2('A', [['users/B/friendRequests/A', null], ['users/B/requestCooldown/A', T2 - 20 * MIN]], withReq),
    'سحب طلب قائم بلا مهلة (أو بمهلة بوقت قديم) قُبل، أو معها رُفض');
  // المهلة نفسها: يكتبها المرسل لنفسه بوقت الخادم فقط، ولا يمحوها، ولا يكتبها لغيره؛ وصاحب الملف يكتبها ويمحوها
  const cooled = cool(T2 - MIN);
  r.ok(RW2('A', [['users/B/requestCooldown/A', SV]]) && !RW2('A', [['users/B/requestCooldown/A', null]], cooled) && !RW2('A', [['users/B/requestCooldown/C', SV]])
    && !RW2('A', [['users/B/requestCooldown/A', T2 - 20 * MIN]]) && !RW2('A', [['users/B/requestCooldown', null]], cooled),
    'المهلة: المرسل محاها أو كتبها لغيره أو بوقت قديم، أو لم يستطع كتابتها لنفسه');
  // مراجعة ج-2 (L2): المهلة لا يكتبها إلا من له صلة بصاحب الملف (صديق عنده أو طلب في صندوقه) — لا عُقد في ملف غريب ولا لمستخدم لا وجود له
  r.ok(!RW2('A', [['users/V/requestCooldown/A', SV]]) && !RW2('A', [['users/Z9/requestCooldown/A', SV]]) && RW2('A', [['users/V/requestCooldown/A', SV]], tree(u => { u.V.friendRequests = { A: { name: 'أ', sentAt: T2 - DAY } }; })),
    'المهلة: كتبها غريب في ملف لا صلة له به أو لمستخدم لا وجود له، أو صاحب طلب قائم لم يستطع');
  const oneSidedRm = tree(u => { u.A.friends = { V: { name: 'ضحية' } }; });
  r.ok(!RW2('A', [['users/A/friends/V', null], ['users/V/friends/A', null], ['users/V/friendRequests/A', null], ['users/A/sentRequests/V', null], ['users/V/requestCooldown/A', SV]], oneSidedRm)
    && RW2('A', [['users/A/friends/V', null], ['users/V/friends/A', null], ['users/V/friendRequests/A', null], ['users/A/sentRequests/V', null]], oneSidedRm),
    'حذف صديق من طرف واحد: الكتابة مع المهلة قُبلت (ملف لا صلة له) أو بدونها رُفضت (الكود يعيدها بدونها)');
  r.ok(RW2('B', [['users/B/friendRequests/A', null], ['users/B/requestCooldown/A', SV]], withReq) && RW2('B', [['users/B/requestCooldown/A', null]], cooled),
    'الرفض (حذف الطلب + المهلة في ملفي) أو محو صاحب الملف لمهلته رُفض');
  r.ok(RD2('A', 'users/B/requestCooldown/A', cooled) && !RD2('A', 'users/B/requestCooldown', cooled) && !RD2('C', 'users/B/requestCooldown/A', cooled),
    'المهلة: لا يقرأ المرسل مهلته (كم بقي)، أو يقرأ غيرُه مهلته أو المهل كلها');
  // القبول: الدليل يصلح 30 يوماً بوقت الخادم، والدليل ليس رقماً لا يصلح
  const tok = (v) => tree(u => { u.B.sentRequests = { A: v }; u.A.friendRequests = { B: { name: 'ب', sentAt: 1 } }; });
  const accept2 = (root) => RW2('A', [['users/A/friends/B', { uid: 'B', name: 'ب', since: T2 }], ['users/B/friends/A', { uid: 'A', name: 'أ', since: T2 }],
    ['users/A/friendRequests/B', null], ['users/B/sentRequests/A', null]], root);
  r.ok(accept2(tok(T2 - 29 * DAY)) && !accept2(tok(T2 - 30 * DAY)) && !accept2(tok(T2 - 31 * DAY)) && !accept2(tok(true)),
    'القبول: دليل عمره 29 يوماً رُفض، أو 30 يوماً فأكثر أو ليس رقماً قُبل');
  // الدليل في ملفي: بوقت الخادم فقط (كان يُكتب بأي قيمة فيبقى صالحاً للأبد)
  r.ok(!RW2('A', [['users/A/sentRequests/B', T2 + 365 * DAY]]) && RW2('A', [['users/A/sentRequests/B', null]], tok(T2)), 'دليل بوقت غير وقت الخادم قُبل، أو حذف دليلي رُفض');
  // مدخل الصديق: حقوله المعروفة فقط، ومعرّفه صاحبه
  const okEntry = { uid: 'A', name: 'أ', photo: '', since: T2 };
  r.ok(accept2(tok(T2)) && !RW2('A', [['users/B/friends/A', { ...okEntry, extra: 1 }]], tok(T2)) && !RW2('A', [['users/B/friends/A', { ...okEntry, uid: 'V' }]], tok(T2))
    && !RW2('A', [['users/B/friends/A', { ...okEntry, since: 'أمس' }]], tok(T2)), 'مدخل الصديق: حقل غريب أو معرّف غيره أو وقت ليس رقماً قُبل');
  // 3.3ج-4 (مراجعة): "صديق خفي" — بعد طلب من ب، أ يكتب نصاً مكان مدخله في قائمة ب: الواجهة لا تعرضه (فلا زرّ حذف) وأ يقرأ
  // حضور ب ويراسله ويدعوه — المدخل كائن بمعرّفه
  r.ok(!RW2('A', [['users/B/friends/A', 'x'.repeat(5000)]], tok(T2)) && !RW2('A', [['users/B/friends/A', true]], tok(T2))
    && !RW2('A', [['users/B/friends/A', { name: 'أ', since: T2 }]], tok(T2)) && RW2('A', [['users/B/friends/A', null]], tok(T2)) && accept2(tok(T2)),
    'مدخل الصديق: قيمة مفردة أو مدخل بلا معرّف قُبل (صديق خفي)، أو القبول/الحذف رُفض');
  // حذف صديق كما يكتبه الكود: الطرفان + سحب طلبي إليه + المهلة في ملفه؛ وبلا المهلة (القواعد القديمة) ينجح ما لم يكن طلبي قائماً
  const friendsAB = tree(u => { u.A.friends = { B: { name: 'ب' } }; u.B.friends = { A: { name: 'أ' } }; });
  const rmWrites = [['users/A/friends/B', null], ['users/B/friends/A', null], ['users/B/friendRequests/A', null], ['users/A/sentRequests/B', null]];
  const friendsReq = tree(u => { u.A.friends = { B: { name: 'ب' } }; u.B.friends = { A: { name: 'أ' } }; u.B.friendRequests = { A: { name: 'أ', sentAt: T2 - DAY } }; });
  r.ok(RW2('A', [...rmWrites, ['users/B/requestCooldown/A', SV]], friendsAB) && RW2('A', rmWrites, friendsAB)
    && RW2('A', [...rmWrites, ['users/B/requestCooldown/A', SV]], friendsReq) && !RW2('A', rmWrites, friendsReq),
    'حذف صديق: مع المهلة رُفض، أو بلا مهلة وطلبي قائم قُبل (أو بلا طلب رُفض)');
  // ── 3.3ج-4: حدود الأرقام — تصعّب الغش ولا تمنعه (المنع الكامل بكود على الخادم — 3.8) ──
  const T4 = 1_950_000_000_000;
  const RW4 = (uid, writes, root = base) => checkWrite(NEW, writes, { uid, root, now: T4 }).ok;
  const withU = (fields) => tree(u => { Object.assign(u.A, fields); });
  // الخبرة: لا تنقص، ولا تزيد أكثر من 100 في الكتابة (أعلى مكسب حقيقي 70)، وأول كتابة كذلك
  r.ok(RW4('A', [['users/A/xp', 70]]) && !RW4('A', [['users/A/xp', 101]]) && RW4('A', [['users/A/xp', 570]], withU({ xp: 500 })) && RW4('A', [['users/A/xp', 600]], withU({ xp: 500 }))
    && !RW4('A', [['users/A/xp', 601]], withU({ xp: 500 })) && !RW4('A', [['users/A/xp', 400]], withU({ xp: 500 })) && !RW4('A', [['users/A/xp', 'كثير']]) && !RW4('A', [['users/A/xp', -1]])
    && RW4('A', [['users/A/xp', 10]], withU({ xp: 'خربان' })), 'الخبرة: مكسب حقيقي رُفض، أو قفزة فوق 100 أو نقصان أو قيمة ليست رقماً قُبلت');
  // الخبرة العامة (منها المتصدرون) = الخاصة دائماً — بكتابة واحدة معها أو مطابقة لها؛ وصفر لمن لا خبرة له؛ والملف العام بحقوله فقط
  r.ok(RW4('A', [['users/A/xp', 570], ['profiles/A/xp', 570]], withU({ xp: 500 })) && RW4('A', [['profiles/A', { name: 'أ', photo: '', xp: 500 }]], withU({ xp: 500 }))
    && !RW4('A', [['profiles/A/xp', 99999]], withU({ xp: 500 })) && !RW4('A', [['users/A/xp', 570], ['profiles/A/xp', 600]], withU({ xp: 500 }))
    && RW4('A', [['profiles/A/xp', 0]]) && !RW4('A', [['profiles/A/xp', 5]]) && !RW4('A', [['profiles/A', { name: 'أ', xp: 0, junk: 'x'.repeat(5000) }]]),
    'الخبرة العامة: المطابقة رُفضت، أو رقم مزوّر للمتصدرين أو حقل غريب في الملف العام قُبل');
  // الجواهر: لا سالبة، ولا تزيد أكثر من 100 في الكتابة، والصرف حرّ
  r.ok(RW4('A', [['users/A/coins', 9]]) && !RW4('A', [['users/A/coins', 101]]) && RW4('A', [['users/A/coins', 150]], withU({ coins: 50 })) && !RW4('A', [['users/A/coins', 151]], withU({ coins: 50 }))
    && RW4('A', [['users/A/coins', 2]], withU({ coins: 50 })) && !RW4('A', [['users/A/coins', -1]], withU({ coins: 50 })) && !RW4('A', [['users/A/coins', 'مليون']]),
    'الجواهر: مكسب أو صرف حقيقي رُفض، أو قفزة فوق 100 أو سالبة أو ليست رقماً قُبلت');
  // الإحصائيات والإنجازات: شكلها كما يكتبه الكود فقط، وسلسلة الانتصارات تزيد واحداً أو تعود صفراً
  r.ok(RW4('A', [['users/A/stats/ai/history/1950000000000', { r: 'w' }]]) && !RW4('A', [['users/A/stats/ai/history/1950000000000', { r: 'x' }]])
    && !RW4('A', [['users/A/stats/ai/history/1950000000000', { r: 'w', junk: 1 }]]) && !RW4('A', [['users/A/stats/ai/history/' + '9'.repeat(16), { r: 'w' }]])
    && RW4('A', [['users/A/stats/multi/history/1950000000000', { rank: 1, players: 3, score: 9 }]]) && !RW4('A', [['users/A/stats/multi/history/1950000000000', { rank: 9, players: 3, score: 9 }]])
    && RW4('A', [['users/A/stats/local/vs_سيمو', { name: 'سيمو' }], ['users/A/stats/local/vs_سيمو/history/1950000000000', { r: 'd' }]]) && !RW4('A', [['users/A/stats/local/vs_x', { name: 'ن'.repeat(129) }]])
    && RW4('A', [['users/A/stats/online/B', { name: 'ب' }]]) && !RW4('A', [['users/A/stats/hack', 1]])
    && RW4('A', [['users/A/stats', { ai: { wins: 0, losses: 0 }, local: { wins: 0, losses: 0 } }]])
    && !RW4('A', [['users/A/stats/ai/junk', 1]]) && !RW4('A', [['users/A/stats/local/vs_x/junk', 1]]) && !RW4('A', [['users/A/stats/online/B/junk', 1]])
    && !RW4('A', [['users/A/stats/multi/junk', 1]]) && !RW4('A', [['users/A/stats/online/B/history/1950000000000', { r: 'w', junk: 1 }]])
    && !RW4('A', [['users/A/stats/multi/history/1950000000000', { rank: 1, players: 3, score: 9, junk: 1 }]]) && !RW4('A', [['users/A/stats/local/' + 'k'.repeat(401), { name: 'x' }]]),
    'الإحصائيات: ما يكتبه الكود رُفض، أو نتيجة/مركز مجهول أو حقل غريب أو اسم/مفتاح طويل قُبل');
  r.ok(RW4('A', [['users/A/stats/currentStreak', 0]], withU({ stats: { currentStreak: 4 } })) && RW4('A', [['users/A/stats/currentStreak', 5]], withU({ stats: { currentStreak: 4 } }))
    && !RW4('A', [['users/A/stats/currentStreak', 9]], withU({ stats: { currentStreak: 4 } })) && !RW4('A', [['users/A/stats/currentStreak', 6]], withU({ stats: { currentStreak: 4 } }))
    && RW4('A', [['users/A/stats/currentStreak', 1]]) && !RW4('A', [['users/A/stats/currentStreak', 5]]),
    'سلسلة الانتصارات: زيادة واحدة أو العودة صفراً رُفضت، أو قفزة قُبلت');
  r.ok(RW4('A', [['users/A/achievements/win_streak_5', { unlockedAt: T4 }]]) && !RW4('A', [['users/A/achievements/win_streak_5', { unlockedAt: T4, x: 1 }]])
    && !RW4('A', [['users/A/achievements/' + 'x'.repeat(33), { unlockedAt: T4 }]]), 'الإنجازات: الصحيح رُفض أو حقل غريب/مفتاح طويل قُبل');
  // العقد الحاوية لا تقبل قيمة مفردة بدل أبنائها (نص طويل بدل الإحصائيات كلها يتخطّى قواعد الأبناء)، والملف العام كذلك
  // (يقرؤه المتصدرون كله لكل لاعب)؛ وعدّادات المحلي القديمة (يكتبها الملف الجديد) أرقام
  const leafAt = ['users/A/stats', 'users/A/stats/ai', 'users/A/stats/ai/history', 'users/A/stats/ai/history/1950000000000', 'users/A/stats/local',
    'users/A/stats/local/vs_x', 'users/A/stats/local/vs_x/history', 'users/A/stats/local/vs_x/history/1950000000000', 'users/A/stats/online', 'users/A/stats/online/B',
    'users/A/stats/online/B/history', 'users/A/stats/online/B/history/1950000000000', 'users/A/stats/multi', 'users/A/stats/multi/history',
    'users/A/stats/multi/history/1950000000000', 'users/A/achievements', 'users/A/achievements/first_win', 'users/A/matchHistory', 'users/A/matchHistory/-Nx1', 'profiles/A'];
  const leafOk = leafAt.filter(p => RW4('A', [[p, 'x'.repeat(5000)]]) || RW4('A', [[p, 7]]));
  r.ok(leafOk.length === 0 && RW4('A', [['users/A/stats/local', { wins: 0, losses: 0 }]]) && RW4('A', [['users/A/stats/local/wins', 3]]) && !RW4('A', [['users/A/stats/local/wins', -1]])
    && !RW4('A', [['users/A/stats/local/wins', { name: 'x' }]]) && !RW4('A', [['users/A/stats/multi/history/1950000000000', { rank: 1, players: 3 }]])
    && !RW4('A', [['users/A/achievements/first_win', { other: 1 }]]),
    `العقد الحاوية: قيمة مفردة قُبلت بدل الأبناء (${leafOk.join('، ')})، أو عدّادات المحلي/سجل ناقص الحقول بخلاف المتوقع`);
  // سجل المباريات: المدخل كما يكتبه saveMatch (كل الأنماط)، ولا نتيجة/نمط مجهول ولا نقاط فوق 200 ولا حقل غريب ولا نص طويل
  const MH = 'users/A/matchHistory/-Nx1';
  const mh = (x = {}) => ({ mode: 'online', result: 'win', myScore: 9, oppScore: 7, vs: 'باسل', grid: '4x4', duration: 95, ts: T4, ...x });
  r.ok(RW4('A', [[MH, mh()]]) && RW4('A', [[MH, mh({ mode: 'multi', result: 'draw', oppScore: 0, vs: '' })]]) && RW4('A', [[MH, mh({ mode: 'ai', vs: 'الكمبيوتر', grid: '6x6' })]])
    && RW4('A', [[MH, mh({ mode: 'local', result: 'loss', vs: 'ن'.repeat(128) })]]) && !RW4('A', [[MH, mh({ mode: 'هكر' })]]) && !RW4('A', [[MH, mh({ result: 'بطل' })]])
    && !RW4('A', [[MH, mh({ myScore: 201 })]]) && !RW4('A', [[MH, mh({ oppScore: -1 })]]) && !RW4('A', [[MH, mh({ vs: 'ن'.repeat(129) })]]) && !RW4('A', [[MH, mh({ grid: 'x'.repeat(9) })]])
    && !RW4('A', [[MH, mh({ duration: -5 })]]) && !RW4('A', [[MH, mh({ ts: 'أمس' })]]) && !RW4('A', [[MH, mh({ junk: 'x'.repeat(5000) })]])
    && !RW4('A', [['users/A/matchHistory/' + 'k'.repeat(33), mh()]]) && RW4('A', [['users/A/matchHistory', null]]) && !RW4('A', [[MH, { mode: 'ai', result: 'win' }]]),
    'سجل المباريات: مدخل حقيقي (أو مسح السجل) رُفض، أو نمط/نتيجة مجهولة أو نقاط/مدة خارج الحدود أو نص طويل أو حقل غريب أو مفتاح طويل قُبل');
  // تحدي اليوم: نتيجة واحدة لا تُعدَّل ولا تُحذف، بوقت الخادم، والفوز بنقاط أكثر ولوحة كاملة (9/16/25) ومدة ≥5 ثوانٍ، والتعادل متساوٍ
  const D = 'dailyChallenges/2026-11-12/results/A';
  const dres = (x = {}) => ({ result: 'win', myScore: 9, oppScore: 7, duration: 95, name: 'أ', ts: SV, ...x });
  const played = tree(() => {}); played.dailyChallenges = { '2026-11-12': { results: { A: { result: 'loss', myScore: 3, oppScore: 6, duration: 40, name: 'أ', ts: T4 - 1000 } } } };
  const { ts: _dropTs, ...dailyNoTs } = dres({ result: 'loss', myScore: 3, oppScore: 6 });
  r.ok(RW4('A', [[D, dres()]]) && !RW4('A', [[D, dres()]], played) && !RW4('A', [[D, null]], played) && !RW4('A', [[D + '/result', 'win']], played)
    && !RW4('A', [[D, dailyNoTs]]) && !RW4('A', [[D + '/result', 'loss']]),
    'تحدي اليوم: النتيجة الأولى رُفضت، أو كتابة فوقها (خسارة تصير فوزاً) أو حذفها أو نتيجة ناقصة (بلا وقت) قُبلت');
  r.ok(!RW4('A', [[D, dres({ myScore: 7, oppScore: 9 })]]) && !RW4('A', [[D, dres({ myScore: 10 })]]) && !RW4('A', [[D, dres({ duration: 3 })]])
    && !RW4('A', [[D, dres({ result: 'draw', myScore: 9 })]]) && RW4('A', [[D, dres({ result: 'draw', myScore: 8, oppScore: 8 })]])
    && RW4('A', [[D, dres({ result: 'loss', myScore: 3, oppScore: 2, duration: 2 })]]) && !RW4('A', [[D, dres({ result: 'loss', myScore: 20, oppScore: 6 })]])
    && RW4('A', [[D, dres({ myScore: 25, oppScore: 0, duration: 60 })]]) && !RW4('A', [['dailyChallenges/2026-11/results/A', dres()]]),
    'تحدي اليوم: فوز بنقاط أقل أو لوحة ناقصة/مدة قصيرة أو تعادل غير متساوٍ أو مجموع فوق 25 أو تاريخ مشوّه قُبل، أو نتيجة حقيقية (تعادل/خسارة بانسحاب) رُفضت');
  // دفعة الثغرات (قرار المستخدم 2026-12-02): المحاولة تُسجَّل لحظة "ابدأ التحدي" — مرة واحدة لا تُعدَّل ولا تُمحى، صاحبها
  // وحده يكتبها ويقرؤها، ووقتها وقت الخادم بالضبط (فلا محاولة "قديمة" تُكتب لتبدو قبل لوحة اليوم)، ومعها مُعرّف عشوائي
  // (المراجعة N1): الصفحة التي كتبتها وحدها تعرفها — محاولتان بفارق لحظة كانتا تُفتحان معاً حين كان الوقت هو المعرّف
  const AT = 'dailyChallenges/2026-11-12/attempts/A', NC = 'a1b2c3d4e5f6a7b8c9d0e1f2';
  const att = (x = {}) => ({ t: SV, n: NC, ...x });
  const tried = tree(() => {}); tried.dailyChallenges = { '2026-11-12': { attempts: { A: { t: T4 - 5000, n: NC } } } };
  r.ok(RW4('A', [[AT, att()]]) && !RW4('B', [[AT, att()]]) && !RW4(null, [[AT, att()]]) && !RW4('A', [[AT, att()]], tried) && !RW4('A', [[AT, null]], tried)
    && !RW4('A', [[AT + '/n', 'f'.repeat(24)]], tried) && !RW4('A', [[AT + '/t', SV]], tried)
    && !RW4('A', [[AT, att({ t: T4 - 60_000 })]]) && !RW4('A', [[AT, att({ t: 'الآن' })]]) && !RW4('A', [[AT, SV]]) && !RW4('A', [[AT, { t: SV }]]) && !RW4('A', [[AT, { n: NC }]])
    && !RW4('A', [['dailyChallenges/2026-11/attempts/A', att()]])
    && !RW4('A', [['dailyChallenges/2026-11-12/attempts', { A: att() }]]) && !RW4('A', [['dailyChallenges/2026-11-12/junk/A', att()]]),
    'محاولة تحدي اليوم: الأولى بوقت الخادم ومُعرّف رُفضت، أو محاولة لغيره/بلا دخول/فوق محاولة/تعديل مُعرّفها أو وقتها/حذفها/بوقت آخر/بلا مُعرّف أو بلا وقت/رقماً وحده/بتاريخ مشوّه/فرعٌ غريب قُبل');
  r.ok(RW4('A', [[AT, att({ n: 'x'.repeat(8) })]]) && RW4('A', [[AT, att({ n: 'x'.repeat(32) })]]) && RW4('A', [[AT + '/t', SV], [AT + '/n', NC]])
    && !RW4('A', [[AT, att({ n: 'x'.repeat(7) })]]) && !RW4('A', [[AT, att({ n: 'x'.repeat(33) })]]) && !RW4('A', [[AT, att({ n: 12345678 })]])
    && !RW4('A', [[AT, att({ n: true })]]) && !RW4('A', [[AT, att({ junk: 1 })]]) && !RW4('A', [[AT + '/t', SV]]),
    'محاولة تحدي اليوم: مُعرّف بطول 8 أو 32 أو كتابة الحقلين معاً رُفض، أو مُعرّف أقصر/أطول/رقم/منطقي، أو حقل زائد، أو الوقت وحده قُبل');
  r.ok(canRead(NEW, AT, { uid: 'A', root: tried, now: T4 }) && !canRead(NEW, AT, { uid: 'B', root: tried, now: T4 })
    && !canRead(NEW, 'dailyChallenges/2026-11-12/attempts', { uid: 'A', root: tried, now: T4 }) && !canRead(NEW, AT, { uid: null, root: tried, now: T4 }),
    'محاولة تحدي اليوم: صاحبها لا يقرؤها، أو يقرؤها غيره أو يقرأ أحدٌ القائمة كلها');
  // ── 3.3ج-5أ: الشكل في كل مكان — ملف اللاعب بحقوله وحدودها، والحضور، والمفاتيح بحدّها (والحاويات والقوائم في الفحصين الدائمين) ──
  const N = (n) => 'ن'.repeat(n);
  r.ok(RW4('A', [['users/A/uid', 'A']]) && !RW4('A', [['users/A/uid', 'B']]) && RW4('A', [['users/A/name', N(128)]]) && !RW4('A', [['users/A/name', N(129)]])
    && RW4('A', [['users/A/photo', 'h'.repeat(1024)]]) && !RW4('A', [['users/A/photo', 'h'.repeat(1025)]]) && !RW4('A', [['users/A/joinedAt', 'أمس']]) && !RW4('A', [['users/A/lastSeen', 'الآن']])
    && RW4('A', [['users/A/lastSeen', T4]]) && !RW4('A', [['users/A/junk', 1]]) && !RW4('A', [['users/A/email', 'a@b.c']]) && RW4('A', [['users/A/email', null]], withU({ email: 'old@x.y' }))
    && RW4('N', [['users/N/uid', 'N'], ['users/N/name', 'جديد'], ['users/N/photo', ''], ['users/N/joinedAt', T4], ['users/N/stats', { ai: { wins: 0, losses: 0 }, local: { wins: 0, losses: 0 } }]]),
    'ملف اللاعب: ما يكتبه الكود (إنشاء الملف، مسح الإيميل القديم) رُفض، أو معرّف غيره/اسم أو صورة فوق الحدّ/وقت ليس رقماً/حقل غريب/إيميل قُبل');
  const pres = (x = {}) => ({ state: 'playing', lastSeen: T4, by: 'abc12345:playing', ...x });
  r.ok(RW4('A', [['users/A/presence', pres()]]) && RW4('A', [['users/A/presence', pres({ state: 'offline', by: 'b'.repeat(64) })]]) && RW4('A', [['users/A/presence', pres({ state: 'away' })]])
    && RW4('A', [['users/A/presence', pres({ state: 'online' })]]) && !RW4('A', [['users/A/presence', pres({ state: 'hacked' })]]) && !RW4('A', [['users/A/presence', pres({ by: 'b'.repeat(65) })]])
    && !RW4('A', [['users/A/presence', pres({ lastSeen: 'الآن' })]]) && !RW4('A', [['users/A/presence', pres({ junk: 1 })]]) && !RW4('B', [['users/A/presence', pres()]]),
    'الحضور: حالة حقيقية رُفضت، أو حالة مجهولة/وسم طويل/وقت ليس رقماً/حقل غريب قُبل، أو كتبه غير صاحبه');
  r.ok(RW4('A', [['users/A/learnedPowers/water', true]]) && RW4('A', [['users/A/learnedPowers/' + 'k'.repeat(32), true]]) && !RW4('A', [['users/A/learnedPowers/' + 'k'.repeat(33), true]])
    && !RW4('A', [['users/A/learnedPowers/water', false]]) && !RW4('A', [['users/A/learnedPowers/water', 'yes']]) && !RW4('A', [['users/A/learnedPowers/water', { a: 1 }]])
    && RW4('A', [['users/A/lastRead/' + 'k'.repeat(300), T4]]) && !RW4('A', [['users/A/lastRead/' + 'k'.repeat(301), T4]]),
    'الأدوات المتعلَّمة و"قرأتُ حتى": المكتوب الحقيقي رُفض، أو قيمة غير "نعم" أو مفتاح فوق الحدّ قُبل');
  // الغرف: رقم الغرفة ومعرّف المقعد والمشاهد بحدّها، والإعدادات بحقليها
  const U128 = 'u'.repeat(128), U129 = 'u'.repeat(129);
  const lj = (u) => ({ ...lobby, players: { ...lobby.players, [u]: { name: 'ب', num: 2, active: true, pv: PV } }, playerCount: 2 });
  r.ok(RW('A', [['rooms/' + '1'.repeat(16), duoWaiting]], rooms0) && !RW('A', [['rooms/' + '1'.repeat(17), duoWaiting]], rooms0)
    && !RW('A', [['rooms/999999', { ...duoWaiting, cfg: { rows: 4 } }]], rooms0) && !RW('A', [['rooms/999999', { ...duoWaiting, cfg: 'x'.repeat(5000) }]], rooms0)
    && RW(U128, [['rooms/333333', lj(U128)]], rooms0) && !RW(U129, [['rooms/333333', lj(U129)]], rooms0)
    && RW(U128, [['rooms/222222/spectators/' + U128, { name: 'م', at: T0 }]], rooms0) && !RW(U129, [['rooms/222222/spectators/' + U129, { name: 'م', at: T0 }]], rooms0),
    'الغرف: رقم غرفة/مقعد/مشاهد ضمن الحدّ رُفض، أو فوق الحدّ قُبل، أو إعدادات ناقصة/قيمة مفردة قُبلت');
  // (مراجعة ج-5أ) حدّ معرّف المنشئ عند إنشاء غرفة جديدة — المسح لا يكتب إلا غرفاً قائمة (حيث يرفض ثبات المعرّف أولاً)
  r.ok(RW('A', [['rooms/444444', { ...lobby, p1uid: 'A' }]], rooms0) && !RW('A', [['rooms/444444', { ...lobby, p1uid: 'A'.repeat(129) }]], rooms0),
    'إنشاء غرفة: معرّف منشئ عادي رُفض أو فوق 128 قُبل');
  // ── 3.3ج-5ب: فهرس الغرف المفتوحة وأعمار الغرف — قراءة باستعلام محدود فقط، وكتابة منشئ غرفته المفتوحة وحده ──
  {
    const NOWX = T0 + 60_000, HOUR = 3_600_000;
    const pubDuo = { ...duoWaiting, public: true };
    const pubLobby = { ...lobby, public: true };
    const lobbyAB = { ...pubLobby, players: { A: { name: 'أ', num: 1, active: true }, B: { name: 'ب', num: 2, active: true } }, playerCount: 2 };
    const ix = withRooms({ '111111': pubDuo, '222222': duoPlaying, '333333': pubLobby, '666666': duoWaiting,
      '121212': pubDuo, '131313': { ...duoPlaying, createdAt: T0 - HOUR - 120_000 }, '141414': lobbyAB, '151515': pubDuo, '161616': pubLobby,
      '474747': { ...pubLobby, maxPlayers: 4 }, '484848': { ...duoPlaying, createdAt: NOWX }, '171717': pubDuo });
    ix.openRooms = { d: { 4: { '111111': { t: T0, u: 'A' }, '222222': { t: T0, u: 'A' }, '999999': { t: T0, u: 'A' },
      '121212': { t: NOWX - HOUR - 1000, u: 'A' } }, 5: { '111111': { t: T0, u: 'A' } } },
      m3: { 4: { '333333': { t: T0, u: 'A' }, '141414': { t: T0, u: 'A' }, '474747': { t: T0, u: 'A' } } } };
    // 3.3ج-5ج: العمر { t، k: التذكرة } مع تذكرته في ageList وageCode
    const ages = { '111111': T0, '222222': T0, '333333': T0, '999999': T0, '131313': T0 - HOUR - 120_000, '484848': T0 - HOUR - 120_000,
      '121212': T0, '141414': T0, '151515': T0, '161616': T0, '474747': T0, '666666': T0,
      '171717': NOWX - HOUR - 1 };   // 3.3ج-6: غرفة عامة تنتظر وعمرها فوق ساعة — لا تُفهرَس ومدخلها يمحوه أي أحد
    ix.roomAge = {}; ix.ageList = {}; ix.ageCode = {};
    for (const [c, t] of Object.entries(ages)) { ix.roomAge[c] = { t, k: 'old' + c }; ix.ageList['old' + c] = t; ix.ageCode['old' + c] = c; }
    const X = (uid, writes) => checkWrite(NEW, writes, { uid, root: ix, now: NOWX }).ok;
    const QR = (uid, p, query) => canRead(NEW, p, { uid, root: ix, now: NOWX, query });
    const E = (u = 'A', extra = {}) => ({ t: SV, u, ...extra });
    const AG = (code, tok = 'tk' + code) => [['roomAge/' + code, { t: SV, k: tok }], ['ageList/' + tok, SV], ['ageCode/' + tok, code]];   // 3.3ج-5ج
    // القراءة: الفهرس باستعلام الأقدم أولاً وبحدّ 10 فقط (الأعمار: قسم 5ج أدناه)
    r.ok(QR('V', 'openRooms/d/4', { orderByChild: 't', limitToFirst: 10 }) && QR('V', 'openRooms/m3/4', { orderByChild: 't', limitToFirst: 5 }),
      '5ب: قراءة الفهرس باستعلامه المسموح رُفضت');
    r.ok(!QR('V', 'openRooms', null) && !QR('V', 'openRooms/d', null) && !QR('V', 'openRooms/d/4', null)
      && !QR('V', 'openRooms/d/4', { orderByChild: 't', limitToFirst: 11 }) && !QR('V', 'openRooms/d/4', { orderByChild: 'u', limitToFirst: 10 })
      && !QR('V', 'openRooms/d/4', { orderByChild: 't', limitToLast: 10 }) && !QR('V', 'openRooms/d/4', { orderByChild: 't' })
      && !QR(null, 'openRooms/d/4', { orderByChild: 't', limitToFirst: 10 }),
      '5ب: الفهرس يُقرأ كاملاً أو بلا حدّ أو بحدّ أكبر أو بترتيب آخر أو لزائر');
    // الكتابة: الغرفة وعمرها ومدخلها معاً من منشئها
    r.ok(X('A', [['rooms/444444', pubDuo], ...AG('444444'), ['openRooms/d/4/444444', E()]])
      && X('A', [['rooms/444444', duoWaiting], ...AG('444444')]) && X('A', [['rooms/444444', lobby], ...AG('444444')]),
      '5ب: إنشاء الغرفة مع عمرها (ومدخلها إن كانت عامة) رُفض');
    r.ok(X('A', [['rooms/333333/public', true], ['openRooms/m3/4/333333', E()]]) && X('A', [['openRooms/d/4/111111', E()]]),
      '5ب: مدخل غرفتي المفتوحة (أو تحديثه) رُفض');
    r.ok(!X('A', [['rooms/444444', pubDuo], ['openRooms/d/4/444444', E('V')]]) && !X('A', [['rooms/444444', pubDuo], ['openRooms/d/4/444444', E('A', { t: 5 })]])
      && !X('A', [['rooms/444444', pubDuo], ['openRooms/d/4/444444', E('A', { x: 1 })]]) && !X('A', [['rooms/444444', pubDuo], ['openRooms/d/4/444444', 'x']])
      && !X('A', [['rooms/444444', pubDuo], ['openRooms/x/4/444444', E()]]) && !X('A', [['rooms/444444', pubDuo], ['openRooms/d/100/444444', E()]])
      && !X('A', [['rooms/' + '4'.repeat(17), pubDuo], ['openRooms/d/4/' + '4'.repeat(17), E()]]),
      '5ب: مدخل باسم غيري، أو بوقت ليس وقت الخادم، أو بحقل غريب، أو قيمة مفردة، أو نوع/حجم/رمز خارج الحدّ — قُبل');
    r.ok(!X('A', [['openRooms/d/4/666666', E()]]) && !X('V', [['openRooms/d/4/111111', E('V')]]) && !X('A', [['openRooms/d/4/222222', E()]])
      && !X('A', [['openRooms/d/4/555555', E()]]) && !X('V', [['openRooms/m3/4/333333', E('V')]]) && !X('A', [['openRooms/m3/4/111111', E()]])
      && !X('A', [['openRooms/d/4/333333', E()]]) && !X('A', [['openRooms/zz/4/333333', E()]]),
      '5ب: مدخل لغرفة خاصة أو لغيري أو جارية أو غير موجودة أو لوبي لست فيه أو بنوع لا يطابقها أو خارج قائمة الأنواع — قُبل');
    // (طفرات) مدخل جديد لغرفة غيري المفتوحة بلا مدخل (ثنائية ولوبي)، وعضو لوبي يكتب فوق مدخل منشئه
    r.ok(!X('V', [['openRooms/d/4/151515', E('V')]]) && !X('V', [['openRooms/m3/4/161616', E('V')]]) && !X('B', [['openRooms/m3/4/141414', E('B')]])
      && X('A', [['openRooms/m3/4/161616', E()]]),
      '5ب: غريب يفهرس غرفة غيري المفتوحة باسمه، أو عضو لوبي يكتب فوق مدخل منشئه — قُبل');
    // المحو: صاحبه دائماً؛ وغيره حين لا تكون مفتوحة (اختفت/بدأت) أو المدخل أقدم من ساعة
    r.ok(X('A', [['openRooms/d/4/111111', null]]) && X('V', [['openRooms/d/4/222222', null]]) && X('V', [['openRooms/d/4/999999', null]])
      && X('V', [['openRooms/d/4/121212', null]]) && X('V', [['openRooms/d/4/777777', null]]),
      '5ب: محو المدخل من صاحبه، أو مدخل غرفته بدأت/اختفت، أو أقدم من ساعة — رُفض');
    r.ok(!X('V', [['openRooms/d/4/111111', null]]) && !X('V', [['openRooms/m3/4/333333', null]]),
      '5ب: غريب يمحو مدخل غرفة ما زالت مفتوحة (يخفيها عن الباحثين)');
    // (مراجعة ج-5ب H1) "مفتوحة" في القواعد = يدخلها الباحث فعلاً: الحجم يطابق المسار، والعدد يطابق النوع، وللثنائية اسم منشئ —
    // فلا مدخل لا يُدخل ولا يُمحى (يحجب الحجم كله)، ومدخلٌ لا يطابق (من قبل) يمحوه أي أحد
    const noName = { ...pubDuo }; delete noName.p1name;
    r.ok(!X('A', [['rooms/444444', pubDuo], ...AG('444444'), ['openRooms/d/5/444444', E()]])
      && !X('A', [['rooms/444444', noName], ...AG('444444'), ['openRooms/d/4/444444', E()]])
      && !X('A', [['rooms/444444', { ...pubLobby, maxPlayers: 4 }], ...AG('444444'), ['openRooms/m3/4/444444', E()]])
      && X('A', [['rooms/444444', { ...pubLobby, maxPlayers: 4 }], ...AG('444444'), ['openRooms/m4/4/444444', E()]]),
      '5ب: مدخل بحجم لا يطابق غرفته، أو لثنائية بلا اسم منشئ، أو لوبي 4 تحت نوع 3 — قُبل (أو المطابق رُفض)');
    // (مراجعة ج-6) "مفتوحة" = يدخلها الباحث فعلاً — وقواعد الانضمام لا تسمح بغرفة عمرها فوق ساعة: فلا مدخل لها، ومدخلها يمحوه أي أحد
    {
      const b = JSON.parse(JSON.stringify(ix)); b.openRooms.d[4]['171717'] = { t: NOWX - 1000, u: 'A' };
      r.ok(!X('A', [['openRooms/d/4/171717', E()]]) && checkWrite(NEW, [['openRooms/d/4/171717', null]], { uid: 'V', root: b, now: NOWX }).ok
        && !checkWrite(NEW, [['openRooms/d/4/111111', null]], { uid: 'V', root: b, now: NOWX }).ok,
        '6: مدخل لغرفة عمرها فوق ساعة قُبل، أو محوه رُفض لغريب (أو مُحي مدخل غرفة حديثة)');
    }
    // (مراجعة R1) غرفة "تنتظر" بعلامة نهاية أو مقاعد جماعية لا يدخلها أحد (قاعدة الانضمام) — فلا مدخل لها، ومدخلها القديم يمحوه أي أحد
    const marked = ['leftBy', 'abortedBy', 'dropped1', 'dropped2'].map(f => ({ ...pubDuo, [f]: f === 'leftBy' || f === 'abortedBy' ? 1 : true }))
      .concat([{ ...pubDuo, players: { A: { name: 'أ', num: 1, active: true } } }]);
    r.ok(marked.every(rm => !X('A', [['rooms/444444', rm], ...AG('444444'), ['openRooms/d/4/444444', E()]])),
      '5ب: مدخل لغرفة "تنتظر" بعلامة نهاية أو مقاعد جماعية (لا يدخلها أحد) قُبل');
    r.ok(marked.every(rm => { const b = JSON.parse(JSON.stringify(ix)); b.rooms['454545'] = rm; b.openRooms.d[4]['454545'] = { t: T0, u: 'A' };
      return checkWrite(NEW, [['openRooms/d/4/454545', null]], { uid: 'V', root: b, now: NOWX }).ok; }),
      '5ب: محو مدخل غرفة بعلامة نهاية رُفض لغير صاحبه');
    r.ok(X('V', [['openRooms/d/5/111111', null]]) && X('V', [['openRooms/m3/4/474747', null]]),
      '5ب: محو مدخل لا يطابق غرفته (حجماً أو عدداً) رُفض لغير صاحبه');
    // (مراجعة M1) غرفة دفع أحدٌ وقت إنشائها للأمام وعمرها أقدم من ساعة: تُمحى مع عمرها (لا يتعطّل التنظيف)
    r.ok(X('V', [['rooms/484848', null], ['roomAge/484848', null]]) && X('V', [['rooms/484848', null], ['roomAge/484848', null], ['ageList/old484848', null], ['ageCode/old484848', null]]),
      '5ب: غرفة عمرها أقدم من ساعة لا تُمحى لأن وقت إنشائها دُفع للأمام');
    // (مراجعة L3) المنضمّ للوبي عام لا يخفيه (لا يغيّر "عامة")
    const withV = (pub) => ({ ...pubLobby, ...(pub === undefined ? {} : { public: pub }), players: { ...pubLobby.players, V: { name: 'ض', num: 2, active: true, pv: PV } }, playerCount: 2 });
    r.ok(X('V', [['rooms/333333', withV()]]) && !X('V', [['rooms/333333', withV(false)]]),
      '5ب: الانضمام للوبي عام رُفض، أو قُبل مع إخفائه (public:false)');
    // الأعمار: يكتبها لاعب في الغرفة بوقت الخادم؛ وتُمحى فقط مع غرفتها أو بعدها
    r.ok(X('A', AG('111111')) && X('B', AG('222222')) && X('V', [['roomAge/999999', null]])
      && X('V', [['rooms/131313', null], ['roomAge/131313', null]]),
      '5ب: عمر يكتبه لاعب الغرفة، أو محو عمر بلا غرفة، أو غرفة قديمة مع عمرها — رُفض');
    r.ok(!X('V', AG('111111')) && !X('A', [['roomAge/111111', 5]]) && !X('A', AG('555555'))
      && !X('A', [['roomAge/111111', null]]) && !X('V', [['roomAge/222222', null]]) && !X('V', [['rooms/222222', null], ['roomAge/222222', null]])
      && !X('A', [['roomAge/111111', { t: SV }]]),
      '5ب: عمر من غريب، أو بوقت مصطنع، أو لغرفة غير موجودة، أو محو عمر غرفة باقية، أو غرفة حديثة مع عمرها، أو كائن — قُبل');
  }
  // ── 3.3ج-5ج: أعمار الغرف بتذاكر — القائمة بلا أرقام غرف، والرقم لا يُقرأ إلا بعد ساعة، والتذكرة مربوطة بغرفتها واحداً لواحد ──
  {
    const NOWX = T0 + 60_000, HOUR = 3_600_000, OLD = NOWX - HOUR - 120_000;
    const g = withRooms({ '111111': duoWaiting, '222222': duoPlaying, '333333': lobby, '444444': duoWaiting,
      '555555': { ...duoPlaying, createdAt: OLD }, '666666': { ...duoPlaying, createdAt: NOWX }, '121212': duoWaiting });
    // 111111 حديثة بتذكرتها tA؛ 555555 قديمة (tOld)؛ 444444 أُعيدت بتذكرة جديدة tNew وبقيت القديمة tStale؛ 666666 دُفع وقت
    // إنشائها للأمام وعمرها قديم (tPush)؛ 777777 مُسحت وبقي عمرها وتذكرتها (tGone)؛ tOrphan في القائمة بلا رقم؛ tEdge على حدّ الساعة
    g.roomAge = { '111111': { t: T0, k: 'tA' }, '555555': { t: OLD, k: 'tOld' }, '444444': { t: T0, k: 'tNew' },
      '666666': { t: OLD, k: 'tPush' }, '777777': { t: OLD, k: 'tGone' }, '121212': { t: OLD, k: 'tLost' } };   // tLost: حالة لا تُبلغ (دفاع)
    g.ageList = { tA: T0, tOld: OLD, tNew: T0, tStale: OLD, tPush: OLD, tGone: OLD, tOrphan: OLD, tEdge: NOWX - HOUR, tEdge1: NOWX - HOUR - 1 };
    g.ageCode = { tA: '111111', tOld: '555555', tNew: '444444', tStale: '444444', tPush: '666666', tGone: '777777', tEdge: '111111', tEdge1: '111111',
      tOrphC: '111111' };   // tOrphC: رقم بلا وقت (حالة لا تُبلغ — دفاع)
    const X = (uid, writes, root = g) => checkWrite(NEW, writes, { uid, root, now: NOWX }).ok;
    const QR = (uid, p, query = null) => canRead(NEW, p, { uid, root: g, now: NOWX, query });
    const AGE = (code, tok) => [['roomAge/' + code, { t: SV, k: tok }], ['ageList/' + tok, SV], ['ageCode/' + tok, code]];
    const PAIR = (tok) => [['ageList/' + tok, null], ['ageCode/' + tok, null]];
    const GONE = (code, tok) => [['rooms/' + code, null], ['roomAge/' + code, null], ...PAIR(tok)];
    // القراءة: القائمة باستعلام الأقدم أولاً وبحدّ 20 فقط (تذاكر وأوقات)؛ العمر نفسه لا يُقرأ؛ الرقم بعد ساعة فقط
    r.ok(QR('V', 'ageList', { orderByValue: true, limitToFirst: 20, endAt: NOWX - HOUR }) && QR('V', 'ageList', { orderByValue: true, limitToFirst: 5 }),
      '5ج: قراءة قائمة الأعمار باستعلامها رُفضت');
    r.ok(!QR('V', 'ageList') && !QR('V', 'ageList', { orderByValue: true, limitToFirst: 21 }) && !QR('V', 'ageList', { orderByValue: true })
      && !QR('V', 'ageList', { orderByKey: true, limitToFirst: 20 }) && !QR('V', 'ageList', { orderByChild: 't', limitToFirst: 20 })
      && !QR(null, 'ageList', { orderByValue: true, limitToFirst: 20 }) && !QR('V', 'ageList/tA'),
      '5ج: قائمة الأعمار تُقرأ كاملة أو بلا حدّ أو بحدّ أكبر أو بترتيب آخر أو لزائر');
    r.ok(!QR('V', 'roomAge') && !QR('V', 'roomAge', { orderByValue: true, limitToFirst: 20 }) && !QR('A', 'roomAge/111111')
      && !QR('V', 'roomAge/555555') && !QR('V', 'ageCode'),
      '5ج: العمر (بأرقام الغرف) أو شجرة الأرقام تُقرأ');
    r.ok(QR('V', 'ageCode/tOld') && QR('V', 'ageCode/tStale') && QR('V', 'ageCode/tEdge1') && QR('V', 'ageCode/tOrphan'),
      '5ج: رقم غرفة تذكرتها أقدم من ساعة لا يُقرأ (التنظيف يتعطّل)');
    r.ok(!QR('V', 'ageCode/tA') && !QR('A', 'ageCode/tA') && !QR('V', 'ageCode/tNew') && !QR('V', 'ageCode/tEdge')
      && !QR('V', 'ageCode/tMissing') && !QR(null, 'ageCode/tOld'),
      '5ج: رقم غرفة حديثة (أقل من ساعة) يُقرأ، أو بلا تذكرة، أو لزائر');
    // الإنشاء: الغرفة والعمر والتذكرة في كتابة واحدة من منشئها
    r.ok(X('A', [['rooms/888888', duoWaiting], ...AGE('888888', 'tN1')]) && X('A', [['rooms/888888', lobby], ...AGE('888888', 'tN1')])
      && X('A', [['rooms/888888', { ...duoWaiting, public: true }], ...AGE('888888', 'tN1'), ['openRooms/d/4/888888', { t: SV, u: 'A' }]])
      && X('A', [['rooms/888888', duoWaiting], ...AGE('888888', 'y'.repeat(32))]),
      '5ج: إنشاء الغرفة مع عمرها وتذكرتها رُفض');
    r.ok(!X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', { t: SV, k: 'tN1' }]])
      && !X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', { t: SV, k: 'tN1' }], ['ageList/tN1', SV]])
      && !X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', { t: SV, k: 'tN1' }], ['ageCode/tN1', '888888']])
      && !X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', SV]]),
      '5ج: عمر بلا تذكرة كاملة (أو بالشكل القديم) قُبل — غرفة لا يجدها التنظيف');
    r.ok(!X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', { t: SV, k: 'tN1' }], ['ageList/tN1', SV], ['ageCode/tN1', '111111']])
      && !X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', { t: SV, k: 'tN1' }], ['ageList/tN1', 5], ['ageCode/tN1', '888888']])
      && !X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', { t: 5, k: 'tN1' }], ['ageList/tN1', SV], ['ageCode/tN1', '888888']])
      && !X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', { t: SV, k: 'tN1' }], ['ageList/tN1', SV], ['ageCode/tN1', 888888]])
      && !X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', { t: SV, k: 'tN1', x: 1 }], ['ageList/tN1', SV], ['ageCode/tN1', '888888']])
      && !X('A', [['rooms/888888', duoWaiting], ...AGE('888888', 'z'.repeat(33))]),
      '5ج: تذكرة لرقم آخر، أو بوقت مصطنع، أو رقم ليس نصاً، أو حقل غريب، أو تذكرة فوق 32 — قُبلت');
    r.ok(!X('A', [['rooms/888888', duoWaiting], ...AGE('888888', 'tOrphan')]) && !X('A', [['rooms/888888', duoWaiting], ...AGE('888888', 'tA')])
      && !X('A', [['rooms/888888', duoWaiting], ['roomAge/888888', { t: SV, k: 'tA' }], ['ageList/tN1', SV], ['ageCode/tN1', '888888']])
      && !X('A', [['rooms/888888', duoWaiting], ...AGE('888888', 'tN1'), ['ageList/tN2', SV], ['ageCode/tN2', '888888']]),
      '5ج: تذكرة قائمة تُستعمل لغرفة أخرى، أو عمر يشير لتذكرة غيره، أو تذكرتان لغرفة واحدة — قُبل');
    // (طفرات) تذكرة واحدة لغرفتين (الثانية لا يجدها التنظيف)، ورقم بلا وقت (بقايا لا تُمحى)، ودفاع عن حالتين لا تُبلغان
    r.ok(!X('A', [['roomAge/111111', { t: SV, k: 'tS' }], ['roomAge/444444', { t: SV, k: 'tS' }], ['ageList/tS', SV], ['ageCode/tS', '111111']]),
      '5ج: تذكرة واحدة لغرفتين قُبلت');
    r.ok(!X('V', [['ageCode/tJunk', '111111']]) && !X('A', [['ageCode/tJunk', '111111']]), '5ج: رقم بلا وقته (بقايا لا تُقرأ ولا تُمحى) يُكتب');
    r.ok(!X('A', [['ageList/tLost', SV], ['ageCode/tLost', '121212']]) && !X('A', [...AGE('444444', 'tOrphC')]),
      '5ج: تذكرة بلا عمر جديد، أو رقم قائم يُعاد ربطه — قُبل');
    r.ok(!X('V', AGE('111111', 'tN1')) && !X('A', AGE('999998', 'tN1')) && !X('A', [['ageList/tN1', SV], ['ageCode/tN1', '111111']])
      && !X('A', [['ageList/tN1', SV], ['ageCode/tN1', '999998']]),
      '5ج: تذكرة لغرفة لست فيها، أو لغرفة غير موجودة، أو بلا عمر جديد — قُبلت');
    // الإعادة (غرفة اختفت وأُعيدت): لاعب الغرفة يربطها بتذكرة جديدة، والقديمة تصير قابلة للمحو وحدها
    r.ok(X('A', AGE('111111', 'tR')) && X('B', AGE('222222', 'tR')), '5ج: لاعب الغرفة لا يستطيع ربطها بتذكرة جديدة (الإعادة تفشل)');
    {
      const after = checkWrite(NEW, AGE('111111', 'tR'), { uid: 'A', root: g, now: NOWX }).newRoot;
      r.ok(X('V', PAIR('tA'), after) && !X('V', PAIR('tR'), after), '5ج: بعد الإعادة، التذكرة القديمة لا تُمحى أو الجديدة تُمحى');
    }
    r.ok(!X('A', [['roomAge/111111', { t: SV, k: 'tOld' }]]) && !X('A', [['roomAge/111111/t', SV]]) && !X('A', [['ageCode/tA', '222222']])
      && !X('A', [['ageList/tA', SV]]) && !X('A', [['ageList/tOld', SV]]),
      '5ج: ربط غرفة بتذكرة قائمة، أو تجديد وقت العمر وحده، أو تغيير رقم تذكرة أو وقتها — قُبل');
    // المحو: التذكرة مع غرفتها وعمرها، أو وحدها حين لم تعد تذكرة غرفتها
    r.ok(X('V', GONE('555555', 'tOld')) && X('V', GONE('666666', 'tPush')) && X('V', GONE('777777', 'tGone'))
      && X('A', GONE('111111', 'tA')) && X('V', PAIR('tStale')) && X('V', PAIR('tOrphan')) && X('V', [['ageList/tOrphan', null]]),
      '5ج: تنظيف غرفة قديمة مع عمرها وتذكرتها، أو تذكرة لم تعد لغرفتها، أو بقايا — رُفض');
    r.ok(!X('V', PAIR('tA')) && !X('A', PAIR('tA')) && !X('V', GONE('111111', 'tA')) && !X('V', [['roomAge/111111', null], ...PAIR('tA')])
      && !X('V', PAIR('tGone')) && !X('V', PAIR('tNew')),
      '5ج: تذكرة غرفة حيّة (أو غرفة حديثة) تُمحى — غرفة لا يجدها التنظيف');
    r.ok(!X('V', [['ageList/tStale', null]]) && !X('V', [['ageCode/tStale', null]]) && !X('V', [['ageCode/tA', null]]),
      '5ج: نصف تذكرة يُمحى (رقم بلا وقت يبقى للأبد، أو وقت بلا رقم)');
  }
  // ── 3.3ج-6 (مراجعة L3): لا انضمام لغرفة عمرها فوق ساعة أو بلا عمر — رقمها يصير يُقرأ بعد الساعة، فلا يدخلها من عرفه ──
  {
    const NOWX = T0 + 60_000, HOUR = 3_600_000;
    const joinDuo = { ...duoWaiting, status: 'playing', p2uid: 'V', p2name: 'ض', p2pv: PV };
    const joinLobby = { ...lobby, players: { ...lobby.players, V: { name: 'ض', num: 2, active: true, pv: PV } }, playerCount: 2 };
    const at = (t) => { const b = withRooms({ '111111': duoWaiting, '333333': lobby });
      if (t === null) b.roomAge = {}; else b.roomAge = { '111111': { t, k: 'a' }, '333333': { t, k: 'b' } }; return b; };
    const J = (root, code, room) => checkWrite(NEW, [['rooms/' + code, room]], { uid: 'V', root, now: NOWX }).ok;
    r.ok(J(at(NOWX - HOUR + 1000), '111111', joinDuo) && J(at(NOWX - HOUR + 1000), '333333', joinLobby),
      '6: انضمام لغرفة عمرها أقل من ساعة رُفض');
    r.ok(!J(at(NOWX - HOUR), '111111', joinDuo) && !J(at(NOWX - HOUR - 1), '111111', joinDuo) && !J(at(null), '111111', joinDuo)
      && !J(at(NOWX - HOUR), '333333', joinLobby) && !J(at(NOWX - HOUR - 1), '333333', joinLobby) && !J(at(null), '333333', joinLobby),
      '6: انضمام (ثنائي أو جماعي) لغرفة عمرها ساعة فأكثر أو بلا عمر قُبل');
    // اللاعب في غرفته القديمة يكمل (الحدّ للانضمام فقط) — والمشاهدة كما هي
    const old = at(NOWX - 2 * HOUR); old.rooms['222222'] = duoPlaying; old.roomAge['222222'] = { t: NOWX - 2 * HOUR, k: 'c' };
    r.ok(checkWrite(NEW, [['rooms/222222/move', { key: 'h_0_0', by: 1, seq: 1 }]], { uid: 'A', root: old, now: NOWX }).ok
      && checkWrite(NEW, [['rooms/222222/spectators/V', { name: 'م', at: NOWX }]], { uid: 'V', root: old, now: NOWX }).ok,
      '6: لاعب يكمل مباراته في غرفة قديمة، أو مشاهد يدخلها — رُفض');
  }
  // ولماذا كان لا بدّ منها: القواعد السابقة ترفض الطلب والحذف والقبول
  r.ok(!W(OLD, 'A', [['users/B/friendRequests/A', { name: 'أ' }]]) && !W(OLD, 'A', [['users/B/friends/A', null]])
    && !W(OLD, 'A', [['users/B/friends/A', { name: 'أ' }]], withToken), 'القواعد السابقة كانت تسمح بالأصدقاء (التشخيص خاطئ؟)');
  return r;
}

// ─── 3.3ج-5أ: الفحص الدائم لشكل القواعد — يمنع عودة صنف "قيمة مفردة مكان الحاوية / مفتاح غريب / نص بلا حدّ" ───
// (1) بنيوي: يقرأ ملف القواعد نفسه. لكل عقدة يستطيع أحدٌ كتابتها (فيها أو فوقها .write غير false):
//     ح1 — الحاوية (لها قواعد أبناء) كائن: ‎.validate‏ فيه newData.hasChildren(
//     ح2 — كل مستوى بقائمة مفاتيحه: له ابن $ (‎$other: false‏ أو متغيّر بقواعده) — فلا مفتاح بلا قاعدة
//     ح3 — الورقة بنوعها وحدّها: رقم/منطقي/قيمة من قائمة (===)، أو نص معه حدّ طول؛ أو مرفوضة (false)
//     قاعدة جديدة تخالف واحدة من الثلاث تكسر هذا الفحص قبل أن تُنشر.
export function lintRules(rulesObj) {
  const out = { containers: [], levels: [], leaves: [] };
  const isOff = v => v === false || v === 'false';
  (function walk(n, ps, writable) {
    if (!n || typeof n !== 'object') return;
    const w = writable || (n['.write'] !== undefined && !isOff(n['.write']));
    const kids = Object.keys(n).filter(k => !k.startsWith('.'));
    const v = n['.validate'];
    const at = '/' + ps.join('/');
    if (w && ps.length) {
      if (kids.length) {
        if (typeof v !== 'string' || !v.includes('newData.hasChildren(')) out.containers.push(at);
        if (!kids.some(k => k.startsWith('$'))) out.levels.push(at);
      } else if (!isOff(v)) {
        const t = typeof v === 'string' ? v : '';
        const typed = /newData\.isNumber\(\)|newData\.isBoolean\(\)|newData\.val\(\) === /.test(t)
          || (/newData\.isString\(\)/.test(t) && /newData\.val\(\)\.length (<=|===) \d/.test(t));
        if (!typed) out.leaves.push(at);
      }
    }
    for (const k of kids) walk(n[k], ps.concat(k), w);
  })(rulesObj && rulesObj.rules !== undefined ? rulesObj.rules : rulesObj, [], false);
  return out;
}
export function rulesLint() {
  const r = checker('شكل القواعد (فحص بنيوي دائم — 3.3ج-5أ): كل حاوية كائن، وكل مستوى بقائمة مفاتيحه، وكل ورقة بنوعها وحدّها');
  let NEW;
  try { NEW = load(RULES_FILE); } catch (e) { r.ok(false, 'database.rules.json: ' + e.message); return r; }
  const L = lintRules(NEW);
  r.ok(L.containers.length === 0, `حاوية قابلة للكتابة بلا فحص نوع (hasChildren): ${L.containers.join('، ')}`);
  r.ok(L.levels.length === 0, `مستوى قابل للكتابة بلا قائمة مفاتيح ($other أو متغيّر): ${L.levels.join('، ')}`);
  r.ok(L.leaves.length === 0, `ورقة قابلة للكتابة بلا نوع أو بلا حدّ طول: ${L.leaves.join('، ')}`);
  // والفحص نفسه يلتقط المخالفات (قواعد صغيرة فيها الأصناف الثلاثة — وما لا يُكتب أو يُرفض لا يُعدّ)
  const bad = lintRules({ rules: {
    closed: { '.write': false, box: { a: {} } },
    open: { '$id': { '.write': 'auth !== null', box: { a: { '.validate': 'newData.isNumber()' } },
      list: { '.validate': 'newData.hasChildren()', '$k': { '.validate': 'newData.isString()' } },
      ok: { '.validate': "newData.isString() && newData.val().length <= 8" }, no: { '.validate': false }, raw: {},
      '$other': { '.validate': false } } },
  } });
  r.ok(bad.containers.join() === '/open/$id,/open/$id/box' && bad.levels.join() === '/open/$id/box'
    && bad.leaves.join() === '/open/$id/list/$k,/open/$id/raw',
    `الفحص البنيوي لا يلتقط المخالفات كما ينبغي: ${JSON.stringify(bad)}`);
  return r;
}

// (2) مسح حيّ بمحرّك القواعد: على شجرة بيانات غنية (كل مسار فيها قائم وصاحبه/عضوه معروف)، لكل مسار في ملف القواعد:
//     قيمة مفردة (نص طويل/رقم/منطقي) مكان كل حاوية، ومفتاح غريب تحت كل مستوى، ونص 5000 حرف في كل ورقة — من صاحب
//     الحق (أ) ومن الطرف الآخر (ب) ومن ثالث (ج). لا شيء منها يُقبل.
const SWEEP_T = 1_950_000_000_000, SWEEP_DAY = '2026-11-12';
const sweepBase = () => {
  const T = SWEEP_T;
  return {
    users: {
      A: { uid: 'A', name: 'أ', photo: '', xp: 100, coins: 50, joinedAt: T - 1e9, lastSeen: T - 1000,
        friends: { B: { uid: 'B', name: 'ب', photo: '', since: T - 1e6 } },
        friendRequests: { C: { uid: 'C', name: 'ج', photo: '', sentAt: T - 1000 } },
        sentRequests: { D: T - 1000 }, requestCooldown: { B: T - 1e9 }, lastRead: { A_B: T - 1000 }, learnedPowers: { water: true },
        stats: { ai: { wins: 1, losses: 0, history: { [T - 5000]: { r: 'w' } } },
          local: { wins: 0, losses: 0, vs_x: { name: 'x', history: { [T - 5000]: { r: 'l' } } } },
          online: { B: { name: 'ب', history: { [T - 5000]: { r: 'd' } } } },
          multi: { history: { [T - 5000]: { rank: 1, players: 3, score: 5 } } }, currentStreak: 1 },
        achievements: { first_win: { unlockedAt: T - 1000 } },
        matchHistory: { m1: { mode: 'ai', result: 'win', myScore: 5, oppScore: 4, vs: 'الكمبيوتر', grid: '4x4', duration: 60, ts: T - 1000 } },
        presence: { state: 'online', lastSeen: T - 1000, by: 'abc:online' },
        session: { id: 'sessA0001', t: T - 1000 }, match: { c: 'R1', s: 1, m: false, h: String(T - 5000), k: 'o', o: 'B', t: T - 1000 } },
      B: { uid: 'B', name: 'ب', friends: { A: { uid: 'A', name: 'أ', photo: '', since: T - 1e6 } }, sentRequests: { A: T - 1e9 } },
      C: { uid: 'C', name: 'ج', sentRequests: { A: T - 1000 } },
    },
    profiles: { A: { name: 'أ', photo: '', xp: 100 }, B: { name: 'ب', photo: '', xp: 0 } },
    chats: { A_B: { m1: { fromUid: 'A', fromName: 'أ', text: 'هلا', ts: T - 1000, status: 'sent' } } },
    rooms: {
      R1: { status: 'playing', cfg: { rows: 4, cols: 4 }, p1uid: 'A', p1name: 'أ', p2uid: 'B', p2name: 'ب', createdAt: T - 1e5, public: false, pv: PV, p2pv: PV,
        turn: 1, move: { key: 'h_0_0', by: 1, seq: 1 }, moves: { m1: { key: 'h_0_0', by: 1, seq: 1 } }, elementMap: { '0,0': 'gem' },
        clock: { banks: { 1: 100, 2: 100 }, currentPlayer: 1, turnStartAt: T - 1000 }, signals: { restart: 1, ts: T - 1000 },
        bankUpdate: { player: 1, bank: 90, seq: 1, by: 1 }, spectators: { C: { name: 'ج', at: T - 1000 } } },
      M1: { status: 'lobby', multi: true, hostUid: 'A', hostNum: 1, maxPlayers: 4, playerCount: 2, createdAt: T - 1e5, cfg: { rows: 4, cols: 4 },
        players: { A: { name: 'أ', num: 1, active: true }, B: { name: 'ب', num: 2, active: true } },
        approval: { state: 'asking', available: 2, wanted: 2, startedAt: T - 1000, decisions: { 1: 'accepted' } } },
      // 3.3ج-5ب: غرفة ثنائية عامة تنتظر (لها مدخل في الفهرس)
      R2: { status: 'waiting', public: true, cfg: { rows: 4, cols: 4 }, p1uid: 'A', p1name: 'أ', p2uid: '', p2name: '', createdAt: T - 1e5,
        move: { key: '', by: 0, seq: 0 } },
    },
    openRooms: { d: { 4: { R2: { t: T - 1e5, u: 'A' } } } },
    roomAge: { R1: { t: T - 1e5, k: 'tokR1' }, R2: { t: T - 1e5, k: 'tokR2' }, M1: { t: T - 1e5, k: 'tokM1' } },   // 3.3ج-5ج
    ageList: { tokR1: T - 1e5, tokR2: T - 1e5, tokM1: T - 1e5 },
    ageCode: { tokR1: 'R1', tokR2: 'R2', tokM1: 'M1' },
    invites: { B: { fromUid: 'A', fromName: 'أ', roomCode: 'R1', cfg: { rows: 4, cols: 4 }, sentAt: T - 1000 } },
    inviteRejections: { A: { rejectedBy: 'B', name: 'ب', roomCode: 'R1', ts: T - 1000, reason: 'rejected' } },
    dailyChallenges: { [SWEEP_DAY]: { results: { B: { result: 'win', myScore: 9, oppScore: 0, duration: 50, name: 'ب', ts: T - 1000 } } } },
  };
};
export function rulesShapeSweep() {
  const r = checker('شكل القواعد (مسح حيّ دائم — 3.3ج-5أ): لا قيمة مفردة مكان حاوية، ولا مفتاح غريب، ولا نص طويل — في أي مسار');
  let NEW;
  try { NEW = load(RULES_FILE); } catch (e) { r.ok(false, 'database.rules.json: ' + e.message); return r; }
  const base = sweepBase();
  // متغيّرات المسارات ← قيم قائمة في الشجرة (متغيّر جديد بلا قيمة هنا يأخذ X — يُمسح أيضاً)
  const sub = { $uid: 'A', $fromUid: 'C', $friendUid: 'B', $toUid: 'B', $ts: String(SWEEP_T - 5000), $key: 'vs_x', $opp: 'B', $ach: 'first_win',
    $mid: 'm1', $code: 'R1', $msgid: 'm1', $date: SWEEP_DAY, $type: 'water', $cell: '0,0', $n: '1', $kind: 'd', $rows: '4', $tok: 'tokR1' };
  const conc = ps => ps.map(k => (k.startsWith('$') ? (sub[k] ?? 'X') : k)).join('/');
  const containers = new Set(), leaves = new Set();
  (function walk(n, ps) {
    if (!n || typeof n !== 'object') return;
    const kids = Object.keys(n).filter(k => !k.startsWith('.'));
    if (!ps.length) { kids.forEach(k => walk(n[k], [k])); return; }
    if (kids.length) containers.add(conc(ps)); else leaves.add(conc(ps));
    for (const k of kids) walk(n[k], ps.concat(k));
  })(NEW.rules, []);
  // مسارات قائمة لا يولّدها الاستبدال الواحد (الغرفة الجماعية، مفتاح المحادثة، مدخلي في قائمة غيري…)
  ['rooms/M1', 'rooms/M1/players', 'rooms/M1/players/A', 'rooms/M1/players/B', 'rooms/M1/approval', 'rooms/M1/approval/decisions', 'rooms/R1/spectators/C',
    'users/B/friends/A', 'users/A/friendRequests/C', 'users/B', 'users/A/lastRead', 'chats/A_B/m1', 'invites/B', 'inviteRejections/A',
    'dailyChallenges/' + SWEEP_DAY + '/results/A', 'profiles/A', 'users/A/stats/online/B',
    'openRooms/d/4/R2', 'openRooms/d/4', 'openRooms/d', 'roomAge/R2', 'roomAge/M1'].forEach(p => containers.add(p));   // 3.3ج-5ب: مدخل قائم لغرفة مفتوحة
  ['users/A/email', 'users/A/lastRead/A_B', 'users/B/requestCooldown/A', 'users/A/sentRequests/D', 'rooms/R1/status', 'rooms/R1/p2name',
    'rooms/M1/players/A/name', 'chats/A_B/m1/text', 'chats/A_B/m1/status', 'invites/B/fromName', 'inviteRejections/A/name',
    'inviteRejections/A/roomCode', 'inviteRejections/A/rejectedBy',
    'openRooms/d/4/R2/u', 'openRooms/d/4/R2/t', 'roomAge/R2/k', 'roomAge/M1/t', 'ageList/tokR2', 'ageCode/tokM1'].forEach(p => leaves.add(p));   // مراجعة ج-5أ: ردّ قائم (المتغيّر وحده يعطي C بلا ردّ)
  const who = ['A', 'B', 'C'];
  const ok = (uid, p, v) => checkWrite(NEW, [[p, v]], { uid, root: base, now: SWEEP_T }).ok;
  const LONG = 'x'.repeat(5000);
  const single = [], unknown = [], long = [];
  for (const p of [...containers].sort()) {
    for (const uid of who) {
      if ([LONG, 7, true].some(v => ok(uid, p, v))) { single.push(`${p} ← ${uid}`); break; }
    }
    for (const uid of who) {
      if (ok(uid, p + '/zz_junk', LONG) || ok(uid, p + '/zz_junk', { a: LONG })) { unknown.push(`${p}/zz_junk ← ${uid}`); break; }
    }
  }
  for (const p of [...leaves].sort()) {
    if (/\$other/.test(p)) continue;
    for (const uid of who) { if (ok(uid, p, LONG)) { long.push(`${p} ← ${uid}`); break; } }
  }
  r.ok(containers.size >= 60 && leaves.size >= 80, `المسح لم يغطِّ ما يكفي (حاويات ${containers.size}، أوراق ${leaves.size})`);
  r.ok(single.length === 0, `قيمة مفردة قُبلت مكان حاوية: ${single.join('، ')}`);
  r.ok(unknown.length === 0, `مفتاح غريب قُبل: ${unknown.join('، ')}`);
  r.ok(long.length === 0, `نص طويل (5000 حرف) قُبل: ${long.join('، ')}`);
  // والشجرة نفسها صالحة: ما يكتبه الكود فيها يُقبل (وإلا "لا شيء يُقبل" بلا معنى) — عيّنات من كل منطقة
  const T = SWEEP_T;
  const legit = [
    ['A', 'users/A/presence', { state: 'playing', lastSeen: T, by: 'abc:playing' }], ['A', 'users/A/learnedPowers/time_extend', true],
    ['A', 'users/A/name', 'اسم جديد'], ['A', 'users/A/lastSeen', T], ['A', 'users/A/lastRead/A_B', T],
    ['A', 'rooms/R1/moves/m2', { key: 'v_1_1', by: 1, seq: 2, bank: 90, nextTurn: 2, s: 'sessA0001' }], ['A', 'rooms/R1/moves/m3', { key: '__pw__', by: 1, seq: 3, s: 'sessA0001', pw: 'water' }],
    ['A', 'users/A/session', { id: 'sessA0002', t: T }], ['A', 'users/A/match', { c: 'R1', s: 1, m: false, h: String(T), k: 'o', o: 'B', t: T }], ['B', 'rooms/R1/clock', { banks: { 1: 90, 2: 100 }, currentPlayer: 2, turnStartAt: T }],
    ['A', 'rooms/R1/elementMap', { '0,0': 'water', '1,2': 'gem' }], ['B', 'rooms/R1/signals', { restart: 2, ts: T }],
    ['C', 'rooms/R1/spectators/C', { name: 'ج', at: T }], ['B', 'rooms/M1/players/B/disconnectedAt', T],
    ['A', 'rooms/M1/approval/decisions/1', 'rejected'], ['B', 'chats/A_B/m1/status', 'read'],
    ['A', 'openRooms/d/4/R2', { t: T, u: 'A' }],   // 3.3ج-5ب
  ];
  const refused = legit.filter(([uid, p, v]) => !ok(uid, p, v)).map(([uid, p]) => `${p} ← ${uid}`);
  // 3.3ج-5ج: العمر بتذكرته كتابةٌ واحدة متعددة المسارات
  const SVX = { '.sv': 'timestamp' };
  for (const [uid, code, tok] of [['B', 'R1', 'tokNew1'], ['A', 'M1', 'tokNew2']]) {
    const w = [['roomAge/' + code, { t: SVX, k: tok }], ['ageList/' + tok, SVX], ['ageCode/' + tok, code]];
    if (!checkWrite(NEW, w, { uid, root: base, now: T }).ok) refused.push(`roomAge/${code} + ${tok} ← ${uid}`);
  }
  r.ok(refused.length === 0, `كتابة مشروعة رُفضت على شجرة المسح: ${refused.join('، ')}`);
  return r;
}

// ── 3.3هـ: دلالة المقارنة كما في محرّك Google (من الإعادة على الـEmulator، 2026-12-01) ─────────────────────────
// عند Google: المقارنة < > <= >= بين قيمتين ليستا رقمين أو نصين من النوع نفسه (null، نص برقم، منطقي) خطأ يُسقط القاعدة كلها.
// في سلسلة && الخطأ = false (رفض في الحالتين)؛ أما تحت ! أو يسار || أو شرط ?: فالخطأ يرفض حيث كان false سيسمح — كل مقارنة
// هناك يجب أن تكون معاملاتها مضمونة النوع. القائمة المعتمدة أدناه بالسبب؛ مقارنة جديدة في موضع كهذا تُفشل الفحص حتى تُراجع.
const RR36 = "root.child('rooms').child($code)";
const risky36 = {};
for (const k of ['1', '2', '3', '4']) {
  const aw = `${RR36}.child('away').child('${k}')`, bud = `${RR36}.child('clock').child('budget').child('${k}')`, el = `(now - ${aw}.val())`;
  const why = '3.6أ: away.isNumber() (وbudget.isNumber()) قبلها في الشرط نفسه';
  // 3.6ب: المهلة كاملة (30 للجميع، أو الرصيد إن قلّ) — لا نصفها ولا 20 للجماعي
  for (const x of [' >= 30000', ` >= ${bud}.val()`]) {
    risky36[`/rooms/$code/result/.validate|${el}${x}`] = why;
    risky36[`/rooms/$code/players/$uid/.validate|${el}${x}`] = why;
  }
  // المراجعة #1: لا غياب لمن نبض بعد علامته — t.isNumber() يسارها (|| قصيرة) وaway.isNumber() قبلها في الشرط نفسه
  const after = `root.child('live').child($code).child('${k}').child('t').val() < ${aw}.val()`;
  risky36[`/rooms/$code/result/.validate|${after}`] = '3.6أ (المراجعة #1): live t.isNumber() يسارها وaway.isNumber() قبلها';
  risky36[`/rooms/$code/players/$uid/.validate|${after}`] = '3.6أ (المراجعة #1): live t.isNumber() يسارها وaway.isNumber() قبلها';
  if (k === '4') continue;   // آخر بديل في سلسلة || (المقعد 4 لنفاد الوقت) ليس يسار || — لا يُعدّ
  const c = `${RR36}.child('clock')`, exp = `(${c}.child('turnStartAt').val() + ${c}.child('banks').child('${k}').val() * 1000)`;
  risky36[`/rooms/$code/result/.validate|now >= ${exp}`] = '3.6أ: turnStartAt.isNumber() وbanks.isNumber() قبلها';
  risky36[`/rooms/$code/result/.validate|root.child('live').child($code).child('${k}').child('t').val() >= ${exp}`] = '3.6أ: live t.isNumber() قبلها';
  risky36[`/rooms/$code/players/$uid/.validate|now >= ${exp}`] = '3.6أ: turnStartAt.isNumber() وbanks.isNumber() قبلها';
  risky36[`/rooms/$code/players/$uid/.validate|root.child('live').child($code).child('${k}').child('t').val() >= ${exp}`] = '3.6أ: live t.isNumber() قبلها';
}
const APPROVED_RISKY = {
  ...risky36,
  "/rooms/$code/clock/banks/$n/.validate|newData.val() <= (root.child('rooms').child($code).child('cfg').child('rows').val() === 3 ? 120 : (root.child('rooms').child($code).child('cfg').child('rows').val() === 4 ? 180 : (root.child('rooms').child($code).child('cfg').child('rows').val() === 5 ? 240 : (root.child('rooms').child($code).child('cfg').child('rows').val() === 6 ? 300 : 180))))": "3.8أ: newData.isNumber() أول الشرط، والبنك المبدئي رقم حرفي",
  "/rooms/$code/clock/banks/$n/.validate|newData.val() <= data.val()": "3.8أ: newData.isNumber() أول الشرط وdata.isNumber() قبلها",
  "/rooms/$code/clock/banks/$n/.validate|newData.val() <= data.val() + 5": "3.8أ: newData.isNumber() أول الشرط وdata.isNumber() قبلها",
  "/rooms/$code/clock/banks/$n/.validate|newData.val() >= data.val() - 5": "3.8أ: newData.isNumber() أول الشرط وdata.isNumber() قبلها",
  "/rooms/$code/result/.validate|newData.parent().child('cfg').child('rows').val() < 3": "3.8أ: cfg.rows رقم في كل غرفة (.validate isNumber)، وغرفة بلا cfg لا تُلعب",
  "/rooms/$code/result/.validate|newData.parent().child('cfg').child('rows').val() > 6": "3.8أ: cfg.rows رقم في كل غرفة (.validate isNumber)، وغرفة بلا cfg لا تُلعب",
  "/log/$code/$n/.validate|$n.length <= 16": "3.8أ: طول المفتاح رقم دائماً",
  '/users/$uid/lastRead/$key/.validate|newData.val() >= data.val()': 'newData.isNumber() قبلها، و!data.isNumber() قبلها في ||',
  "/rooms/$code/.write|root.child('roomAge').child($code).child('t').val() > now - 3600000": "isNumber() على العمر قبلها مباشرة (ج-6)",
  "/rooms/$code/.write|newData.child('players').child(auth.uid).child('num').val() <= data.child('maxPlayers').val()": 'فرع الانضمام الجماعي: ما بعده فرع الحذف (!newData.exists()) لا يصدق مع وجود اللاعب — الخطأ والرفض سواء',
  "/rooms/$code/.write|data.child('createdAt').val() < now - 3600000": "!data.child('createdAt').exists() قبلها، وcreatedAt رقم دائماً (.validate isNumber)",
  "/rooms/$code/.write|root.child('roomAge').child($code).child('t').val() < now - 3600000": 'isNumber() على العمر قبلها مباشرة',
  "/openRooms/$kind/$rows/$code/.write|newData.parent().parent().parent().parent().child('roomAge').child($code).child('t').val() > now - 3600000": 'isNumber() على العمر قبلها مباشرة',
  "/openRooms/$kind/$rows/$code/.write|data.child('t').val() < now - 3600000": "t إلزامي ورقم في كل مدخل (.validate hasChildren(['t','u']) وt isNumber)",
};
export function rulesComparisonSemantics() {
  const r = checker("3.3هـ: دلالة القواعد كمحرّك Google — مقارنة null أو نص برقم خطأ يرفض، == صارمة، null + نص خطأ، والمقارنات تحت ! ويسار || و?: كلها مضمونة النوع");
  // المحرّك نفسه (ما أثبتته الإعادة على الـEmulator)
  const W = (w, v, root = null) => checkWrite({ rules: { p: { '.write': w } } }, [['p', v]], { uid: 'u', root, now: 1 }).ok;
  r.ok(!W("!(data.child('t').val() > 5)", 1) && !W("data.child('t').val() > 5 || newData.val() === 1", 1) && !W('!(newData.val() > 5)', 'abc'),
    'Google: !(null > 5) و(null > 5 || صحيح) و!(نص > رقم) — مرفوضة (خطأ)، كما أثبت الـEmulator');
  r.ok(!W("data.child('t').val() < 5", 1), 'null < 5 لم تعد true (JS يحوّل null إلى 0)');
  r.ok(W("newData.val() === 1 || data.child('t').val() > 5", 1) && W("!(newData.val() === 2 && data.child('t').val() > 5)", 1)
    && W("newData.val() === 1 ? true : data.child('t').val() > 5", 1), 'التقصير: ما لا يُقيَّم لا يخطئ');
  r.ok(W('newData.val() > 5', 6) && W("newData.val() > 'abc'", 'abd') && W('newData.val() <= now + 1', 2), 'رقم برقم ونص بنص كما كانا');
  // الجولة الثانية: == و!= صارمتان، وnull + نص خطأ، ورقم + نص يُوصل، ومقارنة < > مع true/false/null حرفياً لا تُحفظ
  r.ok(!W('newData.val() == 1', '1') && W("newData.val() != '1'", 1) && W('newData.val() == 5', 5) && W("data.child('t').val() == null", 1),
    "== و!= صارمتان كـGoogle (لا '1' == 1)");
  r.ok(!W("newData.val() === data.child('t').val() + 'x'", 'nullx') && W("newData.val() === 1 + 'a'", '1a'), "null + 'x' خطأ، و1 + 'a' = '1a'");
  // الجولة الثالثة: true + 'x' ليست 'truex' عند Google — + لرقم ونص فقط، ومنطقي أو كائن خطأ (حتى تحت != فلا يُقبل أي نص)
  r.ok(!W("newData.val() === root.child('b').val() + 'x'", 'truex', { b: true }) && !W("root.child('b').val() + 'x' != 'zz'", 1, { b: true })
    && !W("root.child('b').val() + 1 != -1", 1, { b: false }) && !W("root.child('o').val() + 'x' != 'zz'", 1, { o: { a: 1 } })
    && W("newData.val() === 'a' + 1", 'a1') && W('newData.val() === 2 + 3', 5),
    "+ مع منطقي أو كائن خطأ كـGoogle؛ 'a' + 1 = 'a1' و2 + 3 = 5");
  // 3.6أ: - و* و/ لأرقام فقط (null أو نص خطأ يرفض) — قواعد الحضور تحسب "(now - away) * 2"؛ جواب Google في الجولة الخامسة من الحزمة
  r.ok(W('newData.val() === 2 * 3', 6) && W('newData.val() === 7 / 2', 3.5) && W('newData.val() === 1 + 2 * 3', 7) && W('newData.val() === -1', -1)
    && W('newData.val() >= now - 5', 0), 'الحساب برقمين كما هو (ضرب وقسمة وأولوية وسالب)');
  r.ok(!W("!((now - data.child('t').val()) * 2 >= 5)", 1) && !W("data.child('t').val() * 2 != 7 || newData.val() === 1", 1)
    && !W("newData.val() - 1 != 0", 'a') && !W("!(data.child('t').val() / 2 > 1)", 1),
    'null أو نص في - و* و/ خطأ يرفض (JS كان يحسبها: now - null = now)');
  let saved = true; try { W('!(newData.val() > false)', true); } catch { saved = false; }
  r.ok(!saved, 'قاعدة تقارن < > مع false حرفياً تُرفض كما يرفض Google حفظها');
  // مواضع الخطر في القواعد المنشورة
  const acorn = (await_acorn());
  const exprs = [];
  (function walk(n, p) { if (n && typeof n === 'object') for (const [k, v] of Object.entries(n)) { if (['.read', '.write', '.validate'].includes(k) && typeof v === 'string') exprs.push([p + '/' + k, v]); else walk(v, p + '/' + k); } })(JSON.parse(fs.readFileSync(RULES_FILE, 'utf8')).rules, '');
  let total = 0; const found = new Map();
  // 3.6أ (حزمة r6): كل قاعدة تعبير واحد كامل — قوس زائد في آخرها تجاهله المحلّل هنا ورفض Google تحميل الملف كله
  const partial = exprs.filter(([p, e]) => { try { const a = acorn.parseExpressionAt(e, 0, { ecmaVersion: 2020 }); return !!e.slice(a.end).trim(); } catch { return true; } });
  r.ok(partial.length === 0, `قاعدة لا تُقرأ كتعبير واحد كامل (نص أو قوس بعد نهايتها — Google يرفض الملف كله): ${partial.map(([p]) => p).join(' | ')}`);
  for (const [p, e] of exprs) {
    const visit = (n, risky) => {
      if (!n || typeof n !== 'object') return;
      if (n.type === 'BinaryExpression' && ['<', '>', '<=', '>='].includes(n.operator)) { total++; if (risky) { const k = p + '|' + e.slice(n.start, n.end); found.set(k, (found.get(k) || 0) + 1); } }
      if (n.type === 'UnaryExpression' && n.operator === '!') return visit(n.argument, true);
      if (n.type === 'LogicalExpression' && n.operator === '||') { visit(n.left, true); return visit(n.right, risky); }
      if (n.type === 'ConditionalExpression') { visit(n.test, true); visit(n.consequent, risky); return visit(n.alternate, risky); }
      for (const [k, v] of Object.entries(n)) if (!['type', 'start', 'end'].includes(k)) { if (Array.isArray(v)) v.forEach(x => visit(x, risky)); else if (v && typeof v === 'object' && v.type) visit(v, risky); }
    };
    visit(acorn.parseExpressionAt(e, 0, { ecmaVersion: 2020 }), false);
  }
  const unknown = [...found.keys()].filter(k => !APPROVED_RISKY[k]);
  r.ok(total >= 100, `مقارنات في القواعد: ${total}`);
  r.ok(unknown.length === 0, `مقارنة جديدة تحت ! أو يسار || أو ?: — تأكد أن معاملاتها رقم/نص دائماً ثم أضفها لـAPPROVED_RISKY بالسبب: ${unknown.join(' || ')}`);
  r.ok(Object.keys(APPROVED_RISKY).every(k => found.has(k)), 'كل مقارنة في القائمة المعتمدة ما زالت في القواعد (القائمة لا تبقى قديمة)');
  return r;
}
function await_acorn() { return createRequire(import.meta.url)('acorn'); }

// ── 3.6أ: الحضور في المباراة — النبض والغياب ومهلته ورصيده والساعة الموقوفة والنتيجة الواحدة، كما تتحقق منها القواعد ──
export function rules36() {
  const r = checker('3.6أ: النبض لصاحب المقعد، والغياب بعد 9 ثوانٍ بلا نبض، والعودة بخصم الرصيد، والنتيجة مرة واحدة بسببها (غياب/إعلان/نفاد وقت/انسحاب/طبيعية)');
  let NEW;
  try { NEW = load(RULES_FILE); } catch (e) { r.ok(false, 'database.rules.json: ' + e.message); return r; }
  const NOW = 1_900_000_000_000;
  const T = (uid, writes, root, now = NOW) => checkWrite(NEW, writes, { uid, root, now }).ok;
  const mk = ({ clock = {}, live = undefined, away = undefined, status = 'playing', extra = {} } = {}) => {
    const room = { cfg: { rows: 4, cols: 4 }, status, p1name: 'أ', p1uid: 'A', p2name: 'ب', p2uid: 'B', createdAt: NOW - 60_000, public: false, pv: PV, p2pv: PV,
      move: { key: '', by: 0, seq: 0 },
      clock: { banks: { 1: 180, 2: 180 }, currentPlayer: 1, turnStartAt: NOW - 5000, startedAt: NOW - 30_000, budget: { 1: 90000, 2: 90000 }, ...clock }, ...extra };
    if (away) room.away = away;
    return { users: { A: { session: sessOf('A') }, B: { session: sessOf('B') }, V: { session: sessOf('V') } },
      rooms: { R1: room }, live: { R1: live === undefined ? { 1: { t: NOW - 1000, s: SID.A }, 2: { t: NOW - 1000, s: SID.B } } : live } };
  };
  const fin = (res) => [['rooms/R1/result', { at: NOW, ...res }], ['rooms/R1/status', 'finished']];
  // ── النبض ──
  const base = mk();
  r.ok(T('A', [['live/R1/1', { t: NOW, s: SID.A }]], base) && T('B', [['live/R1/2', { t: NOW, s: SID.B }]], base), 'نبض صاحب المقعد مرفوض');
  r.ok(!T('A', [['live/R1/2', { t: NOW, s: 'x' }]], base) && !T('V', [['live/R1/1', { t: NOW, s: 'x' }]], base), 'نبض باسم مقعد غيري (أو من غريب) قُبل');
  r.ok(!T('A', [['live/R1/1', { t: NOW - 60_000, s: SID.A }]], base) && !T('A', [['live/R1/1', { t: NOW, s: SID.A, junk: 1 }]], base)
    && !T('A', [['live/R1/1', { t: NOW, s: 'x'.repeat(33) }]], base), 'نبض بوقت ليس وقت الخادم أو بحقل غريب أو معرّف طويل قُبل');
  r.ok(T('A', [['live/R1/1', null]], base) && !T('V', [['live/R1', null]], base) && !T('V', [['live/R1/2', null]], base), 'محو نبضي رُفض، أو غريب محا نبض غرفة قائمة');
  const finished = mk({ status: 'finished' });
  // 2ب: لاعبها يمحوها مع نبضها، والمنظّف بعد ساعة؛ وغريب لا يمحو المنتهية للتوّ
  r.ok(T('A', [['rooms/R1', null], ['live/R1', null]], finished) && T('V', [['rooms/R1', null], ['live/R1', null]], finished, NOW + 2 * 3600_000),
    'التنظيف (أو لاعبها) لا يمحو نبض غرفة مع غرفتها');
  r.ok(!T('V', [['rooms/R1', null], ['live/R1', null]], finished), '2ب: غريب محا غرفة انتهت للتوّ مع نبضها');
  r.ok(canRead(NEW, 'live/R1', { uid: 'V', root: base, now: NOW }) && !canRead(NEW, 'live', { uid: 'V', root: base, now: NOW }), 'النبض يُقرأ بالكود وحده (لا القائمة كلها — لا تُكشف أرقام الغرف)');
  // ── علامة الغياب ──
  const gone2 = mk({ live: { 1: { t: NOW - 1000, s: 'a' } } }), stale2 = mk({ live: { 1: { t: NOW - 1000, s: 'a' }, 2: { t: NOW - 10_000, s: 'b' } } });
  r.ok(T('A', [['rooms/R1/away/2', NOW]], gone2) && T('A', [['rooms/R1/away/2', NOW]], stale2), 'غياب لنبض ممحو أو أقدم من 9 ثوانٍ رُفض');
  r.ok(!T('A', [['rooms/R1/away/2', NOW]], base), 'غياب لخصم نبضه حديث قُبل');
  r.ok(!T('A', [['rooms/R1/away/2', NOW]], mk({ clock: { startedAt: NOW - 5000 }, live: { 1: { t: NOW, s: 'a' } } })), 'غياب في أول 9 ثوانٍ من البدء قُبل');
  // (الدور لباسل: غياب أحمد لا يحتاج إيقاف ساعة — فالرفض لأنه غيابه هو وحده؛ طفرة R6 نجت حين كان الدور له)
  r.ok(!T('A', [['rooms/R1/away/1', NOW]], mk({ clock: { currentPlayer: 2 }, live: {} })) && T('B', [['rooms/R1/away/1', NOW]], mk({ clock: { currentPlayer: 2 }, live: {} }))
    && !T('V', [['rooms/R1/away/2', NOW]], gone2), 'غيابي أنا (أو من غريب) قُبل');
  r.ok(!T('A', [['rooms/R1/away/2', NOW - 5000]], gone2) && !T('A', [['rooms/R1/away/2', NOW]], mk({ live: { 1: { t: NOW, s: 'a' } }, away: { 2: NOW - 3000 } })),
    'غياب بوقت ليس وقت الخادم، أو فوق علامة قائمة، قُبل');
  r.ok(!T('A', [['rooms/R1/away/2', NOW]], mk({ status: 'finished', live: { 1: { t: NOW, s: 'a' } } })), 'غياب في مباراة منتهية قُبل');
  // الساعة الموقوفة: مع غياب صاحب الدور فقط
  const turn2 = (o = {}) => mk({ clock: { currentPlayer: 2, ...o }, live: { 1: { t: NOW - 1000, s: 'a' } } });
  r.ok(T('A', [['rooms/R1/away/2', NOW], ['rooms/R1/clock/pausedAt', NOW], ['rooms/R1/clock/banks/2', 176]], turn2()), 'إيقاف ساعة الغائب صاحب الدور رُفض');
  r.ok(!T('A', [['rooms/R1/clock/pausedAt', NOW]], turn2()) && !T('A', [['rooms/R1/away/2', NOW], ['rooms/R1/clock/pausedAt', NOW]], mk({ live: { 1: { t: NOW, s: 'a' } } })),
    'إيقاف بلا غياب صاحب الدور (أو لغائب ليس الدور له) قُبل');
  r.ok(T('A', [['rooms/R1/clock/turnStartAt', NOW]], base) && !T('A', [['rooms/R1/clock/turnStartAt', NOW - 100_000]], base), 'بداية الدور بغير وقت الخادم قُبلت (أو بوقته رُفضت)');
  // ── العودة: تُمحى العلامة ويُخصم من الرصيد ما غاب فعلاً ──
  const away20 = mk({ away: { 2: NOW - 20_000 } });
  r.ok(T('B', [['rooms/R1/away/2', null], ['rooms/R1/clock/budget/2', 70_000]], away20) && T('A', [['rooms/R1/away/2', null], ['rooms/R1/clock/budget/2', 74_000]], away20),
    'عودة بخصمٍ بقدر الغياب (أو أقل منه بفرق ساعة) رُفضت');
  r.ok(!T('B', [['rooms/R1/away/2', null]], away20) && !T('B', [['rooms/R1/away/2', null], ['rooms/R1/clock/budget/2', 76_000]], away20),
    'محو علامة الغياب بلا خصم (أو بخصم أقل من الغياب بأكثر من 5 ثوانٍ) قُبل');
  r.ok(!T('A', [['rooms/R1/away/2', null], ['rooms/R1/clock/budget/2', 60_000]], away20), 'خصمٌ يتجاوز الغياب الفعلي (يصفّر رصيد الخصم) قُبل');
  r.ok(T('B', [['rooms/R1/away/2', null], ['rooms/R1/clock/budget/2', 0]], mk({ away: { 2: NOW - 20_000 }, clock: { budget: { 1: 90000, 2: 10_000 } } })), 'رصيد نفد (صفر) رُفض');
  r.ok(!T('B', [['rooms/R1/clock/budget/2', 90_000 - 1]], base) && !T('B', [['rooms/R1/clock/budget/2', 95_000]], mk({ clock: { budget: { 1: 90000, 2: 80_000 } } })),
    'رصيد يتغيّر بلا عودة (أو يرتفع) قُبل');
  const noClock = (() => { const b = mk(); delete b.rooms.R1.clock; return b; })();
  r.ok(T('A', [['rooms/R1/clock', { banks: { 1: 180, 2: 180 }, currentPlayer: 1, turnStartAt: NOW, startedAt: NOW, budget: { 1: 90000, 2: 90000 } }]], noClock)
    && !T('A', [['rooms/R1/clock', { banks: { 1: 180 }, currentPlayer: 1, turnStartAt: NOW, startedAt: NOW, budget: { 1: 80000 } }]], noClock),
    'تهيئة الساعة برصيد 90 ثانية رُفضت (أو برصيد آخر قُبلت)');
  r.ok(!T('A', [['rooms/R1/clock/startedAt', NOW]], base), 'بدء المباراة يُعاد كتابته');
  // ── النتيجة ──
  r.ok(T('B', fin({ reason: 'resign', by: 2, loser: 2, winner: 1, s: SID.B }), base) && !T('A', fin({ reason: 'resign', by: 1, loser: 2, s: SID.A }), base), 'انسحاب صاحبه رُفض، أو انسحاب باسم غيره قُبل');
  r.ok(!T('B', [['rooms/R1/result', { reason: 'resign', by: 2, loser: 2, at: NOW }]], base), 'نتيجة بلا "منتهية" معها قُبلت');
  r.ok(!T('A', fin({ reason: 'natural', by: 2 }), base) && !T('A', [['rooms/R1/result', { reason: 'natural', by: 1, at: NOW - 1 }], ['rooms/R1/status', 'finished']], base), 'نتيجة باسم مقعد غير كاتبها، أو بوقت غير وقت الخادم، قُبلت');
  // (الغائب بلا نبض بعد علامته: نبضه ممحو أو أقدم منها)
  r.ok(T('A', fin({ reason: 'absence', by: 1, loser: 2, winner: 1 }), mk({ away: { 2: NOW - 31_000 }, live: { 1: { t: NOW - 1000, s: 'a' } } }))
    && T('A', fin({ reason: 'absence', by: 1, loser: 2, winner: 1 }), mk({ away: { 2: NOW - 31_000 }, live: { 1: { t: NOW - 1000, s: 'a' }, 2: { t: NOW - 40_000, s: 'b' } } }))
    && !T('A', fin({ reason: 'absence', by: 1, loser: 2 }), mk({ away: { 2: NOW - 20_000 }, live: { 1: { t: NOW - 1000, s: 'a' } } })), 'فوز بالغياب: بعد المهلة رُفض، أو قبلها قُبل');
  r.ok(T('A', fin({ reason: 'absence', by: 1, loser: 2 }), mk({ away: { 2: NOW - 11_000 }, clock: { budget: { 1: 90000, 2: 10_000 } }, live: { 1: { t: NOW - 1000, s: 'a' } } })), 'المهلة الفعلية (رصيد أقل من المهلة) لم تُحترم');
  r.ok(!T('B', fin({ reason: 'absence', by: 2, loser: 2 }), mk({ away: { 2: NOW - 31_000 } })) && !T('A', fin({ reason: 'absence', by: 1, loser: 2 }), base),
    'غياب يعلنه الغائب نفسه، أو بلا علامة غياب، قُبل');
  // 3.6ب (قرار 3، 2026-12-12): لا "أعلن النتيجة الآن" — سبب "declare" مرفوض في كل حال، والغياب لا يُقبل قبل المهلة الفعلية كاملة
  r.ok(!T('A', fin({ reason: 'declare', by: 1, loser: 2 }), mk({ away: { 2: NOW - 16_000 }, live: { 1: { t: NOW - 1000, s: 'a' } } }))
    && !T('A', fin({ reason: 'declare', by: 1, loser: 2 }), mk({ away: { 2: NOW - 40_000 }, live: { 1: { t: NOW - 1000, s: 'a' } } }))
    && !T('A', fin({ reason: 'absence', by: 1, loser: 2 }), mk({ away: { 2: NOW - 16_000 }, live: { 1: { t: NOW - 1000, s: 'a' } } }))
    && !T('A', fin({ reason: 'absence', by: 1, loser: 2 }), mk({ away: { 2: NOW - 6000 }, clock: { budget: { 1: 90000, 2: 10_000 } }, live: { 1: { t: NOW - 1000, s: 'a' } } })),
    'نتيجة "أعلن الآن" (declare) قُبلت، أو غياب قبل مهلته الفعلية كاملة (3.6ب: بلا زر)');
  const exp = (o) => mk({ clock: { currentPlayer: 2, turnStartAt: NOW - 7000, banks: { 1: 180, 2: 6 }, ...o.clock }, live: o.live || { 1: { t: NOW - 500, s: 'a' }, 2: { t: NOW - 500, s: 'b' } } });
  r.ok(T('A', fin({ reason: 'timeout', by: 1, loser: 2 }), exp({})) && T('B', fin({ reason: 'timeout', by: 2, loser: 2 }), exp({})), 'نفاد وقت حقيقي (صاحبه حاضر) رُفض');
  r.ok(!T('A', fin({ reason: 'timeout', by: 1, loser: 2 }), exp({ live: { 1: { t: NOW, s: 'a' }, 2: { t: NOW - 2000, s: 'b' } } })), 'نفاد وقت وصاحبه غاب قبله (آخر نبض قبل النفاد) قُبل');
  r.ok(!T('A', fin({ reason: 'timeout', by: 1, loser: 2 }), exp({ clock: { pausedAt: NOW - 3000 } })) && !T('A', fin({ reason: 'timeout', by: 1, loser: 2 }), exp({ clock: { banks: { 1: 180, 2: 10 } } }))
    && !T('B', fin({ reason: 'timeout', by: 2, loser: 1 }), exp({})), 'نفاد وقت والساعة موقوفة، أو قبل نفاده، أو لغير صاحب الدور، قُبل');
  const done = mk({ status: 'finished', extra: { result: { reason: 'natural', by: 1, at: NOW - 5000 } } });
  r.ok(!T('B', fin({ reason: 'resign', by: 2, loser: 2 }), done) && !T('B', [['rooms/R1/result', null]], done) && !T('B', [['rooms/R1/status', 'playing']], done),
    'نتيجة ثانية، أو محو النتيجة، أو إرجاع المباراة "جارية"، قُبل');
  // بيانات غير متّسقة (نتيجة وحالة "جارية" معاً — بيانات قديمة أو كتابة إدارية): النتيجة تبقى مرة واحدة (طفرة R12 نجت بدون هذا)
  const odd = mk({ extra: { result: { reason: 'natural', by: 1, at: NOW - 5000 } } });
  r.ok(!T('B', fin({ reason: 'resign', by: 2, loser: 2 }), odd) && !T('A', fin({ reason: 'natural', by: 1 }), odd),
    'نتيجة فوق نتيجة موجودة (والحالة "جارية") قُبلت');
  r.ok(!T('A', [['rooms/R1/status', 'finished']], base) && T('A', [['rooms/R1/status', 'finished'], ['rooms/R1/abortedBy', 1]], base)
    && T('A', [['rooms/R1/status', 'finished']], noClock), 'إنهاء ثنائية بدأت بلا نتيجة قُبل (أو إلغاء قبل البدء رُفض)');
  // ── startedWith (M7): مرة واحدة، وكل مدخل لجالس فعلي بمقعده؛ ومن أُزيل مقعده لحظة البدء يستعيده برقمه وحده ──
  const lob = { rooms: { M1: { cfg: { rows: 4, cols: 4 }, status: 'lobby', multi: true, maxPlayers: 3, hostUid: 'A', pv: PV, createdAt: NOW - 60_000, turn: 1,
    move: { key: '', by: 0, seq: 0 }, playerCount: 2, players: { A: { name: 'أ', num: 1, active: true }, B: { name: 'ب', num: 2, active: true, pv: PV } } } } };
  const start = (sw) => [['rooms/M1/status', 'playing'], ['rooms/M1/startedWith', sw]];
  r.ok(T('A', start({ A: 1, B: 2 }), lob), 'بدء مع startedWith للجالسين رُفض');
  r.ok(!T('A', start({ A: 1, B: 2, X: 3 }), lob) && !T('A', start({ A: 1, B: 3 }), lob), 'startedWith بغريب أو برقم غير مقعده قُبل');
  const started = JSON.parse(JSON.stringify(lob)); started.rooms.M1.status = 'playing'; started.rooms.M1.startedWith = { A: 1, B: 2 };
  r.ok(!T('A', [['rooms/M1/startedWith/X', 3]], started) && !T('A', [['rooms/M1/startedWith/B', 3]], started), 'startedWith تغيّر بعد البدء (أُضيف غريب أو تبدّل رقم)');
  const lost = JSON.parse(JSON.stringify(started)); delete lost.rooms.M1.players.B;
  r.ok(T('B', [['rooms/M1/players/B', { name: 'ب', num: 2, active: true }]], lost) && !T('B', [['rooms/M1/players/B', { name: 'ب', num: 3, active: true }]], lost)
    && !T('X', [['rooms/M1/players/X', { name: 'س', num: 3, active: true }]], lost), 'استعادة المقعد برقمه رُفضت، أو برقم آخر (أو لغريب) قُبلت');
  // ── سجل الحركات: لا حركة بعد النهاية — إلا الأخيرة مع نتيجتها ──
  r.ok(T('A', [['rooms/R1/moves/0003', { key: 'h', by: 1, seq: 1, s: SID.A }], ...fin({ reason: 'natural', by: 1, scores: { 1: 5, 2: 4 } })], base)
    && !T('A', [['rooms/R1/moves/0003', { key: 'h', by: 1, seq: 1, s: SID.A }]], done), 'الحركة الأخيرة مع نتيجتها رُفضت، أو حركة بعد النهاية قُبلت');
  return r;
}

// ── المراجعة المستقلة لـ3.6أ: ما لا يغيّره لاعب في مباراة بدأت (كتابات المراجِع — كانت كلها تُقبل) ──
export function rules36Review() {
  const r = checker('3.6أ (المراجعة): لا غياب لمن نبض بعد علامته، والساعة ورصيدها والمقاعد والحالة لا تُمحى ولا تُبدَّل، والساعة موقوفة ما دام صاحب الدور غائباً فقط، والعودة الموقوفة تدفع ثواني الاكتشاف');
  let NEW;
  try { NEW = load(RULES_FILE); } catch (e) { r.ok(false, 'database.rules.json: ' + e.message); return r; }
  const NOW = 1_900_000_000_000;
  const T = (uid, writes, root, now = NOW) => checkWrite(NEW, writes, { uid, root, now }).ok;
  const L1 = { 1: { t: NOW - 500, s: SID.A } }, L12 = { 1: { t: NOW - 500, s: SID.A }, 2: { t: NOW - 500, s: SID.B } };
  const U = { A: { session: sessOf('A') }, B: { session: sessOf('B') }, C: { session: sessOf('C') } };
  const mk = ({ clock = {}, live = L12, away, status = 'playing', extra = {} } = {}) => {
    const room = { cfg: { rows: 4, cols: 4 }, status, p1name: 'أ', p1uid: 'A', p2name: 'ب', p2uid: 'B', createdAt: NOW - 60_000, public: false, pv: PV, p2pv: PV,
      move: { key: '', by: 0, seq: 0 }, turn: 1,
      clock: { banks: { 1: 180, 2: 180 }, currentPlayer: 1, turnStartAt: NOW - 5000, startedAt: NOW - 30_000, budget: { 1: 90000, 2: 90000 }, ...clock }, ...extra };
    if (away) room.away = away;
    return { users: U, rooms: { R1: room }, live: { R1: live } };
  };
  const fin = (res) => [['rooms/R1/result', { at: NOW, ...res }], ['rooms/R1/status', 'finished']];
  const base = mk();
  // #1 عاد ينبض بعد علامة غيابه (وكتابة عودته متأخرة أو مرفوضة): لا فوز بغيابه
  r.ok(!T('A', fin({ reason: 'absence', by: 1, loser: 2, winner: 1 }), mk({ away: { 2: NOW - 31_000 } }))
    && !T('A', fin({ reason: 'declare', by: 1, loser: 2 }), mk({ away: { 2: NOW - 16_000 }, live: { 1: L1[1], 2: { t: NOW - 200, s: 'b' } } })),
    'فوز بغياب لاعبٍ نبض بعد علامة غيابه قُبل');
  // #2 الساعة: البدء والرصيد لا يُمحيان ولا يُنشأ رصيد بعد البدء
  r.ok(!T('B', [['rooms/R1/clock/startedAt', null]], base) && !T('B', [['rooms/R1/clock', null]], base), 'محو بدء المباراة (أو الساعة كلها) قُبل');
  r.ok(!T('B', [['rooms/R1/clock/budget/2', null]], base) && !T('A', [['rooms/R1/clock/budget/2', null]], mk({ away: { 2: NOW - 12_000 }, live: L1 }))
    && !T('B', [['rooms/R1/clock/budget', null]], base), 'محو رصيد غياب في مباراة جارية قُبل');
  r.ok(!T('B', [['rooms/R1/clock/budget/2', 90000]], mk({ clock: { budget: { 1: 90000 } } })), 'رصيد غياب جديد بعد البدء قُبل');
  // #3 المقاعد لأصحابها
  r.ok(!T('A', [['rooms/R1/p2uid', 'A']], base) && !T('B', [['rooms/R1/p1uid', 'B']], base) && !T('A', [['rooms/R1/p2uid', null]], base), 'تبديل صاحب مقعد في مباراة جارية قُبل');
  // إعادة المراجعة N1: قبل أن تُكتب الساعة أيضاً (بين الانضمام وتهيئة المضيف) — لا تبديل مقعد ولا رجوع للانتظار
  const noClk = (() => { const b = mk(); delete b.rooms.R1.clock; return b; })();
  r.ok(!T('A', [['rooms/R1/p2uid', 'A']], noClk) && !T('A', [['rooms/R1/status', 'waiting']], noClk)
    && T('A', [['rooms/R1/status', 'finished'], ['rooms/R1/abortedBy', 1]], noClk), 'قبل الساعة: تبديل مقعد أو رجوع للانتظار قُبل (أو الإلغاء رُفض)');
  // إعادة المراجعة N2: سجل الحركات لا يُمحى في مباراة جارية (محوه كان يفتح "الإلغاء قبل أي حركة")
  r.ok(!T('B', [['rooms/R1/moves', null]], mk({ extra: { moves: { '0000': { key: 'h', by: 1, seq: 1 } } } })), 'محو سجل الحركات في مباراة جارية قُبل');
  // إعادة المراجعة R3: لاعب لا يمحو غرفة مباراة جارية (كان الخاسر يمحوها فـ"اختفت المباراة" بلا نتيجة)؛ المنتهية والمنتظرة نعم
  const waitingRoom = (() => { const b = mk({ status: 'waiting' }); b.rooms.R1.p2uid = ''; delete b.rooms.R1.clock; return b; })();
  r.ok(!T('B', [['rooms/R1', null]], base) && !T('A', [['rooms/R1', null]], noClk)
    && T('A', [['rooms/R1', null]], mk({ status: 'finished', extra: { result: { reason: 'natural', by: 1, at: NOW - 5000 } } }))
    && T('A', [['rooms/R1', null]], waitingRoom), 'محو غرفة مباراة جارية قُبل (أو محو المنتهية/المنتظرة رُفض)');
  // #5 الحالة: من "جارية" إلى "منتهية" فقط، والإلغاء قبل أي حركة فقط
  r.ok(!T('A', [['rooms/R1/status', 'waiting']], base) && !T('A', [['rooms/R1/status', 'lobby']], base), 'إرجاع مباراة بدأت إلى الانتظار قُبل');
  const moved = mk({ extra: { moves: { '0000': { key: 'h', by: 1, seq: 1 } } } });
  r.ok(!T('A', [['rooms/R1/status', 'finished'], ['rooms/R1/abortedBy', 2]], moved) && T('A', [['rooms/R1/status', 'finished'], ['rooms/R1/abortedBy', 1]], base),
    'إلغاء بعد أول حركة قُبل (أو قبلها رُفض)');
  // #10 الساعة موقوفة ⇔ صاحب الدور غائب
  const pz = mk({ clock: { currentPlayer: 2, pausedAt: NOW - 3000 }, away: { 2: NOW - 3000 }, live: L1 });
  r.ok(!T('A', [['rooms/R1/clock/pausedAt', null]], pz), 'استئناف ساعة غائبٍ ما زال غائباً قُبل');
  // (وقت الإيقاف لا يُعاد كتابته: كان يُغيَّر فلا يساوي علامة الغياب فتسقط ثواني الاكتشاف من خصم عودته — طفرة R8)
  r.ok(!T('B', [['rooms/R1/clock/pausedAt', NOW - 1]], pz) && !T('A', [['rooms/R1/clock/pausedAt', NOW - 9999]], pz), 'وقت الإيقاف أُعيدت كتابته بغير وقت الخادم');
  // (دورٌ وصله وهو غائب — خصمه صالح بالقواعد القديمة والجديدة: الرفض للإيقاف الباقي وحده)
  r.ok(!T('B', [['rooms/R1/away/2', null], ['rooms/R1/clock/budget/2', 90000 - 17_500]], mk({ clock: { currentPlayer: 2, pausedAt: NOW - 8000 }, away: { 2: NOW - 20_000 } })),
    'عودة صاحب الدور الموقوف بلا استئناف ساعته (تبقى موقوفة) قُبلت');
  const aw2 = mk({ away: { 2: NOW - 5000 }, live: L1 });
  const mv = (o) => [['rooms/R1/moves/0004', { key: 'h1', by: 1, seq: 4, s: SID.A }], ['rooms/R1/turn', 2], ['rooms/R1/clock/currentPlayer', 2], ['rooms/R1/clock/turnStartAt', NOW], ['rooms/R1/clock/banks/1', 170], ...o];
  r.ok(T('A', mv([['rooms/R1/clock/pausedAt', NOW]]), aw2) && !T('A', mv([]), aw2), 'نقل الدور لغائب: بإيقاف ساعته رُفض، أو بلا إيقاف قُبل');
  r.ok(!T('A', [['rooms/R1/away/2', NOW]], mk({ clock: { currentPlayer: 2 }, live: L1 })), 'غياب صاحب الدور بلا إيقاف ساعته قُبل');
  // #8 العودة من غياب أوقف ساعته (pausedAt = away): تدفع ثواني الاكتشاف (9) فوق الغياب؛ الدور الذي وصله وهو غائب لا يدفعها
  const pz20 = mk({ clock: { currentPlayer: 2, pausedAt: NOW - 20_000 }, away: { 2: NOW - 20_000 } });
  const ret = (b) => [['rooms/R1/away/2', null], ['rooms/R1/clock/budget/2', b], ['rooms/R1/clock/pausedAt', null], ['rooms/R1/clock/turnStartAt', NOW]];
  r.ok(T('B', ret(90000 - 26_500), pz20) && !T('B', ret(90000 - 20_000), pz20) && !T('B', ret(90000 - 30_000), pz20),
    'العودة الموقوفة: خصم الغياب + 9 ثوانٍ (بهامش) رُفض، أو بلاها قُبل، أو بأكثر قُبل');
  const later = mk({ clock: { currentPlayer: 2, pausedAt: NOW - 8000 }, away: { 2: NOW - 20_000 } });
  r.ok(T('B', ret(90000 - 17_500), later) && !T('B', ret(90000 - 26_500), later), 'دورٌ وصله وهو غائب: خصم الغياب وحده رُفض، أو زيدت ثواني الاكتشاف');
  // #4 الجماعي: رقم المقعد ثابت، والخارج لا يعود، ولا يكتب حركة، وسجل البدء باقٍ
  const M = (players = {}) => ({ users: U, rooms: { M1: { cfg: { rows: 4, cols: 4 }, status: 'playing', multi: true, maxPlayers: 3, hostUid: 'A', pv: PV, createdAt: NOW - 60_000, turn: 1,
    move: { key: '', by: 0, seq: 0 }, playerCount: 3, startedWith: { A: 1, B: 2, C: 3 },
    players: { A: { name: 'a', num: 1, active: true }, B: { name: 'b', num: 2, active: true, pv: PV }, C: { name: 'c', num: 3, active: true, pv: PV }, ...players },
    clock: { banks: { 1: 180, 2: 180, 3: 180 }, currentPlayer: 1, turnStartAt: NOW - 5000, startedAt: NOW - 30_000, budget: { 1: 90000, 2: 90000, 3: 90000 } } } },
    live: { M1: { 1: { t: NOW - 1000, s: 'a' }, 2: { t: NOW - 1000, s: 'b' }, 3: { t: NOW - 1000, s: 'c' } } } });
  r.ok(!T('C', [['rooms/M1/players/C/num', 1]], M()), 'تغيير رقم مقعدي في مباراة جارية قُبل');
  const outC = M({ C: { name: 'c', num: 3, active: false, outReason: 'dropped', outAt: NOW - 5000 } });
  r.ok(!T('C', [['rooms/M1/players/C/active', true], ['rooms/M1/players/C/outReason', null]], outC)
    && !T('C', [['rooms/M1/moves/0009', { key: 'h2', by: 3, seq: 9, s: SID.C }]], outC), 'الخارج يعود نشطاً أو يكتب حركة');
  r.ok(T('A', [['rooms/M1/moves/0009', { key: 'h2', by: 1, seq: 9, s: SID.A }]], outC), 'حركة النشط رُفضت');
  r.ok(!T('C', [['rooms/M1/startedWith', null]], M()), 'محو سجل البدء قُبل');
  const mb = M(); mb.rooms.M1.away = { 2: NOW - 21_000 }; mb.live.M1['2'] = { t: NOW - 300, s: 'b' };
  r.ok(!T('A', [['rooms/M1/players/B/active', false], ['rooms/M1/players/B/outReason', 'dropped'], ['rooms/M1/players/B/outAt', NOW]], mb), 'إخراج لاعب ("انقطع") نبض بعد علامة غيابه قُبل');
  return r;
}

// ── 3.6ب: الجلسة الواحدة (3.9) ومؤشر المباراة (قرار 5 و1.18) والأدوات في السجل، ونسخة البروتوكول 37 ──
export function rules36b() {
  const r = checker('3.6ب: الجلسة لصاحبها بوقت الخادم، والنبض والحركة بمعرّفها وحده (الصفحة التي فقدتها لا تكتب)، ومؤشر المباراة والخسارة المؤقتة بحقولهما، والأداة في السجل، وغرف 3.6أ الجارية تكمل');
  let NEW;
  try { NEW = load(RULES_FILE); } catch (e) { r.ok(false, 'database.rules.json: ' + e.message); return r; }
  const NOW = 1_900_000_000_000;
  const T = (uid, writes, root, now = NOW) => checkWrite(NEW, writes, { uid, root, now }).ok;
  const mk = ({ pv = PV, sessA = SID.A } = {}) => ({
    users: { A: { session: sessA == null ? undefined : { id: sessA, t: NOW - 5000 } }, B: { session: sessOf('B') } },
    rooms: { R1: { cfg: { rows: 4, cols: 4 }, status: 'playing', p1name: 'أ', p1uid: 'A', p2name: 'ب', p2uid: 'B', createdAt: NOW - 60_000, public: false, pv, p2pv: pv,
      move: { key: '', by: 0, seq: 0 }, turn: 1,
      clock: { banks: { 1: 180, 2: 180 }, currentPlayer: 1, turnStartAt: NOW - 5000, startedAt: NOW - 30_000, budget: { 1: 90000, 2: 90000 } } } },
    live: { R1: { 1: { t: NOW - 1000, s: SID.A }, 2: { t: NOW - 1000, s: SID.B } } },
  });
  const base = mk();
  // ── الجلسة: users/<أنا>/session = { id (8..32)، t: وقت الخادم } ──
  r.ok(T('A', [['users/A/session', { id: 'newpage001', t: NOW }]], base), 'أخذ الجلسة (معرّف الصفحة بوقت الخادم) رُفض');
  r.ok(!T('B', [['users/A/session', { id: 'newpage001', t: NOW }]], base) && !T(null, [['users/A/session', { id: 'newpage001', t: NOW }]], base),
    'غيري (أو زائر) أخذ جلستي');
  r.ok(!T('A', [['users/A/session', { id: 'short', t: NOW }]], base) && !T('A', [['users/A/session', { id: 'x'.repeat(33), t: NOW }]], base)
    && !T('A', [['users/A/session', { id: 'newpage001', t: NOW - 1000 }]], base) && !T('A', [['users/A/session', { id: 'newpage001' }]], base)
    && !T('A', [['users/A/session', { id: 'newpage001', t: NOW, x: 1 }]], base) && !T('A', [['users/A/session', { id: 12345678, t: NOW }]], base),
    'جلسة بمعرّف قصير/طويل/ليس نصاً، أو بوقت ليس وقت الخادم، أو ناقصة، أو بحقل غريب — قُبلت');
  // ── الحركة: بمعرّف الجلسة الحالية وحده ──
  r.ok(T('A', [['rooms/R1/moves/0000', { key: 'h', by: 1, seq: 1, s: SID.A }]], base), 'حركة بمعرّف جلستي رُفضت');
  r.ok(!T('A', [['rooms/R1/moves/0000', { key: 'h', by: 1, seq: 1 }]], base) && !T('A', [['rooms/R1/moves/0000', { key: 'h', by: 1, seq: 1, s: 'oldpage01' }]], base)
    && !T('A', [['rooms/R1/moves/0000', { key: 'h', by: 1, seq: 1, s: SID.B }]], base),
    'حركة بلا معرّف الجلسة، أو من صفحة فقدتها (معرّف قديم)، أو بمعرّف غيري — قُبلت');
  r.ok(!T('A', [['rooms/R1/moves/0000', { key: 'h', by: 1, seq: 1 }]], mk({ sessA: null })) && !T('A', [['rooms/R1/moves/0000', { key: 'h', by: 1, seq: 1, s: SID.A }]], mk({ sessA: null })),
    'حركة بلا جلسة مكتوبة قُبلت (null === null)');
  r.ok(!T('A', [['rooms/R1/moves/0000', { key: 'h', by: 1, seq: 1, s: 'x'.repeat(33) }]], mk({ sessA: 'x'.repeat(33) })), 'معرّف جلسة في الحركة أطول من 32 قُبل');
  // ── النبض: بمعرّف الجلسة الحالية وحده ──
  r.ok(T('A', [['live/R1/1', { t: NOW, s: SID.A }]], base) && !T('A', [['live/R1/1', { t: NOW, s: 'oldpage01' }]], base)
    && !T('A', [['live/R1/1', { t: NOW, s: SID.A }]], mk({ sessA: 'newpage01' })),
    'النبض: بمعرّف جلستي رُفض، أو من صفحة فقدت الجلسة قُبل');
  r.ok(T('A', [['live/R1/1', null]], mk({ sessA: 'newpage01' })), 'محو نبضي (أمر انقطاع صفحة قديمة — الصفحات تعيده) رُفض');
  // ── غرف 3.6أ الجارية لحظة النشر (pv 36): تكمل بلا شرط الجلسة حتى تنتهي ──
  const old = mk({ pv: 36, sessA: null });
  r.ok(T('A', [['rooms/R1/moves/0000', { key: 'h', by: 1, seq: 1 }]], old) && T('A', [['live/R1/1', { t: NOW, s: 'anypage1' }]], old),
    'غرفة 3.6أ جارية (pv 36): حركتها أو نبضها بلا جلسة رُفض');
  // ── الأداة في السجل (__pw__): الاستعمال والشراء بقيمها فقط ──
  const pw = (v, key = '__pw__') => T('A', [['rooms/R1/moves/0000', { key, by: 1, seq: 1, s: SID.A, pw: v }]], base);
  r.ok(pw('water') && pw('time_reduce') && pw('+time_reduce'), 'سجل الأداة (سمكة / قصّ وقت / شراء) رُفض');
  r.ok(!pw('gem') && !pw('+water_x') && !pw(5) && !pw('water', 'h_0_0'), 'أداة مجهولة، أو أداة مع خط، قُبلت');
  // ── مؤشر المباراة والخسارة المؤقتة (كتابة واحدة) ──
  const ptr = { c: 'R1', s: 1, m: false, h: String(NOW), k: 'o', o: 'B', t: NOW };
  const start = [['users/A/match', ptr], ['users/A/stats/online/B/name', 'ب'], ['users/A/stats/online/B/history/' + NOW, { r: 'l' }]];
  r.ok(T('A', start, base) && T('A', [['users/A/match', { c: 'M1', s: 3, m: true, h: String(NOW), k: 'm', t: NOW }], ['users/A/stats/multi/history/' + NOW, { rank: 3, players: 3, score: 0 }]], base)
    && T('A', [['users/A/match', { c: 'R1', s: 2, m: false, h: String(NOW), t: NOW }]], base), 'المؤشر مع الخسارة المؤقتة (ثنائي/جماعي) أو وحده رُفض');
  r.ok(!T('B', [['users/A/match', ptr]], base), 'غيري كتب مؤشر مباراتي');
  const bad = (o) => !T('A', [['users/A/match', { ...ptr, ...o }]], base);
  r.ok(bad({ t: NOW - 1 }) && bad({ s: 0 }) && bad({ s: 5 }) && bad({ c: 'x'.repeat(17) }) && bad({ c: '' }) && bad({ h: 'x'.repeat(16) }) && bad({ k: 'x' })
    && bad({ o: 'x'.repeat(129) }) && bad({ m: 'نعم' }) && bad({ junk: 1 }) && !T('A', [['users/A/match', { c: 'R1', s: 1, t: NOW }]], base),
    'مؤشر بوقت ليس وقت الخادم، أو مقعد خارج 1..4، أو كود/مفتاح/خصم خارج حدّه، أو نوع مجهول، أو حقل غريب، أو ناقص — قُبل');
  r.ok(T('A', [['users/A/match', null], ['users/A/stats/online/B/history/' + NOW, { r: 'w' }]], base) && T('A', [['users/A/match', null]], base),
    'النتيجة في مدخل الخسارة المؤقتة مع محو المؤشر (أو المحو وحده) رُفض');
  // ── (مراجعة H1) صفحة فقدت الجلسة لا تُنهي المباراة باسمي: الانسحاب، وإخراج مقعدي في الجماعي ──
  const fin2 = (res) => [['rooms/R1/result', { at: NOW, ...res }], ['rooms/R1/status', 'finished']];
  r.ok(T('A', fin2({ reason: 'resign', by: 1, loser: 1, winner: 2, s: SID.A }), base) && !T('A', fin2({ reason: 'resign', by: 1, loser: 1, winner: 2, s: 'oldpage01' }), base)
    && !T('A', fin2({ reason: 'resign', by: 1, loser: 1, winner: 2 }), base) && T('A', fin2({ reason: 'resign', by: 1, loser: 1, winner: 2 }), mk({ pv: 36, sessA: null })),
    'الانسحاب: بجلستي رُفض، أو من صفحة فقدتها (أو بلا معرّف) قُبل، أو في غرفة 3.6أ رُفض');
  const M = { users: { A: { session: sessOf('A') }, B: { session: sessOf('B') }, C: { session: sessOf('C') } },
    rooms: { M1: { cfg: { rows: 4, cols: 4 }, status: 'playing', multi: true, maxPlayers: 3, hostUid: 'A', pv: PV, createdAt: NOW - 60_000, turn: 1,
      move: { key: '', by: 0, seq: 0 }, playerCount: 3, startedWith: { A: 1, B: 2, C: 3 },
      players: { A: { name: 'a', num: 1, active: true }, B: { name: 'b', num: 2, active: true, pv: PV }, C: { name: 'c', num: 3, active: true, pv: PV } },
      clock: { banks: { 1: 180, 2: 180, 3: 180 }, currentPlayer: 3, turnStartAt: NOW - 200_000, startedAt: NOW - 300_000, budget: { 1: 90000, 2: 90000, 3: 90000 } } } },
    live: { M1: { 1: { t: NOW - 500, s: SID.A }, 2: { t: NOW - 500, s: SID.B }, 3: { t: NOW - 500, s: SID.C } } } };
  const out = (reason, sx) => [['rooms/M1/players/C', { name: 'c', num: 3, active: false, pv: PV, outReason: reason, outAt: NOW, ...(sx ? { s: sx } : {}) }]];
  r.ok(T('C', out('left', SID.C), M) && T('C', out('time', SID.C), M) && !T('C', out('left', 'oldpage01'), M) && !T('C', out('time', 'oldpage01'), M) && !T('C', out('left'), M),
    'إخراج مقعدي: بجلستي رُفض، أو من صفحة فقدتها (أو بلا معرّف) قُبل');
  r.ok(T('C', [['rooms/M1/players/C/name', 'c2']], M) && T('C', [['rooms/M1/players/C', null], ['rooms/M1/playerCount', 2]], (() => { const x = JSON.parse(JSON.stringify(M)); x.rooms.M1.status = 'lobby'; delete x.rooms.M1.startedWith; return x; })()),
    'تعديل مقعدي (اسم) أو مغادرة اللوبي احتاجا الجلسة');
  // ── نسخة البروتوكول ──
  r.ok(!T('A', [['rooms/R1/pv', 36]], base), 'نسخة الغرفة رجعت 36');
  return r;
}

// ── 2أ (المرحلة 2 — الأصدقاء): حالة "يشاهد" وكود المباراة في الحضور، ولا يشاهد اللاعب مباراته من حسابه ──
export function rules2a() {
  const r = checker('2أ: الحضور يقبل "يشاهد" وكود المباراة (نص 1..16) يقرؤه الأصدقاء وحدهم، ونسخة أقدم تكتب حالتها كما كانت؛ ولا يسجّل لاعبٌ نفسه مشاهداً لمباراته');
  let NEW;
  try { NEW = load(RULES_FILE); } catch (e) { r.ok(false, 'database.rules.json: ' + e.message); return r; }
  const NOW = 1_900_000_000_000;
  const SV = { '.sv': 'timestamp' };
  const T = (uid, writes, root) => checkWrite(NEW, writes, { uid, root, now: NOW }).ok;
  const R = (uid, p, root) => canRead(NEW, p, { uid, root, now: NOW });
  const users = {
    A: { name: 'أ', friends: { B: { uid: 'B', name: 'ب' } }, session: sessOf('A') },
    B: { name: 'ب', friends: { A: { uid: 'A', name: 'أ' } }, session: sessOf('B') },
    V: { name: 'غريب', session: sessOf('V') },
  };
  const base = { users };
  // ── الحضور: كما يكتبه الكود الجديد (update بالحقول، والكود أو null) ──
  const pres = (state, c) => [['users/A/presence/state', state], ['users/A/presence/lastSeen', SV], ['users/A/presence/by', 'pg01:' + state], ['users/A/presence/c', c]];
  r.ok(T('A', pres('watching', 'K7Q4M3XP'), base) && T('A', pres('playing', 'K7Q4M3XP'), base), '"يشاهد" أو "في مباراة" مع كود المباراة رُفض');
  r.ok(T('A', pres('online', null), base) && T('A', pres('playing', null), base) && T('A', pres('offline', null), base),
    'حالة بلا كود (المحو بـnull كما يكتبه الكود الجديد) رُفضت');
  r.ok(T('A', [['users/A/presence/state', 'online'], ['users/A/presence/lastSeen', SV], ['users/A/presence/by', 'old1:online']], base),
    'نسخة أقدم تكتب حالتها بلا حقل الكود رُفضت');
  r.ok(T('A', [['users/A/presence', { state: 'offline', lastSeen: SV, by: 'pg01:offline', c: null }]], base) || T('A', [['users/A/presence/state', 'offline'], ['users/A/presence/lastSeen', SV], ['users/A/presence/by', 'pg01:offline'], ['users/A/presence/c', null]], base),
    'أمر الانقطاع (غير متصل ويمحو الكود) رُفض');
  r.ok(!T('A', pres('watching', 'x'.repeat(17)), base) && !T('A', pres('watching', ''), base) && !T('A', pres('watching', 12345678), base)
    && !T('A', pres('watching', { code: 'K7Q4' }), base),
    'كود أطول من 16، أو فارغ، أو ليس نصاً — قُبل');
  r.ok(!T('A', pres('spying', null), base) && !T('A', pres('Watching', null), base), 'حالة مجهولة قُبلت');
  r.ok(!T('B', [['users/A/presence/c', 'K7Q4M3XP']], base) && !T('V', [['users/A/presence/state', 'watching']], base) && !T(null, [['users/A/presence/c', 'K7Q4M3XP']], base),
    'غيري (صديق أو غريب أو زائر) كتب في حضوري');
  const withC = JSON.parse(JSON.stringify(base)); withC.users.A.presence = { state: 'watching', lastSeen: NOW - 1000, by: 'pg01:watching', c: 'K7Q4M3XP' };
  r.ok(R('B', 'users/A/presence', withC) && R('B', 'users/A/presence/c', withC), 'الصديق لا يقرأ كود مباراة صديقه');
  r.ok(!R('V', 'users/A/presence', withC) && !R('V', 'users/A/presence/c', withC) && !R(null, 'users/A/presence/c', withC), 'الغريب أو الزائر قرأ الكود من الحضور');
  // ── المشاهدون: لا يسجّل لاعبٌ في الغرفة نفسه مشاهداً (ثنائي p1uid/p2uid، جماعي players وstartedWith) ──
  const rooms = {
    D1: { cfg: { rows: 4, cols: 4 }, status: 'playing', p1name: 'أ', p1uid: 'A', p2name: 'ب', p2uid: 'B', createdAt: NOW - 60_000, public: false, pv: PV, p2pv: PV,
      move: { key: '', by: 0, seq: 0 }, turn: 1 },
    M1: { cfg: { rows: 4, cols: 4 }, status: 'playing', multi: true, maxPlayers: 3, hostUid: 'A', pv: PV, createdAt: NOW - 60_000, turn: 1,
      move: { key: '', by: 0, seq: 0 }, playerCount: 2, startedWith: { A: 1, B: 2, C: 3 },
      players: { A: { name: 'a', num: 1, active: true }, B: { name: 'b', num: 2, active: false, pv: PV } } },
  };
  const R2 = { users: { ...users, C: { name: 'ج', session: sessOf('C') } }, rooms };
  const spec = (room, uid) => [[`rooms/${room}/spectators/${uid}/name`, 'م'], [`rooms/${room}/spectators/${uid}/at`, SV]];
  r.ok(T('V', spec('D1', 'V'), R2) && T('V', spec('M1', 'V'), R2), 'مشاهد ليس لاعباً (ثنائي أو جماعي) رُفض');
  r.ok(!T('A', spec('D1', 'A'), R2) && !T('B', spec('D1', 'B'), R2), 'لاعب في مباراة ثنائية سجّل نفسه مشاهداً لها');
  r.ok(!T('A', spec('M1', 'A'), R2) && !T('B', spec('M1', 'B'), R2), 'لاعب في مباراة جماعية (حاضر، أو خرج ومقعده باقٍ) سجّل نفسه مشاهداً لها');
  r.ok(!T('C', spec('M1', 'C'), R2), 'لاعب بدأ المباراة الجماعية وأُزيل مقعده (startedWith) سجّل نفسه مشاهداً لها');
  // لوبي جماعي (لم تبدأ — لا startedWith): الجالس فيه لا يسجّل نفسه مشاهداً
  const R4 = JSON.parse(JSON.stringify(R2));
  R4.rooms.L1 = { cfg: { rows: 4, cols: 4 }, status: 'lobby', multi: true, maxPlayers: 3, hostUid: 'A', pv: PV, createdAt: NOW - 60_000, turn: 1,
    move: { key: '', by: 0, seq: 0 }, playerCount: 1, players: { A: { name: 'a', num: 1, active: true } } };
  r.ok(!T('A', spec('L1', 'A'), R4) && T('V', spec('L1', 'V'), R4), 'الجالس في لوبي جماعي سجّل نفسه مشاهداً له (أو رُفض غريب)');
  const R3 = JSON.parse(JSON.stringify(R2)); R3.rooms.D1.spectators = { A: { name: 'م', at: NOW - 5000 } };
  r.ok(T('A', [['rooms/D1/spectators/A', null]], R3), 'محو خانة مشاهدتي (بقايا قديمة أو أمر انقطاع) رُفض لأني لاعب');
  // (مراجعة الدفعة L1) خانة مشاهد قديمة لمن صار لاعباً لا توقف كتابة الغرفة كلها (معاملات الإلغاء والإعادة والبدء)
  const whole = JSON.parse(JSON.stringify(R3.rooms.D1));
  r.ok(T('A', [['rooms/D1', whole]], R3) && T('B', [['rooms/D1', whole]], R3), 'كتابة الغرفة كلها (كما هي) رُفضت بسبب خانة مشاهد قديمة لأحد لاعبيها');
  return r;
}

// ── 2ب: الفهرس العام watch/<الكود> (يكتبه لاعبوها وحدهم لمباراة جارية: وقت بدء الساعة، والأسماء من الملف العام والمقاعد من
// الغرفة؛ يُحدّث عدد المشاهدين وحده؛ يمحوه لاعبوها أو أي أحد بعد انتهائها؛ يُقرأ أحدث 30 مرتّبة بالوقت)، وتصحيحا الغرف قبل
// القائمة: المنتهية للتوّ لا يمحوها غريب، واسم اللاعب 2 ثابت وهي جارية ──
export function rules2b() {
  const r = checker('2ب: الفهرس العام للمباريات الجارية — لا يكتبه إلا لاعبوها (أسماء الملف العام، مقاعد الغرفة، وقت بدء الساعة)، وعدد المشاهدين وحده يتغيّر، ويُمحى بعد النهاية من أي أحد، ويُقرأ أحدث 30 فقط؛ والغرفة المنتهية للتوّ لا يمحوها غريب، واسم اللاعب 2 ثابت وهي جارية');
  let NEW;
  try { NEW = load(RULES_FILE); } catch (e) { r.ok(false, 'database.rules.json: ' + e.message); return r; }
  const NOW = 1_900_000_000_000, ST = NOW - 120_000;
  const T = (uid, writes, root, now = NOW) => checkWrite(NEW, writes, { uid, root, now }).ok;
  const R = (uid, p, root, query = null) => canRead(NEW, p, { uid, root, now: NOW, query });
  const users = { A: { name: 'أ', session: sessOf('A') }, B: { name: 'ب', session: sessOf('B') }, C: { name: 'ج', session: sessOf('C') }, V: { name: 'غ', session: sessOf('V') } };
  const profiles = { A: { name: 'أحمد', photo: '', xp: 0 }, B: { name: 'باسل', photo: '', xp: 0 }, C: { name: 'جود', photo: '', xp: 0 }, V: { name: 'غريب', photo: '', xp: 0 } };
  const clock = { banks: { 1: 180, 2: 180 }, currentPlayer: 1, turnStartAt: NOW - 5000, startedAt: ST, budget: { 1: 90000, 2: 90000 } };
  const duo = (extra = {}) => ({ cfg: { rows: 4, cols: 5 }, status: 'playing', p1name: 'أ', p1uid: 'A', p2name: 'ب', p2uid: 'B', createdAt: NOW - 300_000, public: false,
    pv: PV, p2pv: PV, move: { key: '', by: 0, seq: 0 }, turn: 1, clock, ...extra });
  const multi = (extra = {}) => ({ cfg: { rows: 5, cols: 5 }, status: 'playing', multi: true, maxPlayers: 3, hostUid: 'A', pv: PV, createdAt: NOW - 300_000, turn: 1,
    move: { key: '', by: 0, seq: 0 }, playerCount: 2, startedWith: { A: 1, B: 2, C: 3 },
    players: { A: { name: 'a', num: 1, active: true }, B: { name: 'b', num: 2, active: true, pv: PV } }, clock: { ...clock, banks: { 1: 180, 2: 180, 3: 180 } }, ...extra });
  // نبض كل مقعد بجلسة صاحبه (مراجعة 2ب H1: المقعد المُدرج يُثبته نبض صاحبه — لا يكتبه غيره)
  const beats = { 1: { t: NOW - 1000, s: SID.A }, 2: { t: NOW - 1000, s: SID.B }, 3: { t: NOW - 1000, s: SID.C } };
  const world = (rooms, watch = {}, live = null) => ({ users, profiles, rooms, watch,
    live: live || Object.fromEntries(Object.keys(rooms).map(c => [c, beats])),
    roomAge: Object.fromEntries(Object.keys(rooms).map(c => [c, { t: NOW - 60_000, k: 'k' + c }])) });
  const base = world({ D1: duo(), M1: multi(), W1: duo({ status: 'waiting', p2name: '', p2uid: '', clock: null }), F1: duo({ status: 'finished' }) });
  const E = (o = {}) => ({ t: ST, k: 'd', rows: 4, cols: 5, p: { A: { n: 'أحمد', s: 1 }, B: { n: 'باسل', s: 2 } }, w: 0, ...o });
  const EM = (o = {}) => ({ t: ST, k: 'm', rows: 5, cols: 5, p: { A: { n: 'أحمد', s: 1 }, B: { n: 'باسل', s: 2 }, C: { n: 'جود', s: 3 } }, w: 0, ...o });
  // ── الإنشاء ──
  r.ok(T('A', [['watch/D1', E()]], base) && T('B', [['watch/D1', E()]], base), 'لاعب يُدرج مباراته الجارية رُفض');
  r.ok(T('A', [['watch/M1', EM()]], base) && T('C', [['watch/M1', EM()]], base), 'لاعب جماعي (أو بدأها وخرج — startedWith) يُدرجها رُفض');
  r.ok(!T('V', [['watch/D1', E()]], base) && !T(null, [['watch/D1', E()]], base), 'غريب أو زائر أدرج مباراة غيره');
  r.ok(!T('A', [['watch/D1', E({ p: { A: { n: 'أحمد', s: 1 }, B: { n: 'ملك الشتائم', s: 2 } } })]], base) && !T('A', [['watch/D1', E({ p: { A: { n: 'باسل', s: 1 } } })]], base),
    'اسم لا يطابق الملف العام لصاحبه قُبل (اسم مسيء يُنسب لغيره)');
  r.ok(!T('A', [['watch/D1', E({ p: { A: { n: 'أحمد', s: 2 }, B: { n: 'باسل', s: 1 } } })]], base) && !T('A', [['watch/D1', E({ p: { A: { n: 'أحمد', s: 1 }, V: { n: 'غريب', s: 2 } } })]], base)
    && !T('A', [['watch/M1', EM({ p: { A: { n: 'أحمد', s: 1 }, V: { n: 'غريب', s: 2 } } })]], base) && !T('A', [['watch/M1', EM({ p: { A: { n: 'أحمد', s: 3 } } })]], base),
    'مقعد مزوّر أو معرّف ليس لاعباً فيها قُبل');
  r.ok(!T('A', [['watch/D1', E({ t: NOW })]], base) && !T('A', [['watch/D1', E({ t: ST + 1 })]], base), 'وقت بدء مزوّر (يقفز للأعلى) قُبل');
  r.ok(!T('A', [['watch/D1', E({ k: 'm' })]], base) && !T('A', [['watch/M1', EM({ k: 'd' })]], base) && !T('A', [['watch/D1', E({ rows: 9 })]], base) && !T('A', [['watch/D1', E({ cols: 4 })]], base),
    'نوع أو حجم لا يطابق الغرفة قُبل');
  r.ok(!T('A', [['watch/D1', E({ junk: 'x'.repeat(500) })]], base) && !T('A', [['watch/D1', { t: ST, k: 'd', rows: 4, cols: 5 }]], base)
    && !T('A', [['watch/D1', E({ p: { A: { n: 'أحمد', s: 1, x: 1 } } })]], base) && !T('A', [['watch/D1', E({ w: -1 })]], base) && !T('A', [['watch/D1', E({ w: '5' })]], base),
    'حقل غريب، أو بلا لاعبين، أو عدد مشاهدين سالب أو نص — قُبل');
  r.ok(!T('A', [['watch/W1', E()]], base) && !T('A', [['watch/F1', E()]], base) && !T('A', [['watch/X9', E()]], base), 'إدراج غرفة تنتظر أو منتهية أو غير موجودة قُبل');
  // (مراجعة 2ب H1) مقعد لإنسان حقيقي لم يدخلها (المضيف كتب معرّفه في p2uid، أو لاعب جماعي أضافه في players → startedWith):
  // بلا نبضه بجلسته لا يُدرج — ولا بنبض جلسة غيره
  const fake = world({ D1: duo({ p2uid: 'V', p2name: 'غريب' }), M1: multi({ startedWith: { A: 1, B: 2, V: 3 } }) }, {},
    { D1: { 1: { t: NOW - 1000, s: SID.A } }, M1: { 1: { t: NOW - 1000, s: SID.A }, 2: { t: NOW - 1000, s: SID.B } } });
  r.ok(!T('A', [['watch/D1', E({ p: { A: { n: 'أحمد', s: 1 }, V: { n: 'غريب', s: 2 } } })]], fake)
    && !T('A', [['watch/M1', EM({ p: { A: { n: 'أحمد', s: 1 }, B: { n: 'باسل', s: 2 }, V: { n: 'غريب', s: 3 } } })]], fake),
    'H1: مقعد مزروع لإنسان حقيقي بلا نبضه أُدرج (يُنشر اسمه في القائمة العامة وهو لم يلعب)');
  const forged = JSON.parse(JSON.stringify(fake)); forged.live.D1['2'] = { t: NOW - 1000, s: SID.A };
  r.ok(!T('A', [['watch/D1', E({ p: { A: { n: 'أحمد', s: 1 }, V: { n: 'غريب', s: 2 } } })]], forged), 'H1: نبض المقعد بجلسة غير صاحبه قُبل');
  r.ok(T('A', [['watch/M1', EM({ p: { A: { n: 'أحمد', s: 1 }, B: { n: 'باسل', s: 2 } } })]], fake), 'الحاضرون بنبضهم (بلا المزروع) رُفضوا');
  // ضيف بلا ملف عام: اسمه "لاعب" فقط
  const noProf = JSON.parse(JSON.stringify(base)); delete noProf.profiles.B;
  r.ok(T('A', [['watch/D1', E({ p: { A: { n: 'أحمد', s: 1 }, B: { n: 'لاعب', s: 2 } } })]], noProf) && !T('A', [['watch/D1', E({ p: { A: { n: 'أحمد', s: 1 }, B: { n: 'بطل', s: 2 } } })]], noProf),
    'لاعب بلا ملف عام: "لاعب" رُفض أو اسم آخر قُبل');
  // ── التحديث: عدد المشاهدين وحده، من لاعب ──
  const listed = world({ D1: duo(), F1: duo({ status: 'finished' }), M1: multi() }, { D1: E({ w: 1 }), F1: E({ w: 2 }) });
  r.ok(T('A', [['watch/D1/w', 3]], listed) && T('B', [['watch/D1/w', 0]], listed), 'لاعب يحدّث عدد المشاهدين رُفض');
  r.ok(!T('V', [['watch/D1/w', 99]], listed) && !T('A', [['watch/D1/w', 10_000]], listed), 'غريب يغيّر العدد، أو عدد ضخم — قُبل');
  r.ok(!T('A', [['watch/D1/t', NOW]], listed) && !T('A', [['watch/D1/k', 'm']], listed) && !T('A', [['watch/D1/p/B/n', 'غيره']], listed) && !T('A', [['watch/F1/w', 5]], listed),
    'تغيير الوقت أو النوع أو اسم لاعب، أو كتابة في مباراة منتهية — قُبل');
  r.ok(T('A', [['watch/D1', E({ w: 1 })]], listed), 'إعادة كتابة المدخل نفسه (اللاعب الثاني يُدرجه أيضاً) رُفضت');
  // ── المحو ──
  r.ok(T('A', [['watch/D1', null]], listed) && !T('V', [['watch/D1', null]], listed), 'لاعب يمحو مدخل مباراته رُفض، أو غريب محا مدخل مباراة جارية');
  r.ok(T('V', [['watch/F1', null]], listed) && T('V', [['watch/Z9', null]], listed), 'محو مدخل مباراة منتهية أو غرفة غير موجودة (أو مدخل غير موجود) رُفض');
  r.ok(T('A', [['rooms/D1/result', { reason: 'resign', by: 1, loser: 1, winner: 2, at: NOW, s: SID.A }], ['rooms/D1/status', 'finished']], listed)
    && T('A', [['rooms/D1/result', { reason: 'resign', by: 1, loser: 1, winner: 2, at: NOW, s: SID.A }], ['rooms/D1/status', 'finished'], ['watch/D1', null]], listed),
    'المحو في الكتابة نفسها التي تُنهي المباراة رُفض');
  r.ok(T('V', [['rooms/D1', null], ['roomAge/D1', null], ['live/D1', null], ['watch/D1', null]], listed, NOW + 2 * 3600_000),
    'المنظّف يمحو الغرفة القديمة ومدخلها معاً — رُفض');
  // ── القراءة: أحدث 30 مرتّبة بالوقت فقط، والمدخل الواحد ──
  r.ok(R('V', 'watch', listed, { orderByChild: 't', limitToLast: 30 }) && R('V', 'watch', listed, { orderByChild: 't', limitToLast: 10 }), 'قراءة أحدث 30 مرتّبة بالوقت رُفضت');
  r.ok(!R('V', 'watch', listed) && !R('V', 'watch', listed, { orderByChild: 't', limitToLast: 31 }) && !R('V', 'watch', listed, { orderByChild: 'w', limitToLast: 30 })
    && !R('V', 'watch', listed, { orderByChild: 't', limitToFirst: 30 }) && !R(null, 'watch', listed, { orderByChild: 't', limitToLast: 30 }),
    'قراءة الفهرس كله، أو بحدّ أكبر، أو بترتيب آخر، أو من زائر — قُبلت');
  r.ok(R('V', 'watch/D1', listed) && !R(null, 'watch/D1', listed), 'قراءة مدخل واحد (مباراة صديق) رُفضت، أو زائر قرأه');
  // ── تصحيحا الغرف ──
  r.ok(!T('V', [['rooms/F1', null]], listed) && T('A', [['rooms/F1', null]], listed) && T('V', [['rooms/F1', null]], listed, NOW + 2 * 3600_000),
    'غريب محا غرفة انتهت للتوّ، أو رُفض لاعبها، أو رُفض المنظّف بعد ساعة');
  r.ok(!T('B', [['rooms/D1/p2name', 'اسم آخر']], listed) && !T('A', [['rooms/D1/p2name', 'خاسر']], listed), 'اسم اللاعب 2 تغيّر والمباراة جارية');
  r.ok(T('B', [['rooms/D1/p2name', 'ب']], listed), 'كتابة اسم اللاعب 2 كما هو (كتابة الغرفة كلها) رُفضت');
  const wait = world({ W1: duo({ status: 'waiting', p2name: '', p2uid: '', clock: null }) });
  r.ok(T('B', [['rooms/W1', { ...duo({ clock: null }), p2name: 'بطل', p2uid: 'B' }]], wait), 'الانضمام (الاسم يُكتب أول مرة) رُفض');
  return r;
}

// ── 3.8أ: سجل المباراة خارج الغرفة (log/<الكود>) — يُضاف إليه ولا يُمحى، بوقت القاعدة؛ وكل تغيير في وقت مقعد معه سببه ──
export function rules38a() {
  const r = checker('3.8أ: سجل المباراة يُضاف إليه فقط وبوقت القاعدة، ووقت الخصم لا يُكتب بلا سبب مسجّل، والنهاية الطبيعية للوحة مكتملة، ووقت الخروج من القاعدة، وغرف 37 كما كانت');
  let NEW;
  try { NEW = load(RULES_FILE); } catch (e) { r.ok(false, 'database.rules.json: ' + e.message); return r; }
  const NOW = 1_800_000_000_000, T = (uid, w, root, now = NOW) => checkWrite(NEW, w, { uid, root, now }).ok;
  const U = { A: { name: 'أ', session: sessOf('A') }, B: { name: 'ب', session: sessOf('B') }, C: { name: 'ج', session: sessOf('C') }, V: { name: 'ض', session: sessOf('V') } };
  const base = (o = {}, clock = {}, log) => ({ users: U,
    rooms: { R1: { cfg: { rows: 4, cols: 4 }, status: 'playing', p1name: 'أ', p1uid: 'A', p2name: 'ب', p2uid: 'B', pv: 38, p2pv: 38, createdAt: NOW - 60_000, turn: 1, move: { key: '', by: 0, seq: 0 },
      clock: { banks: { 1: 170, 2: 160 }, currentPlayer: 1, turnStartAt: NOW - 10_000, startedAt: NOW - 50_000, budget: { 1: 90000, 2: 90000 }, ...clock }, ...o } },
    live: { R1: { 1: { t: NOW - 1000, s: SID.A }, 2: { t: NOW - 1000, s: SID.B } } },
    log: { R1: { '0000': { key: '0,0-0,1', by: 1, seq: 1, s: SID.A, t: NOW - 20_000 }, ...log } } });
  const E = (n, o = {}, who = 'A') => [`log/R1/${n}`, { key: '0,0-1,0', by: who === 'A' ? 1 : 2, seq: 5, s: SID[who], t: NOW, ...o }];
  const B0 = base();
  // ── السجل ──
  r.ok(T('A', [E('0001')], B0) && T('B', [E('0001', {}, 'B')], B0), 'قيد كل لاعب بمقعده رُفض');
  r.ok(!T('A', [E('0000')], B0) && !T('A', [['log/R1/0000', null]], B0) && !T('A', [['log/R1', null]], B0) && !T('B', [['log/R1/0000/key', '1,0-1,1']], B0), 'قيد قديم عُدّل أو مُحي، أو السجل كله');
  r.ok(!T('A', [E('0001', { t: NOW - 5 })], B0) && !T('A', [E('0001', { t: undefined })], B0) && !T('A', [E('0001', { t: NOW + 60_000 })], B0), 'قيد بوقت غير وقت القاعدة أو بلا وقت قُبل');
  r.ok(!T('A', [E('0001', { by: 2 })], B0) && !T('V', [E('0001', { by: 1, s: SID.V })], B0) && !T('A', [E('0001', { s: SID.B })], B0) && !T('A', [E('0001', { s: undefined })], B0), 'قيد باسم الخصم، أو من غريب، أو بجلسة أخرى، قُبل');
  r.ok(!T('A', [E('0001', { key: '__skip__', w: 1 })], B0), 'نقل الدور بلا خط في الثنائي قُبل');
  r.ok(!T('A', [E('0001', { x: 1 })], B0) && !T('A', [E('0001', { key: 'k'.repeat(17) })], B0) && !T('A', [E('001')], B0) && !T('A', [E('00001')], B0) && !T('A', [E('00a1')], B0) && !T('A', [E('abcd')], B0) && !T('A', [E('0001', { w: 2 })], B0), 'قيد بحقل زائد أو مفتاح طويل أو رقم بغير أربع خانات قُبل');
  for (const pw of ['water', 'time_reduce', '+time_reduce', '+time_extend']) r.ok(T('A', [E('0001', { key: '__pw__', pw })], B0), `قيد الأداة ${pw} رُفض`);
  r.ok(!T('A', [E('0001', { key: '__pw__', pw: 'magic' })], B0) && !T('A', [E('0001', { pw: 'water' })], B0), 'أداة مجهولة، أو أداة على قيد خط، قُبلت');
  r.ok(!T('A', [E('0001')], base({ status: 'finished', result: { reason: 'resign', by: 1, loser: 1, at: NOW - 1 } })), 'قيد بعد نهاية المباراة قُبل');
  r.ok(!T('A', [['rooms/R1/moves/0001', { key: 'h', by: 1, seq: 1, s: SID.A }]], B0) && !T('A', [E('0001')], base({ pv: 37, p2pv: 37 })), 'غرفة 38 بسجل قديم داخلها، أو غرفة 37 بالسجل الجديد، قُبل');
  r.ok(canRead(NEW, 'log/R1', { uid: 'V', root: B0, now: NOW }) && !canRead(NEW, 'log/R1', { uid: null, root: B0, now: NOW }) && !canRead(NEW, 'log', { uid: 'A', root: B0, now: NOW }), 'المشاهد لا يقرأ السجل، أو الزائر يقرؤه، أو يُقرأ السجل كله');
  const old = NOW + 3 * 3600_000, gone = [['rooms/R1', null], ['roomAge/R1', null], ['live/R1', null], ['watch/R1', null], ['log/R1', null]];
  r.ok(T('V', gone, base({ status: 'finished', result: { reason: 'resign', by: 1, loser: 1, at: NOW - 1 } }), old) && T('V', [['log/R9', null]], { ...B0, log: { R9: { '0000': { key: 'h' } } } }), 'المنظّف يمحو السجل مع غرفته القديمة (أو سجلاً بلا غرفة): رُفض');
  // ── الساعة: لا يتغيّر وقت مقعد إلا بسببه ──
  const bank = (n, v, extra = []) => [[`rooms/R1/clock/banks/${n}`, v], ...extra];
  r.ok(!T('A', bank(2, 0), B0) && !T('A', bank(2, 155), B0) && !T('A', bank(2, 159), B0), 'وقت الخصم نقص بلا قيد (في دوري أنا)');
  r.ok(!T('B', bank(1, 0), B0) && !T('B', bank(1, 155), B0) && !T('B', bank(1, 160), B0) && !T('B', bank(1, 169), B0) && T('B', bank(1, 170), B0), 'وقت صاحب الدور نقصه خصمه وهو حاضر (كتابةً بعد كتابة حتى الصفر)');
  r.ok(!T('B', [...bank(1, 160), ['rooms/R1/clock/turnStartAt', NOW]], B0) && !T('B', [...bank(1, 160), ['rooms/R1/clock/currentPlayer', 2]], B0) && !T('B', [...bank(1, 0), ['rooms/R1/clock/m', '0001'], E('0001', {}, 'B'), ['rooms/R1/clock/turnStartAt', NOW], ['rooms/R1/clock/currentPlayer', 2]], base({}, { turnStartAt: NOW - 171_000 })), 'وقت صاحب الدور في الثنائي نقصه خصمه مع بداية دور جديدة أو نقل الدور');
  r.ok(!T('B', bank(1, 160), base({}, { currentPlayer: 1, pausedAt: NOW - 4000 })), 'وقت من ساعته موقوفة نقص');
  r.ok(!T('A', bank(1, 175), B0) && !T('A', bank(1, 171), B0) && T('A', bank(1, 160), B0), 'وقتي زاد بلا شراء، أو كتابة ما بقي لي رُفضت');
  r.ok(!T('A', [['rooms/R1/clock/banks', null]], B0) && !T('A', [['rooms/R1/clock/banks/2', null]], B0) && !T('A', [['rooms/R1/clock/banks', { 1: 170 }]], B0), 'بنك مقعد مُحي (ثم يُكتب من جديد كاملاً)');
  const M = ['rooms/R1/clock/m', '0001'];
  r.ok(T('A', [...bank(2, 155), M, E('0001', { key: '__pw__', pw: 'time_reduce' })], B0) && T('A', [...bank(1, 165, [['rooms/R1/clock/turnStartAt', NOW]]), M, E('0001', { key: '__pw__', pw: '+time_extend' })], B0)
    && T('A', [...bank(1, 175, [['rooms/R1/clock/turnStartAt', NOW]]), M, E('0001', { key: '__pw__', pw: '+time_extend' })], B0), 'قصّ 5 ثوانٍ أو شراؤها مع قيدها رُفض');
  r.ok(!T('A', [...bank(2, 154), M, E('0001', { key: '__pw__', pw: 'time_reduce' })], B0) && !T('A', [...bank(1, 176), M, E('0001', { key: '__pw__', pw: '+time_extend' })], B0), 'قصّ أو شراء أكثر من 5 ثوانٍ قُبل');
  r.ok(!T('A', [...bank(2, 155), M, E('0001', { key: '__pw__', pw: '+time_reduce' })], B0) && !T('A', [...bank(2, 155), M, E('0001')], B0) && !T('A', [...bank(1, 175), M, E('0001', { key: '__pw__', pw: 'time_reduce' })], B0), 'القصّ بقيد شراء أو خط، أو زيادة وقتي بقيد قصّ، قُبل');
  const used = base({}, { m: '0001' }, { '0001': { key: '__pw__', pw: 'time_reduce', by: 1, seq: 2, s: SID.A, t: NOW - 3000 } });
  r.ok(!T('A', bank(2, 155), used) && !T('A', [...bank(2, 155), M], used) && !T('A', [...bank(2, 155), ['rooms/R1/clock/m', '0002'], E('0002')], used), 'قصٌّ ثانٍ بقيد قصّ قديم قُبل');
  // الدور والساعة: لا ينتقل ولا تبدأ من جديد إلا مع قيد جديد (مراجعة M1، M2)
  const turnTo = (n, extra = []) => [['rooms/R1/clock/currentPlayer', n], ['rooms/R1/clock/turnStartAt', NOW], ...extra];
  r.ok(T('A', [...turnTo(2, [M, E('0001')]), ...bank(1, 165)], B0), 'خط مع نقل الدور وساعته رُفض');
  r.ok(!T('A', turnTo(2), B0) && !T('A', [['rooms/R1/clock/currentPlayer', 2]], B0) && !T('A', turnTo(2, [['rooms/R1/clock/m', '0000']]), B0) && !T('A', [['rooms/R1/clock/currentPlayer', 2], ['rooms/R1/clock/m', '0000']], B0) && !T('A', turnTo(2, [M]), B0) && !T('A', turnTo(2, [E('0001')]), B0)
    && !T('A', [['rooms/R1/clock/currentPlayer', 2], M, E('0001', { key: '__pw__', pw: 'water' })], B0), 'لاعب سلّم الدور (وساعته) لخصمه بلا خط، أو بقيد قديم، أو بقيد أداة');
  r.ok(!T('A', [['rooms/R1/clock/turnStartAt', NOW]], B0) && !T('A', [['rooms/R1/clock/turnStartAt', NOW], ['rooms/R1/clock/m', '0000']], B0) && !T('B', [['rooms/R1/clock/turnStartAt', NOW]], B0), 'لاعب جدّد ساعة دوره بلا شيء (وقت لا ينفد)');
  r.ok(!T('A', [['rooms/R1/clock/currentPlayer', null]], B0) && !T('A', [['rooms/R1/clock/turnStartAt', null]], B0) && !T('A', [['rooms/R1/clock', null]], B0) && !T('A', [['rooms/R1/clock/currentPlayer', null], ['rooms/R1/clock/turnStartAt', null]], B0), 'الدور أو ساعته مُحيا (ثم يُكتبان من جديد بلا قيد)');
  // التهيئة: بنك اللوحة كاملاً للجميع قبل البدء، أو بنكي وحده بعد أن لعبت (ضاعت تهيئة المضيف)
  const fresh = base({ clock: undefined }); delete fresh.rooms.R1.clock; delete fresh.log;
  const init = (b) => [['rooms/R1/clock/banks', b], ['rooms/R1/clock/currentPlayer', 1], ['rooms/R1/clock/turnStartAt', NOW], ['rooms/R1/clock/startedAt', NOW], ['rooms/R1/clock/budget', { 1: 90000, 2: 90000 }]];
  r.ok(T('A', init({ 1: 180, 2: 180 }), fresh) && !T('A', init({ 1: 180, 2: 20 }), fresh) && !T('A', init({ 1: 300, 2: 180 }), fresh), 'تهيئة الساعة ببنك اللوحة رُفضت، أو ببنك أقل للخصم أو أكبر لي قُبلت');
  for (const [rows, sec] of [[3, 120], [5, 240], [6, 300], [7, 180]]) { const f = JSON.parse(JSON.stringify(fresh)); f.rooms.R1.cfg = { rows, cols: rows }; r.ok(T('A', init({ 1: sec, 2: sec }), f) && !T('A', init({ 1: sec, 2: sec - 1 }), f), `تهيئة ساعة لوحة ${rows}: ${sec} ثانية`); }
  const noBank = JSON.parse(JSON.stringify(fresh)); noBank.rooms.R1.clock = { currentPlayer: 1, turnStartAt: NOW - 4000 };
  r.ok(T('A', [E('0000'), ['rooms/R1/clock/banks/1', 171], ['rooms/R1/clock/m', '0000'], ['rooms/R1/clock/currentPlayer', 2]], noBank) && !T('A', [['rooms/R1/clock/banks/2', 171]], noBank), 'خطّي وساعتي بعد ضياع تهيئة المضيف رُفضا، أو كتبتُ بنك خصمي ناقصاً');
  // ── الغياب والعودة: قيدهما مع كتابتهما ──
  const awayRoot = base({}, { currentPlayer: 2, turnStartAt: NOW - 20_000 }); awayRoot.live.R1['2'] = { t: NOW - 12_000, s: SID.B };
  const aw = (o = {}) => [['rooms/R1/away/2', NOW], ['rooms/R1/clock/pausedAt', NOW], ['rooms/R1/clock/banks/2', 152], ['log/R1/a_2_12345678', { w: 2, by: 1, s: SID.A, t: NOW, ...o }]];
  r.ok(T('A', aw(), awayRoot) && !T('A', aw({ t: NOW - 9 }), awayRoot) && !T('A', aw({ w: 1 }), awayRoot) && !T('A', [aw()[3]], awayRoot), 'قيد الغياب مع علامته رُفض، أو بوقت آخر أو لمقعد آخر أو وحده قُبل');
  r.ok(!T('A', [...aw().slice(0, 2), ['rooms/R1/clock/banks/2', 138], aw()[3]], awayRoot) && T('A', [...aw().slice(0, 2), ['rooms/R1/clock/banks/2', 139], aw()[3]], awayRoot), 'تعليم الغياب يأخذ من وقت الغائب أكثر مما مضى');
  const again = base({ away: { 2: NOW - 3000 } }, { currentPlayer: 2, turnStartAt: NOW - 20_000 }); again.live.R1['2'] = { t: NOW - 15_000, s: SID.B };
  r.ok(!T('A', [['rooms/R1/clock/pausedAt', NOW], ['rooms/R1/clock/banks/2', 152]], again), 'وقت الغائب نقص مرة ثانية وهو معلَّم غائباً');
  const back = base({ away: { 2: NOW - 8000 } }, { currentPlayer: 2, pausedAt: NOW - 8000 }); back.live.R1['2'] = { t: NOW - 500, s: SID.B };
  const bk = (o = {}) => [['rooms/R1/away/2', null], ['rooms/R1/clock/budget/2', 90000 - 14_500], ['rooms/R1/clock/pausedAt', null], ['rooms/R1/clock/turnStartAt', NOW], ['log/R1/b_2_12345678', { w: 2, a: NOW - 8000, by: 2, s: SID.B, t: NOW, ...o }]];
  r.ok(T('B', bk(), back) && !T('B', bk({ a: NOW - 7000 }), back) && !T('B', [bk()[4]], back) && !T('B', [['log/R1/b_2_12345678', { w: 2, a: NOW - 8000, by: 2, s: SID.B, t: NOW }]], B0), 'قيد العودة مع محو علامتها رُفض، أو ببداية أخرى أو والعلامة باقية قُبل');
  r.ok(!T('A', aw({ key: '0,0-1,0' }), awayRoot) && !T('A', aw({ seq: 1, a: 5 }), awayRoot), 'قيد غياب صحيح معه خط أو حقل عودة قُبل');
  r.ok(!T('B', [['log/R1/a_2_12345678', { key: '0,0-1,0', w: 2, by: 2, seq: 1, s: SID.B, t: NOW }]], awayRoot) && !T('A', [['log/R1/zz', { by: 1, s: SID.A, t: NOW }]], B0), 'خط متخفٍّ في قيد غياب، أو قيد بلا نوع، قُبل');
  // غرفة جماعية بثلاثة لاعبين
  const MU = (players = {}) => ({ users: U, rooms: { R1: { cfg: { rows: 4, cols: 4 }, status: 'playing', multi: true, maxPlayers: 3, hostUid: 'A', pv: 38, createdAt: NOW - 60_000, turn: 1, move: { key: '', by: 0, seq: 0 }, playerCount: 3, startedWith: { A: 1, B: 2, C: 3 },
    players: { A: { name: 'a', num: 1, active: true }, B: { name: 'b', num: 2, active: true, pv: 38 }, C: { name: 'c', num: 3, active: true, pv: 38 }, ...players },
    clock: { banks: { 1: 170, 2: 180, 3: 180 }, currentPlayer: 1, turnStartAt: NOW - 5000, startedAt: NOW - 30_000, budget: { 1: 90000, 2: 90000, 3: 90000 } } } },
    live: { R1: { 1: { t: NOW - 1000, s: 'a' }, 2: { t: NOW - 1000, s: 'b' }, 3: { t: NOW - 1000, s: 'c' } } } });
  // ── النهاية الطبيعية ──
  const full = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i).padStart(4, '0'), { key: 'f' + i, by: 1, seq: i, s: SID.A, t: NOW - 1000 }]));
  const nat = (scores, by = 1) => [['rooms/R1/result', { reason: 'natural', by, at: NOW, s: SID[by === 1 ? 'A' : 'B'], ...(scores ? { scores } : {}) }], ['rooms/R1/status', 'finished']];
  r.ok(T('A', [E('0023'), ...nat({ 1: 5, 2: 4 })], base({}, {}, full(23))) && T('B', [E('0024', {}, 'B'), ...nat({ 1: 0, 2: 9 }, 2)], base({}, {}, full(24))), 'النهاية الطبيعية مع آخر خط رُفضت');
  r.ok(!T('A', nat({ 1: 9, 2: 0 }), B0) && !T('A', [E('0001'), ...nat({ 1: 9, 2: 0 })], B0) && !T('A', [E('0022'), ...nat({ 1: 9, 2: 0 })], base({}, {}, full(22))), 'نهاية طبيعية ولوحة غير مكتملة قُبلت');
  r.ok(!T('A', [E('0023'), ...nat({ 1: 5, 2: 3 })], base({}, {}, full(23))) && !T('A', [E('0023'), ...nat({ 1: 10, 2: 0 })], base({}, {}, full(23))) && !T('A', [E('0023'), ...nat(null)], base({}, {}, full(23))) && !T('A', [E('0023'), ...nat({ 1: 9 })], base({}, {}, full(23))), 'نهاية طبيعية بمجموع نقاط غير عدد المربعات (أو بلا نقاط) قُبلت');
  const mfull = (n) => { const m = MU(); m.log = { R1: full(n) }; return m; };
  r.ok(T('A', [E('0023'), ...nat({ 1: 4, 2: 3, 3: 2 })], mfull(23)) && T('A', [E('0023'), ...nat({ 1: 3, 2: 2, 3: 2, 4: 2 })], mfull(23)) && T('A', [E('0023'), ...nat({ 1: 0, 2: 0, 3: 9 })], mfull(23))
    && !T('A', [E('0023'), ...nat({ 1: 4, 2: 3, 3: 1 })], mfull(23)) && !T('A', [E('0023'), ...nat({ 1: 4, 2: 5, 3: 2 })], mfull(23)), 'نهاية جماعية طبيعية بنقاط ثلاثة أو أربعة رُفضت، أو بمجموع خطأ قُبلت');
  for (const [rows, last, sq] of [[3, 11, 4], [5, 39, 16], [6, 59, 25]]) {
    const mk = (n) => base({ cfg: { rows, cols: rows } }, {}, full(n)), k = (n) => String(n).padStart(4, '0');
    r.ok(T('A', [E(k(last)), ...nat({ 1: sq, 2: 0 })], mk(last)) && !T('A', [E(k(last - 1)), ...nat({ 1: sq, 2: 0 })], mk(last - 1)), `النهاية الطبيعية ${rows}×${rows}: آخر خط رقمه ${last}`);
  }
  r.ok(T('A', [['rooms/R1/result', { reason: 'resign', by: 1, loser: 1, winner: 2, at: NOW, s: SID.A }], ['rooms/R1/status', 'finished']], B0), 'الانسحاب رُفض');
  // ── حجم اللوحة أثناء اللعب، والإلغاء بعد أول خط ──
  r.ok(!T('A', [['rooms/R1/cfg/rows', 3]], B0) && !T('A', [['rooms/R1/cfg', { rows: 4, cols: 5 }]], B0), 'حجم اللوحة تغيّر والمباراة جارية');
  r.ok(!T('A', [['rooms/R1/status', 'finished'], ['rooms/R1/abortedBy', 1]], B0), 'مباراة لُعب فيها خط أُلغيت بدل أن تُخسر');
  r.ok(!T('A', [['rooms/R1/bankUpdate', { player: 2, bank: 0, seq: 1, by: 1 }]], B0), 'القناة القديمة لوقت الخصم (bankUpdate) تُكتب في غرفة 38');
  // ── الجماعي: وقت الخروج من القاعدة، ونقل الدور مسموح ──
  const out = (at) => [['rooms/R1/players/A', { name: 'a', num: 1, active: false, outReason: 'left', outAt: at, s: SID.A }]];
  r.ok(T('A', out(NOW), MU()) && !T('A', out(NOW - 60_000), MU()) && !T('A', out(NOW + 60_000), MU()), 'خروجي بوقت القاعدة رُفض، أو بوقت أختاره (فيتبدّل ترتيب الخارجين) قُبل');
  const lostSeat = MU(); delete lostSeat.rooms.R1.players.C;
  r.ok(T('C', [['rooms/R1/players/C', { name: 'c', num: 3, active: false, outReason: 'time', outAt: NOW - 3000, pv: 38 }]], lostSeat), 'استعادة مقعد خارج بوقت خروجه القديم رُفضت');
  r.ok(!T('A', [E('0000', { key: '__skip__', nextTurn: 2 })], MU()) && !T('A', [E('0000', { key: '__skip__', w: 5, nextTurn: 2 })], MU()), 'نقل دور لا يقول عمّن، أو عن مقعد لا وجود له، قُبل');
  r.ok(T('A', [E('0000', { key: '__skip__', w: 1, nextTurn: 2 })], MU()) && T('B', [E('0000', { by: 2, key: '__skip__', w: 1, nextTurn: 2 }, 'B')], MU({ A: { name: 'a', num: 1, active: false, outReason: 'left', outAt: NOW - 100 } })), 'نقل الدور في الجماعي رُفض');
  const MT = (ago) => { const m = MU(); m.rooms.R1.clock.turnStartAt = NOW - ago; return m; };
  const empty = (v = 0, o = {}, n = 1) => [E('0000', { by: 2, key: '__skip__', w: 1, nextTurn: 2, ...o }, 'B'), [`rooms/R1/clock/banks/${n}`, v], ['rooms/R1/clock/m', '0000'], ['rooms/R1/clock/currentPlayer', 2], ['rooms/R1/clock/turnStartAt', NOW]];
  r.ok(T('B', empty(), MT(170_500)) && T('B', empty(), MT(169_200)) && !T('B', empty(), MT(168_500)) && !T('B', empty(), MT(100_000)) && !T('B', empty(5), MT(170_500)) && !T('B', empty(0, {}, 3), MT(170_500)) && !T('B', empty().slice(0, 2), MT(170_500)),
    'الجماعي: صفر لمن نفد وقته مع نقل الدور عنه رُفض، أو قُبل قبل نفاده، أو بغير صفر، أو لمقعد آخر، أو بلا نقل الدور');
  { const p = MT(170_500); p.rooms.R1.clock.pausedAt = NOW - 100_000; p.rooms.R1.away = { 1: NOW - 100_000 };
    const un = [['rooms/R1/clock/pausedAt', null]]; r.ok(!T('B', [...empty(), ...un], p) && T('B', [...empty().filter(x => !/banks/.test(x[0])), ...un], p), 'الجماعي: غائب ساعته موقوفة صُفِّر وقته، أو نقل الدور عنه رُفض'); }
  r.ok(!T('B', [['rooms/R1/clock/banks/1', 165]], MU()) && !T('B', [['rooms/R1/clock/banks/3', 175]], MU()) && !T('C', [['rooms/R1/clock/banks/1', 100]], MU()), 'الجماعي: وقت غيري نقص بلا سبب');
  r.ok(T('C', [['rooms/R1/clock/banks/3', 170]], MU()) && !T('A', [['log/R1/0000', { key: '0,0-0,1', by: 3, seq: 1, s: SID.A, t: NOW }]], MU()), 'مقعد 3 لا يكتب وقته، أو غيره يكتب باسمه');
  // ── الإنشاء والانضمام: 37 و38، كلٌّ مع نسخته ──
  const room = (pv) => ({ cfg: { rows: 4, cols: 4 }, status: 'waiting', p1name: 'أ', p1uid: 'A', p2name: '', p2uid: '', pv, createdAt: NOW, move: { key: '', by: 0, seq: 0 }, turn: 1 });
  const age = [['roomAge/N1', { t: NOW, k: 'tokN100000000000000000000000001' }], ['ageList/tokN100000000000000000000000001', NOW], ['ageCode/tokN100000000000000000000000001', 'N1']];
  const mkN = (pv) => T('A', [['rooms/N1', room(pv)], ...age], { users: U });
  r.ok(mkN(37) && mkN(38) && !mkN(36) && !mkN(39), `إنشاء غرفة بالنسختين ${JSON.stringify([36, 37, 38, 39].map(mkN))}`);
  const W1 = (pv) => ({ users: U, rooms: { N1: { ...room(pv), createdAt: NOW - 5000 } }, roomAge: { N1: { t: NOW - 5000, k: 'x' } } });
  const join = (pv, p2pv) => T('B', [['rooms/N1', { ...room(pv), createdAt: NOW - 5000, p2name: 'ب', p2uid: 'B', p2pv, status: 'playing' }]], W1(pv));
  r.ok(join(37, 37) && join(38, 38) && !join(38, 37) && !join(37, 38), `الانضمام بنسخة الغرفة نفسها فقط ${JSON.stringify([join(37, 37), join(38, 38), join(38, 37), join(37, 38)])}`);
  // ── غرف 37 (صفحات لم تتحدّث): كما كانت ──
  const O = base({ pv: 37, p2pv: 37 });
  r.ok(T('A', [['rooms/R1/moves/0001', { key: 'h', by: 1, seq: 1, s: SID.A }], ['rooms/R1/clock/banks/2', 155], ['rooms/R1/clock/currentPlayer', 2]], O)
    && T('A', [['rooms/R1/moves/0001', { key: 'h', by: 1, seq: 1, s: SID.A }], ...nat({ 1: 5, 2: 4 })], O), 'مباراة بين صفحتين قديمتين تعطّلت بالقواعد الجديدة');
  return r;
}

export const RULES_ALL = [rulesMatrix, rulesLint, rulesShapeSweep, rulesComparisonSemantics, rules36, rules36Review, rules36b, rules2a, rules2b, rules38a];
