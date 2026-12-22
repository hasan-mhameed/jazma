// 📄 dailyChallenge.js
import { getDatabase, ref, get, set, serverTimestamp, onValue }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { currentUser } from "./auth.js?v=1797898486";
import { mulberry32, hashStr } from "./core/rng.js?v=1797898486";

const db = getDatabase();

// 3.3ج-4: "اليوم" من ساعة الخادم كما يقدّرها الجهاز (.info/serverTimeOffset) لا من ساعة الجهاز — التحدي واحد للجميع،
// والنتيجة تُكتب ليومها (جهاز ساعته متأخرة يوماً كان يلعب تحدي الأمس ويكتب فيه)
let _serverOffset = 0;
try { onValue(ref(db, ".info/serverTimeOffset"), s => { const v = s.val(); _serverOffset = typeof v === "number" ? v : 0; }); } catch {}
const serverNow = () => Date.now() + _serverOffset;

// ── توليد رقم عشوائي من seed (المولّد القديم — للأيام قبل DAILY_V2_FROM وحدها) ─────────────────
function seededRandom(seed) {
  let s = seed;
  return function() {
    s = (s * 1664525 + 1013904223) & 0xffffffff;
    return (s >>> 0) / 0xffffffff;
  };
}

// دفعة الثغرات (2026-12-02): المولّد القديم يأخذ التاريخ رقماً (YYYYMMDD) وأول رقم منه يكاد لا يتغيّر بين يوم والذي يليه
// (+0.0004 لليوم) — فحجم اللوحة تغيّر بالشهر لا باليوم (كانون الأول 2026 كله 5×5، وكانون الثاني 2027 كله 6×6، ثم 4×4
// أحد عشر شهراً). من DAILY_V2_FROM: التاريخ يُخلط كله (hashStr) فيتغيّر كل يوم بالنسبة التي قصدها الكود (نصف 4×4، ثلث
// 5×5، سدس 6×6). ما قبله بالقديم كما هو — كي لا تتغيّر لوحة يومٍ لُعب ولا تختفي نتائجه من المتصدرين.
export const DAILY_V2_FROM = "2026-12-06";
const GRIDS = [4, 4, 4, 5, 5, 6];
const DIFFS = ['easy', 'medium', 'medium', 'nightmare'];
function dailyRand(day) {
  return day >= DAILY_V2_FROM ? mulberry32(hashStr("jazam-daily:" + day)) : seededRandom(parseInt(day.replace(/-/g, ''), 10));
}

// ── توليد إعداد التحدي من التاريخ ────────────────────────────────
export function getDailyConfig(dateStr = null) {
  const today = dateStr || todayStr();
  const rand  = dailyRand(today);
  const gridSize   = GRIDS[Math.floor(rand() * GRIDS.length)];
  const difficulty = DIFFS[Math.floor(rand() * DIFFS.length)];
  // 3.3ج-5أ (1.17): بذرة توزيع أدوات اللوحة (🐟 و💎) — من اليوم نفسه، فاللوحة واحدة لكل من يلعب تحدي اليوم
  const elementSeed = Math.floor(rand() * 0x100000000) >>> 0;
  // دفعة الثغرات: بذرة حركات الكمبيوتر — الحركات نفسها تلقى الردّ نفسه عند كل من يلعب تحدي اليوم
  const aiSeed = Math.floor(rand() * 0x100000000) >>> 0;
  return { date: today, gridSize, difficulty, elementSeed, aiSeed };
}
// حجم لوحة اليوم بالمولّد القديم — لأيام الانتقال وحدها (نتيجة كتبتها صفحة لم تتحدّث بعد)
function legacyGridSize(day) {
  const r = seededRandom(parseInt(day.replace(/-/g, ''), 10));
  return GRIDS[Math.floor(r() * GRIDS.length)];
}
const TRANSITION_DAYS = 3;

export function difficultyName(d) {
  return { easy: 'سهل 😊', medium: 'متوسط 🧠', nightmare: 'صعب 🔥' }[d] || d;
}

export function todayStr() {
  return new Date(serverNow()).toISOString().slice(0, 10);
}

// 3.6أ (قرار المستخدم 2026-12-03): كم بقي على التحدي التالي — منتصف ليل UTC التالي بساعة الخادم نفسها التي تحسب اليوم
export function msToNextDaily() {
  const now = serverNow(), d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
}

// مربعات لوحة بحجم g نقاط (4 نقاط = 3×3 = 9 مربعات)
export const boardSquares = g => (g - 1) * (g - 1);

// 3.3ج-4: فوزٌ يُعرض في متصدري يومه؟ — القواعد لا تستطيع مقارنة التاريخ في المسار بالوقت (ولا تعرف لوحة ذلك اليوم)،
// فيتجاهل القارئ ما لا يطابق: وقت كتابته (وقت الخادم — القواعد تفرضه) خارج ذلك اليوم بهامش ربع ساعة، أو نقاطه ليست
// لوحة ذلك اليوم كاملة بفوز. ما كُتب ليوم آخر أو بلوحة أخرى لا يظهر في أي قائمة
const DAY_MS = 86_400_000, TS_GRACE_MS = 15 * 60_000;
export function isValidDailyWin(v, dateStr) {
  if (!v || typeof v !== "object" || v.result !== "win") return false;
  const start = Date.parse(`${dateStr}T00:00:00Z`);
  if (!isFinite(start) || typeof v.ts !== "number" || v.ts < start - TS_GRACE_MS || v.ts > start + DAY_MS + TS_GRACE_MS) return false;
  const sizes = [getDailyConfig(dateStr).gridSize];
  // أيام الانتقال للمولّد الجديد: صفحة لم تتحدّث بعد لعبت لوحة المولّد القديم — نتيجتها تُقبل كما لُعبت
  const v2 = Date.parse(`${DAILY_V2_FROM}T00:00:00Z`);
  if (start >= v2 && start < v2 + TRANSITION_DAYS * DAY_MS) sizes.push(legacyGridSize(dateStr));
  if (typeof v.myScore !== "number" || typeof v.oppScore !== "number" || !(v.myScore > v.oppScore)) return false;
  return sizes.some(g => v.myScore + v.oppScore === boardSquares(g));
}

// ── تسجيل المحاولة لحظة "ابدأ التحدي" ──────────────────────────────
// dailyChallenges/<اليوم>/attempts/<uid> = وقت الخادم، مرة واحدة (القواعد: صاحبها وحده، ولا تُعدَّل ولا تُمحى). فالخروج
// أو إغلاق الصفحة بعد رؤية اللوحة لا يعطي محاولة ثانية.
// المراجعة M2: الكتابة لا تُترك — حزمة Firebase تحفظها وترسلها ولو تأخّر ردّها، أو يضيع ردّها مع انقطاع (فتُعاد وتُرفض).
// كانت المهلة تقول "حاول مرة أخرى" والمحاولة تصل بعدها، فيجد اللاعب "لعبت اليوم" ولم يرَ اللوحة.
// إعادة المراجعة N1: والمحاولة تحمل مُعرّفاً عشوائياً (n) — فالمحاولة الموجودة "لنا" إن كان مُعرّفها مما أرسلناه نحن فقط (لا
// بالوقت: محاولتان من صفحتين أو جهازين بفارق لحظة كانتا تُفتحان معاً — تجربة مجانية للوحة ثابتة). ومن أين نعرف ما أرسلناه:
//  • الكتابة نفسها: رُفضت؟ نقرأ المحاولة — مُعرّفها مُعرّف هذه الكتابة = ردّ ضاع وأعادتها الحزمة (لنا)، وإلا سبقتنا غيرها.
//    (إعادة المراجعة الثالثة N1a: كان الحكم بالعلامة، وهي مشتركة بين صفحات المتصفح — صفحة أخرى كتبت فوقها، فتُحسب محاولتها لنا)
//  • الصفحة: كل مُعرّف أرسلته اليوم (ولو كتبت صفحة أخرى فوق علامتنا — N1c)، وعدد كتاباتها التي لم تُحسم بعد: ما دامت لنا
//    كتابة في الطريق لا نرسل أخرى بمُعرّف جديد (الحزمة تحفظها ما دامت الصفحة مفتوحة — ولو بعد دقيقتين)
//  • المتصفح: علامة "jazam-daily-pending" (الحساب|اليوم|المُعرّف|الوقت) تُكتب قبل الإرسال وتُمحى حين تظهر اللوحة — لصفحة
//    أُعيد تحميلها والمحاولة وصلت بعدها. ولا تمحو صفحةٌ إلا علامتها هي (N1b)
//  • وحين تظهر اللوحة في أي صفحة: "jazam-daily-shown" (الحساب|اليوم|المُعرّف) — فلا تستأنفها صفحة أخرى أرسلتها بنفسها
//    (إعادة المراجعة N1d: بدء بطيء ثم وصول الكتابة — صفحة ثانية تستأنف بالعلامة، والأولى بما أرسلته: لوحتان)
// محاولة بلا نتيجة ومُعرّفها لنا = استئناف؛ وغيرها = "لعبت اليوم". (من يزرع العلامة بأدوات المتصفح يعيد لوحة رآها — باب 3.8)
const ATTEMPT_TIMEOUT_MS = 8000;
const PENDING_KEY = "jazam-daily-pending", SHOWN_KEY = "jazam-daily-shown";
// علامة بلا محاولة أقدم من دقيقتين (أو من المستقبل — ساعة الجهاز رجعت) = كتابة لم تُرسل قط من صفحة أُغلقت
const PENDING_TTL_MS = 2 * 60_000;
const _sent = new Map();       // "الحساب|اليوم" ← مُعرّفات أرسلتها هذه الصفحة
const _inflight = new Map();   // "الحساب|اليوم" ← كتاباتها التي لم يصل ردّها (قبولاً أو رفضاً)
const _ready = new Map();      // "الحساب|اليوم" ← مُعرّف محاولتنا التي ستظهر لوحتها الآن ("ok" أو "resume")
const sentKey = (day) => `${currentUser?.uid || ""}|${day}`;
function pendingGet(day) {
  try {
    const [uid, d, n, t] = String(localStorage.getItem(PENDING_KEY) || "").split("|");
    if (uid !== (currentUser?.uid || "") || d !== day || !n) return null;
    return { n, t: Number(t) || 0 };
  } catch { return null; }
}
function pendingSet(day, n) { try { localStorage.setItem(PENDING_KEY, `${currentUser?.uid || ""}|${day}|${n}|${Date.now()}`); } catch {} }
export function clearDailyPending() { try { localStorage.removeItem(PENDING_KEY); } catch {} }
function clearOwnPending(day, n) { if (pendingGet(day)?.n === n) clearDailyPending(); }
// ظهرت اللوحة: المحاولة صارت محسوبة — لا استئناف بعدها، لا بالعلامة ولا بما أرسلته هذه الصفحة أو غيرها من المتصفح نفسه
export function dailyBoardShown(day) {
  const key = sentKey(day), n = _ready.get(key);
  if (n) { try { localStorage.setItem(SHOWN_KEY, `${key}|${n}`); } catch {} }
  _ready.delete(key); _sent.delete(key); clearDailyPending();
}
function shownHere(day, n) { try { return localStorage.getItem(SHOWN_KEY) === `${sentKey(day)}|${n}`; } catch { return false; } }
function newNonce() {
  try { const b = new Uint8Array(12); crypto.getRandomValues(b); return Array.from(b, x => x.toString(16).padStart(2, "0")).join(""); }
  catch { let t = ""; while (t.length < 24) t += Math.random().toString(16).slice(2); return t.slice(0, 24); }
}

// بلا اتصال لا تُرسل المحاولة أصلاً (Firebase يحفظ الكتابة ويرسلها حين يعود الاتصال — فتُسجَّل محاولة لتحدٍّ لم يبدأ)
export function isConnected(waitMs = 1500) {
  return new Promise(res => {
    let off = null, done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(t); try { off && off(); } catch {} res(v); };
    const t = setTimeout(() => finish(false), waitMs);
    try {
      off = onValue(ref(db, ".info/connected"), s => { if (s.val() === true) finish(true); });
      if (done) off();   // الجواب وصل قبل أن يُحفظ مُلغي المستمع
    } catch { finish(false); }
  });
}

// حالة يومٍ قبل البدء: "fresh" (لا محاولة ولا نتيجة)، أو "pending" (محاولتنا في الطريق: كتابة هذه الصفحة لم تُحسم، أو علامة
// حديثة)، أو "resume" (محاولتنا — مُعرّفها لنا — بلا نتيجة ولم تظهر لوحتها)، أو "played" (نتيجة، أو محاولة غيرنا)
export async function dailyStartState(dateStr) {
  if (!currentUser) return "played";
  const uid = currentUser.uid, key = sentKey(dateStr);
  const [att, res] = await Promise.all([
    get(ref(db, `dailyChallenges/${dateStr}/attempts/${uid}`)).then(s => (s.exists() ? s.val() : null), () => null),
    get(ref(db, `dailyChallenges/${dateStr}/results/${uid}`)).then(s => s.exists()),
  ]);
  if (res) return "played";
  const mine = pendingGet(dateStr);
  if (att == null) {
    if ((_inflight.get(key) || 0) > 0) return "pending";
    const age = mine ? Date.now() - mine.t : -1;
    return mine && age >= 0 && age < PENDING_TTL_MS ? "pending" : "fresh";
  }
  const n = att && typeof att === "object" && typeof att.n === "string" ? att.n : null;
  if (!n || shownHere(dateStr, n) || !((mine && mine.n === n) || !!_sent.get(key)?.has(n))) return "played";
  _ready.set(key, n);
  return "resume";
}

// يعيد "ok" (سُجّلت — أو سُجّلت وضاع ردّها)، أو "already" (سبقتها محاولة أو نتيجة)، أو "offline" (بلا اتصال — لم يُرسل
// شيء)، أو "slow" (أُرسلت ولم يصل ردّها بعد — العلامة باقية: النقرة التالية تستأنف إن وصلت)، أو "failed" (رُفضت لسبب آخر)
export async function startDailyAttempt(dateStr) {
  if (!currentUser) return "failed";
  const uid = currentUser.uid, key = sentKey(dateStr);
  const r = ref(db, `dailyChallenges/${dateStr}/attempts/${uid}`);
  if (!(await isConnected())) return "offline";
  const n = newNonce();
  pendingSet(dateStr, n);
  if (!_sent.has(key)) _sent.set(key, new Set());
  _sent.get(key).add(n);
  _inflight.set(key, (_inflight.get(key) || 0) + 1);
  const settled = () => { _inflight.set(key, Math.max(0, (_inflight.get(key) || 1) - 1)); };
  let w;
  try { w = set(r, { t: serverTimestamp(), n }); } catch (e) { w = Promise.reject(e); }
  w.then(settled, settled);
  let timer = null;
  try {
    await Promise.race([
      w,
      new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "timeout" })), ATTEMPT_TIMEOUT_MS); }),
    ]);
    _ready.set(key, n);
    return "ok";
  } catch (e) {
    if (e && e.code === "timeout") return "slow";
    // رفضٌ: الحكم بمُعرّف هذه الكتابة نفسها — محاولتنا (ردّ ضاع وأعادتها الحزمة فرُفضت) أو سبقتنا غيرها
    let att = null, res = false;
    try {
      [att, res] = await Promise.all([
        get(r).then(s => (s.exists() ? s.val() : null)),
        get(ref(db, `dailyChallenges/${dateStr}/results/${uid}`)).then(s => s.exists()),
      ]);
    } catch { clearOwnPending(dateStr, n); return "failed"; }
    if (!res && att && typeof att === "object" && att.n === n) { _ready.set(key, n); return "ok"; }
    clearOwnPending(dateStr, n);
    return att != null || res ? "already" : "failed";
  } finally { clearTimeout(timer); }
}

// ── حفظ النتيجة ──────────────────────────────────────────────────
// dateStr: يوم التحدي الذي بدأت به المباراة (تحدٍّ بدأ قبل منتصف الليل يُكتب ليومه ولوحته — لا لليوم التالي)
// 3.3ج-4: النتيجة تُكتب مرة واحدة (القواعد). رفضٌ والنتيجة المحفوظة هي هذه المحاولة نفسها = حُفظت فعلاً: ردّ الخادم
// ضاع مع انقطاع فأعادت الحزمة إرسالها بعد العودة، والإعادة تُرفض (مراجعة ج-4) — فلا خطأ. وغير ذلك يُرمى الخطأ
// ومعه e.daily: "already" (نتيجة أخرى لهذا اليوم سبقتها — صفحة أو جهاز آخر) أو "failed" (لم يُحفظ شيء)
export async function saveDailyResult(result, myScore, oppScore, duration, displayName, dateStr = null) {
  if (!currentUser) return;
  const r = ref(db, `dailyChallenges/${dateStr || todayStr()}/results/${currentUser.uid}`);
  const name = displayName || 'لاعب';
  try {
    await set(r, { result, myScore, oppScore, duration, name, ts: serverTimestamp() });   // 3.3ج-1: وقت الخادم
  } catch (e) {
    const snap = await get(r).catch(() => null);
    const v = snap && snap.exists() ? snap.val() : null;
    if (v && v.result === result && v.myScore === myScore && v.oppScore === oppScore && v.duration === duration && v.name === name) return;
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { daily: v ? "already" : "failed" });
  }
}

// ── leaderboard اليوم ─────────────────────────────────────────────
export async function getDailyLeaderboard() {
  const day  = todayStr();
  const snap = await get(ref(db, `dailyChallenges/${day}/results`));
  if (!snap.exists()) return [];
  // المراجعة L4: أيام الانتقال فيها لوحتان (صفحة لم تتحدّث لعبت لوحة المولّد القديم) — فوز اللوحة الحالية أولاً، فلا
  // تتقدّم نقاط لوحة أكبر على لوحة اليوم
  const sq = boardSquares(getDailyConfig(day).gridSize);
  const cur = (v) => (v.myScore + v.oppScore === sq ? 1 : 0);
  return Object.entries(snap.val())
    .filter(([, v]) => isValidDailyWin(v, day))
    .map(([uid, v]) => ({ uid, ...v }))
    .sort((a, b) => cur(b) - cur(a)
      || (b.myScore !== a.myScore ? b.myScore - a.myScore : a.duration - b.duration))
    .slice(0, 10);
}
