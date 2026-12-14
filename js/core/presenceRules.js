// 📄 core/presenceRules.js — 3.6أ: الحضور في مباراة جارية (حساب بلا Firebase — يقرؤه الفاحص كما تقرؤه الصفحة)
// كل لاعب في مباراة يكتب "نبضه" كل 3 ثوانٍ (live/<الكود>/<المقعد> = وقت الخادم). من غاب نبضه 9 ثوانٍ بساعة الخادم غائب،
// وأول 9 ثوانٍ من بدء المباراة حضور (الصفحات ما زالت تُحمّل). الغائب له مهلة عودة (30 ثانية للثنائي والجماعي — قرار 1)
// ورصيد غياب للمباراة كلها (90 ثانية — قرار 2)، والمهلة الفعلية الأقل منهما. القواعد تحسب الشروط نفسها بساعة الخادم.

export const BEAT_MS = 3000;            // كل كم يكتب اللاعب نبضه
export const ABSENT_MS = 9000;          // نبض أقدم من هذا (بساعة الخادم) = غائب
export const START_PRESENT_MS = 9000;   // أول 9 ثوانٍ من بدء المباراة حضور
export const MISSING_DEBOUNCE_MS = 2000; // نبضٌ مُحي (أمر الانقطاع) لا يُحسب غياباً إلا إن دام ثانيتين (تحديث الصفحة، انقطاع لحظي)
// قرار 1 (تغيّر 2026-12-12 بعد فحص v38.0b): مهلة واحدة 30 ثانية — الجماعي كان 20؛ الغائب على الجوال (تطبيق آخر يوقف الصفحة)
// في الجماعي كالثنائي، وخروجه نهائي، ورصيد الغياب يحدّ انتظار الباقين
export const GRACE_MS = 30000;
export const GRACE_DUO_MS = GRACE_MS;
export const GRACE_MULTI_MS = GRACE_MS;
export const BUDGET_MS = 90000;         // رصيد الغياب لكل لاعب في المباراة (قرار 2)
export const RETURN_TOLERANCE_MS = 5000; // القواعد تقبل خصماً أقل من مدة الغياب بهذا القدر (ساعة الجهاز تقدّر ساعة الخادم)
export const RETURN_MARGIN_MS = 2500;   // نخصم وسط تلك النافذة: تقدير ساعة الخادم سابقٌ بلحظة، أو كتابة تأخرت ثوانٍ — تُقبل الاثنتان

/** المهلة الفعلية لغياب: الأقل من مهلة النوع ورصيد الغائب الباقي (رصيد مجهول = الرصيد الكامل) */
export function effectiveGrace(isMulti, budget) {
  const grace = isMulti ? GRACE_MULTI_MS : GRACE_DUO_MS;
  const b = typeof budget === "number" && Number.isFinite(budget) ? Math.max(0, budget) : BUDGET_MS;
  return Math.min(grace, b);
}

/**
 * هل هذا المقعد غائب الآن؟
 *   beat         — آخر نبض نعرفه له { t } (أو null)
 *   missingSince — منذ متى (ساعة الجهاز) اختفى نبضه من القاعدة، أو null إن كان موجوداً
 *   startedAt    — بدء المباراة بساعة الخادم (clock/startedAt)
 *   srvNow       — ساعة الخادم كما يقدّرها الجهاز، localNow — ساعة الجهاز
 */
export function seatAbsent({ beat, missingSince = null, startedAt, srvNow, localNow }) {
  if (typeof startedAt !== "number" || srvNow - startedAt < START_PRESENT_MS) return false;
  const t = beat && typeof beat.t === "number" ? beat.t : null;
  if (missingSince != null) {
    // اختفى نبضه: غائب إن دام اختفاؤه ثانيتين — أو كان قديماً أصلاً قبل اختفائه
    if (localNow - missingSince >= MISSING_DEBOUNCE_MS) return true;
    return t != null && srvNow - t > ABSENT_MS;
  }
  if (t == null) return srvNow - startedAt >= START_PRESENT_MS;   // لم ينبض قط منذ البدء
  return srvNow - t > ABSENT_MS;
}

/**
 * رصيده بعد عودته: يُخصم منه ما غاب فعلاً (منذ away بساعة الخادم) ناقص هامش وسط نافذة القواعد (المراجعة #7: الخصم بالضبط
 * كان يُرفض إن سبق تقديرُ الجهاز الخادمَ بلحظة)، لا أقل من صفر.
 * pausedOnAway: علامة غيابه هي التي أوقفت ساعته (كان الدور له) — بنكه حُسب حتى آخر نبض له، فثواني الاكتشاف (9) من رصيده
 * (المراجعة #8: كانت مجانية — يقطع نبضه في دوره ويعود فوراً فيكسب 9 ثوانٍ تفكير كل مرة)
 */
export function budgetAfterReturn(budget, awayAt, srvNow, pausedOnAway = false) {
  const b = typeof budget === "number" ? budget : BUDGET_MS;
  const charge = Math.max(0, srvNow - awayAt) + (pausedOnAway ? ABSENT_MS : 0) - RETURN_MARGIN_MS;
  return Math.max(0, Math.round(b - Math.max(0, charge)));
}

/** بنك صاحب الدور حين يُكتشف غيابه: يُخصم منه ما لعب حتى آخر نبض له (لا حتى لحظة الاكتشاف — لا يخسر ثواني الاكتشاف) */
export function bankAtPause(bankSec, turnStartAt, lastBeatT) {
  const used = typeof lastBeatT === "number" && typeof turnStartAt === "number" ? Math.max(0, lastBeatT - turnStartAt) / 1000 : 0;
  return Math.max(0, Math.round(bankSec - used));
}

/** متى تنتهي مهلة غيابه (ساعة الخادم). قرار 3 (تغيّر 2026-12-12): لا "أعلن النتيجة الآن" قبلها — كان بعد نصفها، فصارت
 *  المهلة الفعلية 15 ثانية (كل حاضر يضغطه، فيخسر من غاب 25 ثانية ولو كان متقدّماً) */
export function graceTimes(isMulti, awayAt, budget) {
  const g = effectiveGrace(isMulti, budget);
  return { grace: g, endsAt: awayAt + g };
}
