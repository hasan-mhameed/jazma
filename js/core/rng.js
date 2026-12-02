// 📄 core/rng.js — أعداد عشوائية ببذرة: النتيجة نفسها على كل جهاز ومتصفح (تحدي اليوم واحد للجميع)
// (دفعة الثغرات 2026-12-02) مولّد تحدي اليوم القديم (LCG بالتاريخ رقماً YYYYMMDD) كان أول رقم فيه يكاد لا يتغيّر بين يوم
// والذي يليه — فحجم اللوحة تغيّر بالشهر لا باليوم. هنا: التاريخ يُخلط كله (hashStr) قبل المولّد.

// mulberry32: مولّد 32 بت سريع ومتوزّع جيداً (المستعمل أصلاً لأدوات لوحة التحدي — specialSquares.js)
export function mulberry32(a) {
  a = a >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// خلط نهائي (murmur3 fmix32): كل بت في المدخل يحرّك نصف بتات الناتج تقريباً
function fmix32(h) {
  h = h >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x85EBCA6B);
  h ^= h >>> 13; h = Math.imul(h, 0xC2B2AE35);
  h ^= h >>> 16;
  return h >>> 0;
}

// نص ← 32 بت (FNV-1a ثم خلط نهائي): يومان متتاليان ← بذرتان لا علاقة بينهما
export function hashStr(s) {
  let h = 0x811C9DC5;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193); }
  return fmix32(h);
}

// بذرة من بذرتين (بذرة اليوم + رقم الخطوة مثلاً)
export function mixSeed(a, b) {
  return fmix32((a >>> 0) ^ fmix32(((b >>> 0) + 0x9E3779B9) >>> 0));
}
