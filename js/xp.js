// 📄 xp.js
// نظام XP والمستويات

import { getDatabase, ref, get, update }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { currentUser } from "./auth.js?v=1798465083";
import { warmTransaction } from "./core/txn.js?v=1798465083";

const db = getDatabase();

// ── المستويات ─────────────────────────────────────────────────────
export const LEVELS = [
  { level: 1,  xp: 0,     title: 'مبتدئ',   icon: '🌱' },
  { level: 2,  xp: 100,   title: 'متعلم',   icon: '📚' },
  { level: 3,  xp: 250,   title: 'لاعب',    icon: '🎮' },
  { level: 4,  xp: 500,   title: 'ماهر',    icon: '⚡' },
  { level: 5,  xp: 1000,  title: 'محترف',   icon: '🔥' },
  { level: 6,  xp: 2000,  title: 'خبير',    icon: '💎' },
  { level: 7,  xp: 3500,  title: 'أسطورة',  icon: '⭐' },
  { level: 8,  xp: 5500,  title: 'بطل',     icon: '👑' },
  { level: 9,  xp: 8000,  title: 'عبقري',   icon: '🧠' },
  { level: 10, xp: 12000, title: 'لا يُهزم', icon: '🏆' },
];

// ── حساب المستوى من XP ────────────────────────────────────────────
export function getLevelFromXP(xp) {
  let current = LEVELS[0];
  for (const lvl of LEVELS) {
    if (xp >= lvl.xp) current = lvl;
    else break;
  }
  const nextIdx = LEVELS.findIndex(l => l.level === current.level) + 1;
  const next    = LEVELS[nextIdx] || null;
  const progress = next
    ? Math.round(((xp - current.xp) / (next.xp - current.xp)) * 100)
    : 100;
  return { current, next, progress, xp };
}

// ── حساب XP المكتسب من مباراة ─────────────────────────────────────
// v41.0 (3.7 — قراراتك 2026-12-26). الأرقام نفسها يعرضها دليل الخبرة (ui/xpUI.js) ودليل اللعبة (ui/guideData.js) من هنا
export const XP_RULES = {
  win:   { easy: 10, medium: 20, nightmare: 40, online: 25 },
  draw:  { easy: 5,  medium: 10, nightmare: 20, online: 12 },
  // الجماعي أونلاين (3 فأكثر لعبوا فعلاً): المركز الأول والثاني والثالث، والأخير 0. المتعادلون على القمة لكل منهم multiDraw
  multi: { 1: 30, 2: 20, 3: 10 },
  multiDraw: 25,
  // حجم اللوحة: للفائز كاملاً، وللتعادل نصفه
  grid:     { 5: 5, 6: 10 },
  gridDraw: { 5: 2, 6: 5 },
  // تحدي اليوم: فوق خبرة الكمبيوتر (الخروج منه بلا خبرة)
  daily:    { win: 20, draw: 10, loss: 5 },
};
// matchData.played: كم لُعب من اللوحة (0 إلى 1، والافتراضي 1): مباراة انتهت قبل اكتمال لوحتها (انسحاب، انقطاع، نفاد وقت، آخر
// الباقين) تعطي خبرتها بهذه النسبة — فلا يربح حسابان من تبادل الانسحاب أكثر مما لعباه
export function calcXP(matchData) {
  const full = fullXP(matchData);
  const p = typeof matchData.played === 'number' ? Math.max(0, Math.min(1, matchData.played)) : 1;
  return Math.round(full * p);
}
function fullXP({ mode, result, aiDifficulty, gridSize, rank, players, last = false, exited = false }) {
  const R = XP_RULES;
  // المحلي (اثنان أو أكثر على جهاز واحد): بلا خبرة — من يلعب كل الأطراف وحده كان يجمعها بلا خصم. يبقى في السجل والإحصائيات
  if (mode === 'local' || mode === 'multi') return 0;
  if (mode === 'online' && players >= 3) {
    if (exited) return 0;                                   // خرج من المباراة (انسحب، انقطع، نفد وقته): 0 ولو لم يكن الأخير
    if (result === 'draw') return R.multiDraw + (R.gridDraw[gridSize] || 0);
    if (rank === 1)        return R.multi[1] + (R.grid[gridSize] || 0);
    return last ? 0 : (R.multi[rank] || 0);
  }
  if (result === 'loss') return 0;
  const kind = mode === 'ai' ? aiDifficulty : mode === 'online' ? 'online' : null;
  return result === 'draw' ? (R.draw[kind] || 0) + (R.gridDraw[gridSize] || 0)
                           : (R.win[kind]  || 0) + (R.grid[gridSize] || 0);
}

// ── جلب XP الحالي ────────────────────────────────────────────────
// 3.3أ: من الملف العام profiles (يقرؤه الجميع) — يصلح لشريطي ولخبرة الخصم في scoreboard
export async function getXP(uid) {
  // 3.3أ: لا يُسقط الواجهة إن تعذّرت القراءة (نشر متدرّج: الكود قبل نشر قاعدة profiles) — الخبرة 0 مؤقتاً
  try {
    const snap = await get(ref(db, `profiles/${uid}/xp`));
    return snap.exists() ? snap.val() : 0;
  } catch (e) { console.debug('getXP', uid, e?.code || e); return 0; }   // 3.3أ-2: لا نُسقط الواجهة، لكن لا نُخفي خطأ قواعد حقيقياً تماماً
}

// ── إضافة XP وإرجاع النتيجة ──────────────────────────────────────
// 3.3ج-4: الخبرة بمعاملة على الملف الخاص (القواعد: لا تنقص، ولا تزيد أكثر من 100 في الكتابة) — صفحتان تكسبان معاً
// تُضاف خبرة الاثنتين (كانت القراءة ثم الكتابة تجعل الثانية تكتب فوق الأولى فتضيع خبرتها)، ثم العام بالقيمة المعتمدة
// (القواعد: الخبرة العامة = الخاصة دائماً). إن تأخّر العام عن معاملة أحدث رُفض ولا يضرّ: الأحدث يكتب قيمته
const XP_STEP_MAX = 100;   // كما في القواعد — أعلى مكسب حقيقي 70 (تحدي اليوم الصعب)
export async function addXP(amount) {
  if (!currentUser || amount <= 0) return null;
  const uid  = currentUser.uid;
  const gain = Math.min(Math.round(amount), XP_STEP_MAX);
  // من قيمة الخادم الحقيقية (core/txn.js): بتخمين فارغ تقترح "المكسب وحده" — أقل من المخزّن، فترفضه القواعد
  const res  = await warmTransaction(ref(db, `users/${uid}/xp`), cur => (typeof cur === "number" ? cur : 0) + gain);
  if (!res || !res.committed) return null;
  const newXP   = res.snapshot.val();
  const current = newXP - gain;
  const before  = getLevelFromXP(current);
  const after   = getLevelFromXP(newXP);
  try { await update(ref(db), { [`profiles/${uid}/xp`]: newXP }); } catch (e) { console.debug("profile xp", e?.code || e); }
  return {
    gained:      gain,
    totalXP:     newXP,
    before,
    after,
    leveledUp:   after.current.level > before.current.level,
    newLevel:    after.current,
  };
}
