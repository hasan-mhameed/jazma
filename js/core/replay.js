// 📄 core/replay.js — حَكَم سجل المباراة (3.8أ)
// يقرأ سجل المباراة قيداً قيداً ويقول: قانوني؟ ولمن الدور بعده؟ دالة نقية بلا DOM ولا Firebase: تستعملها الآن صفحة اللاعب
// (الخط الذي جاء في غير الدور لا يُرسم)، ويستعملها الخادم حين يعيد حساب المباراة (3.8ج). لا يثق بما كتبه صاحب القيد عن الدور
// التالي (nextTurn): يحسبه بنفسه من الخطوط والسمك.
import { makeKey } from "../utils.js?v=1798586826";

export const SKIP_KEY = "__skip__";
export const POWER_KEY = "__pw__";

/** خطوط لوحة صفوفها وأعمدتها نقاط: { "r1,c1-r2,c2": [مربعاه بصيغة "r,c"] } */
export function boardLines(rows, cols) {
  const out = new Map();
  const box = (r, c) => (r >= 0 && c >= 0 && r < rows - 1 && c < cols - 1 ? [`${r},${c}`] : []);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols - 1; c++) out.set(makeKey(r, c, r, c + 1), [...box(r - 1, c), ...box(r, c)]);
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols; c++) out.set(makeKey(r, c, r + 1, c), [...box(r, c - 1), ...box(r, c)]);
  return out;
}

/** رقم القيد في السجل: 0 ← "0000" */
export const logKey = (n) => String(n).padStart(4, "0");
/**
 * قيود اللعب بترتيبها: المتصلة من 0000 وحدها. القيد يُكتب دائماً بالرقم التالي، فرقمٌ بعد فراغ كتبه كود معدّل
 * (يحجز "9999" كي لا يبقى لخصمه رقم): لا يُحسب حتى يمتلئ ما قبله.
 */
export function logSequence(log) {
  const out = [];
  for (let m; (m = log && log[logKey(out.length)]); ) out.push(m);
  return out;
}

/** هوية القيد: الكتابة نفسها قد تصل برقمين (وصلت وضاع ردّها بانقطاع، فأُعيدت بالرقم التالي) — تُحسب مرة */
export function entryId(m) {
  return `${m.by}|${m.seq}|${m.key}|${m.pw || ""}`;
}

/**
 * حَكَم مباراة واحدة.
 *   rows, cols — نقاط اللوحة
 *   seats      — أرقام مقاعد من بدأ المباراة
 *   multi      — غرفة جماعية (ولو بقي فيها اثنان): نقل الدور بلا خط مسموح فيها وحدها
 *   map        — خريطة العناصر { "r,c": "water"|"gem" }، أو null إن لم نعرفها (فلا يُحكم على السمك)
 *   isOut      — (seat, entry) → هل كان هذا المقعد خارج المباراة حين كُتب القيد؟ (الجماعي)
 *
 * feed(entry) يرجع { ok, turn, kind, why }:
 *   ok:true  — يُطبَّق. kind: "line" | "skip" | "power"، وturn: لمن الدور بعده
 *   ok:false — لا يُطبَّق ولا يغيّر شيئاً. why: "dup" تكرار للكتابة نفسها، "stale" نقلُ دور انتقل أصلاً (كلاهما بريء)،
 *              "turn" في غير الدور، "taken" خط مرسوم، "line" ليس خطاً في اللوحة، "seat" مقعد ليس في المباراة،
 *              "fish" سمكة ليست عنده، "skip" نقل دور ليس له، "over" بعد اكتمال اللوحة
 *              (الرفض لا يُحفظ: قد يُعاد الحكم بعد وصول خبر خروج — ومن اعتمد الرفض يستدعي drop)
 */
export function createJudge({ rows, cols, seats, multi = false, map = null, isOut = () => false }) {
  const lines = boardLines(rows, cols), order = [...new Set(seats)].filter(Number.isInteger).sort((a, b) => a - b);
  const total = (rows - 1) * (cols - 1);
  const drawn = new Set(), sides = new Map(), ids = new Set();
  const scores = {}, fish = {}, gems = {}, free = {};
  order.forEach(n => { scores[n] = 0; fish[n] = 0; gems[n] = 0; free[n] = false; });
  let turn = order[0] ?? null, filled = 0;

  // المقعد الذي يلي n ممن ما زالوا في المباراة (وحده: هو نفسه)
  const after = (n, m) => {
    const i = order.indexOf(n);
    for (let k = 1; k <= order.length; k++) { const s = order[(i + k) % order.length]; if (s === n || !isOut(s, m)) return s; }
    return n;
  };
  const no = (why, extra = {}) => ({ ok: false, why, turn, ...extra });

  function feed(m) {
    if (!m || typeof m.key !== "string" || !order.includes(m.by)) return no("seat");
    const id = entryId(m);
    if (ids.has(id)) return no("dup");
    if (filled >= total) return no("over");
    // الدور على من خرج من المباراة: هو لمن بعده (الجماعي)
    let t = turn;
    if (isOut(t, m)) t = after(t, m);

    if (m.key === POWER_KEY) {
      if (m.pw === "water") {
        if (m.by !== t) return no("turn", { want: t });
        if (map && (free[m.by] || !(fish[m.by] > 0))) return no("fish");
        fish[m.by] = Math.max(0, fish[m.by] - 1); free[m.by] = true;
      }
      // أدوات الوقت لا تغيّر اللوحة ولا الدور، وشراؤها ينتظر الشبكة (قد يصل بعد أن لعب صاحبها خطه)
      ids.add(id); turn = t;
      return { ok: true, kind: "power", turn };
    }
    if (m.key === SKIP_KEY) {
      // نقل الدور بلا خط: في الجماعي وحده — صاحب الدور عن نفسه (نفد وقته)، أو غيره عن مقعد خرج
      if (!multi) return no("skip");
      // w: المقعد الذي نُقل عنه الدور. لم يعد الدور له = سبقه غيره (نقله، أو لعب من يليه خطه): لا أثر له
      // (بلا w كان النقل المتأخر يُحسب نقلاً عن صاحبه، فيأخذ الدور ممن وصله)
      if (m.w !== turn) return no("stale");
      if (m.by !== turn && !isOut(turn, m)) return no("skip");
      ids.add(id); free[turn] = false; turn = after(turn, m);
      return { ok: true, kind: "skip", turn };
    }
    const boxes = lines.get(m.key);
    if (!boxes) return no("line");
    if (m.by !== t) return no("turn", { want: t });
    if (drawn.has(m.key)) return no("taken", { turn: t });
    ids.add(id); drawn.add(m.key);
    let done = 0;
    for (const b of boxes) {
      const n = (sides.get(b) || 0) + 1;
      sides.set(b, n);
      if (n < 4) continue;
      done++; filled++; scores[m.by]++;
      const el = map ? map[b] : null;
      if (el === "water") fish[m.by]++;
      else if (el === "gem") gems[m.by]++;
    }
    // الخط الإضافي (السمكة) يُستهلك بأي خط، ولو أكمل مربعاً — كما في اللوحة (boardRenderer.js)
    const again = done > 0 || free[m.by];
    free[m.by] = false;
    turn = again ? m.by : after(m.by, m);
    return { ok: true, kind: "line", turn, boxes: done };
  }

  return {
    feed,
    // رُفض نهائياً: لو سُلّم ثانية (المشاهد يقرأ السجل ثم يستمع له من أوله) لا يُقبل حين يصير الدور لصاحبه
    drop: (m) => { if (m && typeof m.key === "string") ids.add(entryId(m)); },
    turn: () => turn,
    over: () => filled >= total,
    state: () => ({ turn, filled, total, lines: drawn.size, scores: { ...scores }, fish: { ...fish }, gems: { ...gems } }),
  };
}

/** قيد مرفوض لا ذنب فيه (تكرار الكتابة نفسها، أو نقل دور انتقل أصلاً) */
export const isInnocent = (why) => why === "dup" || why === "stale";
