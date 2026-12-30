// اللعبة كاملة في jsdom (v36.0 — الخطوتان 1.10 و1.11): index.html الحقيقي + main.js وكل وحداته الحقيقية،
// فوق Firebase وهمي في الذاكرة (fakeFirebase.mjs). لا بدائل لوحدات اللعبة نفسها — فقط وحدات gstatic الثلاث.
// يفحص ما لا يراه المحاكي ولا فحوص الوحدات: تهيئة ما بعد الدخول كاملةً، والخروج، وتغيّر الحساب، وترقية الضيف،
// وبطاقات الأصدقاء الحيّة، وكل واجهة تبني أسماء الآخرين بالـDOM (الأصدقاء، البحث، الطلبات، المتصدرون، المحادثة).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { boot, PROJECT } from './harness.mjs';
import { XSS_NAME, XSS_MSG, QUOTES } from './render.mjs';

const GPHOTO = 'https://lh3.googleusercontent.com/a/ACg8ocJfake=s96-c';
const ME = { uid: 'me', displayName: 'أنا', email: 'me@x.com', photoURL: GPHOTO, isAnonymous: false, providerData: [] };

function checker(title) {
  const r = { title, pass: 0, fail: 0, known: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } };
  return r;
}
const injected = H => H.doc.querySelectorAll('.xss').length + (H.win.__xss !== undefined ? 1 : 0);

/** يشغّل اللعبة كاملة: بيانات أولية في القاعدة، وحساب داخل مسبقاً (أو لا أحد) */
// قواعد الأمان (v36.1 — 1.13): اللعبة كلها تعمل فوق القواعد المنشورة نفسها (database.rules.json في المشروع المفحوص)،
// والقواعد القديمة (الإنتاج حتى 2026-10-19) لفحص التصرّف حين تُرفض الكتابة
export const RULES = JSON.parse(fs.readFileSync(path.join(PROJECT, 'database.rules.json'), 'utf8'));
export const OLD_RULES = JSON.parse(fs.readFileSync(new URL('../shared/rules_prod_2026-10-19.json', import.meta.url), 'utf8'));
// قواعد v36.8 (3.3ج-1) كما نُشرت — لفحص "الكود أولاً ثم القواعد" في 3.3ج-2 (الكود الجديد فوق القواعد السابقة)
export const C1_RULES = JSON.parse(fs.readFileSync(new URL('../shared/rules_c1_v36.8.json', import.meta.url), 'utf8'));
export async function bootApp({ user = ME, data = {}, cold = false, rules = RULES, autoProfiles = true, serverSkew = 0, local = {}, beforeMain = null, settleAfter = true } = {}) {
  const H = boot({ firebase: true, polyfills: true, cold, rules });
  // ساعة الخادم تسبق ساعة الجهاز بـserverSkew — تُضبط قبل الإقلاع، كالحزمة الحقيقية التي تقيس الفرق عند الاتصال
  // قبل أي بيانات (فحصٌ يضبطها بعد الإقلاع يصل فرقها للصفحة مع أول كتابة فقط)
  H.fb.serverSkew = serverSkew;
  for (const [p, v] of Object.entries(data)) H.fb.set(p, v);
  // 3.3أ: في الواقع كل لاعب له ملف عام profiles/<uid> (يكتبه saveUserProfile عند دخوله) — منه البحث والمتصدرون
  // وخبرة الخصم. نشتقّه تلقائياً من كل لاعب مزروع في users حتى تعمل هذه القراءات (أطفئه بـautoProfiles:false
  // لفحص التعايش: لاعب قديم بلا ملف عام بعدُ). ملف عام مزروع صراحةً (profiles/<uid>) لا يُلمَس.
  if (autoProfiles) {
    const usersRoot = H.fb.get('users') || {};
    for (const [uid, u] of Object.entries(usersRoot)) {
      if (u && typeof u === 'object' && H.fb.get(`profiles/${uid}`) == null) {
        H.fb.set(`profiles/${uid}`, { name: u.name ?? 'لاعب', photo: u.photo ?? '', xp: typeof u.xp === 'number' ? u.xp : 0 });
      }
    }
  }
  if (user) H.fb.auth.currentUser = JSON.parse(JSON.stringify(user));
  await H.loaded();
  // المؤقّتات الدورية القائمة (لكشف التسرّب)
  H.timers = new Set();
  const si = H.win.setInterval.bind(H.win), ci = H.win.clearInterval.bind(H.win);
  H.win.setInterval = (fn, ms, ...a) => { const id = si(fn, ms, ...a); H.timers.add(id); return id; };
  H.win.clearInterval = (id) => { H.timers.delete(id); return ci(id); };
  H.logs = [];
  for (const k of ['log', 'info', 'warn', 'error']) H.win.console[k] = (...a) => H.logs.push(k + ': ' + a.map(String).join(' '));
  // تخزين الجهاز قبل الإقلاع (3.6ب: تلميح "كنتُ في مباراة")، ومراقبون يُركَّبون قبل أول رسم
  for (const [k, v] of Object.entries(local)) H.win.localStorage.setItem(k, v);
  if (beforeMain) await beforeMain(H);
  await H.import('js/main.js');
  H.doc.dispatchEvent(new H.win.Event('DOMContentLoaded'));      // كالمتصفح: الوحدة تُنفَّذ ثم يأتي الحدث
  if (settleAfter) await H.settle(0, 30);
  return H;
}
const $ = (H, id) => H.doc.getElementById(id);
const friendCards = H => [...H.doc.querySelectorAll('#friends-list .friend-card')];
const cardOf = (H, name) => friendCards(H).find(c => c.querySelector('.friend-name')?.firstChild?.textContent === name);
const stateOf = (H, name) => cardOf(H, name)?.dataset.presence;
const errText = H => H.errors.length ? ': ' + H.errors[0].slice(0, 160) : '';

// ─── 1. حالة الأصدقاء حيّة بعد إعادة رسم القائمة، بلا تسرّب ────────────
export async function friendPresenceAcrossRerender() {
  const r = checker('حالة الأصدقاء تبقى حيّة بعد إضافة صديق أو حذفه، بلا مستمعين أو مؤقّتات تتراكم (1.11-أ)');
  const H = await bootApp({ data: {
    // 3.3أ: حالة الحضور يقرؤها أصدقاء صاحبها فقط — فالصداقة من الطرفين (ب وكريم يحملانني في قائمتيهما)
    'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' } } },
    'users/b': { uid: 'b', name: 'باسل', friends: { me: { uid: 'me', name: 'أنا' } }, presence: { state: 'online', lastSeen: 1 } },
    'users/c': { uid: 'c', name: 'كريم', friends: { me: { uid: 'me', name: 'أنا' } }, presence: { state: 'online', lastSeen: 1 } },
  } });
  try {
    r.ok(stateOf(H, 'باسل') === 'online', `البداية: باسل ليس "متصل" (${stateOf(H, 'باسل')})${errText(H)}`);
    H.fb.set('users/b/presence', { state: 'playing', lastSeen: 2 }); await H.settle();
    r.ok(stateOf(H, 'باسل') === 'playing', `باسل لم يصر "في مباراة" (${stateOf(H, 'باسل')})`);
    const timers0 = H.timers.size;
    H.fb.set('users/me/friends/c', { uid: 'c', name: 'كريم' }); await H.settle();          // صديق جديد → إعادة رسم
    r.ok(friendCards(H).length === 2, `القائمة لم تُرسم من جديد (${friendCards(H).length})`);
    H.fb.set('users/b/presence', { state: 'online', lastSeen: 3 }); await H.settle();
    r.ok(stateOf(H, 'باسل') === 'online', `بعد إضافة صديق: حالة باسل تجمّدت (${stateOf(H, 'باسل')}، المطلوب online)`);
    r.ok(stateOf(H, 'كريم') === 'online', `الصديق الجديد بلا حالة (${stateOf(H, 'كريم')})`);
    H.fb.set('users/me/friends/c', null); await H.settle();                                 // حذف صديق → إعادة رسم
    H.fb.set('users/b/presence', { state: 'playing', lastSeen: 4 }); await H.settle();
    r.ok(friendCards(H).length === 1 && stateOf(H, 'باسل') === 'playing', `بعد حذف صديق: حالة باسل تجمّدت (${stateOf(H, 'باسل')})`);
    for (let i = 0; i < 5; i++) {                                                           // إعادات رسم متتالية
      H.fb.set('users/me/friends/c', i % 2 ? null : { uid: 'c', name: 'كريم' }); await H.settle();
    }
    r.ok(H.fb.activeListeners('users/b/presence') === 1, `مستمعو حضور باسل تراكموا أو اختفوا (${H.fb.activeListeners('users/b/presence')}، المطلوب 1)`);
    // 3.3د: main.js الحقيقية تطفئ long-polling (rtdbSetup.js) مرة واحدة وقبل أول اتصال بالقاعدة
    r.ok(H.fb.wsOnly === 1 && H.fb.wsOnlyAtFirstRef === 1, `forceWebSockets مرة واحدة قبل أول ref (مرات ${H.fb.wsOnly}، عند أول ref ${H.fb.wsOnlyAtFirstRef})`);
    r.ok(H.fb.activeListeners('users/c/presence') === 1, `مستمع حضور كريم (${H.fb.activeListeners('users/c/presence')}، المطلوب 1 — هو ظاهر الآن)`);
    r.ok(H.timers.size === timers0 + 1, `المؤقّتات الدورية تتراكم مع إعادة الرسم (${timers0} → ${H.timers.size}، المطلوب ${timers0 + 1})`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ─── 2. الخروج = صفحة جديدة نظيفة، بعد إلغاء دعوة تنتظر ────────────────
export async function logoutFreshPage() {
  const r = checker('تسجيل الخروج: الدعوة القائمة تُلغى ثم صفحة جديدة نظيفة (1.11-ب)');
  const H = await bootApp({ data: {
    'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' } } },
    // 3.3أ-2: الدعوة لصديق فقط (القاعدة تتطلّب أن يحمل المدعوّ المرسلَ في قائمته) — والصداقة متبادلة دائماً
    'users/b': { uid: 'b', name: 'باسل', presence: { state: 'online', lastSeen: 1 }, friends: { me: { uid: 'me', name: 'أنا' } } },
  } });
  try {
    $(H, 'friends-btn').click();
    cardOf(H, 'باسل')?.querySelector('.btn-invite')?.click();
    await H.settle(0, 40);
    const inv = H.fb.get('invites/b');
    r.ok(inv?.fromUid === 'me' && !!inv?.roomCode, `الدعوة لم تُرسل${errText(H)}`);
    const room = inv?.roomCode;
    r.ok(!!(room && H.fb.get(`rooms/${room}`)), 'غرفة الدعوة لم تُنشأ');
    r.ok(H.reloads === 0, 'إعادة تحميل قبل الخروج');
    $(H, 'logout-btn').click();
    await H.settle(0, 60);
    r.ok(H.fb.auth.currentUser === null, 'لم يُسجَّل الخروج');
    r.ok(H.fb.get('invites/b') === null, 'الدعوة بقيت عند الصديق بعد الخروج');
    r.ok(!H.fb.get(`rooms/${room}`)?.status || H.fb.get(`rooms/${room}`) === null, 'غرفة الدعوة بقيت تنتظر');
    r.ok(H.reloads === 1, `الصفحة لم تُعد بعد الخروج (عدد الإعادات ${H.reloads}، المطلوب 1)`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ─── 3. خروج من مكان آخر، ودخول بنفس الصفحة، وحساب آخر: لا تهيئة ثانية أبداً ───
export async function accountChangesSamePage() {
  const r = checker('خروج من تبويب آخر، أو دخول ثانٍ بنفس الصفحة، أو حساب آخر: صفحة جديدة — لا تهيئة فوق تهيئة (1.11-ب)');
  const data = {
    // 3.3أ: الصداقة من الطرفين حتى يُقرأ حضور باسل (يقرؤه أصدقاؤه فقط)
    'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' } } },
    'users/b': { uid: 'b', name: 'باسل', friends: { me: { uid: 'me', name: 'أنا' } }, presence: { state: 'online', lastSeen: 1 } },
  };
  // (أ) خروج لم يأتِ من الزر (تبويب آخر / انتهاء الجلسة) ثم دخول من جديد بنفس الصفحة
  let H = await bootApp({ data });
  try {
    const friendsL = H.fb.activeListeners('users/me/friends');
    $(H, 'messages-btn').click();
    r.ok(!$(H, 'messages-panel').classList.contains('hidden'), 'زر الرسائل لا يفتح أصلاً');
    $(H, 'close-messages-btn').click();
    H.fb.signOutNow(); await H.settle(0, 40);
    r.ok(H.reloads === 1, `خروج من مكان آخر: الصفحة لم تُعد (${H.reloads})`);
    H.fb.signInAs(ME); await H.settle(0, 40);          // لو بقيت الصفحة (الإعادة لم تكتمل بعد) ودخل من جديد
    r.ok(H.fb.activeListeners('users/me/friends') === friendsL,
      `دخول ثانٍ بنفس الصفحة بنى التهيئة من جديد فوق القديمة (مستمعو قائمة الأصدقاء ${friendsL} → ${H.fb.activeListeners('users/me/friends')})`);
    $(H, 'messages-btn').click();
    r.ok(!$(H, 'messages-panel').classList.contains('hidden'), 'بعد الخروج والدخول بنفس الصفحة: زر الرسائل ينفتح وينسكّر بنفس الضغطة');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, '(أ) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  // (ب) حساب آخر يدخل دون خروج بينهما
  H = await bootApp({ data });
  try {
    H.fb.signInAs({ uid: 'other', displayName: 'غيري', email: 'o@x.com' }); await H.settle(0, 40);
    r.ok(H.reloads === 1, `حساب آخر بنفس الصفحة: الصفحة لم تُعد (${H.reloads})`);
    r.ok($(H, 'user-name').textContent === 'أنا', `واجهة الحساب الأول تبدّلت قبل الإعادة (${$(H, 'user-name').textContent})`);
  } catch (e) { r.ok(false, '(ب) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  // (ج) أول تحميل بلا دخول، ثم دخول: تهيئة عادية بلا إعادة
  H = await bootApp({ user: null, data });
  try {
    r.ok(!$(H, 'auth-screen').classList.contains('hidden') && H.reloads === 0, 'بلا دخول: شاشة الدخول لم تظهر أو أُعيدت الصفحة');
    H.fb.accounts['me@x.com'] = { password: 'Aa1!aaaa', user: ME };
    $(H, 'login-email').value = 'me@x.com'; $(H, 'login-password').value = 'Aa1!aaaa';
    $(H, 'email-login-btn').click(); await H.settle(0, 40);
    r.ok($(H, 'auth-screen').classList.contains('hidden') && H.reloads === 0, `الدخول الأول لم يفتح اللعبة أو أعاد الصفحة (إعادات ${H.reloads})${errText(H)}`);
    r.ok(friendCards(H).length === 1 && stateOf(H, 'باسل') === 'online', 'بعد الدخول الأول: الأصدقاء لم يظهروا أو بلا حالة');
  } catch (e) { r.ok(false, '(ج) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ─── 4. ترقية الضيف: الاسم والصورة يُحفظان، وصفحة جديدة تفتح كل الميزات ───
export async function guestUpgrade() {
  const r = checker('ترقية الضيف (Google وإيميل): ملفه يُحدَّث باسمه الجديد ثم صفحة جديدة (1.11-ج)');
  const GUEST = { uid: 'anon_1', isAnonymous: true };
  for (const via of ['google', 'email']) {
    const H = await bootApp({ user: GUEST });
    try {
      r.ok(H.fb.get('users/anon_1/name') === 'لاعب', `${via}: ملف الضيف لم يُنشأ باسم "لاعب"`);
      r.ok($(H, 'friends-btn').classList.contains('hidden'), `${via}: زر الأصدقاء ظاهر للضيف`);
      $(H, 'upgrade-btn').click(); await H.settle();
      if (via === 'google') {
        H.fb.nextPopupUser = { displayName: 'هيا', email: 'haya@x.com', photoURL: GPHOTO };
        $(H, 'upgrade-google-btn').click();
      } else {
        $(H, 'upgrade-name').value = 'سمر'; $(H, 'upgrade-email').value = 'samar@x.com'; $(H, 'upgrade-password').value = 'Aa1!aaaa';
        $(H, 'upgrade-email-btn').click();
      }
      await H.settle(0, 40);
      const want = via === 'google' ? 'هيا' : 'سمر';
      r.ok(H.fb.get('users/anon_1/name') === want, `${via}: الاسم في الملف بقي "${H.fb.get('users/anon_1/name')}" (المطلوب ${want})`);
      r.ok(H.fb.auth.currentUser?.displayName === want, `${via}: اسم الحساب نفسه لم يُضبط (${H.fb.auth.currentUser?.displayName})`);
      if (via === 'google') r.ok(H.fb.get('users/anon_1/photo') === GPHOTO, 'google: الصورة لم تُحفظ');
      r.ok(H.fb.get('users/anon_1/email') == null, `${via}: الإيميل كُتب في الملف العام (يقرؤه كل من يبحث عن صديق)`);
      r.ok(H.reloads === 1, `${via}: الصفحة لم تُعد بعد الترقية (${H.reloads}) — كانت تبقى واجهة الضيف`);
      r.ok(H.errors.length === 0, `${via}: أخطاء` + errText(H));
    } catch (e) { r.ok(false, `${via} خطأ: ` + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  return r;
}

// ─── 4ب. التسجيل بإيميل: الملف يُحفظ قبل وصول الاسم — يجب أن ينتهي باسمه لا "لاعب" ───
export async function registrationName() {
  const r = checker('التسجيل بإيميل: اسمه في ملفه العام هو ما كتبه — لا "لاعب" (سباق حفظ الملف — مراجعة 1.11)');
  const H = await bootApp({ user: null });
  try {
    $(H, 'register-name').value = 'سارة'; $(H, 'register-email').value = 'sara@x.com'; $(H, 'register-password').value = 'Aa1!aaaa';
    $(H, 'email-register-btn').click();
    await H.settle(0, 60);
    const uid = H.fb.auth.currentUser?.uid;
    r.ok(!!uid && $(H, 'auth-screen').classList.contains('hidden'), `التسجيل لم يدخل اللعبة${errText(H)}`);
    r.ok(H.fb.get(`users/${uid}/name`) === 'سارة', `الاسم في الملف "${H.fb.get(`users/${uid}/name`)}" (المطلوب سارة) — يجده أصدقاؤه في البحث`);
    r.ok($(H, 'user-name').textContent === 'سارة', `الاسم في الشريط "${$(H, 'user-name').textContent}" (المطلوب سارة)`);
    r.ok(H.fb.get(`users/${uid}/uid`) === uid && H.fb.get(`users/${uid}/joinedAt`) > 0, 'الملف ناقص (uid/joinedAt) — الكتابة سبقت إنشاءه');
    r.ok(H.reloads === 0, 'التسجيل أعاد الصفحة');
    // ملف بقي "لاعب" (فشلت كتابة سابقة) يُصحَّح في الدخول التالي
    H.fb.set(`users/${uid}/name`, 'لاعب');
    const H2 = await bootApp({ user: { uid, displayName: 'سارة', email: 'sara@x.com' }, data: { [`users/${uid}`]: H.fb.get(`users/${uid}`) } });
    r.ok(H2.fb.get(`users/${uid}/name`) === 'سارة', `الدخول التالي لم يصحّح "لاعب" (${H2.fb.get(`users/${uid}/name`)})`);
    H2.close();
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  // (ب) اتصال بارد (أول دخول على شبكة بطيئة): الاسم يصل الحساب قبل أن يتصل التطبيق بالخادم — الكتابات المعلّقة تسبق
  // القراءات المعلّقة؛ المطلوب ملف كامل (uid/joinedAt/stats) لا "موجود ناقص" (مراجعة v36.0 الثالثة)
  const C = await bootApp({ user: null, cold: true });
  try {
    $(C, 'register-name').value = 'سارة'; $(C, 'register-email').value = 'sara2@x.com'; $(C, 'register-password').value = 'Aa1!aaaa';
    $(C, 'email-register-btn').click();
    await C.settle(0, 30);                                  // وصل الاسم للحساب والاتصال لم يقم بعد
    C.fb.connect(); await C.settle(0, 60);
    const uid = C.fb.auth.currentUser?.uid, prof = C.fb.get(`users/${uid}`) || {};
    r.ok(prof.uid === uid && prof.joinedAt > 0 && !!prof.stats, `اتصال بارد: الملف ناقص (${Object.keys(prof).join(',')}) — بلا uid لا يصله أي طلب صداقة`);
    // أول ما يصل الخادم تحت ملفه هو الملف الكامل — لا كتابة جزئية تسبق "هل الملف موجود؟" (حماية لإصلاح التسجيل وحده،
    // فطبقة الإكمال في الدخول تُخفي الكتابة الجزئية لو عادت — مراجعة v36.0 الرابعة)
    const first = C.fb.batches.find(b => b.path === `users/${uid}` || b.path.startsWith(`users/${uid}/`));
    r.ok(first && first.path === `users/${uid}` && first.keys.includes('uid') && first.keys.includes('joinedAt'),
      `اتصال بارد: أول كتابة تحت الملف ليست الملف الكامل (${JSON.stringify(first)})`);
    r.ok(prof.name === 'سارة', `اتصال بارد: الاسم "${prof.name}" (المطلوب سارة)`);
    r.ok(C.errors.length === 0, 'اتصال بارد: أخطاء' + errText(C));
  } catch (e) { r.ok(false, 'اتصال بارد خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  C.close();
  // (ج) ملف ناقص قائم (من نسخة سابقة) يُكمَل في الدخول التالي دون مسّ الموجود
  const P = await bootApp({ user: { uid: 'half', displayName: 'نصف', email: 'h@x.com' },
    data: { 'users/half': { name: 'نصف', lastSeen: 1, friends: { b: { uid: 'b', name: 'باسل' } } } } });
  try {
    const prof = P.fb.get('users/half') || {};
    r.ok(prof.uid === 'half' && prof.joinedAt > 0 && !!prof.stats && prof.friends?.b?.name === 'باسل', `الملف الناقص لم يُكمَل أو مُسّ الموجود (${JSON.stringify(prof).slice(0, 120)})`);
  } catch (e) { r.ok(false, 'ملف ناقص خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  P.close();
  return r;
}

// ─── 4ج. Firebase يكرّر حدث الحساب نفسه: لا تهيئة ثانية ولا إعادة ─────────
export async function repeatedSameAccountEvent() {
  const r = checker('حدث دخول مكرّر للحساب نفسه (حماية): لا تهيئة ثانية ولا إعادة تحميل (مراجعة 1.11)');
  const H = await bootApp({ data: {
    'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' } } },
    'users/b': { uid: 'b', name: 'باسل', presence: { state: 'online', lastSeen: 1 } },
  } });
  try {
    const friendsL = H.fb.activeListeners('users/me/friends');
    for (const cb of [...H.fb.auth.listeners]) cb(H.fb.auth.currentUser);     // كأن Firebase كرّر الحدث
    await H.settle(0, 40);
    r.ok(H.reloads === 0, `أُعيدت الصفحة لحدث مكرّر (${H.reloads})`);
    r.ok(H.fb.activeListeners('users/me/friends') === friendsL, `تهيئة ثانية: مستمعو قائمة الأصدقاء ${friendsL} → ${H.fb.activeListeners('users/me/friends')}`);
    $(H, 'messages-btn').click();
    r.ok(!$(H, 'messages-panel').classList.contains('hidden'), 'زر الرسائل ينفتح وينسكّر بنفس الضغطة بعد الحدث المكرّر');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ─── 5. أسماء الآخرين وصورهم في الواجهات المبنية بالـDOM ───────────────
export async function namesAndPhotosInDomUIs() {
  const r = checker('أسماء خبيثة وصور من مضيفين آخرين: الأصدقاء، البحث، الطلبات، المتصدرون، المحادثة (مراجعة 1.10)');
  const H = await bootApp({ data: {
    'users/me': { uid: 'me', name: 'أنا',
      friends: { x: { uid: 'x', name: XSS_NAME, photo: 'javascript:window.__xss=9' }, g: { uid: 'g', name: 'غادة', photo: GPHOTO },
                 t: { uid: 't', name: QUOTES, photo: 'https://tracker.example/p.png' }, a: { uid: 'a', name: [1, 2] } },
      friendRequests: { q: { uid: 'q', name: XSS_NAME } } },
    'users/x': { uid: 'x', name: XSS_NAME, photo: 'data:image/svg+xml,<svg onload=alert(1)>', xp: 50 },
    'users/g': { uid: 'g', name: 'غادة', photo: GPHOTO, xp: 40 },
    'users/t': { uid: 't', name: QUOTES, photo: 'https://tracker.example/p.png', xp: 30 },
    'users/n1': { uid: 'n1', name: [1, 2] }, 'users/n2': { uid: 'n2', name: 77 }, 'users/n3': { uid: 'n3', name: { a: 1 } }, 'users/n4': 'نص',
    'users/me/matchHistory': { m1: { vs: [1, 2], mode: 'online' }, m2: { vs: 5, mode: 'online' }, m3: { vs: { a: 1 }, mode: 'online' }, m4: { vs: 'سامي', mode: 'online' } },
    [`chats/a_me/-Nm1`]: { fromUid: 'a', text: XSS_MSG, ts: 1 },
  } });
  try {
    $(H, 'friends-btn').click(); await H.settle();
    const fl = $(H, 'friends-list');
    r.ok(injected(H) === 0, `حُقنت عناصر (${H.doc.querySelectorAll('.xss').length})`);
    r.ok(friendCards(H).length === 4, `الأصدقاء الأربعة لم يظهروا (${friendCards(H).length})${errText(H)}`);
    r.ok(!!cardOf(H, XSS_NAME) && !!cardOf(H, QUOTES), 'الأسماء الخبيثة/بعلامات تنصيص لا تظهر حرفياً');
    const imgs = [...fl.querySelectorAll('img')];
    r.ok(imgs.length === 1 && imgs[0].getAttribute('src') === GPHOTO && imgs[0].referrerPolicy === 'no-referrer',
      `الصور: المطلوب صورة Google وحدها وبلا referrer (${imgs.map(i => i.getAttribute('src')).join(' , ')})`);
    r.ok(cardOf(H, XSS_NAME)?.querySelector('.friend-avatar-placeholder')?.textContent === '<', 'صورة javascript: لم تُستبدل بالحرف الأول');
    r.ok(cardOf(H, QUOTES)?.querySelector('.friend-avatar-placeholder')?.textContent === 'أ', 'صورة مضيف آخر لم تُستبدل بالحرف الأول');
    // الطلبات
    r.ok($(H, 'friend-requests-list').textContent.includes(XSS_NAME), 'اسم صاحب الطلب لا يظهر حرفياً');
    // البحث — ومعه ملفات أسماؤها ليست نصاً (كانت تكسر البحث لكل المستخدمين — مراجعة 1.11)
    $(H, 'friends-search-input').value = 'img'; $(H, 'friends-search-btn').click(); await H.settle(0, 10);
    r.ok($(H, 'search-results').textContent.includes(XSS_NAME) && injected(H) === 0, `نتيجة البحث لا تُظهر الاسم حرفياً أو حُقنت${errText(H)}`);
    r.ok($(H, 'friends-search-btn').textContent === '🔍', `زر البحث بقي "${$(H, 'friends-search-btn').textContent}" (البحث تعطّل)`);
    $(H, 'friends-search-input').value = '77'; $(H, 'friends-search-btn').click(); await H.settle(0, 10);
    r.ok($(H, 'search-results').textContent.includes('77'), 'ملف اسمه رقم لا يظهر في البحث');
    // فشل البحث نفسه (صلاحيات/شبكة): الزر يرجع ورسالة واضحة — 3.3أ: البحث يقرأ profiles
    H.fb.failNextGet = 'profiles';
    $(H, 'friends-search-input').value = 'غادة'; $(H, 'friends-search-btn').click(); await H.settle(0, 10);
    r.ok($(H, 'friends-search-btn').textContent === '🔍' && $(H, 'search-results').textContent.includes('تعذّر البحث'),
      `فشل البحث: الزر "${$(H, 'friends-search-btn').textContent}" والنتيجة "${$(H, 'search-results').textContent.trim().slice(0, 40)}"`);
    // طلبات الصداقة وقائمة الأصدقاء: المعرّف من مفتاح المدخل لا من حقل uid داخله (يكتبه الطرف الآخر — مراجعة v36.0 الرابعة)
    // (v36.1 — 1.13: طلب حقيقي يحمل دليل مرسله في ملفه sentRequests/<أنا> — بدونه لا يُقبل)
    H.fb.set('users/x2', { uid: 'x2', name: 'إكس', sentRequests: { me: Date.now() } });
    H.fb.set('users/me/friendRequests/x2', { uid: 'w', name: 'إكس' });
    H.fb.set('users/me/friendRequests/nouid', { name: 'بلا معرّف' });
    H.fb.set('users/me/friendRequests/ghost', { uid: 'ghost', name: 'شبح' });
    await H.settle(0, 10);
    const reqCard = name => [...$(H, 'friend-requests-list').querySelectorAll('.friend-card')].find(c => c.querySelector('.friend-name')?.textContent === name);
    reqCard('إكس')?.querySelector('.btn-accept')?.click(); await H.settle(0, 20);
    r.ok(!!H.fb.get('users/me/friends/x2') && H.fb.get('users/me/friends/w') == null && H.fb.get('users/w/friends/me') == null
      && H.fb.get('users/me/friendRequests/x2') == null,
      `قبول طلب يدّعي uid غيره: صادق شخصاً ثالثاً أو بقي الطلب (x2: ${!!H.fb.get('users/me/friends/x2')}, w: ${JSON.stringify(H.fb.get('users/me/friends/w'))}, طلب: ${JSON.stringify(H.fb.get('users/me/friendRequests/x2'))})`);
    reqCard('بلا معرّف')?.querySelector('.btn-reject')?.click(); await H.settle(0, 20);
    r.ok(H.fb.get('users/me/friendRequests/nouid') == null, 'طلب بلا uid لا يُرفض (يبقى للأبد)');
    // طلب بمفتاح لا ملف له (وهمي/حساب حُذف): "قبول" يحذفه ولا يكتب صداقة ولا عقدة باسمه
    reqCard('شبح')?.querySelector('.btn-accept')?.click(); await H.settle(0, 20);
    r.ok(H.fb.get('users/me/friendRequests/ghost') == null && H.fb.get('users/me/friends/ghost') == null && H.fb.get('users/ghost') == null,
      `قبول طلب بلا ملف كتب صداقة أو عقدة (صديق: ${JSON.stringify(H.fb.get('users/me/friends/ghost'))}, عقدة: ${JSON.stringify(H.fb.get('users/ghost'))})`);
    H.fb.set('users/me/friends/fd', { uid: 'victim', name: 'فادي' }); await H.settle(0, 10);
    r.ok(cardOf(H, 'فادي')?.querySelector('.btn-invite')?.dataset.uid === 'fd', `بطاقة صديق تدّعي uid غيره: أزرارها لـ ${cardOf(H, 'فادي')?.querySelector('.btn-invite')?.dataset.uid} (المطلوب fd)`);
    // وإشعار رسالته يصل (المتابعة على محادثته هو لا على uid المكتوب)، والرسالة الخبيثة فيه نص
    H.fb.set('chats/fd_me/-Nnew1', { fromUid: 'fd', text: XSS_MSG, ts: Date.now() + 1000 }); await H.settle(0, 10);
    const notif = H.doc.getElementById('chat-notification');
    r.ok(!!notif && notif.style.display === 'flex' && notif.textContent.includes('فادي') && notif.textContent.includes(XSS_MSG.slice(0, 30)) && injected(H) === 0,
      `إشعار رسالة الصديق لم يصل أو حُقن (${notif ? notif.textContent.slice(0, 50) : 'لا إشعار'})`);
    // المعرّف من مفتاح الملف لا من حقل uid داخله (يكتبه صاحبه): طلب الصداقة يذهب لصاحب الملف نفسه
    // 3.3أ: البحث من profiles — نزرع ملفه العام (المعرّف من المفتاح k1، لا من حقل uid المزوّر "victim")
    H.fb.set('users/k1', { uid: 'victim', name: 'خداع' });
    H.fb.set('profiles/k1', { name: 'خداع', photo: '', xp: 0 });
    $(H, 'friends-search-input').value = 'خداع'; $(H, 'friends-search-btn').click(); await H.settle(0, 10);
    $(H, 'search-results').querySelector('.btn-add')?.click(); await H.settle(0, 20);
    r.ok(!!H.fb.get('users/k1/friendRequests/me') && !!H.fb.get('users/me/sentRequests/k1') && H.fb.get('users/victim') == null,
      `طلب الصداقة ذهب لحقل uid المكتوب لا لصاحب الملف، أو بلا دليل في ملفي (k1: ${!!H.fb.get('users/k1/friendRequests/me')}, دليل: ${!!H.fb.get('users/me/sentRequests/k1')}, victim: ${JSON.stringify(H.fb.get('users/victim'))})`);
    // الإنجازات بعد مباراة: سجل فيه أسماء خصوم ليست نصاً (يكتبها الخصوم) لا يكسر حسابها
    const A = await H.import('js/achievements.js');
    let got = null;
    try { got = await A.checkAchievements({ mode: 'online', result: 'loss', myScore: 0, oppScore: 0, currentStreak: 0 }, {}, 4); } catch (e) { got = e; }
    r.ok(Array.isArray(got) && got.includes('social_3'), `الإنجازات تعطّلت بسجل فيه أسماء ليست نصاً (${got instanceof Error ? got.message : got})`);
    // المتصدرون
    $(H, 'leaderboard-btn').click(); await H.settle(0, 10);
    const lb = $(H, 'leaderboard-list');
    r.ok(lb.textContent.includes(XSS_NAME) && lb.textContent.includes(QUOTES) && injected(H) === 0, `المتصدرون: الأسماء لا تظهر حرفياً أو حُقنت${errText(H)}`);
    const lbImgs = [...lb.querySelectorAll('img')];
    r.ok(lbImgs.length >= 1 && lbImgs.every(i => i.getAttribute('src').startsWith('https://lh3.googleusercontent.com/') && i.referrerPolicy === 'no-referrer'),
      `المتصدرون: صور من مضيفين آخرين (${lbImgs.map(i => i.getAttribute('src')).join(' , ')})`);
    // المحادثة: اسم ليس نصاً، ورسالة خبيثة
    cardOf(H, '1,2')?.querySelector('.btn-chat')?.click(); await H.settle(0, 10);
    r.ok($(H, 'chat-with-name').textContent === '1,2' && $(H, 'chat-with-avatar').textContent === '1', `فتح محادثة صديق اسمه ليس نصاً تعطّل (${$(H, 'chat-with-name').textContent})${errText(H)}`);
    r.ok($(H, 'chat-messages').textContent.includes(XSS_MSG) && injected(H) === 0, 'رسالة المحادثة لا تظهر حرفياً أو حُقنت');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}


// ─── 6. الأصدقاء فوق قواعد الأمان الحقيقية (v36.1 — الخطوة 1.13) ─────────
// القواعد القديمة (الإنتاج حتى 2026-10-19) كانت ترفض كل كتابة في ملف الآخر: لا طلب يصل، والحذف من طرف واحد،
// والواجهة تقول "✅ أُرسل" قبل الكتابة. الآن: الطلب = صندوقه + دليلي في ملفي، والقبول والحذف من الطرفين بكتابة واحدة.
// الطرف الآخر يُحاكى بـ fb.writeAs (جهازه يكتب بالقواعد نفسها).
const SVT = { '.sv': 'timestamp' };   // 3.3ج-2: الطلب ودليله بوقت الخادم (كما يكتبهما friends.js)
const searchFor = async (H, q) => { $(H, 'friends-search-input').value = q; $(H, 'friends-search-btn').click(); await H.settle(0, 10); };
const flashText = H => ($(H, 'friends-flash') && !$(H, 'friends-flash').classList.contains('hidden')) ? $(H, 'friends-flash').textContent : '';
// قبول من جهاز الطرف الآخر كما يفعل friends.js (يستهلك الدليل)؛ consume=false: كما تفعل نسخة أقدم (يبقى الدليل لتنظيف المرسل)
// زر بطاقة شخص في نتائج البحث كما هو الآن (يُعاد رسمه مع كل تغيّر — v36.2)
const searchBtn = (H, uid) => $(H, 'search-results').querySelector(`button[data-uid="${uid}"]`);
const acceptAs = (H, accepter, sender, names = {}, { consume = true } = {}) => H.fb.writeAs(accepter, [
  [`users/${accepter}/friends/${sender}`, { uid: sender, name: names[sender] || sender, since: 1 }],
  [`users/${sender}/friends/${accepter}`, { uid: accepter, name: names[accepter] || accepter, since: 1 }],
  [`users/${accepter}/friendRequests/${sender}`, null],
  ...(consume ? [[`users/${sender}/sentRequests/${accepter}`, null]] : [])]);
export async function friendsUnderRules() {
  const r = checker('الأصدقاء فوق قواعد الأمان الحقيقية: طلب يصل، قبول وحذف من الطرفين، ولا فشل صامت (1.13)');
  // (أ) القواعد الجديدة: إرسال ← قبول من جهازه ← حالة حيّة ← حذف من الطرفين ← لا عودة بلا طلب جديد
  {
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا' },
      'users/b': { uid: 'b', name: 'باسل', presence: { state: 'online', lastSeen: 1 } },
    } });
    H.win.confirm = () => true;
    try {
      $(H, 'friends-btn').click(); await H.settle();
      await searchFor(H, 'باسل');
      const add = $(H, 'search-results').querySelector('.btn-add');
      r.ok(add?.textContent === '➕ إضافة', `(أ) زر الإضافة غير ظاهر (${add?.textContent})`);
      add?.click(); await H.settle(0, 20);
      r.ok(!!H.fb.get('users/b/friendRequests/me') && !!H.fb.get('users/me/sentRequests/b'),
        `(أ) الطلب لم يصل صندوقه أو بلا دليل في ملفي (طلب: ${!!H.fb.get('users/b/friendRequests/me')}, دليل: ${!!H.fb.get('users/me/sentRequests/b')})`);
      r.ok(searchBtn(H, 'b')?.textContent === '✅ أُرسل', `(أ) الزر بعد الإرسال "${searchBtn(H, 'b')?.textContent}"`);
      const ok = acceptAs(H, 'b', 'me', { b: 'باسل', me: 'أنا' }); await H.settle(0, 20);
      r.ok(ok.ok, `(أ) قبول باسل من جهازه رفضته القواعد (${ok.path})`);
      r.ok(stateOf(H, 'باسل') === 'online', `(أ) باسل لم يظهر في قائمتي بحالته بعد قبوله (${stateOf(H, 'باسل')})${errText(H)}`);
      r.ok(H.fb.get('users/me/sentRequests/b') == null, '(أ) دليل طلبي بقي بعد القبول (إذن مفتوح ليعيد نفسه لقائمتي)');
      H.fb.set('users/b/presence', { state: 'playing', lastSeen: 2 }); await H.settle();
      r.ok(stateOf(H, 'باسل') === 'playing', `(أ) حالة باسل بعد إضافته ليست حيّة (${stateOf(H, 'باسل')}) — باقي فحص 4`);
      await searchFor(H, 'باسل');
      r.ok($(H, 'search-results').querySelector('.btn-add-done')?.textContent === '✓ صديقك' && !$(H, 'search-results').querySelector('.btn-add'),
        '(أ) البحث عن صديق حالي يعرض "➕ إضافة" بدل "✓ صديقك"');
      cardOf(H, 'باسل')?.querySelector('.btn-remove')?.click(); await H.settle(0, 20);
      r.ok(H.fb.get('users/me/friends/b') == null && H.fb.get('users/b/friends/me') == null,
        `(أ) الحذف لم يكن من الطرفين (عندي: ${!!H.fb.get('users/me/friends/b')}, عنده: ${!!H.fb.get('users/b/friends/me')})`);
      const back = H.fb.writeAs('b', [['users/me/friends/b', { uid: 'b', name: 'باسل' }]]);
      r.ok(!back.ok && H.fb.get('users/me/friends/b') == null, '(أ) باسل أعاد نفسه لقائمتي بلا طلب جديد مني');
      const forced = H.fb.writeAs('x', [['users/me/friends/x', { uid: 'x', name: 'متطفّل' }]]);
      r.ok(!forced.ok, '(أ) غريب أضاف نفسه لقائمتي بلا طلب');
      r.ok(H.errors.length === 0, '(أ) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(أ) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ب) صداقة من طرف واحد (حالة أ وب بعد فحص 4): عنده أنا، وعندي لا هو → أضيفه، يقبل، تكتمل من الطرفين
  {
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا' },
      'users/b': { uid: 'b', name: 'باسل', friends: { me: { uid: 'me', name: 'أنا' } } },
    } });
    try {
      $(H, 'friends-btn').click(); await H.settle();
      await searchFor(H, 'باسل');
      $(H, 'search-results').querySelector('.btn-add')?.click(); await H.settle(0, 20);
      r.ok(!!H.fb.get('users/b/friendRequests/me'), '(ب) الطلب لم يصل من هو أصلاً يعدّني صديقاً');
      const ok = acceptAs(H, 'b', 'me', { b: 'باسل', me: 'أنا' }, { consume: false }); await H.settle(0, 20);   // قبِل من نسخة أقدم
      r.ok(ok.ok && !!H.fb.get('users/me/friends/b') && !!H.fb.get('users/b/friends/me'), `(ب) الصداقة لم تكتمل من الطرفين (${ok.path || ''})`);
      r.ok(H.fb.get('users/me/sentRequests/b') == null, '(ب) قبول من نسخة أقدم ترك دليل طلبي ولم تنظّفه صفحتي');
      r.ok(H.errors.length === 0, '(ب) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ب) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ب2) صداقة من طرف واحد من جهتي: هو في قائمتي وأنا لست في قائمته → البحث يعرض "➕ إضافة" (لا "✓ صديقك")، ودليل
  // طلبي يبقى حتى يقبل (تنظيف الأدلة لا يمحوه لأنه في قائمتي)، وقبوله يكملها
  {
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' } } },
      'users/b': { uid: 'b', name: 'باسل' },
    } });
    try {
      $(H, 'friends-btn').click(); await H.settle();
      await searchFor(H, 'باسل');
      const add = $(H, 'search-results').querySelector('.btn-add');
      r.ok(!!add && !$(H, 'search-results').querySelector('.btn-add-done'), '(ب2) صداقة من طرف واحد يعرضها البحث "✓ صديقك" فلا يصلحها شيء');
      add?.click(); await H.settle(0, 30);
      r.ok(!!H.fb.get('users/b/friendRequests/me') && !!H.fb.get('users/me/sentRequests/b'),
        `(ب2) الطلب أو دليله لم يبقيا حتى القبول (طلب: ${!!H.fb.get('users/b/friendRequests/me')}, دليل: ${!!H.fb.get('users/me/sentRequests/b')})`);
      const ok = acceptAs(H, 'b', 'me', { b: 'باسل', me: 'أنا' }); await H.settle(0, 20);
      r.ok(ok.ok && !!H.fb.get('users/b/friends/me'), `(ب2) قبوله لم يكمل الصداقة (${ok.path || ''})`);
      await searchFor(H, 'باسل');
      r.ok(!!$(H, 'search-results').querySelector('.btn-add-done'), '(ب2) بعد اكتمالها لا يعرض البحث "✓ صديقك"');
      r.ok(H.errors.length === 0, '(ب2) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ب2) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ب3) مدخلي في قائمته ليس مدخل صداقة (قيمة true لا كائن): ليست صداقة من الطرفين — البحث "➕ إضافة" والتنظيف لا يمحو
  // دليل طلبي (تعريف واحد للمدخل: كائن، كالقائمة نفسها — مراجعة v36.1 الثانية)؛ ثم حذفه وطلبي قائم: يُسحب الطلب معه
  {
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' } } },
      'users/b': { uid: 'b', name: 'باسل', friends: { me: true } },
    } });
    H.win.confirm = () => true;
    try {
      $(H, 'friends-btn').click(); await H.settle();
      await searchFor(H, 'باسل');
      const add = $(H, 'search-results').querySelector('.btn-add');
      r.ok(!!add, '(ب3) مدخل ليس كائناً عُدّ صداقة من الطرفين ("✓ صديقك")');
      add?.click(); await H.settle(0, 30);
      r.ok(!!H.fb.get('users/b/friendRequests/me') && !!H.fb.get('users/me/sentRequests/b'), '(ب3) التنظيف محا دليل طلبي لمدخل ليس كائناً');
      cardOf(H, 'باسل')?.querySelector('.btn-remove')?.click(); await H.settle(0, 20);
      r.ok(H.fb.get('users/me/friends/b') == null && H.fb.get('users/b/friends/me') == null
        && H.fb.get('users/b/friendRequests/me') == null && H.fb.get('users/me/sentRequests/b') == null,
        `(ب3) الحذف وطلبي قائم: بقي الطلب في صندوقه أو دليله (طلب: ${!!H.fb.get('users/b/friendRequests/me')}, دليل: ${!!H.fb.get('users/me/sentRequests/b')})`);
      r.ok(H.errors.length === 0, '(ب3) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ب3) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ج) طلب قديم بلا دليل في ملف مرسله (من نسخة قبل v36.1): القبول يحذفه ويقول ذلك — لا صداقة من طرف واحد
  {
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', friendRequests: { o: { uid: 'o', name: 'عمر' } } },
      'users/o': { uid: 'o', name: 'عمر' },
    } });
    try {
      $(H, 'friends-btn').click(); await H.settle();
      const card = [...$(H, 'friend-requests-list').querySelectorAll('.friend-card')].find(c => c.querySelector('.friend-name')?.textContent === 'عمر');
      card?.querySelector('.btn-accept')?.click(); await H.settle(0, 20);
      r.ok(H.fb.get('users/me/friendRequests/o') == null && H.fb.get('users/me/friends/o') == null && H.fb.get('users/o/friends/me') == null,
        `(ج) طلب بلا دليل: بقي أو كتب صداقة (طلب: ${!!H.fb.get('users/me/friendRequests/o')}, عندي: ${!!H.fb.get('users/me/friends/o')})`);
      r.ok(/نسخة قديمة/.test(flashText(H)), `(ج) لا رسالة تشرح (${flashText(H)})`);
      r.ok(H.errors.length === 0, '(ج) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ج) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ج2) الرفض يستهلك الدليل في ملف مرسله؛ وقبولٌ ثانٍ لطلب قُبل للتو من صفحة أخرى لي لا يقول "نسخة قديمة"
  {
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', friendRequests: { r: { uid: 'r', name: 'رامي' }, k: { uid: 'k', name: 'كمال' } },
        friends: { k: { uid: 'k', name: 'كمال' } } },
      'users/r': { uid: 'r', name: 'رامي', sentRequests: { me: Date.now() } },
      'users/k': { uid: 'k', name: 'كمال', friends: { me: { uid: 'me', name: 'أنا' } } },
    } });
    try {
      $(H, 'friends-btn').click(); await H.settle();
      const reqCard = n => [...$(H, 'friend-requests-list').querySelectorAll('.friend-card')].find(c => c.querySelector('.friend-name')?.textContent === n);
      reqCard('رامي')?.querySelector('.btn-reject')?.click(); await H.settle(0, 20);
      r.ok(H.fb.get('users/me/friendRequests/r') == null && H.fb.get('users/r/sentRequests/me') == null,
        `(ج2) الرفض: بقي الطلب أو دليله (طلب: ${!!H.fb.get('users/me/friendRequests/r')}, دليل: ${!!H.fb.get('users/r/sentRequests/me')})`);
      r.ok(!H.fb.writeAs('me', [['users/r/friends/me', { uid: 'me', name: 'أنا' }]]).ok, '(ج2) بعد الرفض: أستطيع إضافة نفسي لقائمة رامي بدليله');
      reqCard('كمال')?.querySelector('.btn-accept')?.click(); await H.settle(0, 20);
      r.ok(H.fb.get('users/me/friendRequests/k') == null && !!H.fb.get('users/me/friends/k') && !/نسخة قديمة|تعذّر/.test(flashText(H)),
        `(ج2) قبول ثانٍ لصداقة قائمة من الطرفين: "${flashText(H)}"`);
      r.ok(H.errors.length === 0, '(ج2) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ج2) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (د) قواعد بلا profiles (لو رُفعت الشيفرة قبل نشر قواعد المرحلة 1): البحث يتعطّل بلطف، وفشل الكتابة في ملف
  // الآخر (قواعد ما قبل v36.1) يُقال، ولا شيء يُكتب نصفه، ولا رفض بلا معالج (خطأ صامت)
  {
    const H = await bootApp({ rules: OLD_RULES, data: {
      'users/me': { uid: 'me', name: 'أنا', friends: { f: { uid: 'f', name: 'فرح' } }, friendRequests: { q: { uid: 'q', name: 'قيس' } } },
      'users/f': { uid: 'f', name: 'فرح', friends: { me: { uid: 'me', name: 'أنا' } } },
      'users/q': { uid: 'q', name: 'قيس', sentRequests: { me: Date.now() } },
      'users/b': { uid: 'b', name: 'باسل' },
    } });
    H.win.confirm = () => true;
    try {
      $(H, 'friends-btn').click(); await H.settle();
      // 3.3أ: الكود الجديد يقرأ profiles — تحت قواعد بلا profiles، البحث يتعطّل بلطف (رسالة واضحة، الزر يرجع،
      // بلا انهيار ولا رفض بلا معالج) لا أن ينهار
      await searchFor(H, 'باسل');
      r.ok($(H, 'friends-search-btn').textContent === '🔍' && /تعذّر البحث/.test($(H, 'search-results').textContent),
        `(د) تحت قواعد بلا profiles: البحث لم يتعطّل بلطف (الزر "${$(H, 'friends-search-btn').textContent}"، "${$(H, 'search-results').textContent.trim().slice(0, 40)}")`);
      cardOf(H, 'فرح')?.querySelector('.btn-remove')?.click(); await H.settle(0, 20);
      r.ok(!!H.fb.get('users/me/friends/f') && !!H.fb.get('users/f/friends/me') && /تعذّر حذف/.test(flashText(H)),
        `(د) حذف مرفوض: صار من طرف واحد أو بلا رسالة (عندي: ${!!H.fb.get('users/me/friends/f')}, عندها: ${!!H.fb.get('users/f/friends/me')}, "${flashText(H)}")`);
      const qc = [...$(H, 'friend-requests-list').querySelectorAll('.friend-card')].find(c => c.querySelector('.friend-name')?.textContent === 'قيس');
      qc?.querySelector('.btn-accept')?.click(); await H.settle(0, 20);
      r.ok(H.fb.get('users/me/friends/q') == null && H.fb.get('users/q/friends/me') == null && !!H.fb.get('users/me/friendRequests/q') && /تعذّر قبول/.test(flashText(H)),
        `(د) قبول مرفوض: كُتب نصفه أو اختفى الطلب أو بلا رسالة ("${flashText(H)}")`);
      r.ok(H.errors.length === 0, '(د) أخطاء (رفض بلا معالج = فشل صامت)' + errText(H));
    } catch (e) { r.ok(false, '(د) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  return r;
}


// ─── 7. اسم اللاعب 2 مفتاحاً في الإحصائيات (v36.1 — الخطوة 1.12) ──────────
// فحص 1 لـv36.0: "/" في اسم يقسم المسار فتختفي المباراة من الإحصائيات، و". # $ [ ]" يرفضها Firebase فلا تُسجَّل
// المباراة أصلاً (لا سجل ولا خبرة). الوهمي يتحقق من المفاتيح كالحزمة الحقيقية، واللعبة تعمل فوق القواعد.
export async function localStatsKeys() {
  const r = checker('اسم اللاعب 2 بأي رموز: المباراة تُحسب في الإحصائيات والسجل (والمحلي بلا خبرة — v41.0)، والأسماء القديمة على مفاتيحها (1.12)');
  const H = await bootApp({ data: {
    'users/me': { uid: 'me', name: 'أنا', xp: 0, stats: { local: { 'vs_سيمو': { name: 'سيمو', history: { 1: { r: 'w' }, 2: { r: 'l' } } } } } },
  } });
  try {
    const G = await H.import('js/ui/gameEnd.js');
    const cases = [
      ['<b>تجربة</b>', 'vs_<b>تجربة<%CPb>'], ['أبو.علي', 'vs_أبو%COعلي'], ['Player#1', 'vs_player%CD1'],
      ['Player%231', 'vs_player%231'],   // مكتوبٌ يشبه ترميزاً معتاداً لـ"#" — مفتاحه غير مفتاح Player#1 (لا تصادم)
      ['AC/DC', 'vs_ac%CPdc'], ['x[1]$', 'vs_x%FL1%FN%CE'], ['سيمو', 'vs_سيمو'],
    ];
    for (const [name, key] of cases) {
      const xp0 = Number(H.fb.get('users/me/xp')) || 0;
      const hist0 = Object.keys(H.fb.get('users/me/matchHistory') || {}).length;
      G.resetMatchTimer();
      await G.endGame({ aiMode: 'human', online: false, rows: 3, cols: 3, players: 2, multiPlayers: null,
        localPlayerNames: { 1: 'أنا', 2: name }, colors: ['#f00', '#00f'] }, { 1: 3, 2: 1 });
      await H.settle(0, 20);
      const st = H.fb.get(`users/me/stats/local/${key}`);
      const n = Object.keys(st?.history || {}).length;
      r.ok(st?.name === name && n === (name === 'سيمو' ? 3 : 1), `${name}: الإحصائيات تحت ${key} (${JSON.stringify(st)?.slice(0, 80)})`);
      const hist = Object.values(H.fb.get('users/me/matchHistory') || {});
      r.ok(hist.length === hist0 + 1 && hist.some(m => m.vs === name), `${name}: المباراة لم تُحفظ في السجل (${hist.length - hist0})`);
      r.ok((Number(H.fb.get('users/me/xp')) || 0) === xp0, `${name}: المحلي أعطى خبرة (قرار 2026-12-26: 0)`);
      const h2h = $(H, 'head-to-head');
      r.ok(!h2h.classList.contains('hidden') && h2h.textContent.includes(`أنت vs ${name}`) && h2h.textContent.includes(`🏆 ${name === 'سيمو' ? 2 : 1}`),
        `${name}: مربع "أنت vs" (${h2h.classList.contains('hidden') ? 'مخفي' : h2h.textContent.replace(/\s+/g, ' ').trim().slice(0, 60)})`);
    }
    // نافذة الإحصائيات: كل اسم بصفّه
    const SM = await H.import('js/ui/statsModal.js');
    await SM.renderStatsModal('me'); await H.settle(0, 10);
    const rows = [...H.doc.querySelectorAll('#stats-content .vs-name')].map(e => e.textContent);
    r.ok(cases.every(([name]) => rows.includes(name)), `نافذة الإحصائيات لا تُظهر كل الأسماء (${rows.join(' | ')})`);
    // أونلاين: معرّف خصم لا يصلح مفتاحاً (من بيانات الغرفة يكتبها الخصم) — لا يُكتب في مكان خاطئ ولا يُسقط حفظ المباراة
    const histLen = () => Object.keys(H.fb.get('users/me/matchHistory') || {}).length;
    for (const bad of ['a/b', 'x.y']) {
      const h0 = histLen();
      G.resetMatchTimer();
      await G.endGame({ aiMode: 'online', online: true, rows: 3, cols: 3, players: 2, onlinePlayerNum: 1, onlineOpponentUid: bad,
        multiPlayers: null, onlinePlayerNames: { 1: 'أنا', 2: 'خصم' }, colors: ['#f00', '#00f'] }, { 1: 3, 2: 1 });
      await H.settle(0, 20);
      r.ok(histLen() === h0 + 1, `معرّف خصم غير سليم (${bad}) أسقط حفظ المباراة`);
      r.ok(H.fb.get('users/me/stats/online') == null, `معرّف خصم غير سليم (${bad}) كُتب في الإحصائيات: ${JSON.stringify(H.fb.get('users/me/stats/online'))}`);
      r.ok($(H, 'head-to-head').classList.contains('hidden'), `معرّف خصم غير سليم (${bad}): مربع "أنت vs" ظاهر بأرقام لا شيء وراءها`);
    }
    // تعذّر قراءة السجل للإنجازات: الخبرة تُحسب رغم ذلك
    { const xp0 = Number(H.fb.get('users/me/xp')) || 0;
      H.fb.failNextGet = 'users/me/matchHistory';
      G.resetMatchTimer();
      await G.endGame({ aiMode: 'ai', aiDifficulty: 'easy', online: false, rows: 3, cols: 3, players: 2, multiPlayers: null,
        colors: ['#f00', '#00f'] }, { 1: 3, 2: 1 });   // (ضد الكمبيوتر: المحلي بلا خبرة منذ v41.0)
      await H.settle(0, 20);
      r.ok(H.fb.failNextGet === null && (Number(H.fb.get('users/me/xp')) || 0) > xp0, 'تعذّر قراءة السجل للإنجازات أسقط خبرة المباراة'); }
    // تعذّر قراءة الإحصائيات (شبكة/صلاحيات): المباراة تبقى في السجل وبخبرتها، ومربع "أنت vs" يُخفى وحده
    { const h0 = histLen(), xp0 = Number(H.fb.get('users/me/xp')) || 0;
      H.fb.failNextGet = 'users/me/stats';
      G.resetMatchTimer();
      await G.endGame({ aiMode: 'ai', aiDifficulty: 'easy', online: false, rows: 3, cols: 3, players: 2, multiPlayers: null,
        colors: ['#f00', '#00f'] }, { 1: 3, 2: 1 });   // (ضد الكمبيوتر: المحلي بلا خبرة منذ v41.0)
      await H.settle(0, 20);
      r.ok(H.fb.failNextGet === null, 'قراءة الإحصائيات لم تُجرَّب (الفحص لا يختبر شيئاً)');
      r.ok(histLen() === h0 + 1 && (Number(H.fb.get('users/me/xp')) || 0) > xp0, 'تعذّر قراءة الإحصائيات أسقط حفظ المباراة أو خبرتها');
      r.ok($(H, 'head-to-head').classList.contains('hidden'), 'مربع "أنت vs" ظاهر بلا أرقام بعد تعذّر الإحصائيات'); }
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}


// بديل PIXI لا يرسم شيئاً: كل خاصية/استدعاء/إنشاء يرجع بديلاً مثله (وليس "thenable" فلا يعلّق await)
export function pixiStub() {
  const handler = {
    get(t, k) {
      if (k === 'then') return undefined;
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === Symbol.iterator) return function* () {};
      if (!(k in t)) t[k] = pixiStub();
      return t[k];
    },
    set(t, k, v) { t[k] = v; return true; },
    apply() { return pixiStub(); },
    construct() { return pixiStub(); },
  };
  return new Proxy(function () {}, handler);
}

// ─── 8. الحضور يصحّح نفسه (v36.1 — الخطوة 1.14) ─────────────────────
// فحص 5 لـv36.0: "أ" ظهر "متصل" وهو في مباراة ضد الكمبيوتر، وتحديث الصفحة أصلحه. هنا اللعبة كاملة: مباراة ضد
// الكمبيوتر من شاشة الإعداد الحقيقية، ثم ما يجعل القاعدة تخالف الصفحة دون علمها (أمر انقطاع ينفّذه الخادم متأخراً
// والصفحة متصلة، وكتابة ترفضها القواعد)، والصفحة تصحّحها وحدها؛ وتقرير JAZAM_PRESENCE() بلا بيانات الحساب.
export async function presenceSelfHeal() {
  const r = checker('الحضور في اللعبة كاملة: "في مباراة" في كل مباراة بالصفحة نفسها (ضد الكمبيوتر ومحلي)، ويصحّح نفسه بعد أمر انقطاع متأخر أو كتابة مرفوضة، وJAZAM_PRESENCE() بلا بيانات الحساب (1.14)');
  const U = { uid: 'u7f3aQ', displayName: 'سرّي', email: 'secret@example.com', photoURL: GPHOTO, isAnonymous: false, providerData: [] };
  const sleep = ms => new Promise(res => setTimeout(res, ms));
  const data = { 'users/u7f3aQ': { uid: 'u7f3aQ', name: 'سرّي', email: 'secret@example.com' } };
  const startAI = async H => {
    H.win.PIXI = pixiStub();      // اللوحة ترسم بـPIXI (WebGL) — لا يوجد في jsdom: بديل يقبل كل شيء ولا يرسم
    const ai = [...H.doc.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('الكمبيوتر'));
    ai?.click(); $(H, 'start-game').click(); await H.settle(0, 20);
  };
  // (أ) أمر انقطاع ينفّذه الخادم والصفحة متصلة (اتصال قديم لاحظ الخادم سقوطه متأخراً)
  {
    const H = await bootApp({ user: U, data });
    const pres = () => H.fb.get('users/u7f3aQ/presence') || {};
    try {
      r.ok(pres().state === 'online' && typeof pres().by === 'string' && pres().by.length >= 6, `البداية: "متصل" بمعرّف الصفحة (${JSON.stringify(pres())})${errText(H)}`);
      r.ok(typeof H.win.JAZAM_PRESENCE === 'function', 'JAZAM_PRESENCE() غير موجود في الصفحة');
      await startAI(H);
      r.ok(!$(H, 'board').classList.contains('hidden') && pres().state === 'playing', `ضد الكمبيوتر: "في مباراة" (${pres().state})`);
      H.fb.dropConnection(); await H.settle(0, 5);
      r.ok(pres().state === 'offline', `الخادم كتب "غير متصل" — الحالة التي يصلحها الفحص (${pres().state})`);
      await sleep(1800); await H.settle(0, 10);
      r.ok(pres().state === 'playing', `صحّحت الصفحة حالتها وحدها: "في مباراة" (${pres().state})`);
      $(H, 'restart').click(); await H.settle(0, 20);
      r.ok(pres().state === 'online', `خرج من المباراة: "متصل" (${pres().state})`);
      H.logs.length = 0;
      const ret = H.win.JAZAM_PRESENCE();
      const text = H.logs.join('\n');
      r.ok(/heal/.test(text) && /activity\s+playing \[board=1 fin=0 online=0 spec=0 out=0\]/.test(text) && /set\s+playing → online \(خروج\)/.test(text),
        `التقرير يحكي ما جرى (تصحيح، نشاط، خروج):\n${text.slice(0, 900)}`);
      r.ok(String(ret).includes('انسخ'), 'الأمر لا يدلّ على نسخ التقرير');
      r.ok(!['u7f3aQ', 'secret@example.com', 'سرّي'].some(x => text.includes(x)), 'التقرير فيه معرّف الحساب أو الإيميل أو الاسم');
      r.ok(H.errors.length === 0 && !H.logs.some(l => l.startsWith('error:')), 'أخطاء' + errText(H) + ' ' + H.logs.filter(l => l.startsWith('error:')).join(' | ').slice(0, 200));
    } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ج) مباريات متتالية في الصفحة نفسها (فحص 5 لـv36.1 — السبب الحقيقي لـ1.14): اللوحة تُبنى من جديد مع كل مباراة،
  // والمرجع المحفوظ لها كان يجعل الحضور يرى لحظة البدء لوحةً مخفية فيتوقف — "متصل" في كل مباراة بعد الأولى
  {
    const H = await bootApp({ user: U, data });
    const pres = () => H.fb.get('users/u7f3aQ/presence') || {};
    const startMode = async (txt) => {
      H.win.PIXI = pixiStub();
      const card = [...H.doc.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes(txt));
      card?.click(); $(H, 'start-game').click(); await H.settle(0, 20); await sleep(1100); await H.settle(0, 10);
    };
    const exit = async () => { $(H, 'restart').click(); await H.settle(0, 20); await sleep(1100); await H.settle(0, 10); };
    try {
      const seen = [];
      for (const [i, mode] of [[1, 'الكمبيوتر'], [2, 'الكمبيوتر'], [3, 'محليون'], [4, 'الكمبيوتر']]) {
        await startMode(mode);
        seen.push(`${i}:${pres().state}`);
        r.ok(pres().state === 'playing' && !$(H, 'board').classList.contains('hidden'),
          `(ج) المباراة ${i} (${mode}) في الصفحة نفسها: "في مباراة" (${pres().state})`);
        await exit();
        r.ok(pres().state === 'online', `(ج) بعد الخروج من المباراة ${i}: "متصل" (${pres().state})`);
      }
      const rep = (await H.import('js/presence.js')).presenceReport();
      r.ok(rep.events.filter(e => e.ev === 'activity' && /^playing \[board=1/.test(e.detail)).length === 4,
        `(ج) السجل: نشاط "playing" ولوحة ظاهرة عند بدء كل مباراة (${rep.events.filter(e => e.ev === 'activity').map(e => e.detail.split(' ')[0]).join('،')})`);
      r.ok(H.errors.length === 0 && !H.logs.some(l => l.startsWith('error:')), '(ج) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ج) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ب2) تراجع مرفوض: انتهت المباراة و"متصل" رُفضت (القاعدة ما زالت على "في مباراة" التي كتبتها هذه الصفحة) — يُصحَّح
  // وإن كان "متصل" أدنى رتبةً (الرتبة للتنازع بين صفحتين، لا مع كتابة الصفحة نفسها القديمة)
  {
    const H = await bootApp({ user: U, data });
    const pres = () => H.fb.get('users/u7f3aQ/presence') || {};
    try {
      await startAI(H);
      r.ok(pres().state === 'playing', `(ب2) في المباراة: "في مباراة" (${pres().state})`);
      const FROZEN = JSON.parse(JSON.stringify(RULES));
      FROZEN.rules.users.$uid['.write'] = "$uid === auth.uid && newData.child('presence/state').val() === data.child('presence/state').val()";
      H.fb.rules = FROZEN;
      $(H, 'restart').click(); await H.settle(0, 20);
      r.ok(pres().state === 'playing', `(ب2) "متصل" رُفضت والقاعدة على القديم (${pres().state})`);
      H.fb.rules = RULES;
      await sleep(1800); await H.settle(0, 10);
      r.ok(pres().state === 'online', `(ب2) صُحّحت إلى "متصل" (${pres().state})`);
      r.ok(H.errors.length === 0 && !H.logs.some(l => l.startsWith('error:')), '(ب2) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ب2) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ب) كتابة ترفضها القواعد (الحالة مجمّدة مؤقتاً): لا خطأ ظاهر ولا رفض بلا معالج، يُسجَّل الفشل، وتُعاد بعد مهلة
  {
    const H = await bootApp({ user: U, data });
    const pres = () => H.fb.get('users/u7f3aQ/presence') || {};
    try {
      const FROZEN = JSON.parse(JSON.stringify(RULES));
      FROZEN.rules.users.$uid['.write'] = "$uid === auth.uid && newData.child('presence/state').val() === data.child('presence/state').val()";
      H.fb.rules = FROZEN;
      await startAI(H);
      r.ok(pres().state === 'online' && H.fb.denied.some(d => d.path.includes('/presence')), `(ب) الكتابة رُفضت والقاعدة على القديم (${pres().state})`);
      H.fb.rules = RULES;
      await sleep(1800); await H.settle(0, 10);
      r.ok(pres().state === 'playing', `(ب) أُعيدت المحاولة بعد مهلة ونجحت: "في مباراة" (${pres().state})`);
      const rep = (await H.import('js/presence.js')).presenceReport();
      r.ok(rep.events.some(e => e.ev === 'fail' && /PERMISSION_DENIED/.test(e.detail)) && rep.heals === 1 && rep.pending === 0,
        `(ب) الفشل مسجّل ثم تصحيح واحد (${rep.events.filter(e => e.ev === 'fail').map(e => e.detail).join(' | ')} — تصحيحات ${rep.heals}، معلّقة ${rep.pending})`);
      r.ok(H.errors.length === 0 && !H.logs.some(l => l.startsWith('error:')), '(ب) أخطاء' + errText(H) + ' ' + H.logs.filter(l => l.startsWith('error:')).join(' | ').slice(0, 200));
    } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  return r;
}


// ─── 9. ملاحظات الواجهة من فحوص v36.1 (v36.2 — الخطوة 1.15) ─────────
// (أ) زر بطاقة البحث يتبع الواقع بلا إعادة فتح القائمة؛ (ب) إشعار عابر لطلب صداقة يصل والصفحة مفتوحة؛ (ج) نافذة
// الإحصائيات بقراءة واحدة من الخادم مهما تبدّلت التبويبات
export async function uiNotes115() {
  const r = checker('واجهة الأصدقاء والإحصائيات (1.15): زر البحث يتبع القبول والرفض والحذف، إشعار طلب الصداقة، والإحصائيات بقراءة واحدة');
  const notif = H => $(H, 'chat-notification');
  const sleep = ms => new Promise(res => setTimeout(res, ms));
  const notifShown = H => !!notif(H) && notif(H).style.display === 'flex';
  // (أ) زر بطاقة البحث
  {
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', friends: { c: { uid: 'c', name: 'كريم' } } },
      'users/b': { uid: 'b', name: 'باسل' },
      'users/c': { uid: 'c', name: 'كريم' },   // في قائمتي وحدي (صداقة من طرف واحد)
      'users/q': { uid: 'q', name: 'قيس', sentRequests: { me: Date.now() } },
      'users/l': { uid: 'l', name: 'ليث' },     // دليل طلبٍ قديم بقي بلا طلب في صندوقه (رفضته نسخة أقدم)
      'users/n': { uid: 'n', name: 'نادر' },
    } });
    H.fb.set('users/me/friendRequests/q', { uid: 'q', name: 'قيس' });
    H.fb.set('users/me/sentRequests/l', Date.now());
    H.win.confirm = () => true;
    try {
      $(H, 'friends-btn').click(); await H.settle();
      await searchFor(H, 'باسل');
      const label = () => searchBtn(H, 'b')?.textContent;
      r.ok(label() === '➕ إضافة', `(أ) البداية "${label()}"`);
      searchBtn(H, 'b').click(); await H.settle(0, 30);
      r.ok(label() === '✅ أُرسل' && !!H.fb.get('users/me/sentRequests/b'), `(أ) بعد الإرسال "${label()}"`);
      acceptAs(H, 'b', 'me', { b: 'باسل', me: 'أنا' }); await H.settle(0, 30);
      r.ok(label() === '✓ صديقك', `(أ) قَبِل وأنا أنظر — بلا إعادة فتح: "${label()}" (كانت تبقى "✅ أُرسل")`);
      cardOf(H, 'باسل')?.querySelector('.btn-remove')?.click(); await H.settle(0, 30);
      r.ok(label() === '➕ إضافة' && H.fb.get('users/me/friends/b') == null, `(أ) حذفته: "${label()}"`);
      // 3.3ج-2: الحذف يترك مهلة في ملفه — لا أعيد طلبي إليه قبل 10 دقائق (نقدّمها هنا 11 دقيقة لنكمل)
      const cd = H.fb.get('users/b/requestCooldown/me');
      r.ok(typeof cd === 'number', `(أ) حذف الصديق لم يترك مهلة في ملفه (${JSON.stringify(cd)})`);
      H.fb.set('users/b/requestCooldown/me', H.win.Date.now() - 11 * 60_000);
      searchBtn(H, 'b').click(); await H.settle(0, 30);
      r.ok(label() === '✅ أُرسل', `(أ) طلب جديد: "${label()}"`);
      const rej = H.fb.writeAs('b', [['users/b/friendRequests/me', null], ['users/me/sentRequests/b', null]]); await H.settle(0, 10);
      r.ok(rej.ok && label() === '⏳', `(أ) رفضه: لحظة حسم "⏳" لا "➕ إضافة" عابرة (${label()})`);
      await sleep(1000); await H.settle(0, 10);
      r.ok(label() === '➕ إضافة', `(أ) رفضه: "${label()}"`);
      searchBtn(H, 'b').click(); await H.settle(0, 30);
      $(H, 'close-friends-btn').click(); await H.settle();
      $(H, 'friends-btn').click(); await H.settle();
      await searchFor(H, 'باسل');
      r.ok(label() === '✅ أُرسل', `(أ) إعادة فتح القائمة والبحث وطلبي قائم: "${label()}" (من القاعدة)`);
      // صداقة من طرف واحد من جهتي: طلب إصلاح ثم قبوله → "✓ صديقك" (كان في قائمتي قبلها)
      await searchFor(H, 'كريم');
      const cl = () => searchBtn(H, 'c')?.textContent;
      r.ok(cl() === '➕ إضافة', `(أ) طرف واحد: "${cl()}"`);
      searchBtn(H, 'c').click(); await H.settle(0, 30);
      r.ok(cl() === '✅ أُرسل', `(أ) طرف واحد — طلب الإصلاح: "${cl()}"`);
      H.fb.getDelay = p => (p === 'users/c/friends/me' ? 1300 : 0);    // قراءة التأكيد بطيئة (جوال/إعادة اتصال)
      acceptAs(H, 'c', 'me', { c: 'كريم', me: 'أنا' }); await H.settle(0, 40);
      await sleep(1600); await H.settle(0, 10);
      H.fb.getDelay = null;
      r.ok(cl() === '✓ صديقك', `(أ) طرف واحد — قَبِل (والتأكيد أبطأ من مهلة الحسم): "${cl()}"`);
      // هو أرسل لي وأنا أنظر إلى بطاقته في البحث: أقبل من قائمة الطلبات → "✓ صديقك" (لا طلب لي يتغيّر)
      await searchFor(H, 'قيس');
      const ql = () => searchBtn(H, 'q')?.textContent;
      r.ok(ql() === '➕ إضافة', `(أ) أرسل لي: "${ql()}"`);
      const qc = [...$(H, 'friend-requests-list').querySelectorAll('.friend-card')].find(c => c.querySelector('.friend-name')?.textContent === 'قيس');
      qc?.querySelector('.btn-accept')?.click(); await H.settle(0, 40);
      r.ok(!!H.fb.get('users/q/friends/me') && ql() === '✓ صديقك', `(أ) قبلتُ طلبه وبطاقته ظاهرة: "${ql()}"`);
      // دليل بقي بلا طلب: "➕ إضافة" لا "✅ أُرسل" إلى الأبد — وإرساله من جديد يعمل
      await searchFor(H, 'ليث');
      const ll = () => searchBtn(H, 'l')?.textContent;
      r.ok(ll() === '➕ إضافة', `(أ) دليل قديم بلا طلب في صندوقه: "${ll()}" (كان "✅ أُرسل" دائماً)`);
      searchBtn(H, 'l').click(); await H.settle(0, 30);
      r.ok(ll() === '✅ أُرسل' && !!H.fb.get('users/l/friendRequests/me'), `(أ) أرسلتُ من جديد: "${ll()}"`);
      // ورفضته نسخته الأقدم (تحذف الطلب من صندوقه وتترك دليلي) — بحث جديد يُظهر "➕ إضافة"
      H.fb.writeAs('l', [['users/l/friendRequests/me', null]]); await H.settle(0, 10);
      await searchFor(H, 'ليث');
      r.ok(ll() === '➕ إضافة', `(أ) رُفض من نسخة أقدم ثم بحث جديد: "${ll()}"`);
      // دخل قائمتي من طرفي وحده (كما تكتب نسخة أقدم): لا "✓ صديقك" قبل أن تؤكّده القاعدة
      await searchFor(H, 'نادر');
      H.fb.set('users/me/friends/n', { uid: 'n', name: 'نادر' }); await H.settle(0, 30); await sleep(1000); await H.settle(0, 10);
      r.ok(searchBtn(H, 'n')?.textContent === '➕ إضافة', `(أ) دخل قائمتي من طرف واحد: "${searchBtn(H, 'n')?.textContent}"`);
      r.ok(H.errors.length === 0, '(أ) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(أ) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ب) إشعار طلب الصداقة
  {
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', friendRequests: { o: { uid: 'o', name: 'عمر' } } },
      'users/o': { uid: 'o', name: 'عمر', sentRequests: { me: Date.now() } },
      'users/k': { uid: 'k', name: 'كمال' },
      'users/x': { uid: 'x', name: XSS_NAME },
      'users/z': { uid: 'z', name: 'زياد' },
    } });
    try {
      r.ok(!notifShown(H) && $(H, 'friend-requests-badge').textContent === '1', '(ب) طلب قائم عند الدخول: إشعار (تكفيه الشارة)');
      const sent = H.fb.writeAs('k', [['users/me/friendRequests/k', { uid: 'k', name: 'كمال', sentAt: SVT }], ['users/k/sentRequests/me', SVT]]);
      await H.settle(0, 20);
      r.ok(sent.ok && notifShown(H) && notif(H).textContent.includes('كمال') && notif(H).textContent.includes('طلب صداقة'),
        `(ب) طلب جديد: لا إشعار أو نصه خاطئ ("${notif(H)?.textContent || ''}")`);
      r.ok($(H, 'friend-requests-badge').textContent === '2', '(ب) الشارة لم تصر 2');
      notif(H).click(); await H.settle();
      r.ok(!$(H, 'friends-panel').classList.contains('hidden') && !notifShown(H), '(ب) النقر لا يفتح قائمة الأصدقاء');
      H.fb.writeAs('z', [['users/me/friendRequests/z', { uid: 'z', name: 'زياد', sentAt: SVT }], ['users/z/sentRequests/me', SVT]]); await H.settle(0, 20);
      r.ok(!notifShown(H), '(ب) إشعار والقائمة مفتوحة (الطلب ظاهر فيها)');
      $(H, 'close-friends-btn').click(); await H.settle();
      // 3.3ج-2: سحب طلبه وإعادته (إزعاج): القواعد لا تقبل السحب بلا مهلة، ولا الإعادة قبل 10 دقائق — فلا إشعار ثانٍ
      notif(H).style.display = 'none';
      const wNo = H.fb.writeAs('k', [['users/me/friendRequests/k', null]]);
      const wd = H.fb.writeAs('k', [['users/me/friendRequests/k', null], ['users/me/requestCooldown/k', SVT]]); await H.settle(0, 10);
      const again = H.fb.writeAs('k', [['users/me/friendRequests/k', { uid: 'k', name: 'كمال', sentAt: SVT }], ['users/k/sentRequests/me', SVT]]); await H.settle(0, 20);
      r.ok(!wNo.ok && wd.ok && !again.ok && !notifShown(H), `(ب) سحب طلبه وإعادته: سحب بلا مهلة ${wNo.ok}، بمهلة ${wd.ok}، إعادة فورية ${again.ok}، إشعار ${notifShown(H)}`);
      // بعد 10 دقائق: إعادته تُقبل — وإشعارٌ لكل طلب (لا حدّ في الصفحة بعد اليوم)
      H.fb.set('users/me/requestCooldown/k', H.win.Date.now() - 11 * 60_000); await H.settle(0, 10);
      const later = H.fb.writeAs('k', [['users/me/friendRequests/k', { uid: 'k', name: 'كمال', sentAt: SVT }], ['users/k/sentRequests/me', SVT]]); await H.settle(0, 20);
      r.ok(later.ok && notifShown(H) && notif(H).textContent.includes('كمال'), `(ب) إعادته بعد المهلة: كتابة ${later.ok}، إشعار ${notifShown(H)}`);
      notif(H).style.display = 'none';
      H.fb.writeAs('x', [['users/me/friendRequests/x', { uid: 'x', name: XSS_NAME, sentAt: SVT }], ['users/x/sentRequests/me', SVT]]); await H.settle(0, 20);
      r.ok(notifShown(H) && injected(H) === 0, `(ب) اسم خبيث في الإشعار: نص لا شيفرة (${injected(H)})`);
      r.ok(H.errors.length === 0, '(ب) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ب) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ج) نافذة الإحصائيات: قراءة واحدة عند الفتح، والتبويبات من الذاكرة
  {
    const now = Date.now();
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', stats: { ai: { history: { [now - 40 * 86400000]: { r: 'w' }, [now - 1000]: { r: 'l' } } } } },
    } });
    try {
      const statsReads = () => H.fb.gets.filter(p => p === 'users/me/stats').length;
      const r0 = statsReads();
      $(H, 'stats-btn').click(); await H.settle(0, 20);
      const aiRow = () => $(H, 'stats-content').querySelector('.stats-vs-row')?.textContent.replace(/\s+/g, ' ').trim() || $(H, 'stats-content').querySelector('.stats-empty')?.textContent || '';
      r.ok(statsReads() - r0 === 1 && /🏆 1/.test(aiRow()) && /💔 1/.test(aiRow()), `(ج) الفتح: قراءة واحدة (${statsReads() - r0}) و"كل الوقت" (${aiRow()})`);
      const tab = id => $(H, 'stats-content').querySelector(`.sft-btn[data-filter="${id}"]`);
      for (let i = 0; i < 3; i++) for (const id of ['month', 'last10', 'all']) { tab(id).click(); await H.settle(0, 2); }
      tab('month').click(); await H.settle(0, 5);
      r.ok(statsReads() - r0 === 1, `(ج) عشر نقرات تبويب بلا قراءة من الخادم (${statsReads() - r0 - 1} قراءة زائدة)`);
      r.ok(tab('month').classList.contains('active') && /🏆 0/.test(aiRow()) && /💔 1/.test(aiRow()), `(ج) "هذا الشهر" يُرسم من الذاكرة (${aiRow()})`);
      await H.win._refreshStats(); await H.settle(0, 10);
      r.ok(statsReads() - r0 === 2 && tab('month').classList.contains('active'), `(ج) تحديث بعد مباراة: قراءة واحدة جديدة والتبويب نفسه (${statsReads() - r0})`);
      r.ok(H.errors.length === 0 && !H.logs.some(l => l.startsWith('error:')), '(ج) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ج) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  return r;
}

// ─── 12. الخصوصية (3.3أ): الإيميل خارج القاعدة، الملف العام profiles يُكتب ويُطابق، والخبرة في المكانين ───
export async function privacyProfileSplit() {
  const r = checker('الخصوصية (3.3أ): الإيميل خارج القاعدة، الملف العام profiles يُكتب ويطابق، والخبرة في users وprofiles معاً');
  // ملف قديم فيه إيميل مخزَّن من نسخة سابقة، وخبرة قائمة
  const H = await bootApp({ autoProfiles: false, data: { 'users/me': { uid: 'me', name: 'أنا', email: 'me@x.com', photo: GPHOTO, xp: 5, stats: { ai: {} } } } });
  try {
    // الإيميل القديم يُمسح عند الدخول، ولا يُكتب جديد (اللعبة لا تستعمله — يبقى في حساب Firebase)
    r.ok(H.fb.get('users/me/email') == null, `الإيميل بقي في القاعدة (${JSON.stringify(H.fb.get('users/me/email'))})`);
    // الملف العام يُكتب عند الدخول (الاسم/الصورة/الخبرة) — منه البحث والمتصدرون وخبرة الخصم
    const prof = H.fb.get('profiles/me') || {};
    r.ok(prof.name === 'أنا' && prof.photo === GPHOTO && prof.xp === 5, `الملف العام ناقص أو لا يطابق (${JSON.stringify(prof)})`);
    // addXP يكتب الخبرة في الملف الخاص (الموثوق) والعام معاً
    const X = await H.import('js/xp.js');
    await X.addXP(10); await H.settle(0, 10);
    r.ok(H.fb.get('users/me/xp') === 15 && H.fb.get('profiles/me/xp') === 15,
      `الخبرة لم تتطابق في المكانين (users ${H.fb.get('users/me/xp')}، profiles ${H.fb.get('profiles/me/xp')})`);
    // getXP يقرأ من الملف العام (يصلح لي ولغيري)
    r.ok((await X.getXP('me')) === 15, `getXP لا يقرأ من الملف العام (${await X.getXP('me')})`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  // حساب جديد (ملف لم يُنشأ بعد): الإيميل لا يُكتب أصلاً، والملف العام يُنشأ باسمه
  const H2 = await bootApp({ autoProfiles: false, user: ME });
  try {
    r.ok(H2.fb.get('users/me/email') == null, `حساب جديد: الإيميل كُتب (${JSON.stringify(H2.fb.get('users/me/email'))})`);
    r.ok((H2.fb.get('users/me') || {}).name === ME.displayName, 'حساب جديد: الملف لم يُنشأ باسمه');
    r.ok((H2.fb.get('profiles/me') || {}).name === ME.displayName, 'حساب جديد: الملف العام لم يُنشأ');
    r.ok(H2.errors.length === 0, '(جديد) أخطاء' + errText(H2));
  } catch (e) { r.ok(false, '(جديد) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H2.close();
  return r;
}

// ── 3.6أ: المشاهدة حين تُرفض — الرسالة تبقى ظاهرة في خطوة الكود (كانت شاشة "🏠 غرفتك جاهزة!" تخفيها). 2ب (2.5): "شاهد بالكود"
// أُزيل — الكود للانضمام؛ كود مباراة منتهية أو غير موجودة: رسالة الانضمام كما هي بلا سؤال؛ ومباراة بدأت: "بدأت — تشاهدها؟" ──
export async function spectateErrorScreen() {
  const r = checker('3.6أ + 2ب: الانضمام بكود مباراة انتهت أو غير موجود — الرسالة في خطوة الكود بلا سؤال مشاهدة؛ ومباراة بدأت: "بدأت — تشاهدها؟" (لا: تبقى بلا خطأ، نعم: تشاهد)، ولا زر "شاهد بالكود"');
  const T = Date.now();
  const H = await bootApp({ data: {
    'users/me': { uid: 'me', name: 'أنا' },
    'users/x': { uid: 'x', name: 'خصم' }, 'users/y': { uid: 'y', name: 'ثان' },
    'rooms/K7Q4M3XP': { multi: true, status: 'finished', hostUid: 'x', maxPlayers: 3, createdAt: 1, cfg: { rows: 4, cols: 4 } },
    'rooms/M3Q4K7XP': { cfg: { rows: 3, cols: 3 }, status: 'playing', p1name: 'خصم', p1uid: 'x', p2name: 'ثان', p2uid: 'y', createdAt: T - 60_000, public: false,
      pv: 38, p2pv: 38, move: { key: '', by: 0, seq: 0 }, turn: 1,
      clock: { banks: { 1: 170, 2: 175 }, currentPlayer: 1, turnStartAt: T - 2000, startedAt: T - 50_000, budget: { 1: 90000, 2: 90000 } } },
  } });
  try {
    const shown = id => !!$(H, id) && !$(H, id).classList.contains('hidden');
    r.ok(!$(H, 'spectate-btn') && !!$(H, 'live-matches-btn'), 'زر "شاهد بالكود" ما زال موجوداً، أو لا زر "مباريات جارية"');
    $(H, 'player-name-input').value = 'أنا';
    let asked = 0;
    H.win.confirm = () => { asked++; return false; };
    for (const code of ['K7Q4-M3XP', 'ZZZZ-ZZZZ']) {
      asked = 0;
      $(H, 'room-code-input').value = code;
      $(H, 'join-room-btn').click();
      await H.settle(0, 30);
      const err = $(H, 'online-error');
      r.ok(shown('online-error') && err.textContent.length > 0 && asked === 0, `${code}: رسالة الانضمام ("${err.textContent}"، ظاهرة ${shown('online-error')}) بلا سؤال مشاهدة (سُئل ${asked})`);
      r.ok(shown('online-step-name') && !shown('online-step-lobby') && !shown('online-step-playing'), `${code}: خطوة الكود مخفية أو ظهرت شاشة انتظار/لعب`);
      r.ok(!$(H, 'join-room-btn').disabled, `${code}: الزر بقي معطّلاً`);
    }
    r.ok(H.fb.get('rooms/ZZZZZZZZ') == null, 'كود غير موجود أنشأ غرفة');
    // مباراة بدأت: السؤال — "لا" تبقى بلا خطأ ولا مشاهدة
    asked = 0;
    $(H, 'room-code-input').value = 'M3Q4K7XP';
    $(H, 'join-room-btn').click();
    await H.settle(0, 30);
    r.ok(asked === 1 && !shown('online-error') && shown('online-step-name') && H.fb.get('rooms/M3Q4K7XP/spectators/me') == null,
      `مباراة بدأت و"لا": سُئل مرة (${asked})، بلا خطأ (${shown('online-error')})، ولا مشاهدة`);
    // "نعم": تشاهدها
    H.win.confirm = () => { asked++; return true; };
    $(H, 'join-room-btn').click();
    await H.settle(100, 80);
    r.ok(H.fb.get('rooms/M3Q4K7XP/spectators/me') != null && shown('board') && (H.fb.get('rooms/M3Q4K7XP') || {}).p2uid === 'y',
      `مباراة بدأت و"نعم": أشاهدها (خانتي ${!!H.fb.get('rooms/M3Q4K7XP/spectators/me')}، اللوحة ${shown('board')}) ولم أدخلها لاعباً`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── 3.6أ (قرار 4): ساعة صاحب الدور الغائب موقوفة — العدّاد يعرض بنكه كما هو (لا ينزل محلياً حتى الصفر ولا يعلن نفاداً) ──
export async function pausedClockFrozen() {
  const r = checker('3.6أ: الساعة الموقوفة (صاحب الدور غائب) — العدّاد ثابت عند بنكه ولا نفاد، وبعد الاستئناف ينزل من جديد');
  const H = boot({ polyfills: true });
  try {
    const TT = await H.import('js/ui/turnTimer.js');
    let srv = 1_800_000_000_000, timeouts = [];
    TT.initTurnTimer({ enabled: true, mode: 'bank', players: 2, bankSeconds: 180 });
    TT.enableCentralClock(() => srv, (p) => timeouts.push(p));
    const text = () => (H.win.document.getElementById('turn-timer') || {}).textContent || '';
    // دور اللاعب 2 بدأ قبل 60 ثانية وبنكه 50: لولا الإيقاف لنفد (0:00) قبل 10 ثوانٍ
    TT.applyClockState({ banks: { 1: 180, 2: 50 }, currentPlayer: 2, turnStartAt: srv - 60_000, pausedAt: srv - 30_000 });
    r.ok(text() === '⏱️ 0:50', `موقوفة: العدّاد "${text()}" (المطلوب 0:50)`);
    await new Promise(res => setTimeout(res, 600));
    r.ok(timeouts.length === 0 && text() === '⏱️ 0:50', `موقوفة: بعد نبضات العدّاد "${text()}"، نفاد ${JSON.stringify(timeouts)}`);
    // عاد: الاستئناف من وقت عودته (turnStartAt = الآن) — ينزل من 50
    TT.applyClockState({ banks: { 1: 180, 2: 50 }, currentPlayer: 2, turnStartAt: srv - 20_000 });
    r.ok(text() === '⏱️ 0:30', `بعد الاستئناف: العدّاد "${text()}" (المطلوب 0:30)`);
    TT.stopTurnTimer();
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── 3.6ب (1.18): النتيجة تُكتب في مدخل الخسارة المؤقتة نفسه (gameEnd.js + auth.js الحقيقيان فوق القواعد) ──
export async function provisionalRecord() {
  const r = checker('3.6ب (1.18): نهاية المباراة تكتب نتيجتها في مدخل الخسارة المؤقتة نفسه (ثنائي وجماعي) وتمحو المؤشر — وخصم آخر أو مفتاح غريب: مدخل جديد والمؤقتة تُمحى');
  const H0 = 1_700_000_000_000;
  const H = await bootApp({ data: {
    'users/me': { uid: 'me', name: 'أنا', stats: { online: { opp: { name: 'خصم', history: { [H0]: { r: 'l' } } } }, multi: { history: { [H0 + 1]: { rank: 3, players: 3, score: 0 } } } } },
  } });
  try {
    const GE = await H.import('js/ui/gameEnd.js');
    const calls = [];
    const base = { aiMode: 'online', rows: 3, cols: 3, onlinePlayerNum: 1, colors: ['#f00', '#00f', '#0f0', '#ff0'], _afterRecord: (u) => calls.push(u) };
    // (أ) ثنائي: فزت — المدخل المؤقت نفسه صار فوزاً، ولا مدخل ثانٍ
    GE.resetMatchTimer();
    await GE.endGame({ ...base, players: 2, multiPlayers: null, onlineOpponentUid: 'opp', onlinePlayerNames: { 1: 'أنا', 2: 'خصم' },
      _prov: { c: 'R1', s: 1, h: String(H0), k: 'o', o: 'opp' } }, { 1: 3, 2: 1 });
    await H.settle(0, 20);
    const hist = H.fb.get('users/me/stats/online/opp/history') || {};
    r.ok(Object.keys(hist).length === 1 && hist[H0]?.r === 'w' && calls[0] === String(H0), `(أ) ثنائي: ${JSON.stringify(hist)} والمؤشر بُلّغ بـ${calls[0]}`);
    r.ok(/🏆 1/.test(H.doc.getElementById('head-to-head').textContent) && !/💔 1/.test(H.doc.getElementById('head-to-head').textContent), '(أ) "أنت vs خصم": 1–0 (لا خسارة مؤقتة باقية)');
    // (ب) جماعي 3: المركز في مدخل المركز الأخير المؤقت
    GE.resetMatchTimer();
    await GE.endGame({ ...base, players: 3, onlinePlayerNames: { 1: 'أنا', 2: 'ب', 3: 'ج' },
      multiPlayers: { me: { num: 1, uid: 'me' }, b: { num: 2, uid: 'b' }, c: { num: 3, uid: 'c' } }, _prov: { c: 'M1', s: 1, h: String(H0 + 1), k: 'm' } }, { 1: 3, 2: 1, 3: 0 });
    await H.settle(0, 20);
    const mh = H.fb.get('users/me/stats/multi/history') || {};
    r.ok(Object.keys(mh).length === 1 && mh[H0 + 1]?.rank === 1 && mh[H0 + 1]?.score === 3 && calls[1] === String(H0 + 1), `(ب) جماعي: ${JSON.stringify(mh)} والمؤشر ${calls[1]}`);
    // (ج) المؤشر لخصم آخر (أو بلا مؤشر): مدخل جديد، والمؤشر يُبلَّغ بلا مفتاح (فتُمحى المؤقتة)
    GE.resetMatchTimer();
    await GE.endGame({ ...base, players: 2, multiPlayers: null, onlineOpponentUid: 'opp', onlinePlayerNames: { 1: 'أنا', 2: 'خصم' },
      _prov: { c: 'R2', s: 1, h: String(H0 + 2), k: 'o', o: 'other' } }, { 1: 1, 2: 3 });
    await H.settle(0, 20);
    const hist2 = H.fb.get('users/me/stats/online/opp/history') || {};
    r.ok(Object.keys(hist2).length === 2 && !hist2[H0 + 2] && calls[2] === null, `(ج) خصم آخر: ${JSON.stringify(hist2)}، المؤشر ${calls[2]}`);
    // (د) مباراة ضد الكمبيوتر بمؤشر عالق في الإعدادات: لا يُستعمل ولا يُبلَّغ
    GE.resetMatchTimer();
    await GE.endGame({ ...base, aiMode: 'ai', players: 2, multiPlayers: null, onlinePlayerNames: null, _prov: { h: String(H0 + 3), k: 'o', o: 'opp' } }, { 1: 3, 2: 1 });
    await H.settle(0, 20);
    r.ok(calls.length === 3 && Object.keys(H.fb.get('users/me/stats/online/opp/history') || {}).length === 2, '(د) ضد الكمبيوتر: المؤشر لم يُستعمل');
    // (هـ) مفتاح غير صالح في المؤشر: auth.js يكتب بمفتاح الوقت (لا مسار غريب)
    const A = await H.import('js/auth.js');
    await A.updateOnlineStats('win', 'opp', 'خصم', 'a/b'); await H.settle(0, 10);
    const hist3 = H.fb.get('users/me/stats/online/opp/history') || {};
    r.ok(Object.keys(hist3).length === 3 && Object.keys(hist3).every(k => /^\d{1,15}$/.test(k)), `(هـ) مفتاح غريب → مفتاح الوقت (${Object.keys(hist3)})`);
    // (و) مراجعة H1: صفحة فقدت الحساب (stillMine = لا) — لا تسجيل ولا نافذة نهاية ولا تبليغ المؤشر
    H.doc.getElementById('winner-screen').classList.add('hidden');
    GE.resetMatchTimer();
    const before = JSON.stringify(H.fb.get('users/me/stats') || {}), nCalls = calls.length;
    await GE.endGame({ ...base, players: 2, multiPlayers: null, onlineOpponentUid: 'opp', onlinePlayerNames: { 1: 'أنا', 2: 'خصم' }, _stillMine: async () => false,
      _prov: { c: 'R3', s: 1, h: String(H0), k: 'o', o: 'opp' } }, { 1: 3, 2: 1 });
    await H.settle(0, 20);
    r.ok(JSON.stringify(H.fb.get('users/me/stats') || {}) === before && calls.length === nCalls && H.doc.getElementById('winner-screen').classList.contains('hidden'),
      '(و) صفحة فقدت الحساب: لا تسجيل ولا نافذة');
    // (ز) مراجعة H1: المؤشر يُمحى إن كان لهذه المباراة فقط — صفحة أخرى بدأت مباراة جديدة وكتبت مؤشرها
    const FB = await H.import('js/firebase.js');
    H.fb.set('users/me/match', { c: 'NEW1', s: 1, m: false, h: '1800000000000', t: 1 });
    FB.onlineManager._matchPtr = { c: 'OLD1', s: 1, m: false, h: String(H0 + 7), k: 'o', o: 'opp' };
    GE.resetMatchTimer();
    await GE.endGame({ ...base, players: 2, multiPlayers: null, onlineOpponentUid: 'opp', onlinePlayerNames: { 1: 'أنا', 2: 'خصم' },
      _prov: FB.onlineManager.matchPtr(), _afterRecord: (u) => FB.onlineManager.finishProvisional(u, 'OLD1') }, { 1: 3, 2: 1 });
    await H.settle(0, 20);
    r.ok(H.fb.get('users/me/match')?.c === 'NEW1' && H.fb.get(`users/me/stats/online/opp/history/${H0 + 7}`)?.r === 'w',
      `(ز) مؤشر مباراة أخرى باقٍ (${JSON.stringify(H.fb.get('users/me/match'))})`);
    // (ح) الانسحاب بزر الخروج من صفحة فقدت الحساب (قبل أن تلحظ): لا تسجيل خسارة (الصفحة الفعّالة هي من تلعب)
    GE.resetMatchTimer();
    const before2 = JSON.stringify(H.fb.get('users/me/stats') || {}), xp0 = H.fb.get('users/me/xp');
    await GE.recordForfeit({ ...base, players: 2, multiPlayers: null, onlineOpponentUid: 'opp', onlinePlayerNames: { 1: 'أنا', 2: 'خصم' }, _stillMine: async () => false,
      _prov: { c: 'R4', s: 1, h: String(H0 + 9), k: 'o', o: 'opp' } }, { 1: 1, 2: 2 });
    await H.settle(0, 20);
    r.ok(JSON.stringify(H.fb.get('users/me/stats') || {}) === before2 && H.fb.get('users/me/xp') === xp0, '(ح) انسحاب من صفحة فقدت الحساب: لا تسجيل');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── 3.6ب (قرار 5 و3.9، وقرار 2026-12-16): اللعبة كاملة — فتح الصفحة ومباراتي جارية: غطاء "جاري الرجوع" ثم الرجوع بلا سؤال،
// فتُبنى اللوحة الحقيقية من السجل (الخطوط والأدوات المشتراة والمستعملة) وتنبض بجلستها فوق القواعد؛ ثم صفحة أخرى تأخذ الحساب:
// "حسابك مفتوح في مكان آخر" وقطع الاتصال ──
export async function resumeAndSessionLost() {
  const r = checker('3.6ب (وقرار 2026-12-16): اللعبة كاملة — تحديث الصفحة: غطاء "جاري الرجوع" من أول لحظة (لا قائمة ولا شاشة دخول) ثم الرجوع بلا سؤال: اللوحة الحقيقية من السجل (الخطوط والأدوات) مغبّشة لحظةً ثم تكمل، تنبض بجلستها فوق القواعد؛ وصفحة أخرى تأخذ الحساب فتتوقف هذه');
  const T = Date.now();
  const mv = (n, o) => [`log/R1/${String(n).padStart(4, '0')}`, { seq: T - 9000 + n, s: 'oldpage01', ...o }];
  const data = Object.fromEntries([
    ['users/me', { uid: 'me', name: 'أنا', match: { c: 'R1', s: 1, m: false, h: String(T - 60_000), k: 'o', o: 'opp', t: T - 60_000 },
      stats: { online: { opp: { name: 'خصم', history: { [T - 60_000]: { r: 'l' } } } } } }],
    ['users/opp', { uid: 'opp', name: 'خصم', session: { id: 'opppage01', t: T - 120_000 } }],   // نبض الخصم بجلسته (كما يكتبه)
    ['rooms/R1', { cfg: { rows: 3, cols: 3 }, status: 'playing', p1name: 'أنا', p1uid: 'me', p2name: 'خصم', p2uid: 'opp', createdAt: T - 60_000, public: false,
      pv: 38, p2pv: 38, move: { key: '', by: 0, seq: 0 }, turn: 1, elementMap: {},
      clock: { banks: { 1: 170, 2: 175 }, currentPlayer: 1, turnStartAt: T - 2000, startedAt: T - 50_000, budget: { 1: 90000, 2: 90000 } } }],
    ['roomAge/R1', { t: T - 60_000, k: 'tokR1' }],
    ['live/R1/2', { t: T - 1000, s: 'opppage01' }],
    mv(0, { key: '0,0-0,1', by: 1, nextTurn: 2 }), mv(1, { key: '__pw__', by: 2, pw: '+time_reduce' }), mv(2, { key: '0,0-1,0', by: 2, nextTurn: 1 }),
    mv(3, { key: '__pw__', by: 1, pw: '+time_reduce' }), mv(4, { key: '__pw__', by: 1, pw: '+time_reduce' }), mv(5, { key: '__pw__', by: 1, pw: 'time_reduce' }),
  ]);
  // ما يُرى: كل تغيّر في الشاشات والنوافذ يُسجَّل — هل ظهرت القائمة أو شاشة الدخول بلا غطاء؟ هل ظهر سؤال؟ مراحل الغطاء
  const seen = { bare: [], asked: false, phases: [], seeLines: null };
  const H = await bootApp({ data, settleAfter: false, local: { jz_match: JSON.stringify({ u: 'me', t: T }) }, beforeMain: async (H) => {
    const ST0 = await H.import('js/core/state.js');
    H.doc.documentElement.classList.add('jz-resuming');      // كما يفعل js/bootHint.js في <head> قبل أول رسم
    // الصوت: ما تطلبه الصفحة تشغيله (لا لمسة في هذا الفحص كله)
    H.plays = [];
    H.win.HTMLMediaElement.prototype.play = function () { H.plays.push(String(this.src || '')); return Promise.resolve(); };
    H.win.HTMLMediaElement.prototype.pause = function () {};
    const D = H.doc, vis = id => { const e = D.getElementById(id); return !!e && !e.classList.contains('hidden'); };
    const look = () => {
      const cv = D.getElementById('resume-cover');
      const ph = !cv ? 'none' : cv.classList.contains('jz-cover-out') ? 'out' : cv.classList.contains('jz-cover-see') ? 'see' : 'solid';
      if (seen.phases[seen.phases.length - 1] !== ph) seen.phases.push(ph);
      if (ph === 'see' && seen.seeLines == null) seen.seeLines = ST0.state.lines ? ST0.state.lines.size : -1;   // اللوحة تحت الغباش: مبنية؟
      const live = cv && ph !== 'out';
      for (const id of ['setup-screen', 'auth-screen']) if (vis(id) && !live && vis('board') === false) seen.bare.push(id);
      // v40.2: الغطاء المعتم شفاف 6% بغباش — ما دام معتماً تبقى الشاشتان مخفيتين (html.jz-covering)
      const cl = c => D.documentElement.classList.contains(c);
      for (const id of ['setup-screen', 'auth-screen']) if (ph === 'solid' && vis(id) && !cl('jz-covering') && !cl('jz-resuming')) (seen.leak = seen.leak || []).push(id);
      if (D.getElementById('jz-choice')) seen.asked = true;
    };
    new H.win.MutationObserver(look).observe(D.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    H.look = look;
  } });
  try {
    H.win.PIXI = pixiStub();
    H.look();
    const cv0 = H.doc.getElementById('resume-cover');
    r.ok(!!cv0 && /جاري الرجوع للمباراة/.test(cv0.textContent) && !cv0.classList.contains('jz-cover-see'), `الغطاء من لحظة فتح الصفحة (قبل معرفة الحساب): "${cv0 ? cv0.textContent : '—'}"`);
    await H.settle(0, 30);
    await H.settle(100, 20);
    H.look();
    const FB = await H.import('js/firebase.js');
    const sid = FB.pageSession();
    r.ok(H.fb.get('users/me/session/id') === sid, 'الصفحة أخذت الجلسة (لا صفحة أخرى تنبض في المباراة)');
    r.ok(!seen.asked, 'بلا سؤال "ارجع/انسحب"');
    r.ok(!H.doc.documentElement.classList.contains('jz-resuming'), 'علامة <head> (إخفاء الدخول والقائمة قبل أول رسم) رُفعت بعد ظهور الغطاء');
    r.ok(H.plays.some(x => /sounds\/silence\.wav$/.test(x)), `(فحصك 2026-12-18) الرجوع بلا نقرة يجرّب الصوت دون انتظار لمسة (${H.plays.map(x => x.split('/').pop())})`);
    r.ok(seen.bare.length === 0, `لا قائمة ولا شاشة دخول ظاهرة بلا غطاء (${[...new Set(seen.bare)]})`);
    r.ok(!(seen.leak || []).length, `(v40.2) خلف الغطاء المعتم لا قائمة ولا شاشة دخول (${[...new Set(seen.leak || [])]})`);
    r.ok(seen.phases.join('>') === 'solid>see>out>none', `الغطاء معتم ثم مغبّش فوق اللوحة ثم يزول (${seen.phases.join('>')})`);
    r.ok(seen.seeLines === 2, `يصير مغبّشاً شفافاً بعد بناء اللوحة من السجل لا قبله (خطوط لحظتها: ${seen.seeLines})`);
    const ST = await H.import('js/core/state.js'), PW = await H.import('js/core/powers.js');
    r.ok(!H.doc.getElementById('jz-choice') && !H.doc.getElementById('resume-cover') && !$(H, 'board').classList.contains('hidden'), 'اللوحة ظاهرة بلا سؤال ولا غطاء');
    r.ok(ST.state.lines.has('0,0-0,1') && ST.state.lines.has('0,0-1,0') && ST.state.lines.size === 2 && ST.state.currentPlayer === 1,
      `الخطوط من السجل (${[...ST.state.lines]}) والدور لي (${ST.state.currentPlayer})`);
    r.ok(PW.getInventory(1).time_reduce === 1 && PW.getInventory(2).time_reduce === 1, `المخزون من السجل: أنا ${JSON.stringify(PW.getInventory(1))}، الخصم ${JSON.stringify(PW.getInventory(2))}`);
    r.ok(H.fb.get('live/R1/1')?.s === sid, `النبض بمعرّف الجلسة فوق القواعد (${JSON.stringify(H.fb.get('live/R1/1'))})`);
    r.ok(H.fb.get('rooms/R1/clock/budget/1') === 90000 && H.fb.get('rooms/R1/clock/startedAt') === T - 50_000, 'الساعة لم تُهيَّأ من جديد');
    // الأداة تُستعمل بعد العودة (دوري): في السجل بمعرّف الجلسة — صفحة تالية تعود منه بمخزونها
    const BR = await H.import('js/ui/boardRenderer.js'), CF = await H.import('js/config/config.js');
    BR.activatePower('time_reduce', 1, CF.config);
    await H.settle(20, 20);
    const pwMove = H.fb.get('log/R1/0006');
    r.ok(pwMove?.key === '__pw__' && pwMove.pw === 'time_reduce' && pwMove.by === 1 && pwMove.s === sid && !pwMove.nextTurn && PW.getInventory(1).time_reduce == null,
      `استعمال الأداة في السجل (${JSON.stringify(pwMove)})`);
    r.ok(H.fb.denied.length === 0, `لا رفض من القواعد (${JSON.stringify(H.fb.denied.slice(0, 3))})`);
    // صفحة أخرى أخذت الحساب: هذه تتوقف (نافذة فوق كل شيء) وتقطع اتصالها
    H.fb.set('users/me/session', { id: 'otherpage01', t: Date.now() });
    await H.settle(20, 40);
    const lost = H.doc.getElementById('session-lost');
    r.ok(!!lost && /حسابك مفتوح في مكان آخر/.test(lost.textContent) && /العب هنا/.test(lost.textContent) && lost.classList.contains('jz-modal-top'),
      `النافذة: "${lost ? lost.textContent.slice(0, 60) : '—'}"`);
    r.ok(H.fb.wentOffline === 1 && H.fb.connected === false, 'قطعت اتصالها بالقاعدة');
    const before = H.reloads;
    lost.querySelector('button').click(); await H.settle(0, 5);
    r.ok(H.reloads === before + 1, '"العب هنا" يحدّث الصفحة');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── 3.6ب (فحصك 2026-12-18، ومراجعته): الصوت بعد الرجوع بلا أي نقرة — شاشة الفوز (انسحاب الخصم قبل أن ألمس شيئاً) ظهرت بلا صوت،
//    والموسيقى لم تبدأ حتى آخر المباراة. المتصفح يمنع الصوت حتى أول لمسة: audioManager الحقيقي فوق متصفح وهمي يسمح أو يمنع،
//    ولمسات يعدّها المتصفح إذناً وأخرى لا (touchstart وEscape)، وسياق صوت يبدأ متأخراً، وإغلاقٌ يرفض ما ينتظر ──
export async function resumeAudio() {
  const r = checker('3.6ب + v39.2 (فحصك على الجوال: مقاطعة iOS): الصوت بعد الرجوع بلا نقرة — حيث يسمح المتصفح (التطبيق المثبّت) يعمل فوراً (صوت الفوز والموسيقى)، وحيث يمنع: لا أصوات مكدّسة ولا تحذير ولا خطأ، والموسيقى تبدأ مع أول لمسة يعدّها المتصفح إذناً (لا تُستهلك بلمسة لا يعدّها)');
  const saved = { document: globalThis.document, Audio: globalThis.Audio, window: globalThis.window, warn: console.warn,
    nav: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  const file = path.join(PROJECT, 'js/audio/audioManager.js');
  const unhandled = []; const onUR = (e) => unhandled.push(String(e && e.message || e));
  process.on('unhandledRejection', onUR);
  let n = 0;
  const tmpDirs = [];
  const world = async ({ allowMedia, allowCtx = allowMedia, policy = undefined, noActivationApi = false, withNotif = true, ctxDelay = 0, ios = false }) => {
    const env = { allowMedia, allowCtx, ios, plays: [], ctxs: [], tones: 0, warns: [], listeners: {}, active: false };
    // لمسة: يعدّها المتصفح إذناً (click/mousedown/touchend/keydown عدا Escape) فيسمح بعدها — أو لا (touchstart، Escape)
    env.fire = (t, { gesture = true } = {}) => {
      if (gesture) { env.active = true; env.allowMedia = env.allowCtx = true; }
      env.transient = gesture;
      for (const f of [...(env.listeners[t] || [])]) f({ type: t });
      env.transient = false;
    };
    globalThis.document = { visibilityState: 'visible', addEventListener(t, f) { (env.listeners[t] ||= []).push(f); }, removeEventListener(t, f) { env.listeners[t] = (env.listeners[t] || []).filter(x => x !== f); } };
    globalThis.Audio = class { constructor(src) { this.src = src; this.volume = 1; this.paused = true; }
      // (مراجعة v38.5) ios: كـWebKit — أول play() لكل عنصر يجب أن يكون داخل اللمسة نفسها (لا بعدها في then/مؤقت)، ثم يبقى مسموحاً له
      play() { env.plays.push(this.src);
        if (env.ios ? (this._unlocked || env.transient) : env.allowMedia) { this._unlocked = true; this.paused = false; return Promise.resolve(); }
        const e = new Error('play() failed because the user didn\'t interact with the document first'); e.name = 'NotAllowedError'; return Promise.reject(e); }
      pause() { this.paused = true; } };
    class Ctx { constructor() { this.state = env.allowCtx && !ctxDelay ? 'running' : 'suspended'; this.currentTime = 0; this.destination = {}; this._pending = []; env.ctxs.push(this);
        // جهاز صوت بطيء (Firefox يبلّغ "running" حين يفتحه): مسموح لكنه يبدأ بعد ctxDelay
        if (env.allowCtx && ctxDelay) setTimeout(() => { if (this.state === 'suspended') { this.state = 'running'; this._pending.splice(0).forEach(p => p.res()); } }, ctxDelay); }
      // كـChromium: resume بلا إذن ينتظر، وclose يرفض ما ينتظر
      resume() { if (this.state === 'closed') return Promise.reject(new Error('AudioContext is closed'));
        // v39.2: كـSafari على iOS — "interrupted" (قفل الشاشة، إشعار): يعود داخل لمسة، أو بعد انتهاء المقاطعة، وإلا ينتظر
        if (this.state === 'interrupted') {
          if (env.transient || env.interruptionOver) { this.state = 'running'; this._pending.splice(0).forEach(p => p.res()); return Promise.resolve(); }
          return new Promise((res, rej) => this._pending.push({ res, rej })); }
        if (env.allowCtx && (!ctxDelay || this.state === 'running')) { this.state = 'running'; return Promise.resolve(); }
        return new Promise((res, rej) => this._pending.push({ res, rej })); }
      close() { this.state = 'closed'; this._pending.splice(0).forEach(p => p.rej(new Error('InvalidStateError: AudioContext is closed'))); return Promise.resolve(); }
      // نغمة تُسمع فقط إن كان السياق يعمل لحظتها (على ساعة متوقفة — "interrupted" — تُعزف بلا صوت: silent)
      createOscillator() { const c = this; return { connect() {}, frequency: {}, start() { if (c.state === 'running') env.tones++; else env.silent = (env.silent || 0) + 1; }, stop() {} }; }
      createGain() { return { connect() {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } }; } }
    globalThis.window = { AudioContext: Ctx };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: {
      ...(noActivationApi ? {} : { userActivation: { get hasBeenActive() { return env.active; }, get isActive() { return !!env.transient; } } }),
      ...(policy !== undefined ? { getAutoplayPolicy: () => policy } : {}) } });
    console.warn = (...a) => env.warns.push(a.join(' '));
    // كاللعبة الحقيقية: notif.js (صوت إشعار المحادثة) يُحمَّل معه ويشاركه audioManager نفسه — نسخة لكل عالم
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jzaud_')), w = `${Date.now()}_${n++}`;
    tmpDirs.push(dir);
    fs.copyFileSync(file, path.join(dir, 'audioManager.js'));
    fs.writeFileSync(path.join(dir, 'notif.js'), fs.readFileSync(path.join(PROJECT, 'js/audio/notif.js'), 'utf8')
      .replace(/from "\.\/audioManager\.js[^"]*"/, `from "./audioManager.js?w=${w}"`));
    env.am = (await import(`file://${dir}/audioManager.js?w=${w}`)).audioManager;
    if (withNotif) env.notif = await import(`file://${dir}/notif.js?w=${w}`);
    env.music = () => env.plays.filter(x => /egypt/.test(x)).length;
    return env;
  };
  const tick = (ms = 0) => new Promise(res => setTimeout(res, ms));
  try {
    {   // (أ) المتصفح يسمح (التطبيق المثبّت): الصوت يعمل فوراً بلا لمسة
      const e = await world({ allowMedia: true });
      e.am.tryUnlock(); e.am.startBackgroundMusic(); await tick(20);
      e.am.playWin(); await tick(700);
      r.ok(e.ctxs.length === 1 && e.ctxs[0].state === 'running' && e.tones > 0, `(أ) يسمح: سياق الصوت يعمل وصوت الفوز يُسمع بلا لمسة (${e.ctxs.map(c => c.state)}, نغمات ${e.tones})`);
      r.ok(e.am.egyptianMusic && !e.am.egyptianMusic.paused && e.warns.length === 0 && /silence\.wav$/.test(e.plays[0] || ''), '(أ) والموسيقى تعمل، بلا تحذير — والسؤال بملف الصمت');
      const t0 = e.tones; e.notif.playNotifSound(); await tick(20);
      r.ok(e.tones === t0 + 1, '(أ) وصوت إشعار المحادثة أيضاً بلا لمسة (لا ينتظر بعد أن صار الصوت يعمل)');
    }
    {   // (ب) المتصفح يمنع (تبويب عادي بلا لمسة): لا سياق ولا أصوات مكدّسة ولا تحذير — ثم أول لمسة: الصوت والموسيقى
      const e = await world({ allowMedia: false });
      e.am.tryUnlock(); e.am.startBackgroundMusic(); await tick(20);
      e.am.playWin(); e.am.playLineDraw(); await tick(700);
      r.ok(e.ctxs.length === 0 && e.tones === 0 && e.am.egyptianMusic.paused && e.warns.length === 0, `(ب) يمنع: لا سياق صوت، ولا نغمات، ولا تحذير في الـconsole (${e.warns})`);
      e.fire('click'); await tick(20);
      r.ok(e.ctxs.length === 1 && e.ctxs[0].state === 'running' && e.tones === 0, `(ب) أول لمسة: السياق يعمل ولا تنطلق الأصوات المكبوتة دفعة واحدة (نغمات ${e.tones})`);
      r.ok(!e.am.egyptianMusic.paused && e.music() === 2, '(ب) والموسيقى بدأت مع أول لمسة (لم تضع حتى آخر المباراة)');
      e.am.playWin(); await tick(700);
      r.ok(e.tones > 0, '(ب) وبعدها الأصوات تُسمع');
    }
    {   // (ج) (مراجعة H1) على الجوال: touchstart أولاً — لا يعدّه المتصفح إذناً؛ وEscape كذلك: لا يستهلكان محاولة الموسيقى
      const e = await world({ allowMedia: false });
      e.am.tryUnlock(); e.am.startBackgroundMusic(); await tick(20);
      e.fire('touchstart', { gesture: false }); e.fire('keydown', { gesture: false }); e.fire('touchend', { gesture: false }); await tick(20);
      r.ok(e.am.egyptianMusic.paused && e.ctxs.length === 0, '(ج) لمسة لا يعدّها المتصفح (ومنها رفع الإصبع بعد سحب الشاشة): لا موسيقى بعد، ولا سياق معلّق يُنشأ بتحذير');
      e.fire('touchend'); e.fire('click'); await tick(20);
      e.am.playWin(); await tick(700);
      r.ok(!e.am.egyptianMusic.paused && e.tones > 0, `(ج) ثم النقرة الحقيقية: الموسيقى والأصوات تعمل (محاولات الموسيقى ${e.music()}، نغمات ${e.tones})`);
    }
    {   // (د) العنصر مسموح وسياق الصوت لا (نادر): يُغلق بلا خطأ في الـconsole (نغمات انتظرته تُرفض بصمت)، وأول لمسة بعدها تنشئ سياقاً يعمل
      const e = await world({ allowMedia: true, allowCtx: false });
      e.am.tryUnlock(); await tick(100);
      e.am.playWin(); await tick(700);
      r.ok(e.ctxs.length === 1 && e.ctxs[0].state === 'closed' && e.am.audioContext === null && e.tones === 0, `(د) سياق لم يبدأ أُغلق ولا أصوات معلّقة (${e.ctxs.map(c => c.state)})`);
      e.fire('keydown', { gesture: false }); await tick(20);     // Escape قبل النقرة: يستهلك مستمعاً لكن الإغلاق أعاد الانتظار
      e.fire('click'); await tick(20);
      e.am.playWin(); await tick(700);
      r.ok(e.ctxs.some(c => c.state === 'running') && e.tones > 0, `(د) أول لمسة: سياق جديد يعمل والأصوات تُسمع (${e.ctxs.map(c => c.state)})`);
    }
    {   // (ه) (مراجعة M3b) لمسة حقيقية في لحظة انتظار السياق: لا يُغلق — يبدأ معها (audioManager وحده، بلا notif.js الذي يبدؤه أيضاً)
      const e = await world({ allowMedia: true, allowCtx: false, withNotif: false });
      e.am.tryUnlock(); await tick(150);
      e.fire('click'); await tick(20);
      r.ok(e.ctxs.length === 1 && e.ctxs[0].state === 'running', `(ه) اللمسة نفسها تبدأ السياق المعلّق (لا ينتظر نهاية اللحظة) (${e.ctxs.map(c => c.state)})`);
      await tick(600);
      e.am.playWin(); await tick(700);
      r.ok(e.ctxs.length === 1 && e.ctxs[0].state === 'running' && e.tones > 0, `(ه) لمسة أثناء الانتظار: السياق نفسه يعمل لا يُغلق (${e.ctxs.map(c => c.state)})`);
    }
    {   // (و) (مراجعة M2) Firefox يجيب عن السؤال: يمنع = لا ملف صمت ولا سياق؛ يسمح = السياق مباشرة
      const d = await world({ allowMedia: true, policy: 'disallowed' });
      d.am.tryUnlock(); await tick(500);
      const a = await world({ allowMedia: true, policy: 'allowed' });
      a.am.tryUnlock(); await tick(20);
      r.ok(d.plays.length === 0 && d.ctxs.length === 0 && a.plays.length === 0 && a.ctxs.length === 1 && a.ctxs[0].state === 'running',
        `(و) getAutoplayPolicy: يمنع — لا شيء (${d.plays.length}/${d.ctxs.length})، يسمح — السياق بلا ملف صمت`);
      const slow = await world({ allowMedia: true, policy: 'allowed', ctxDelay: 600 });
      slow.am.tryUnlock(); await tick(800);
      slow.am.playWin(); await tick(700);
      r.ok(slow.ctxs.length === 1 && slow.ctxs[0].state === 'running' && slow.tones > 0, `(و) مسموح وجهاز الصوت بطيء (600ms): لا يُغلق، وصوت الفوز يُسمع بلا لمسة (${slow.ctxs.map(c => c.state)})`);
      // (مراجعة v39.2 L1) صوت طُلب وجهاز الصوت ما زال يفتح (لم يعمل قط): يُعزف حين يبدأ — لا يُسقط كـ"قديم"
      const slow2 = await world({ allowMedia: true, policy: 'allowed', ctxDelay: 700 });
      slow2.am.tryUnlock(); slow2.am.playButtonClick(); await tick(900);
      r.ok(slow2.ctxs[0]?.state === 'running' && slow2.tones === 1, `(و) نقرة أثناء فتح جهاز الصوت البطيء (700ms): تُسمع حين يبدأ (نغمات ${slow2.tones})`);
    }
    {   // (ح) متصفح بلا userActivation (Safari قديم): حدث قبل أن يُغلق السياق المعلّق يستهلك الانتظار — الإغلاق يعيده
      const e = await world({ allowMedia: true, allowCtx: false, noActivationApi: true });
      e.am.tryUnlock(); await tick(100);
      e.fire('keydown', { gesture: false }); await tick(600);
      e.fire('click'); await tick(20);
      e.am.playWin(); await tick(700);
      r.ok(e.ctxs.length === 2 && e.ctxs[0].state === 'closed' && e.ctxs[1].state === 'running' && e.tones > 0, `(ح) بلا userActivation: بعد الإغلاق أول لمسة تنشئ سياقاً يعمل (${e.ctxs.map(c => c.state)})`);
    }
    {   // (ط) (فحصك على آيفون 2026-12-19) Safari على iOS: نقرة اللوحة لا توصل click إلى document — touchend فقط
      const e = await world({ allowMedia: false, ios: true });  // ios: play() خارج اللمسة يُمنع — كما على آيفون
      e.am.tryUnlock(); e.am.startBackgroundMusic(); await tick(20);
      e.fire('touchend'); await tick(20);                       // نقرة على اللوحة: لمس بلا click
      e.am.playLineDraw(); await tick(300);
      r.ok(!e.am.egyptianMusic.paused && e.tones > 0, `(ط) آيفون: نقرة اللوحة وحدها تشغّل الموسيقى والأصوات معاً (محاولات الموسيقى ${e.music()}، نغمات ${e.tones})`);
    }
    {   // (ي) v39.2 (فحصك على الجوال 2026-12-23): iOS يقاطع سياق المؤثرات ("interrupted") بعد قفل الشاشة أو إشعار — النقر
        //     والنتيجة بلا صوت والموسيقى شغّالة. لا عزف على ساعة متوقفة؛ أي لمسة توقظه (والمؤجَّل لا ينطلق دفعة واحدة)؛
        //     رجوع الصفحة بعد انتهاء المقاطعة يوقظه بلا لمسة؛ وسياق أغلقه النظام تنشئ اللمسة غيره
      const e = await world({ allowMedia: true, ios: true, withNotif: false });
      e.am.tryUnlock(); e.am.startBackgroundMusic(); await tick(20);
      e.fire('touchend'); await tick(20);
      e.am.playButtonClick(); await tick(20);
      const c = e.ctxs[0], t1 = e.tones;
      r.ok(c && c.state === 'running' && t1 > 0 && !e.am.egyptianMusic.paused, `(ي) قبل المقاطعة: النقر يُسمع والموسيقى تعمل (نغمات ${t1})`);
      c.state = 'interrupted';
      e.am.playButtonClick(); e.am.playWin(); await tick(1300);   // آخر نغمة في لحن الفوز بعد 450ms — كلها "قديمة" عند اللمسة
      r.ok(e.tones === t1 && !(e.silent > 0), `(ي) أثناء المقاطعة: لا نغمات على ساعة متوقفة (صامتة ${e.silent || 0})`);
      e.fire('touchend'); await tick(10);
      e.am.playButtonClick(); await tick(30);
      r.ok(c.state === 'running' && e.tones === t1 + 1, `(ي) أول لمسة بعدها: السياق يعمل ونقرتها تُسمع، والمؤجَّل لم ينطلق دفعة واحدة (${c.state}، نغمات ${e.tones - t1})`);
      c.state = 'interrupted'; e.interruptionOver = true;
      e.fire('visibilitychange', { gesture: false }); await tick(10);
      const t2 = e.tones; e.am.playWin(); await tick(800);
      r.ok(c.state === 'running' && e.tones > t2, `(ي) رجوع الصفحة بعد انتهاء المقاطعة: يعود بلا لمسة وصوت النتيجة يُسمع (${c.state})`);
      c.state = 'closed';
      e.fire('touchend'); await tick(20);
      const t3 = e.tones; e.am.playButtonClick(); await tick(30);
      r.ok(e.ctxs.length === 2 && e.ctxs[1].state === 'running' && e.tones > t3 && !e.am.egyptianMusic.paused,
        `(ي) سياق أغلقه النظام: اللمسة تنشئ غيره والنقر يُسمع، والموسيقى باقية (${e.ctxs.map(x => x.state)})`);
    }
    {   // (ز) الموسيقى أُوقفت قبل أول لمسة (انتهت المباراة): اللمسة لا تعيدها
      const e = await world({ allowMedia: false });
      e.am.startBackgroundMusic(); await tick(20);
      e.am.stopBackgroundMusic(); e.fire('click'); await tick(20);
      r.ok(e.music() === 1 && !e.am.egyptianMusic, '(ز) موسيقى أُوقفت قبل اللمسة لا تعود بها');
    }
    await tick(50);
    r.ok(unhandled.length === 0, `لا خطأ في الـconsole من وعود مرفوضة (${unhandled.slice(0, 2)})`);
    const sw = fs.readFileSync(path.join(PROJECT, 'service-worker.js'), 'utf8');
    r.ok(sw.includes('"/jazma/sounds/silence.wav"') && fs.existsSync(path.join(PROJECT, 'sounds/silence.wav')), 'ملف الصمت موجود ومخزّن للعمل بلا اتصال (service worker)');
  } finally {
    process.off('unhandledRejection', onUR);
    for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
    globalThis.document = saved.document; globalThis.Audio = saved.Audio; globalThis.window = saved.window; console.warn = saved.warn;
    if (saved.nav) Object.defineProperty(globalThis, 'navigator', saved.nav); else delete globalThis.navigator;
  }
  return r;
}

// ── 2أ (المرحلة 2 — الأصدقاء): زر "👁️ شاهد" في بطاقة الصديق — اللعبة كاملة فوق القواعد المنشورة ──
// في مباراة أونلاين ومعه كودها: "شاهد" (ودعوة مخفية — تُرفض تلقائياً)؛ يشاهد: "شاهد معه" ودعوة؛ ضد الكمبيوتر (بلا كود) أو "متصل"
// ومعه كود قديم: بلا زر. النقرة: مشاهدة حقيقية (حضوري "يشاهد" بكودها، وخانتي في الغرفة، وأدوات اللاعبين مخفية حتى النهاية)،
// والخروج يمحو الكود؛ ومباراة انتهت قبل النقرة: إشعار ورجوع للقائمة بلا خانة مشاهد
export async function friendWatch() {
  const r = checker('2أ: زر "👁️ شاهد" عند الصديق — يظهر مع "في مباراة" أونلاين أو "يشاهد" ومعه الكود فقط، والنقرة مشاهدة حقيقية (يشاهد + الكود، وأدوات اللاعبين مخفية حتى النهاية)، ومباراة انتهت: إشعار ورجوع');
  const T = Date.now();
  const fr = (uid, name, presence) => [`users/${uid}`, { uid, name, friends: { me: { uid: 'me', name: 'أنا' } }, presence }];
  const data = Object.fromEntries([
    ['users/me', { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' }, c: { uid: 'c', name: 'كريم' }, d: { uid: 'd', name: 'داني' }, e: { uid: 'e', name: 'عمر' } } }],
    fr('b', 'باسل', { state: 'playing', lastSeen: T, by: 'p1:playing', c: 'K7Q4M3XP' }),
    fr('c', 'كريم', { state: 'watching', lastSeen: T, by: 'p2:watching', c: 'FFFF2222' }),
    fr('d', 'داني', { state: 'playing', lastSeen: T, by: 'p3:playing' }),
    fr('e', 'عمر', { state: 'online', lastSeen: T, by: 'p4:online', c: 'K7Q4M3XP' }),
    ['users/x', { uid: 'x', name: 'خصم' }],
    ['rooms/K7Q4M3XP', { cfg: { rows: 3, cols: 3 }, status: 'playing', p1name: 'باسل', p1uid: 'b', p2name: 'خصم', p2uid: 'x', createdAt: T - 60_000, public: false,
      pv: 38, p2pv: 38, move: { key: '', by: 0, seq: 0 }, turn: 1, elementMap: { '0,0': 'gem' },
      clock: { banks: { 1: 170, 2: 175 }, currentPlayer: 1, turnStartAt: T - 2000, startedAt: T - 50_000, budget: { 1: 90000, 2: 90000 } } }],
    ['log/K7Q4M3XP/0000', { key: '0,0-0,1', by: 1, nextTurn: 2, seq: T - 9000, s: 'bpage001' }],
    ['rooms/FFFF2222', { cfg: { rows: 3, cols: 3 }, status: 'finished', p1name: 'ف', p1uid: 'f1', p2name: 'غ', p2uid: 'g1', createdAt: T - 90_000, pv: 38, p2pv: 38,
      move: { key: '', by: 0, seq: 0 }, turn: 1 }],
  ]);
  const H = await bootApp({ data });
  try {
    const shown = el => !!el && !el.classList.contains('hidden');
    const btns = name => ({ watch: cardOf(H, name)?.querySelector('.btn-watch'), invite: cardOf(H, name)?.querySelector('.btn-invite') });
    $(H, 'friends-btn').click();
    await H.settle(0, 10);
    let b = btns('باسل');
    r.ok(shown(b.watch) && b.watch.textContent === '👁️ شاهد' && !shown(b.invite), `في مباراة أونلاين بكودها: "شاهد" ظاهر والدعوة مخفية (${shown(b.watch)} "${b.watch?.textContent}" دعوة ${shown(b.invite)})`);
    const c = btns('كريم');
    r.ok(shown(c.watch) && c.watch.textContent === '👁️ شاهد معه' && shown(c.invite), `يشاهد: "شاهد معه" والدعوة ظاهران (${shown(c.watch)} "${c.watch?.textContent}" دعوة ${shown(c.invite)})`);
    const d = btns('داني'), e = btns('عمر');
    r.ok(!shown(d.watch) && shown(d.invite), 'في مباراة بلا كود (ضد الكمبيوتر أو محلياً): بلا زر مشاهدة');
    r.ok(!shown(e.watch) && shown(e.invite), '"متصل" ومعه كود قديم (نسخة أقدم كتبت حالتها وحدها): بلا زر مشاهدة');
    // الحالة تتغيّر حيّاً: باسل أنهى مباراته
    H.fb.set('users/b/presence', { state: 'online', lastSeen: T + 1, by: 'p1:online' }); await H.settle(0, 10);
    b = btns('باسل');
    r.ok(!shown(b.watch) && shown(b.invite), 'انتهت مباراة باسل: الزر اختفى والدعوة عادت');
    H.fb.set('users/b/presence', { state: 'playing', lastSeen: T + 2, by: 'p1:playing', c: 'K7Q4M3XP' }); await H.settle(0, 10);
    b = btns('باسل');
    r.ok(shown(b.watch), 'مباراة جديدة: الزر عاد');
    // النقرة: مشاهدة حقيقية
    b.watch.click();
    await H.settle(0, 80);
    const pres = H.fb.get('users/me/presence') || {};
    r.ok(shown($(H, 'board')) && $(H, 'friends-panel').classList.contains('hidden') && $(H, 'setup-screen').classList.contains('hidden'),
      `النقرة فتحت المباراة (اللوحة ${shown($(H, 'board'))}، القائمة مخفية)${errText(H)}`);
    r.ok(pres.state === 'watching' && pres.c === 'K7Q4M3XP', `حضوري "يشاهد" مع كودها (${pres.state} ${pres.c})`);
    r.ok(H.fb.get('rooms/K7Q4M3XP/spectators/me') != null, 'خانتي في الغرفة (العدّاد)');
    const inv = $(H, 'inventory-bar')?.textContent || '';
    r.ok(/تُكشف بعد نهاية المباراة/.test(inv) && !/inv-slot/.test($(H, 'inventory-bar')?.innerHTML || ''), `أدوات اللاعبين مخفية أثناء المباراة (قرار 2): "${inv.slice(0, 60)}"`);
    await H.settle(50, 30);   // المشاهد يكمل التجهيز (السجل ثم الرسم) قبل أن يتابع النهاية
    // الخصم انسحب: المشاهدة تنتهي — أدوات اللاعبين تُكشف، وحضوري "متصل" بلا كود (لا "في مباراة" — مراجعة التصميم M8)
    H.fb.set('rooms/K7Q4M3XP/result', { reason: 'resign', by: 2, loser: 2, winner: 1, at: T, s: 'xpage001' });
    H.fb.set('rooms/K7Q4M3XP/status', 'finished');
    await H.settle(0, 40);
    const inv2 = $(H, 'inventory-bar')?.textContent || '';
    r.ok(/👁️ أدوات اللاعبين/.test(inv2) && !/تُكشف/.test(inv2), `انتهت: أدوات اللاعبين تُكشف ("${inv2.slice(0, 60)}")`);
    const pEnd = H.fb.get('users/me/presence') || {};
    r.ok(pEnd.state === 'online' && pEnd.c == null && shown($(H, 'board')), `انتهت واللوحة ظاهرة: "متصل" بلا كود (${pEnd.state} ${pEnd.c})`);
    // الخروج: "متصل" والكود مُحي، وخانتي مُحيت
    $(H, 'restart').click();
    await H.settle(0, 40);
    const p2 = H.fb.get('users/me/presence') || {};
    r.ok(p2.state === 'online' && p2.c == null, `خرجت: "متصل" والكود مُحي (${p2.state} ${p2.c})`);
    r.ok(H.fb.get('rooms/K7Q4M3XP/spectators/me') == null, 'وخانتي في الغرفة مُحيت');
    // "شاهد معه" لمباراة انتهت قبل النقرة: إشعار ورجوع، بلا خانة
    $(H, 'friends-btn').click(); await H.settle(0, 10);
    btns('كريم').watch.click();
    await H.settle(0, 60);
    const toast = H.doc.getElementById('shop-toast')?.textContent || '';
    r.ok(/تعذّرت مشاهدة مباراة كريم/.test(toast) && /انتهت/.test(toast), `مباراة انتهت: الإشعار ("${toast}")`);
    r.ok(shown($(H, 'setup-screen')) && !shown($(H, 'online-screen')), 'ورجع للقائمة الرئيسية');
    r.ok(H.fb.get('rooms/FFFF2222/spectators/me') == null, 'ولا خانة مشاهد في المنتهية');
    const p3 = H.fb.get('users/me/presence') || {};
    r.ok(p3.state === 'online' && p3.c == null, `وحضوري "متصل" بلا كود (${p3.state} ${p3.c})`);
    // (مراجعة الدفعة L2) أنا أنتظر في غرفتي الخاصة، ونقرتُ "شاهد معه" لمباراة انتهت: غرفتي تبقى تنتظر (لا تُلغى قبل فحص الهدف)
    [...H.doc.querySelectorAll('#mode-cards .mode-card')].find(x => x.textContent.includes('أونلاين'))?.click();
    await H.settle(0, 10);
    $(H, 'player-name-input').value = 'أنا';
    $(H, 'create-room-btn').click();
    await H.settle(0, 40);
    const myRoom = Object.entries(H.fb.get('rooms') || {}).find(([, v]) => v && v.p1uid === 'me' && v.status === 'waiting');
    r.ok(!!myRoom && shown($(H, 'online-step-lobby')), `أنتظر في غرفتي الخاصة${errText(H)}`);
    btns('كريم').watch.click();
    await H.settle(0, 40);
    const t2 = H.doc.getElementById('shop-toast')?.textContent || '';
    r.ok(/انتهت/.test(t2) && myRoom && H.fb.get(`rooms/${myRoom[0]}/status`) === 'waiting' && shown($(H, 'online-step-lobby')),
      `مباراة انتهت والهدف غير صالح: غرفتي بقيت تنتظر ("${t2}"، ${myRoom && H.fb.get(`rooms/${myRoom[0]}/status`)})`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── 2أ (قرار 10-هـ): دعوتي (من المحادثة) وأنا أشاهد مباراة جارية تسأل أولاً — "لا" تُبقيني أشاهد، و"نعم" تُنهي المشاهدة وتُرسلها ──
export async function inviteWhileWatchingUI() {
  const r = checker('2أ: دعوة صديق وأنا أشاهد — سؤال "دعوتك تُنهي مشاهدتك؟" أولاً: لا = أبقى أشاهد بلا دعوة، نعم = تنتهي المشاهدة وتُرسل الدعوة');
  const T = Date.now();
  const fr = (uid, name, presence) => [`users/${uid}`, { uid, name, friends: { me: { uid: 'me', name: 'أنا' } }, presence }];
  const data = Object.fromEntries([
    ['users/me', { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' }, c: { uid: 'c', name: 'كريم' } } }],
    fr('b', 'باسل', { state: 'playing', lastSeen: T, by: 'p1:playing', c: 'K7Q4M3XP' }),
    fr('c', 'كريم', { state: 'online', lastSeen: T, by: 'p2:online' }),
    ['users/x', { uid: 'x', name: 'خصم' }],
    ['rooms/K7Q4M3XP', { cfg: { rows: 3, cols: 3 }, status: 'playing', p1name: 'باسل', p1uid: 'b', p2name: 'خصم', p2uid: 'x', createdAt: T - 60_000, public: false,
      pv: 38, p2pv: 38, move: { key: '', by: 0, seq: 0 }, turn: 1, elementMap: { '0,0': 'gem' },
      clock: { banks: { 1: 170, 2: 175 }, currentPlayer: 1, turnStartAt: T - 2000, startedAt: T - 50_000, budget: { 1: 90000, 2: 90000 } } }],
  ]);
  const H = await bootApp({ data });
  try {
    $(H, 'friends-btn').click(); await H.settle(0, 10);
    cardOf(H, 'باسل')?.querySelector('.btn-watch')?.click();
    await H.settle(50, 20);
    r.ok((H.fb.get('users/me/presence') || {}).state === 'watching', `أشاهد مباراة باسل${errText(H)}`);
    let asked = 0;
    H.win.confirm = () => { asked++; return false; };
    H.doc.dispatchEvent(new H.win.CustomEvent('chat:invite', { detail: { uid: 'c', name: 'كريم' } }));
    await H.settle(0, 30);
    r.ok(asked === 1 && H.fb.get('invites/c') == null && (H.fb.get('users/me/presence') || {}).state === 'watching' && H.fb.get('rooms/K7Q4M3XP/spectators/me') != null,
      `"لا": سُئلت (${asked}) ولم تُرسَل الدعوة وبقيت أشاهد`);
    H.win.confirm = () => { asked++; return true; };
    H.doc.dispatchEvent(new H.win.CustomEvent('chat:invite', { detail: { uid: 'c', name: 'كريم' } }));
    await H.settle(0, 60);
    const inv = H.fb.get('invites/c');
    r.ok(asked === 2 && inv?.fromUid === 'me' && H.fb.get('rooms/K7Q4M3XP/spectators/me') == null && (H.fb.get('users/me/presence') || {}).state !== 'watching',
      `"نعم": انتهت المشاهدة وأُرسلت الدعوة (سُئلت ${asked}، دعوة ${!!inv}، حضوري ${(H.fb.get('users/me/presence') || {}).state})`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── 2أ (مراجعة الدفعة H2): "شاهد" ثم "قبول" دعوة في اللحظة نفسها — لا مباراة تتحوّل مشاهدة: الدعوة تنتظر ("انتظر لحظة")،
// والمشاهدة تكمل؛ وبعدها القبول يعمل ويُنهي المشاهدة بهدوء ──
export async function watchThenAcceptRace() {
  const r = checker('2أ (مراجعة الدفعة): "شاهد" ثم "قبول" دعوة فوراً — الدعوة تنتظر ولا تُقبل في منتصف المشاهدة (كانت تُدخلني مباراة ثم تحوّلها مشاهدة فأخسرها)، ثم تُقبل');
  const T = Date.now();
  const fr = (uid, name, presence) => [`users/${uid}`, { uid, name, friends: { me: { uid: 'me', name: 'أنا' } }, presence }];
  const data = Object.fromEntries([
    ['users/me', { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' }, c: { uid: 'c', name: 'كريم' } } }],
    fr('b', 'باسل', { state: 'playing', lastSeen: T, by: 'p1:playing', c: 'K7Q4M3XP' }),
    fr('c', 'كريم', { state: 'online', lastSeen: T, by: 'p2:online' }),
    ['users/x', { uid: 'x', name: 'خصم' }],
    ['rooms/K7Q4M3XP', { cfg: { rows: 3, cols: 3 }, status: 'playing', p1name: 'باسل', p1uid: 'b', p2name: 'خصم', p2uid: 'x', createdAt: T - 60_000, public: false,
      pv: 38, p2pv: 38, move: { key: '', by: 0, seq: 0 }, turn: 1, elementMap: { '0,0': 'gem' },
      clock: { banks: { 1: 170, 2: 175 }, currentPlayer: 1, turnStartAt: T - 2000, startedAt: T - 50_000, budget: { 1: 90000, 2: 90000 } } }],
    ['rooms/NVTQ2345', { cfg: { rows: 3, cols: 3 }, status: 'waiting', p1name: 'كريم', p1uid: 'c', p2uid: '', p2name: '', createdAt: T - 5000, public: false, pv: 38,
      move: { key: '', by: 0, seq: 0 } }],
    ['roomAge/NVTQ2345', { t: T - 5000, k: 'tokA' }], ['ageList/tokA', T - 5000], ['ageCode/tokA', 'NVTQ2345'],
    ['invites/me', { fromUid: 'c', fromName: 'كريم', roomCode: 'NVTQ2345', cfg: { rows: 3, cols: 3 }, sentAt: T - 4000 }],
  ]);
  const H = await bootApp({ data });
  try {
    await H.settle(0, 20);
    r.ok(!$(H, 'invite-notification').classList.contains('hidden'), `دعوة كريم ظاهرة${errText(H)}`);
    $(H, 'friends-btn').click(); await H.settle(0, 10);
    cardOf(H, 'باسل').querySelector('.btn-watch').click();
    $(H, 'invite-accept-btn').click();                      // في اللحظة نفسها
    await H.settle(50, 60);
    const room = H.fb.get('rooms/NVTQ2345') || {};
    r.ok(room.status === 'waiting' && !room.p2uid, `القبول لم يُدخلني غرفة كريم في منتصف المشاهدة (${JSON.stringify({ s: room.status, p2: room.p2uid })})`);
    r.ok(H.fb.get('rooms/K7Q4M3XP/spectators/me') != null && (H.fb.get('users/me/presence') || {}).state === 'watching', 'والمشاهدة اكتملت');
    const toast = H.doc.getElementById('invite-toast')?.textContent || H.doc.body.textContent || '';
    r.ok(/انتظر لحظة/.test(toast) || !$(H, 'invite-notification').classList.contains('hidden'), 'قيل "انتظر لحظة" والدعوة بقيت (لم تُرفض تلقائياً)');
    // الآن القبول يعمل: تنتهي المشاهدة بهدوء وأدخل مباراة كريم
    if ($(H, 'invite-notification').classList.contains('hidden')) H.fb.set('invites/me', { fromUid: 'c', fromName: 'كريم', roomCode: 'NVTQ2345', cfg: { rows: 3, cols: 3 }, sentAt: Date.now() });
    await H.settle(0, 20);
    $(H, 'invite-accept-btn').click();
    await H.settle(50, 60);
    const room2 = H.fb.get('rooms/NVTQ2345') || {};
    r.ok(room2.status === 'playing' && room2.p2uid === 'me' && H.fb.get('rooms/K7Q4M3XP/spectators/me') == null,
      `بعدها: قبلتُ ودخلت مباراة كريم وانتهت المشاهدة (${JSON.stringify({ s: room2.status, p2: room2.p2uid })})`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── 2أ (مراجعة الدفعة M3): دعوتي تنتظر ثم "شاهد" على شبكة بطيئة — فحص المباراة لا يُلغي دعوتي ("لحظة" ليست تركاً)؛
// هدف غير صالح: الدعوة وشاشة الانتظار تبقيان؛ هدف صالح: تُلغى الدعوة بهدوء وتبدأ المشاهدة ──
export async function outgoingInviteThenWatch() {
  const r = checker('2أ (مراجعة الدفعة): دعوتي تنتظر ثم "شاهد" (شبكة بطيئة) — مباراة غير صالحة: دعوتي وشاشة انتظارها تبقيان؛ صالحة: تُلغى الدعوة وتبدأ المشاهدة');
  const T = Date.now();
  const fr = (uid, name, presence) => [`users/${uid}`, { uid, name, friends: { me: { uid: 'me', name: 'أنا' } }, presence }];
  const data = Object.fromEntries([
    ['users/me', { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' }, c: { uid: 'c', name: 'كريم' }, d: { uid: 'd', name: 'داني' } } }],
    fr('b', 'باسل', { state: 'playing', lastSeen: T, by: 'p1:playing', c: 'K7Q4M3XP' }),
    fr('c', 'كريم', { state: 'online', lastSeen: T, by: 'p2:online' }),
    fr('d', 'داني', { state: 'watching', lastSeen: T, by: 'p3:watching', c: 'FFFF2222' }),
    ['users/x', { uid: 'x', name: 'خصم' }],
    ['rooms/K7Q4M3XP', { cfg: { rows: 3, cols: 3 }, status: 'playing', p1name: 'باسل', p1uid: 'b', p2name: 'خصم', p2uid: 'x', createdAt: T - 60_000, public: false,
      pv: 38, p2pv: 38, move: { key: '', by: 0, seq: 0 }, turn: 1, elementMap: { '0,0': 'gem' },
      clock: { banks: { 1: 170, 2: 175 }, currentPlayer: 1, turnStartAt: T - 2000, startedAt: T - 50_000, budget: { 1: 90000, 2: 90000 } } }],
    ['rooms/FFFF2222', { cfg: { rows: 3, cols: 3 }, status: 'finished', p1name: 'ف', p1uid: 'f1', p2name: 'غ', p2uid: 'g1', createdAt: T - 90_000, pv: 38, p2pv: 38,
      move: { key: '', by: 0, seq: 0 }, turn: 1 }],
  ]);
  const H = await bootApp({ data });
  try {
    const shown = el => !!el && !el.classList.contains('hidden');
    $(H, 'friends-btn').click(); await H.settle(0, 10);
    cardOf(H, 'كريم').querySelector('.btn-invite').click();
    await H.settle(0, 40);
    const inv0 = H.fb.get('invites/c');
    r.ok(!!inv0 && shown($(H, 'online-step-lobby')), `دعوتي لكريم تنتظر${errText(H)}`);
    // شبكة بطيئة: فحص المباراة يتأخر 1.5 ثانية (تمرّ في أثنائه نبضات متابعة الدعوة)
    H.fb.getDelay = (p) => (p === 'rooms/FFFF2222' || p === 'rooms/K7Q4M3XP' ? 1500 : 0);
    $(H, 'friends-btn').click(); await H.settle(0, 5);
    cardOf(H, 'داني').querySelector('.btn-watch').click();
    await H.settle(100, 30);
    r.ok(!!H.fb.get('invites/c') && shown($(H, 'online-step-lobby')) && shown($(H, 'online-screen')),
      `مباراة منتهية: دعوتي وشاشة انتظارها بقيتا (دعوة ${!!H.fb.get('invites/c')}، انتظار ${shown($(H, 'online-step-lobby'))})`);
    r.ok(/انتهت/.test(H.doc.getElementById('shop-toast')?.textContent || ''), 'وقيل إن المباراة انتهت');
    // صالحة: تُلغى الدعوة بهدوء وأشاهد
    $(H, 'friends-btn').click(); await H.settle(0, 5);
    cardOf(H, 'باسل').querySelector('.btn-watch').click();
    await H.settle(100, 40);
    H.fb.getDelay = null;
    await H.settle(50, 20);
    r.ok(H.fb.get('invites/c') == null && H.fb.get('rooms/K7Q4M3XP/spectators/me') != null && (H.fb.get('users/me/presence') || {}).state === 'watching',
      `مباراة جارية: أُلغيت دعوتي وبدأت المشاهدة (دعوة ${!!H.fb.get('invites/c')}، حضوري ${(H.fb.get('users/me/presence') || {}).state})`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── v39.1 (فحصك 2026-12-22): المشاهد في نهاية طبيعية — نافذة النتيجة وحدها وزرّها "العودة للقائمة" يُخرجه كاملاً
// (جماعي: يبقى مشاهداً حتى النقر — كان فرع الزر بلا الحضور ولا إخفاء زر الكتم). الثنائي في Chromium (online-duo-spectator-natural-end) ──
export async function spectatorResultWindow() {
  const r = checker('v39.1: مشاهد جماعي ونهاية طبيعية — نافذة النتيجة وحدها (ولو مُحيت الغرفة بعدها)، زرّها "العودة للقائمة" يُخرجه (متصل، خانته ممحوّة، بلا زر كتم)، ونصّه يعود للعبة التالية');
  const T = Date.now();
  const data = {
    'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' } } },
    'users/b': { uid: 'b', name: 'باسل', friends: { me: { uid: 'me', name: 'أنا' } }, presence: { state: 'playing', lastSeen: T, by: 'p1:playing', c: 'M3Q4K7XP' } },
    'users/x': { uid: 'x', name: 'خصم' }, 'users/y': { uid: 'y', name: 'ثالث' },
    'rooms/M3Q4K7XP': { cfg: { rows: 3, cols: 3 }, status: 'playing', multi: true, maxPlayers: 3, hostUid: 'b', playerCount: 3, turn: 1, createdAt: T - 60_000, pv: 38,
      players: { b: { name: 'باسل', num: 1, active: true }, x: { name: 'خصم', num: 2, active: true }, y: { name: 'ثالث', num: 3, active: true } },
      startedWith: { b: true, x: true, y: true }, move: { key: '', by: 0, seq: 0 } },
  };
  const H = await bootApp({ data });
  try {
    const shown = el => !!el && !el.classList.contains('hidden');
    $(H, 'friends-btn').click(); await H.settle(0, 10);
    cardOf(H, 'باسل')?.querySelector('.btn-watch')?.click();
    await H.settle(100, 80);
    const { config } = await H.import('js/config/config.js');
    const dbg = { prep: H.doc.body.classList.contains('spectator-preparing'), load: shown($(H, 'spectator-loading')), info: shown($(H, 'info')), step: [...H.doc.querySelectorAll('[id^=online-step-]')].filter(shown).map(e => e.id), online: shown($(H, 'online-screen')) };
    r.ok(config.spectator === true && shown($(H, "board")) && H.fb.get("rooms/M3Q4K7XP/spectators/me") != null, `أشاهد المباراة الجماعية ${JSON.stringify({ sp: config.spectator, board: shown($(H, "board")), slot: H.fb.get("rooms/M3Q4K7XP/spectators/me"), toast: H.doc.getElementById("shop-toast")?.textContent, ...dbg })}${errText(H)}`);
    const label0 = $(H, 'play-again')?.textContent;
    // آخر حركة: اللوحة اكتملت (4 مربعات) — endGame الحقيقي كما يستدعيه boardRenderer
    const { endGame } = await H.import('js/ui/gameEnd.js');
    const { state: gst } = await H.import('js/core/state.js');
    gst.gameFinished = true;   // كـboardRenderer عند آخر حركة: يعلّمها منتهية ثم يستدعي endGame
    await endGame(config, { 1: 2, 2: 1, 3: 1 });
    await H.settle(50, 20);
    const st = { win: shown($(H, 'winner-screen')), msg: $(H, 'winner-message')?.textContent, btn: $(H, 'play-again')?.textContent, alerts: H.doc.querySelectorAll('.end-alert').length };
    r.ok(st.win && /باسل فاز/.test(st.msg || '') && st.alerts === 0, `نافذة النتيجة وحدها ${JSON.stringify(st)}`);
    r.ok(/العودة للقائمة/.test(st.btn || ''), `زرّها عند المشاهد "العودة للقائمة": "${st.btn}"`);
    // (مراجعة v39.1 V1) اللاعبون يغادرون نوافذهم فتُمحى الغرفة: نافذة النتيجة تبقى وحدها — لا تنبيه "غادر اللاعبون" فوقها
    H.fb.set('rooms/M3Q4K7XP', null);
    await H.settle(100, 40);
    const st2 = { win: shown($(H, 'winner-screen')), alerts: H.doc.querySelectorAll('.end-alert').length, pres: (H.fb.get('users/me/presence') || {}).state };
    r.ok(st2.win && st2.alerts === 0 && st2.pres === 'online', `مُحيت الغرفة: النافذة وحدها، وحضوري "متصل" ${JSON.stringify(st2)}`);
    $(H, 'play-again').click();
    await H.settle(50, 40);
    const pres = H.fb.get('users/me/presence') || {};
    const out = { setup: shown($(H, 'setup-screen')), win: shown($(H, 'winner-screen')), board: shown($(H, 'board')), mute: shown($(H, 'spectator-mute')),
      spec: config.spectator, slot: H.fb.get('rooms/M3Q4K7XP/spectators/me'), pres: pres.state, c: pres.c ?? null };
    r.ok(out.setup && !out.win && !out.board && !out.mute && out.spec === false && out.slot == null, `النقر: القائمة الرئيسية، خانتي ممحوّة، بلا زر كتم ${JSON.stringify(out)}`);
    r.ok(out.pres === 'online' && out.c == null, `حضوري "متصل" بلا كود (${out.pres} ${out.c})`);
    r.ok($(H, 'play-again')?.textContent === label0, `نصّ الزر عاد لأصله ("${$(H, 'play-again')?.textContent}")`);
    // (مراجعة v39.1 V3) خرجت من نافذة المشاهد بغير زرّها ثم لعبت: نافذة اللاعب بنصّها الأصلي (لا "العودة" متبقية)
    $(H, 'play-again').textContent = '🏠 العودة للقائمة';
    Object.assign(config, { aiMode: 'ai', online: false, spectator: false, rows: 3, cols: 3, players: 2, multiPlayers: null });
    await endGame(config, { 1: 3, 2: 1 });
    await H.settle(50, 20);
    r.ok(shown($(H, 'winner-screen')) && $(H, 'play-again')?.textContent === label0, `لعبة بعدها: نافذة النتيجة بنصّ زرّها الأصلي ("${$(H, 'play-again')?.textContent}")`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── (مراجعة v39.1 V2) ثنائي: النتيجة "طبيعية" وصلت ولوحة المشاهد لم تكتمل (فاتته آخر حركة) — لن تظهر نافذة نتيجة: التنبيه فوراً
// (لا انتظار 4 ثوانٍ)، وخرج أثناء الانتظار في الحالة الأخرى: لا تنبيه فوق القائمة ──
async function specNoLastLine(r, scores, want, leave = false) {
  const T = Date.now();
  const data = {
    'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' } } },
    'users/b': { uid: 'b', name: 'باسل', friends: { me: { uid: 'me', name: 'أنا' } }, presence: { state: 'playing', lastSeen: T, by: 'p1:playing', c: 'K7Q4M3XP' } },
    'users/x': { uid: 'x', name: 'خصم' },
    'rooms/K7Q4M3XP': { cfg: { rows: 3, cols: 3 }, status: 'playing', p1name: 'باسل', p1uid: 'b', p2name: 'خصم', p2uid: 'x', createdAt: T - 60_000, public: false,
      pv: 38, p2pv: 38, move: { key: '', by: 0, seq: 0 }, turn: 1,
      clock: { banks: { 1: 170, 2: 175 }, currentPlayer: 1, turnStartAt: T - 2000, startedAt: T - 50_000, budget: { 1: 90000, 2: 90000 } } },
  };
  const H = await bootApp({ data });
  try {
    const shown = el => !!el && !el.classList.contains('hidden');
    $(H, 'friends-btn').click(); await H.settle(0, 10);
    cardOf(H, 'باسل')?.querySelector('.btn-watch')?.click();
    await H.settle(100, 80);
    r.ok(shown($(H, 'board')) && H.fb.get('rooms/K7Q4M3XP/spectators/me') != null, `أشاهد${errText(H)}`);
    H.fb.set('rooms/K7Q4M3XP/result', { reason: 'natural', at: T, s: 'bpage001', scores });
    H.fb.set('rooms/K7Q4M3XP/status', 'finished');
    const t0 = Date.now();
    if (leave) {      // خرج وهو ينتظر آخر خط: لا تنبيه فوق القائمة
      await H.settle(400, 5);
      $(H, 'restart').click();
      await H.settle(5500, 5);
      r.ok(H.doc.querySelectorAll('.end-alert').length === 0 && shown($(H, 'setup-screen')), 'خرج أثناء الانتظار: لا تنبيه فوق القائمة');
    } else {
      let n = 0;
      for (let i = 0; i < 140 && !(n = H.doc.querySelectorAll('.end-alert').length); i++) await H.settle(50, 2);
      const dt = Date.now() - t0, said = H.doc.querySelector('.end-alert')?.textContent || '';
      r.ok(n === 1 && !shown($(H, 'winner-screen')) && dt >= 3500 && dt < 7000 && said.includes(want), `تنبيه واحد بعد ${dt}ms: "${said}" (${want}) ولا نافذة نتيجة`);
      r.ok((H.fb.get('users/me/presence') || {}).state === 'online', 'حضوري "متصل"');
    }
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
}
export async function spectatorNaturalNoBoard() {
  const r = checker('v39.1 (مراجعة): مشاهد ثنائي — "طبيعية" ولوحته لم تكتمل: ينتظر آخر خط 4 ثوانٍ (v42.1)، ثم تنبيه واحد بالفائز ونقاطهما');
  await specNoLastLine(r, { 1: 3, 2: 1 }, 'فاز باسل (3 – 1)');
  await specNoLastLine(r, { 1: 1, 2: 3 }, 'فاز خصم (3 – 1)');
  await specNoLastLine(r, { 1: 2, 2: 2 }, 'تعادل (2 – 2)');
  await specNoLastLine(r, undefined, 'انتهت المباراة');
  await specNoLastLine(r, { 1: 3, 2: 1 }, '', true);
  return r;
}

// ── v39.2 (فحصك 2026-12-23): نافذة "جارٍ فتح المباراة" الصغيرة عند "شاهد" — كانت تعرض بقايا مباراتي السابقة ("🟢 دورك!" ثم
// "⏳ دور خصمك..." وأسماءها) قبل "👁️ وضع المشاهدة". الآن: نص محايد من أول لحظة، وشريط الأسماء مخفي حتى تصل أسماء هذه المباراة،
// ولا "دورك/دور خصمك" للمشاهد أبداً (بل "👁️ دور فلان") ──
export async function spectatePanelNoStale() {
  const r = checker('v39.2: "شاهد" — النافذة الصغيرة قبل فتح المباراة بلا بقايا مباراتي السابقة (لا "دورك" ولا "دور خصمك" ولا أسماؤها)، وأسماء هذه المباراة فقط، والدور للمشاهد "👁️ دور فلان"');
  const T = Date.now();
  const data = {
    'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' } } },
    'users/b': { uid: 'b', name: 'باسل', friends: { me: { uid: 'me', name: 'أنا' } }, presence: { state: 'playing', lastSeen: T, by: 'p1:playing', c: 'K7Q4M3XP' } },
    'users/x': { uid: 'x', name: 'خصم' },
    'rooms/K7Q4M3XP': { cfg: { rows: 3, cols: 3 }, status: 'playing', p1name: 'باسل', p1uid: 'b', p2name: 'خصم', p2uid: 'x', createdAt: T - 60_000, public: false,
      pv: 38, p2pv: 38, move: { key: '', by: 0, seq: 0 }, turn: 1,
      clock: { banks: { 1: 170, 2: 175 }, currentPlayer: 1, turnStartAt: T - 2000, startedAt: T - 50_000, budget: { 1: 90000, 2: 90000 } } },
  };
  const H = await bootApp({ data });
  try {
    const ind = $(H, 'online-turn-indicator'), my = $(H, 'online-my-name'), opp = $(H, 'online-opp-name'), bar = $(H, 'online-game-bar');
    // بقايا مباراتي السابقة (كما تتركها مباراة لعبتها قبل المشاهدة)
    ind.textContent = '🟢 دورك!'; my.textContent = 'أنا'; opp.textContent = 'كريم';
    const seen = [];   // كل ما يظهر في النافذة الصغيرة ما دامت ظاهرة
    const snap = () => { const st = $(H, 'online-step-playing'), scr = $(H, 'online-screen');
      if (st && !st.classList.contains('hidden') && scr && !scr.classList.contains('hidden'))
        seen.push({ t: ind.textContent, names: bar.style.visibility === 'hidden' ? '' : `${my.textContent}|${opp.textContent}` }); };
    const MO = H.doc.defaultView.MutationObserver;
    const mo = new MO(snap); [ind, my, opp, bar, $(H, 'online-step-playing'), $(H, 'online-screen')].forEach(n => mo.observe(n, { childList: true, characterData: true, subtree: true, attributes: true }));
    $(H, 'friends-btn').click(); await H.settle(0, 10);
    cardOf(H, 'باسل')?.querySelector('.btn-watch')?.click();
    snap();
    await H.settle(100, 80);
    mo.disconnect();
    const texts = [...new Set(seen.map(x => x.t))], names = [...new Set(seen.map(x => x.names).filter(Boolean))];
    r.ok(seen.length > 0 && !texts.some(t => /دورك|دور خصمك/.test(t)), `النافذة الصغيرة بلا "دورك" ولا "دور خصمك": ${JSON.stringify(texts)}`);
    r.ok(!names.some(n => /أنا|كريم/.test(n)) && names.every(n => n === 'باسل|خصم'), `أسماء هذه المباراة فقط (لا أسماء مباراتي السابقة): ${JSON.stringify(names)}`);
    r.ok(H.fb.get('rooms/K7Q4M3XP/spectators/me') != null && !$(H, 'board').classList.contains('hidden'), `فُتحت المشاهدة${errText(H)}`);
    const { updateOnlineTurnIndicator } = await H.import('js/ui/onlineGame.js');
    updateOnlineTurnIndicator(ind);
    r.ok(/^👁️ دور (باسل|خصم)$/.test(ind.textContent), `دور المشاهد "👁️ دور فلان" لا "دور خصمك": "${ind.textContent}"`);
    r.ok(bar.style.visibility === '', 'شريط الأسماء ظاهر بعد الفتح (لا يبقى مخفياً لمباريات اللاعب)');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── 2ب (2.4): شاشة "👁️ مباريات جارية" — مباريات أصدقائي أولاً (من حضورهم، ولو لم تكن في الأحدث)، ثم الأحدث؛ الجارية بلا نبض
// تُخفى، والمنتهية يُمحى مدخلها؛ بطاقة بأسماء الملف العام ونوعها وحجمها وعدد مشاهديها؛ والنقر يشاهد ──
const liveRoom = (T, p1, p2, extra = {}) => ({ cfg: { rows: 4, cols: 4 }, status: 'playing', p1name: p1, p1uid: p1, p2name: p2, p2uid: p2, createdAt: T - 300_000, public: false,
  pv: 38, p2pv: 38, move: { key: '', by: 0, seq: 0 }, turn: 1,
  clock: { banks: { 1: 170, 2: 175 }, currentPlayer: 1, turnStartAt: T - 2000, startedAt: T - 200_000, budget: { 1: 90000, 2: 90000 } }, ...extra });
export async function liveMatchesScreen() {
  const r = checker('2ب: شاشة المباريات الجارية — أصدقائي أولاً ثم الأحدث، الجارية بلا نبض مخفية والمنتهية يُمحى مدخلها، والبطاقة بأسماء الملف العام وحجمها ومشاهديها، والنقر يشاهد');
  const T = Date.now();
  const beat = (t) => ({ 1: { t, s: 'sx1' }, 2: { t, s: 'sx2' } });
  const ent = (t, a, an, b, bn, w = 0) => ({ t, k: 'd', rows: 4, cols: 4, p: { [a]: { n: an, s: 1 }, [b]: { n: bn, s: 2 } }, w });
  const data = {
    'users/me': { uid: 'me', name: 'أنا', friends: { f: { uid: 'f', name: 'فرح' } } },
    'users/f': { uid: 'f', name: 'فرح', friends: { me: { uid: 'me', name: 'أنا' } }, presence: { state: 'playing', lastSeen: T, by: 'pf:playing', c: 'FFFF2222' } },
    'users/a': { uid: 'a', name: 'علي' }, 'users/b': { uid: 'b', name: 'بشير' }, 'users/c': { uid: 'c', name: 'سامي' }, 'users/d': { uid: 'd', name: 'دانة' },
    'users/x': { uid: 'x', name: 'خصم' }, 'users/g': { uid: 'g', name: 'غائب' }, 'users/h': { uid: 'h', name: 'هاني' },
    'rooms/FFFF2222': liveRoom(T, 'f', 'x', { clock: { ...liveRoom(T).clock, startedAt: T - 900_000 } }),
    'rooms/AAAA2222': liveRoom(T, 'a', 'b'), 'rooms/CCCC2222': liveRoom(T, 'c', 'd', { clock: { ...liveRoom(T).clock, startedAt: T - 100_000 } }),
    'rooms/GGGG2222': liveRoom(T, 'g', 'h', { clock: { ...liveRoom(T).clock, startedAt: T - 50_000 } }),
    'rooms/EEEE2222': liveRoom(T, 'a', 'c', { status: 'finished' }),
    'watch/FFFF2222': ent(T - 900_000, 'f', 'فرح', 'x', 'خصم'),
    'watch/AAAA2222': ent(T - 200_000, 'a', 'علي', 'b', 'بشير', 3),
    'watch/CCCC2222': ent(T - 100_000, 'c', 'سامي', 'd', 'دانة'),
    'watch/GGGG2222': ent(T - 50_000, 'g', 'غائب', 'h', 'هاني'),
    'watch/EEEE2222': ent(T - 20_000, 'a', 'علي', 'c', 'سامي'),
    'live/FFFF2222': beat(T - 1000), 'live/AAAA2222': beat(T - 2000), 'live/CCCC2222': beat(T - 1500), 'live/GGGG2222': beat(T - 120_000),
  };
  const H = await bootApp({ data });
  try {
    const shown = id => !!$(H, id) && !$(H, id).classList.contains('hidden');
    // مدخل فرح أقدم من الثلاثين؟ نضيف 30 مباراة أحدث منها كي لا تظهر إلا من حضورها
    for (let i = 0; i < 30; i++) {
      const c = 'Z' + String(i).padStart(2, '0') + 'ZZZZZ';
      H.fb.set('rooms/' + c, liveRoom(T, 'a', 'b', { status: 'finished' }));
      H.fb.set('watch/' + c, ent(T - 800_000 + i * 1000, 'a', 'علي', 'b', 'بشير'));
    }
    // شاشة الأونلاين ظاهرة (كما بعد اختيار "أونلاين" من القائمة) ثم زر المباريات الجارية
    [...H.doc.querySelectorAll('#mode-cards .mode-card')].find(c => /أونلاين/.test(c.textContent))?.click(); await H.settle(0, 10);
    $(H, 'online-screen').classList.remove('hidden'); $(H, 'setup-screen').classList.add('hidden');
    $(H, 'live-matches-btn').click();
    await H.settle(100, 80);
    r.ok(shown('online-step-live'), 'شاشة المباريات الجارية لم تظهر');
    const cards = [...H.doc.querySelectorAll('#live-list .live-card')];
    const codes = cards.map(c => c.dataset.code);
    r.ok(codes[0] === 'FFFF2222' && cards[0].classList.contains('friend') && /فرح يلعب/.test(cards[0].textContent),
      `مباراة صديقتي أولاً بـ⭐ (ولو كانت أقدم من الثلاثين): ${JSON.stringify(codes)}`);
    r.ok(JSON.stringify(codes.slice(1)) === JSON.stringify(['CCCC2222', 'AAAA2222']), `ثم الأحدث (لا بعدد المشاهدين): ${JSON.stringify(codes)}`);
    r.ok(!codes.includes('GGGG2222') && H.fb.get('watch/GGGG2222') != null, 'جارية بلا نبض: مخفية ولا يُمحى مدخلها');
    r.ok(!codes.includes('EEEE2222') && H.fb.get('watch/EEEE2222') == null && H.fb.get('watch/Z29ZZZZZ') == null && H.fb.get('watch/Z00ZZZZZ') != null,
      'منتهية (من الثلاثين المقروءة): مخفية ويُمحى مدخلها — وما خارج الثلاثين لا يُقرأ أصلاً');
    const a = cards.find(c => c.dataset.code === 'AAAA2222');
    r.ok(a && /علي/.test(a.textContent) && /بشير/.test(a.textContent) && /4×4/.test(a.textContent) && /👁️ 3/.test(a.textContent) && /ثنائي/.test(a.textContent),
      `البطاقة: الأسماء والنوع والحجم والمشاهدون ("${a?.textContent}")`);
    r.ok(!shown('live-empty'), 'رسالة "لا مباريات" ظاهرة مع مباريات');
    a.click();
    await H.settle(100, 80);
    r.ok(H.fb.get('rooms/AAAA2222/spectators/me') != null && shown('board'), 'النقر على البطاقة: أشاهدها');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  // فارغة: "لا مباريات جارية الآن" (v40.3، قرارك 2026-12-26: بلا "ابدأ واحدة!" — نصّ لا يُنقر)
  // (مراجعة L2) مؤقّت التحديث (كل 20 ثانية) يُلتقط لننبّهه يدوياً
  const ticks = [], cleared = new Set();
  const H2 = await bootApp({ data: { 'users/me': { uid: 'me', name: 'أنا' } }, beforeMain: (h) => {
    const si = h.win.setInterval.bind(h.win), ci = h.win.clearInterval.bind(h.win);
    h.win.setInterval = (fn, ms, ...a) => { const id = si(fn, ms, ...a); if (ms === 20_000) ticks.push({ id, fn }); return id; };
    h.win.clearInterval = (id) => { cleared.add(id); return ci(id); };
  } });
  try {
    H2.doc.getElementById('online-screen').classList.remove('hidden');
    const t0 = ticks.length;
    H2.doc.getElementById('live-matches-btn').click();
    await H2.settle(100, 40);
    r.ok(!H2.doc.getElementById('live-empty').classList.contains('hidden') && H2.doc.querySelectorAll('#live-list .live-card').length === 0, 'بلا مباريات: "لا مباريات جارية الآن" لم تظهر');
    r.ok(H2.doc.getElementById('live-empty').textContent.trim() === 'لا مباريات جارية الآن', `(v40.3) النص وحده بلا "ابدأ واحدة!" ("${H2.doc.getElementById('live-empty').textContent.trim()}")`);
    // خرج من الشاشة بغير "رجوع" (تحدي اليوم يخفي شاشة الأونلاين مباشرة): التنبيه التالي يوقف التحديث، لا قراءة كل 20 ثانية بلا نهاية
    const tk = ticks[t0];
    H2.doc.getElementById('online-screen').classList.add('hidden');
    if (tk) { tk.fn(); await H2.settle(50, 10); }
    r.ok(!!tk && cleared.has(tk.id), `(L2) الشاشة لم تعد ظاهرة: التحديث كل 20 ثانية توقف (${tk ? (cleared.has(tk.id) ? 'توقف' : 'ما زال يعمل') : 'لا مؤقّت'})`);
    H2.doc.getElementById('online-screen').classList.remove('hidden');
    H2.doc.getElementById('live-back-btn').click(); await H2.settle(0, 10);
    r.ok(!H2.doc.getElementById('online-step-name').classList.contains('hidden'), 'رجوع: خطوة الاسم والكود');
    r.ok(H2.errors.length === 0, '(فارغة) أخطاء' + errText(H2));
  } catch (err) { r.ok(false, '(فارغة) خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H2.close();
  return r;
}

// ── 2ب (قرارك 2026-12-23): العدّاد "👁️ 3 · منهم 2 من صحابك" — وبنقرة أسماؤهم؛ وبلا أصدقاء "👁️ 1" كما كان ──
export async function spectatorFriendsCounter() {
  const r = checker('2ب: عدّاد المشاهدين "👁️ 3 · منهم 2 من صحابك" وبنقرة أسماؤهم (من قائمة المشاهدين وقائمة أصدقائي، بلا قواعد جديدة)');
  const T = Date.now();
  const data = {
    'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' }, f: { uid: 'f', name: 'فرح' }, k: { uid: 'k', name: 'كريم' } } },
    'users/b': { uid: 'b', name: 'باسل', friends: { me: { uid: 'me', name: 'أنا' } }, presence: { state: 'playing', lastSeen: T, by: 'p1:playing', c: 'K7Q4M3XP' } },
    'users/f': { uid: 'f', name: 'فرح' }, 'users/k': { uid: 'k', name: 'كريم' }, 'users/s': { uid: 's', name: 'غريب' }, 'users/x': { uid: 'x', name: 'خصم' },
    'rooms/K7Q4M3XP': { ...liveRoom(T, 'b', 'x'), spectators: { s: { name: 'غريب', at: T - 1000 } } },
  };
  const H = await bootApp({ data });
  try {
    $(H, 'friends-btn').click(); await H.settle(0, 10);
    cardOf(H, 'باسل')?.querySelector('.btn-watch')?.click();
    await H.settle(100, 80);
    const cnt = $(H, 'spectator-count'), lst = $(H, 'spectator-friends');
    r.ok(/👁️ 2/.test(cnt.textContent) && !/صحابك/.test(cnt.textContent), `أنا وغريب (لست صديق نفسي): "👁️ 2" بلا أصدقاء ("${cnt.textContent}")`);
    H.fb.set('rooms/K7Q4M3XP/spectators/f', { name: 'فرح', at: T });
    H.fb.set('rooms/K7Q4M3XP/spectators/k', { name: 'كريم', at: T });
    await H.settle(50, 20);
    r.ok(cnt.textContent === '👁️ 4 · منهم 2 من صحابك' && cnt.classList.contains('has-friends'), `"👁️ 4 · منهم 2 من صحابك" ("${cnt.textContent}")`);
    r.ok(lst.classList.contains('hidden'), 'الأسماء ظاهرة قبل النقر');
    cnt.click(); await H.settle(0, 5);
    r.ok(!lst.classList.contains('hidden') && /فرح/.test(lst.textContent) && /كريم/.test(lst.textContent) && !/غريب/.test(lst.textContent),
      `بنقرة: أسماء أصدقائي فقط ("${lst.textContent}")`);
    H.fb.set('rooms/K7Q4M3XP/spectators/k', null); await H.settle(50, 20);
    r.ok(cnt.textContent === '👁️ 3 · منهم 1 من صحابك' && /فرح/.test(lst.textContent) && !/كريم/.test(lst.textContent), `خرج كريم: العدّاد والأسماء يتحدّثان ("${cnt.textContent}" / "${lst.textContent}")`);
    cnt.click(); await H.settle(0, 5);
    r.ok(lst.classList.contains('hidden'), 'نقرة ثانية لا تخفي الأسماء');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

// ── 2ب (قرار 10-ج): المشاهد يحدّث الصفحة فيرجع يشاهد؛ مباراة انتهت في الأثناء: إشعار والقائمة؛ والخروج يمحو "أشاهد" ──
export async function spectatorResume() {
  const r = checker('2ب: المشاهد يحدّث الصفحة — يرجع يشاهد المباراة نفسها؛ انتهت في الأثناء: "انتهت المباراة التي كنت تشاهدها" والقائمة؛ والخروج لا يعيدها بعد التحديث');
  const T = Date.now();
  const data = {
    'users/me': { uid: 'me', name: 'أنا' }, 'users/b': { uid: 'b', name: 'باسل' }, 'users/x': { uid: 'x', name: 'خصم' },
    'rooms/K7Q4M3XP': liveRoom(T, 'b', 'x'),
    'rooms/M3Q4K7XP': liveRoom(T, 'b', 'x', { status: 'finished' }),
  };
  const shownIn = (H, id) => !!H.doc.getElementById(id) && !H.doc.getElementById(id).classList.contains('hidden');
  const key = (c, t = Date.now()) => JSON.stringify({ c, t });
  // v40.1 (فحصك 2026-12-24: "بتظهر صفحة تسجيل الدخول والصفحة الرئيسية بعدين برجع"): js/bootHint.js الحقيقي في <head> قبل أول رسم،
  // ثم غطاء "جاري الرجوع للمشاهدة" من لحظة فتح الصفحة — كرجوع اللاعب (3.6ب). نسجّل كل تغيّر: شاشة دخول أو قائمة ظاهرة بلا غطاء؟
  const BOOT_HINT = fs.readFileSync(path.join(PROJECT, 'js/bootHint.js'), 'utf8');
  const watchLook = (h) => {
    const w = { hinted: false, bare: [], leak: [], phases: [], text: '' };
    const D = h.doc, cls = c => D.documentElement.classList.contains(c);
    w.look = () => {
      const cv = D.getElementById('resume-cover');
      const ph = !cv ? 'none' : cv.classList.contains('jz-cover-out') ? 'out' : cv.classList.contains('jz-cover-see') ? 'see' : 'solid';
      if (w.phases[w.phases.length - 1] !== ph) {
        w.phases.push(ph);
        if (ph === 'out' && w.boardAtOut == null) w.boardAtOut = shownIn(h, 'board');
        if (ph === 'see' && w.boardAtSee == null) w.boardAtSee = shownIn(h, 'board');
      }
      if (cv && !w.text) w.text = cv.textContent;
      const hidden = (cv && ph !== 'out') || cls('jz-resuming');   // الغطاء، أو علامة <head> (CSS يخفيهما)
      for (const id of ['setup-screen', 'auth-screen']) {
        if (shownIn(h, id) && !hidden && !shownIn(h, 'board')) w.bare.push(id);
        // v40.2: الغطاء المعتم شفاف 6% — ما دام معتماً تبقى الشاشتان مخفيتين (html.jz-covering) فلا ظلال لهما خلفه
        if (ph === 'solid' && shownIn(h, id) && !cls('jz-covering') && !cls('jz-resuming')) w.leak.push(id);
      }
    };
    h.win.eval(BOOT_HINT);
    w.hinted = D.documentElement.classList.contains('jz-resuming');
    new h.win.MutationObserver(w.look).observe(D.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    return w;
  };
  let W1 = null;
  // القراءات بزمن رحلة (120ms) كالشبكة الحقيقية: بلا زمن تنتهي القراءات قبل أن يُرفع غطاء رُفع مبكراً فلا يُرى الفرق
  const H = await bootApp({ data, beforeMain: (h) => { h.fb.getDelay = () => 120; h.win.sessionStorage.setItem('jazam.watch', key('K7Q4M3XP')); W1 = watchLook(h); } });
  try {
    await H.settle(100, 80);
    W1.look();
    r.ok(H.fb.get('rooms/K7Q4M3XP/spectators/me') != null && shownIn(H, 'board') && /K7Q4M3XP/.test(H.win.sessionStorage.getItem('jazam.watch') || ''),
      `بعد التحديث: رجع يشاهد (خانته ${!!H.fb.get('rooms/K7Q4M3XP/spectators/me')}، اللوحة ${shownIn(H, 'board')})`);
    r.ok(W1.hinted, '(v40.1) bootHint.js: "كنت أشاهد" يخفي شاشتي الدخول والقائمة قبل أول رسم');
    r.ok(/جاري الرجوع للمشاهدة/.test(W1.text) && W1.phases.join('>') === 'solid>see>out>none' && W1.boardAtSee === true,
      `(v40.1/v40.2) غطاء "جاري الرجوع للمشاهدة" معتم من فتح الصفحة، ثم مغبّش فوق اللوحة، ثم يزول ("${W1.text}"، ${W1.phases.join('>')}، اللوحة تحت الغباش: ${W1.boardAtSee})`);
    r.ok(W1.leak.length === 0, `(v40.2) خلف الغطاء المعتم لا شاشة دخول ولا قائمة (${[...new Set(W1.leak)]})`);
    r.ok(!H.doc.documentElement.classList.contains('jz-covering'), '(v40.2) زال الغطاء: علامة إخفاء الشاشتين رُفعت معه');
    // jsdom لا يطبّق ملف CSS: القاعدة التي تخفي الشاشتين خلف المعتم موجودة في الملف
    const CSS = fs.readFileSync(path.join(PROJECT, 'css/style.css'), 'utf8');
    r.ok(/html\.jz-covering #auth-screen,\s*html\.jz-covering #setup-screen\s*\{\s*visibility:\s*hidden;?\s*\}/.test(CSS), '(v40.2) css/style.css: html.jz-covering يخفي شاشتي الدخول والقائمة');
    r.ok(W1.bare.length === 0, `(v40.1) لا شاشة دخول ولا قائمة ظاهرة قبل الرجوع للمشاهدة (${[...new Set(W1.bare)]})`);
    r.ok(W1.boardAtOut === true, `(v40.1) الغطاء يبدأ بالزوال واللوحة ظاهرة تحته — لا قبلها (اللوحة لحظتها: ${W1.boardAtOut})`);
    r.ok((H.fb.get('users/me/presence') || {}).state === 'watching', 'حضوره "يشاهد"');
    H.doc.getElementById('restart')?.click();
    await H.settle(50, 40);
    r.ok(H.win.sessionStorage.getItem('jazam.watch') == null, 'خرج من المشاهدة: بقي "أشاهد" فيعيدها التحديث');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (err) { r.ok(false, 'خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  const seen = [];
  let W2 = null;
  const H2 = await bootApp({ data, beforeMain: (h) => {
    h.win.sessionStorage.setItem('jazam.watch', key('M3Q4K7XP'));
    new h.win.MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => seen.push(n.textContent || '')))).observe(h.doc.body, { childList: true });
    W2 = watchLook(h);
  } });
  try {
    await H2.settle(100, 60);
    W2.look();
    const toast = seen.find(t => /انتهت المباراة التي كنت تشاهدها/.test(t));
    r.ok(!!toast && shownIn(H2, 'setup-screen') && !shownIn(H2, 'board') && H2.fb.get('rooms/M3Q4K7XP/spectators/me') == null,
      `انتهت في الأثناء: إشعار (${!!toast}) والقائمة (${shownIn(H2, 'setup-screen')}) ولا مشاهدة`);
    r.ok(/جاري الرجوع للمشاهدة/.test(W2.text) && W2.phases[W2.phases.length - 1] === 'none' && !H2.doc.documentElement.classList.contains('jz-resuming'),
      `(v40.1) الغطاء ظهر ثم زال مع القائمة والإشعار — لا يعلق (${W2.phases.join('>')})`);
    r.ok(!H2.doc.documentElement.classList.contains('jz-covering'), '(v40.2) تعذّر: علامة إخفاء الشاشتين رُفعت — القائمة تُرى فعلاً');
    r.ok(W2.phases.join('>') === 'solid>out>none' && W2.leak.length === 0, `(v40.2) تعذّر: يزول مباشرة بلا مرحلة غباش، ولا قائمة خلف المعتم قبل ذلك (${W2.phases.join('>')}، ${[...new Set(W2.leak)]})`);
    r.ok(H2.win.sessionStorage.getItem('jazam.watch') == null, 'المباراة المنتهية بقيت "أشاهد"');
    r.ok(H2.errors.length === 0, '(منتهية) أخطاء' + errText(H2));
  } catch (err) { r.ok(false, '(منتهية) خطأ: ' + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
  H2.close();
  // (مراجعة L3) "كنت أشاهد" قديم (أكثر من 3 ساعات) أو بالصيغة القديمة: لا يُعاد، ويُستهلك
  for (const [label, v] of [['قديم', key('K7Q4M3XP', Date.now() - 4 * 3600_000)], ['صيغة قديمة', 'K7Q4M3XP']]) {
    let W3 = null;
    const H3 = await bootApp({ data, beforeMain: (h) => { h.win.sessionStorage.setItem('jazam.watch', v); W3 = watchLook(h); } });
    try {
      await H3.settle(100, 40);
      W3.look();
      r.ok(H3.fb.get('rooms/K7Q4M3XP/spectators/me') == null && !shownIn(H3, 'board') && H3.win.sessionStorage.getItem('jazam.watch') == null,
        `(${label}) لا رجوع للمشاهدة، ويُستهلك`);
      r.ok(!W3.hinted && !W3.text, `(${label}) (v40.1) لا علامة <head> ولا غطاء — القائمة كالعادة (${W3.hinted}، "${W3.text}")`);
      r.ok(H3.errors.length === 0, `(${label}) أخطاء` + errText(H3));
    } catch (err) { r.ok(false, `(${label}) خطأ: ` + String(err.stack || err).split('\n').slice(0, 3).join(' | ')); }
    H3.close();
  }
  return r;
}

// ── v41.0 (3.7 — "كل شي تسجله بشرح قواعد اللعبة داخل اللعبة"): دليل اللعبة بتبويب القواعد، ودليل الخبرة — والأرقام فيهما هي
// أرقام الكود نفسه (يُقارن المعروض بما تحسبه calcXP وثوابت المؤقّت والحضور)، والتحذير لا يحجب اللوحة ──
export async function guideRules37() {
  const r = checker('v41.0: شرح القواعد داخل اللعبة — دليل اللعبة (القواعد والأدوات) ودليل الخبرة بأرقام الكود نفسها');
  const H = await bootApp({ data: { 'users/me': { uid: 'me', name: 'أنا', xp: 120 } } });
  try {
    const X = await H.import('js/xp.js'), T = await H.import('js/ui/turnTimer.js'), P = await H.import('js/core/presenceRules.js');
    const shown = id => { const e = $(H, id); return !!e && !e.classList.contains('hidden'); };
    $(H, 'xp-info-btn').click(); await H.settle(0, 5);
    r.ok(shown('xp-guide-modal'), 'زر ❓ جنب الخبرة: دليل الخبرة لم يظهر');
    // كل صف في دليل الخبرة = ما تعطيه اللعبة فعلاً
    const sections = {}; let cur = '';
    H.doc.querySelectorAll('#xp-guide-content .xpg-section').forEach(sec => { cur = sec.querySelector('.xpg-title').textContent.trim(); sections[cur] = Object.fromEntries([...sec.querySelectorAll('.xpg-row')].map(e => [e.children[0].textContent.trim(), parseInt(e.children[1].textContent.replace('+', ''), 10)])); });
    const key = t => Object.keys(sections).find(k => k.includes(t)) || '';
    const q = o => X.calcXP({ gridSize: 4, players: 2, rank: 1, ...o });
    const win = sections[key('فوز')] || {}, multi = sections[key('جماعي أونلاين')] || {}, draw = sections[Object.keys(sections).find(k => /تعادل$/.test(k))] || {}, grid = sections[key('حجم اللوحة')] || {}, none = sections[key('بلا خبرة')] || {};
    r.ok(win['🤖 AI سهل'] === q({ mode: 'ai', result: 'win', aiDifficulty: 'easy' }) && win['🤖 AI متوسط'] === q({ mode: 'ai', result: 'win', aiDifficulty: 'medium' })
      && win['🤖 AI صعب'] === q({ mode: 'ai', result: 'win', aiDifficulty: 'nightmare' }) && win['🌐 أونلاين (لاعبان)'] === q({ mode: 'online', result: 'win' }) && Object.keys(win).length === 4, `الفوز لا يطابق اللعبة: ${JSON.stringify(win)}`);
    r.ok(multi['🥇 الأول'] === q({ mode: 'online', players: 4, result: 'win' }) && multi['🥈 الثاني'] === q({ mode: 'online', players: 4, result: 'loss', rank: 2 })
      && multi['🥉 الثالث'] === q({ mode: 'online', players: 4, result: 'loss', rank: 3 }) && multi['الأخير'] === q({ mode: 'online', players: 4, result: 'loss', rank: 4, last: true })
      && multi['🤝 تعادل على المركز الأول'] === q({ mode: 'online', players: 4, result: 'draw' }) && multi['🥈 الثاني'] === 20, `الجماعي لا يطابق اللعبة: ${JSON.stringify(multi)}`);
    r.ok(draw['🤖 AI سهل'] === q({ mode: 'ai', result: 'draw', aiDifficulty: 'easy' }) && draw['🌐 أونلاين (لاعبان)'] === q({ mode: 'online', result: 'draw' }), `التعادل لا يطابق اللعبة: ${JSON.stringify(draw)}`);
    r.ok(Object.entries(grid).every(([k, v]) => { const n = parseInt(k, 10); return n >= 3 && n <= 6 && v === q({ mode: 'online', result: 'win', gridSize: n }) - q({ mode: 'online', result: 'win' }); }) && Object.keys(grid).length === 2, `أحجام اللوحة لا تطابق اللعبة (أو حجم غير موجود): ${JSON.stringify(grid)}`);
    r.ok(none['🏠 مباراة محلية على جهاز واحد'] === 0 && q({ mode: 'local', result: 'win' }) === 0, `المحلي: ${JSON.stringify(none)}`);
    const daily = sections[key('تحدي اليوم')] || {};
    r.ok(daily['فوز التحدي'] === X.XP_RULES.daily.win && daily['تعادل التحدي'] === X.XP_RULES.daily.draw && daily['خسارة التحدي'] === 5 && daily['خرجت منه'] === 0, `تحدي اليوم: ${JSON.stringify(daily)}`);
    r.ok(/بقدر ما لُعب من اللوحة/.test($(H, 'xp-guide-content').textContent), 'دليل الخبرة لا يشرح المباراة التي لم تكتمل');
    // منه إلى القواعد
    $(H, 'xpg-rules-btn').click(); await H.settle(20, 5);
    r.ok(!shown('xp-guide-modal') && shown('guide-overlay') && shown('guide-rules') && !shown('guide-tools'), '"كل قواعد المباراة" لم يفتح تبويب القواعد');
    const txt = $(H, 'guide-rules')?.textContent.replace(/\s+/g, ' ') || '';
    const mm = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    r.ok(Object.entries(T.TIME_BANKS).every(([n, s]) => txt.includes(`${n}×${n}: ${mm(s)}`)), `أوقات اللوحات: ${txt.slice(0, 300)}`);
    r.ok(T.IDLE_SECONDS === 60 && T.IDLE_WARN_SECONDS === 30 && txt.includes('آخر 60 ثانية يُعامَل كالمنسحب') && txt.includes('تحذير قبل 30 ثانية'), 'قاعدة الوقوف بلا لعب غير مشروحة بأرقامها');
    r.ok(txt.includes(`${P.GRACE_MS / 1000} ثانية للعودة`) && txt.includes(`${P.BUDGET_MS / 1000} ثانية`), 'مهلة العودة غير مشروحة بأرقامها');
    for (const [what, re] of [['الفوز', /حين تكتمل اللوحة يفوز صاحب النقاط الأكثر/], ['الانسحاب', /الخروج من مباراة أونلاين جارية، أو من تحدي اليوم، خسارة\. ومن أي مباراة تخرج منها تضيع الجواهر/], ['تحدي اليوم', /محاولة واحدة في اليوم، بلا مؤقّت.*فوز 20، تعادل 10، خسارة 5/], ['الانقطاع', /تضيع جواهر المباراة كالانسحاب/], ['الخبرة بقدر ما لُعب', /خبرة بقدر ما لُعب منها/], ['الجماعي', /الأول 30، الثاني 20، الثالث 10، والأخير 0/], ['المحلي', /بلا خبرة/]])
      r.ok(re.test(txt), `القواعد لا تشرح: ${what}`);
    // التبويبان
    $(H, 'guide-tab-tools').click(); await H.settle(0, 2);
    r.ok(shown('guide-tools') && !shown('guide-rules') && H.doc.querySelectorAll('#guide-tools .guide-card').length === 4 && $(H, 'guide-tab-tools').getAttribute('aria-selected') === 'true', 'تبويب الأدوات (4 بطاقات)');
    const GU = await H.import('js/ui/guideUI.js'); GU.openGuide(); r.ok(shown('guide-tools'), 'زر ؟ جنب المخزون يفتح الأدوات كما كان');
    // التحذير: فوق الشاشة ولا يمنع النقر على اللوحة (jsdom لا يطبّق ملف CSS)
    const CSS = fs.readFileSync(path.join(PROJECT, 'css/style.css'), 'utf8');
    r.ok(/#idle-warn\s*\{[^}]*position:\s*fixed;[^}]*pointer-events:\s*none;/.test(CSS), 'تنسيق تحذير الوقوف (#idle-warn) غير موجود أو يحجب النقر');
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}

export const APP_ALL = [guideRules37, friendPresenceAcrossRerender, logoutFreshPage, accountChangesSamePage, guestUpgrade, registrationName,
  repeatedSameAccountEvent, namesAndPhotosInDomUIs, friendsUnderRules, localStatsKeys, presenceSelfHeal, uiNotes115, privacyProfileSplit,
  chatUnderRules, friendRequestsC2, numbersC4, shapeC5, spectateErrorScreen, pausedClockFrozen, provisionalRecord, resumeAndSessionLost, resumeAudio, friendWatch, inviteWhileWatchingUI, watchThenAcceptRace, outgoingInviteThenWatch, spectatorResultWindow, spectatorNaturalNoBoard, spectatePanelNoStale, liveMatchesScreen, spectatorFriendsCounter, spectatorResume];

// ── 3.3ج-5أ: الشكل في كل مكان — ما يكتبه الكود يمرّ فوق القواعد الجديدة (ملف اللاعب بحقوله وحدودها)، وما ضُمّ للدفعة:
// أدوات تحدي اليوم من بذرة اليوم (1.17)، وتحدٍّ خرج منه اللاعب لا يأخذ نتيجة مباراة أخرى، وطلب صداقة ضاع ردّه ──
export async function shapeC5() {
  const r = checker('3.3ج-5أ: ملف اللاعب بحدوده (اسم/صورة أطول من الحدّ)، وتحدي اليوم بلوحة واحدة للجميع ولا يأخذ نتيجة مباراة أخرى، وطلب صداقة قائم ليس فشلاً');
  const DAY = 86_400_000;
  const sleep = ms => new Promise(res => setTimeout(res, ms));
  // (أ) اسم حساب أطول من الحدّ (وفيه رموز من خانتين عند الحدّ) ورابط صورة أطول من الحدّ: الملف يُنشأ — الاسم مقصوص بلا رمز
  // مشطور، والصورة فارغة (كان إنشاء الملف كله يُرفض: لا ملف = لا لعب)
  {
    const longName = 'س'.repeat(127) + '😀😀😀' + 'ذيل'.repeat(40);   // الحدّ (128) يقع في منتصف رمز من خانتين
    const U = { uid: 'me', displayName: longName, email: 'x@example.com', photoURL: 'https://lh3.googleusercontent.com/' + 'a'.repeat(1100), isAnonymous: false, providerData: [] };
    const H = await bootApp({ user: U });
    try {
      await H.settle(0, 20);
      const me = H.fb.get('users/me') || {}, pub = H.fb.get('profiles/me') || {};
      const whole = (t) => typeof t === 'string' && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t);
      r.ok(me.uid === 'me' && typeof me.joinedAt === 'number' && !!me.stats, `(أ) الملف لم يُنشأ باسم طويل: [${Object.keys(me).sort().join(', ')}]`);
      r.ok(typeof me.name === 'string' && me.name.length <= 128 && me.name.length >= 126 && longName.startsWith(me.name) && whole(me.name) && me.photo === '',
        `(أ) الاسم/الصورة في الملف الخاص: طول ${me.name && me.name.length}، سليم ${whole(me.name)}، الصورة ${JSON.stringify(String(me.photo).slice(0, 30))}`);
      r.ok(pub.name === me.name && pub.photo === '', `(أ) الملف العام: طول الاسم ${pub.name && pub.name.length}، الصورة ${JSON.stringify(String(pub.photo).slice(0, 30))}`);
      r.ok(H.errors.length === 0, '(أ) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(أ) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (أ٢) ملف قديم باسم أطول من الحدّ (كُتب قبل القواعد) وبلا ملف عام: الدخول يكتب الملف العام باسم مقصوص (كان يُرفض كله)
  {
    const H = await bootApp({ autoProfiles: false, data: { 'users/me': { uid: 'me', name: 'ق'.repeat(300), joinedAt: 5, stats: { ai: { wins: 0, losses: 0 } } } } });
    try {
      await H.settle(0, 20);
      const pub = H.fb.get('profiles/me') || {};
      r.ok(typeof pub.name === 'string' && pub.name === 'ق'.repeat(128), `(أ٢) الملف العام لصاحب اسم قديم طويل: ${JSON.stringify(pub).slice(0, 80)}`);
    } catch (e) { r.ok(false, '(أ٢) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ب) 1.17: تحدي اليوم كما يبدؤه اللاعب (اللوحة الحقيقية ببديل PIXI) — توزيع الأدوات واحد لصفحتين في اليوم نفسه، ويختلف
  // بين الأيام، والمباراة العادية بعده عشوائية كما كانت
  const dailyMap = async (skew) => {
    const H = await bootApp({ serverSkew: skew, data: { 'users/me': { uid: 'me', name: 'أنا' } } });
    H.win.PIXI = pixiStub();
    $(H, 'daily-btn').click(); await H.settle(0, 10);
    $(H, 'daily-start-btn').click(); await H.settle(0, 20);
    const SS = await H.import('js/core/specialSquares.js');
    const DC = await H.import('js/dailyChallenge.js');
    // يوم التحدي لحظة بدئه (فحصٌ يعبر منتصف الليل بتوقيت غرينتش يقرأ يوم التحدي لا اليوم التالي — فشل مرة بتوقيته)
    return { H, SS, DC, day: DC.todayStr(), map: JSON.stringify(SS.getElementMap()), shown: !$(H, 'board').classList.contains('hidden') };
  };
  {
    let A = null, B = null;
    try {
      A = await dailyMap(0); B = await dailyMap(0);
      r.ok(A.shown && A.map !== '{}' && A.map === B.map, `(ب) لوحة تحدي اليوم ليست واحدة لصفحتين: ${A.map} ≠ ${B.map} (ظاهرة ${A.shown})`);
      B.H.close(); B = null;
      // يوم آخر بحجم لوحة اليوم نفسه (فالاختلاف من البذرة لا من الحجم): توزيعه غير توزيع اليوم
      const dayAt = (k) => new Date(Date.parse(A.DC.todayStr() + 'T12:00:00Z') + k * DAY).toISOString().slice(0, 10);
      const g0 = A.DC.getDailyConfig(A.DC.todayStr()).gridSize;
      // (3.3هـ، 2026-12-01) كانت 40 يوماً: يوم 2026-11-30 (لوحة 4) لا يليه يوم بالحجم نفسه قبل 63 يوماً — فشل الفحص بتاريخه لا بخلل
      let k = 1; while (k < 400 && A.DC.getDailyConfig(dayAt(k)).gridSize !== g0) k++;
      const O = await dailyMap(k * DAY);
      r.ok(O.DC.todayStr() === dayAt(k) && O.DC.getDailyConfig(dayAt(k)).gridSize === g0 && O.map !== '{}' && O.map !== A.map,
        `(ب) لوحة يوم آخر بالحجم نفسه (${dayAt(k)}) كلوحة اليوم: ${O.map} / ${A.map}`);
      O.H.close();
      // (ج) خرج من التحدي قبل نهايته ثم لعب مباراة محلية وربحها 9–0: ليست نتيجة تحدي اليوم (كانت تُحفظ كفوز في متصدري اليوم).
      // دفعة الثغرات: والخروج نفسه خسارة بنقاطه لحظة الخروج (0–0 هنا) — المباراة المحلية بعده لا تغيّرها
      const { H, SS, DC } = A;
      const DUI = await H.import('js/ui/dailyChallengeUI.js');
      r.ok(DUI.isDailyActive() === true, '(ج) التحدي لم يبدأ (الفحص لا يختبر شيئاً)');
      $(H, 'restart').click(); await H.settle(0, 20);
      const local = [...H.doc.querySelectorAll('#mode-cards .mode-card')].find(c => /محلي|لاعبان|صديق/.test(c.textContent) && !c.textContent.includes('الكمبيوتر') && !/أونلاين/.test(c.textContent));
      (local || [...H.doc.querySelectorAll('#mode-cards .mode-card')][0])?.click(); $(H, 'start-game').click(); await H.settle(0, 20);
      const m1 = JSON.stringify(SS.getElementMap());
      r.ok(DUI.isDailyActive() === false, '(ج) مباراة عادية بدأت وعلامة تحدي اليوم ما زالت قائمة');
      const realNow = H.win.Date.now.bind(H.win.Date); H.win.Date.now = () => realNow() + 30_000;   // المباراة دامت نصف دقيقة
      const G = await H.import('js/ui/gameEnd.js');
      await G.endGame({ aiMode: 'human', online: false, rows: 4, cols: 4, players: 2, multiPlayers: null,
        localPlayerNames: { 1: 'أنا', 2: 'سيمو' }, colors: ['#f00', '#00f'] }, { 1: 9, 2: 0 });
      await H.settle(0, 20);
      const day = A.day;
      const dv = H.fb.get(`dailyChallenges/${day}/results/me`);
      r.ok(dv?.result === 'loss' && dv.myScore === 0 && dv.oppScore === 0 && Object.keys(H.fb.get('users/me/matchHistory') || {}).length === 1,
        `(ج) الخروج من التحدي ليس خسارة بنقاطه، أو المباراة المحلية بعده صارت نتيجته: ${JSON.stringify(dv)}`);
      // والمباراة العادية عشوائية: ثلاث لوحات متتالية ليست كلها لوحة التحدي
      const maps = [m1];
      for (let i = 0; i < 2; i++) { SS.generateSpecialSquares({ rows: 6, cols: 6 }); maps.push(JSON.stringify(SS.getElementMap())); }
      r.ok(new Set(maps.slice(1)).size === 2 || maps[1] !== maps[2], `(ج) المباراة العادية ليست عشوائية: ${maps.join(' | ').slice(0, 200)}`);
      // (مراجعة) بذرة سُلّحت ولم تُستهلك (اللوحة فشلت قبل توزيع الأدوات) يُزيلها إلغاء التحدي — لا تتسرّب لمباراة عادية
      SS.seedNextElements(12345); SS.generateSpecialSquares({ rows: 6, cols: 6 }); const seeded = JSON.stringify(SS.getElementMap());
      SS.seedNextElements(12345); DUI.cancelDailyChallenge();
      const after = []; for (let i = 0; i < 3; i++) { SS.generateSpecialSquares({ rows: 6, cols: 6 }); after.push(JSON.stringify(SS.getElementMap())); }
      r.ok(after[0] !== seeded, '(ج) بذرة التحدي بقيت بعد إلغائه فأخذت المباراة العادية لوحة التحدي');
      // والبذرة لمرة واحدة: لوحتان بعد تسليح واحد — الأولى لوحة البذرة والثانية عشوائية
      SS.seedNextElements(12345); SS.generateSpecialSquares({ rows: 6, cols: 6 }); const once = JSON.stringify(SS.getElementMap());
      const next = []; for (let i = 0; i < 3; i++) { SS.generateSpecialSquares({ rows: 6, cols: 6 }); next.push(JSON.stringify(SS.getElementMap())); }
      r.ok(once === seeded && next.some(m => m !== seeded), '(ج) البذرة لم تُستهلك بأول لوحة (اللوحات التالية لوحة التحدي)');
      r.ok(H.errors.length === 0, '(ب/ج) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ب/ج) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    try { A && A.H.close(); } catch {} try { B && B.H.close(); } catch {}
  }
  // (هـ) مراجعة ج-5أ: تحدي اليوم انتهى والتسجيل ينتظر الشبكة، واللاعب خرج وبدأ مباراة أخرى (يلغي التحدي المتروك) —
  // نتيجة التحدي المنتهي تُحفظ بخبرتها (رمز التحدي أُخذ لحظة النهاية)، لا تسقط
  {
    let D = null;
    try {
      D = await dailyMap(0);
      const { H, DC } = D;
      const DUI = await H.import('js/ui/dailyChallengeUI.js');
      const G = await H.import('js/ui/gameEnd.js');
      const day = DC.todayStr(), cfgD = DC.getDailyConfig(day), sq = DC.boardSquares(cfgD.gridSize);
      const xp0 = H.fb.get('users/me/xp') || 0;
      const realNow = H.win.Date.now.bind(H.win.Date); H.win.Date.now = () => realNow() + 40_000;
      const p = G.endGame({ aiMode: 'ai', online: false, rows: cfgD.gridSize, cols: cfgD.gridSize, players: 2, multiPlayers: null, aiDifficulty: cfgD.difficulty,
        localPlayerNames: { 1: 'أنا', 2: 'الكمبيوتر' }, colors: ['#f00', '#00f'] }, { 1: sq, 2: 0 });
      DUI.cancelDailyChallenge();          // كما يفعل launchGame لمباراة جديدة والتسجيل ما زال جارياً
      await p; await H.settle(0, 20);
      const v = H.fb.get(`dailyChallenges/${day}/results/me`);
      r.ok(v?.result === 'win' && v.myScore === sq && (H.fb.get('users/me/xp') || 0) > xp0,
        `(هـ) نتيجة تحدٍّ منتهٍ ضاعت لأن مباراة جديدة بدأت أثناء تسجيلها: ${JSON.stringify(v)}، الخبرة ${xp0} → ${H.fb.get('users/me/xp')}`);
      r.ok(H.errors.length === 0, '(هـ) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(هـ) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    try { D && D.H.close(); } catch {}
  }
  // (د) طلب صداقة قائم (أُرسل للتوّ): إعادة إرساله ترفضها القواعد (لا طلب فوق طلب أحدث من 10 دقائق) — وهو ليس فشلاً: الطلب
  // في صندوقه (ردّ ضاع مع انقطاع فأُعيد الإرسال). ولمن لا ملف له: فشل حقيقي يُرمى
  {
    const H = await bootApp({ data: { 'users/me': { uid: 'me', name: 'أنا' }, 'users/b': { uid: 'b', name: 'باسل' }, 'users/c': { uid: 'c', name: 'كريم' } } });
    try {
      const F = await H.import('js/friends.js');
      // (مراجعة) اسمي الخاص القديم أطول من الحدّ (كُتب قبل القواعد): الطلب يُرسل باسم مقصوص (كان يُرفض كل مرة)
      H.fb.set('users/me/name', 'ق'.repeat(300));
      let e3 = null; try { await F.sendFriendRequest('c'); } catch (e) { e3 = e; } await H.settle(0, 10);
      r.ok(!e3 && H.fb.get('users/c/friendRequests/me/name') === 'ق'.repeat(128), `(د) طلب باسم قديم طويل: ${e3 && (e3.code || e3.message)} / ${String(H.fb.get('users/c/friendRequests/me/name')).length}`);
      H.fb.set('users/me/name', 'أنا');
      await F.sendFriendRequest('b'); await H.settle(0, 10);
      const at = H.fb.get('users/b/friendRequests/me/sentAt');
      const d0 = H.fb.denied.length;
      let err = null; try { await F.sendFriendRequest('b'); } catch (e) { err = e; } await H.settle(0, 10);
      r.ok(H.fb.denied.length === d0 + 1, `(د) الإعادة لم ترفضها القواعد (الفحص لا يختبر شيئاً): ${H.fb.denied.length - d0}`);
      r.ok(!err && H.fb.get('users/b/friendRequests/me/sentAt') === at, `(د) طلب قائم عُدّ فشلاً: ${err && (err.code || err.message)}`);
      let err2 = null; try { await F.sendFriendRequest('nobody'); } catch (e) { err2 = e; }
      r.ok(!!err2 && err2.code !== 'cooldown', `(د) طلب لمن لا ملف له لم يُرمَ فشله: ${err2 && (err2.code || err2.message)}`);
      r.ok(H.errors.length === 0, '(د) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(د) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  return r;
}

// ── 3.3ج-4: حدود الأرقام كما يكتبها الكود فوق القواعد — الخبرة بمعاملة (صفحتان معاً لا تضيع خبرة إحداهما)، والعامة
// تطابق الخاصة (وتُصحَّح عند الدخول)، والجواهر، وتحدي اليوم (يوم الخادم، نتيجة واحدة، والمتصدرون يتجاهلون ما لا يطابق) ──
export async function numbersC4() {
  const r = checker('3.3ج-4: حدود الأرقام فوق القواعد — الخبرة بمعاملة والعامة تطابقها، والجواهر، وتحدي اليوم بيوم الخادم ونتيجة واحدة');
  const DAY = 86_400_000;
  // (أ) الخبرة: ملف عام منفوخ (رقم مزوّر قديم) يُصحَّح عند الدخول؛ ومكسبان معاً من صفحتين يُضافان كلاهما
  {
    const H = await bootApp({ autoProfiles: false, data: { 'users/me': { uid: 'me', name: 'أنا', xp: 500 }, 'profiles/me': { name: 'أنا', photo: '', xp: 99999 } } });
    try {
      await H.settle(0, 10);
      r.ok(H.fb.get('profiles/me/xp') === 500 && H.fb.get('profiles/me/name') === 'أنا', `(أ) الخبرة العامة المنفوخة لم تُصحَّح عند الدخول (${H.fb.get('profiles/me/xp')})`);
      const X = await H.import('js/xp.js');
      const [a, b] = await Promise.all([X.addXP(50), X.addXP(70)]); await H.settle(0, 10);
      r.ok(H.fb.get('users/me/xp') === 620 && H.fb.get('profiles/me/xp') === 620 && a && b, `(أ) مكسبان معاً: ${H.fb.get('users/me/xp')} / ${H.fb.get('profiles/me/xp')} (المطلوب 620 في المكانين)`);
      const big = await X.addXP(5000); await H.settle(0, 10);
      r.ok(big?.gained === 100 && H.fb.get('users/me/xp') === 720, `(أ) مكسب فوق الحدّ: ${JSON.stringify(big && big.gained)} → ${H.fb.get('users/me/xp')}`);
      // السلسلة: فوزان معاً يُحسبان كلاهما (القواعد لا تقبل إلا +1 أو صفراً)، والخسارة تصفّرها
      const AC = await H.import('js/achievements.js');
      const [s1, s2] = await Promise.all([AC.updateStreak('win'), AC.updateStreak('win')]); await H.settle(0, 10);
      const sAfter = H.fb.get('users/me/stats/currentStreak');
      const s3 = await AC.updateStreak('loss'); await H.settle(0, 10);
      r.ok(sAfter === 2 && [s1, s2].sort().join() === '1,2' && s3 === 0 && H.fb.get('users/me/stats/currentStreak') === 0,
        `(أ) السلسلة: فوزان معاً → ${sAfter} (${s1},${s2})، ثم خسارة → ${H.fb.get('users/me/stats/currentStreak')}`);
      r.ok(H.errors.length === 0, '(أ) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(أ) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (أ٢) سجل المباراة تفرض القواعد شكله وحدوده — رفضه (هنا: قواعد ترفض كل سجل) لا يُسقط الإحصائيات والإنجازات والخبرة بعده
  {
    const rules = JSON.parse(JSON.stringify(RULES));
    rules.rules.users.$uid.matchHistory['.validate'] = 'false';
    const H = await bootApp({ rules, data: { 'users/me': { uid: 'me', name: 'أنا', xp: 40 } } });
    try {
      const G = await H.import('js/ui/gameEnd.js');
      G.resetMatchTimer();
      await G.endGame({ aiMode: 'ai', aiDifficulty: 'easy', online: false, rows: 3, cols: 3, players: 2, multiPlayers: null,
        colors: ['#f00', '#00f'] }, { 1: 3, 2: 1 });   // (ضد الكمبيوتر: المحلي بلا خبرة منذ v41.0)
      await H.settle(0, 20);
      const st = H.fb.get('users/me/stats/ai/history');
      r.ok(H.fb.get('users/me/matchHistory') == null && Object.keys(st || {}).length === 1 && H.fb.get('users/me/xp') > 40 && H.fb.get('users/me/achievements/first_win'),
        `(أ٢) سجل مرفوض: السجل ${JSON.stringify(H.fb.get('users/me/matchHistory'))}، الإحصائيات ${Object.keys(st || {}).length}، الخبرة ${H.fb.get('users/me/xp')}، أول فوز ${!!H.fb.get('users/me/achievements/first_win')}`);
      r.ok(H.errors.length === 0, '(أ٢) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(أ٢) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (أ٣) معاملة الخبرة فشلت (انقطاع أثناءها يلغيها؛ هنا: قواعد ترفض كل خبرة) — نافذة النهاية تظهر بمربع "أنت vs" والإحصائيات
  // والسجل محفوظان (كانت النافذة كلها تسقط: endGame ينتظر التسجيل قبل العرض)
  {
    const rules = JSON.parse(JSON.stringify(RULES));
    rules.rules.users.$uid.xp['.validate'] = 'false';
    const H = await bootApp({ rules, data: { 'users/me': { uid: 'me', name: 'أنا', xp: 40 } } });
    try {
      const G = await H.import('js/ui/gameEnd.js');
      G.resetMatchTimer();
      await G.endGame({ aiMode: 'ai', aiDifficulty: 'easy', online: false, rows: 3, cols: 3, players: 2, multiPlayers: null,
        colors: ['#f00', '#00f'] }, { 1: 3, 2: 1 });   // (ضد الكمبيوتر: المحلي بلا خبرة منذ v41.0)
      await H.settle(0, 20);
      const shown = !$(H, 'winner-screen').classList.contains('hidden'), h2h = !$(H, 'head-to-head').classList.contains('hidden');
      r.ok(shown && h2h && H.fb.get('users/me/xp') === 40 && Object.keys(H.fb.get('users/me/matchHistory') || {}).length === 1,
        `(أ٣) خبرة مرفوضة: النافذة ${shown}، "أنت vs" ${h2h}، الخبرة ${H.fb.get('users/me/xp')}، السجل ${Object.keys(H.fb.get('users/me/matchHistory') || {}).length}`);
      r.ok(H.errors.length === 0, '(أ٣) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(أ٣) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ب) الجواهر: مكسب مباراة وصرف أداة كما يكتبهما الكود
  {
    const H = await bootApp({ data: { 'users/me': { uid: 'me', name: 'أنا', coins: 20 } } });
    try {
      const W = await H.import('js/core/wallet.js');
      W.resetMatchCoins(); W.addMatchCoins(9);
      const got = await W.commitMatchCoins(); await H.settle(0, 10);
      const spent = await W.spendCoins(8); await H.settle(0, 10);
      r.ok(got.earned === 9 && spent === true && H.fb.get('users/me/coins') === 21, `(ب) الجواهر: مكسب ${got.earned}، صرف ${spent}، الرصيد ${H.fb.get('users/me/coins')} (المطلوب 21)`);
      // مكسب فوق حدّ القواعد (غرفة بلوحة أكبر من المعتاد): يُثبَّت 100 لا يُرفض كله
      W.resetMatchCoins(); W.addMatchCoins(150);
      const big = await W.commitMatchCoins(); await H.settle(0, 10);
      r.ok(big.earned === 100 && H.fb.get('users/me/coins') === 121, `(ب) مكسب فوق الحدّ: ${big.earned} → ${H.fb.get('users/me/coins')} (المطلوب 100 → 121)`);
      r.ok(H.errors.length === 0, '(ب) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ب) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ج) تحدي اليوم: اليوم من ساعة الخادم (الجهاز متأخر يومين)، نتيجة واحدة، والمتصدرون لا يعرضون ما لا يطابق يومه ولوحته
  {
    const H = await bootApp({ serverSkew: 2 * DAY, data: { 'users/me': { uid: 'me', name: 'أنا' }, 'users/o': { uid: 'o', name: 'عمر' } } });
    try {
      await H.settle(0, 10);
      const DC = await H.import('js/dailyChallenge.js');
      const serverDay = new H.win.Date(H.win.Date.now() + 2 * DAY).toISOString().slice(0, 10);
      r.ok(DC.todayStr() === serverDay, `(ج) "اليوم" من ساعة الجهاز (${DC.todayStr()}) لا الخادم (${serverDay})`);
      const sq = DC.boardSquares(DC.getDailyConfig(serverDay).gridSize);
      await DC.saveDailyResult('win', sq, 0, 60, 'أنا'); await H.settle(0, 10);
      const first = H.fb.get(`dailyChallenges/${serverDay}/results/me`);
      let second = null; try { await DC.saveDailyResult('loss', 0, sq, 30, 'أنا'); } catch (e) { second = e; } await H.settle(0, 10);
      r.ok(first?.result === 'win' && second && H.fb.get(`dailyChallenges/${serverDay}/results/me/result`) === 'win', `(ج) نتيجة ثانية لليوم كُتبت فوق الأولى (${H.fb.get(`dailyChallenges/${serverDay}/results/me/result`)})`);
      // نتائج أخرى في قائمة اليوم: فوز وقته أمس (كُتب ليوم آخر)، وفوز بلوحة غير لوحة اليوم — لا يظهران
      const start = Date.parse(serverDay + 'T00:00:00Z');
      H.fb.set(`dailyChallenges/${serverDay}/results/o`, { result: 'win', myScore: sq, oppScore: 0, duration: 50, name: 'عمر', ts: start - 3 * 3600_000 });
      // لوحة غير لوحة اليوم — ولا لوحة المولّد القديم في أيام الانتقال (كانت 16 أو 25 ثابتة فتصادف القديمة أيام الانتقال)
      const otherSq = [9, 16, 25, 36].find(q => q !== sq && !DC.isValidDailyWin({ result: 'win', myScore: q, oppScore: 0, ts: start + 3600_000 }, serverDay));
      H.fb.set(`dailyChallenges/${serverDay}/results/x`, { result: 'win', myScore: otherSq, oppScore: 0, duration: 50, name: 'إكس', ts: start + 3600_000 });
      const lb = await DC.getDailyLeaderboard();
      r.ok(lb.length === 1 && lb[0].uid === 'me', `(ج) المتصدرون: ${JSON.stringify(lb.map(e => e.uid))} (المطلوب نتيجتي وحدها)`);
      // حدود الفلتر: ربع ساعة قبل اليوم وبعده، ولوحة اليوم كاملة، وفوز حقيقي
      const W = (o) => DC.isValidDailyWin({ result: 'win', myScore: sq, oppScore: 0, ts: start + 3600_000, ...o }, serverDay);
      const G = 15 * 60_000;
      const edges = [W({}), W({ ts: start - G }), W({ ts: start + DAY + G }), !W({ ts: start - G - 1 }), !W({ ts: start + DAY + G + 1 }),
        !W({ myScore: sq - 1 }), !W({ myScore: 0, oppScore: sq }), !W({ result: 'draw' }), !W({ ts: '1' }), !DC.isValidDailyWin(null, serverDay)];
      r.ok(edges.every(Boolean), `(ج) حدود فلتر المتصدرين: ${edges.map(b => b ? '✓' : '✗').join('')}`);
      r.ok(H.errors.length === 0, '(ج) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ج) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (د) واجهة التحدي كما يلعبه اللاعب (بلا لوحة — onGameStart بديل): نتيجة تُحفظ وخبرتها، ونتيجة سبقتها صفحة أخرى لا
  // تُحتسب (تنبيه، بلا خبرة)، وحفظ يُرفض لسبب آخر لا خبرة له، وتحدٍّ بدأ قبل منتصف الليل يُكتب ليومه لا لليوم التالي
  {
    const H = boot({ firebase: true, polyfills: true, rules: RULES });
    H.fb.serverSkew = -DAY;                     // ساعة الجهاز تسبق الخادم بيوم
    H.fb.set('users/me', { uid: 'me', name: 'أنا', xp: 300 });
    H.fb.set('profiles/me', { name: 'أنا', photo: '', xp: 300 });
    H.fb.auth.currentUser = JSON.parse(JSON.stringify(ME));
    await H.loaded();
    try {
      const A = await H.import('js/auth.js');
      A.onUserChange(() => {}); await H.settle(0, 10);
      const DC = await H.import('js/dailyChallenge.js');
      const UI = await H.import('js/ui/dailyChallengeUI.js');
      let started = 0;
      UI.initDailyChallengeUI({ onGameStart: () => { started++; }, getAiPlayer: () => null });
      await H.settle(0, 10);
      // كل بدء هنا يومٌ جديد للمحاولة (دفعة الثغرات: المحاولة تُسجَّل عند البدء ولا تتكرّر — مفحوصة وحدها في (هـ))
      const start = async () => { H.fb.set(`dailyChallenges/${DC.todayStr()}/attempts/me`, null); H.doc.getElementById('daily-start-btn').click(); await H.settle(0, 10); };
      const toasts = (t) => [...H.doc.body.children].filter(e => e.tagName === 'DIV' && !e.id && e.textContent.includes(t)).length;
      const ALREADY = 'مسجّلة من قبل', FAILED = 'تعذّر حفظ';
      const day = DC.todayStr();
      const serverDay = new H.win.Date(H.win.Date.now() - DAY).toISOString().slice(0, 10);
      const sq = DC.boardSquares(DC.getDailyConfig(day).gridSize);
      const P = `dailyChallenges/${day}/results/me`;
      r.ok(day === serverDay, `(د) يوم التحدي ${day} لا يوم الخادم ${serverDay}`);
      await start();
      await UI.finishDailyChallenge('loss', 0, sq); await H.settle(0, 10);
      const xp1 = H.fb.get('users/me/xp');
      r.ok(started === 1 && H.fb.get(P + '/result') === 'loss' && xp1 > 300 && H.fb.get('profiles/me/xp') === xp1,
        `(د) نتيجة عادية: بدأ ${started}، النتيجة ${H.fb.get(P + '/result')}، الخبرة ${xp1}/${H.fb.get('profiles/me/xp')}`);
      // صفحة أو جهاز آخر سجّل نتيجة اليوم والمباراة هنا جارية
      H.fb.set(P, null); await start();
      H.fb.set(P, { result: 'loss', myScore: 1, oppScore: sq - 1, duration: 40, name: 'أنا', ts: H.win.Date.now() - DAY });
      await UI.finishDailyChallenge('win', sq, 0); await H.settle(0, 10);
      r.ok(started === 2 && H.fb.get(P + '/result') === 'loss' && H.fb.get('users/me/xp') === xp1 && toasts(ALREADY) === 1 && toasts(FAILED) === 0,
        `(د) نتيجة سبقتها صفحة أخرى: النتيجة ${H.fb.get(P + '/result')}، الخبرة ${H.fb.get('users/me/xp')} (كانت ${xp1})، التنبيه ${toasts(ALREADY)}/${toasts(FAILED)}`);
      // حفظ يُرفض لسبب آخر (فوز في أقل من 5 ثوانٍ) — لا نتيجة ولا خبرة، وتنبيه بالفشل
      H.fb.set(P, null); await start();
      await UI.finishDailyChallenge('win', sq, 0); await H.settle(0, 10);
      r.ok(started === 3 && H.fb.get(P) == null && H.fb.get('users/me/xp') === xp1 && toasts(FAILED) === 1 && toasts(ALREADY) === 1,
        `(د) حفظ مرفوض: النتيجة ${JSON.stringify(H.fb.get(P))}، الخبرة ${H.fb.get('users/me/xp')}، التنبيه ${toasts(FAILED)}/${toasts(ALREADY)}`);
      // تحدٍّ يبدأ 23:59 بتوقيت الخادم وينتهي بعد منتصف الليل: يُكتب ليومه، ويبقى تحدي اليوم التالي متاحاً
      // (منتصف ليل يختلف فيه تحدي اليومين في خبرته — فخبرة تُحسب بإعداد اليوم الجديد لا تمرّ)
      const X = await H.import('js/xp.js');
      const dayOf = t => new Date(t).toISOString().slice(0, 10);
      const xpFor = d => { const c = DC.getDailyConfig(d); return Math.min(100, X.calcXP({ mode: 'ai', result: 'win', aiDifficulty: c.difficulty, gridSize: c.gridSize, rank: 1, players: 2 }) + 20); };
      const realNow = H.win.Date.now.bind(H.win.Date);
      const sNow = realNow() - DAY;
      let nextMid = Math.ceil((sNow + 1) / DAY) * DAY;
      for (let k = 0; k < 90 && xpFor(dayOf(nextMid - 1)) === xpFor(dayOf(nextMid)); k++) nextMid += DAY;
      const D = dayOf(nextMid - 1), D1 = dayOf(nextMid);
      let shift = nextMid - 60_000 - sNow;
      H.win.Date.now = () => realNow() + shift;
      await start();
      shift += 3 * 60_000;                        // 00:02 من اليوم التالي
      const sqD = DC.boardSquares(DC.getDailyConfig(D).gridSize);
      await UI.finishDailyChallenge('win', sqD, 0); await H.settle(0, 10);
      const vD = H.fb.get(`dailyChallenges/${D}/results/me`);
      const playedNext = (await DC.dailyStartState(DC.todayStr())) !== 'fresh';
      const xp2 = H.fb.get('users/me/xp');
      r.ok(started === 4 && vD?.result === 'win' && H.fb.get(`dailyChallenges/${D1}/results/me`) == null && DC.todayStr() === D1 && playedNext === false
        && DC.isValidDailyWin(vD, D) && xp2 - xp1 === xpFor(D) && xpFor(D) !== xpFor(D1),
        `(د) عبر منتصف الليل: ${D} → ${JSON.stringify(vD)}، ${D1} → ${JSON.stringify(H.fb.get(`dailyChallenges/${D1}/results/me`))}، لعب اليوم التالي؟ ${playedNext}، الخبرة +${xp2 - xp1} (المطلوب ${xpFor(D)} لا ${xpFor(D1)})`);
      // ردّ الحفظ ضاع مع انقطاع فأعادت الحزمة إرساله — الإعادة تُرفض (النتيجة لا تُكتب فوقها) والمحفوظ هو هذه المحاولة
      // نفسها: تُحتسب (خبرتها)، بلا تنبيه "مسجّلة من قبل" (مراجعة ج-4)
      { H.fb.set(`dailyChallenges/${D}/results/me`, null);
        shift = nextMid - 60_000 - sNow; await start();
        H.fb.set(`dailyChallenges/${D}/results/me`, { result: 'win', myScore: sqD, oppScore: 0, duration: 180, name: 'أنا', ts: nextMid + 120_000 });
        shift += 3 * 60_000;
        const a0 = toasts(ALREADY), f0 = toasts(FAILED), x0 = H.fb.get('users/me/xp');
        await UI.finishDailyChallenge('win', sqD, 0); await H.settle(0, 10);
        r.ok(H.fb.get('users/me/xp') - x0 === xpFor(D) && toasts(ALREADY) === a0 && toasts(FAILED) === f0,
          `(د) ردّ ضائع (المحفوظ هو المحاولة نفسها): الخبرة +${H.fb.get('users/me/xp') - x0} (المطلوب ${xpFor(D)})، تنبيهات جديدة ${toasts(ALREADY) - a0}/${toasts(FAILED) - f0}`); }
      const xp2b = H.fb.get('users/me/xp');
      // وعبر منتصف الليل ونتيجة يومه سبقتها صفحة أخرى: "مسجّلة من قبل" (يُسأل عن يوم التحدي لا اليوم الجديد)
      H.fb.set(`dailyChallenges/${D}/results/me`, null);
      shift = nextMid - 60_000 - sNow; await start();
      H.fb.set(`dailyChallenges/${D}/results/me`, { result: 'loss', myScore: 0, oppScore: sqD, duration: 40, name: 'أنا', ts: nextMid - 30_000 });
      shift += 3 * 60_000;
      await UI.finishDailyChallenge('win', sqD, 0); await H.settle(0, 10);
      r.ok(started === 6 && H.fb.get(`dailyChallenges/${D}/results/me/result`) === 'loss' && H.fb.get('users/me/xp') === xp2b && toasts(ALREADY) === 2 && toasts(FAILED) === 1,
        `(د) عبر منتصف الليل ونتيجة سابقة: ${H.fb.get(`dailyChallenges/${D}/results/me/result`)}، الخبرة ${H.fb.get('users/me/xp')}/${xp2b}، التنبيهات ${toasts(ALREADY)}/${toasts(FAILED)}`);
      r.ok(H.errors.length === 0, '(د) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(د) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (د٢) تحدي اليوم حُفظ ومعاملة خبرته فشلت (انقطاع أثناءها؛ هنا: قواعد ترفض كل خبرة) — لا يسقط ما بعدها ولا يُرمى خطأ
  {
    const rules = JSON.parse(JSON.stringify(RULES));
    rules.rules.users.$uid.xp['.validate'] = 'false';
    const H = boot({ firebase: true, polyfills: true, rules });
    H.fb.set('users/me', { uid: 'me', name: 'أنا', xp: 300 });
    H.fb.auth.currentUser = JSON.parse(JSON.stringify(ME));
    await H.loaded();
    try {
      const A = await H.import('js/auth.js');
      A.onUserChange(() => {}); await H.settle(0, 10);
      const DC = await H.import('js/dailyChallenge.js');
      const UI = await H.import('js/ui/dailyChallengeUI.js');
      UI.initDailyChallengeUI({ onGameStart: () => {}, getAiPlayer: () => null });
      H.doc.getElementById('daily-start-btn').click(); await H.settle(0, 10);
      const day = DC.todayStr(), sq = DC.boardSquares(DC.getDailyConfig(day).gridSize);
      let threw = null;
      try { await UI.finishDailyChallenge('loss', 0, sq); } catch (e) { threw = e; }
      await H.settle(0, 10);
      r.ok(!threw && H.fb.get(`dailyChallenges/${day}/results/me/result`) === 'loss' && H.fb.get('users/me/xp') === 300,
        `(د٢) خبرة التحدي مرفوضة: رُمي ${threw && (threw.code || threw.message)}، النتيجة ${H.fb.get(`dailyChallenges/${day}/results/me/result`)}، الخبرة ${H.fb.get('users/me/xp')}`);
      r.ok(H.errors.length === 0, '(د٢) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(د٢) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  return r;
}

// ── 3.3ج-2: طلبات الصداقة — مهلة 10 دقائق بعد الرفض/السحب/الحذف برسالة واضحة للمرسل، والطلب ودليله 30 يوماً ──
export async function friendRequestsC2() {
  const r = checker('3.3ج-2: طلبات الصداقة — مهلة إعادة الطلب برسالة "بعد N دقائق"، والطلب الأقدم من 30 يوماً يختفي ولا يُقبل ويُعاد');
  const DAY = 86_400_000;
  const sleep = ms => new Promise(res => setTimeout(res, ms));
  const reqCard = (H, n) => [...$(H, 'friend-requests-list').querySelectorAll('.friend-card')].find(c => c.querySelector('.friend-name')?.textContent === n);
  // (أ) أرسلتُ، ورفضه بنسخته الجديدة (يترك المهلة في ملفه)، فأعدتُ فوراً → رسالة المهلة بالدقائق، ولا شيء يُكتب
  {
    const H = await bootApp({ data: { 'users/me': { uid: 'me', name: 'أنا' }, 'users/b': { uid: 'b', name: 'باسل' } } });
    H.fb.serverSkew = 4000;   // ساعة الخادم تسبق ساعة الجهاز 4 ثوانٍ: الطلب يُكتب بوقت الخادم لا بساعة الجهاز
    try {
      $(H, 'friends-btn').click(); await H.settle();
      await searchFor(H, 'باسل');
      const label = () => searchBtn(H, 'b')?.textContent;
      searchBtn(H, 'b').click(); await H.settle(0, 30);
      const sentAt = H.fb.get('users/b/friendRequests/me/sentAt');
      r.ok(label() === '✅ أُرسل' && typeof sentAt === 'number' && sentAt === H.fb.get('users/me/sentRequests/b'),
        `(أ) الإرسال: "${label()}" — الطلب ودليله بوقت الخادم نفسه (${sentAt} / ${H.fb.get('users/me/sentRequests/b')})`);
      const rej = H.fb.writeAs('b', [['users/b/friendRequests/me', null], ['users/b/requestCooldown/me', SVT]]);
      H.fb.writeAs('b', [['users/me/sentRequests/b', null]]);
      await H.settle(0, 10); await sleep(1000); await H.settle(0, 10);
      r.ok(rej.ok && label() === '➕ إضافة', `(أ) رفضه: "${label()}"`);
      const deniedBefore = H.fb.denied.length;
      searchBtn(H, 'b').click(); await H.settle(0, 30);
      r.ok(/⏳ تقدر تعيد طلبك إلى باسل بعد (10|9) دقائق/.test(flashText(H)) && H.fb.get('users/b/friendRequests/me') == null && H.fb.get('users/me/sentRequests/b') == null,
        `(أ) إعادة فورية: الرسالة "${flashText(H)}" أو كُتب شيء`);
      // 3.3ج-3 (قرار بعد فحص ج-2): المهلة تُقرأ قبل الإرسال — لا كتابة يرفضها الخادم (كانت تحذيراً أصفر في الـconsole)
      r.ok(H.fb.denied.length === deniedBefore, `(أ) إعادة فورية: حاولت الكتابة فرفضها الخادم (${JSON.stringify(H.fb.denied.slice(deniedBefore))})`);
      r.ok(H.errors.length === 0, '(أ) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(أ) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ب) أنا أرفض: الطلب ودليله يزولان والمهلة في ملفي؛ (ج) طلب أقدم من 30 يوماً: لا يظهر ولا يُعدّ ويُمسح من صندوقي؛
  // (د) قبول طلبٍ دليله منتهٍ: رسالة "انتهت مدة" ويُحذف بلا صداقة
  {
    const now = Date.now();
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', friendRequests: {
        q: { uid: 'q', name: 'قيس', sentAt: now - 60_000 },
        old: { uid: 'old', name: 'قديم', sentAt: now - 32 * DAY },
        edge: { uid: 'edge', name: 'حدّي', sentAt: now - 30 * DAY - 6 * 3600_000 },
        t: { uid: 't', name: 'تامر' } } },
      'users/q': { uid: 'q', name: 'قيس', sentRequests: { me: now - 60_000 } },
      'users/old': { uid: 'old', name: 'قديم', sentRequests: { me: now - 32 * DAY } },
      'users/edge': { uid: 'edge', name: 'حدّي', sentRequests: { me: now - 30 * DAY - 6 * 3600_000 } },
      'users/t': { uid: 't', name: 'تامر', sentRequests: { me: now - 31 * DAY } },
    } });
    try {
      $(H, 'friends-btn').click(); await H.settle(0, 10);
      const names = [...$(H, 'friend-requests-list').querySelectorAll('.friend-name')].map(e => e.textContent);
      r.ok(!names.includes('قديم') && !names.includes('حدّي') && names.includes('قيس') && names.includes('تامر') && $(H, 'friend-requests-badge').textContent === '2',
        `(ج) طلب أقدم من 30 يوماً ظهر أو عُدّ (${names.join('، ')} — شارة ${$(H, 'friend-requests-badge').textContent})`);
      // مراجعة ج-2 (L1، الجولتان): المنتهي يُخفى ولا يُمسح من الخادم — المسح بساعة الجهاز كان يمحو طلبات صالحة لطرفيها
      r.ok(!!H.fb.get('users/me/friendRequests/old') && !!H.fb.get('users/me/friendRequests/edge'), '(ج) طلب منتهٍ مُسح من الخادم (يُخفى فقط)');
      reqCard(H, 'قيس')?.querySelector('.btn-reject')?.click(); await H.settle(0, 20);
      r.ok(H.fb.get('users/me/friendRequests/q') == null && H.fb.get('users/q/sentRequests/me') == null && typeof H.fb.get('users/me/requestCooldown/q') === 'number',
        `(ب) الرفض: بقي الطلب أو دليله أو لا مهلة (${JSON.stringify(H.fb.get('users/me/requestCooldown/q'))})`);
      reqCard(H, 'تامر')?.querySelector('.btn-accept')?.click(); await H.settle(0, 20);
      r.ok(/انتهت مدة طلب تامر/.test(flashText(H)) && H.fb.get('users/me/friendRequests/t') == null && H.fb.get('users/me/friends/t') == null && H.fb.get('users/t/friends/me') == null,
        `(د) قبول بدليل منتهٍ: "${flashText(H)}" — صداقة ${!!H.fb.get('users/me/friends/t')}، الطلب ${!!H.fb.get('users/me/friendRequests/t')}`);
      r.ok(H.errors.length === 0, '(ب-د) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ب-د) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (و) إشعار لكل طلب: طلبٌ قائم (أقدم من 10 دقائق) أعاد صاحبه إرساله → إشعار جديد (وقت إرسال آخر)
  {
    const now = Date.now();
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', friendRequests: { k: { uid: 'k', name: 'كمال', sentAt: now - 20 * 60_000 } } },
      'users/k': { uid: 'k', name: 'كمال', sentRequests: { me: now - 20 * 60_000 } },
    } });
    try {
      const nt = () => H.doc.getElementById('chat-notification');
      const shown = () => !!nt() && nt().style.display === 'flex';
      r.ok(!shown() && $(H, 'friend-requests-badge').textContent === '1', '(و) طلب قائم عند الدخول: إشعار (تكفيه الشارة)');
      const again = H.fb.writeAs('k', [['users/me/friendRequests/k', { uid: 'k', name: 'كمال', sentAt: SVT }], ['users/k/sentRequests/me', SVT]]);
      await H.settle(0, 20);
      r.ok(again.ok && shown() && nt().textContent.includes('كمال'), `(و) أعاد إرسال طلبه القائم: كتابة ${again.ok}، إشعار ${shown()}`);
      r.ok(H.errors.length === 0, '(و) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(و) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (ز) الكود أولاً ثم القواعد: الكود الجديد فوق قواعد v36.8 — إرسال، رفض، قبول، وحذف صديق (يعيد الكتابة بلا المهلة)
  {
    const H = await bootApp({ rules: C1_RULES, data: {
      'users/me': { uid: 'me', name: 'أنا', friends: { f: { uid: 'f', name: 'فرح' } }, friendRequests: { q: { uid: 'q', name: 'قيس' }, j: { uid: 'j', name: 'جاد' } } },
      'users/f': { uid: 'f', name: 'فرح', friends: { me: { uid: 'me', name: 'أنا' } } },
      'users/q': { uid: 'q', name: 'قيس', sentRequests: { me: Date.now() } },
      'users/j': { uid: 'j', name: 'جاد', sentRequests: { me: Date.now() } },
      'users/b': { uid: 'b', name: 'باسل' },
    } });
    H.win.confirm = () => true;
    try {
      $(H, 'friends-btn').click(); await H.settle();
      await searchFor(H, 'باسل');
      searchBtn(H, 'b').click(); await H.settle(0, 30);
      r.ok(searchBtn(H, 'b')?.textContent === '✅ أُرسل' && !!H.fb.get('users/b/friendRequests/me'), `(ز) الإرسال فوق قواعد v36.8: "${searchBtn(H, 'b')?.textContent}"`);
      reqCard(H, 'قيس')?.querySelector('.btn-accept')?.click(); await H.settle(0, 20);
      r.ok(!!H.fb.get('users/me/friends/q') && !!H.fb.get('users/q/friends/me'), '(ز) القبول فوق قواعد v36.8 لم يتم');
      reqCard(H, 'جاد')?.querySelector('.btn-reject')?.click(); await H.settle(0, 20);
      r.ok(H.fb.get('users/me/friendRequests/j') == null, '(ز) الرفض فوق قواعد v36.8 لم يتم');
      cardOf(H, 'فرح')?.querySelector('.btn-remove')?.click(); await H.settle(0, 30);
      r.ok(H.fb.get('users/me/friends/f') == null && H.fb.get('users/f/friends/me') == null && !/تعذّر/.test(flashText(H)),
        `(ز) حذف صديق فوق قواعد v36.8 (بلا المهلة): عندي ${!!H.fb.get('users/me/friends/f')}، عندها ${!!H.fb.get('users/f/friends/me')}، "${flashText(H)}"`);
      r.ok(H.errors.length === 0, '(ز) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(ز) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  // (هـ) دليلي الأقدم من 30 يوماً: يُمسح من ملفي فتعود البطاقة "➕ إضافة"، وإعادة الإرسال تكتب فوق طلبي القديم في صندوقه
  {
    const now = Date.now();
    const H = await bootApp({ data: {
      'users/me': { uid: 'me', name: 'أنا', sentRequests: { s: now - 32 * DAY } },
      'users/s': { uid: 's', name: 'سامي', friendRequests: { me: { uid: 'me', name: 'أنا', sentAt: now - 32 * DAY } } },
    } });
    try {
      $(H, 'friends-btn').click(); await H.settle(0, 10);
      r.ok(!!H.fb.get('users/me/sentRequests/s'), '(هـ) دليلي المنتهي مُسح من ملفي (يُخفى فقط، وإعادة الإرسال تكتب فوقه)');
      await searchFor(H, 'سامي');
      const label = () => searchBtn(H, 's')?.textContent;
      r.ok(label() === '➕ إضافة', `(هـ) بطاقة من دليله منتهٍ: "${label()}"`);
      searchBtn(H, 's').click(); await H.settle(0, 30);
      const at = H.fb.get('users/s/friendRequests/me/sentAt');
      r.ok(label() === '✅ أُرسل' && typeof at === 'number' && at > now - DAY, `(هـ) إعادة الإرسال: "${label()}" (وقت الطلب ${at})`);
      r.ok(H.errors.length === 0, '(هـ) أخطاء' + errText(H));
    } catch (e) { r.ok(false, '(هـ) خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    H.close();
  }
  return r;
}

// ─── 13. المحادثة فوق القواعد (3.3أ-3): الطرفان من مفتاحها، الرسالة لصديق فقط، والحالة يغيّرها المستلم ───
export async function chatUnderRules() {
  const r = checker('المحادثة فوق القواعد (3.3أ-3): رسالة الصديق تصل وتُعلَّم مقروءة، ولغير الصديق لا تضيع بصمت، والغريب لا يكتب');
  const H = await bootApp({ data: {
    'users/me': { uid: 'me', name: 'أنا', friends: { b: { uid: 'b', name: 'باسل' }, c: { uid: 'c', name: 'كريم' } } },
    'users/b': { uid: 'b', name: 'باسل', friends: { me: { uid: 'me', name: 'أنا' } } },
    'users/c': { uid: 'c', name: 'كريم' },                 // صداقة قديمة من طرف واحد: كريم لا يحملني في قائمته
    'chats/b_me/-Nold1': { fromUid: 'b', fromName: 'باسل', text: 'مرحبا', ts: 1, status: 'sent' },
  } });
  const errBox = () => $(H, 'chat-send-error');
  const errShown = () => !!errBox() && !errBox().hidden && /تعذّر إرسال الرسالة/.test(errBox().textContent);
  const openChatWith = async name => {
    if (!$(H, 'chat-panel').classList.contains('hidden')) { $(H, 'chat-back-btn').click(); await H.settle(); }
    cardOf(H, name)?.querySelector('.btn-chat')?.click(); await H.settle(0, 20);
  };
  const send = async text => { $(H, 'chat-input').value = text; $(H, 'chat-send-btn').click(); await H.settle(0, 20); };
  try {
    $(H, 'friends-btn').click(); await H.settle();
    // (أ) صديق متبادل: الرسالة القديمة تظهر وتُعلَّم مقروءة (المستلم يغيّر الحالة فقط)
    await openChatWith('باسل');
    r.ok(!$(H, 'chat-panel').classList.contains('hidden') && $(H, 'chat-messages').textContent.includes('مرحبا'),
      `(أ) المحادثة لم تُفتح أو الرسالة القديمة لا تظهر${errText(H)}`);
    r.ok(H.fb.get('chats/b_me/-Nold1/status') === 'read', `(أ) رسالة باسل لم تُعلَّم مقروءة (${H.fb.get('chats/b_me/-Nold1/status')})`);
    // الإرسال: تصل باسمي الحقيقي، والخانة تفرغ، ولا تنبيه
    await send('كيفك؟');
    const chat = () => H.fb.get('chats/b_me') || {};
    const [sentId, sent] = Object.entries(chat()).find(([, m]) => m.text === 'كيفك؟') || [];
    r.ok(!!sent && sent.fromUid === 'me' && sent.status === 'sent' && typeof sent.ts === 'number',
      `(أ) الرسالة لم تصل كما يجب (${JSON.stringify(sent)})${errText(H)}`);
    r.ok($(H, 'chat-messages').textContent.includes('كيفك؟') && $(H, 'chat-input').value === '' && !errShown(),
      `(أ) بعد الإرسال: ظهورها "${$(H, 'chat-messages').textContent.includes('كيفك؟')}"، الخانة "${$(H, 'chat-input').value}"، تنبيه ${errShown()}`);
    // باسل من جهازه: يعلّم رسالتي مقروءة ويردّ — وكلاهما يظهر عندي
    const rd = H.fb.writeAs('b', [[`chats/b_me/${sentId}/status`, 'read']]);
    const rp = H.fb.writeAs('b', [['chats/b_me/-Nb2', { fromUid: 'b', fromName: 'باسل', text: 'تمام', ts: Date.now() + 5, status: 'sent' }]]);
    await H.settle(0, 20);
    r.ok(rd.ok && rp.ok, `(أ) باسل من جهازه رُفض (قراءة: ${rd.ok} ${rd.path || ''}، ردّ: ${rp.ok} ${rp.path || ''})`);
    r.ok($(H, 'chat-messages').textContent.includes('تمام') && !!$(H, 'chat-messages').querySelector('.chat-msg.mine .status-read'),
      '(أ) ردّ باسل أو علامة "قُرئت" على رسالتي لا تظهر');
    // غريب (ليس طرفاً) لا يكتب في محادثتنا ولا يعدّل رسالة فيها
    const st = H.fb.writeAs('v', [['chats/b_me/-Nv1', { fromUid: 'v', fromName: 'غريب', text: 'x', ts: 9, status: 'sent' }]]);
    const st2 = H.fb.writeAs('v', [[`chats/b_me/${sentId}/status`, 'delivered']]);
    r.ok(!st.ok && !st2.ok, `(أ) غريب كتب في محادثتنا (رسالة: ${st.ok}، حالة: ${st2.ok})`);
    // (ب) صداقة من طرف واحد (كريم لا يحملني): الرسالة تُرفض — والنص يرجع للخانة مع تنبيه، بلا خطأ غير مُعالَج
    await openChatWith('كريم');
    await send('هلا');
    r.ok(H.fb.get('chats/c_me') == null, `(ب) رسالة لمن لا يحملني في قائمته وصلت (${JSON.stringify(H.fb.get('chats/c_me'))})`);
    r.ok($(H, 'chat-input').value === 'هلا' && errShown(), `(ب) النص "${$(H, 'chat-input').value}" والتنبيه ${errShown()} (المطلوب: النص يرجع + تنبيه)`);
    // فتح محادثة أخرى يخفي التنبيه، والإرسال لباسل ما زال يعمل
    await openChatWith('باسل');
    r.ok(!errShown(), '(ب) التنبيه بقي ظاهراً بعد فتح محادثة أخرى');
    await send('ثانية');
    r.ok(Object.values(chat()).some(m => m.text === 'ثانية' && m.fromUid === 'me') && !errShown(), '(ب) الإرسال لباسل تعطّل بعد رسالة مرفوضة');
    // (ج) سباق: رسالة لكريم في الطريق، وأنتقل لمحادثة باسل قبل أن تُرفض — نصّها لا يظهر في خانة باسل (نقرة واحدة
    // كانت سترسله للشخص الخطأ) ولا تنبيه في محادثة باسل
    await openChatWith('كريم');
    $(H, 'chat-input').value = 'لكريم وحده'; $(H, 'chat-send-btn').click();          // بلا انتظار: الكتابة معلّقة
    $(H, 'chat-back-btn').click(); cardOf(H, 'باسل')?.querySelector('.btn-chat')?.click();
    await H.settle(0, 20);
    r.ok($(H, 'chat-with-name').textContent === 'باسل' && $(H, 'chat-input').value === '' && !errShown(),
      `(ج) بعد الانتقال: المحادثة "${$(H, 'chat-with-name').textContent}"، الخانة "${$(H, 'chat-input').value}"، تنبيه ${errShown()} (المطلوب: خانة باسل فارغة بلا تنبيه)`);
    r.ok(H.fb.get('chats/c_me') == null, '(ج) رسالة كريم المرفوضة وصلت');
    // (د) سباق: أكتب مسودة جديدة والرسالة المرفوضة في الطريق — المسودة لا تُستبدل، والتنبيه يظهر
    await openChatWith('كريم');
    $(H, 'chat-input').value = 'أولى'; $(H, 'chat-send-btn').click();
    $(H, 'chat-input').value = 'مسودة جديدة';
    await H.settle(0, 20);
    r.ok($(H, 'chat-input').value === 'مسودة جديدة' && errShown(), `(د) الخانة "${$(H, 'chat-input').value}" والتنبيه ${errShown()} (المطلوب: المسودة باقية + تنبيه)`);
    // (هـ) 3.3ج-1: آخر الرسائل بوقتها لا بمفتاحها — 100 رسالة قديمة بمفاتيح تُرتَّب بعد كل مفتاح push حقيقي (يختارها الكاتب)
    // كانت تُخرج كل رسالة جديدة من نافذة آخر 100 للأبد: لا تظهر في المحادثة ولا يصل إشعارها
    const junk = {}; for (let i = 0; i < 100; i++) junk['~' + String(i).padStart(4, '0')] = { fromUid: 'b', fromName: 'باسل', text: 'قديمة' + i, ts: 1000 + i, status: 'read' };
    H.fb.set('chats/b_me', { ...chat(), ...junk });
    $(H, 'chat-back-btn').click(); await H.settle();
    await openChatWith('باسل');
    const wn = H.fb.writeAs('b', [['chats/b_me/-Nb9', { fromUid: 'b', fromName: 'باسل', text: 'جديدة بعد الحشو', ts: Date.now() + 50, status: 'sent' }]]);
    await H.settle(0, 20);
    r.ok(wn.ok && $(H, 'chat-messages').textContent.includes('جديدة بعد الحشو'), `(هـ) رسالة جديدة بعد 100 رسالة بمفاتيح "متأخرة" لا تظهر (كتابة: ${wn.ok})`);
    $(H, 'chat-back-btn').click(); await H.settle();
    const wn2 = H.fb.writeAs('b', [['chats/b_me/-Nb99', { fromUid: 'b', fromName: 'باسل', text: 'إشعار بعد الحشو', ts: Date.now() + 80, status: 'sent' }]]);
    await H.settle(0, 20);
    const nt = H.doc.getElementById('chat-notification');
    r.ok(wn2.ok && !!nt && nt.textContent.includes('إشعار بعد الحشو'), `(هـ) إشعار الرسالة الجديدة لم يصل (${nt ? nt.textContent.slice(0, 40) : 'لا إشعار'})`);
    // (و) 3.3ج-1 (مراجعة): "قرأتُ حتى" = وقت أحدث رسالة ظهرت، لا لحظة الكتابة — فتحتُ المحادثة بلا شبكة وأغلقتها قبل
    // العودة: لا شيء يُكتب (كانت كتابة بوقت الخادم تنتظر عودتي فتأخذ وقتها، فتُعدّ رسالة وصلت في غيابي "مقروءة" ولم أرها)
    await openChatWith('باسل');
    const lr0 = H.fb.get('users/me/lastRead/b_me');
    $(H, 'chat-back-btn').click(); await H.settle();
    H.fb.connected = false;
    await openChatWith('باسل');
    H.fb.set('chats/b_me/-Nb7', { fromUid: 'b', fromName: 'باسل', text: 'في غيابك', ts: (lr0 || 0) + 1, status: 'sent' });
    $(H, 'chat-back-btn').click(); await H.settle(50);
    H.fb.connect(); await H.settle(0, 20);
    const lr1 = H.fb.get('users/me/lastRead/b_me');
    r.ok(typeof lr0 === 'number' && lr1 === lr0, `(و) فتح/إغلاق بلا شبكة غيّر "قرأتُ حتى" (${lr0} → ${lr1}) — رسالة الغياب صارت "مقروءة" دون أن تظهر`);
    // (ز) مراجعة ج-1 (الجولة 3): "قرأتُ حتى" لا يرجع للوراء — جهازي الآخر قرأ أبعد من أحدث ما ستعرضه هذه الشاشة (الحالة
    // الحقيقية — جهاز بلا شبكة بنسخة محلية أقدم — في الحزمة الحقيقية chatLastReadReal، فهذا المستوى بلا نسخة محلية):
    // كتابة الشاشة الأدنى تُرفض بهدوء (لا خطأ ظاهر) وتبقى قيمة الخادم.
    // قيمة "الجهاز الآخر" قبل الآن (قيمة في المستقبل — ساعة نسخة قديمة — يجوز تصحيحها للوراء، فلا تصلح هنا)، ورسالة وقتها
    // قبلها بقليل لم تكتبها هذه الصفحة بعد (فلا يمنع الكتابةَ أنها كتبت القيمة نفسها من قبل — ليصل الطلب للقواعد)
    while (H.win.Date.now() <= (lr1 || 0) + 200) await new Promise(res => setTimeout(res, 10));
    const lrOther = H.win.Date.now() - 1;
    H.fb.set('users/me/lastRead/b_me', lrOther); await H.settle(0, 20);
    const wz = H.fb.writeAs('b', [['chats/b_me/-Nb999', { fromUid: 'b', fromName: 'باسل', text: 'قرأها جهازك الآخر', ts: lrOther - 50, status: 'sent' }]]);
    await H.settle(0, 20);
    await openChatWith('باسل');
    r.ok(wz.ok && $(H, 'chat-messages').textContent.includes('قرأها جهازك الآخر'), `(ز) رسالة التجربة لم تُكتب/تظهر (${wz.ok})`);
    $(H, 'chat-back-btn').click(); await H.settle(0, 20);
    const lr2 = H.fb.get('users/me/lastRead/b_me');
    r.ok(lr2 === lrOther, `(ز) شاشة بنسخة أقدم أرجعت "قرأتُ حتى" للوراء (${lrOther} → ${lr2})`);
    r.ok(H.errors.length === 0, 'أخطاء' + errText(H));
  } catch (e) { r.ok(false, 'خطأ: ' + String(e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  H.close();
  return r;
}
