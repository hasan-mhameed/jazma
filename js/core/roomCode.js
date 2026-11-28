// 📄 core/roomCode.js — رقم الغرفة (3.3ج-6)
// كان 6 أرقام (900 ألف احتمال): برنامجٌ يسأل Firebase عن كل رقم يمرّ عليها كلها في دقائق فيجد الغرف الخاصة التي تنتظر
// ويسبق الصديق إليها (مراجعة ج-5ج). الآن 8 خانات من 31 رمزاً — حروف كبيرة وأرقام بلا المتشابهة (0/O و1/I/L):
// 31⁸ ≈ 850 مليار احتمال، فالمسح الكامل سنوات لا دقائق. يُعرض مقسوماً (K7Q4-M3XP)، ويُقبل بأي حالة حروف، بالشرطة أو
// بدونها، وبالأرقام العربية الهندية (٢٣٤…) — لوحة المفاتيح العربية.

export const ROOM_CODE_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";   // 31 رمزاً
export const ROOM_CODE_LEN = 8;
const CODE_RE = new RegExp(`^[${ROOM_CODE_CHARS}]{${ROOM_CODE_LEN}}$`);

// رقم جديد عشوائي من crypto (لا Math.random — لا يُتوقَّع التالي من السابق). البايت ≥ 248 يُرمى (248 = 31×8) فلا انحياز
export function genRoomCode() {
  let out = "";
  try {
    const buf = new Uint8Array(16);
    while (out.length < ROOM_CODE_LEN) {
      crypto.getRandomValues(buf);
      for (const b of buf) if (b < 248 && out.length < ROOM_CODE_LEN) out += ROOM_CODE_CHARS[b % 31];
    }
  } catch {
    out = "";
    while (out.length < ROOM_CODE_LEN) out += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
  }
  return out;
}

// ما كتبه اللاعب أو لصقه ← الرقم. اللاعب بلوحة عربية سيلصق الرقم غالباً (حروفه إنجليزية)، والنص الملصوق من المحادثات يحمل
// أحياناً علامات اتجاه خفية أو حروفاً عريضة (Ｋ７) أو نصاً حوله ("كود غرفتي K7Q4-M3XP") — مراجعة ج-6 M1:
//  • NFKC (العريضة إلى عادية)، ثم الأرقام العربية الهندية والفارسية إلى لاتينية، ومحو المحارف الخفية (علامات الاتجاه،
//    المسافة الصفرية، BOM) والتطويل (ـ)، وحروف كبيرة؛
//  • ثم بلا فراغات ولا شرطات ولا نقاط — فإن لم يصر رقماً صالحاً وفي النص رقمٌ واحد بالضبط (مقسوم أو لا) يُؤخذ هو.
const SEP_RE = /[\s\-_.·\u2010-\u2015\u2212]/g;
// بلا lookbehind (Safari قبل 16.4 يرفضه فتسقط الوحدة كلها): الحدّ قبل الرقم بداية النص أو محرف ليس حرفاً/رقماً لاتينياً.
// أولاً رقم متصل أو بشرطة/نقطة (K7Q4-M3XP، K7Q4M3XP) — فلا تلتصق كلمة إنجليزية قبله بنصفه الأول ("HERE K7Q4-M3XP")
const FIND_JOINED = new RegExp(`(^|[^A-Z0-9])([${ROOM_CODE_CHARS}]{4})[\\-_.·\\u2010-\\u2015\\u2212]?([${ROOM_CODE_CHARS}]{4})(?=$|[^A-Z0-9])`, "g");
const FIND_OLD = /(^|[^0-9])([0-9]{6})(?=$|[^0-9])/g;
const HALF_RE = new RegExp(`^[${ROOM_CODE_CHARS}]{4}$`);
// كل التطابقات ولو تداخلت ("HERE-K7Q4-M3XP" فيه HERE-K7Q4 وK7Q4-M3XP — فيُرفض بدل أن يُؤخذ الأول خطأً)
function overlapping(re, t) {
  const out = new Set(); re.lastIndex = 0; let m;
  while ((m = re.exec(t))) { out.add(m[2] + (m[3] || "")); re.lastIndex = m.index + 1; }
  return [...out];
}
function cleanText(input) {
  let t = String(input ?? "");
  try { t = t.normalize("NFKC"); } catch {}
  return t
    .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x6F0))
    .replace(/[\p{Cf}\u0640]/gu, "")
    .toUpperCase();
}
export function normalizeRoomCode(input) {
  const t = cleanText(input);
  const flat = t.replace(SEP_RE, "");
  if (!flat || isJoinableRoomCode(flat)) return flat;
  const joined = overlapping(FIND_JOINED, t);
  if (joined.length === 1) return joined[0];
  if (joined.length > 1) return flat;                      // رقمان في النص: لا نخمّن
  // ثم نصفان مفصولان بفراغ ("K7Q4 M3XP"): كل زوج متجاور من كلمتين بأربع خانات — ويُرفض إن تعدّد ("GAME K7Q4 M3XP")
  const words = t.split(/[^A-Z0-9]+/).filter(Boolean);
  const pairs = [];
  for (let i = 0; i + 1 < words.length; i++) if (HALF_RE.test(words[i]) && HALF_RE.test(words[i + 1])) pairs.push(words[i] + words[i + 1]);
  if (pairs.length === 1) return pairs[0];
  if (pairs.length > 1) return flat;
  const old = overlapping(FIND_OLD, t);
  if (old.length === 1) return old[0];
  return flat;
}

// رقم بالشكل الجديد
export const isRoomCode = (code) => CODE_RE.test(String(code ?? ""));
// رقم يُقبل للانضمام والمشاهدة: الجديد، أو 6 أرقام (غرف أنشأتها صفحات v37.4 قبل تحديثها — انتقالي)
export const isJoinableRoomCode = (code) => isRoomCode(code) || /^\d{6}$/.test(String(code ?? ""));
// للعرض: K7Q4-M3XP (والقديم كما هو)
export function formatRoomCode(code) {
  const c = String(code ?? "");
  return isRoomCode(c) ? c.slice(0, 4) + "-" + c.slice(4) : c;
}
