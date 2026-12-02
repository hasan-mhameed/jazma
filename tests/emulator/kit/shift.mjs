// 3.3هـ: نقل حالة سُجّلت بوقتٍ ما (now) إلى وقت الـEmulator الحقيقي — كل وقت (رقم بين 1e12 و4e12 مللي ثانية) يُزاح بالمقدار نفسه،
// وقيمة مكتوبة تساوي now بالضبط تصير {".sv":"timestamp"} (وقت الخادم — كما تكتبه اللعبة). القواعد لا تقارن إلا أوقاتاً نسبية
// (now - مدة، وقيمة = now)، فالإزاحة الموحّدة لا تغيّر الجواب — إلا ما يقع على حدّ الثانيتين (يُعلَّم مسبقاً: boundary).
export const isTime = (v) => typeof v === 'number' && v >= 1e12 && v <= 4e12;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

export function shiftData(v, delta) {
  if (isTime(v)) return v + delta;
  if (Array.isArray(v)) return v.map((x) => shiftData(x, delta));
  if (isObj(v)) { const o = {}; for (const k of Object.keys(v)) o[k] = shiftData(v[k], delta); return o; }
  return v;
}
// قيم الكتابة: ما يساوي now ← وقت الخادم، والباقي يُزاح
export function mapWriteValue(v, now, delta) {
  if (typeof v === 'number' && v === now) return { '.sv': 'timestamp' };
  if (Array.isArray(v)) return v.map((x) => mapWriteValue(x, now, delta));
  if (isObj(v)) {
    if (v['.sv'] !== undefined) return v;
    const o = {}; for (const k of Object.keys(v)) o[k] = mapWriteValue(v[k], now, delta); return o;
  }
  return shiftData(v, delta);
}
export const mapWrites = (writes, now, delta) => writes.map(([p, v]) => [p, mapWriteValue(v, now, delta)]);
export function mapQuery(q, delta) {
  if (!q) return null;
  const o = { ...q };
  for (const k of ['startAt', 'endAt', 'equalTo']) if (o[k] != null) o[k] = shiftData(o[k], delta);
  return o;
}
