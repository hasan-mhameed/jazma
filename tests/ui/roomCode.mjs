// 3.3ج-6: رقم الغرفة 8 خانات — js/core/roomCode.js الحقيقي (التوليد، والتنظيف، والتحقق، والعرض) وربطه بالصفحة
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PROJECT } from './guard.mjs';

function checker(title) {
  const r = { title, pass: 0, fail: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } };
  return r;
}

export async function roomCodeUnit() {
  const r = checker('3.3ج-6: رقم الغرفة — 8 خانات من 31 رمزاً بلا المتشابهة، عشوائي من crypto بلا انحياز، ويُقبل كما يكتبه الناس');
  const M = await import(pathToFileURL(PROJECT + '/js/core/roomCode.js').href + '?t=' + Date.now());
  const { ROOM_CODE_CHARS: CH, ROOM_CODE_LEN, genRoomCode, normalizeRoomCode: N, isRoomCode, isJoinableRoomCode, formatRoomCode } = M;
  r.ok(CH.length === 31 && ROOM_CODE_LEN === 8 && new Set(CH).size === 31 && !/[01ILO]/.test(CH) && /^[2-9A-Z]+$/.test(CH),
    'الأبجدية 31 رمزاً فريدة: أرقام 2–9 وحروف كبيرة بلا 0/O و1/I/L');
  r.ok(Math.pow(CH.length, ROOM_CODE_LEN) > 8e11, 'الاحتمالات أكثر من 800 مليار (المسح الكامل سنوات)');
  // التوليد: 20 ألف رقم — الشكل، والتفرّد، والتوزيع (كل رمز قريب من 1/31 في كل خانة)
  const N0 = 20000, codes = Array.from({ length: N0 }, () => genRoomCode());
  r.ok(codes.every(isRoomCode), 'كل رقم مولَّد بالشكل الصحيح');
  r.ok(new Set(codes).size === N0, 'لا تكرار في 20 ألف رقم');
  const exp = N0 / 31; let worst = 0;
  for (let i = 0; i < ROOM_CODE_LEN; i++) {
    const cnt = {}; for (const c of codes) cnt[c[i]] = (cnt[c[i]] || 0) + 1;
    for (const ch of CH) worst = Math.max(worst, Math.abs((cnt[ch] || 0) - exp) / exp);
  }
  r.ok(worst < 0.2, `التوزيع منتظم في كل خانة (أسوأ انحراف ${(worst * 100).toFixed(1)}%)`);
  // بلا crypto (متصفح قديم): الاحتياط يعطي الشكل نفسه
  {
    const saved = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues() { throw new Error('no crypto'); } }, configurable: true, writable: true });
    let ok = false; try { ok = Array.from({ length: 200 }, () => genRoomCode()).every(isRoomCode); } finally {
      Object.defineProperty(globalThis, 'crypto', { value: saved, configurable: true, writable: true }); }
    r.ok(ok, 'بلا crypto: الاحتياط يعطي رقماً بالشكل الصحيح');
  }
  // البايت ≥ 248 يُرمى (لا انحياز للرموز الأولى): مولّد يعطي 255 أولاً ثم قيماً معروفة
  {
    const saved = globalThis.crypto; let call = 0;
    Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues(a) { for (let i = 0; i < a.length; i++) a[i] = call === 0 && i < 8 ? 250 + (i % 5) : i; call++; return a; } }, configurable: true, writable: true });
    let c = ''; try { c = genRoomCode(); } finally { Object.defineProperty(globalThis, 'crypto', { value: saved, configurable: true, writable: true }); }
    r.ok(c === CH.slice(8, 16), `البايتات 248–255 تُرمى ولا تُحسب بالباقي (${c})`);
  }
  // التنظيف: كما يكتبه الناس
  r.ok(N(' k7q4 - m3xp ') === 'K7Q4M3XP' && N('k7q4m3xp') === 'K7Q4M3XP' && N('K7Q4–M3XP') === 'K7Q4M3XP' && N('K7Q4_M3XP') === 'K7Q4M3XP'
    && N('K7Q4.M3XP') === 'K7Q4M3XP', 'حروف صغيرة، فراغات، شرطة عادية وطويلة، نقطة وخط سفلي — كلها تُقبل');
  r.ok(N('٢٣٤٥٦٧٨٩') === '23456789' && N('۲۳۴۵۶۷۸۹') === '23456789' && N('k٧q٤m٣xp') === 'K7Q4M3XP', 'الأرقام العربية الهندية والفارسية تُحوَّل');
  r.ok(N(null) === '' && N(undefined) === '' && N('') === '', 'فارغ يبقى فارغاً');
  // (مراجعة ج-6 M1) اللصق من محادثة: علامات اتجاه خفية، حروف عريضة، تطويل، ونص حول الرقم
  r.ok(N('\u200fK7Q4-M3XP\u200e') === 'K7Q4M3XP' && N('\u2067K7Q4\u2069M3XP') === 'K7Q4M3XP' && N('\u061cK7Q4\u200bM3XP\ufeff') === 'K7Q4M3XP'
    && N('\u202bK7Q4-M3XP\u202c') === 'K7Q4M3XP', 'علامات الاتجاه والمحارف الخفية تُمحى');
  r.ok(N('Ｋ７Ｑ４－Ｍ３ＸＰ') === 'K7Q4M3XP' && N('K7Q4ـM3XP') === 'K7Q4M3XP', 'الحروف العريضة والتطويل');
  r.ok(N('كود غرفتي K7Q4-M3XP تعال') === 'K7Q4M3XP' && N('Room: k7q4 m3xp!') === 'K7Q4M3XP' && N('الكود 482913') === '482913',
    'الرقم يُستخرج من نص ملصوق حوله (الجديد والقديم)');
  r.ok(!isJoinableRoomCode(N('K7Q4-M3XP و Z9Z9-Z9Z9')) && !isJoinableRoomCode(N('XK7Q4M3XP')) && !isJoinableRoomCode(N('K7Q4M3XPZ hi')),
    'رقمان في النص، أو رقم ملتصق بحروف — لا يُخمَّن أيّهما');
  // (مراجعة ج-6 الثانية) كلمة إنجليزية من رموز الكود قبل الرقم لا تلتصق بنصفه الأول
  r.ok(N('HERE K7Q4-M3XP') === 'K7Q4M3XP' && N('HERE K7Q4M3XP') === 'K7Q4M3XP' && N('كود غرفتي K7Q4 M3XP') === 'K7Q4M3XP'
    && !isJoinableRoomCode(N('GAME K7Q4 M3XP')) && !isJoinableRoomCode(N('HERE-K7Q4-M3XP')) && !isJoinableRoomCode(N('الكود 482913 و 123456')),
    'كلمة قبل الرقم لا تلتصق به، والنصفان المفصولان بفراغ يُقبلان إن لم يلتبسا، والتطابقات المتداخلة تُرفض');
  // التحقق
  r.ok(isRoomCode('K7Q4M3XP') && !isRoomCode('K7Q4-M3XP') && !isRoomCode('k7q4m3xp') && !isRoomCode('K7Q4M3X') && !isRoomCode('K7Q4M3XPZ'),
    'الشكل الجديد بالضبط: 8 رموز كبيرة بلا شرطة');
  r.ok(['O7Q4M3XP', '07Q4M3XP', 'I7Q4M3XP', '17Q4M3XP', 'L7Q4M3XP'].every(c => !isRoomCode(c)), 'المتشابهة (O 0 I 1 L) مرفوضة');
  r.ok(['K7Q4/M3X', 'K7Q4.M3X', 'K7Q4#M3X', 'K7Q4$M3X', 'K7Q4[M3X'].every(c => !isJoinableRoomCode(c)), 'رموز المسارات (/ . # $ [) مرفوضة قبل أي قراءة');
  r.ok(isJoinableRoomCode('K7Q4M3XP') && isJoinableRoomCode('123456') && !isJoinableRoomCode('12345') && !isJoinableRoomCode('1234567') && !isJoinableRoomCode(''),
    'للانضمام: الجديد، أو 6 أرقام (انتقالي)، ولا غير');
  // العرض
  r.ok(formatRoomCode('K7Q4M3XP') === 'K7Q4-M3XP' && formatRoomCode('123456') === '123456' && formatRoomCode(null) === '', 'العرض مقسوم: K7Q4-M3XP');
  r.ok(N(formatRoomCode('K7Q4M3XP')) === 'K7Q4M3XP', 'ما يُعرض ويُنسخ يرجع رقماً صحيحاً حين يُلصق');
  // الربط بالصفحة: الإنشاء من المولّد الجديد، وخانة الإدخال تتسع للمقسوم
  const fb = readFileSync(PROJECT + '/js/firebase.js', 'utf8');
  r.ok(/import \{ genRoomCode \}\s+from "\.\/core\/roomCode\.js/.test(fb) && /const genCode = genRoomCode;/.test(fb) && !/Math\.floor\(100000/.test(fb),
    'firebase.js ينشئ الغرف بالمولّد الجديد (لا 6 أرقام)');
  const html = readFileSync(PROJECT + '/index.html', 'utf8');
  const inp = (html.match(/<input id="room-code-input"[^>]*>/) || [''])[0];
  r.ok(/maxlength="(\d+)"/.test(inp) && Number(inp.match(/maxlength="(\d+)"/)[1]) >= 40 && /8 خانات/.test(inp), 'خانة الكود تتسع للمقسوم والفراغات، ونصها "8 خانات"');
  const og = readFileSync(PROJECT + '/js/ui/onlineGame.js', 'utf8');
  r.ok(/roomCodeInput\.maxLength = 40/.test(og) && /roomCodeInput\.dir = "ltr"/.test(og),
    '(مراجعة ج-6) الكود يضبط خانة الإدخال بنفسه (صفحة قديمة محفوظة بخانة 6 لا تقطع الرقم)');
  // 2ب (2.5): "شاهد بالكود" أُزيل — المشاهدة بالكود صارت من خانة الانضمام نفسها ("بدأت — تشاهدها؟")، فتنظيفها وتحقّقها واحد؛
  // والرجوع للمشاهدة بعد التحديث يتحقق من الرقم المخزّن
  r.ok((og.match(/normalizeRoomCode\(/g) || []).length >= 1 && (og.match(/isJoinableRoomCode\(/g) || []).length >= 2 && !/6 أرقام/.test(og)
    && /offerWatchStarted\(offer\.code\)/.test(og) && /const code = normalizeRoomCode\(roomCodeInput\.value\)/.test(og),
    'الانضمام (ومنه المشاهدة بالكود) ينظّف الرقم ويتحقق منه، والرجوع للمشاهدة يتحقق منه (لا "6 أرقام")');
  return r;
}

export const ROOMCODE_ALL = [roomCodeUnit];
