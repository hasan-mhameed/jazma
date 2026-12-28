// 📄 firebase.js — v11.8
import { initializeApp }    from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, set, get, onValue, update, onDisconnect, remove, off, runTransaction, onChildAdded, onChildChanged, onChildRemoved, push, serverTimestamp, goOffline,
         query, orderByChild, orderByValue, limitToFirst, limitToLast, startAt, endAt }
                            from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { getCurrentUser }   from "./auth.js?v=1798465083";
import { genRoomCode }      from "./core/roomCode.js?v=1798465083";
import { TIME_TOOL_SECONDS } from "./core/powers.js?v=1798465083";
import { logSequence, entryId } from "./core/replay.js?v=1798465083";
import { BEAT_MS, ABSENT_MS, seatAbsent, graceTimes, budgetAfterReturn, bankAtPause, BUDGET_MS }
                            from "./core/presenceRules.js?v=1798465083";

const firebaseConfig = {
  apiKey:            "AIzaSyDnPrPobXSL8vc7Cr_AAVO6K03sc7gAgWA",
  authDomain:        "jazma-e17c5.firebaseapp.com",
  databaseURL:       "https://jazma-e17c5-default-rtdb.firebaseio.com",
  projectId:         "jazma-e17c5",
  storageBucket:     "jazma-e17c5.firebasestorage.app",
  messagingSenderId: "924710370216",
  appId:             "1:924710370216:web:99d697db3cfca06492fb9d",
};

const app = initializeApp(firebaseConfig);
const db  = getDatabase(app);

// 3.3ج-6: 8 خانات من حروف وأرقام (كانت 6 أرقام تُمسح كلها في دقائق) — core/roomCode.js
const genCode = genRoomCode;
// رفض قواعد الأمان (الكتابة: permission_denied؛ القراءة: "Permission denied")
const isDenied = (e) => /permission[_ ]denied/i.test(String((e && (e.code || e.message)) || e));
// 3.3ب-1: رقم غرفة جديد صادف غرفة قائمة لغيري — كانت الكتابة تحلّ فوقها (تخرب مباراته)، وبعد قفل الغرف (3.3ب-2)
// ترفضها القواعد: نجرّب رقماً آخر. محاولات قليلة تكفي (التصادم نادر جداً)، وأي رفض آخر يُرمى كما هو
const CODE_TRIES = 3;
// 3.3ب-1: معاملة من ليس لاعباً في الغرفة بعد (الانضمام). أول تشغيل لها قد يكون على تخمين فارغ (null) من ذاكرة باردة —
// فترسل "امسح الغرفة" متوقّعةً أن يردّها الخادم لأنها قديمة (datastale) فتُعاد بقيمتها الحقيقية. لكن بعد قفل الغرف
// (3.3ب-2) قد يقيّم الخادم القواعد قبل ذلك فيرفضها (ليس لاعباً) وتفشل المعاملة. فإن رُفضت: نُدفئ الذاكرة بمستمع مؤقت
// (لقطة الخادم الحقيقية) ونعيدها مرة واحدة — تعمل بالترتيبين، ولا تغيير على المسار العادي
async function txnAsJoiner(path, update) {
  try {
    return await runTransaction(ref(db, path), update, { applyLocally: false });
  } catch (e) {
    if (!isDenied(e)) throw e;
    let unsub = null;
    try {
      await new Promise(res => { unsub = onValue(ref(db, path), () => res(), () => res()); });
      try {
        return await runTransaction(ref(db, path), update, { applyLocally: false });
      } catch (e2) {
        // 3.3ب-2: رُفضت الإعادة الدافئة أيضاً = الغرفة لم تعد تقبل انضمامي (سبقني غيري، أو بدأت) — لم يُكتب شيء يقيناً،
        // فهي "لم ننضم" لا "انقطاع" (منضمّان بنفس اللحظة: الخاسر يرى "ممتلئة" لا "تعذّر بسبب انقطاع الاتصال")
        if (isDenied(e2)) return { committed: false, snapshot: null, denied: true };
        throw e2;
      }
    } finally { try { unsub && unsub(); } catch {} }
  }
}

// 2أ: سبب رفض المشاهدة (أو null) — لا غرفة، أو انتهت، أو لم تبدأ (liveOnly: زر الصديق)، أو أنا لاعب فيها
// (القواعد ترفض خانة المشاهد لمن هو لاعب فيها)
function spectateProblem(room, myUid, liveOnly) {
  if (!room || typeof room !== "object") return "المباراة غير موجودة!";
  if (room.status === "finished") return "انتهت هذه المباراة!";
  if (room.pv !== PV) return room.pv > PV ? "هذه المباراة على نسخة أحدث من اللعبة — حدّث الصفحة" : "بدأت هذه المباراة قبل تحديث اللعبة — لا يمكن مشاهدتها";   // 3.8أ: سجلها في مكان آخر
  if (liveOnly && room.status !== "playing") return "المباراة لم تبدأ بعد — جرّب بعد قليل";
  if (myUid && (room.p1uid === myUid || room.p2uid === myUid || (room.players && room.players[myUid])
      || (room.startedWith && room.startedWith[myUid] != null))) return "هذه مباراتك — لا تُشاهَد من حسابك";
  return null;
}

// عقدة غرفة بلا صاحب: لا إعدادات (cfg) ولا منشئ ثنائي (p1uid) ولا غرفة جماعية — بقايا كتبها أمر انقطاع شارد
// (أو كتابة متأخرة) بعد مسح الغرفة، مثل {status:"finished", dropped2:true} وحدها. كل غرفة حقيقية تُنشأ بإعداداتها
// كاملة (ثنائية وجماعية)، فلا تُعدّ بقايا أبداً. لا يدخلها أحد، ولا تخصّ أحداً (مراجعة v35.8 الرابعة)
function isOrphanRoomNode(room) {
  return !!room && typeof room === "object" && !room.cfg && !room.p1uid && !room.multi;
}

// ══ 3.3ج-5ب: الغرف لا تُقرأ كلها ══════════════════════════════
// كانت اللعبة تقرأ شجرة الغرف كاملة مع كل بحث وكل تنظيف — فغرفة يملؤها أحدهم ببيانات ضخمة يُنزّلها كل لاعب. الآن:
//  • فهرس الغرف المفتوحة: openRooms/<النوع>/<الحجم>/<الرمز> = { t: وقت الخادم، u: المنشئ } — النوع "d" للثنائي و"m<العدد>"
//    للجماعي. يكتبه منشئ الغرفة العامة المنتظرة وحده ومعها في كتابة واحدة، ويُمحى عند الانضمام والبدء والإلغاء والانقطاع،
//    وأي أحد يمحو مدخلاً غرفته لم تعد مفتوحة (القواعد). البحث يقرأه باستعلام وحيد تسمح به القواعد: الأقدم أولاً وبحدّ.
//  • أعمار الغرف (3.3ج-5ج): لكل غرفة في كتابة إنشائها "تذكرة" عشوائية — ageList/<التذكرة> = وقت الإنشاء (يقرؤه التنظيف،
//    بلا أرقام غرف)، وageCode/<التذكرة> = رقم الغرفة (لا يُقرأ إلا وعمرها فوق ساعة)، وroomAge/<الرمز> = { t، k: التذكرة } يربط
//    الغرفة بتذكرتها ولا يُقرأ — فلا تُكشف أرقام الغرف الخاصة. والغرفة نفسها تُقرأ برقمها فقط (انضمام ومشاهدة).
const OPEN_LIMIT = 10;                 // حدّ القواعد لقراءة الفهرس
const JOIN_TRIES = 5;                  // غرف نجرّب دخولها في البحث الواحد
const ROOM_TTL   = 60 * 60 * 1000;     // عمر الغرفة قبل تنظيفها (كما في القواعد)
// 3.6أ (قرار المستخدم 9، 2026-12-06): لا حدّ لانتظار الغرفة — عمرها يتجدّد من لحظة إنشائها ما دامت صفحة صاحبها مفتوحة
// (كان 55 دقيقة ثابتة للخاصة، واللوبي بلا حدّ فيُرفض الانضمام إليه بعد ساعة وصاحبه ينتظر). يبقى حدّ واحد (3.3ج-6، مراجعة
// L3): غرفة لم يتجدّد عمرها 55 دقيقة (صفحة متجمّدة في الخلفية أو بلا شبكة) لا تُجدَّد ولا تُعاد — بعد الساعة يُقرأ رقمها من
// ageCode (وهي جاهزة للتنظيف) والقواعد لا تسمح بالانضمام إليها؛ فصاحب الخاصة يُبلَّغ ويُلغيها
const AGE_STALE_MAX = ROOM_TTL - 5 * 60 * 1000;
// دفعة الثغرات: تجديد عمر الغرفة (نصف عمرها — فلا تقترب من الساعة ما دام أحد ينتظر فيها أو يلعب)
const AGE_RENEW_MS = 30 * 60 * 1000;
const DUO_KIND   = "d";
const multiKind  = (max) => "m" + max;
const openPath   = (kind, rows, code) => `openRooms/${kind}/${rows}/${code}`;
const openEntry  = (uid) => ({ t: serverTimestamp(), u: uid });
// 3.6أ: رقم الحركة في سجل المباراة — أربع خانات فيترتّب السجل بالترتيب الذي لُعب به (القواعد: كل رقم يُكتب مرة)
const moveKey    = (n) => String(n).padStart(4, "0");
// 3.6أ (المراجعة H3): نسخة البروتوكول — صفحة قديمة (بلا نبض ولا نتيجة واحدة) لا تنشئ غرفة ولا تنضم لغرفة جديدة، ولا جديدة
// لقديمة: الغرفة تحمل pv من منشئها، والمنضمّ يكتب نسخته بنفسه (p2pv / players/<أنا>/pv) — القواعد تشترطهما
// 3.6ب: 37 — صفحات 3.6أ لا تكتب الجلسة في النبض والحركة ولا الأدوات في السجل (العائد من صفحة جديدة يحتاجها)
// 3.8أ: 38 — سجل المباراة في log/<الكود> (خارج الغرفة: يُضاف إليه ولا يُمحى منه)، ولكل قيد وقت القاعدة، وكل تغيير في الساعة معه قيده
export const PV = 38;
const LOG_HOLD_MS = 2500;                             // مهلة خبر الخروج قبل الحكم على خط في الجماعي
const logPath = (code) => `log/${code}`;
const isLogNum = (k) => /^\d{4}$/.test(k);          // قيود اللعب مرقّمة؛ وقيود الغياب والعودة a_/b_ (للخادم وحده)
// 3.6أ: معرّف هذه الصفحة (جلسة) — يُكتب مع النبض (3.6ب: الجلسة الواحدة تميّز صفحة قديمة من الحالية)
const SESSION = (() => {
  try { const b = new Uint8Array(8); crypto.getRandomValues(b); return Array.from(b, x => x.toString(16).padStart(2, "0")).join(""); }
  catch { return (Math.random().toString(16).slice(2) + "0000000000000000").slice(0, 16); }
})();
export const pageSession = () => SESSION;
// 3.6ب: معرّف الصفحة السابقة في التبويب نفسه (تحديث الصفحة) — نبضٌ ما زال حديثاً بمعرّفها ليس "مكاناً آخر": هي هذه الصفحة قبل
// التحديث (الخادم لم يمحُ نبضها بعد)، فلا نسأل "انقلها هنا؟" عن تحديث عادي. وفقط إن غادرتها فعلاً (pagehide كتب "غادرت"):
// "تكرار التبويب" ينسخ تخزينه والأصل ما زال يلعب — فذاك مكان آخر يُسأل عنه
const PREV_TAB_SESSION = (() => {
  try {
    const p = sessionStorage.getItem("jz_session"), left = sessionStorage.getItem("jz_left");
    sessionStorage.setItem("jz_session", SESSION); sessionStorage.removeItem("jz_left");
    return p && left === p ? p : null;
  } catch { return null; }
})();
try {
  addEventListener("pagehide", () => { try { sessionStorage.setItem("jz_left", SESSION); } catch {} });
  addEventListener("pageshow", (e) => { if (e && e.persisted) { try { sessionStorage.removeItem("jz_left"); } catch {} } });   // عادت من ذاكرة الرجوع
} catch {}
// 3.6ب (قرار 2026-12-16): تلميح "كنتُ في مباراة" على هذا الجهاز — صفحة تُفتح تُظهر غطاء "جاري الرجوع" بدل القائمة حتى
// تعرف. تلميح عرض فقط (لا يقرؤه الخادم ولا يقرّر شيئاً): قديم أو لحساب آخر = الغطاء يُرفع بعد التحقق. يبقى بعد إغلاق
// التطبيق (localStorage) — فتحه من جديد كالتحديث. ساعتان كحدّ أقصى (الغرفة تُمسح بعد ساعة)
const HINT_KEY = "jz_match", HINT_MAX_MS = 2 * 3600 * 1000;
function setMatchHint(uid) {
  try { localStorage.setItem(HINT_KEY, JSON.stringify({ u: uid, t: Date.now() })); } catch {}
}
// يُمحى تلميح هذا الحساب فقط (مراجعة: جهاز مشترك — صفحة حساب آخر لا تمحو تلميح غيره)
function clearMatchHint(uid) {
  try { const v = JSON.parse(localStorage.getItem(HINT_KEY) || "null"); if (!v || typeof v !== "object" || v.u === uid) localStorage.removeItem(HINT_KEY); }
  catch { try { localStorage.removeItem(HINT_KEY); } catch {} }
}
export function matchHint() {
  try {
    const v = JSON.parse(localStorage.getItem(HINT_KEY) || "null"), age = v && Date.now() - v.t;
    return v && typeof v.u === "string" && typeof v.t === "number" && age >= -60000 && age < HINT_MAX_MS ? v : null;
  } catch { return null; }
}
// 3.6ب (1.18): مفتاح التاريخ لمدخل سجل المواجهات (كما يكتبه _pushGame في auth.js) — الخسارة المؤقتة تحجزه عند البدء
const isSafeHistKey = (k) => typeof k === "string" && /^\d{1,15}$/.test(k);
// محو الخسارة المؤقتة لمؤشر p (مفتاحها h)
const provNull = (uid, p) => {
  if (!p || !isSafeHistKey(p.h)) return {};
  if (p.k === "o" && SAFE_UID(p.o)) return { [`users/${uid}/stats/online/${p.o}/history/${p.h}`]: null };
  if (p.k === "m") return { [`users/${uid}/stats/multi/history/${p.h}`]: null };
  return {};
};
const DORMANT_MSG = "حسابك مفتوح في مكان آخر — حدّث الصفحة لتلعب هنا";
const SAFE_UID = (u) => typeof u === "string" && u.length > 0 && u.length <= 128 && !/[.#$\[\]\/]/.test(u);
// 3.3ج-5ج: التذكرة 30 حرفاً ست عشرية عشوائية (لا تُخمَّن — فلا يحجز غريبٌ تذكرة غيره مسبقاً)، جديدة لكل إنشاء أو إعادة
function newAgeTok() {
  try { const b = new Uint8Array(15); crypto.getRandomValues(b); return Array.from(b, x => x.toString(16).padStart(2, "0")).join(""); }
  catch { let t = ""; while (t.length < 30) t += Math.random().toString(16).slice(2); return t.slice(0, 30); }
}
// مسارات العمر الثلاثة لغرفة — تُكتب مع الغرفة نفسها في كتابة واحدة (القواعد تربطها: التذكرة جديدة ووقتها وقت الخادم بالضبط)
function ageWrites(code, tok = newAgeTok()) {
  return { [`roomAge/${code}`]: { t: serverTimestamp(), k: tok }, [`ageList/${tok}`]: serverTimestamp(), [`ageCode/${tok}`]: code };
}
// محو تذكرة (نصفاها معاً — القواعد لا تسمح بغير ذلك، ولا بمحوها ما دامت تذكرة غرفتها)
const agePairNull = (tok) => (tok ? { [`ageList/${tok}`]: null, [`ageCode/${tok}`]: null } : {});
// وقت الخادم كما يقدّره الجهاز — استعلام التنظيف يُسمح له بما تجاوز الساعة بساعة الخادم لا بساعة الجهاز.
// المستمع يبدأ عند أول تنظيف لا عند تحميل الوحدة (لا اتصال بالخادم قبل أن تحتاجه الصفحة)
let _srvOffset = 0, _srvOffsetPromise = null, _srvKnown = false;
function serverOffsetReady() {
  if (!_srvOffsetPromise) _srvOffsetPromise = new Promise(res => {
    try {
      onValue(ref(db, ".info/serverTimeOffset"), s => {
        const v = s.val(); _srvOffset = typeof v === "number" ? v : 0; _srvKnown = true; res(true);
      }, () => res(false));
    } catch { res(false); }
  });
  return _srvOffsetPromise;
}
const srvNow = () => Date.now() + _srvOffset;

// رفضٌ لقراءة الفهرس أو الأعمار = القواعد المنشورة تقيّم الاستعلام بغير ما صُمّم له: البحث يصير "كلٌّ ينتظر وحده" بصمت —
// فنكتب تحذيراً واحداً يكشفه في الـconsole (مراجعة ج-5ب، M3)
const _warned = new Set();
function warnOnce(what, e) {
  if (_warned.has(what) || !isDenied(e)) return;
  _warned.add(what);
  try { console.warn(`[3.3ج-5ب] رُفضت قراءة ${what} — هل نُشرت القواعد الجديدة؟`, e && (e.code || e.message)); } catch {}
}
// صفحة من مدخلات الفهرس لنوعٍ وحجم، الأقدم أولاً (والتعادل بالرمز كترتيب Firebase). from: آخر مدخل في الصفحة السابقة
// { t, code } — المؤشر بالوقت والرمز معاً: مدخلات كُتبت في كتابة واحدة لها الوقت نفسه بالضبط (مراجعة ج-5ب R3)
async function readOpenRooms(kind, rows, from = null) {
  try {
    const base = ref(db, `openRooms/${kind}/${rows}`);
    const q = from == null ? query(base, orderByChild("t"), limitToFirst(OPEN_LIMIT))
                           : query(base, orderByChild("t"), startAt(from.t, from.code), limitToFirst(OPEN_LIMIT));
    const snap = await get(q);
    const out = [];
    snap.forEach(ch => {
      const v = ch.val();
      if (v && typeof v === "object") out.push({ code: ch.key, t: Number(v.t) || 0, u: typeof v.u === "string" ? v.u : "" });
    });
    return out.sort((a, b) => (a.t - b.t) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  } catch (e) { warnOnce("فهرس الغرف المفتوحة", e); return []; }
}
// مدخلات الفهرس صفحةً صفحة (حتى OPEN_PAGES): مدخلٌ أقدم من ساعة يُتخطّى ويُمحى (القواعد تسمح لأي أحد) — فمدخلات لا
// يُدخلها أحد (لوبي ملأه صاحبه بلاعبين وهميين) لا تحجب الحجم كله إلا ساعة، والصفحات التالية تُرى (مراجعة ج-5ب، H1/L1)
const OPEN_PAGES = 3;
async function* openRoomPages(kind, rows) {
  const known = await Promise.race([serverOffsetReady(), new Promise(res => setTimeout(() => res(false), 1500))]);
  const stale = known ? srvNow() - ROOM_TTL - 120000 : -Infinity;   // بلا وقت الخادم لا نحكم بالقِدم (قد نمحو حديثاً)
  // 3.3ج-6 (مراجعة): القواعد لا تسمح بالانضمام لغرفة عمرها فوق ساعة — مدخلٌ قارب الساعة (عمر غرفته مثله أو أكبر) نتخطّاه
  // بلا محاولة (كانت تُرفض مرتين بتحذيرين) ولا محو (قد تكون ما زالت تُدخل دقيقة أو اثنتين)
  const tooOld = known ? srvNow() - ROOM_TTL + 120000 : -Infinity;
  const seen = new Set();
  let from = null;
  for (let p = 0; p < OPEN_PAGES; p++) {
    const page = await readOpenRooms(kind, rows, from);
    const fresh = page.filter(e => !seen.has(e.code));
    fresh.forEach(e => seen.add(e.code));
    const live = [];
    for (const e of fresh) { if (e.t < stale) dropOpenEntry(kind, rows, e.code); else if (e.t >= tooOld) live.push(e); }
    if (live.length) yield live;
    if (page.length < OPEN_LIMIT || !fresh.length) return;
    from = page[page.length - 1];
  }
}
// مدخلٌ غرفته لم تعد مفتوحة (اختفت/بدأت/أُلغيت/لوبي فارغ): يمحوه من صادفه — القواعد تسمح لأي أحد حينها
function dropOpenEntry(kind, rows, code) {
  try { remove(ref(db, openPath(kind, rows, code))).catch(() => {}); } catch {}
}

// ── تنظيف الغرف القديمة (أكثر من ساعة) — من أعمار الغرف لا من شجرتها (3.3ج-5ب)، بالتذاكر (3.3ج-5ج) ──
// الأقدم أولاً من ageList (تذاكر وأوقات فقط)، ثم رقم الغرفة من ageCode (القواعد لا تسمح به إلا بعد ساعة)، ثم الغرفة وعمرها
// وتذكرتها تُمحى معاً. كان المسح الكامل يمسح أيضاً المنتهية واللوبي الفارغ فوراً: اللوبي الفارغ يمسحه الآن من يصادفه في
// البحث، والمنتهية تُمسح بعد ساعة.
const CLEAN_PAGE = 20, CLEAN_PAGES = 5;
export async function cleanupOldRooms() {
  try {
    const known = await Promise.race([serverOffsetReady(), new Promise(res => setTimeout(() => res(false), 10000))]);
    if (!known) return;                      // بلا وقت الخادم قد نطلب رقم غرفة قبل ساعتها فيُرفض — المرة القادمة
    // صفحات متتالية ما دامت ممتلئة وكلها مُسحت (مراجعة ج-5ب، L2): كل غرفة تترك تذكرة، فلا يتراكم ما لا يُمسح
    for (let p = 0; p < CLEAN_PAGES; p++) {
      let snap;
      try {
        snap = await get(query(ref(db, "ageList"), orderByValue(), endAt(srvNow() - ROOM_TTL - 120000), limitToFirst(CLEAN_PAGE)));
      } catch (e) { warnOnce("أعمار الغرف", e); return; }
      if (!snap.exists()) return;
      const toks = [];
      snap.forEach(ch => { toks.push({ tok: ch.key, t: Number(ch.val()) || 0 }); });
      const done = await Promise.all(toks.map(cleanAgeTok));
      if (toks.length < CLEAN_PAGE || done.some(ok => !ok)) return;
    }
  } catch { /* صامت */ }
}
// تذكرة قديمة: تُمحى مع غرفتها وعمرها — أو وحدها إن لم تعد تذكرة غرفتها (الغرفة أُعيدت بتذكرة جديدة، أو رقمها أُعيد
// استعماله؛ القواعد لا تسمح بمحو تذكرة ما زالت تذكرة غرفتها، ولا بمحو غرفة حديثة). أيّهما أولاً من وقت إنشاء الغرفة الحالية
// (ورقة واحدة — لا تُنزَّل الغرفة): أحدث من التذكرة = ليست تذكرتها. فلا رفض في المعتاد، والثانية احتياط (وقت إنشاء دُفع للأمام)
async function cleanAgeTok({ tok, t }) {
  let code;
  try { code = (await get(ref(db, `ageCode/${tok}`))).val(); } catch { return false; }
  const pair = { [`ageList/${tok}`]: null, [`ageCode/${tok}`]: null };
  if (typeof code !== "string" || !code) return update(ref(db), pair).then(() => true, () => false);   // بقايا بلا رقم
  let born = null;
  try { born = (await get(ref(db, `rooms/${code}/createdAt`))).val(); } catch {}
  // 3.6أ: ونبض لاعبيها (live/<الكود>) — القواعد تسمح بمحوه مع غرفته
  // 2ب: ومدخلها في فهرس المباريات الجارية (القواعد تسمح بمحوه مع غرفته)
  // 3.8أ: وسجل مباراتها (القواعد تسمح بمحوه مع غرفته وحدها)
  const full = { [`rooms/${code}`]: null, [`roomAge/${code}`]: null, [`live/${code}`]: null, [`watch/${code}`]: null, [`log/${code}`]: null, ...pair };
  for (const w of (typeof born === "number" && born > t ? [pair, full] : [full, pair])) {
    try { await update(ref(db), w); return true; } catch (e) { if (!isDenied(e)) return false; }
  }
  return false;
}

// ══ 2ب: فهرس المباريات الجارية watch/<الكود> ══════════════════════
// يكتبه لاعبو المباراة الجارية وحدهم ("إن لم يوجد") حين تبدأ ساعتها، وعند الرجوع إليها: وقت بدء الساعة (ثابت طول المباراة —
// لا يقفز أحد للأعلى)، والنوع والحجم، والأسماء من الملف العام والمقاعد من الغرفة (القواعد تطابقها)، وعدد المشاهدين (يُعرض
// ولا يُرتَّب به — لا يُتحقّق منه). يُمحى حين تنتهي أو تُمحى (لاعبوها، أو أي أحد بعدها، والمنظّف مع الغرفة). الشاشة تقرأ
// أحدث 30 مرتّبة بالوقت (القواعد لا تسمح بالفهرس كله)، ونبض كل مباراة مرة: بلا نبض حديث تُقرأ حالتها — منتهية: يُمحى مدخلها
export const LIVE_LIMIT = 30;
const WATCH_SETTLE_MS = 1500;    // وقت البدء يستقرّ عند الخادم (تأكيد serverTimestamp) قبل قراءته للإدراج
const WATCH_RETRY_MS  = 5000;    // إدراج لم ينجح: يُعاد مع حدث الساعة التالي بعد هذه المهلة
const WATCH_MAX_TRIES = 24;      // نحو دقيقتين من المحاولات لكل مباراة
const LIVE_FRESH_MS = 30_000;     // نبض أحدث من هذا = المباراة حيّة (النبض كل بضع ثوانٍ، والغياب يُحكم بعد 9)
export async function listLiveMatches(limit = LIVE_LIMIT) {
  const snap = await get(query(ref(db, "watch"), orderByChild("t"), limitToLast(Math.min(limit, LIVE_LIMIT))));
  const out = [];
  snap.forEach(ch => { const v = ch.val(); if (v && typeof v === "object") out.push({ code: ch.key, ...v }); });
  return out;
}
export async function getLiveEntry(code) {
  try { const s = await get(ref(db, `watch/${code}`)); return s.exists() ? { code, ...s.val() } : null; } catch { return null; }
}
// حيّة؟ نبض حديث لأي مقعد — وإلا حالة الغرفة: منتهية أو ممسوحة → مدخلها يُمحى (القواعد تسمح لأي أحد) و"gone"؛ جارية بلا نبض
// (صفحات لاعبيها أُغلقت) → "stale": تُخفى ولا تُمحى (لا يمحو غريب مدخل مباراة جارية)
export async function liveMatchState(code) {
  try {
    const lv = (await get(ref(db, `live/${code}`))).val();
    const now = srvNow();
    if (lv && typeof lv === "object" && Object.values(lv).some(b => b && typeof b.t === "number" && now - b.t < LIVE_FRESH_MS)) return "alive";
  } catch {}
  let st = null;
  try { st = (await get(ref(db, `rooms/${code}/status`))).val(); } catch { return "stale"; }
  if (st === "playing") return "stale";
  try { remove(ref(db, `watch/${code}`)).catch(() => {}); } catch {}
  return "gone";
}

// 2ب: قائمة أصدقائي (معرّف → اسم) — "منهم X من صحابك" ومباريات أصدقائي في الشاشة؛ وحضور صديق (لكوده)
export async function readMyFriends() {
  const me = getCurrentUser()?.uid;
  if (!me) return {};
  try { const v = (await get(ref(db, `users/${me}/friends`))).val(); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
export async function readPresenceOnce(uid) {
  try { return (await get(ref(db, `users/${uid}/presence`))).val(); } catch { return null; }
}

export class OnlineManager {
  constructor() {
    this.roomCode  = null;
    this.playerNum = null;
    this._unsubs   = [];
    this._cbMove   = null;
    this._cbJoined = null;
    this._cbLeft   = null;
    this._gameStarted = false; // ✅ منع تشغيل اللعبة أكثر من مرة
    this._lastMoveKey = null;  // ✅ منع تطبيق نفس الحركة مرتين
    this._logQ = [];           // قيود السجل التي تنتظر اللوحة أو الحكم
    this._serverOffset = 0;    // فرق توقيت الجهاز عن Firebase
    this._cbClock = null;      // مستمع الساعة المركزية
    this._lastClock = null;    // آخر حالة ساعة (تفادي فقدان الأولى)
    this._cbApproval = null;   // مستمع جولة الموافقة
    this._lastApproval = null;
    // ── حالة التعدد (3-4 لاعبين) ──
    this._isMulti     = false;
    this._cbLobby     = null;  // تحديث قائمة اللاعبين في اللوبي
    this._cbMultiStart= null;  // بدء المباراة المتعددة
    this._cbPlayerLeft= null;  // خروج لاعب (تعدد)
    this._leaving     = false; // انسحاب من مباراة جماعية جارٍ: لا كتابة على مقعدي حتى يُحسم (v35.7)
    this._leavePromise = null; // المغادرة الجارية (نقرة ثانية تنتظرها)
    this._rearmPending = false; // عدنا للاتصال ومقعدي لم يظهر بعد: التسليح مع أول لقطة تُظهره
    // ── الثنائي: البحث والانضمام الذرّي (v35.8 — الخطوة 1.3) ──
    this._duoSearchSeq = 0;     // رقم جلسة البحث العشوائي: الإلغاء (أو المغادرة) يُبطل بحثاً ما زال جارياً
    this._duoPublic   = false;  // غرفتي الثنائية عامة (بحث عشوائي) لا بالكود — لإعادة فتحها كما كانت
    this._reopeningCode = null; // إعادة فتح غرفتي جارية (منضمّ ألغى بحثه بلحظة انضمامه)
    this._duoHostData = null;   // بيانات إنشاء غرفتي المنتظرة — لإعادتها إن اختفت وأنا أنتظر فيها
    this._restoringCode = null; // إعادة غرفتي المختفية جارية
    this._ageTok = null;        // 3.3ج-5ج: تذكرة عمر غرفتي الثنائية المنتظرة { code, tok } — تُمحى مع الإعادة والإلغاء
    this._ageTimer = null;      // دفعة الثغرات: تجديد عمر الغرفة كل 30 دقيقة أثناء المباراة
    this._ageAt = 0;            // 3.6أ: آخر كتابة ناجحة لعمر غرفتي (ساعة الجهاز — للمدة فقط): إنشاء أو تجديد أو إعادة
    this._ageWaiting = null;    // 3.6أ: التجديد يعمل وغرفتي تنتظر (رمزها) — لا حين انتهت مباراتها
    this._ageMine = null;       // هل التجديد عليّ الآن؟ (يُحسب عند كل دورة)
    this._multiOpen = null;     // 3.6أ: مدخل لوبيي الجماعي العام في الفهرس { kind, rows, code, uid } — يتجدّد وقته مع العمر
    this._cbHostExpired = null; // الواجهة: انتهت مدة انتظار غرفتي الخاصة
    // ── 3.6أ: الحضور في المباراة ──
    this._moveN = 0;            // رقم الحركة التالية في سجل المباراة (من السجل نفسه)
    this._liveCode = null;      // مباراة أنبض فيها (رمزها) ومقعدي
    this._liveSeat = null;
    this._beatTimer = null;
    this._absTimer = null;
    this._liveUnsubs = [];
    this._live = {};            // آخر نبض لكل مقعد { t, s }
    this._lastBeatT = {};       // آخر وقت نبض عرفناه لكل مقعد (يبقى بعد محو نبضه)
    this._missingSince = {};    // متى اختفى نبض مقعد (ساعة الجهاز)
    this._awayMap = {};         // rooms/<الكود>/away
    this._matchResult = null;   // rooms/<الكود>/result
    this._beatOkAt = 0;         // آخر نبض لي أكّده الخادم (ساعة الجهاز)
    this._onlineSince = 0;      // متى عاد الاتصال (لا حكم بغياب أحد قبل أن تصل حالة حديثة)
    this._firstSeen = {};       // أول مرة رأيتُ فيها شرطاً لمقعد (مَن ليس المكلَّف يكتب بعد مهلة)
    this._inflight = {};        // كتابة جارية لشرطٍ (لا نكرّرها)
    this._cbAway = null;
    this._cbResult = null;
    // ── 3.6ب: الجلسة الواحدة ومؤشر المباراة (العودة من صفحة جديدة) ──
    this._sessionTaken = false; // كتبت هذه الصفحة users/<أنا>/session بمعرّفها
    this._sessionUnsub = null;
    this._takeP = null;         // أخذ الجلسة الجاري (لا نكتبها مرتين بلحظة واحدة)
    this._cbSessionLost = null; // الواجهة: صفحة أخرى أخذت الجلسة
    this._dormant = false;      // فقدت الجلسة: لا كتابة ولا اتصال بعدها
    this._matchPtr = null;      // { c, s, m, h, k, o } مؤشر مباراتي الجارية (k: نوع الخسارة المؤقتة 'o'|'m'، o: الخصم)
  }

  // ══ إنشاء غرفة ══════════════════════════════════════════════
  async createRoom(cfg, name) {
    if (!this._sessionTaken || this._dormant) await this.ensureSession();   // 3.6ب (3.9): صفحة واحدة فعّالة للحساب
    const leaveSeq = this._duoSearchSeq;   // كل مغادرة تزيده فوراً — نعرف به إن غادرنا أثناء الإنشاء (v35.9)
    let code;
    for (let attempt = 1; ; attempt++) {
      code = genCode();
      this.roomCode  = code;
      this.playerNum = 1;
      this._gameStarted = false;
      this._duoPublic = false;
      this._lastRoom = null;          // لا لقطة من غرفة سابقة (تُقرأ لإبلاغ "انتهت" المبكر)

      // أمر المسح عند الانقطاع قبل الإنشاء (v35.8) — كما في البحث العشوائي: لا غرفة منتظرة بلا صاحب
      try { onDisconnect(ref(db, `rooms/${code}`)).remove().catch(() => {}); } catch {}
      this._duoHostData = {
        cfg:       { rows: cfg.rows, cols: cfg.cols },
        p1name:    name,
        p1uid:     getCurrentUser()?.uid || "",
        pv:        PV,
      };
      const ageTok = newAgeTok();
      this._ageTok = { code, tok: ageTok };
      try {
        // 3.3ج-5ب: الغرفة وعمرها (للتنظيف) في كتابة واحدة
        await update(ref(db), {
          [`rooms/${code}`]: {
            cfg:       { rows: cfg.rows, cols: cfg.cols },
            status:    "waiting",
            p1name:    name,
            p1uid:     getCurrentUser()?.uid || "",
            p2name:    "",
            p2uid:     "",
            createdAt: serverTimestamp(),
            move:      { key: "", by: 0, seq: 0 },
            pv:        PV,
          },
          ...ageWrites(code, ageTok),
        });
        this._ageAt = Date.now();
        break;
      } catch (e) {
        // رقم مأخوذ (3.3ب-1): لا نمسّ غرفة غيري بأمر انقطاع — ونجرّب رقماً آخر (ما لم نغادر في الأثناء)
        try { onDisconnect(ref(db, `rooms/${code}`)).cancel().catch(() => {}); } catch {}
        if (!isDenied(e)) throw e;
        if (this.roomCode !== code || this._duoSearchSeq !== leaveSeq) return code;   // غادرنا في الأثناء (كما بعد الإنشاء)
        if (attempt >= CODE_TRIES) throw new Error("تعذّر إنشاء الغرفة — حاول مجدداً");
      }
    }
    // تُركت أثناء إنشائها (قبول دعوة صديق بنفس اللحظة — v35.9): ألغتها المغادرة ذرّياً، فلا مستمعين لها
    // (كانت تُسجَّل فوق الغرفة التالية وتُفصل معها فقط)
    if (this.roomCode !== code || this._duoSearchSeq !== leaveSeq) return code;
    // ونسلّحه مرة ثانية بعد الإنشاء (مراجعة v35.8): انقطاع لحظي والإنشاء في الطريق يستهلك الأمر الأول عند
    // الخادم (يمسح غرفة لم تُنشأ بعد)، ثم يُعاد إرسال الإنشاء بعد العودة فتبقى غرفة بلا أمر مسح. التكرار لا يضر.
    try { onDisconnect(ref(db, `rooms/${code}`)).remove().catch(() => {}); } catch {}
    // 3.6أ (قرار 9): عمرها يتجدّد وهي تنتظر، ما دامت الصفحة مفتوحة — لا حدّ 55 دقيقة (انظر AGE_STALE_MAX)
    this._startAgeRenewal(code, () => true, { now: false, waiting: true });

    this._listenForPlayer2(code);
    this._listenForMoves(code);
    this._listenClock(code);
    this._watchServerOffset();
    this._listenForRestart(code);
    this._monitorConnection();
    this._listenSpectators(code);
    return code;
  }

  // ══ الانضمام ════════════════════════════════════════════════
  async joinRoom(code, name) {
    if (!this._sessionTaken || this._dormant) await this.ensureSession();
    const snap = await get(ref(db, `rooms/${code}`));
    if (!snap.exists())             throw new Error("الغرفة غير موجودة!");
    const room = snap.val();
    if (room.status !== "waiting")  throw new Error("الغرفة ممتلئة أو انتهت!");
    if (room.pv !== PV) throw new Error("هذه الغرفة من نسخة أخرى من اللعبة — اطلب من صاحبها تحديث الصفحة (أو حدّثها أنت)");

    // ذرّياً (v35.8): لا ندخل إلا غرفة ما زالت تنتظر وحدها — منضمّان بنفس اللحظة: واحد فقط يدخل،
    // وغرفة ألغاها صاحبها للتوّ لا "تُبعث" بكتابتنا غرفةً شبحية بلا منشئ (كانت كتابة عمياء فوق ما قرأناه)
    const info = {};
    const joined = await this._joinDuoAtomic(code, name, getCurrentUser()?.uid || "", null, false, info);
    if (!joined) throw new Error(info.unknown ? "تعذّر الانضمام بسبب انقطاع الاتصال — حاول مجدداً" : "الغرفة ممتلئة أو انتهت!");

    this.roomCode  = code;
    this.playerNum = 2;
    this._gameStarted = false;
    this._lastRoom = null;

    // 3.6أ: الانقطاع لا ينهي المباراة بأمر عند الخادم (كان droppedN فوراً — انقطاع لحظي على الجوال يخسرها): نبضه يُمحى،
    // وله مهلة عودة، والنتيجة تكتبها صفحة حاضرة بعدها وتتحقق منها القواعد (startMatchLive)
    this._listenForMoves(code);
    this._listenClock(code);
    this._watchServerOffset();
    this._listenForOpponentLeave(code);
    this._listenForRestart(code);
    this._monitorConnection();
    this._listenSpectators(code);
    return { cfg: joined.cfg, p1name: joined.p1name, p1uid: joined.p1uid };
  }

  // ══ مطابقة عشوائية (زي السنوكر) ═══════════════════════════════
  // تبحث عن خصم ينتظر؛ إن وُجد تنضم إليه، وإلا تنشئ غرفة عامة وتنتظر.
  // v35.8 (الخطوة 1.3): الانضمام بمعاملة ذرّية — منضمّان بنفس اللحظة لنفس المنتظر: واحد يدخل والآخر يجرّب
  // غيره أو ينشئ غرفته (كانا يدخلان معاً: كتابة عمياء، والمنتظر يرى خصماً واحداً). والبحث جلسة يُبطلها الإلغاء:
  // ضغط "إلغاء" أثناء البحث نفسه (قبل أن يكتمل) لا ينتهي بغرفة منتظرة ولا بمباراة لمن ألغى.
  // يرجع { role: "guest" | "host" | "cancelled" }
  async findRandomMatch(cfg, name) {
    const seq = ++this._duoSearchSeq;
    const alive = () => seq === this._duoSearchSeq;
    if (!this._sessionTaken || this._dormant) { await this.ensureSession(); if (!alive()) return { role: "cancelled" }; }
    const myUid = getCurrentUser()?.uid || "";
    // الغرف العامة المنتظرة بنفس الحجم، الأقدم أولاً (أطولهم انتظاراً أحقّهم) — من فهرس الغرف المفتوحة (3.3ج-5ب)
    const candidates = [];
    for await (const page of openRoomPages(DUO_KIND, cfg.rows)) {
      for (const e of page) if (e.u !== myUid && candidates.length < JOIN_TRIES) candidates.push(e.code);
      if (candidates.length >= JOIN_TRIES || !alive()) break;
    }
    if (!alive()) return { role: "cancelled" };

    for (const joinCode of candidates) {
      const info = {};
      const joined = await this._joinDuoAtomic(joinCode, name, myUid, cfg.rows, true, info);
      if (!alive()) {
        // ألغينا البحث والمعاملة في الطريق فاعتُمد انضمامنا: نلغي المباراة قبل بدئها (لا تُحسب لأحد) —
        // لا نتركه يلعب وحده أمام خصم ألغى (المنتظر يعيد فتح غرفته إن لم يكن بدأ)
        if (joined) this._abortDuoMatch(joinCode, 2, myUid);
        return { role: "cancelled" };
      }
      // مدخلٌ غرفته لم تعد مفتوحة (اختفت أو بدأت أو أُلغيت) — أو دخلناها نحن الآن: يُمحى من الفهرس
      // (لا تصلح لهذا الحجم أيضاً: القواعد تعدّ الحجم من شروط "مفتوحة" — مراجعة ج-5ب H1)
      if (joined || ("room" in info && !this._duoJoinable(info.room, "", cfg.rows, true))) dropOpenEntry(DUO_KIND, cfg.rows, joinCode);
      if (!joined) continue;          // سبقنا غيرنا إليها، أو أُلغيت، أو تغيّرت — التالية
      this.roomCode  = joinCode;
      this.playerNum = 2;
      this._gameStarted = false;
      this._duoPublic = false;
      this._lastRoom = null;
      // 3.6أ: لا أمر إنهاء عند الانقطاع — انظر joinRoom
      this._listenForMoves(joinCode);
      this._listenClock(joinCode);
      this._watchServerOffset();
      this._listenForOpponentLeave(joinCode);
      this._listenForRestart(joinCode);
      this._monitorConnection();
      this._listenSpectators(joinCode);
      return { role: "guest", code: joinCode, cfg: joined.cfg,
               p1name: joined.p1name, p1uid: joined.p1uid };
    }

    // لا يوجد خصم — ننشئ غرفة عامة وننتظر
    let code;
    for (let attempt = 1; ; attempt++) {
      code = genCode();
      this.roomCode  = code;
      this.playerNum = 1;
      this._gameStarted = false;
      this._duoPublic = true;
      this._lastRoom = null;
      // أمر المسح عند الانقطاع **قبل** إنشاء الغرفة (v35.8): الخادم ينفّذ طلبات الاتصال بترتيبها — فلو أُغلقت الصفحة
      // بعد وصول الإنشاء لا تبقى غرفة منتظرة بلا صاحب (كان يُسجَّل بعده، فتضيع لحظة بينهما يدخلها باحث ويعلق)
      try { onDisconnect(ref(db, `rooms/${code}`)).remove().catch(() => {}); } catch {}
      // ومدخل الفهرس معها (3.3ج-5ب): صفحة أُغلقت وهي تنتظر لا تترك مدخلاً يدلّ الباحثين على غرفة ممسوحة
      const openP = openPath(DUO_KIND, cfg.rows, code);
      try { onDisconnect(ref(db, openP)).remove().catch(() => {}); } catch {}
      this._duoHostData = { cfg: { rows: cfg.rows, cols: cfg.cols }, public: true, p1name: name, p1uid: myUid, pv: PV };
      this._openEntry = { kind: DUO_KIND, rows: cfg.rows, code };
      const ageTok = newAgeTok();
      this._ageTok = { code, tok: ageTok };
      try {
        // الغرفة وعمرها ومدخلها في الفهرس في كتابة واحدة (3.3ج-5ب) — لا غرفة عامة لا يجدها أحد، ولا مدخل بلا غرفة
        await update(ref(db), {
          [`rooms/${code}`]: {
            cfg:       { rows: cfg.rows, cols: cfg.cols },
            status:    "waiting",
            public:    true,           // غرفة مطابقة عشوائية
            p1name:    name,
            p1uid:     myUid,
            p2name:    "", p2uid: "",
            createdAt: serverTimestamp(),
            move:      { key: "", by: 0, seq: 0 },
            pv:        PV,
          },
          ...ageWrites(code, ageTok),
          [openP]: openEntry(myUid),
        });
        this._ageAt = Date.now();
        break;
      } catch (e) {
        // رقم مأخوذ (3.3ب-1) — كما في createRoom
        try { onDisconnect(ref(db, `rooms/${code}`)).cancel().catch(() => {}); } catch {}
        try { onDisconnect(ref(db, openP)).cancel().catch(() => {}); } catch {}
        if (this._openEntry && this._openEntry.code === code) this._openEntry = null;
        if (!isDenied(e)) throw e;
        if (this.roomCode !== code || !alive()) return { role: "cancelled" };   // أُلغي البحث في الأثناء
        if (attempt >= CODE_TRIES) throw new Error("تعذّر إنشاء الغرفة — حاول مجدداً");
      }
    }
    // أُلغي البحث أثناء الإنشاء: الإلغاء رأى الغرفة (roomCode ضُبط قبل الكتابة) وحذفها ذرّياً بعد وصولها
    // (وأمر انقطاعها يبقى مسلّحاً حتى يُحسم الحذف) — لا مستمعين لغرفة لم تعد لنا
    if (!alive()) return { role: "cancelled" };
    // ونسلّح أمر المسح مرة ثانية بعد الإنشاء (مراجعة v35.8): انقطاع لحظي والإنشاء في الطريق يستهلك الأمر الأول
    // عند الخادم، ثم يُعاد إرسال الإنشاء بعد العودة فتبقى غرفة بلا أمر مسح. التكرار لا يضر.
    try { onDisconnect(ref(db, `rooms/${code}`)).remove().catch(() => {}); } catch {}
    try { onDisconnect(ref(db, openPath(DUO_KIND, cfg.rows, code))).remove().catch(() => {}); } catch {}
    // 3.6أ (قرار 9): عمرها ومدخلها في الفهرس يتجدّدان وهي تنتظر — كانت تختفي من البحث بعد ساعة وصاحبها ينتظر
    this._startAgeRenewal(code, () => true, { now: false, waiting: true });
    this._listenForPlayer2(code);
    this._listenForMoves(code);
    this._listenClock(code);
    this._watchServerOffset();
    this._listenForOpponentLeave(code);
    this._listenForRestart(code);
    this._monitorConnection();
    this._listenSpectators(code);
    return { role: "host", code };
  }

  // إلغاء انتظار المطابقة العشوائية (v35.8: ذرّي، ولا يسحب من ألغى لمباراة)
  // الترتيب هو الحل، وكله في اللحظة نفسها بلا أي انتظار: (1) نُبطل البحث الجاري، (2) نبدأ معاملة الغرفة
  // والمستمعون ما زالوا متصلين — ذاكرتها دافئة فتُعتمد من أول رحلة (بعد فصلهم كانت تبدأ بذاكرة باردة فتحتاج
  // رحلتين، وإغلاق الصفحة بينهما ترك غرفة "تنتظر" بلا صاحب — مراجعة v35.8): تنتظر وحدها → تُحذف؛ سبقنا منضمّ
  // بلحظة → تُلغى مباراته قبل بدئها (لا تُحسب)، (3) نفصل كل المستمعين — فلا لقطة "انضمّ خصم" تصل بعد الضغط
  // تبدأ لنا مباراة. لا ننتظر المعاملة: بلا شبكة كانت ستعلّق زر الإلغاء (تكمل وحدها وتُعاد إن ضاع ردّها،
  // وأمر المسح عند الانقطاع يبقى مسلّحاً حتى تُحسم — إغلاق الصفحة قبلها يحذف الغرفة عند الخادم)
  async cancelRandomMatch() {
    this._duoSearchSeq++;
    // بدأت المباراة فعلاً (نقرة متأخرة)، أو انضممنا كخصم: لا "إلغاء" لمباراة قائمة — الخروج منها انسحاب.
    // (والغرف الجماعية لها مسارها: leaveRoom — هذا للبحث الثنائي وحده)
    if (this._gameStarted || this.playerNum === 2 || this._isMulti) return;
    const code = this.roomCode, wasHost = this.playerNum === 1;
    if (code && wasHost) this._cancelDuoHosting(code);
    this._dropMyOpen();   // 3.3ج-5ب: مدخل غرفتي في الفهرس (صاحبه يمحوه دائماً)
    this._unsubs.forEach(u => u());
    this._unsubs = [];
    this._lastRoom = null;
    this._cbJoined = null;
    this.roomCode = null; this.playerNum = null;
  }

  // ── أدوات الانضمام والإلغاء الذرّيين للثنائي (v35.8) ──
  // غرفة ثنائية يمكن دخولها الآن: تنتظر، بلا خصم، لها منشئ وإعدادات (غرفة شبحية بلا منشئ لا تُدخل)
  // rows: حجم مطلوب (null = أي حجم، للغرفة بالكود)، publicOnly: العشوائي لا يدخل غرف الأكواد ولا غرفه هو
  _duoJoinable(room, myUid, rows, publicOnly) {
    if (!room || typeof room !== "object" || room.multi === true) return false;
    if (room.status !== "waiting" || room.p2uid || !room.cfg || room.p1name == null) return false;
    // ما ترفضه قاعدة الانضمام (3.3ب-2) ولا يُدخل: علامات نهاية أو مقاعد جماعية في غرفة "تنتظر" (مراجعة ج-5ب R1)
    if (room.players || room.abortedBy != null || room.leftBy != null || room.dropped1 != null || room.dropped2 != null) return false;
    if (rows != null && Number(room.cfg.rows) !== Number(rows)) return false;
    if (publicOnly && (room.public !== true || room.p1uid === myUid)) return false;
    return true;
  }
  // يرجع الغرفة كما اعتمدها الخادم بعد انضمامنا، أو null (سبقنا غيرنا / أُلغيت / لا تصلح).
  // مراجعة v35.8: رفضُ المعاملة لا يعني أننا لم ننضم — انقطاع بعد إرسالها يُسقط ردّها وقد اعتمدها الخادم،
  // فيبدأ المنتظر مباراة أمام خصم يظن أنه لم ينضم (ينتظر بنك وقته كاملاً، أو يخسر إن خرج). النتيجة إذن
  // غير معروفة: لا نبني عليها مباراة (قد نعود بعد دقائق لمباراة انتهت)، ونلغيها قبل بدئها إن كانت اعتُمدت
  // (abortedBy: 2 — تُعاد المحاولة بعد عودة الاتصال): المنتظر يعيد فتح غرفته، أو يرى "ألغى الخصم… لم تُحسب".
  // info.unknown = true في هذه الحالة (لرسالة الغرفة بالكود)
  async _joinDuoAtomic(code, name, myUid, rows, publicOnly, info = {}) {
    try {
      const res = await txnAsJoiner(`rooms/${code}`, (room) => {
        // ذاكرة محلية باردة: null لا يُلغي — الخادم يرفضه إن كانت الغرفة موجودة فتُعاد بقيمتها الحقيقية
        // (ولو غير موجودة فعلاً: لا شيء يُكتب، والنتيجة فارغة = لم ننضم). وإن رفضته القواعد: txnAsJoiner
        if (room === null) return null;
        if (!this._duoJoinable(room, myUid, rows, publicOnly)) return;
        if (room.pv !== PV) return;     // 3.6أ: غرفة صفحة أقدم (أو أحدث) — لا نلعب معاً (ومدخلها في الفهرس يبقى لصفحاتها)
        return { ...room, p2name: name, p2uid: myUid, p2pv: PV, status: "playing", public: false };
      });
      const v = res && res.committed && res.snapshot ? res.snapshot.val() : null;
      // الغرفة كما هي عند الخادم بعد المحاولة (3.3ج-5ب): مدخل فهرسٍ غرفته لم تعد مفتوحة يُمحى. ورفضُ القواعد للمحاولتين
      // (الدافئة على قيمة الخادم) = لا يُدخلها أحد — وشرط "مفتوحة" في الفهرس أشدّ من شرط الانضمام، فمحو مدخلها مسموح (مراجعة R2)
      if (res && (res.snapshot || res.committed)) info.room = res.snapshot ? res.snapshot.val() : null;
      if (res && res.denied) info.room = null;
      return (v && v.status === "playing" && v.p2uid === myUid) ? v : null;
    } catch {
      info.unknown = true;
      this._abortDuoMatch(code, 2, myUid);
      return null;
    }
  }
  // معاملة على غرفة تُعاد إن رُفضت (انقطاع ضيّع ردّها، أو ألغتها كتابة محلية): ننتظر الاتصال ثم نعيدها —
  // دالة التحديث تقرّر من جديد على قيمة الخادم الحقيقية، فالإعادة آمنة (مراجعة v35.8: عمليات الإلغاء والإعادة
  // كانت محاولة واحدة؛ ضياع ردّها ترك منتظراً أمام خصم غائب أو في غرفة منتهية). المحاولة الأولى تبدأ في اللحظة
  // نفسها (قبل أي انتظار) — فتقرأ ذاكرة الغرفة كما هي الآن. يرجع نتيجة المعاملة، أو null بعد استنفاد المحاولات.
  // (3.6أ — إعادة المراجعة R3: لاعب لا يمحو غرفة مباراة جارية. معاملة بذاكرة باردة تبدأ بتخمين فارغ فتقترح "امسح الغرفة"،
  //  وخادمٌ يقيّم القواعد قبل البصمة يرفضها بدل أن يردّها قديمة — فبعد رفضٍ نُدفئ الذاكرة بمستمع مؤقت كما في txnAsJoiner)
  async _roomTxnReliably(code, update, tries = 6) {
    let denied = false;
    for (let i = 0; i < tries; i++) {
      let unsub = null;
      try {
        if (denied) await new Promise(res => { unsub = onValue(ref(db, `rooms/${code}`), () => res(), () => res()); });
        return await runTransaction(ref(db, `rooms/${code}`), update, { applyLocally: false });
      } catch (e) { denied = isDenied(e); } finally { try { unsub && unsub(); } catch {} }
      await this._waitOnline();
      await new Promise(res => setTimeout(res, 300 * (i + 1)));
    }
    return null;
  }
  // المضيف يلغي غرفة لم يبدأ فيها مباراة: تنتظر وحدها → تُحذف؛ دخلها منضمّ بلحظة الإلغاء → مباراته تُلغى
  // قبل بدئها (abortedBy: 1 — لا فوز له ولا خسارة لأحد). بلا انتظار: يكمل وحده ولو بلا شبكة.
  // أمر المسح عند الانقطاع يبقى مسلّحاً حتى تُحسم المعاملة (مراجعة v35.8): كان يُلغى أولاً — فإغلاق الصفحة
  // قبل وصول الحذف ترك غرفة "تنتظر" عامة بلا صاحب يدخلها الباحث التالي ويعلق بلا خصم. المسح بعد الحسم لا يضر
  // (غرفة محذوفة أو ملغاة)، ثم نلغيه كي لا يمسّ غرفةً جديدة بالرمز نفسه لاحقاً.
  _cancelDuoHosting(code) {
    // صاحب الغرفة كما أنشأها (مراجعة v35.9): تسجيل الخروج أثناء الانتظار يجعل المستخدم الحالي null فلا تُعرف
    // غرفته — كانت تبقى "تنتظر" بلا صاحب وبلا أمر مسح، ويدخلها صديقه إلى مباراة لا أحد فيها
    const myUid = this._duoHostData?.p1uid || getCurrentUser()?.uid || "";
    const task = this._roomTxnReliably(code, (room) => {
      if (room === null) return null;
      if (isOrphanRoomNode(room)) return null;               // بقايا بلا صاحب حلّت مكان غرفتي: نمسحها معها
      if ((room.p1uid || "") !== myUid) return;            // ليست غرفتي (لا نمسّ غيرها)
      if (room.status === "waiting" && !room.p2uid) return null;
      // منضمّ ألغى بحثه بلحظة انضمامه (abortedBy: 2) وإعادة فتحها في الطريق: نحذفها أيضاً — وإلا عادت
      // "تنتظر" بعد مغادرتنا (المعاملة الأولى تقرأ ذاكرتنا "منتهية" فيرفضها الخادم وتُعاد بقيمته "تنتظر").
      // ومثلها "منتهية" بلا خصم (كتابة شاردة من منضمّ سابق — نفس شرط إعادة الفتح، مراجعة v35.8 الرابعة)
      if (room.status === "finished" && (room.abortedBy === 2 || !room.p2uid)) return null;
      if (room.status === "playing" && room.p2uid && !room.abortedBy)
        return { ...room, status: "finished", abortedBy: 1 };
      return;
    });
    task.then(res => {
      if (res) { try { onDisconnect(ref(db, `rooms/${code}`)).cancel().catch(() => {}); } catch {} }
      // 3.3ج-5ج: غرفتي حُذفت فعلاً — عمرها وتذكرتها معها (كانت تبقى ساعة حتى ينظّفها غيري)
      if (res && res.committed && res.snapshot && res.snapshot.val() === null && this._ageTok && this._ageTok.code === code) {
        const tok = this._ageTok.tok; this._ageTok = null;
        try { update(ref(db), { [`roomAge/${code}`]: null, ...agePairNull(tok) }).catch(() => {}); } catch {}
      }
    }).catch(() => {});
    return task;
  }
  // انضممنا ثم تبيّن أننا ألغينا البحث (أو ضاع رد انضمامنا): مباراتنا تُلغى قبل بدئها (abortedBy: 2) —
  // المنتظر يعيد فتح غرفته إن لم يكن بدأ، أو يرى "ألغى الخصم قبل أن تبدأ المباراة — لم تُحسب"
  _abortDuoMatch(code, seat, myUid) {
    return this._roomTxnReliably(code, (room) => {
      if (room === null) return null;
      if (room.status !== "playing" || room.abortedBy || (room["p" + seat + "uid"] || "") !== myUid) return;
      return { ...room, status: "finished", abortedBy: seat };
    }).catch(() => {});
  }
  // المنضمّ ألغى بحثه بلحظة انضمامه قبل أن نبدأ: نعيد فتح غرفتنا كما كانت ونكمل الانتظار بلا أثر.
  // فقط ما دمنا ننتظر فيها (المحاولة تُعاد بعد عودة الاتصال — لا نعيد فتح غرفة ألغيناها في الأثناء)
  _reopenDuoRoom(code) {
    if (this._reopeningCode === code) return;
    this._reopeningCode = code;
    const pub = this._duoPublic;
    const myUid = getCurrentUser()?.uid || "";
    this._roomTxnReliably(code, (room) => {
      if (room === null) return null;
      if (!this._stillHostingDuo(code)) return;
      // غرفتي أنا فقط (مراجعة v35.8 الرابعة): عقدة بلا صاحب تعيدها _restoreDuoRoom كاملة، وغرفة غيري لا نمسّها
      if ((room.p1uid || "") !== myUid) return;
      if (room.status !== "finished" || !(room.abortedBy === 2 || !room.p2uid)) return;
      // نمسح كل علامات نهاية لم تبدأ عندنا (كي لا تقرأها مباراة لاحقة في الغرفة كخروج خصم)
      const { abortedBy, dropped1, dropped2, leftBy, vanished, ...rest } = room;
      return { ...rest, status: "waiting", p2name: "", p2uid: "", ...(pub ? { public: true } : {}) };
    }).then(res => {
      // 3.3ج-5ب: غرفتي العامة عادت تنتظر — مدخلها في الفهرس من جديد (مُحي حين دخلها المنضمّ الذي ألغى)
      const v = res && res.committed && res.snapshot ? res.snapshot.val() : null;
      // 3.3ج-6 (مراجعة): غرفة قارب عمرها الساعة لا تُفهرس من جديد — القواعد لا تسمح بمدخل لغرفة عمرها فوق ساعة (كتابة مرفوضة
      // بتحذير)، ولا يدخلها أحد بعد الساعة أصلاً. 3.6أ: العمر من آخر تجديد لا من الإنشاء (الغرفة تنتظر بلا حدّ وعمرها يتجدّد)
      const nearTtl = this._ageAt > 0 && Date.now() - this._ageAt > ROOM_TTL - 120000;
      if (pub && v && v.status === "waiting" && this._stillHostingDuo(code) && !nearTtl) this._putMyOpen(DUO_KIND, v.cfg && v.cfg.rows, code);
    }).catch(() => {}).finally(() => { if (this._reopeningCode === code) this._reopeningCode = null; });
  }
  // ما زلت أنتظر في غرفتي الثنائية هذه (لم تبدأ مباراة، ولم ألغِ)
  _stillHostingDuo(code) {
    return this.roomCode === code && this.playerNum === 1 && !this._gameStarted && !this._isMulti && !this.isSpectator;
  }
  // ── مدخل غرفتي في فهرس الغرف المفتوحة (3.3ج-5ب) ──
  // كتابته (بعد إعادة فتح غرفتي أو إعادتها) مع أمر محوه عند الانقطاع — الأمر أولاً كالإنشاء
  _putMyOpen(kind, rows, code) {
    if (rows == null) return;
    const p = openPath(kind, rows, code);
    this._openEntry = { kind, rows, code };
    try { onDisconnect(ref(db, p)).remove().catch(() => {}); } catch {}
    try { set(ref(db, p), openEntry(getCurrentUser()?.uid || "")).catch(() => {}); } catch {}
  }
  // محوه (بدأت المباراة، أو ألغيت): المحو ثم إلغاء أمر الانقطاع — بالترتيب على الاتصال نفسه، فصفحة أُغلقت بينهما يمحوه أمرها
  _dropMyOpen() {
    const e = this._openEntry; this._openEntry = null;
    if (!e) return;
    const p = openPath(e.kind, e.rows, e.code);
    try { remove(ref(db, p)).catch(() => {}); } catch {}
    try { onDisconnect(ref(db, p)).cancel().catch(() => {}); } catch {}
  }
  // غرفتي اختفت وأنا أنتظر فيها: نعيدها كما كانت بعد عودة الاتصال (مراجعة v35.8).
  // السبب الأشيع: انقطاع لحظي (الجوال) — الخادم ينفّذ أمر "امسح الغرفة" المسجّل لإغلاق الصفحة، والصفحة ما زالت
  // مفتوحة تنتظر، فلا يجدها باحث ولا صديق معه الكود ("الغرفة غير موجودة!") ونحن ننتظر للأبد. وقد يُنفَّذ الأمر
  // متأخراً بعد عودتنا (اتصال قديم لاحظ الخادم سقوطه لاحقاً)، أو يمسحها منظّف الغرف — المستمع يرى الاختفاء كله.
  // أمر المسح يُسلَّح أولاً على الاتصال الحالي (كالإنشاء)، والإعادة بمعاملة: فقط إن كانت غير موجودة فعلاً.
  // 3.3ج-6 / 3.6أ: غرفتي الخاصة لم يتجدّد عمرها 55 دقيقة (صفحة جُمّدت ثم عادت) — الواجهة تلغيها وتُبلغ (لا تبقى تنتظر غرفة
  // رقمها مكشوف ولا يدخلها أحد). يُحكم بها في دورة التجديد وفي الإعادة، وغرفة أخرى بعدها برقم آخر لا تمسّها
  _hostExpire(code) {
    if (!this._stillHostingDuo(code)) return;
    try { this._cbHostExpired && this._cbHostExpired(code); } catch {}
  }
  onHostExpired(cb) { this._cbHostExpired = cb; }
  async _restoreDuoRoom(code) {
    if (this._restoringCode === code || !this._duoHostData) return;
    // 3.3ج-6 (مراجعة L3): غرفة خاصة لم يتجدّد عمرها 55 دقيقة لا تُعاد — رقمها صار يُقرأ، والإعادة كانت تجعلها "حديثة"
    // فيدخلها من عرفه. ننهي الانتظار بدلها (3.6أ: من آخر تجديد — الانتظار نفسه بلا حدّ)
    if (!this._duoHostData.public && this._ageStale()) { this._hostExpire(code); return; }
    this._restoringCode = code;
    const data = this._duoHostData;
    try {
      await this._waitOnline();
      if (!this._stillHostingDuo(code)) return;
      try { onDisconnect(ref(db, `rooms/${code}`)).remove().catch(() => {}); } catch {}
      const res = await this._roomTxnReliably(code, (room) => {
        if (!this._stillHostingDuo(code)) return;          // ألغينا أو بدأت مباراة في الأثناء
        // موجودة (ذاكرتنا متأخرة): لا نلمسها — إلا عقدة بلا صاحب: بقايا أمر انقطاع شارد كتبه منضمّ سابق بعد مسحها
        // (سقط بصمت فلم يُلغِ أمره)، فنعيد غرفتنا فوقها. كانت "موجودة" فلا نعيدها وننتظر للأبد (مراجعة v35.8 الرابعة)
        if (room !== null && !isOrphanRoomNode(room)) return;
        return { ...data, status: "waiting", p2name: "", p2uid: "", createdAt: serverTimestamp(),
                 move: { key: "", by: 0, seq: 0 } };
      });
      // 3.3ج-5ب: أُعيدت غرفتي — عمرها الجديد (للتنظيف)، ومدخلها في الفهرس إن كانت عامة
      const v = res && res.committed && res.snapshot ? res.snapshot.val() : null;
      // العمر لكل إعادة اعتُمدت (مراجعة ج-5ب M1): تنظيفٌ مسح عمرها القديم في الأثناء كان يتركها بلا عمر للأبد
      // 3.3ج-5ج: بتذكرة جديدة، والقديمة تُمحى في الكتابة نفسها (مراجعة ج-5ج L1): كانت تبقى فيُقرأ رقمها بعد ساعة من
      // الإنشاء الأول — والغرفة المُعادة "حديثة" لا تُنظَّف بعد، فيسبق غريبٌ صديقك إليها
      if (v && v.p1uid === data.p1uid) {
        const prev = this._ageTok && this._ageTok.code === code ? this._ageTok.tok : null;
        const tok = newAgeTok();
        try {
          update(ref(db), { ...ageWrites(code, tok), ...agePairNull(prev !== tok ? prev : null) })
            .then(() => { if (!this._ageTok || this._ageTok.code === code) { this._ageTok = { code, tok }; this._ageAt = Date.now(); } }, () => {});
        } catch {}
      }
      if (v && v.status === "waiting" && this._stillHostingDuo(code) && data.public) this._putMyOpen(DUO_KIND, data.cfg.rows, code);
    } catch {} finally { if (this._restoringCode === code) this._restoringCode = null; }
  }

  // ══ مشاركة خريطة العناصر (تزامن التوزيع) ═══════════════════════
  async shareElementMap(map) {
    if (!this.roomCode || this._dormant) return;
    try { await update(ref(db, `rooms/${this.roomCode}`), { elementMap: map || {} }); } catch {}
  }
  // الضيف يجلب خريطة العناصر التي بثّها المضيف
  async fetchElementMap() {
    if (!this.roomCode) return null;
    try {
      const snap = await get(ref(db, `rooms/${this.roomCode}/elementMap`));
      return snap.exists() ? snap.val() : null;
    } catch { return null; }
  }

  // ══ إرسال حركة ══════════════════════════════════════════════
  // 3.6أ (المراجعة M1 / 3.5): كتابة واحدة — الحركة في سجل المباراة برقمها (moves/0000، 0001...) ومعها الدور والساعة،
  // والنتيجة إن كانت الأخيرة. كانت كتابتين أو ثلاثاً (الحركة، ثم السجل للمشاهدين، ثم الساعة) فيضيع بعضها بانقطاع بينها،
  // وسجلٌّ مرتّب بساعة كل جهاز؛ والثنائي يستمع لآخر حركة فقط فيفوته ما لُعب وهو غائب. الآن الثنائي والجماعي يستمعان للسجل.
  //   clock: الدور انتقل (بنكي يُكتب ويبدأ دور التالي — وتُوقَف ساعته فوراً إن كان غائباً)
  //   final: آخر حركة — النتيجة الطبيعية معها (المراجعة 2، رقم 5: لا يسبقها خاسر بادّعاء غياب الفائز)
  // المراجعة #12: بالترتيب — حركة تُرسل بعد أن تُحسم سابقتها (رُفضت حركة لاصطدام رقمها فسبقتها التالية، فوصل الدور معكوساً)
  // (بلا حركة معلّقة تُرسل فوراً — في اللحظة نفسها، قبل ما يكتبه المستدعي بعدها: "منتهية" الجماعي مثلاً)
  // (_turnGen: حركة مباراة غادرناها تُحسم لاحقاً لا تُنقص عدّاد المباراة التالية — إعادة المراجعة N4)
  pushTurn(args) {
    const gen = this._turnGen || 0;
    const busy = (this._turnPending || 0) > 0;
    this._turnPending = (this._turnPending || 0) + 1;
    const p = busy ? this._turnChain.then(() => this._pushTurnNow(args)) : this._pushTurnNow(args);
    this._turnChain = p.then(() => {}, () => {}).then(() => { if ((this._turnGen || 0) === gen) this._turnPending--; });
    return p;
  }
  // الجماعي: نفد بنكي — نقل الدور (تخطٍّ + بنكي صفر + الساعة) في كتابة واحدة، ثم خروجي "نفد وقته" بعد أن تُحسم
  // (القواعد لا تقبل حركة من مقعد خارج — إعادة المراجعة N5: حركة معلّقة قبلها كانت تؤخّر التخطّي فيسبقه خروجي فيُرفض)
  timeOutSelfMulti(next) {
    const skip = typeof next === "number" && next !== this.playerNum
      ? this.pushTurn({ key: "__skip__", w: this.playerNum, nextTurn: next, clock: true, bankLeft: 0 }) : Promise.resolve(true);
    return skip.then(() => this.markSelfInactive(), () => this.markSelfInactive());
  }
  // ── 3.4 (الجماعي): وقت مقعد كما عند الخادم ──
  // "expired": الدور له وبنكه نفد وساعته تمشي | "paused": غائب وساعته موقوفة (له مهلة عودة) | "run" | "moved": الدور لغيره
  bankState(p) {
    const clk = this._lastClock || {}, exp = this._bankExpiry(p);
    if (exp == null) return "moved";
    if (typeof clk.pausedAt === "number" || typeof (this._awayMap || {})[p] === "number") return "paused";
    return this.serverNow() >= exp ? "expired" : "run";
  }
  _bankExpiry(p) {
    const clk = this._lastClock || {};
    if (Number(clk.currentPlayer) !== Number(p) || !clk.banks) return null;
    const exp = Number(clk.turnStartAt) + Number(clk.banks[p]) * 1000;
    return Number.isFinite(exp) ? exp : null;
  }
  // كان صاحب المقعد حاضراً لحظة نفاد وقته؟ (نبضٌ له بعدها وصل الخادم — شرط القواعد لإخراجه "نفد وقته"). نبضي أنا يُعرض محلياً
  // قبل أن يصل، فيُسأل أيضاً متى قبِله الخادم: صفحة انقطعت ولم تعرف بعد لا تُخرج نفسها — ساعتها ستوقف ولها مهلة عودة
  seatHereAfterEmpty(p) {
    const exp = this._bankExpiry(p), b = (this._live || {})[p];
    if (exp == null || !b || typeof b.t !== "number" || b.t < exp) return false;
    return Number(p) !== Number(this.playerNum) || (this._beatOkAt || 0) + (this._serverOffset || 0) >= exp;
  }
  clockTurn() { const n = Number((this._lastClock || {}).currentPlayer); return Number.isInteger(n) && n > 0 ? n : null; }
  // 3.6ب: استعمال أداة أو شراؤها في سجل المباراة (بلا دور ولا ساعة) — صفحة جديدة تعود للمباراة تعيد منه مخزوني كما كان.
  // pw: "water" (سمكة: خط إضافي) | "time_reduce" (قصّ وقت الخصم) | "+time_reduce" (شراؤها من المتجر)
  // 3.8أ: وأداة الوقت تغيّر ساعة مقعد — قيدها والساعة في كتابة واحدة (القواعد لا تقبل وقتاً يتغيّر بلا قيده):
  //   tool: { seat, cut: 5 } قصٌّ من بنك الخصم كما هو عند الخادم | { seat, value } بنكي بعد شراء ثوانٍ (دوري: تبدأ ساعته من الآن)
  logPower(pw, tool = null) {
    if (!this._inMatch()) return Promise.resolve(false);
    return this.pushTurn({ key: "__pw__", pw, tool });
  }
  // كتابات الساعة لأداة وقت (القيم أعداد صحيحة، ولا تزيد البنك أكثر مما تقبله القواعد)
  _toolClock(tool, base, m) {
    const clk = this._lastClock || {}, cur = clk.banks ? Number(clk.banks[tool.seat]) : NaN;
    if (!Number.isFinite(cur)) return {};
    const v = typeof tool.cut === "number" ? Math.min(cur, Math.max(1, cur - tool.cut))
                                           : Math.min(cur + TIME_TOOL_SECONDS, Math.max(0, Math.round(tool.value)));
    const w = { [`${base}/clock/banks/${tool.seat}`]: v, [`${base}/clock/m`]: m };
    if (Number(clk.currentPlayer) === Number(tool.seat)) w[`${base}/clock/turnStartAt`] = serverTimestamp();
    return w;
  }
  // bankSeat: مقعد يُكتب بنكه بدل بنكي (من نفد وقته وأخرجناه نحن)
  async _pushTurnNow({ key, nextTurn, bankLeft = null, clock = false, final = null, pw = null, tool = null, bankSeat = null, w: skipped = null }) {
    const code = this.roomCode, by = this.playerNum;
    if (!code || !by || this._dormant) return false;
    // t (3.8أ): وقت القاعدة لكل قيد — seq بساعة الجهاز (تمييز الكتابة المعادة فقط)
    const mv = { key, by, seq: Date.now(), s: SESSION, t: serverTimestamp(), ...(typeof nextTurn === "number" ? { nextTurn } : {}), ...(typeof bankLeft === "number" ? { bank: bankLeft } : {}),
                 ...(typeof pw === "string" ? { pw } : {}), ...(typeof skipped === "number" ? { w: skipped } : {}) };
    const build = (n) => {
      const base = `rooms/${code}`;
      const w = { [`${logPath(code)}/${moveKey(n)}`]: mv };
      if (tool) Object.assign(w, this._toolClock(tool, base, moveKey(n)));
      if (typeof nextTurn === "number") w[`${base}/turn`] = nextTurn;
      if (clock && typeof nextTurn === "number") {
        w[`${base}/clock/m`] = moveKey(n);      // 3.8أ: قيده (القواعد لا تنقل الدور ولا تبدأ ساعته بلا قيد جديد)
        w[`${base}/clock/currentPlayer`] = nextTurn;
        w[`${base}/clock/turnStartAt`] = serverTimestamp();
        if (typeof bankLeft === "number") {
          // لا يزيد على ما عند الخادم (تقريب، أو قصٌّ وصل للتوّ): القواعد لا تقبل بنكاً يكبر بلا شراء
          const seat = bankSeat ?? by, had = this._lastClock && this._lastClock.banks ? Number(this._lastClock.banks[seat]) : NaN;
          const v = Math.max(0, Math.round(bankLeft));
          w[`${base}/clock/banks/${seat}`] = Number.isFinite(had) ? Math.min(had, v) : v;
        }
        w[`${base}/clock/pausedAt`] = typeof (this._awayMap || {})[nextTurn] === "number" ? serverTimestamp() : null;
      }
      if (final) Object.assign(w, this._resultWrites({ reason: "natural", ...final }));
      return w;
    };
    // رقمها: التالي في السجل كما وصلنا. سُبقنا إليه (حركة تخطٍّ من غيرنا بلحظتها): نقرأ السجل ونكتب بالتالي
    let pendingFinal = !!final;
    const doneFinal = pendingFinal ? this._pendResult() : null;   // (نتيجتي الطبيعية لا يُعمل بها قبل قبولها — R1)
    try {
    // (رقمٌ سبقني إليه غيري ليس رفضاً لقيدي: لا يُعدّ من المحاولات الثلاث — وله حدّ)
    for (let attempt = 0, tries = 0; attempt < 3 && tries < 20; attempt++, tries++) {
      const n = this._moveN;
      this._moveN = n + 1;
      try {
        await update(ref(db), build(n));
        if (final && this._pendingAgeTok && this._pendingAgeTok.code === code) this._ageTok = this._pendingAgeTok;
        if (pendingFinal) { pendingFinal = false; doneFinal(); await this._afterMyResult(code); }
        return true;
      } catch (e) {
        if (!isDenied(e) || code !== this.roomCode) return false;
        try {
          // (الإيقاف يُبنى من جديد من _awayMap: تغيّرُ الغياب الذي رفض كتابتنا وصل مستمعَه قبل ردّ الرفض — الاتصال نفسه بترتيبه)
          const snap = await get(ref(db, logPath(code)));
          const written = logSequence(snap.val()), landed = written.some(m => entryId(m) === entryId(mv));
          this._moveN = written.length;
          if (written.length > n) attempt--;
          // 3.8أ: وصلت من قبل وضاع ردّها بانقطاع (الحزمة أعادتها فرُفضت: رقمها مكتوب) — لا تُكتب ثانية برقم جديد
          if (landed) {
            if (final && this._pendingAgeTok && this._pendingAgeTok.code === code) this._ageTok = this._pendingAgeTok;
            if (pendingFinal) { pendingFinal = false; doneFinal(); await this._afterMyResult(code); }
            return true;
          }
        } catch { return false; }
      }
    }
    // رُفض خطي نهائياً (أُخرجتُ وأنا بلا شبكة، مثلاً): لوحتي وحَكَمها يعودان لما في السجل
    // (ما ينتظر الحكم في الطابور ليس معه: يُحكم عليه بعدها)
    if (key !== "__pw__" && key !== "__skip__" && !this._dormant && code === this.roomCode) {
      const waiting = new Set((this._logQ || []).map(entryId));
      try { this._cbLineLost && this._cbLineLost(mv, logSequence(this._log).filter(m => !waiting.has(entryId(m)))); } catch {}
      this._logHold = null; this._drainLog();
    }
    return false;
    } finally { if (pendingFinal) doneFinal(); }
  }
  async pushMove(lineKey, seq, bankLeft = null, nextTurn = null) {
    return this.pushTurn({ key: lineKey, nextTurn: nextTurn ?? undefined, bankLeft });
  }

  // ══ الثنائي: من انقطع؟ (v35.6) ══════════════════════════════
  // الانقطاع ينهي المباراة ويعلّم **مقعدي** (dropped1/dropped2) في كتابة ذرّية واحدة.
  // علم لكل مقعد (لا حقل مشترك): انقطاع لاحق للطرف الآخر لا يمحو علامتي.
  // مهم: Firebase يطبّق أوامر onDisconnect **محلياً** على جهاز من انقطع لحظة يكتشف انقطاعه —
  // فيرى "انتهت" قبل الجميع؛ علامته في نفس اللقطة تمنعه من إعلان فوز ليس له.
  _armDuoDisconnect(code) {
    try {
      onDisconnect(ref(db, `rooms/${code}`)).update({ status: "finished", ["dropped" + this.playerNum]: true }).catch(() => {});
    } catch {}
  }
  // المراجعة #11: حركتي الأخيرة رُفضت لأن للمباراة نتيجة سبقتها (أعلن الخصم غيابي بلحظتها): النتيجة منها هي — لا فوز
  // طبيعي يراه جهازي وحده. يرجع true إن سلّمها للصفحة
  onFinalDenied(cb) { this._cbFinalDenied = cb; }
  // الثنائي: نهاية اللوحة عندي — ننتظر قبول حركتي الأخيرة (3 ثوانٍ على الأكثر؛ بلا شبكة: النهاية الطبيعية كما كانت)،
  // ورُفضت لنتيجة سبقتها: تلك النتيجة. endNatural: النهاية الطبيعية (نافذة النتيجة من النقاط)
  // (إعادة المراجعة N3: كان حدّ 3 ثوانٍ ثابتاً — والمعلَّم غائباً للتوّ بطيء الاتصال، فينتهي عنده طبيعياً والخادم سجّل غيره.
  //  الآن ننتظر القبول أو وصول نتيجة أخرى؛ بلا شبكة 3 ثوانٍ كما كان، ومتصلاً 20 ثانية حدّاً أخيراً لاتصال عالق)
  async settleFinal(push, endNatural) {
    let ok = null;
    try {
      ok = await new Promise((resolve) => {
        let done = false, iv = null;
        const fin = (v) => { if (done) return; done = true; if (iv) clearInterval(iv); resolve(v); };
        Promise.resolve(push).then(fin, () => fin(false));
        const t0 = Date.now();
        iv = setInterval(() => {
          const res = this._matchResult, waited = Date.now() - t0;
          if (res && res.reason !== "natural") fin(false);             // سبقتنا نتيجة أخرى: حركتنا لن تُقبل
          else if ((this._online === false && waited >= 3000) || waited >= 20000) fin(null);
        }, 250);
      });
    } catch { ok = null; }
    if (ok === false && await this.deniedFinal()) return "result";
    endNatural();
    return "natural";
  }
  async deniedFinal() {
    const code = this.roomCode;
    let res = this._matchResult;
    // (لا نتيجة عندنا، أو هي نتيجتي أنا: نسأل الخادم عمّا حفظه فعلاً)
    if ((!res || res.by === this.playerNum) && code) { try { const s = await get(ref(db, `rooms/${code}/result`)); res = s.exists() ? s.val() : null; } catch {} }
    if (!res || res.reason === "natural" || !this._cbFinalDenied || code !== this.roomCode) return false;
    try { this._cbFinalDenied(res); } catch {}
    return true;
  }
  // نهاية المباراة عندي: لا نكتب شيئاً بعدها لو أغلقتُ الصفحة (كانت تبقى مسلّحة للأبد)
  // المشاهد لا يملك أمراً على مستوى الغرفة — والإلغاء عليها يلغي معه تنظيف حضوره (spectators/uid)
  disarmDuoDisconnect() {
    if (!this.roomCode || this._isMulti || this.isSpectator) return;
    try { onDisconnect(ref(db, `rooms/${this.roomCode}`)).cancel().catch(() => {}); } catch {}
  }
  // آخر لقطة للغرفة من مستمعها (تشمل ما طبّقه Firebase محلياً عند انقطاعي) — بلا قراءة من الشبكة
  lastRoom() { return this._lastRoom || null; }
  isOnline() { return this._online; }

  // ══ الاستماع لانضمام اللاعب 2 ══════════════════════════════
  _listenForPlayer2(code) {
    const unsub = onValue(ref(db, `rooms/${code}`), (snap) => {
      const hosting = this._stillHostingDuo(code);
      // غرفتي اختفت وأنا أنتظر فيها (انقطاع لحظي نفّذ فيه الخادم أمر مسحها، أو منظّف الغرف): نعيدها.
      // ومثلها عقدة بلا صاحب حلّت مكانها (بقايا أمر انقطاع شارد بعد المسح — مراجعة v35.8 الرابعة). فقط ما دمت أنتظر:
      // بعد البدء تمرّ اللقطة لمعالج الخروج كما هي
      if (!snap.exists() || (hosting && isOrphanRoomNode(snap.val()))) {
        if (hosting) this._restoreDuoRoom(code);
        else if (!snap.exists() && this._gameStarted) this._vanishInMatch(code);   // دفعة الثغرات: اختفت وهي جارية
        return;
      }
      const room = snap.val();
      this._lastRoom = room;
      // المنضمّ ألغى بحثه بلحظة انضمامه ولم نكن بدأنا (v35.8): نعيد فتح الغرفة ونكمل الانتظار بلا أثر
      // (بدونها تبقى غرفتنا "منتهية" ونحن ننتظر فيها للأبد — لا أحد يدخل غرفة منتهية). ومثلها "منتهية" بلا خصم
      // ونحن ننتظر: كتابة شاردة من منضمّ سابق خرج منها (أمر انقطاعه، أو خروجه) — مراجعة v35.8 الثالثة
      if (room.status === "finished" && (room.abortedBy === 2 || !room.p2uid) && !this._gameStarted) {
        this._reopenDuoRoom(code);
        return;
      }
      if (room.status === "playing" && !this._gameStarted && room.p2name) {
        this._gameStarted = true;
        this._dropMyOpen();   // 3.3ج-5ب: غرفتي لم تعد مفتوحة — مدخلها من الفهرس
        this._startAgeRenewal(code);   // دفعة الثغرات: الانتظار لا يأكل وقت المباراة
        // بدأ اللعب: نغيّر سلوك الانقطاع من "مسح" إلى "إنهاء" (ليصل إشعار للخصم)
        // + تسجيل من انقطع (droppedN) في نفس الكتابة الذرّية (v35.6)
        try { onDisconnect(ref(db, `rooms/${code}`)).cancel().catch(() => {}); } catch {}
        // 3.6أ: لا أمر "انتهت + انقطع" — النبض ومهلة العودة (startMatchLive من الواجهة مع اللوحة)
        this._cbJoined && this._cbJoined(room.p2name);
      }
      if (room.status === "finished" && this._gameStarted && !this._myResultUnconfirmed(room)) {
        // نمرّر اللقطة نفسها: القرار (من خرج؟) يُتّخذ منها لا من قراءة شبكة قد تتأخر أو تتقادم
        this._cbLeft && this._cbLeft(room);
      }
    });
    this._unsubs.push(unsub);
  }

  // ══ الاستماع للحركات ════════════════════════════════════════
  // كشف نوع الغرفة (multi أو duo) قبل الانضمام
  // ══ وضع المشاهدة (قراءة فقط) ═══════════════════════════════
  // المشاهد لا يُسجَّل ضمن players (لا رقم لاعب، لا دور) بل تحت spectators
  // 2أ: liveOnly (زر "شاهد" عند الصديق) — مباراة جارية فقط، لا غرفة تنتظر أو لوبي (مراجعة تصميم المرحلة 2)
  async joinAsSpectator(code, { liveOnly = false } = {}) {
    code = (code || "").trim();
    const myUid = getCurrentUser()?.uid || ("guest_" + Date.now());
    const snap = await get(ref(db, `rooms/${code}`));
    const room = snap.exists() ? snap.val() : null;
    const why = spectateProblem(room, myUid, liveOnly);
    if (why) throw new Error(why);

    this.roomCode   = code;
    this.playerNum  = null;      // مشاهد: بلا رقم لاعب
    this.isSpectator = true;
    this._myUid     = myUid;
    this._isMulti   = !!room.multi;
    this._gameStarted = room.status === "playing";

    // تسجيل المشاهد + إزالته تلقائياً عند الانقطاع
    try {
      await update(ref(db, `rooms/${code}/spectators/${myUid}`), {
        name: getCurrentUser()?.displayName || "مشاهد", at: serverTimestamp(),
      });
      onDisconnect(ref(db, `rooms/${code}/spectators/${myUid}`)).remove();
    } catch {}

    // نستمع للحركات (نفس قنوات اللاعبين) وللساعة ولحالة الغرفة
    if (room.multi) this._listenForMultiMoves(code);
    else { this._listenForMoves(code); this._listenForOpponentLeave(code); }
    this._listenClock(code);
    this._watchServerOffset();
    this._listenLobby(code);
    this._monitorConnection();
    this._listenSpectators(code);

    return { cfg: room.cfg, players: room.players || {}, multi: !!room.multi, status: room.status,
             p1name: room.p1name || null, p2name: room.p2name || null };
  }

  // 2أ (مراجعة الدفعة L2): هل تصلح هذه المباراة للمشاهدة الآن؟ قبل أن يترك اللاعب ما هو فيه (زر "شاهد" عند الصديق) —
  // لا قراءة إلا للغرفة. null = تصلح، أو نص السبب (كما يرميه joinAsSpectator)
  async spectateCheck(code, { liveOnly = true } = {}) {
    code = (code || "").trim();
    if (!code) return "المباراة غير موجودة!";
    try {
      const snap = await get(ref(db, `rooms/${code}`));
      return spectateProblem(snap.exists() ? snap.val() : null, getCurrentUser()?.uid || "", liveOnly);
    } catch { return "تعذّر الوصول للمباراة — حاول مجدداً"; }
  }
  // 2أ (مراجعة الدفعة H1/M1): كود مباراتي الجارية فعلاً — لحضوري عند أصدقائي (زر "شاهد"). لا كود لغرفة تنتظر أو لوبي
  // (الكود الخاص يبقى سراً حتى تبدأ: لا انضمام بعدها) ولا لمباراة لم أعد فيها
  liveMatchCode() {
    if (!this.roomCode) return null;
    return (this.isSpectator ? this._gameStarted : this._inMatch()) ? this.roomCode : null;
  }

  // جلب سجل الحركات الكامل وتطبيقه (الدخول من منتصف المباراة يرى ما فات)
  async fetchMovesHistory() {
    if (!this.roomCode) return [];
    try {
      const snap = await get(ref(db, logPath(this.roomCode)));
      if (!snap.exists()) return [];
      // بترتيب رقم الحركة (3.6أ: moves/0000…) — لا بساعة كل جهاز
      const v = snap.val() || {};
      return logSequence(v).filter(m => m.key);   // 3.8أ: ومعها السمك (لحَكَم السجل)
    } catch { return []; }
  }

  // قراءة لقطة الغرفة (يستخدمها المشاهد لمعرفة من غادر بالاسم)
  async getRoomSnapshot() {
    if (!this.roomCode) return null;
    try {
      const snap = await get(ref(db, `rooms/${this.roomCode}`));
      return snap.exists() ? snap.val() : null;
    } catch { return null; }
  }

  // ترشيح المضيف ذرّياً: يفوز واحد فقط حتى لو رشّح الجميع أنفسهم بنفس اللحظة
  // (الحساب المحلي "أصغر رقم حاضر" يعطي نتائج مختلفة قبل وصول القائمة الكاملة)
  async claimHostIfVacant(presentNums) {
    if (!this.roomCode || !this.playerNum) return;
    try {
      await runTransaction(ref(db, `rooms/${this.roomCode}/hostNum`), (cur) => {
        // مضيف حالي وما زال حاضراً → لا نغيّره
        if (typeof cur === 'number' && presentNums.includes(cur)) return cur;
        // شاغر: يفوز أصغر رقم حاضر (حساب متطابق، والترانزاكشن تحسم التسابق)
        const candidate = presentNums.length ? Math.min(...presentNums) : this.playerNum;
        return candidate;
      });
    } catch {}
  }

  // 👁️ متابعة عدد المشاهدين (للاعبين والمشاهدين معاً)
  _listenSpectators(code) {
    const unsub = onValue(ref(db, `rooms/${code}/spectators`), (snap) => {
      const map = snap.exists() ? (snap.val() || {}) : {};
      const count = Object.keys(map).length;
      this._lastSpecCount = count;
      this._lastSpecMap = map;     // 2ب: من يشاهد (المعرّفات والأسماء) — "منهم X من صحابك"
      this._cbSpectators && this._cbSpectators(count, map);
      this._syncWatchW(code);      // 2ب: عدد المشاهدين في الفهرس (من لاعب)
    });
    this._unsubs.push(unsub);
  }
  onSpectatorsChange(cb) {
    this._cbSpectators = cb;
    if (typeof this._lastSpecCount === 'number') cb(this._lastSpecCount, this._lastSpecMap || {});
  }

  // ── 2ب: إدراج مباراتي الجارية في الفهرس — مرة لكل مباراة، "إن لم يوجد" (اللاعب الآخر ربما أدرجها؛ معاملة لا تكتب فوقه) ──
  // (الحزمة الحقيقية) وقت البدء من الخادم لا من الحدث: كاتب الساعة يرى أولاً تقديراً محلياً لوقت الخادم (serverTimestamp قبل
  // تأكيده) يختلف ببضع أجزاء من الثانية — فتُرفض الكتابة (القواعد: الوقت = clock/startedAt). ننتظر لحظة ثم نقرأه من الخادم،
  // ومحاولة لم تنجح تُعاد مع حدث الساعة التالي (كل حركة) بعد مهلة
  _ensureWatchEntry(code) {
    if (this.isSpectator || this._dormant || !code || this._watchListing === code || this._watchListed === code) return;
    if (this._watchRetryAt && this._watchRetryCode === code && Date.now() < this._watchRetryAt) return;
    if (this._watchTriesCode !== code) { this._watchTriesCode = code; this._watchTries = 0; }
    if (++this._watchTries > WATCH_MAX_TRIES) return;      // لا محاولات بلا نهاية (خصم بصفحة قديمة بلا نبض، أو قواعد قديمة)
    this._watchListing = code;
    (async () => {
      let ok = false, retry = true;
      try {
        await new Promise(res => setTimeout(res, WATCH_SETTLE_MS));
        // (مراجعة 2ب N3) أدرجها اللاعب الآخر: انتهينا (لا حاجة لنبض الجميع الآن)
        const have = await getLiveEntry(code);
        if (have && this.roomCode === code && !this.isSpectator) {
          this._watchListed = code; ok = true;
          this._watchW = typeof have.w === "number" ? have.w : null;
          this._armWatchDrop(code); this._syncWatchW(code);
          return;
        }
        const g = (p) => get(ref(db, `rooms/${code}/${p}`)).then(s => s.val(), () => null);
        const [status, multi, p1uid, p2uid, startedWith, cfg, startedAt, lv] = await Promise.all([g("status"), g("multi"), g("p1uid"), g("p2uid"), g("startedWith"), g("cfg"), g("clock/startedAt"),
          get(ref(db, `live/${code}`)).then(s => s.val(), () => null)]);
        // (مراجعة 2ب N2) لم تعد جارية (أو غادرتُها): لا محاولة أخرى
        if (this.roomCode !== code || this.isSpectator || status !== "playing") { retry = false; return; }
        if (!cfg || typeof cfg.rows !== "number" || typeof cfg.cols !== "number" || typeof startedAt !== "number") return;
        // (مراجعة 2ب H1) مقعد يُدرج بنبض صاحبه فقط: المضيف يستطيع كتابة معرّف أي إنسان في مقعد غرفته (p2uid، أو players
        // في الجماعي) — فالقواعد تطلب لكل مقعد نبضه بجلسة صاحبه (لا يكتبه غيره). مقعد بلا نبض بعد: لا يُدرج، ولا نُدرج بأقل من لاعبَين
        // نبض حديث فقط: نبضٌ بقي من صفحة أُغلقت قد يحمل جلسة قديمة (صاحبه فتح اللعبة في مكان آخر) فتُرفض الكتابة كلها
        const nowS = this.serverNow();
        const beat = (s) => { const b = lv && typeof lv === "object" ? lv[String(s)] : null;
          return !!(b && typeof b.s === "string" && typeof b.t === "number" && nowS - b.t < LIVE_FRESH_MS); };
        const seats = (multi === true
          ? Object.entries(startedWith || {}).filter(([u, s]) => u && typeof s === "number")
          : [[p1uid, 1], [p2uid, 2]].filter(([u]) => typeof u === "string" && u)).filter(([, s]) => beat(s));
        if (seats.length < 2) return;
        // مقعدي بنبض هذه الصفحة (أخذتُ الجلسة للتوّ من صفحة أخرى ونبضها القديم ما زال حديثاً: القواعد ترفضه — ننتظر نبضي)
        const me = getCurrentUser()?.uid;
        const mine = seats.find(([u]) => u === me);
        if (!mine || lv[String(mine[1])].s !== SESSION) return;
        // وجلستي ما زالت لي (صفحة أخرى أخذت الحساب في الأثناء: هذه تتوقف — لا تكتب، والقواعد كانت سترفض نبضها القديم)
        let sid = null;
        try { sid = (await get(ref(db, `users/${me}/session/id`))).val(); } catch {}
        if (sid !== SESSION || this._dormant) { retry = false; return; }
        const p = {};
        await Promise.all(seats.map(async ([uid, s]) => {
          let n = null;
          try { n = (await get(ref(db, `profiles/${uid}/name`))).val(); } catch {}
          p[uid] = { n: typeof n === "string" ? n : "لاعب", s };   // القواعد: اسم الملف العام، أو "لاعب" لمن لا ملف له
        }));
        const entry = { t: startedAt, k: multi === true ? "m" : "d", rows: cfg.rows, cols: cfg.cols, p, w: Math.min(9999, this._lastSpecCount || 0) };
        if (this.roomCode !== code) return;
        const res = await runTransaction(ref(db, `watch/${code}`), (cur) => (cur ? undefined : entry), { applyLocally: false });
        if (this.roomCode !== code) return;
        this._watchListed = code; ok = true;
        const cur = res && res.snapshot ? res.snapshot.val() : null;
        this._watchW = cur && typeof cur.w === "number" ? cur.w : null;
        this._armWatchDrop(code);
        this._syncWatchW(code);
      } catch { /* يُعاد مع حدث الساعة التالي */ }
      finally {
        if (this._watchListing === code) this._watchListing = null;
        if (!ok && retry) {
          this._watchRetryCode = code; this._watchRetryAt = Date.now() + WATCH_RETRY_MS;
          // ومحاولة بعد المهلة ولو لم تأتِ حركة (لاعب لم يبدأ نبضه بعد)
          clearTimeout(this._watchRetryTimer);
          this._watchRetryTimer = setTimeout(() => {
            if (this.roomCode === code && !this.isSpectator && this._watchListed !== code && this._gameStarted && !this._matchResult) this._ensureWatchEntry(code);
          }, WATCH_RETRY_MS + 200);
        }
      }
    })();
  }
  // يُمحى مدخلها حين تنتهي أو تُمحى غرفتها — يبقى يراقب ولو غادرتُها (جماعي يكمل بغيري) حتى تنتهي فعلاً
  _armWatchDrop(code) {
    if (this._watchDropUnsub) { try { this._watchDropUnsub(); } catch {} this._watchDropUnsub = null; }
    let un = null, done = false;
    const stop = () => { if (un) { try { un(); } catch {} if (this._watchDropUnsub === un) this._watchDropUnsub = null; } };
    un = onValue(ref(db, `rooms/${code}/status`), (snap) => {
      if (done || snap.val() === "playing") return;
      done = true;
      stop();
      if (this._watchListed === code) this._watchListed = null;
      try { remove(ref(db, `watch/${code}`)).catch(() => {}); } catch {}
    }, () => {});
    if (done) stop(); else this._watchDropUnsub = un;
  }
  // عدد المشاهدين في الفهرس: من لاعب ما زال فيها، بعد هدوء ثانية ونصف (دخول وخروج متتاليان كتابة واحدة)
  _syncWatchW(code) {
    if (this.isSpectator || this._watchListed !== code || this.roomCode !== code) return;
    clearTimeout(this._watchWTimer);
    this._watchWTimer = setTimeout(() => {
      if (this.isSpectator || this._watchListed !== code || this.roomCode !== code || this._matchResult) return;
      const w = Math.min(9999, this._lastSpecCount || 0);
      if (this._watchW === w) return;
      this._watchW = w;
      try { set(ref(db, `watch/${code}/w`), w).catch(() => { this._watchW = null; }); } catch {}
    }, 1500);
  }

  // مغادرة وضع المشاهدة
  async leaveSpectator() {
    const code = this.roomCode, uid = this._myUid;
    this._unsubs.forEach(u => u()); this._unsubs = [];
    if (code && uid) {
      // بلا انتظار الردود (مراجعة v35.7 الرابعة): انقطاع أثناء الانتظار كان يعلّق زر الخروج — والترتيب محفوظ
      try { onDisconnect(ref(db, `rooms/${code}/spectators/${uid}`)).cancel().catch(() => {}); } catch {}
      try { remove(ref(db, `rooms/${code}/spectators/${uid}`)).catch(() => {}); } catch {}
    }
    this.roomCode = null; this.isSpectator = false; this._isMulti = false;
    try { sessionStorage.removeItem("jazam.watch"); } catch {}   // 2ب: خرجتُ من المشاهدة — التحديث لا يعيدها
    this._cbConnection = null;   // 2أ (مراجعة الدفعة H1): معالج اتصال مباراة سابقة لا يكتب حضوراً لما بعدها
    this._gameStarted = false;
    this._lastClock = null; this._cbMove = null; this._cbClock = null; this._cbTool = null; this.setJudge(null); this._logQ = [];
    this._cbLobby = null; this._cbPlayerLeft = null; this._lastPlayers = null;
    // v35.6: معالجات المباراة السابقة لا تبقى لتلتقط أحداث الغرفة التالية
    this._cbLeft = null; this._cbRestart = null; this._lastRoom = null;
  }

  async getRoomType(code) {
    try {
      const snap = await get(ref(db, `rooms/${(code||"").trim()}`));
      if (!snap.exists()) throw new Error("الغرفة غير موجودة!");
      return snap.val().multi ? "multi" : "duo";
    } catch (e) { throw e; }
  }

  // ═══════════════════════════════════════════════════════════
  //  الغرف متعددة اللاعبين (3-4) — نظام players مرن
  // ═══════════════════════════════════════════════════════════

  // إنشاء غرفة متعددة (المضيف يحدّد الحد الأقصى)
  async createMultiRoom(cfg, name, maxPlayers) {
    if (!this._sessionTaken || this._dormant) await this.ensureSession();
    const leaveSeq = this._duoSearchSeq;   // كل مغادرة تزيده فوراً (مغادرة اللوبي الجماعي لا تصفّر roomCode إلا بعد كتاباتها)
    const myUid = getCurrentUser()?.uid || ("guest_" + Date.now());
    let code;
    for (let attempt = 1; ; attempt++) {
      code = genCode();
      this.roomCode  = code;
      this.playerNum = 1;
      this._isMulti  = true;
      this._gameStarted = false;
      this._myUid = myUid;
      const ageTok = newAgeTok();

      try {
        // 3.3ج-5ب: الغرفة وعمرها (للتنظيف) في كتابة واحدة
        await update(ref(db), {
          [`rooms/${code}`]: {
            cfg:        { rows: cfg.rows, cols: cfg.cols },
            status:     "lobby",
            multi:      true,
            maxPlayers: Math.min(Math.max(maxPlayers, 2), 4),
            hostUid:    myUid,
            players:    { [myUid]: { name, num: 1, active: true } },
            playerCount: 1,
            turn:       1,
            move:       { key: "", by: 0, seq: 0 },
            createdAt:  serverTimestamp(),
            pv:         PV,
          },
          ...ageWrites(code, ageTok),
        });
        this._ageTok = { code, tok: ageTok };   // دفعة الثغرات: يجدّد بها العمر عند البدء ويمحو القديمة
        this._myName = name;
        this._lobbyLost = null;
        this._lobbyHostData = { cfg: { rows: cfg.rows, cols: cfg.cols }, maxPlayers: Math.min(Math.max(maxPlayers, 2), 4), hostUid: myUid };
        break;
      } catch (e) {
        // رقم مأخوذ (3.3ب-1): نجرّب رقماً آخر (ما لم نغادر في الأثناء)
        if (!isDenied(e)) throw e;
        if (this.roomCode !== code || this._duoSearchSeq !== leaveSeq) return { code, left: true };   // غادرنا في الأثناء
        if (attempt >= CODE_TRIES) throw new Error("تعذّر إنشاء الغرفة — حاول مجدداً");
      }
    }
    // تُركت أثناء إنشائها (v35.9): لا أوامر ولا مستمعين لها — والمغادرة نفسها تمسحها
    if (this.roomCode !== code || this._duoSearchSeq !== leaveSeq) return { code, left: true };
    // عند انقطاع المنشئ في اللوبي (إغلاق تبويب/تحديث صفحة/انقطاع شبكة):
    // يُزال **هو فقط** كالمنضمّين، والغرفة تستمر للباقين وينتقل التاج لأصغر رقم حاضر.
    // (كانت تُمسح الغرفة كاملة: في العشوائي يُطرد الجميع، وفي الغرفة بالكود يعلقون بلا مضيف)
    onDisconnect(ref(db, `rooms/${code}/players/${myUid}`)).remove();
    this._listenLobby(code);
    this._listenForMultiMoves(code);
    this._listenClock(code);
    this._listenApproval(code);
    this._watchServerOffset();
    this._monitorConnection();
    this._listenSpectators(code);
    this._ageAt = Date.now();
    this._startLobbyAgeRenewal(code);
    return { code };
  }

  // الانضمام لغرفة متعددة
  async joinMultiRoom(code, name) {
    if (!this._sessionTaken || this._dormant) await this.ensureSession();
    code = (code || "").trim();
    const myUid = getCurrentUser()?.uid || ("guest_" + Date.now());
    const snap = await get(ref(db, `rooms/${code}`));
    if (!snap.exists()) throw new Error("الغرفة غير موجودة!");
    const room = snap.val();
    if (!room.multi) throw new Error("هذه ليست غرفة متعددة!");
    if (room.status !== "lobby") throw new Error("المباراة بدأت أو انتهت!");
    if (room.pv !== PV) throw new Error("هذه الغرفة من نسخة أخرى من اللعبة — اطلب من صاحبها تحديث الصفحة (أو حدّثها أنت)");
    // العدد الفعلي لا playerCount (قد يتقادم بعد إزالة منقطع) — والترانزاكشن تحسم السباق
    if (Object.keys(room.players || {}).length >= room.maxPlayers) throw new Error("الغرفة ممتلئة!");

    const myNum = await this._seatInLobby(code, name, myUid);
    if (!myNum) throw new Error("تعذّر الانضمام (الغرفة ممتلئة أو بدأت)!");
    this._myName = name;
    this._lobbyLost = null;

    this.roomCode  = code;
    this.playerNum = myNum;
    this._isMulti  = true;
    this._gameStarted = false;
    this._myUid = myUid;

    // عند انقطاع اللاعب: نعلّمه غير نشط
    // أثناء اللوبي/البحث: الانقطاع (تحديث الصفحة/إغلاقها) = خروج فوري
    // لا مهلة سماح هنا — وإلا يبقى اسمه في القائمة فتعلق جولة الموافقة بانتظار غائب
    onDisconnect(ref(db, `rooms/${code}/players/${myUid}`)).remove();
    this._listenLobby(code);
    this._listenForMultiMoves(code);
    this._listenClock(code);
    this._listenApproval(code);
    this._watchServerOffset();
    this._monitorConnection();
    this._listenSpectators(code);
    this._startLobbyAgeRenewal(code);
    return { code, myNum, cfg: room.cfg, maxPlayers: room.maxPlayers };
  }

  // مقعد في لوبي (معاملة تضمن رقماً فريداً) — للانضمام، وللعودة بعد انقطاع (1.9). يرجع رقم المقعد أو null
  async _seatInLobby(code, name, myUid) {
    // نستخدم transaction لضمان رقم لاعب فريد (يمنع تعارض الانضمام المتزامن)
    let myNum = null;
    const res = await txnAsJoiner(`rooms/${code}`, (cur) => {
      myNum = null;   // كل تشغيل يقرّر من جديد (مراجعة 3.3ب-1: الخاسر في سباق آخر مقعد كان يحتفظ برقم من تشغيل سابق)
      if (!cur) return cur;
      // لا كتابة بلا انضمام (3.3ب-1): كانت تعيد القيمة كما هي (كتابة بلا تغيير) — بعد قفل الغرف يرفضها الخادم ممن
      // ليس لاعباً، فتفشل برسالة خام بدل "الغرفة ممتلئة أو بدأت". الإلغاء هنا على قيمة الخادم الحقيقية (لا ذاكرة باردة)
      if (cur.status !== "lobby") return; // بدأت المباراة
      cur.players = cur.players || {};
      const present = Object.values(cur.players).filter(p => p && typeof p.num === 'number');
      const count = present.length;
      if (count >= cur.maxPlayers) return; // ممتلئة
      // رقم المقعد = أصغر رقم غير محجوز (لا "العدد + 1")
      // بعد المغادرات تصير الأرقام غير متتالية ({2,3} ثم {2})، فكان "العدد + 1"
      // يعطي العائد رقماً محجوزاً (2) → لاعبان بنفس الرقم → خانة تصويت واحدة لهما
      const used = new Set(present.map(p => p.num));
      let seat = 1;
      while (used.has(seat)) seat++;
      myNum = seat;
      // إن كان تصويت جارياً: ندخل كمنتظرين (خارج الجولة) حتى تُحسم
      // جولة ميتة (تجاوزت مهلتها بوضوح) لا تحبس منضمّاً — نتجاهلها
      const ap = cur.approval;
      const apAge = (ap && typeof ap.startedAt === 'number')
        ? (this.serverNow() - ap.startedAt) : Infinity;
      const voting = !!ap && ap.state === "asking" && apAge <= 25000;
      // المقعد كان لغيرنا وغادر: نُزيل أي قرار متبقٍّ له في الجولة (لا يُنسب إلينا)
      if (ap?.decisions && ap.decisions[myNum] != null) {
        cur.approval.decisions[myNum] = null;
      }
      cur.players[myUid] = voting
        ? { name, num: myNum, active: true, waiting: true, pv: PV }
        : { name, num: myNum, active: true, pv: PV };
      cur.playerCount = count + 1;   // العدد الفعلي (لا رقم المقعد)
      return cur;
    });

    // المقعد كما اعتمده الخادم فعلاً (لا كما ظنّه آخر تشغيل للدالة)
    const mine = res && res.committed && res.snapshot ? res.snapshot.child(`players/${myUid}`).val() : null;
    return mine && typeof mine.num === 'number' ? mine.num : null;
  }

  // ── 1.9 (3.6أ): انقطعتُ في اللوبي — أمر إزالة مقعدي نفّذه الخادم (قصداً: لا ينتظر أحدٌ غائباً). كانت الصفحة ترجع
  // للقائمة، أو تبقى في لوبي ليس فيه مقعدي ولا يراها أحد. الآن: "نعيد الاتصال…" ثم نستعيد مقعداً بمعاملة الانضمام نفسها،
  // وإن مُسحت الغرفة لأنها فرغت وأنا منشئها أعيدها بالكود نفسه وتذكرة عمر جديدة. امتلأت أثناء غيابي: "امتلأت الغرفة".
  async _rejoinLobby(code) {
    if (this._rejoining === code) return;
    this._rejoining = code;
    try {
      await this._waitOnline();
      if (this.roomCode !== code || this._gameStarted || this._lobbyLost !== code) return;
      const me = this._myUid, name = this._myName || getCurrentUser()?.displayName || "لاعب";
      let room = null;
      try { const snap = await get(ref(db, `rooms/${code}`)); room = snap.exists() ? snap.val() : null; } catch { return; }
      if (this.roomCode !== code || this._lobbyLost !== code) return;
      const h = this._lobbyHostData;
      if (!room && h && h.hostUid === me) {
        const tok = newAgeTok();
        await update(ref(db), {
          [`rooms/${code}`]: { cfg: h.cfg, status: "lobby", multi: true, maxPlayers: h.maxPlayers, hostUid: me,
            players: { [me]: { name, num: 1, active: true } }, playerCount: 1, turn: 1, move: { key: "", by: 0, seq: 0 },
            createdAt: serverTimestamp(), pv: PV, ...(h.public ? { public: true } : {}) },
          ...ageWrites(code, tok),
        });
        this._ageTok = { code, tok }; this._ageAt = Date.now();
        this.playerNum = 1;
      } else if (!room || room.status !== "lobby") {
        this._lobbyLost = null;
        this._cbPlayerLeft && this._cbPlayerLeft(room ? "started_without_me" : "host_left");
        return;
      } else {
        const num = await this._seatInLobby(code, name, me);
        if (this.roomCode !== code) return;
        if (!num) { this._lobbyLost = null; this._cbPlayerLeft && this._cbPlayerLeft("lobby_full"); return; }
        this.playerNum = num;
      }
      try { onDisconnect(ref(db, `rooms/${code}/players/${me}`)).remove(); } catch {}
      this._lobbyLost = null;
      this._cbPlayerLeft && this._cbPlayerLeft("rejoined");
    } catch {} finally { if (this._rejoining === code) this._rejoining = null; }
  }

  // المضيف يبدأ المباراة
  // need: العدد المطلوب (بحث عشوائي اكتمل) — غادر أحدهم قبل أن تصل المعاملة: لا بدء بعدد أقل بلا تصويت (مراجعة v41.1)
  async startMultiGame(voterNums = null, need = 0) {
    if (!this.roomCode) return;
    // بدء ذرّي في كتابة واحدة: تصفية اللاعبين + تحويل الحالة إلى "playing" معاً.
    // - يحدث مرة واحدة فقط مهما تعدّد من يظنّ نفسه مضيفاً (لا جلستان منفصلتان)
    // - سابقاً كانت الحالة تتحوّل أولاً ثم يُزال المنتظرون بخطوة لاحقة، فيستلم
    //   المنتظر لقطة "بدأت" وهو ما زال في القائمة → يدخل مباراة لم يصوّت عليها،
    //   ويُحسب رقمه في الدور الأول وتهيئة الساعة عند الجميع
    // - applyLocally:false → لا يرى أحد (ولا المضيف) إلا الحالة المعتمدة من الخادم
    const onlyVoters = Array.isArray(voterNums) && voterNums.length > 0;
    try {
      await runTransaction(ref(db, `rooms/${this.roomCode}`), (cur) => {
        if (!cur) return cur;
        if (cur.status !== "lobby") return;                 // بدأت أو انتهت → إلغاء بلا تكرار
        const kept = {};
        Object.entries(cur.players || {}).forEach(([uid, p]) => {
          if (!p || typeof p.num !== 'number') return;
          if (onlyVoters && !voterNums.includes(p.num)) return; // غير المصوّتين (المنتظرون) خارج المباراة
          const { waiting, ...rest } = p;                       // لا حالة "منتظر" داخل مباراة
          kept[uid] = rest;
        });
        const nums = Object.values(kept).map(p => p.num);
        if (nums.length < need) return;
        if (nums.length < 2) {
          // غادر مصوّت في اللحظة الأخيرة: لا مباراة بلاعب واحد — نعود لمرحلة التجميع
          if (onlyVoters) { cur.approval = null; cur.waitStartedAt = null; return cur; }
          return;                                            // إلغاء بلا تغيير
        }
        cur.players = kept;
        cur.playerCount = nums.length;
        // 3.6أ (المراجعة M7): من بدأ ومقعده — مرة واحدة. مقعدٌ أزاله أمر لوبي متأخر لحظة البدء يستعيده صاحبه برقمه المسجّل
        cur.startedWith = Object.fromEntries(Object.entries(kept).map(([uid, p]) => [uid, p.num]));
        cur.status = "playing";
        cur.turn = Math.min(...nums);                        // أصغر مقعد حاضر (لا "1" ثابتاً)
        return cur;
      }, { applyLocally: false });
    } catch {}
  }

  // استعادة مقعدي برقمي المسجّل في startedWith — ويُعاد كل 5 ثوانٍ (6 مرات) ما دام غائباً ولو لم تتغيّر الغرفة
  _restoreMySeat(code, sw, tries = 0) {
    if (this.roomCode !== code || tries > 6 || !this._myUid) return;
    this._restoredSeat = Date.now();
    // (خرجتُ قبل أن يُمحى مقعدي: أستعيده خارجاً كما كان — إعادة المراجعة N6: كان يعود "نشطاً" فينتظر الباقون بنكه كاملاً)
    const was = this._mySeatSeen && this._mySeatSeen.code === code ? this._mySeatSeen.seat : null;
    const seat = was && was.active === false
      ? { name: was.name || this._myName || "لاعب", num: sw, active: false, ...(typeof was.outReason === "string" ? { outReason: was.outReason } : {}), ...(typeof was.outAt === "number" ? { outAt: was.outAt } : {}) }
      : { name: this._myName || "لاعب", num: sw, active: true };
    try { update(ref(db, `rooms/${code}/players/${this._myUid}`), seat).catch(() => {}); } catch {}
    setTimeout(() => {
      const pl = this._lastPlayers;
      if (this.roomCode === code && pl && !pl[this._myUid] && this._online === true) this._restoreMySeat(code, sw, tries + 1);
    }, 5000);
  }

  // الاستماع للوبي (انضمام/خروج لاعبين + بدء المباراة)
  _listenLobby(code) {
    this._restoredSeat = false;
    const unsub = onValue(ref(db, `rooms/${code}`), (snap) => {
      if (!snap.exists()) {
        if (this._gameStarted) this.stopMatchLive({ remove: false });
        // 1.9: مُسحت وأنا منقطع (فرغت): أعيدها إن كنتُ منشئها حين أعود — لا نغادر الآن
        else if (this._lobbyLost === code || (this._online === false && this._myUid)) {
          this._lobbyLost = code;
          this._cbPlayerLeft && this._cbPlayerLeft("reconnecting");
          if (this._online === true) this._rejoinLobby(code);
          return;
        }
        this._cbPlayerLeft && this._cbPlayerLeft("host_left"); return;
      }
      const room = snap.val();
      const players = room.players || {};
      this._lastPlayers = players;   // v35.7: هل خرجتُ؟ (لا يُعاد إخراج من خرج)
      if (this._myUid && players[this._myUid]) this._mySeatSeen = { code, seat: players[this._myUid] };
      // 1.9: مقعدي غائب وأنا غير متصل (أمر الإزالة طُبّق) = "نعيد الاتصال…"، لا "أُزلت"؛ وعدتُ ومقعدي ما زال = لا شيء ضاع
      if (this._myUid && !this._gameStarted && room.status === "lobby") {
        if (players[this._myUid]) {
          if (this._lobbyLost === code) { this._lobbyLost = null; this._cbPlayerLeft && this._cbPlayerLeft("rejoined"); }
        } else if (this._online === false || this._lobbyLost === code) {
          if (this._lobbyLost !== code) { this._lobbyLost = code; this._cbPlayerLeft && this._cbPlayerLeft("reconnecting"); }
          if (this._online === true) this._rejoinLobby(code);
          this._cbLobby && this._cbLobby(players, room);
          return;
        }
      }
      // 3.6أ: بدأت ومقعدي اختفى (أمر إزالة لوبي متأخر نفّذه الخادم لحظة البدء) وأنا من الجالسين — أستعيده برقمي المسجّل
      const sw = room.startedWith && this._myUid ? room.startedWith[this._myUid] : null;
      // (مرة كل 5 ثوانٍ ما دام غائباً — المراجعة #18: كتابة استعادة ضاعت أو رُفضت كانت تتركه بلا مقعد للأبد)
      if (room.status === "playing" && typeof sw === "number" && !players[this._myUid] && this._online === true
          && Date.now() - (this._restoredSeat || 0) >= 5000) this._restoreMySeat(code, sw);
      // أُزلنا من الغرفة (كنّا منتظرين والمباراة بدأت بالمصوّتين) → نبحث من جديد
      if (this._myUid && !this._gameStarted && players && !players[this._myUid] && typeof sw !== "number"
          && Object.keys(players).length > 0) {
        this._cbPlayerLeft && this._cbPlayerLeft("removed_waiting");
        return;
      }
      // تحديث قائمة اللوبي
      this._cbLobby && this._cbLobby(players, room);
      // بدء المباراة
      if (room.status === "playing" && !this._gameStarted) {
        this._gameStarted = true;
        // دفعة الثغرات: المضيف الحالي يجدّد عمر الغرفة (الانتظار في اللوبي لا يأكل وقت المباراة)
        if (!this.isSpectator && this.playerNum != null)
          this._startAgeRenewal(code, () => this._lowestActiveSeat(this._lastPlayers || room.players) === this.playerNum);
        // 3.3ج-5ب: الغرفة العامة بدأت — مدخلها في الفهرس يُمحى (أي لاعب: لم تعد مفتوحة)
        if (room.public === true && room.cfg) dropOpenEntry(multiKind(room.maxPlayers), room.cfg.rows, code);
        if (this._openEntry && this._openEntry.code === code) this._openEntry = null;
        if (this._multiOpen && this._multiOpen.code === code) this._multiOpen = null;
        // عند بدء اللعب: نبدّل سلوك الانقطاع من "إزالة فورية" (المناسب للوبي)
        // إلى "ختم انقطاع" (مهلة السماح) — لكل اللاعبين، لا المضيف وحده.
        // الترتيب مهم (مراجعة v35.7): إلغاء أوامر مسار يلغي معها كل ما تحته — فالإلغاءات أولاً ثم الختم.
        // كان المنشئ يسلّح ختمه ثم يلغي أوامر الغرفة كلها فيُمسح الختم معها: لا يُخرَج بانقطاعه أبداً.
        // تُرسل الثلاثة معاً بترتيبها بلا انتظار: الخادم ينفّذ طلبات الاتصال الواحد بترتيبها، وانتظار
        // تأكيد الإلغاءات كان يُسقط التسليح كلياً لو انقطعنا قبل وصول التأكيد (مراجعة v35.7 الثالثة).
        // (وعودة الاتصال أثناء المباراة تعيد تسليحه على الاتصال الجديد — _monitorConnection)
        // 3.6أ: بلا ختم انقطاع (كان disconnectedAt ومهلة 10 ثوانٍ) — النبض والغياب ومهلة 20 ثانية (startMatchLive من الواجهة)
        try {
          const uid = this._myUid;
          if (this.playerNum === 1) onDisconnect(ref(db, `rooms/${code}`)).cancel().catch(() => {});   // مسح الغرفة (قديم)
          if (uid) onDisconnect(ref(db, `rooms/${code}/players/${uid}`)).cancel().catch(() => {});      // إزالة اللوبي
        } catch {}
        this._cbMultiStart && this._cbMultiStart(room);
      }
      // خروج لاعب أثناء اللعب (صار غير نشط). دفعة الثغرات (1.16): والغرفة "منتهية" أيضاً — تُعلَّم عند النهاية، وما بعدها
      // يبقى كما كان: من أُخرج أثناء غيابه وعاد بعد النهاية يُسجَّل خروجه، والخارج الحاضر يرى خسارته (كشفه المحاكي)
      if ((room.status === "playing" || room.status === "finished") && this._gameStarted) {
        this._cbPlayerLeft && this._cbPlayerLeft(players);
        this._drainLog();   // 3.8أ: خطٌّ انتظر خبر هذا الخروج
      }
    });
    this._unsubs.push(unsub);
  }

  // دفعة الثغرات (2026-12-02): عمر الغرفة يتجدّد لحظة بدء مباراتها وكل 30 دقيقة أثناءها. كان يبدأ من إنشائها فيشمل
  // الانتظار — غرفة انتظرت 50 دقيقة (الخاصة تنتظر حتى 55) يبقى لمباراتها نحو 12 دقيقة قبل أن يمسحها أول تنظيف (أي لاعب
  // يفتح اللعبة)، فتنقطع وهم يلعبون. تذكرة جديدة بوقت الخادم (القواعد تسمح للاعبي الغرفة)، والقديمة تُمحى في الكتابة
  // نفسها إن عرفناها (منشئ الغرفة)؛ وإلا يمحوها التنظيف بعد ساعتها (محاولة مرفوضة واحدة ثم التذكرة وحدها). من يجدّد:
  // في الثنائي المنشئ (الخصم يخرج = تنتهي المباراة)؛ وفي الجماعي أصغر مقعد نشط — يحسبه كل لاعب من القائمة نفسها عند كل
  // تجديد، فينتقل تلقائياً إن خرج صاحبه (المراجعة M1: كان "المضيف" من hostNum، ولا يُكتب في البحث العشوائي ولا يُصحَّح
  // حين يُزال مقعد بالانقطاع — فلا يجدّد أحد، وتُمسح غرفة لوبي انتظر طويلاً أثناء مباراتها)
  _renewRoomAge(code) {
    if (!code || code !== this.roomCode || this.isSpectator || this._leaving) return Promise.resolve(false);
    const prev = this._ageTok && this._ageTok.code === code ? this._ageTok.tok : null;
    const tok = newAgeTok();
    return update(ref(db), { ...ageWrites(code, tok), ...agePairNull(prev) })
      .then(() => {
        if (this.roomCode === code) { this._ageTok = { code, tok }; this._ageAt = Date.now(); this._refreshMyOpen(code); }
        return true;
      }, () => false);
  }
  // mine(): هل التجديد عليّ الآن؟ (الثنائي: دائماً للمنشئ؛ الجماعي: أصغر مقعد نشط في آخر قائمة وصلت)
  // 3.6أ (قرار 9): waiting — يبدأ وهي تنتظر (now:false — الإنشاء كتب عمرها للتوّ)، ويستمر ما دامت تنتظر؛ وبدء مباراتها
  // يعيد تشغيله بتجديد فوري (كما في دفعة الثغرات)
  _startAgeRenewal(code, mine = () => true, { now = true, waiting = false } = {}) {
    this._stopAgeRenewal();
    this._ageWaiting = waiting ? code : null;
    this._ageMine = mine;
    if (now && mine()) this._renewRoomAge(code);
    this._ageTimer = setInterval(() => this._ageTick(code), AGE_RENEW_MS);
  }
  // دورة التجديد: غرفة غادرناها، أو انتظار انتهى بلا مباراة جارية — يتوقف. وغرفتي الخاصة المنتظرة إن لم يتجدّد عمرها
  // 55 دقيقة (صفحة جُمّدت في الخلفية ثم عادت — مؤقّتها المتأخر يصل أولاً) لا تُجدَّد: رقمها صار يُقرأ — ننهي انتظارها
  _ageTick(code) {
    if (this.roomCode !== code || (!this._gameStarted && this._ageWaiting !== code)) { this._stopAgeRenewal(); return; }
    if (!this._gameStarted && !this._duoPublic && this._stillHostingDuo(code) && this._ageStale()) {
      this._stopAgeRenewal(); this._hostExpire(code); return;
    }
    if (!this._ageMine || this._ageMine()) this._renewRoomAge(code);
  }
  _ageStale() { return this._ageAt > 0 && Date.now() - this._ageAt > AGE_STALE_MAX; }
  // لوبي جماعي ينتظر: يجدّد أصغر مقعد حاضر (عادةً منشئه، وهو وحده يعرف التذكرة القديمة فيمحوها)
  _startLobbyAgeRenewal(code) {
    this._startAgeRenewal(code, () => this._lowestActiveSeat(this._lastPlayers) === this.playerNum, { now: false, waiting: true });
  }
  // 3.6أ: مدخل غرفتي المنتظرة في الفهرس بوقت جديد مع كل تجديد — الباحثون يتخطّون مدخلاً قارب الساعة ويمحون ما تجاوزها،
  // فكانت الغرفة العامة تختفي من البحث بعد ساعة وصاحبها ينتظر. المدخل لا يكتبه إلا صاحبه (القواعد)، ولا أمر انقطاع جديد
  // (أمر الإنشاء ما زال مسلّحاً للثنائي، واللوبي بلا أمر أصلاً)
  _refreshMyOpen(code) {
    if (this._gameStarted) return;
    let p = null, uid = "";
    if (this._openEntry && this._openEntry.code === code) { p = openPath(this._openEntry.kind, this._openEntry.rows, code); uid = getCurrentUser()?.uid || ""; }
    else if (this._multiOpen && this._multiOpen.code === code) { p = openPath(this._multiOpen.kind, this._multiOpen.rows, code); uid = this._multiOpen.uid; }
    if (!p || !uid) return;
    try { set(ref(db, p), openEntry(uid)).catch(() => {}); } catch {}
  }
  _lowestActiveSeat(players) {
    const nums = Object.values(players || {}).filter(p => p && typeof p === "object" && p.active !== false && typeof p.num === "number").map(p => p.num);
    return nums.length ? Math.min(...nums) : null;
  }
  // نهاية المباراة (طبيعية، أو بخروج، أو اختفاء الغرفة): لا تجديد بعدها — الغرفة المنتهية تُترك لتنظيفها (المراجعة L1)
  stopAgeRenewal() { this._stopAgeRenewal(); }
  _stopAgeRenewal() { if (this._ageTimer) { clearInterval(this._ageTimer); this._ageTimer = null; } this._ageWaiting = null; }

  // 1.16 (دفعة الثغرات 2026-12-02): نهاية الجماعية تُعلَّم "منتهية" كما تنتهي الثنائية — كانت تبقى "جارية" حتى ينظّفها مرور
  // ساعة، فالمشاهدة بكودها تدخل على حالتها القديمة وساعتها ("نفد الوقت"). الآن ترفضها ("انتهت هذه المباراة!").
  // معاملة على الحالة وحدها: فقط غرفة ما زالت "جارية" — لا تُنشئ عقدة فوق غرفة مُسحت، ولا تمسّ "منتهية" أو لوبي غيرها.
  // كل لاعب يصل للنهاية يكتبها (أولهم يكفي، والبقية بلا أثر)؛ والمشاهد لا يكتب
  async markMultiFinished() {
    const code = this.roomCode;
    if (!code || !this._isMulti || this.isSpectator || this._dormant) return false;
    this._stopAgeRenewal();
    // بعد حركاتي المعلّقة (الأخيرة منها): "منتهية" قبلها = رفض الحركة الأخيرة (القواعد: لا حركة في مباراة منتهية)
    if ((this._turnPending || 0) > 0) { try { await this._turnChain; } catch {} }
    try {
      const res = await runTransaction(ref(db, `rooms/${code}/status`), (cur) => (cur === "playing" ? "finished" : undefined), { applyLocally: false });
      return !!(res && res.committed);
    } catch { return false; }
  }

  // إرسال حركة متعددة (مع رقم الدور التالي)
  async pushMultiMove(lineKey, nextTurn, seq, bankLeft = null) {
    return this.pushTurn({ key: lineKey, nextTurn, bankLeft });
  }

  // نقل الدور بدون حركة (انتهاء الوقت) — عبر نفس سجل الحركات (3.6أ: برقمه، والدور معه في كتابة واحدة)
  // w (3.8أ): المقعد الذي يُنقل عنه الدور
  async pushTurnSkip(nextTurn, w = this.playerNum) {
    return this.pushTurn({ key: "__skip__", w, nextTurn });
  }

  // ══ مطابقة عشوائية جماعية (3-4) — تطابق العدد والحجم ══════════
  async findRandomMultiMatch(cfg, name, wantedPlayers) {
    if (!this._sessionTaken || this._dormant) await this.ensureSession();
    const myUid = getCurrentUser()?.uid || ("guest_" + Date.now());
    // نبحث عن غرفة جماعية عامة مطابقة (نفس العدد المطلوب + نفس الحجم) وفيها مكان
    // ملاحظة: أثناء التصويت (approval.state === "asking") لا نمنع الانضمام،
    // بل ندخل بحالة "منتظر" (waiting) خارج التصويت — فلا تشتيت في غرف متوازية
    let foundCode = null;
    // 3.3ج-5ب: المرشّحون من فهرس الغرف المفتوحة (الأقدم أولاً)، وكل غرفة تُقرأ برقمها — لا شجرة الغرف كلها
    const kind = multiKind(wantedPlayers);
    pages: for await (const page of openRoomPages(kind, cfg.rows)) {
    // دفعات من 3 غرف تُقرأ معاً، ونتوقف عند أول غرفة مناسبة — لا كل غرف الصفحة (مراجعة ج-5ب)
    for (let b = 0; b < page.length; b += 3) {
    const entries = page.slice(b, b + 3);
    const rooms = await Promise.all(entries.map(e =>
      get(ref(db, `rooms/${e.code}`)).then(s => ({ ok: true, room: s.exists() ? s.val() : null })).catch(() => ({ ok: false }))));
    for (let i = 0; i < entries.length; i++) {
      const code = entries[i].code, got = rooms[i];
      if (!got.ok) continue;
      const room = got.room;
      // مدخلٌ غرفته لم تعد لوبي عاماً بهذا العدد والحجم (اختفت أو بدأت أو لا تطابق): يُمحى من الفهرس (القواعد تسمح لأي أحد)
      if (!room || room.multi !== true || room.public !== true || room.status !== "lobby"
          || Number(room.maxPlayers) !== Number(wantedPlayers) || !room.cfg || Number(room.cfg.rows) !== Number(cfg.rows)) {
        dropOpenEntry(kind, cfg.rows, code); continue;
      }
      // العدد الفعلي من القائمة لا من playerCount: قد يتقادم حين يُزال لاعب
      // بانقطاعه (onDisconnect يزيل عقدته فقط) فتبدو الغرفة ممتلئة وهي ليست كذلك
      const present = Object.keys(room.players || {}).length;
      if (!present) {
        // غرفة مهجورة (لوبي بلا لاعبين — كان يمسحها المسح الكامل): تُمسح هي وعمرها ومدخلها معاً (القواعد تسمح لأي أحد)
        try { update(ref(db), { [`rooms/${code}`]: null, [`roomAge/${code}`]: null, [openPath(kind, cfg.rows, code)]: null }).catch(() => {}); } catch {}
        continue;
      }
      if (room.pv !== PV) continue;   // 3.6أ: لوبي صفحة من نسخة أخرى — لا ندخله (ولا نمحو مدخله: صفحاتها تجده)
      // ملاحظة: لا نمنع العودة للغرفة التي غادرناها — المنع كان يشتّت
      // لاعبَين متاحين في غرفتين منفصلتين. الحماية الحقيقية: الرافض لا يُحبس
      // في جولته (أدناه + في الواجهة)، وقراره القديم يُزال عند عودته.
      if (Number(room.maxPlayers) !== Number(wantedPlayers) || !room.cfg || Number(room.cfg.rows) !== Number(cfg.rows)
          || (room.players && room.players[myUid])) continue;
      const voting = room.approval && room.approval.state === "asking";
      // أثناء التصويت: ندخل كمنتظرين ما لم يكتمل عدد المنتظرين لتجمّع مستقل
      if (voting) {
        const waitingCount = Object.values(room.players || {})
          .filter(p => p && p.waiting === true).length;
        if (waitingCount >= Number(wantedPlayers)) continue; // يكفون لتجمّع خاص → غرفة جديدة
        foundCode = code; break pages;
      }
      if (present < room.maxPlayers) { foundCode = code; break pages; }
    }
    }
    }

    if (foundCode) {
      try {
        const res = await this.joinMultiRoom(foundCode, name);
        return { role: "joiner", ...res };
      } catch { /* امتلأت في سباق — ننشئ بدلاً */ }
    }
    // لا غرفة مناسبة — ننشئ غرفة جماعية عامة وننتظر
    const { code, left } = await this.createMultiRoom(cfg, name, wantedPlayers);
    // تُركت أثناء إنشائها (ألغى البحث): لا نكتب "عامة" على غرفة تركناها — كانت تُنشئ عقدة بقايا {public:true} بعد
    // مسحها، وبعد قفل الغرف تُرفض ممن لم يعد لاعباً فيها (مراجعة 3.3ب-1)
    if (left) return { role: "cancelled", code };
    // "عامة" ومدخلها في فهرس الغرف المفتوحة في كتابة واحدة (3.3ج-5ب). لا أمر محو عند الانقطاع: انقطاع المنشئ في اللوبي
    // يُزيله هو وحده والغرفة تستمر للباقين (مفتوحة) — ولوبي فرغ يمسحه هو ومدخله من يصادفه في البحث
    await update(ref(db), { [`rooms/${code}/public`]: true, [openPath(kind, cfg.rows, code)]: openEntry(myUid) });
    // 3.6أ (قرار 9): وقت المدخل يتجدّد مع عمر اللوبي ما دمت فيه (المدخل لا يكتبه غير صاحبه — القواعد)
    if (this.roomCode === code && !this._gameStarted) this._multiOpen = { kind, rows: cfg.rows, code, uid: myUid };
    if (this._lobbyHostData && this.roomCode === code) this._lobbyHostData.public = true;
    return { role: "creator", code };
  }

  // ══ الخروج من مباراة جماعية جارية (v35.7) ══
  // كل إخراج يكتب مع active:false **سببه** (outReason) و**لحظته** (outAt، ختم الخادم):
  // السبب للشارة ولقاعدة العملات، واللحظة لترتيب الخارجين بترتيب خروجهم (أول من خرج = آخر مركز).
  // **ذرّياً ومرة واحدة**: من خرج لا يُعاد إخراجه — كتابة ثانية (جهاز آخر أنقذ نافد الوقت، أو
  // كتابة جهاز كان منقطعاً ووصلت متأخرة) كانت ستغيّر سببه ولحظته فيتغيّر مركزه عند الآخرين.
  // applyLocally:false: لا يرى أحد إلا ما اعتمده الخادم (لا لاعب يختفي لحظياً من القائمة).
  // المعاملة على قائمة اللاعبين كلها (لا مقعد واحد): الخادم يرتّب الخروجات المتزامنة واحداً بعد
  // الآخر، ويرجع القائمة كما اعتمدها — فيها كل خروج سبق خروجنا، فمركزنا منها لا يتكرّر مع أحد.
  // pick(uid, player) يختار المقعد. محاولة واحدة، ونتيجتها تميّز ثلاث حالات (مراجعة v35.7 الثانية):
  //   { ok: true,  players } — اعتُمد الإخراج، والقائمة كما اعتمدها الخادم
  //   { ok: false, players } — لا شيء يُكتب: لا مقعد بهذا الوصف، أو خرج قبلنا (القائمة كما هي عند الخادم)
  //   { ok: false, error: true } — أُلغيت المعاملة أو فشلت: كتابة محلية على المسار نفسه (مسح ختم
  //     الانقطاع مثلاً)، أو تطبيق Firebase أوامر انقطاعنا محلياً لحظة انقطاعنا — يستحق إعادة المحاولة.
  // code: غرفة محدّدة (مهمة انسحاب تكمل بعد مغادرتنا لها)
  async _markOutAttempt(pick, reason, extra = {}, code = this.roomCode) {
    if (!code || this._dormant) return { ok: false, error: !this._dormant };
    try {
      const res = await runTransaction(ref(db, `rooms/${code}/players`), (cur) => {
        // ذاكرة محلية باردة: null لا يُلغي (الإلغاء كان سيُسقط الإخراج بصمت) — الخادم يرفضها
        // لاختلاف القيمة فتُعاد المحاولة بالقيمة الحقيقية؛ ولو القائمة غير موجودة فعلاً: لا شيء
        if (cur === null) return null;
        const hit = Object.entries(cur).find(([uid, p]) => p && pick(uid, p));
        if (!hit) return;                                   // لا مقعد بهذا الوصف
        const [uid, p] = hit;
        if (p.active === false) return;                     // خرج قبلنا: لا نعيد إخراجه
        // 3.6ب (مراجعة H1): خروجي أنا بمعرّف جلستي — القواعد لا تقبله من صفحة فقدت الجلسة (هاتف استيقظ بعد نقل المباراة)
        cur[uid] = { ...p, ...extra, active: false, outReason: reason, outAt: serverTimestamp(), ...(uid === this._myUid ? { s: SESSION } : {}) };
        return cur;
      }, { applyLocally: false });
      const players = res && res.snapshot ? (res.snapshot.val() || null) : null;
      return res && res.committed && players ? { ok: true, players } : { ok: false, players };
    } catch { return { ok: false, error: true }; }
  }
  // الواجهة القديمة: القائمة المعتمدة أو null (لإخراج الآخرين: تتكرّر من كل جهاز ومع كل لقطة)
  async _markOutWhere(pick, reason, extra = {}) {
    const r = await this._markOutAttempt(pick, reason, extra);
    return r.ok ? r.players : null;
  }
  // لخروجي أنا: نعيد المحاولة إن أُلغيت المعاملة (بعد عودة الاتصال) — خروجي لا يكرّره جهاز غيري
  async _markOutReliably(pick, reason, extra = {}, { code = this.roomCode, tries = 3, onRetry = null } = {}) {
    let r = { ok: false, error: true };
    for (let i = 0; i < tries; i++) {
      r = await this._markOutAttempt(pick, reason, extra, code);
      if (!r.error) return r;
      await this._waitOnline();
      if (onRetry) { try { onRetry(); } catch {} }
      await new Promise(res => setTimeout(res, 300 * (i + 1)));
    }
    return r;
  }
  // ينتظر اتصالاً بالخادم (مستمع مستقل: مستمعات الغرفة قد تُفصل بالمغادرة قبل أن ينتهي من يحتاجه)
  _waitOnline() {
    return new Promise(resolve => {
      let unsub = null, done = false;
      const finish = () => { if (done) return; done = true; resolve(); if (unsub) { try { unsub(); } catch {} } };
      try {
        unsub = onValue(ref(db, ".info/connected"), snap => { if (snap.val() === true) finish(); });
        if (done && unsub) { try { unsub(); } catch {} }
      } catch { finish(); }
    });
  }
  // هل مقعدي خارج في آخر قائمة وصلتنا؟ (اختصار محلي قبل المعاملة)
  _iAmOutLocally() {
    const me = this._lastPlayers && this._myUid ? this._lastPlayers[this._myUid] : null;
    return !!(me && me.active === false);
  }
  // مقعدي موجود ونشط في آخر قائمة وصلتنا؟ — شرط تسليح ختم الانقطاع: ختمٌ على مقعد غير موجود يكتب
  // عند إغلاق الصفحة مقعداً شبحاً بلا رقم ولا اسم (مقعد حذفه أمر "إزالة اللوبي" قبل إلغائه — موثّق لـ3.6).
  // (قد تُظهر النسخة المحلية مقعدي محذوفاً وهو باقٍ عند الخادم: Firebase يطبّق محلياً أمر إزالة لم يصله
  //  تأكيد إلغائه — لذلك ننتظر لقطة الخادم بعد العودة بدل الحكم لحظة الاتصال)
  _mySeatLive() {
    const me = this._lastPlayers && this._myUid ? this._lastPlayers[this._myUid] : null;
    return !!(me && me.active !== false && Number.isInteger(me.num));
  }

  // تعليم نفسي/لاعب آخر خارج المباراة (نفاد بنك الوقت — نمط bank)
  // يرجع قائمة اللاعبين كما اعتمدها الخادم بعد خروجي (أو null)
  async markSelfInactive() {
    if (!this.roomCode || !this._myUid || this._iAmOutLocally()) return null;
    const me = this._myUid;
    const r = await this._markOutReliably(uid => uid === me, "time");
    return r.ok ? r.players : null;
  }
  async markPlayerInactiveByNum(num) {
    return this._markOutWhere((uid, p) => p.num === num, "time");
  }

  // ══ الساعة المركزية (بنك الوقت أونلاين — مرجع Firebase موحّد) ══
  // فرق توقيت الجهاز عن سيرفر Firebase (يُحسب مرة، للتزامن الدقيق)
  _watchServerOffset() {
    const offRef = ref(db, ".info/serverTimeOffset");
    const unsub = onValue(offRef, snap => { this._serverOffset = snap.val() || 0; });
    this._unsubs.push(unsub);
  }
  serverNow() { return Date.now() + (this._serverOffset || 0); }

  // تهيئة الساعة عند بدء المباراة (المضيف/المنشئ فقط)
  // 3.6أ: ومعها بدء المباراة بساعة الخادم (أول 9 ثوانٍ حضور) ورصيد غياب كل لاعب (قرار 2)
  async initClock(banks, firstPlayer) {
    if (!this.roomCode || this._dormant) return;
    const budget = {};
    for (const n of Object.keys(banks || {})) budget[n] = BUDGET_MS;
    await update(ref(db, `rooms/${this.roomCode}/clock`), {
      banks, currentPlayer: firstPlayer, turnStartAt: serverTimestamp(), startedAt: serverTimestamp(), budget,
    });
  }

  _listenClock(code) {
    const unsub = onValue(ref(db, `rooms/${code}/clock`), snap => {
      if (!snap.exists()) return;
      const clk = snap.val();
      this._lastClock = clk; // نخزّن آخر حالة (قد تصل قبل تسجيل الـ callback)
      // 2ب: بدأت ساعتها — نُدرجها في فهرس المباريات الجارية (إن لم تُدرج؛ وعند الرجوع لها أيضاً)
      if (!this.isSpectator && clk && typeof clk.startedAt === "number") this._ensureWatchEntry(code);
      this._cbClock && this._cbClock(clk);
    });
    this._unsubs.push(unsub);
  }
  onClock(cb) {
    this._cbClock = cb;
    // تسليم آخر حالة ساعة وصلت قبل التسجيل (تفادي فقدان الحالة الأولى)
    if (this._lastClock) cb(this._lastClock);
  }

  // ══ 3.6أ: الحضور في المباراة — النبض، والغياب ومهلته، والساعة الموقوفة، ورصيد الغياب، والنتيجة الواحدة ══
  // كل لاعب في مباراة جارية ينبض كل 3 ثوانٍ في live/<الكود>/<مقعده> (خارج الغرفة: لا يوقظ مستمعي الغرفة كل نبضة)،
  // وأمر انقطاعه يمحو نبضه. صفحة حاضرة ومتصلة ترى نبض غيرها غاب 9 ثوانٍ (أو مُحي ودام محوه ثانيتين) فتكتب away له —
  // ومعها إيقاف ساعته إن كان الدور له (بنكه حتى آخر نبض له). يعود: يُمحى away ويُخصم من رصيده ما غاب فعلاً، وتُستأنف
  // ساعته. وإن تجاوز المهلة الفعلية: النتيجة (الثنائي) أو خروجه (الجماعي). القواعد تتحقق من كل ذلك بساعة الخادم.
  // لا حكم بلا اتصال (المراجعة H1): صفحة غير متصلة، أو عادت للتوّ، لا تكتب غياب أحد.
  startMatchLive(code = this.roomCode, seat = this.playerNum) {
    if (!code || !seat || this.isSpectator || this._dormant) return;
    if (this._liveCode === code && this._liveSeat === seat) return;
    this.stopMatchLive({ remove: false });
    this._liveCode = code; this._liveSeat = seat;
    this._live = {}; this._lastBeatT = {}; this._missingSince = {}; this._awayMap = {}; this._matchResult = null; this._resultPending = 0; this._resultGen = (this._resultGen || 0) + 1;
    this._firstSeen = {}; this._inflight = {}; this._beatOkAt = 0; this._beatDenied = 0; this._clockInitAt = 0;
    const r = ref(db, `live/${code}/${seat}`);
    try { onDisconnect(r).remove().catch(() => {}); } catch {}
    this._beat();
    this._beatTimer = setInterval(() => this._beat(), BEAT_MS);
    const u1 = onValue(ref(db, `live/${code}`), snap => {
      const v = snap.exists() ? (snap.val() || {}) : {};
      const now = Date.now();
      for (const k of new Set([...Object.keys(this._live), ...Object.keys(v)])) {
        const b = v[k];
        if (b && typeof b.t === "number") { this._lastBeatT[k] = b.t; delete this._missingSince[k]; }
        else if (this._live[k] && this._missingSince[k] == null) this._missingSince[k] = now;
      }
      this._live = v;
      // نبضي مُحي وأنا متصل: أمر انقطاع متأخر من اتصال قديم نفّذه الخادم بعد عودتي — نعيده فوراً (قبل أن يُحسب غياباً)
      // (مرة في الثانية على الأكثر، وتتوقف بعد 5 رفضات متتالية — المراجعة #15: نبض يُرفض وأنا متصل كان يعيد نفسه بلا نهاية)
      if (!v[seat] && this._online === true && this._liveCode === code && Date.now() - (this._rebeatAt || 0) >= 1000 && (this._beatDenied || 0) < 5) {
        this._rebeatAt = Date.now(); this._beat();
      }
    }, () => {});
    const u2 = onValue(ref(db, `rooms/${code}/away`), snap => {
      this._awayMap = snap.exists() ? (snap.val() || {}) : {};
      try { this._cbAway && this._cbAway(this.awayInfo()); } catch {}
    }, () => {});
    const u3 = onValue(ref(db, `rooms/${code}/result`), snap => {
      if (!snap.exists() || this._liveCode !== code) return;
      const res = snap.val();
      // نتيجتي أنا وكتابتها لم تُحسم: Firebase يعرضها هنا قبل أن يقبلها الخادم — وقد يرفضها (عاد الغائب ينبض، أو سبقتها
      // نتيجة غيري). لا نعمل بها حتى تُقبل (_acceptResult من مسار نجاح الكتابة)؛ رُفضت: يصلنا هنا ما عند الخادم فعلاً
      // (إعادة المراجعة R1: كانت تُعرض "فزت" ويتوقف النبض، والخادم ما زال "جارية" — فيفوز الآخر بغيابي)
      if (res && res.by === this._liveSeat && (this._resultPending || 0) > 0) return;
      this._acceptResult(code, res);
    }, () => {});
    this._liveUnsubs.push(u1, u2, u3);
    this._absTimer = setInterval(() => { try { this._absenceTick(); } catch {} }, 1000);
  }
  // remove: محو نبضي (انتهت المباراة أو غادرت) — لا نمحوه حين ننتقل لمباراة أخرى فقط
  stopMatchLive({ remove: rm = true } = {}) {
    if (this._beatTimer) { clearInterval(this._beatTimer); this._beatTimer = null; }
    if (this._absTimer) { clearInterval(this._absTimer); this._absTimer = null; }
    this._liveUnsubs.forEach(u => { try { u(); } catch {} });
    this._liveUnsubs = [];
    const code = this._liveCode, seat = this._liveSeat;
    this._liveCode = null; this._liveSeat = null;
    this._awayMap = {}; this._live = {};   // المراجعة #17: لا بقايا مباراة انتهت في awayInfo
    if (code && seat) {
      const r = ref(db, `live/${code}/${seat}`);
      try { onDisconnect(r).cancel().catch(() => {}); } catch {}
      if (rm) { try { remove(r).catch(() => {}); } catch {} }
    }
  }
  _beat() {
    const code = this._liveCode, seat = this._liveSeat;
    if (!code || !seat || this._dormant) return;
    // مقعدي غائب من القائمة (أُزيل للتوّ ويُستعاد): القواعد لا تقبل نبضاً لغير الجالس — ننتظر عودته
    if (this._isMulti && this._lastPlayers && this._myUid && !this._lastPlayers[this._myUid]) return;
    try {
      set(ref(db, `live/${code}/${seat}`), { t: serverTimestamp(), s: SESSION })
        .then(() => { if (this._liveCode === code) { this._beatOkAt = Date.now(); this._beatDenied = 0; } },
              (e) => { if (isDenied(e)) this._beatDenied = (this._beatDenied || 0) + 1; });
    } catch {}
  }
  lobbyReconnecting() { return !!this._lobbyLost && this._lobbyLost === this.roomCode; }
  onAwayChange(cb) { this._cbAway = cb; if (cb) { try { cb(this.awayInfo()); } catch {} } }
  onMatchResult(cb) { this._cbResult = cb; if (cb && this._matchResult) { const r = this._matchResult; setTimeout(() => { if (this._cbResult === cb) cb(r); }, 0); } }
  matchResult() { return this._matchResult; }
  // الغائبون الآن ومواعيدهم: { <مقعد>: { at, grace, endsAt, declareAt } } — بساعة الخادم
  awayInfo() {
    const out = {}, clk = this._lastClock || {};
    for (const [k, at] of Object.entries(this._awayMap || {})) {
      if (typeof at !== "number") continue;
      out[k] = { at, ...graceTimes(this._isMulti, at, clk.budget ? clk.budget[k] : undefined) };
    }
    return out;
  }
  // مقاعد غيري في المباراة: الثنائي الخصم، والجماعي النشطون (من خرج لا يُحكم بغيابه)
  _otherSeats() {
    const me = this._liveSeat;
    if (!this._isMulti) return [me === 1 ? 2 : 1];
    return Object.values(this._lastPlayers || {})
      .filter(p => p && typeof p.num === "number" && p.active !== false && p.num !== me).map(p => p.num);
  }
  _seatAbsentNow(s) {
    const clk = this._lastClock || {};
    return seatAbsent({ beat: this._live[s] || null, missingSince: this._missingSince[s] ?? null,
      startedAt: clk.startedAt, srvNow: this.serverNow(), localNow: Date.now() });
  }
  // من يكتب عن المقعد s: أصغر مقعد حاضر غيره (الثنائي: أنا) — وغيره بعد مهلة إن لم تُكتب (المكلَّف بلا شبكة)
  _mineToWrite(s, key, lateMs) {
    const me = this._liveSeat, away = this._awayMap || {};
    const present = this._otherSeats().filter(x => x !== s && typeof away[x] !== "number" && !this._seatAbsentNow(x));
    const lowest = Math.min(me, ...present);
    const k = key + ":" + s;
    if (this._firstSeen[k] == null) this._firstSeen[k] = Date.now();
    return lowest === me || Date.now() - this._firstSeen[k] >= lateMs;
  }
  _clearSeen(key, s) { delete this._firstSeen[key + ":" + s]; }
  // كتابة مرة واحدة لكل شرط حتى يُحسم (أو تفشل فتُعاد بعد 5 ثوانٍ)
  _once(key, fn) {
    const f = this._inflight[key];
    if (f && Date.now() - f < 5000) return;
    this._inflight[key] = Date.now();
    try { Promise.resolve(fn()).catch(() => {}); } catch {}
  }
  _absenceTick() {
    const code = this._liveCode, me = this._liveSeat;
    if (!code || !me || this.isSpectator || this._leaving) return;
    if (this._matchResult) return;      // (النبض يبدأ مع لوحة المباراة — المنضمّ الثنائي لا يرفع _gameStarted)
    if (this._online !== true) return;
    if (this._isMulti && this._iAmOutLocally()) return;
    const away = this._awayMap || {}, sNow = this.serverNow();
    // عدتُ: علامة غيابي تُمحى ويُخصم من رصيدي ما غبت، وتُستأنف ساعتي (نبضي مؤكَّد من الخادم للتوّ) — فوراً
    if (typeof away[me] === "number" && Date.now() - this._beatOkAt < 2 * BEAT_MS) this._once("ret:" + me, () => this._writeReturn(me));
    // لا حكم على غيري قبل أن تمضي 9 ثوانٍ على عودتي (المراجعة #14: كان 3 — انقطعا معاً فعاد أحدهما أسرع، فكتب غياب الآخر
    // وهو ما زال يعيد الاتصال، وخصم من رصيده)
    if (Date.now() - this._onlineSince < ABSENT_MS) return;
    for (const s of this._otherSeats()) {
      const absent = this._seatAbsentNow(s);
      if (typeof away[s] === "number") {
        this._clearSeen("away", s);
        const b = this._live[s];
        if (!absent && b && typeof b.t === "number" && sNow - b.t <= ABSENT_MS) {
          // عاد ولم تمحُ صفحته علامته بعد (أو لا تستطيع): يمحوها أي حاضر بعد 4 ثوانٍ
          this._clearSeen("grace", s);
          if (this._mineToWrite(s, "back", 4000) && Date.now() - this._firstSeen["back:" + s] >= 4000) this._once("ret:" + s, () => this._writeReturn(s));
          continue;
        }
        this._clearSeen("back", s);
        // المراجعة #1: نبض بعد علامته ثم غاب ثانية — القواعد لا تقبل نتيجة لهذه العلامة: نمحوها (بخصمها) وتُكتب علامة جديدة
        if (b && typeof b.t === "number" && b.t > away[s]) {
          if (this._mineToWrite(s, "stale", 3000)) this._once("ret:" + s, () => this._writeReturn(s));
          continue;
        }
        this._clearSeen("stale", s);
        const { endsAt } = graceTimes(this._isMulti, away[s], (this._lastClock || {}).budget?.[s]);
        if (sNow >= endsAt + 300 && this._mineToWrite(s, "grace", 3000)) this._once("exp:" + s, () => this._expireAbsent(s));
        continue;
      }
      this._clearSeen("back", s); this._clearSeen("grace", s); this._clearSeen("stale", s);
      if (absent) { if (this._mineToWrite(s, "away", 4000)) this._once("away:" + s, () => this._writeAway(s)); }
      else this._clearSeen("away", s);
    }
    if (this._isMulti) this._fixStuckTurn();
  }
  // المراجعة #13 (الجماعي): الدور عند الخادم على مقعد خرج (كتب أحدهم خروجه وسقط قبل نقل الدور) — الساعة عالقة عليه
  // موقوفة ولا يُحاسَب التالي. أصغر حاضر (وغيره بعد 3 ثوانٍ) ينقله لمن بعده
  _fixStuckTurn() {
    const clk = this._lastClock || {}, cp = Number(clk.currentPlayer);
    if (!Number.isInteger(cp)) return;
    const seats = Object.values(this._lastPlayers || {}).filter(p => p && typeof p.num === "number");
    const cur = seats.find(p => p.num === cp);
    if (!cur || cur.active !== false) { this._clearSeen("stuck", cp); return; }
    const act = seats.filter(p => p.active !== false).map(p => p.num).sort((a, b) => a - b);
    const next = act.find(n => n > cp) ?? act[0];
    if (next == null || next === cp) return;
    const k = "stuck:" + cp;
    if (this._firstSeen[k] == null) { this._firstSeen[k] = Date.now(); return; }
    if (Date.now() - this._firstSeen[k] < 3000) return;
    if (this._mineToWrite(cp, "stuckw", 3000)) this._once(k, () => this.pushTurn({ key: "__skip__", w: cp, nextTurn: next, clock: true }));
  }
  // المراجعة #9: ساعة المباراة يكتبها أصغر مقعد حين تظهر لوحته — لم تظهر (أُغلقت صفحته بين الانضمام والإطلاق): بلا بدء لا غياب
  // يُحكم ولا نفاد، فتتجمّد. كل لاعب يكتبها بعد مهلة (بترتيب مقعده) إن لم تُكتب — بالقيم نفسها؛ القواعد تقبل أول تهيئة وحدها
  ensureClock(banks, firstPlayer, afterMs) {
    const code = this.roomCode;
    if (!code || this.isSpectator) return;
    setTimeout(() => {
      if (this.roomCode !== code || this._matchResult) return;
      const clk = this._lastClock;
      if (clk && typeof clk.startedAt === "number") return;
      // ساعة بلا بدء لكن لها دور، أو حركات لُعبت (ضاعت تهيئته وحدها): نكتب البدء ورصيد الغياب فقط — لا نعيد الدور والبنوك
      // لأولها (إعادة المراجعة N7)
      if ((clk && clk.currentPlayer != null) || (this._moveN || 0) > 0) {
        const budget = {};
        for (const n of Object.keys(banks || {})) budget[n] = BUDGET_MS;
        update(ref(db, `rooms/${code}/clock`), { startedAt: serverTimestamp(), budget }).catch(() => {});
        return;
      }
      this.initClock(banks, firstPlayer).catch(() => {});
    }, afterMs);
  }
  _writeAway(s) {
    if (this._dormant) return Promise.resolve(false);
    const code = this._liveCode; if (!code) return null;
    const clk = this._lastClock || {};
    const upd = { [`away/${s}`]: serverTimestamp() };
    if (Number(clk.currentPlayer) === Number(s) && typeof clk.pausedAt !== "number" && typeof clk.turnStartAt === "number") {
      upd["clock/pausedAt"] = serverTimestamp();
      const b = clk.banks ? clk.banks[s] : undefined;
      if (typeof b === "number") upd[`clock/banks/${s}`] = bankAtPause(b, clk.turnStartAt, this._lastBeatT[s]);
    }
    return update(ref(db), this._withAbsenceEntry(code, upd, "a", { w: Number(s) }));
  }
  // 3.8أ: الغياب والعودة يُسجَّلان مع كتابتهما (علامة الغياب تُمحى عند العودة) — ليعرف الخادم متى كانت الساعة موقوفة
  _withAbsenceEntry(code, upd, kind, extra) {
    const w = {};
    for (const [k, v] of Object.entries(upd)) w[`rooms/${code}/${k}`] = v;
    w[`${logPath(code)}/${kind}_${extra.w}_${newAgeTok().slice(0, 8)}`] = { ...extra, by: this._liveSeat, s: SESSION, t: serverTimestamp() };
    return w;
  }
  _writeReturn(s) {
    if (this._dormant) return Promise.resolve(false);
    const code = this._liveCode; if (!code) return null;
    const at = (this._awayMap || {})[s];
    if (typeof at !== "number") return null;
    const clk = this._lastClock || {};
    const pausedOnAway = typeof clk.pausedAt === "number" && clk.pausedAt === at && Number(clk.currentPlayer) === Number(s);
    const upd = { [`away/${s}`]: null, [`clock/budget/${s}`]: budgetAfterReturn(clk.budget ? clk.budget[s] : undefined, at, this.serverNow(), pausedOnAway) };
    if (typeof clk.pausedAt === "number" && Number(clk.currentPlayer) === Number(s)) {
      upd["clock/pausedAt"] = null; upd["clock/turnStartAt"] = serverTimestamp();
    }
    return update(ref(db), this._withAbsenceEntry(code, upd, "b", { w: Number(s), a: at }));
  }
  // تجاوز المهلة الفعلية: الثنائي = نتيجة بالغياب لي. (الجماعي: خروجه — 3.6أ المرحلة هـ)
  _expireAbsent(s) {
    if (this._isMulti) return this._expireAbsentMulti ? this._expireAbsentMulti(s) : null;
    return this.writeMatchResult({ reason: "absence", loser: s, winner: this._liveSeat });
  }
  // نفاد بنك p (رآه عدّاد هذه الصفحة): النتيجة "نفد الوقت" — القواعد تشترط النفاد بساعة الخادم والساعة غير موقوفة وصاحبه
  // حاضر لحظة النفاد (المراجعة 2، رقم 1). الفائز يكتبها حين يصله نبض النافد بعد النفاد
  // (3 ثوانٍ على الأكثر)، والنافد بعد 5 إن لم تُكتب (الفائز بلا شبكة). v41.1 (فحصك 2026-12-27): كانت 3 والفائز يعيد كل 1.5 ثانية،
  // فيكتب الاثنان عند الثانية الثالثة معاً وتُرفض الثانية — تحذير permission_denied في الـconsole بلا أثر على المباراة. رُفضت
  // (ساعة الجهاز سبقت الخادم بلحظة، أو غاب صاحبها قبلها فتوقفت ساعته): نعيد المحاولة ما دام الشرط قائماً عندنا
  async claimTimeout(p) {
    const code = this.roomCode, me = this.playerNum;
    if (!code || !me || this.isSpectator || this._isMulti || this._dormant) return false;
    const key = "timeout:" + p;
    if (this._inflight[key] && Date.now() - this._inflight[key] < 20000) return false;
    this._inflight[key] = Date.now();
    try {
      if (Number(p) === Number(me)) await new Promise(r => setTimeout(r, 5000));
      for (let i = 0; i < 36; i++) {
        if (this.roomCode !== code || this._matchResult) return false;
        const clk = this._lastClock || {};
        if (typeof clk.pausedAt === "number" || Number(clk.currentPlayer) !== Number(p)) return false;
        // شرطا القواعد كما نراهما: نفد بساعة الخادم، ونبضُ صاحبه بعد النفاد وصلنا (وإلا فلا نرسل كتابة سترفضها — ننتظر)
        const bank = clk.banks ? Number(clk.banks[p]) : NaN, exp = Number(clk.turnStartAt) + bank * 1000;
        const beat = this._live && this._live[p] ? this._live[p].t : null;
        const ready = Number.isFinite(exp) && this.serverNow() >= exp && typeof beat === "number" && beat >= exp;
        if (ready && await this.writeMatchResult({ reason: "timeout", loser: Number(p), winner: Number(p) === 1 ? 2 : 1 })) return true;
        await new Promise(r => setTimeout(r, ready ? 1500 : 500));   // رُفضت: على مهل؛ لم يصل النبض بعد: نسأل كثيراً
      }
      return false;
    } finally { delete this._inflight[key]; }
  }
  // 3.6أ — الجماعي: الغائب بعد مهلته يخرج ("انقطع")، والقواعد تشترط مضيّ المهلة الفعلية كاملة منذ away (3.6ب — قرار 3:
  // كانت نصفها، "أعلن الآن"). وإن كان الدور له: ينتقل لمن بعده وتُستأنف الساعة (سجل الحركات)
  async _expireAbsentMulti(s) {
    const code = this.roomCode, num = Number(s);
    if (!code || !this._isMulti) return false;
    const wasTurn = Number((this._lastClock || {}).currentPlayer) === num;
    const r = await this._markOutAttempt((uid, p) => p.num === num, "dropped", { disconnectedAt: null });
    if (r && r.ok && wasTurn && this.roomCode === code) {
      const act = Object.values(r.players || {}).filter(p => p && p.active !== false && typeof p.num === "number").map(p => p.num).sort((a, b) => a - b);
      const next = act.find(n => n > num) ?? act[0];
      if (next != null) await this.pushTurn({ key: "__skip__", w: num, nextTurn: next, clock: true });
    }
    return !!(r && r.ok);
  }
  // كتابات النتيجة: النتيجة وstatus وتجديد عمر الغرفة معاً (فتبقى الغرفة ونتيجتها ساعة لمن يعود — 1.18)
  _resultWrites(res) {
    const code = this.roomCode;
    const prev = this._ageTok && this._ageTok.code === code ? this._ageTok.tok : null;
    const tok = newAgeTok();
    const r = { reason: res.reason, by: this.playerNum, at: serverTimestamp(), s: SESSION };   // 3.6ب: الانسحاب بمعرّف الجلسة (القواعد)
    if (res.loser != null) r.loser = res.loser;
    if (res.winner != null) r.winner = res.winner;
    if (res.scores) r.scores = res.scores;
    this._pendingAgeTok = { code, tok };
    return { [`rooms/${code}/result`]: r, [`rooms/${code}/status`]: "finished", ...ageWrites(code, tok), ...agePairNull(prev) };
  }
  // لقطة غرفة تحمل نتيجتي أنا وكتابتها لم تُحسم (Firebase يعرضها محلياً قبل ردّ الخادم): لا نعمل بها من مستمع الغرفة
  // أيضاً — تصل الصفحة من مسار القبول وحده (إعادة المراجعة R1b: كان مستمع الغرفة يسلّمها "فزت" والخادم رفضها)
  _myResultUnconfirmed(room) {
    const r = room && room.result;
    return !!(r && r.by === this.playerNum && (this._resultPending || 0) > 0);
  }
  // عدّاد نتائجي المعلّقة لهذه المباراة وحدها (R4: كتابة من مباراة سابقة تُحسم لاحقاً لا تُنقصه)
  _pendResult() { this._resultPending = (this._resultPending || 0) + 1; const g = this._resultGen || 0; return () => { if ((this._resultGen || 0) === g) this._resultPending--; }; }
  // نتيجة المباراة كما قبلها الخادم: للصفحة مرة واحدة، ثم لا نبض ولا أحكام غياب بعدها (نبضي يُمحى)
  _acceptResult(code, res) {
    if (!res || this._liveCode !== code) return;
    const m = this._matchResult;
    if (m && m.reason === res.reason && m.by === res.by && m.at === res.at) return;
    this._matchResult = res;
    try { this._cbResult && this._cbResult(res); } catch {}
    setTimeout(() => { if (this._liveCode === code) this.stopMatchLive(); }, 0);
  }
  // كتابتي للنتيجة قُبلت: نقرأها كما حفظها الخادم (وقتها بساعته) ونعمل بها
  async _afterMyResult(code) {
    try { const s = await get(ref(db, `rooms/${code}/result`)); if (s.exists()) this._acceptResult(code, s.val()); } catch {}
  }
  // النتيجة مرة واحدة (القواعد تتحقق من سببها). extra: مسارات تُكتب معها (leftBy مثلاً). يرجع true إن اعتُمدت
  async writeMatchResult(res, extra = {}) {
    const code = this.roomCode;
    if (!code || this.isSpectator || !this.playerNum || this._matchResult || this._dormant) return false;
    const w = this._resultWrites(res);
    for (const [k, v] of Object.entries(extra)) w[`rooms/${code}/${k}`] = v;
    const done = this._pendResult();
    try {
      await update(ref(db), w);
      if (this._pendingAgeTok && this._pendingAgeTok.code === code) this._ageTok = this._pendingAgeTok;
      done();
      await this._afterMyResult(code);
      return true;
    } catch (e) { done(); return false; }
  }

  // ختم زمني مشترك لبدء عدّاد الانتظار (يوحّد العدّ عند الجميع)
  // force=true: دورة جديدة عمداً → نكتب ختماً جديداً حتى لو وُجد ختم قديم
  // (بلا ذلك يبقى الختم القديم فيحسب العدّاد زمناً منقضياً ويعرض 0)
  // atTs: ختم محدّد (لمواصلة عدّ جارٍ بدل إعادته)
  async markWaitStart(force = false, atTs = null) {
    if (!this.roomCode) return null;
    try {
      const fresh = (typeof atTs === 'number') ? atTs : this.serverNow();
      await runTransaction(ref(db, `rooms/${this.roomCode}/waitStartedAt`), (cur) => {
        if (cur && !force) return cur;   // الحالة العادية: لا نغيّر ختماً قائماً
        return fresh;                    // أول من يصل يكتب، أو كتابة إجبارية
      });
      return fresh;
    } catch { return null; }
  }

  // تنظيف حالة الموافقة والانتظار (عند بدء المباراة أو المغادرة)
  // تحرير المنتظرين (بعد حسم الجولة) ليصبحوا أعضاء عاديين في الدورة التالية
  async releaseWaitingPlayers() {
    if (!this.roomCode) return;
    try {
      const snap = await get(ref(db, `rooms/${this.roomCode}/players`));
      if (!snap.exists()) return;
      const updates = {};
      Object.entries(snap.val()).forEach(([uid, p]) => {
        if (p && p.waiting === true) updates[`${uid}/waiting`] = null;
      });
      if (Object.keys(updates).length) {
        await update(ref(db, `rooms/${this.roomCode}/players`), updates);
      }
    } catch {}
  }

  // تنظيف حالة الموافقة فقط (لا نمسح ختم الانتظار — وإلا يُعاد عدّاد الآخرين)
  async clearApprovalState() {
    if (!this.roomCode) return;
    try {
      await update(ref(db, `rooms/${this.roomCode}`), { approval: null });
    } catch {}
  }

  // تنظيف كامل (موافقة + ختم انتظار) — يُستخدم عند بدء المباراة فقط
  async clearRoundState() {
    if (!this.roomCode) return;
    try {
      await update(ref(db, `rooms/${this.roomCode}`), { approval: null, waitStartedAt: null });
    } catch {}
  }

  // ══ مهلة السماح عند الانقطاع (Grace Period) ══
  // عند عودة الاتصال: نمسح ختم الانقطاع (اللاعب رجع ضمن المهلة)
  async clearMyDisconnectMark() {
    // أثناء انسحابي: لا كتابة على مقعدي — كتابة محلية على المسار تُلغي معاملة الانسحاب المنتظرة
    // (زر الخروج بلا شبكة ثم العودة: كان المقعد يبقى "نشطاً" بلا ختم ولا أوامر — مراجعة v35.7 الثانية)
    if (!this.roomCode || !this._myUid || this._iAmOutLocally() || this._leaving) return;
    const code = this.roomCode;
    try {
      // 3.6أ: لا أختام انقطاع بعد اليوم — نمحو فقط ختماً قديماً إن بقي (لا نعيد تسليحه)
      const me = this._lastPlayers ? this._lastPlayers[this._myUid] : null;
      if (me && typeof me.disconnectedAt === "number") await update(ref(db, `rooms/${code}/players/${this._myUid}`), { disconnectedAt: null });
    } catch {}
  }

  // خرجتُ من المباراة (v35.7): حضوري لم يعد يعني أحداً — لا ختم انقطاع يُكتب على مقعد خارج
  async disarmMyDisconnectMark() {
    if (!this.roomCode || !this._myUid) return;
    try { await onDisconnect(ref(db, `rooms/${this.roomCode}/players/${this._myUid}/disconnectedAt`)).cancel(); } catch {}
  }

  // إخراج لاعب تجاوز مهلة السماح (يُنفّذها أي جهاز متصل — الحساب حتمي فالتكرار غير ضار)
  async expirePlayerByNum(num) {
    return this._markOutWhere((uid, p) => p.num === num, "dropped", { disconnectedAt: null });
  }

  // ══ جولة الموافقة (المطابقة العشوائية الجماعية بعدد ناقص) ══
  // المنشئ يفتح الجولة: كل اللاعبين الحاضرين "pending" حتى يقرّروا
  async startApprovalRound(availableCount, wantedCount, excludeNums = []) {
    if (!this.roomCode) return;
    try {
      // حماية: لا نعيد بناء جولة قائمة (وإلا تُمحى قرارات اللاعبين المسجّلة)
      const cur = await get(ref(db, `rooms/${this.roomCode}/approval`));
      const curVal = cur.exists() ? cur.val() : null;
      if (curVal && curVal.state === "asking") {
        const age = (typeof curVal.startedAt === 'number')
          ? (this.serverNow() - curVal.startedAt) : Infinity;
        // جولة حيّة → لا نعيد البناء. جولة ميتة → ننظّفها ونكمل
        if (age <= 25000) return "already-asking";
        try { await update(ref(db, `rooms/${this.roomCode}`), { approval: null }); } catch {}
      }
      // نقرأ القائمة الحيّة لحظة الفتح ونستبعد غير النشطين/المغادرين
      // (وإلا تُفتح الجولة باسم لاعب خرج فتُهدر جولة كاملة قبل أن تعمل)
      const snap = await get(ref(db, `rooms/${this.roomCode}/players`));
      if (!snap.exists()) return;
      const present = Object.values(snap.val()).filter(p =>
        p && p.active !== false && typeof p.num === 'number'
        && p.disconnectedAt == null && p.waiting !== true
        // نستبعد من عرفنا خروجه صراحةً (قد لا تكون إزالته اكتملت في Firebase بعد)
        && !excludeNums.includes(p.num)
      );
      if (present.length < 2) {
        return "too-few";   // حارس مستقل: لا تصويت بلاعب واحد مهما كان التوقيت
      }
      const decisions = {};
      present.forEach(p => { decisions[p.num] = "pending"; });
      await update(ref(db, `rooms/${this.roomCode}/approval`), {
        state: "asking", available: present.length, wanted: wantedCount,
        startedAt: serverTimestamp(), decisions,
      });
      return "opened";
    } catch {}
  }

  // إزالة قرار لاعب غادر من جولة قائمة (بدل انتظار قرار لن يأتي)
  async pruneApprovalDecision(playerNum) {
    if (!this.roomCode || typeof playerNum !== 'number') return;
    try {
      await update(ref(db, `rooms/${this.roomCode}/approval/decisions`), { [playerNum]: null });
    } catch {}
  }

  // تسجيل قرار لاعب (accepted | rejected)
  async setApprovalDecision(decision) {
    if (!this.roomCode || !this.playerNum) return;
    try {
      await update(ref(db, `rooms/${this.roomCode}/approval/decisions`), {
        [this.playerNum]: decision,
      });
    } catch {}
  }

  // إنهاء الجولة (المنشئ): "confirmed" تبدأ المباراة، "cancelled" عودة للبحث
  async closeApprovalRound(result) {
    if (!this.roomCode) return;
    try {
      await update(ref(db, `rooms/${this.roomCode}/approval`), { state: result });
    } catch {}
  }

  _listenApproval(code) {
    const unsub = onValue(ref(db, `rooms/${code}/approval`), snap => {
      if (!snap.exists()) return;
      const a = snap.val();
      this._lastApproval = a;
      this._cbApproval && this._cbApproval(a);
    });
    this._unsubs.push(unsub);
  }
  onApproval(cb) {
    this._cbApproval = cb;
    if (this._lastApproval) cb(this._lastApproval);
  }

  // مستمع سجل المباراة — onChildAdded يسلّم كل القيود (حتى القديمة) بالترتيب
  // 3.6ب: from — العائد من صفحة جديدة أعاد بناء ما قبل هذا الرقم بنفسه (من السجل): لا يُطبَّق ثانية
  // 3.8أ: القيود تمرّ واحداً واحداً على حَكَم السجل (setJudge — core/replay.js) قبل أن تصل اللوحة: خطٌّ في غير الدور لا يُرسم.
  // وقيدي الذي لم يقبله الخادم بعد يُعرض محلياً برقمه؛ إن سبقه غيره إلى الرقم رُفض قيدي وتبدّل المحتوى (onChildChanged) —
  // كان قيد غيري يضيع عندي (رقمه "وصل من قبل")
  _listenForMultiMoves(code, from = 0) {
    this._moveN = from;
    this._logQ = []; this._logHold = null;
    const log = this._log = {};   // السجل كما هو عند الخادم (وقيدي المعلّق)
    // الرقم ← صاحب ما وصل به. رقمٌ وصل لا يُطبَّق ثانية (المراجعة #19) — إلا إن كان ما وصل قيدي أنا (معروضاً محلياً) ورُفض
    const seen = new Map();
    const taken = new Set();  // الكتابة نفسها برقمين (وصلت وضاع ردّها): مرة واحدة
    const ahead = new Map();  // قيود بعد فراغ (logSequence): تنتظر حتى يمتلئ
    let next = from;
    const take = (n, data) => {
      if (n === next) next++;
      this._moveN = Math.max(this._moveN, next);
      if (!data || !data.by || !data.key) return;
      const sig = entryId(data);
      if ((seen.has(n) && seen.get(n) !== this.playerNum) || taken.has(sig)) return;
      seen.set(n, data.by); taken.add(sig);
      this._logQ.push(data);
    };
    const onEntry = (snap) => {
      const n = isLogNum(snap.key) ? Number(snap.key) : -1;
      if (n < 0) return;
      log[snap.key] = snap.val();
      if (n < from) return;
      if (n > next) { ahead.set(n, snap.val()); return; }
      take(n, snap.val());
      while (ahead.has(next)) { const d = ahead.get(next); ahead.delete(next); take(next, d); }
      this._drainLog();
    };
    // قيدي المعروض محلياً رُفض ولم يأخذ غيره رقمه: الرقم ما زال التالي (وإلا كتبتُ بعد فراغ فلا يُحسب خطي عند أحد)
    const onGone = (snap) => {
      const n = isLogNum(snap.key) ? Number(snap.key) : -1;
      if (n < 0) return;
      delete log[snap.key];
      if (seen.get(n) !== this.playerNum) return;
      next = Math.min(next, n); this._moveN = Math.min(this._moveN, n);
    };
    const at = ref(db, logPath(code));
    this._unsubs.push(onChildAdded(at, onEntry), onChildChanged(at, onEntry), onChildRemoved(at, onGone));
  }
  // fn(entry) → { ok, turn, kind, why } (core/replay.js). null: بلا حَكَم (القيود كما هي)
  setJudge(fn, onBad = null) { this._judge = fn; this._cbBadEntry = onBad; }
  // خطٌّ لي رُفض نهائياً: fn(خطي، السجل كما هو عند الخادم)
  onLineLost(cb) { this._cbLineLost = cb; }
  // تسليم القيود بالترتيب (بعد أن تجهز اللوحة: onMove). في الجماعي قد يسبق خطُّ التالي خبرَ خروج من قبله: ننتظره لحظة قبل الحكم
  _drainLog() {
    const q = this._logQ || [];
    while (this._cbMove && q.length) {
      const m = q[0], v = this._judge ? this._judge(m) : null;
      if (v && !v.ok && v.why === "turn" && this._isMulti) {
        if (!this._logHold || this._logHold.m !== m) {
          this._logHold = { m, until: Date.now() + LOG_HOLD_MS };
          setTimeout(() => { if (this._logQ === q) this._drainLog(); }, LOG_HOLD_MS + 20);
        }
        if (Date.now() < this._logHold.until) return;
      }
      this._logHold = null;
      q.shift();
      if (v && !v.ok) { try { this._cbBadEntry && this._cbBadEntry(m, v); } catch {} continue; }
      if (m.by === this.playerNum) continue;                       // حركاتنا لا تُعاد علينا
      if (m.key === "__pw__") { try { this._cbTool && this._cbTool(m.by, m.pw); } catch {} continue; }
      this._cbMove(m.key, v ? v.turn : m.nextTurn, m.by, m.bank);  // الدور كما حسبه الحَكَم، لا كما كتبه صاحب القيد
    }
  }

  onLobbyUpdate(cb)  { this._cbLobby = cb; }
  onMultiStart(cb)   { this._cbMultiStart = cb; }
  onPlayerLeft(cb)   { this._cbPlayerLeft = cb; }

  // 3.6أ (3.5): الثنائي يستمع لسجل المباراة كالجماعي — يصله كل ما لُعب بالترتيب، ولو عاد بعد غياب
  // (كان يستمع لآخر حركة وحدها، فحركتان وهو غائب = تضيع الأولى)
  _listenForMoves(code) { this._listenForMultiMoves(code); }

  // ══ الاستماع لمغادرة الخصم (للاعب 2) ════════════════════════
  // v35.6: على الغرفة كلها (كان على status وحده) — فتصل مع "انتهت" علامةُ من خرج
  // (leftBy/droppedN) في نفس اللقطة، بما فيها ما طبّقه Firebase محلياً عند انقطاعي أنا
  // اختفت غرفة مباراتنا الثنائية (بلا نتيجة لأحد) — مرة واحدة، على آخر لقطة لغرفتنا نحن. قبل أن تبدأ فعلاً: أمر انقطاع
  // منشئٍ أُغلقت صفحته بلحظة انضمامنا (v35.8)؛ ودفعة الثغرات: بعد أن لُعبت حركة (مسحها تنظيفٌ أو أمر شارد في منتصفها)
  // "midgame" — رسالة "انقطعت المباراة" لا "غادر الخصم قبل أن تبدأ". من مستمعَي المنضمّ والمنشئ معاً (منشئ الغرفة بالكود
  // كان يبقى في مباراة اختفت بلا رسالة: مستمعه وحده يرى الغرفة، ويتجاهل اختفاءها بعد البدء)
  _vanishInMatch(code) {
    if (code !== this.roomCode) return;
    if (!(this.playerNum === 2 || this._gameStarted) || (this._lastRoom && this._lastRoom.status === "finished")) return;
    const lr0 = this._lastRoom || {};
    const midGame = this._moveN > 0 || !!(lr0.move && typeof lr0.move.key === "string" && lr0.move.key);
    this._lastRoom = { ...lr0, status: "finished", vanished: midGame ? "midgame" : true };
    this._stopAgeRenewal();
    this.stopMatchLive({ remove: false });   // 3.6أ: لا نبض لغرفة مُسحت (القواعد ترفضه — لا مقعد)
    // أمر "انتهت + انقطع" المسلّح على الغرفة لم يعد يخصّنا (مراجعة v35.8 الثالثة): إغلاق الصفحة قبل أن تُظهر
    // الواجهة الرسالة كان يكتبه فوق غرفة المنتظر المُعادة ("منتهية" وهو ينتظر) — أو يُنشئ غرفة بقايا إن مُسحت
    try { onDisconnect(ref(db, `rooms/${code}`)).cancel().catch(() => {}); } catch {}
    this._cbLeft && this._cbLeft(this._lastRoom);
  }

  _listenForOpponentLeave(code) {
    let firstCall = true; // تجاهل أول استدعاء (القيمة الحالية)
    // طرف في مباراة: المنضمّ دائماً، والمضيف بعد أن بدأ — المضيف المنتظر لا يُنهي شيئاً بما يراه هنا
    // (منضمّ ألغى بحثه بلحظة انضمامه: تعيد _listenForPlayer2 فتح الغرفة ونكمل الانتظار — v35.8)
    const inMatch = () => this.playerNum === 2 || this._gameStarted;
    const myUid = getCurrentUser()?.uid || "";
    const vanish = () => this._vanishInMatch(code);
    const unsub = onValue(ref(db, `rooms/${code}`), (snap) => {
      // نهاية لا رجعة فيها وصلتنا (اختفت الغرفة، أو أُلغيت قبل البدء): تبقى كما هي — لقطة لاحقة لا تمحوها
      // (غرفة أعادها منشئها أو فتحها من جديد كانت تكتب فوقها "تنتظر"، فيفوت الواجهةَ أن المباراة أُلغيت — مراجعة v35.8 الثانية)
      const lr = this._lastRoom;
      if (lr && lr.status === "finished" && (lr.vanished || lr.abortedBy)) return;
      if (!snap.exists()) {
        // اختفت الغرفة ونحن فيها (v35.8): مسحها أمر انقطاع منشئٍ أُغلقت صفحته بلحظة انضمامنا قبل أن يثبّت
        // بدء المباراة — لا خصم ولا مباراة. كنا ننتظر حركته الأولى للأبد (هو من يبدأ الساعة أيضاً):
        // نُنهيها بلا نتيجة لأحد. (انقطاعنا نحن يُطبَّق محلياً أيضاً — تفرزه الواجهة: غير متصل = انقطع اتصالك)
        // ولو في أول لقطة: الغرفة موجودة يقيناً لحظة التسجيل (انضمامنا اعتُمد، أو أنشأناها) — قد تُمسح بين
        // اعتماد انضمامنا وتسجيل المستمع (كشفه مستكشف البحث الثنائي)
        vanish();
        return;
      }
      const room = snap.val();
      // المنضمّ: مقعدي لم يعد لي في الغرفة = مباراتي اختفت (مراجعة v35.8 الثانية). منشئ سقط اتصاله بلحظة انضمامنا
      // (قبل أن يرى الانضمام) مسحها الخادم بأمره، ثم عاد فأعادها "تنتظر" بلا خصم — وقد يدخلها غيرنا. ولو في أول لقطة.
      // (نبني على آخر لقطة لغرفتنا نحن — لا على غرفة غيرنا: علاماتها (droppedN/leftBy) ليست لمباراتنا)
      if (this.playerNum === 2 && (room.status === "waiting" || (room.p2uid || "") !== myUid)) {
        vanish();
        return;
      }
      this._lastRoom = room;
      if (firstCall) { firstCall = false; return; }
      if (room.status === "finished" && inMatch() && !this._myResultUnconfirmed(room)) {
        this._cbLeft && this._cbLeft(room);
      }
    });
    this._unsubs.push(unsub);
  }

  // ══ مغادرة ══════════════════════════════════════════════════
  // announce (الثنائي): نعلن الخروج (status: finished + leftBy) فقط لو خرجنا من مباراة جارية.
  // بعد نهاية المباراة عندي: مغادرة صامتة — وإلا يكتب الفائز leftBy فوق غرفة انتهت فيقرأها
  // من انقطع ثم عاد كأن خصمه انسحب (v35.6). الافتراضي true للمستدعين القدامى.
  leaveRoom(opts = {}) {
    // انسحاب جارٍ ينتظر حسم خروجي: نقرة خروج ثانية (المسار الهادئ) كانت تلغي أوامر الانقطاع كلها —
    // ومعها ختمي الذي يضمن خروجي لو أُغلقت الصفحة قبل الحسم (مقعد عالق). الآن تنتظر المغادرة نفسها.
    // (مراجعة v35.7 الثالثة)
    if (this._leaving && this._leavePromise) return this._leavePromise;
    const p = this._leaveRoomOnce(opts);
    this._leavePromise = p;
    p.then(() => { if (this._leavePromise === p) this._leavePromise = null; },
           () => { if (this._leavePromise === p) this._leavePromise = null; });
    return p;
  }
  async _leaveRoomOnce({ announce = true } = {}) {
    // 👁️ حماية: المشاهد لا يغادر عبر مسار اللاعبين إطلاقاً (وإلا تُنهى المباراة)
    if (this.isSpectator) return this.leaveSpectator();
    this._duoSearchSeq++;   // أي مغادرة تُنهي بحثاً ثنائياً ما زال جارياً (لا غرفة ولا انضمام بعدها — v35.8)
    // نتذكّر الغرفة التي نغادرها: لا نعود إليها فوراً في بحث جديد
    // (وإلا يعود الرافض لجولته نفسها فيُحبس كمنتظر — حلقة مغلقة)
    if (this.roomCode) this._recentlyLeft = { code: this.roomCode, at: Date.now() };
    // غرفة جماعية أثناء اللعب: نعلّم أنفسنا منسحبين — المباراة تكمل للباقين. (v35.7)
    // أولاً وقبل أي شيء، والمستمع ما زال متصلاً: الذاكرة المحلية دافئة فتنجح المعاملة من أول رحلة
    // (بعد فصل المستمعين كانت تُرفض وتُعاد)، فيُختم خروجنا بأقرب لحظة لضغط الزر — ولو أُغلقت الصفحة
    // قبل أن تكتمل تبقى أوامر الانقطاع مسلّحة فيُخرجنا الباقون بعد المهلة بدل مقعد عالق.
    // فقط لو خرجنا من مباراة جارية (announce) ولم نكن خارجها أصلاً: من خرج (نفد وقته/انقطع)
    // أو انتهت مباراته يغادر بصمت — لا سبب ولا لحظة خروج تُكتب فوق ما حدث.
    // مراجعة v35.7 الثانية: المعاملة قد تُلغى (كتابة محلية على مقعدي، أو انقطاع لحظي يطبّق فيه Firebase
    // أوامر انقطاعي محلياً) فتُعاد؛ وأمر ختم انقطاعي يبقى مسلّحاً حتى يُعتمد خروجي — لو أُغلقت الصفحة
    // قبلها يُخرجنا الباقون بعد المهلة ("انقطع") بدل مقعد عالق "نشط" ينتظرون بنكه كاملاً.
    // وبلا شبكة لا نعلّق زر الخروج: ننتظر قليلاً فقط، والمهمة تكمل وحدها بعد مغادرتنا.
    let withdraw = null;           // نتيجة الانسحاب إن حُسمت خلال الانتظار (القائمة كما اعتمدها الخادم)
    let exitUnsettled = false;     // انسحاب لم يُحسم بعد: لا نلغي أوامر الانقطاع (تُلغى عند حسمه)
    if (this.roomCode && this._isMulti && this._gameStarted && this._myUid && announce && !this._iAmOutLocally()) {
      this._leaving = true;
      const task = this._withdrawTask(this.roomCode, this._myUid);
      const waitMs = this._online === false ? 0 : 4000;
      withdraw = await Promise.race([task, new Promise(res => setTimeout(() => res(null), waitMs))]);
      exitUnsettled = !withdraw || !!withdraw.error;
    }
    // الثنائي، مضيف لم تبدأ عنده مباراة (يلغي غرفة تنتظر: بالكود، أو عشوائية ثم "العب ضد الكمبيوتر"):
    // إلغاء ذرّي (v35.8) — تُحذف إن كانت تنتظر وحدها، ومن دخلها بلحظة المغادرة تُلغى مباراته قبل بدئها.
    // كان "انسحاباً" (leftBy) يمنح المنضمّ بنفس اللحظة فوزاً من مجرد إلغاء، ومع announce=false كانت الغرفة
    // تبقى "تنتظر" بلا مضيف (أمر انقطاعه أُلغي) فيدخلها باحث ويعلق بلا خصم. تبدأ المعاملة هنا قبل فصل
    // المستمعين (ذاكرة دافئة = رحلة واحدة)، وأمر المسح عند الانقطاع يبقى مسلّحاً حتى تُحسم (مراجعة v35.8)
    const duoHostCancel = !!this.roomCode && !this._isMulti && this.playerNum === 1 && !this._gameStarted;
    if (duoHostCancel) this._cancelDuoHosting(this.roomCode);
    this._dropMyOpen();   // 3.3ج-5ب: مدخل غرفتي الثنائية العامة في الفهرس (إن بقي) — صاحبه يمحوه دائماً
    this._unsubs.forEach(u => u());
    this._unsubs = [];
    this._lastRoom = null;
    // إلغاء أي onDisconnect مسجّل للغرفة القديمة (وإلا يكتب فيها بعد مغادرتنا)
    // مستوى الغرفة يُلغى دائماً (الثنائي لا يضبط _myUid — كان يبقى مسلّحاً بعد المغادرة) — إلا غرفة ثنائية
    // نلغيها كمضيف: أمر مسحها يبقى حتى يُحسم الإلغاء، ثم يُلغيه _cancelDuoHosting
    // (الإلغاء على مسار يشمل كل ما تحته — فلا شيء منه وانسحابنا لم يُحسم: ختم انقطاعنا هو ضمانه)
    // تُرسل بترتيبها بلا انتظار ردودها (مراجعة v35.7 الرابعة): انقطاع أثناء انتظار الرد يُسقط الرد نهائياً
    // فلا ينتهي الانتظار أبداً — وزر الخروج يبقى معلّقاً حتى إعادة تحميل الصفحة. الخادم ينفّذها بترتيبها.
    const quiet = p => { try { p.catch(() => {}); } catch {} };
    // مغادرة اللوبي الجماعي: أمر "أزل مقعدي عند الانقطاع" يبقى مسلّحاً حتى تُرسل كتابة المغادرة ويصل ردّها (3.3ب-1،
    // مراجعة): إغلاق الصفحة في أثنائها يُزيل المقعد عند الخادم — كان يُلغى أولاً فيبقى مقعد شبح للأبد لو أُغلقت قبلها.
    // ولا إلغاء على مستوى الغرفة أيضاً (مراجعة ثانية): الإلغاء على مسار يشمل ما تحته — فكان يلغي أمر المقعد معه.
    // (اللوبي لا يسجّل أوامر على مستوى الغرفة أصلاً — فلا شيء يضيع)
    const lobbyLeave = !!this.roomCode && this._isMulti && !this._gameStarted;
    if (this.roomCode && !exitUnsettled && !duoHostCancel && !lobbyLeave) {
      try { quiet(onDisconnect(ref(db, `rooms/${this.roomCode}`)).cancel()); } catch {}
    }
    if (this.roomCode && this._myUid && !exitUnsettled) {
      try {
        if (!lobbyLeave) quiet(onDisconnect(ref(db, `rooms/${this.roomCode}/players/${this._myUid}`)).cancel());
        quiet(onDisconnect(ref(db, `rooms/${this.roomCode}/players/${this._myUid}/disconnectedAt`)).cancel());
      } catch {}
    }
    if (this.roomCode) {
      if (this._isMulti && this._gameStarted) {
        // غرفة جماعية أثناء اللعب: خروجنا (إن كان انسحاباً) كُتب أعلاه قبل فصل المستمعين
      } else if (this._isMulti && !this._gameStarted) {
        // في اللوبي الجماعي: نزيل أنفسنا فقط. لو كنا المنشئ وبقي آخرون → الغرفة تستمر لهم
        // (نقل الملكية: أصغر رقم حاضر يتولّى المسؤولية — يُحسب عند العملاء)
        // 3.3ب-1: إزالتي ونقل الملكية **بكتابة واحدة وأنا ما زلت لاعباً فيها** — بعد قفل الغرف (3.3ب-2) لا يكتب
        // فيها إلا لاعبوها، فكان تحديث العدّاد والتاج بعد إزالتي يُرفض (التاج كان سيُستعاد بترشيح الباقين فقط)
        // الكتابة تُرسل في اللحظة نفسها (من آخر قائمة وصلت، وبقراءة فقط إن لم تصل قائمة بعد) — والغرفة تُحفظ مرة واحدة
        const code = this.roomCode, me = this._myUid;
        try {
          let players = this._lastPlayers;
          if (!players) { const snap = await get(ref(db, `rooms/${code}/players`)); players = snap.exists() ? (snap.val() || {}) : {}; }
          const rest = Object.entries(players || {}).filter(([uid, p]) => uid !== me && p).map(([, p]) => p);
          if (Object.keys(players || {}).length && !players[me]) {
            // لست في القائمة أصلاً (منتظر أُخرج حين بدأت المباراة بالمصوّتين): لا شيء لي أكتبه
          } else if (rest.length === 0) {
            // لم يبقَ غيري → أزيل نفسي ثم نحذف الغرفة إن بقيت فارغة (منضمّ بنفس اللحظة يُبقيها له)
            await remove(ref(db, `rooms/${code}/players/${me}`));
            const after = await get(ref(db, `rooms/${code}/players`));
            if (!after.exists()) await remove(ref(db, `rooms/${code}`));
          } else {
            // إزالتي + العدّاد + نقل الملكية لأصغر رقم حاضر — ذرّياً (قائمة متأخرة لحظةً: التاج يصحّحه ترشيح الباقين)
            const nums = rest.map(p => p.num).filter(n => typeof n === 'number').sort((a, b) => a - b);
            await update(ref(db, `rooms/${code}`), {
              [`players/${me}`]: null,
              playerCount: rest.length,
              ...(nums.length ? { hostNum: nums[0] } : {}),
            });
            // آخر اثنين غادرا بنفس اللحظة (كلٌّ رأى الآخر في قائمته): من يجدها فارغة بعد كتابته يحذفها (كما كان قبل 3.3ب-1)
            const after = await get(ref(db, `rooms/${code}/players`));
            if (!after.exists()) await remove(ref(db, `rooms/${code}`));
          }
        } catch {}
        // حُسمت المغادرة: الآن فقط نلغي أمر إزالة المقعد عند الانقطاع
        try { quiet(onDisconnect(ref(db, `rooms/${code}/players/${me}`)).cancel()); } catch {}
      } else if (duoHostCancel) {
        // الثنائي، مضيف لم تبدأ عنده مباراة: أُلغيت الغرفة ذرّياً أعلاه (قبل فصل المستمعين)
      } else {
        // الثنائي: ننهي المباراة فقط إذا كنّا لاعبين فيها فعلاً
        // (leaveRoom تُستدعى أيضاً كتنظيف قبل البحث — يجب ألّا تُنهي غرفة غيرنا)
        // 3.6أ: الانسحاب نتيجةٌ يكتبها المنسحب نفسه (القواعد: الخاسر هو كاتبها)، ومعها leftBy للمشاهد والصفحات القديمة
        if (this.playerNum && announce) {
          const ok = await this.writeMatchResult({ reason: "resign", loser: this.playerNum, winner: this.playerNum === 1 ? 2 : 1 },
                                                 { leftBy: this.playerNum });
          if (!ok && !this._matchResult) {
            try { await update(ref(db, `rooms/${this.roomCode}`), { status: "finished", leftBy: this.playerNum }); } catch {}
          }
        }
      }
    }
    this._stopAgeRenewal();
    this.stopMatchLive();
    this._ageAt = 0;
    this._multiOpen = null;
    this.roomCode  = null;
    this.playerNum = null;
    this._isMulti  = false;
    this.isSpectator = false;  // وضع المشاهدة (قراءة فقط)
    this._gameStarted = false;
    this._lastMoveKey = null;
    // تصفير كل الحالة المخزّنة والمستمعات (وإلا تُسلَّم بيانات غرفة قديمة للبحث الجديد)
    this._lastClock = null;
    this._lastPlayers = null;
    this._lastApproval = null;
    this._cbClock = null;
    this._cbApproval = null;
    this._cbLobby = null;
    this._cbMultiStart = null;
    this._cbPlayerLeft = null;
    // v35.6 (مراجعة): معالجات نهاية المباراة والحركات تُفصل مع المغادرة — وإلا تلتقط أحداث
    // الغرفة التالية قبل أن تسجّل مباراتها معالجاتها (فوز يُسجَّل مرتين، أو حركات أولى تضيع
    // في معالج قديم بدل أن تنتظر في الطابور). ما يصل قبل التسجيل يُسلَّم عنده (onOpponentLeft).
    this._cbLeft = null;
    this._cbRestart = null;
    this._cbMove = null; this._cbTool = null; this.setJudge(null); this._logQ = [];
    this._cbConnection = null;   // 2أ (مراجعة الدفعة H1): معالج اتصال مباراة سابقة كان يكتب "في مباراة" وكود الغرفة التالية
    this._leaving = false;
    this._rearmPending = false;
    this._turnPending = 0; this._turnChain = null; this._turnGen = (this._turnGen || 0) + 1;   // 3.6أ: حركات مباراة غادرناها (معلّقة بلا شبكة) لا تؤخّر حركات التالية
    // withdraw: { ok, players } حُسم الانسحاب (ok = اعتُمد؛ وإلا كنّا خارجين قبله)، أو null (لم يُحسم بعد)
    return { withdraw: withdraw && !withdraw.error ? withdraw : null };
  }

  // ══ مهمة الانسحاب من مباراة جماعية جارية (v35.7، مراجعة ثانية) ══
  // مستقلة عن حالة الغرفة الحالية (قد نغادر قبل اكتمالها، وقد تبدأ مباراة جديدة): تعيد المحاولة حتى
  // يُعتمد خروجنا "انسحب" أو نجد أنفسنا خارجين أصلاً (أخرجنا غيرنا بعد المهلة / نفد وقتنا) —
  // وعندها فقط نلغي أمر ختم انقطاعنا. بعد انقطاع يكون الخادم قد استهلك ذلك الأمر: نعيد تسليحه قبل كل
  // محاولة جديدة (تسجيله لا يكتب بيانات فلا يُلغي المعاملة) — فلو أُغلقت الصفحة قبل الحسم يُخرجنا الباقون.
  _withdrawTask(code, uid) {
    const stampRef = ref(db, `rooms/${code}/players/${uid}/disconnectedAt`);
    return (async () => {
      // 3.6أ: إغلاق الصفحة قبل حسمه = نبضي يُمحى، فيُخرجني الحاضرون بعد مهلة الغياب (كان ختم الانقطاع)
      const r = await this._markOutReliably(u => u === uid, "left", { disconnectedAt: null }, { code, tries: 8 });
      // (بلا انتظار الرد: انقطاع أثناء انتظاره يُسقطه فتبقى المهمة معلّقة — مراجعة v35.7 الخامسة)
      if (!r.error) { try { onDisconnect(stampRef).cancel().catch(() => {}); } catch {} }
      return r;
    })();
  }

  // ══ إرسال إشعار restart ═════════════════════════════════════
  async sendRestart() {
    if (this._dormant) return;
    if (!this.roomCode) return;
    // نكتب في node منفصل عشان ما يتداخل مع status
    await update(ref(db, `rooms/${this.roomCode}/signals`), {
      restart: this.playerNum,
      ts: Date.now(),
    });
  }

  // ══ الاستماع لـ restart ══════════════════════════════════════
  _listenForRestart(code) {
    const unsub = onValue(ref(db, `rooms/${code}/signals/restart`), (snap) => {
      if (!snap.exists()) return;
      const by = snap.val();
      if (by && by !== this.playerNum) {
        this._cbRestart && this._cbRestart();
      }
    });
    this._unsubs.push(unsub);
  }

  onRestart(cb)       { this._cbRestart = cb; }
  // أداة استعملها غيري أو اشتراها (3.8أ: مخزونه عندي كما هو عنده، فلا يبدو خطّه الإضافي في غير دوره)
  onTool(cb) { this._cbTool = cb; }
  onMove(cb) {
    this._cbMove = cb;
    this._drainLog();   // ما وصل واللوحة تُحمَّل، بالترتيب
  }
  onOpponentJoined(cb){ this._cbJoined  = cb; }
  onOpponentLeft(cb)  {
    this._cbLeft = cb;
    // "انتهت" وصلت قبل تسجيل المعالج (أول لحظات المباراة، قبل اكتمال تحميلها) → نسلّمها الآن
    // بدل أن تضيع (المعالج يقرّر من اللقطة نفسها؛ ويتجاهلها لو كانت المباراة منتهية عنده) — v35.6
    const r = this._lastRoom;
    if (cb && r && r.status === "finished") {
      setTimeout(() => { if (this._cbLeft === cb && this._lastRoom === r) cb(r); }, 0);
    }
  }
  onConnectionChange(cb) { this._cbConnection = cb; }
  isMyTurn(cp)        { return !this.isSpectator && cp === this.playerNum; }

  // ══ مراقبة الاتصال بـ Firebase ══════════════════════════════
  _monitorConnection() {
    const connRef = ref(db, ".info/connected");
    const unsub   = onValue(connRef, snap => {
      const connected = snap.val();
      if (connected === true && this._online !== true) this._onlineSince = Date.now();
      this._online = connected;   // v35.6: من كان غير متصل لحظة النهاية لا يعلن فوزاً
      // 1.9: انقطعتُ في اللوبي ومقعدي أُزيل — نستعيده الآن
      if (connected === true && this._lobbyLost && this._lobbyLost === this.roomCode && !this._gameStarted) this._rejoinLobby(this.roomCode);
      // 3.6أ: أمر محو نبضي يخصّ الاتصال الذي سُجّل عليه — نعيده على كل اتصال جديد، وننبض فوراً
      if (connected === true && this._liveCode && this._liveSeat) {
        try { onDisconnect(ref(db, `live/${this._liveCode}/${this._liveSeat}`)).remove().catch(() => {}); } catch {}
        this._beat();
      }
      // (3.6أ: لا ختم انقطاع يُعاد تسليحه — أمر محو النبض يُعاد أعلاه)
      this._cbConnection && this._cbConnection(connected);
    });
    this._unsubs.push(unsub);
  }
  isMyTurn(cp)        { return !this.isSpectator && cp === this.playerNum; }
  // خرجتُ من مباراة جماعية ما زالت جارية؟ (الواجهة تسجّل من يجيب: isOutOfMatch في onlineGame.js — لوحة الرسم لا تستوردها)
  amOut()             { return !!this.outCheck?.(); }

  async getOpponentUid() {
    if (!this.roomCode) return null;
    const snap = await get(ref(db, `rooms/${this.roomCode}`));
    if (!snap.exists()) return null;
    const room = snap.val();
    return this.playerNum === 1 ? room.p2uid : room.p1uid;
  }
  // ══ 3.6ب (3.9): جلسة واحدة للحساب ══════════════════════════════
  // آخر صفحة تأخذها هي الفعّالة: users/<أنا>/session = { id: معرّف الصفحة، t: وقت الخادم }. النبض والحركة يحملان المعرّف
  // والقواعد تشترط أن يساويه، فصفحة قديمة لا تكتب في مباراة نُقلت منها. الصفحة التي فقدتها تتوقف (goDormant).
  // الواجهة تأخذها عند الدخول (checkResume) — بعد السؤال إن كانت مباراتي تُلعب في مكان آخر (قرار 6)
  takeSession() {
    if (this._takeP) return this._takeP;
    const uid = getCurrentUser()?.uid;
    if (!uid || this._dormant) return Promise.resolve(false);
    this._takeP = set(ref(db, `users/${uid}/session`), { id: SESSION, t: serverTimestamp() })
      .then(() => { if (this._dormant) return false; this._sessionTaken = true; this._watchSession(uid); return true; }, () => false)
      .finally(() => { this._takeP = null; });
    return this._takeP;
  }
  // قبل دخول غرفة أو بحث (احتياط — الواجهة أخذتها عند الدخول): صفحة لم تأخذها بعد تأخذها الآن، إلا إن كانت مباراتي تُلعب
  // في مكان آخر — لا نسحبها منه بلا سؤال (قرار 6)
  async ensureSession() {
    if (this._dormant) throw new Error(DORMANT_MSG);
    if (this._sessionTaken) return true;
    if (!this._takeP) {
      const pk = await this.peekMyMatch().catch(() => ({ kind: "none" }));
      if (this._sessionTaken) return true;
      if (pk.kind === "running" && pk.elsewhere) throw new Error("عندك مباراة جارية في صفحة أو جهاز آخر — أكملها هناك، أو حدّث هذه الصفحة وانقلها هنا");
    }
    await this.takeSession();
    if (this._dormant) throw new Error(DORMANT_MSG);
    return true;
  }
  hasSession() { return this._sessionTaken && !this._dormant; }
  // في مباراة بدأت: المنشئ بعد بدئها (_gameStarted)، والمنضمّ الثنائي من انضمامه (مراجعة 3.6ب M1 — كان لا يُعدّ فيها)
  _inMatch() { return !!this.roomCode && !!this.playerNum && !this.isSpectator && (this._gameStarted || (!this._isMulti && this.playerNum === 2)); }
  // هل ما زالت هذه الصفحة صاحبة الحساب؟ (مراجعة 3.6ب H1) — صفحة عادت للتوّ بعد انقطاع قد تصلها نهاية المباراة قبل أن يصلها
  // تغيّر الجلسة: ننتظر حتى يمضي على اتصالها 1.5 ثانية (وصلها ما عند الخادم كله) ثم نحكم. تسجيل النتيجة يسأل قبل أن يكتب
  async stillMine() {
    if (this._dormant) return false;
    if (!this._sessionTaken) return true;
    for (let i = 0; i < 40 && !(this._online === true && Date.now() - (this._onlineSince || 0) >= 1500); i++) await new Promise(r => setTimeout(r, 100));
    return !this._dormant;
  }
  isDormant() { return this._dormant; }
  _watchSession(uid) {
    if (this._sessionUnsub) return;
    this._sessionUnsub = onValue(ref(db, `users/${uid}/session`), snap => {
      if (!this._sessionTaken || this._dormant) return;
      const v = snap.val();
      if (v && typeof v.id === "string" && v.id !== SESSION) this.goDormant("lost");
    }, () => {});
  }
  // cb(why) — "lost": أخذتها صفحة أخرى؛ "declined": رفضتُ نقل مباراتي من مكان آخر. تُستدعى قبل قطع الاتصال (تنظيف
  // الدعوات وما يشبهها)، ويُنتظر وعدها ثانيتين على الأكثر
  onSessionLost(cb) { this._cbSessionLost = cb; }
  // غرفة تنتظر أو لوبي: تُغادَر كما يغادرها زر الإلغاء (لا مقعد ولا غرفة بلا صاحب)
  _leaveWhileDormant() { return this.leaveRoom({ announce: false }); }
  // صفحة متوقفة: ما تنتظره (غرفة ثنائية، لوبي) تغادره كما يغادره زر الإلغاء، وأوامر انقطاعها في مباراة جارية تُلغى —
  // وإلا كتب إغلاقها بعد ساعات فوق ما تلعبه الصفحة الفعّالة: محو نبض المقعد، أو "غير متصل" فوق حضورها. ثم ينقطع اتصالها
  // بالقاعدة كلها: لا كتابة ولا مستمع بعدها (والمشاهدة: أمر إزالة المشاهد يبقى — يُنفَّذ بقطع الاتصال كما يجب)
  async goDormant(why = "lost") {
    if (this._dormant) return;
    this._dormant = true;                        // (كتابات المباراة كلها تتوقف من هنا — مراجعة H1)
    this._duoSearchSeq++;                        // بحث ثنائي جارٍ لا ينشئ غرفة ولا ينضم بعدها
    const uid = getCurrentUser()?.uid;
    const cap = (p, ms) => Promise.race([Promise.resolve(p).catch(() => {}), new Promise(r => setTimeout(r, ms))]);
    const inMatch = this._inMatch();
    // فوراً قبل أي انتظار (مراجعة H1): لا حدث من المباراة يصل الواجهة بعد الآن — صفحة استيقظت بعد نقل مباراتها كانت تعرض
    // "فزت" وتسجّلها ثانيةً (والصفحة الفعّالة سجّلتها)، أو تُخرج مقعدي بنفاد وقت رأته ساعتها القديمة
    const cancels = [];
    const cancel = (path) => { try { cancels.push(onDisconnect(ref(db, path)).cancel().catch(() => {})); } catch {} };
    if (this._liveCode && this._liveSeat) cancel(`live/${this._liveCode}/${this._liveSeat}`);
    this.stopMatchLive({ remove: false });       // (النبض للمقعد نفسه تكتبه الآن الصفحة الفعّالة — لا نمحوه)
    this._cbLeft = this._cbMove = this._cbPlayerLeft = this._cbRestart = this._cbClock = this._cbResult = this._cbAway = null;
    this._cbTool = this._cbBadEntry = this._cbLineLost = this._cbFinalDenied = this._cbMultiStart = this._cbJoined = this._cbApproval = null;
    if (inMatch) { this._unsubs.forEach(u => { try { u(); } catch {} }); this._unsubs = []; }
    try { await cap(this._cbSessionLost && this._cbSessionLost(why), 2000); } catch {}
    this._stopAgeRenewal();
    if (this.roomCode && !inMatch && !this.isSpectator) await cap(this._leaveWhileDormant(), 2500);
    if (inMatch) { cancel(`rooms/${this.roomCode}`); if (uid) cancel(`rooms/${this.roomCode}/players/${uid}`); }
    if (uid) cancel(`users/${uid}/presence`);
    await cap(Promise.all(cancels), 1500);
    this._unsubs.forEach(u => { try { u(); } catch {} }); this._unsubs = [];
    if (this._sessionUnsub) { try { this._sessionUnsub(); } catch {} this._sessionUnsub = null; }
    try { goOffline(db); } catch {}
  }

  // ══ 3.6ب (قرار 5 و1.18): مؤشر مباراتي — العودة لها من صفحة جديدة، والخسارة المؤقتة ══════════════
  // عند البدء: users/<أنا>/match = { c: الكود، s: مقعدي، m: جماعي؟، h: مفتاح الخسارة المؤقتة، k: نوعها، o: الخصم، t }، ومعه في
  // الكتابة نفسها الخسارة المؤقتة: سجل المواجهات ضد الخصم (k='o') أو المركز الأخير في سجل الجماعي (k='m'). من يغلق صفحته
  // قبل النهاية تبقى خسارته؛ والنهاية تكتب النتيجة الحقيقية في المدخل نفسه ثم تمحو المؤشر (finishProvisional).
  // المؤشر يُعرف هنا فوراً (قبل أن تُحسم كتابته): نهاية سريعة تكتب نتيجتها في مفتاحه لا في مدخل ثانٍ
  writeMatchStart({ oppUid = null, oppName = "", count = 2 } = {}) {
    const uid = getCurrentUser()?.uid, code = this.roomCode, seat = this.playerNum;
    if (!uid || !code || !seat || this.isSpectator || this._dormant) return Promise.resolve(null);
    const h = String(Date.now());
    const multi = !!this._isMulti;
    const k = count >= 3 ? "m" : (SAFE_UID(oppUid) && oppUid !== uid ? "o" : null);
    const ptr = { c: code, s: seat, m: multi, h, ...(k ? { k } : {}), ...(k === "o" ? { o: oppUid } : {}) };
    this._matchPtr = ptr;
    setMatchHint(uid);
    const w = { [`users/${uid}/match`]: { ...ptr, t: serverTimestamp() } };
    if (k === "o") {
      w[`users/${uid}/stats/online/${oppUid}/name`] = String(oppName || oppUid).slice(0, 128);
      w[`users/${uid}/stats/online/${oppUid}/history/${h}`] = { r: "l" };
    }
    if (k === "m") w[`users/${uid}/stats/multi/history/${h}`] = { rank: Math.min(4, count), players: Math.min(4, count), score: 0 };
    return update(ref(db), w).then(() => ptr, () => {
      // (رُفضت الخسارة المؤقتة — مثلاً اسم خصم غريب: المؤشر وحده، فالعودة تبقى ممكنة)
      if (this._matchPtr === ptr) { delete ptr.k; delete ptr.o; }
      return set(ref(db, `users/${uid}/match`), { c: code, s: seat, m: multi, h, t: serverTimestamp() }).then(() => ptr, () => null);
    });
  }
  matchPtr() { return this._matchPtr; }
  // سُجّلت النتيجة: used = المفتاح الذي كُتبت فيه (مفتاح الخسارة المؤقتة، أو null إن كُتبت في مدخل آخر أو لم تُكتب) — إن لم
  // تُكتب فيه تُمحى الخسارة المؤقتة (لا خسارة زائدة)، والمؤشر يُمحى في الحالتين
  async finishProvisional(used = null, code = null) {
    const uid = getCurrentUser()?.uid, p = this._matchPtr;
    if (!uid || !p || (code && p.c !== code) || this._dormant) return;
    this._matchPtr = null;
    clearMatchHint(uid);
    const w = {};
    if (used !== p.h) Object.assign(w, provNull(uid, p));
    // المؤشر يُمحى إن كان ما زال لهذه المباراة (مراجعة H1: صفحة أخرى قد بدأت مباراة جديدة وكتبت مؤشرها)
    try { const cur = (await get(ref(db, `users/${uid}/match`))).val(); if (cur && cur.h === p.h) w[`users/${uid}/match`] = null; } catch {}
    if (!Object.keys(w).length) return;
    try { await update(ref(db), w); } catch {}
  }
  // مباراة لم تُحسب (اختفت غرفتها، أو أُلغيت قبل أن تبدأ فعلاً): الخسارة المؤقتة تُمحى مع المؤشر
  discardProvisional(code = null) { return this.finishProvisional(null, code); }
  // المؤشر وحده يُمحى (الخسارة المؤقتة تبقى — غرفة مُسحت قبل أن أعرف نتيجتها: قرار 1.18)
  async clearMatchPointer(code = null) {
    const uid = getCurrentUser()?.uid;
    if (!uid) return;
    if (this._matchPtr && (!code || this._matchPtr.c === code)) this._matchPtr = null;
    clearMatchHint(uid);
    try { await remove(ref(db, `users/${uid}/match`)); } catch {}
  }

  // صفحة تُفتح: مؤشر مباراتي وحالها الآن. يرجع { kind }:
  //   'none' — لا مؤشر؛ 'gone' — غرفته مُسحت أو لم أعد فيها (تبقى الخسارة المؤقتة)؛ 'ended' — انتهت (أو خرجتُ منها) وأنا غائب؛
  //   'running' — جارية ومقعدي فيها، و elsewhere: صفحة أخرى لي تنبض فيها الآن (نبض حديث بمعرّف غير هذه الصفحة وغير ما
  //   قبل تحديثها)
  async peekMyMatch() {
    const uid = getCurrentUser()?.uid;
    if (!uid) return { kind: "none" };
    let ptr = null;
    try { ptr = (await get(ref(db, `users/${uid}/match`))).val(); } catch { return { kind: "none" }; }
    if (!ptr || typeof ptr !== "object" || typeof ptr.c !== "string" || typeof ptr.s !== "number") { clearMatchHint(uid); return { kind: "none" }; }
    let room = null;
    try { const sn = await get(ref(db, `rooms/${ptr.c}`)); room = sn.exists() ? sn.val() : null; } catch { return { kind: "none" }; }
    if (!room || typeof room !== "object") return { kind: "gone", ptr };
    const mine = room.multi ? room.players && room.players[uid] : null;
    const seat = room.multi ? (mine && typeof mine.num === "number" ? mine.num : null) : (room.p1uid === uid ? 1 : room.p2uid === uid ? 2 : null);
    if (seat == null || seat !== ptr.s) return { kind: "gone", ptr };
    if (room.result || room.status === "finished" || (mine && mine.active === false)) return { kind: "ended", ptr, room, seat };
    if (room.status !== "playing") return { kind: "gone", ptr };
    await Promise.race([serverOffsetReady(), new Promise(r => setTimeout(r, 1500))]);
    let elsewhere = false;
    try {
      const lv = (await get(ref(db, `live/${ptr.c}/${seat}`))).val();
      elsewhere = !!(lv && typeof lv.t === "number" && lv.s !== SESSION && lv.s !== PREV_TAB_SESSION && srvNow() - lv.t <= ABSENT_MS);
    } catch {}
    return { kind: "running", ptr, room, seat, elsewhere };
  }
  // مباراة انتهت وأنا غائب (أغلقت صفحتي ثم فتحت اللعبة): الثنائي — نتيجتها الحقيقية في مدخل الخسارة المؤقتة نفسه (r: w/l/d).
  // الجماعي: يبقى المركز الأخير المؤقت (حدّ — الترتيب الحقيقي يحتاج قائمة الخروج كاملة). يرجع r أو null
  async settleEndedMatch(pk) {
    const uid = getCurrentUser()?.uid, p = pk && pk.ptr, room = pk && pk.room;
    if (!uid || !p) return null;
    let r = null;
    // أُلغيت قبل أن تبدأ (abortedBy): لم تُحسب — الخسارة المؤقتة تُمحى (مراجعة L1)
    if (room && room.abortedBy) {
      try { await update(ref(db), { [`users/${uid}/match`]: null, ...provNull(uid, p) }); } catch {}
      if (this._matchPtr && this._matchPtr.c === p.c) this._matchPtr = null;
      clearMatchHint(uid);
      return "x";
    }
    // جماعي بلاعبَين (سجل المواجهات ضد الآخر — مراجعة M2): خرجتُ = خسارة، وخرج الآخر وأنا باقٍ = فوز؛ نهاية طبيعية بلا نقاط
    // محفوظة = تبقى المؤقتة (حدّ)
    if (room && room.multi && p.k === "o" && SAFE_UID(p.o) && isSafeHistKey(p.h)) {
      const me = room.players && room.players[uid], other = room.players && room.players[p.o];
      if (me && me.active === false) r = "l";
      else if (me && other && other.active === false) r = "w";
    }
    if (room && !room.multi && p.k === "o" && SAFE_UID(p.o) && isSafeHistKey(p.h)) {
      const seat = pk.seat, other = seat === 1 ? 2 : 1, res = room.result;
      if (res && typeof res === "object") {
        if (res.reason === "natural") {
          const sc = res.scores || {}, a = Number(sc[seat]) || 0, b = Number(sc[other]) || 0;
          r = a > b ? "w" : a < b ? "l" : "d";
        } else if (Number(res.loser) === seat) r = "l";
        else if (Number(res.loser) === other) r = "w";
      } else if (room.leftBy === other || room["dropped" + other] === true) r = "w";
    }
    const w = { [`users/${uid}/match`]: null };
    if (r) w[`users/${uid}/stats/online/${p.o}/history/${p.h}`] = { r };
    try { await update(ref(db), w); } catch {}
    if (this._matchPtr && this._matchPtr.c === p.c) this._matchPtr = null;
    clearMatchHint(uid);
    return r;
  }
  // العودة لمباراتي الجارية من صفحة جديدة (3.6ب، قرار 5): حالة المدير كما لو كنتُ فيها من البداية، والمستمعون من الحركة التالية
  // لما في اللقطة (الواجهة تعيد بناء اللوحة من اللقطة نفسها بصمت). يرجع { room, seat, moves } أو يرمي إن لم تعد جارية لي
  async rejoinMatch(code, ptr = null, cancelled = null) {
    const uid = getCurrentUser()?.uid;
    if (!uid || this._dormant) throw new Error("تعذّرت العودة للمباراة");
    // 3.8أ: السجل بعد الغرفة (كلاهما من الخادم): ما يُكتب بينهما يصل السجل، والساعة تصل حيّة
    const snap = await get(ref(db, `rooms/${code}`));
    const logSnap = snap.exists() ? await get(ref(db, logPath(code))) : null;
    // (مراجعة: اتصال بطيء — ضغط "القائمة" فوق غطاء الرجوع وهذه القراءة تنتظر: لا نبني حالة المباراة بعد الآن)
    if (cancelled && cancelled()) throw new Error("أُلغيت العودة");
    if (this._dormant) throw new Error("تعذّرت العودة للمباراة");
    if (!snap.exists()) throw new Error("انتهت المباراة — أُغلقت غرفتها");
    const room = snap.val();
    const mine = room.multi ? room.players && room.players[uid] : null;
    const seat = room.multi ? (mine && mine.active !== false && typeof mine.num === "number" ? mine.num : null)
                            : (room.p1uid === uid ? 1 : room.p2uid === uid ? 2 : null);
    if (seat == null || room.status !== "playing" || room.result) throw new Error("انتهت المباراة");
    if (room.pv !== PV) throw new Error("تحدّثت اللعبة أثناء مباراتك — لا يمكن العودة إليها بالنسخة الجديدة");   // سجلها داخل الغرفة
    this.roomCode = code; this.playerNum = seat; this.isSpectator = false;
    this._isMulti = !!room.multi; this._gameStarted = true; this._myUid = uid; this._lastRoom = room;
    this._lastPlayers = room.players || null; this._duoPublic = !!room.public; this._duoHostData = null;
    if (mine && typeof mine.name === "string") this._myName = mine.name;
    if (mine) this._mySeatSeen = { code, seat: mine };
    this._leaving = false; this._matchResult = null; this._lastClock = room.clock || null;
    const log = (logSnap && logSnap.val()) || {};
    const moves = logSequence(log), from = moves.length;
    if (ptr && ptr.c === code) { this._matchPtr = { ...ptr }; setMatchHint(uid); }
    if (room.multi) { this._listenForMultiMoves(code, from); this._listenLobby(code); }
    else { this._listenForMultiMoves(code, from); this._listenForOpponentLeave(code); }
    this._listenClock(code);
    this._watchServerOffset();
    this._listenForRestart(code);
    this._monitorConnection();
    this._listenSpectators(code);
    if (room.multi) this._startAgeRenewal(code, () => this._lowestActiveSeat(this._lastPlayers || room.players) === this.playerNum);
    else if (seat === 1) this._startAgeRenewal(code);
    return { room, seat, moves };
  }
}

export const onlineManager = new OnlineManager();
