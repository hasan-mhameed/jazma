// 📄 gameEnd.js — v35.7 (النتيجة من مصدر واحد + كل النهايات تمرّ من هنا)
// النهايات: اكتمال اللوحة، نفاد بنك الوقت، انسحاب/انقطاع الخصوم (نافذة النتيجة + التسجيل)،
// والانسحاب بالزر (تسجيل الخسارة فقط — recordForfeit)، والخروج من مباراة جماعية جارية
// (نفاد الوقت أو الانقطاع بلا عودة — recordElimination، v35.7).
import { audioManager } from "../audio/audioManager.js?v=1798586826";
import { updateAIStats, updateLocalStats, updateOnlineStats,
         updateMultiStats, currentUser, getAllStats } from "../auth.js?v=1798586826";
import { saveMatch } from "../history.js?v=1798586826";
import { checkAchievements, updateStreak, getTotalMatches } from "../achievements.js?v=1798586826";
import { showNewAchievements } from "./achievementsUI.js?v=1798586826";
import { calcXP, addXP } from "../xp.js?v=1798586826";
import { showXPGain } from "./xpUI.js?v=1798586826";
import { takeDailyToken, finishDailyChallenge } from "./dailyChallengeUI.js?v=1798586826";
import { commitMatchCoins, getMatchCoins } from "../core/wallet.js?v=1798586826";
import { computeMatchResult, multiHistoryResult, getMyNum, OUT_LABELS, playedFraction } from "../core/matchResult.js?v=1798586826";
import { state } from "../core/state.js?v=1798586826";
import { esc } from "./safeText.js?v=1798586826";
import { localStatsKey, isSafeKey } from "../core/statsKey.js?v=1798586826";

export let _matchStartTime = Date.now();
// مرة واحدة لكل مباراة: نهايتان متزامنتان (مثلاً آخر حركة + خروج خصم) لا تسجّلان مرتين
// ولا تضيفان عملات المباراة مرتين. يُصفَّر مع بدء كل مباراة (resetMatchTimer).
// الوعد نفسه يُحفظ: النهاية الثانية تنتظر نتيجة الأولى (فيبقى مربع "إحصائياتك" ظاهراً).
let _recordPromise = null;
let _coinsPromise = null;
let _forfeited = false;
// رقم المباراة الجارية: نافذة نتيجة مباراة سابقة (تسجيلها يأخذ رحلات شبكة) لا تُعرض فوق
// مباراة جديدة بدأت خلالها (مراجعة v35.6)
let _matchSeq = 0;
export function resetMatchTimer() {
  _matchStartTime = Date.now();
  _recordPromise = null; _coinsPromise = null; _forfeited = false;
  _matchSeq++;
}

// 3.7: كم لُعب من لوحة المباراة الآن (0 إلى 1). نهاية قبل اكتمال اللوحة تعطي خبرتها بهذه النسبة. تُؤخذ لحظة النهاية:
// نهايتان تعرضان النافذة بعد 800ms، ومن يخرج خلالها يصفّر خطوط اللوحة (مراجعة التصميم م1)
export function playedNow(cfg) {
  return playedFraction(state.lines ? state.lines.size : 0, cfg && cfg.rows, cfg && cfg.cols);
}

// مساعد يحسب من history 1v1
function fromHistory(h) {
  if (!h || typeof h !== 'object') return { w: 0, l: 0, d: 0 };
  const vals = Object.values(h);
  return {
    w: vals.filter(v => v.r === 'w').length,
    l: vals.filter(v => v.r === 'l').length,
    d: vals.filter(v => v.r === 'd').length,
  };
}

// ── تسجيل نتيجتي: إحصائيات، سجل المباريات، السلسلة، الإنجازات، الخبرة ──
// لصاحب الجهاز فقط (المشاهد بلا مقعد ليس طرفاً)، ومرة واحدة لكل مباراة.
// يرجع وعداً بـ{ headToHead: بيانات مربع "إحصائياتك" أو null، xp: { gained, played } أو null }، أو null (لا تسجيل).
function recordMyResult(cfg, R, scores, opts = {}) {
  if (!currentUser || R.me == null) return Promise.resolve(null);
  if (!_recordPromise) {
    // ما يتغيّر مع بدء مباراة جديدة يُلتقط الآن (التسجيل يمرّ بعدة رحلات شبكة)
    const startedAt = _matchStartTime;
    const daily = takeDailyToken();   // 3.3ج-5أ: يؤخذ الآن (رمز التحدي) — مباراة جديدة أثناء التسجيل لا تُسقطه
    _recordPromise = doRecord(cfg, R, scores, { ...opts, startedAt, daily })
      .catch(e => { console.error("recordMyResult", e); return null; });
  }
  return _recordPromise;
}

// 3.6ب (مراجعة H1): صفحة فقدت الحساب (مباراتها نُقلت لصفحة أو جهاز آخر) لا تسجّل ولا تعرض — الصفحة الفعّالة تفعل.
// (صفحة استيقظت بعد النقل قد تصلها النهاية قبل تغيّر الجلسة: stillMine ينتظر حتى يستقرّ اتصالها)
// (مباراة غير أونلاين: لا انتظار إطلاقاً — رمز تحدي اليوم والعملات يُؤخذان في اللحظة نفسها كما كانا)
const asksStillMine = (cfg) => !!(cfg && cfg.aiMode === 'online' && typeof cfg._stillMine === 'function');
const stillMine = (cfg) => Promise.resolve(cfg._stillMine()).catch(() => true);

async function doRecord(cfg, R, scores, { silent = false, startedAt, daily, played = 1 }) {
  if (asksStillMine(cfg) && !(await stillMine(cfg))) return null;
  const myResult = R.myResult;   // 'win' | 'loss' | 'draw' — لمقعدي أنا
  let headToHead = null;          // { myW, myL, myD, label } أو { isMulti, rank, ... }
  // 3.6ب (1.18): الخسارة المؤقتة التي كُتبت عند البدء — النتيجة تُكتب في مفتاحها نفسه (ضد الخصم نفسه، أو مركز الجماعي)،
  // ثم يُمحى المؤشر (وإن كُتبت في غيره تُمحى المؤقتة: لا خسارة زائدة)
  const prov = cfg.aiMode === 'online' && cfg._prov && typeof cfg._prov === 'object' ? cfg._prov : null;
  const afterRecord = prov && typeof cfg._afterRecord === 'function' ? cfg._afterRecord : null;
  let usedKey = null;

  // اسم خصمي في مباراة الاثنين أونلاين (ثنائي، أو غرفة جماعية بقي فيها اثنان)
  const oppNum  = R.opponent ? R.opponent.num : null;
  // v36.0: الاسم من الغرفة (يكتبه الخصم) — يُحفظ نصاً دائماً في السجل والإحصائيات
  const oppName = (oppNum != null && String(cfg.onlinePlayerNames?.[oppNum] ?? "").trim()) || "الخصم";

  // v36.1 (1.12): فشل الإحصائيات (مفتاح، شبكة، صلاحيات) لا يُسقط ما بعدها — كان أي خطأ هنا يلغي بصمت حفظ المباراة في
  // السجل والسلسلة والإنجازات والخبرة (اسم لاعب 2 فيه نقطة = مباراة لا تُحسب أبداً). مربع "أنت vs" يُخفى وحده.
  try {
    if (R.category === 'multi') {
      // ── متعدد اللاعبين (3 فأكثر لعبوا فعلاً): مركزي أنا ونقاطي ──
      const k = prov && prov.k === 'm' ? prov.h : null;
      await updateMultiStats(R.myRank, R.count, R.myScore, k);
      usedKey = k;

      // نجلب الإحصائيات الفردية لعرضها
      const stats   = await getAllStats(currentUser.uid);
      const history = stats.multi?.history || {};
      const records = Object.values(history);
      const total   = records.length;
      const wins    = records.filter(r => r.rank === 1).length;
      const avgScore = total > 0
        ? (records.reduce((s, r) => s + (r.score || 0), 0) / total).toFixed(1)
        : 0;
      headToHead = {
        isMulti: true,
        total, wins, avgScore,
        myRank:  R.myRank,
        players: R.count,
        label: `${R.count} لاعبين`,
      };

    } else if (R.category === 'ai') {
      await updateAIStats(myResult);
      const stats   = await getAllStats(currentUser.uid);
      const { w, l, d } = fromHistory(stats.ai?.history);
      headToHead = { myW: w, myL: l, myD: d, label: "أنت vs الكمبيوتر" };

    } else if (R.category === 'online') {
      // واحد ضد واحد: الخصم الحقيقي (من قائمة لاعبي المباراة في الغرفة الجماعية)
      // لا cfg.onlineOpponentUid وحده — قد يكون متبقّياً من مباراة ثنائية سابقة
      const opponentUid = R.opponent ? R.opponent.uid : null;
      const k = prov && prov.k === 'o' && prov.o === opponentUid && isSafeKey(opponentUid) ? prov.h : null;
      await updateOnlineStats(myResult, opponentUid, oppName, k);
      usedKey = k;
      if (opponentUid && !isSafeKey(opponentUid)) {
        headToHead = null;   // v36.1: معرّف لا يصلح مفتاحاً لم يُحفظ له شيء — لا مربع 0–0 مضلِّل
      } else {
        const stats = await getAllStats(currentUser.uid);
        const { w, l, d } = fromHistory(opponentUid ? stats.online?.[opponentUid]?.history : null);
        headToHead = { myW: w, myL: l, myD: d, label: `أنت vs ${oppName}` };
      }

    } else {
      const p2 = cfg.localPlayerNames?.[2] || '';
      await updateLocalStats(myResult, p2);
      const stats = await getAllStats(currentUser.uid);
      const { w, l, d } = fromHistory(stats.local?.[localStatsKey(p2)]?.history);   // المفتاح نفسه الذي كُتب (v36.1)
      headToHead = { myW: w, myL: l, myD: d, label: p2 ? `أنت vs ${p2}` : "محلي" };
    }
  } catch (e) {
    console.warn("recordMyResult: stats", e);
    headToHead = null;   // (usedKey يبقى إن كُتبت النتيجة قبل الخطأ — مفتاحها لا يُمحى)
  }
  if (afterRecord) { try { afterRecord(usedKey); } catch {} }

  window._refreshStats?.();

  // ── حفظ المباراة في التاريخ ─────────────────────────────────
  const duration = Math.floor((Date.now() - startedAt) / 1000);
  const grid     = `${cfg.rows}x${cfg.cols}`;

  // 3.3ج-4: القواعد تفرض شكل المدخل وحدوده — رفضٌ هنا (إعداد غرفة غريب مثلاً) لا يُسقط الإنجازات والخبرة بعده
  try {
    if (R.category === 'multi') {
      await saveMatch({
        mode:    'multi',
        result:  multiHistoryResult(R),   // الأول فوز، الأخير خسارة، الوسط تعادل
        myScore: R.myScore,
        oppScore: 0,
        vs:      '',
        grid, duration,
      });
    } else if (R.category === 'ai') {
      await saveMatch({
        mode: 'ai', result: myResult,
        myScore: R.myScore, oppScore: R.bestOppScore,
        vs: 'الكمبيوتر', grid, duration,
      });
    } else if (R.category === 'online') {
      await saveMatch({
        mode: 'online', result: myResult,
        myScore: R.myScore, oppScore: R.opponent ? R.opponent.score : 0,
        vs: oppName, grid, duration,
      });
    } else {
      const p2 = cfg.localPlayerNames?.[2] || '';
      await saveMatch({
        mode: 'local', result: myResult,
        myScore: R.myScore, oppScore: R.bestOppScore,
        vs: p2, grid, duration,
      });
    }
  } catch (e) {
    console.warn("recordMyResult: history", e);
  }

  // ── التحقق من الإنجازات ──────────────────────────────────
  const mainResult = myResult;
  const mode = cfg.aiMode === 'online' ? 'online' : R.category;   // 'ai' | 'local' | 'multi'
  // v36.1: فشلٌ هنا (قراءة السلسلة أو السجل أو الإحصائيات) لا يُسقط الخبرة بعده — كالإحصائيات أعلاه
  let newAchievements = [];
  try {
    const [streak, totalMatches, allStats] = await Promise.all([
      updateStreak(mainResult),       // يحدث السلسلة ويرجع القيمة الجديدة
      getTotalMatches(currentUser.uid),
      getAllStats(currentUser.uid),
    ]);

    const matchData = {
      mode,
      result:        mainResult,
      myScore:       R.myScore,
      oppScore:      R.bestOppScore,   // أعلى نقاط بين خصومي (لإنجاز "فوز بفارق")
      aiDifficulty:  cfg.aiDifficulty || 'easy',
      currentStreak: streak,
    };

    newAchievements = await checkAchievements(matchData, allStats, totalMatches);
    if (newAchievements.length > 0 && !silent) {
      setTimeout(() => showNewAchievements(newAchievements), 1500);
    }
  } catch (e) {
    console.warn("recordMyResult: achievements", e);
  }

  // ── XP ────────────────────────────────────────────────────
  // 3.3ج-4 (مراجعة): الخبرة معاملة — انقطاعٌ أثناءها يلغيها برفض (الحزمة لا تعيد معاملة أُرسلت) — فلا يُسقط مربع
  // "أنت vs" ونافذة النهاية (قد تكون حُسبت أو لا؛ لا إعادة: قد تُحسب مرتين)
  let xp = null;   // لسطر الخبرة في النافذة
  if (daily) {
    // التحدي اليومي يتولى الـ XP بنفسه
    try {
      const d = await finishDailyChallenge(
        mainResult,
        scores[1] || 0,
        scores[2] || 0,
        daily
      );
      if (d) xp = { gained: d.gained, played: 1, daily: d };
    } catch (e) { console.warn("recordMyResult: daily", e); }
  } else {
    const xpData = {
      mode,
      result:       mainResult,
      aiDifficulty: cfg.aiDifficulty || 'easy',
      gridSize:     cfg.rows,
      rank:         R.category === 'multi' ? R.myRank : 1,
      players:      R.count,
      // 3.7: الجماعي — الأخير 0 (كما يعدّه سجل المباريات)، ومن خرج منها 0؛ وما انتهت قبل اكتمال لوحتها فبقدر ما لُعب منها
      last:         R.category === 'multi' && multiHistoryResult(R) === 'loss',
      exited:       !!R.exited[R.me],
      played,
    };
    let xpResult = null;
    const earned = calcXP(xpData);
    try { xpResult = await addXP(earned); } catch (e) { console.warn("recordMyResult: xp", e); }
    if (earned <= 0 || xpResult) xp = { gained: earned > 0 ? xpResult.gained : 0, played };
    if (xpResult && !silent) {
      const delay = newAchievements.length > 0 ? 2500 : 800;
      setTimeout(() => showXPGain(xpResult), delay);
    }
  }
  return { headToHead, xp };
}

// لقطة من الإعدادات: المغادرة تصفّرها بعد لحظات، والتسجيل يمرّ بعدة رحلات شبكة
function snapshotCfg(cfg) {
  return {
    ...cfg,
    onlinePlayerNames: { ...(cfg.onlinePlayerNames || {}) },
    localPlayerNames:  cfg.localPlayerNames ? { ...cfg.localPlayerNames } : cfg.localPlayerNames,
    multiPlayers:      cfg.multiPlayers ? JSON.parse(JSON.stringify(cfg.multiPlayers)) : null,
  };
}

// ── 🚪 الانسحاب بالزر أثناء مباراة جارية = خسارة مسجّلة (قرار "المنسحب يخسر") ──
// بلا نافذة نتيجة (اللاعب يغادر)، وبلا عملات المباراة (الانسحاب يخسرها).
// تؤخذ لقطة فورية: المغادرة تصفّر الإعدادات والنقاط بعد لحظات.
export async function recordForfeit(cfg, scores) {
  const me = getMyNum(cfg);
  if (me == null || !currentUser) return;
  const snap = snapshotCfg(cfg);
  const sc = { ...(scores || {}) };
  const R  = computeMatchResult(snap, sc, { exitInfo: { [me]: "انسحب" } });
  _forfeited = true;   // عملات المباراة لا تُضاف للمنسحب
  await recordMyResult(snap, R, sc, { silent: true });   // (صفحة فقدت الحساب: doRecord لا يسجّل)
}

// ── 🚪 خرجتُ من مباراة جماعية ما زالت جارية للباقين (v35.7) ──
// reason: "time" (نفد وقتي) | "dropped" (انقطعت ولم أعد خلال المهلة) — كما في الغرفة (outReason).
// النتيجة تُسجَّل لحظة الخروج لا في نهاية المباراة: إغلاق الصفحة بعدها لا يُسقط الخسارة،
// والمركز يثبت بترتيب الخروج. العملات حسب السبب:
//   نفاد الوقت قاعدة لعب عادية → عملات المباراة محفوظة (تُثبَّت الآن، كالثنائي)؛
//   إلا من وقف بلا لعب حتى نفد وقته (idle — 3.7): كالانسحاب → بلا عملات المباراة؛
//   الانقطاع بلا عودة خلال المهلة يُعامَل كالانسحاب → بلا عملات المباراة
//   (المهلة هي فرصة العودة؛ وإلا صار قطع الشبكة أربح من الانسحاب لمن يخسر).
// النهاية اللاحقة (آخر الباقين أو اكتمال اللوحة) تعرض النتيجة النهائية بلا تسجيل ثانٍ.
// cfg يحمل عادةً قائمة اللاعبين التي فيها خروجي (active:false + outAt، كما أكّدها الخادم).
// pending: خروجي لم يصل من الخادم بعد (نفد وقتي وأغادر قبل تأكيده) — يُعدّ خروج "الآن".
// silent: التسجيل لحظة المغادرة بزر الخروج — بلا إشعارات خبرة وإنجازات فوق القائمة (كالانسحاب)
export function recordElimination(cfg, scores, reason, { pending = false, silent = false, idle = false } = {}) {
  const snap = snapshotCfg(cfg);
  const sc = { ...(scores || {}) };
  const me = getMyNum(snap);
  if (me == null) return null;
  const R  = computeMatchResult(snap, sc, pending ? { exitInfo: { [me]: OUT_LABELS[reason] || "انسحب" } } : {});
  if (R.me == null) return null;
  // (سبب غير معروف — أخرجني جهاز بنسخة أقدم لا تكتب السبب: لا نعاقب بلا دليل)
  // lost: عملات جواهر المباراة التي ضاعت (تُعرض بالرقم على البطاقة — شفافية كالألعاب العالمية)
  let lost = 0;
  if (reason === "dropped" || reason === "left" || (reason === "time" && idle)) { lost = _coinsPromise ? 0 : (getMatchCoins() || 0); _forfeited = true; }
  const coins = commitCoinsOnce(snap);
  const recorded = recordMyResult(snap, R, sc, { silent });
  return { R, coins, recorded, lost };
}

// 💎 عملات المباراة: تُضاف مرة واحدة لكل مباراة (والمنسحب لا يأخذها)
function commitCoinsOnce(cfg = null) {
  if (_forfeited) return Promise.resolve({ earned: 0, total: null });
  if (!_coinsPromise) {
    _coinsPromise = (asksStillMine(cfg) ? stillMine(cfg).then(ok => (ok ? commitMatchCoins() : { earned: 0, total: null })) : commitMatchCoins())
      .catch(() => ({ earned: 0, total: null }));
  }
  return _coinsPromise;
}

// نصّ سطر الخبرة، أو null (خاسر بلا خبرة، ومباراة محلية كاملة: لا سطر)
function xpRowText({ gained: g, daily }, result, played) {
  if (daily) {   // تحدي اليوم: من أين جاء الرقم (قرارك 2026-12-28)
    const what = result === "win" ? "للفوز" : result === "draw" ? "للتعادل" : null;
    return what && daily.base > 0 ? `⭐ +${g} خبرة (${daily.base} ${what} + ${daily.bonus} للتحدي)` : `⭐ +${g} خبرة (لإكمال تحدي اليوم)`;
  }
  const pct = Math.round(played * 100);
  if (g > 0) return played < 1 ? `⭐ +${g} خبرة (لُعب ${pct}% من اللوحة)` : `⭐ +${g} خبرة`;
  if (played < 1 && (result === "win" || result === "draw"))
    return played > 0 ? `⭐ بلا خبرة — لُعب ${pct}% من اللوحة فقط` : "⭐ بلا خبرة — انتهت قبل أن تُلعب";
  return null;
}

// سطر ملاحظة تحت الترتيب في نافذة النتيجة (خبرة ناقصة، عملات ضاعت أو رُبحت) — note-row: بلا ميدالية (css: كانت 🥉 تظهر
// على السطر الثالث أياً كان)، وألوان داكنة لأن خلفية الصندوق بيضاء
function addNoteRow(box, cls, color, bg, border, text) {
  const row = document.createElement("div");
  row.className = `note-row ${cls}`;
  row.style.cssText = `margin-top:12px;padding:10px;border-radius:10px;background:${bg};border:1px solid ${border};color:${color};font-weight:700;font-size:0.98rem;text-align:center;`;
  row.textContent = text;
  box.appendChild(row);
}

// opts.title: عنوان النافذة لنهايات الخروج ("🏆 فزت! انسحب فلان") بدل "فلان فاز"
// opts.displayIf: شرط العرض بعد التسجيل (لو غادر اللاعب قبل ظهور النافذة: تسجيل وعملات بلا عرض)
// opts.played: كم لُعب من اللوحة لحظة النهاية (playedNow) — لنهاية إجبارية يتأخر عرضها؛ غيابها: يُحسب الآن
// opts.loseCoins: "dropped" (انقطعت ولم أعد — قاعدة 2026-09-26، كانت مطبّقة في الجماعي وحده) | "idle" (وقفت بلا لعب حتى
//   نفد وقتي — 3.7): عملات جواهر المباراة تضيع كالانسحاب، والنافذة تقول كم ضاع ولماذا
// v39.1: نصّ زر نافذة النتيجة الأصلي (من الصفحة، قبل أي تغيير)
const PLAY_AGAIN_DEFAULT = (typeof document !== "undefined" && document.getElementById("play-again")?.textContent) || "Play Again";
export async function endGame(cfg, scores, forced = false, loserPlayer = null, exitInfo = null, opts = {}) {
  const totalSquares = (cfg.rows - 1) * (cfg.cols - 1);
  const filled = Object.values(scores).reduce((a, b) => (+a||0) + (+b||0), 0);
  // النهاية الطبيعية تتطلب اكتمال اللوحة؛ الإجبارية (نفاد بنك الوقت/خروج الخصوم) تتخطّاه
  if (!forced && filled < totalSquares) return;
  // 3.7: قبل أي انتظار (مغادرة سريعة تصفّر اللوحة والعملات). اللوحة المكتملة = 1 دائماً، لا من عدّ الخطوط
  const played = !forced ? 1 : typeof opts?.played === "number" ? opts.played : playedNow(cfg);
  const loseCoins = opts?.loseCoins || null;
  const lostCoins = loseCoins && !_coinsPromise ? (getMatchCoins() || 0) : 0;
  if (loseCoins && !_coinsPromise) _forfeited = true;   // الآن لا بعد الانتظار: مباراة جديدة تصفّره (resetMatchTimer)
  // 3.6ب (مراجعة H1): صفحة فقدت الحساب لا تعرض نهاية مباراة نُقلت منها ولا تسجّلها
  if (asksStillMine(cfg) && !(await stillMine(cfg))) return;

  // v35.7 (مراجعة): النهاية الطبيعية في الجماعي أونلاين تُحسب بعد لحظة لا فوراً — عند العودة من
  // انقطاع يسلّم Firebase ما فات دفعةً واحدة: الحركات أولاً (فتكتمل اللوحة هنا) ثم قائمة اللاعبين
  // (وفيها خروجي أثناء غيابي). الحساب الفوري كان يعدّني ما زلت في المباراة فيسجّل لي فوزاً وأنا خارجها.
  // (cfg هنا هو الإعدادات الحيّة نفسها: تُحدَّث قائمتها قبل أن نكمل)
  if (!forced && cfg.aiMode === "online" && cfg.multiPlayers) {
    await new Promise(res => setTimeout(res, 0));
  }

  // النتيجة من مصدر واحد (core/matchResult.js):
  // - من لعب فعلاً فقط: المقعد الفارغ (غادر صاحبه قبل البدء) لا يظهر كلاعب برصيد 0
  // - "أنا" = مقعدي الحقيقي أونلاين (لا المقعد 1)، والمشاهد لا يُسجَّل له شيء
  // - الخارجون (نفد وقته/انسحب/انقطع) بالأسفل وخارج حساب الفوز، والمتعادلون يتشاركون المركز
  const R = computeMatchResult(cfg, scores, { exitInfo, loserPlayer });
  const { ranking, isDraw, winnerNum } = R;

  function playerName(num) {
    if (cfg.aiMode === "online" && cfg.onlinePlayerNames)
      return cfg.onlinePlayerNames[num] || `لاعب ${num}`;
    if (cfg.aiMode === "ai") return num === 1 ? "أنت" : "الكمبيوتر";
    if (cfg.localPlayerNames?.[num]) return cfg.localPlayerNames[num];
    return `لاعب ${num}`;
  }

  // ── رسالة الفائز ─────────────────────────────────────────────
  let message;
  if (opts && opts.title) {
    message = opts.title;
  } else if (isDraw) {
    message = "🤝 تعادل!";
  } else {
    message = cfg.aiMode === "ai" && winnerNum === 1
      ? "🎉 أنت الفائز!"
      : cfg.aiMode === "ai" && winnerNum === 2
      ? "🤖 الكمبيوتر فاز!"
      : `🎉 ${playerName(winnerNum)} فاز!`;
  }

  // ── العملات والإحصائيات (مرة واحدة لكل مباراة) ────────────────
  // العملات تُثبَّت فوراً قبل أي انتظار: لو بدأت مباراة جديدة أثناء التسجيل (رحلات شبكة)
  // تُصفَّر عملات المباراة وحارسها، فتضيع عملات هذه وتلتقط تلك التثبيت (مراجعة v35.6)
  const seq   = _matchSeq;
  const coins = commitCoinsOnce(cfg);
  const rec = await recordMyResult(cfg, R, scores, { played });
  const headToHead = rec ? rec.headToHead : null;

  // بدأت مباراة جديدة أثناء التسجيل: لا نعرض نتيجة القديمة فوقها
  if (seq !== _matchSeq) return;
  // غادر اللاعب قبل ظهور النافذة (نهايات الخروج): سُجّلت النتيجة وأُضيفت العملات، بلا عرض
  if (opts && typeof opts.displayIf === 'function' && !opts.displayIf()) return;

  // ── عرض شاشة النتيجة ─────────────────────────────────────────
  const winnerScreen  = document.getElementById("winner-screen");
  const winnerMessage = document.getElementById("winner-message");
  const winnerDetails = document.getElementById("winner-details");
  const headToHeadEl  = document.getElementById("head-to-head");

  if (!winnerScreen || !winnerMessage) return;

  winnerMessage.textContent = message;

  // ترتيب اللاعبين — من لعب فعلاً فقط، والمتعادلون يتشاركون المركز (1، 1، 3)
  if (winnerDetails) {
    winnerDetails.textContent = "";
    ranking.forEach(p => {
      const color = cfg.colors[p.player - 1] || "#999";
      const row   = document.createElement("div");
      const isExited = p.exited;
      row.style.color        = color;
      row.style.padding      = "6px 0";
      row.style.fontSize     = "1.05rem";
      row.style.borderBottom = "1px solid rgba(255,255,255,0.08)";
      row.style.opacity      = isExited ? "0.6" : "1";
      // شارة توضّح خروج اللاعب (نفد وقته/انسحب/انقطع) — النقاط تبقى ظاهرة لكن مؤطّرة
      const badge = isExited
        ? ` <span class="exit-badge">${esc(isExited)}</span>`   // 3.3د: التنسيق في css/style.css (CSP تمنع style="…")
        : "";
      // v36.0 (1.10): أسماء لاعبي الأونلاين يكتبها أصحابها — نص لا شيفرة
      row.innerHTML = `${esc(p.rank)}. ${esc(playerName(p.player))}: ${esc(p.score)} نقطة${badge}`;
      winnerDetails.appendChild(row);
    });

    // ⭐ v41.1 (قرارك 2026-12-27): خبرتي سطر ثابت لكل من كسبها (الفائز والمتعادل والثاني والثالث في الجماعي)، وسبب نقصها
    const xpText = rec && rec.xp ? xpRowText(rec.xp, R.myResult, played) : null;
    if (xpText) addNoteRow(winnerDetails, "xp-row", "#6d28d9", "rgba(167,139,250,0.12)", "rgba(167,139,250,0.3)", xpText);
    // 💎 3.7: عملات ضاعت (انقطعت ولم تعد، أو وقفت بلا لعب)
    if (lostCoins > 0 && R.me != null) {
      addNoteRow(winnerDetails, "lost-row", "#b91c1c", "rgba(248,113,113,0.12)", "rgba(248,113,113,0.3)",
        `💎 ضاعت ${lostCoins} عملة من جواهر هذه المباراة — ` + (loseCoins === "idle"
          ? "الوقوف بلا لعب حتى نفاد الوقت يُحسب انسحاباً" : "الانقطاع بلا عودة يُحسب انسحاباً"));
    }

    // 💎 العملات المكتسبة (أُضيفت مرة واحدة — سطرها يُعاد رسمه لو أُعيد عرض النافذة)
    coins.then(({ earned, total }) => {
      if (earned > 0) {
        addNoteRow(winnerDetails, "coin-row", "#b45309", "rgba(251,191,36,0.15)", "rgba(245,158,11,0.45)", `💎 ربحت ${earned} عملة!`);
      }
      // تحديث الشارة في navbar
      const el = document.getElementById('coins-count');
      if (el && total != null) el.textContent = total;
    });
  }

  // سجل أنت vs الخصم / إحصائياتك الفردية
  if (headToHeadEl) {
    if (headToHead && currentUser) {
      if (headToHead.isMulti) {
        const { total, wins, avgScore, myRank, players } = headToHead;
        const winPct   = total > 0 ? Math.round((wins / total) * 100) : 0;
        const medals    = ['🥇','🥈','🥉'];
        const rankEmoji = medals[myRank - 1] ?? `#${myRank}`;
        headToHeadEl.innerHTML = `
          <div class="h2h-label">إحصائياتك — ${esc(players)} لاعبين</div>
          <div class="h2h-multi-row">
            <span class="hm-stat"><span class="hm-val">${esc(rankEmoji)}</span><span class="hm-lbl">هذه الجولة</span></span>
            <span class="hm-stat"><span class="hm-val hm-gold">${esc(winPct)}%</span><span class="hm-lbl">نسبة الأول</span></span>
            <span class="hm-stat"><span class="hm-val">${esc(avgScore)}</span><span class="hm-lbl">متوسط النقاط</span></span>
            <span class="hm-stat"><span class="hm-val">${esc(total)}</span><span class="hm-lbl">مباراة</span></span>
          </div>`;
      } else {
        const { myW, myL, myD, label } = headToHead;
        // v36.0 (1.10): label فيه اسم الخصم ("أنت vs ...") — نص لا شيفرة
        headToHeadEl.innerHTML = `
          <div class="h2h-label">${esc(label)}</div>
          <div class="h2h-score">
            <span class="h2h-win">🏆 ${esc(myW)}</span>
            <span class="h2h-sep">–</span>
            <span class="h2h-loss">💔 ${esc(myL)}</span>
            ${myD > 0 ? `<span class="h2h-sep">·</span><span class="h2h-draw">🤝 ${esc(myD)}</span>` : ''}
          </div>`;
      }
      headToHeadEl.classList.remove("hidden");
    } else {
      headToHeadEl.classList.add("hidden");
    }
  }

  // بطاقة "خرجت من المباراة" (v35.7) لا تبقى تحت نافذة النتيجة النهائية
  document.getElementById("out-card")?.remove();
  // v39.1: المشاهد ليس لاعباً ليعيد — زرّها يُخرجه للقائمة؛ وغيره نصّه الأصلي في كل نافذة (لا يبقى "العودة" من مشاهدة خرج منها
  // بغير الزر — مراجعة v39.1 V3). الثنائي: endSpectating قد يسبق فيطفئ spectator، فيكتبه هو قبل ظهورها
  { const pa = document.getElementById("play-again");
    // بلا مقعد = مشاهد (أو مشاهد أنهى endSpectating مشاهدته للتوّ: أونلاين بلا رقم لاعب) — كما يحكم getMyNum بلا تسجيل له
    if (pa) pa.textContent = getMyNum(cfg) == null ? "🏠 العودة للقائمة" : PLAY_AGAIN_DEFAULT; }
  winnerScreen.classList.remove("hidden");
  setTimeout(() => audioManager.playWin(), 300);
}
