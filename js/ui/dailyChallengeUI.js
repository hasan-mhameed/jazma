// 📄 ui/dailyChallengeUI.js
import { getDailyConfig, difficultyName, startDailyAttempt, isConnected, dailyStartState, dailyBoardShown,
         saveDailyResult, getDailyLeaderboard, todayStr, msToNextDaily } from "../dailyChallenge.js?v=1798586826";
import { config }      from "../config/config.js?v=1798586826";
import { AIPlayer }    from "../ai/aiPlayer.js?v=1798586826";
import { addXP, calcXP, XP_RULES } from "../xp.js?v=1798586826";
import { showXPGain }  from "./xpUI.js?v=1798586826";
import { getCurrentUser } from "../auth.js?v=1798586826";
import { esc } from "./safeText.js?v=1798586826";
import { seedNextElements } from "../core/specialSquares.js?v=1798586826";

const SLOW_MSG = "⏳ الاتصال بطيء — اضغط \"ابدأ التحدي\" بعد لحظات (محاولتك محفوظة)";
const OFFLINE_MSG = "⚠️ تحدي اليوم يحتاج اتصالاً — تحقّق من اتصالك";
const FAIL_MSG = "⚠️ تعذّر بدء التحدي — حاول مرة أخرى";
// 3.6أ: عدّاد التحدي التالي (قرار المستخدم 2026-12-03 — اليوم يبقى بتوقيت UTC واحداً للعالم، والعدّاد يقول متى يتجدّد)
function fmtLeft(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].map(n => String(n).padStart(2, '0')).join(':');
}
const nextText = () => `التحدي الجاي بعد ${fmtLeft(msToNextDaily())}`;
const playedMsg = () => `لعبت التحدي اليوم — ${nextText()} 📅`;
let _nextTimer = null;
function stopNextCountdown() { if (_nextTimer) { clearInterval(_nextTimer); _nextTimer = null; } }

let _dailyActive    = false;
let _dailyStartTime = null;
let _dailyDate      = null;   // يوم التحدي الذي بدأت به المباراة (بساعة الخادم — 3.3ج-4)

export function isDailyActive() { return _dailyActive; }

// 3.3ج-5أ: مباراة أخرى بدأت والتحدي لم يكتمل (خرج منه اللاعب قبل نهايته) — التحدي أُلغي. كانت علامته تبقى، فتُحفظ نتيجة
// المباراة التالية (أي نمط، أي صعوبة — حتى محلية ضد نفسه) كأنها نتيجة تحدي اليوم وتدخل متصدريه
export function cancelDailyChallenge() { _dailyActive = false; _dailyDate = null; seedNextElements(null); }

// 3.3ج-5أ (مراجعة): التحدي الجاري يُؤخذ مرة واحدة لحظة تسجيل نهايته (gameEnd) — رمزٌ بيومه ووقت بدئه. فمباراة جديدة
// تبدأ والتسجيل ما زال ينتظر الشبكة (نهاية على اتصال بطيء ثم خروج وبدء غيرها — cancelDailyChallenge) لا تُسقط نتيجته
// ولا خبرته، ولا يُقرأ إعداد يومٍ آخر بعد الانتظار
export function takeDailyToken() {
  if (!_dailyActive) return null;
  _dailyActive = false;
  return { date: _dailyDate, startTime: _dailyStartTime };
}

// ── init ──────────────────────────────────────────────────────────
export function initDailyChallengeUI({ onGameStart, getAiPlayer }) {
  const btn   = document.getElementById('daily-btn');
  const modal = document.getElementById('daily-modal');
  const close = document.getElementById('close-daily-btn');
  const start = document.getElementById('daily-start-btn');
  const lb    = document.getElementById('daily-leaderboard');

  if (!btn) return;

  btn.addEventListener('click', async () => {
    modal.classList.remove('hidden');
    await renderDailyModal();
  });

  close?.addEventListener('click',  () => { modal.classList.add('hidden'); stopNextCountdown(); });
  modal?.addEventListener('click', e => { if (e.target === modal) { modal.classList.add('hidden'); stopNextCountdown(); } });

  // إعادة المراجعة (بقية N1): تبويبان من المتصفح نفسه ينقران معاً — القفل (Web Locks) يجعل الثاني ينتظر حتى يحسم الأول
  // فيرى محاولته (مُعرّفها ليس له، والعلامة مُحيت): "لعبت اليوم". بلا القفل (متصفح قديم) يبقى الحكم بالمُعرّف
  // انتظار القفل محدود (صفحة أخرى علقت داخله — قراءة لا تُجاب): بعد 15 ثانية "حاول مرة أخرى" بدل زر ميّت
  const startLocked = (fn) => {
    try {
      if (navigator.locks && typeof navigator.locks.request === 'function') {
        const opts = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') ? { signal: AbortSignal.timeout(15000) } : {};
        return navigator.locks.request('jazam-daily-start', opts, fn);
      }
    } catch {}
    return fn();
  };
  // القرار والبدء معاً (داخل القفل) — والرسالة تُعرض بعده: [نوع، نص، إعادة رسم]
  async function decideAndLaunch(cfg) {
    let st;
    try { st = await dailyStartState(cfg.date); } catch { return ['toast', FAIL_MSG]; }
    if (st === "played") return ['alert', playedMsg()];
    // المراجعة N1: محاولتنا في الطريق — لا تُرسل أخرى بمُعرّف جديد (كانت تُفتح لوحتان)
    if (st === "pending") return ['toast', SLOW_MSG];
    // دفعة الثغرات (قرار المستخدم 2026-12-02): المحاولة تُحسب من الآن — تُسجَّل قبل أن تظهر اللوحة، فالخروج أو إغلاق
    // الصفحة بعد رؤيتها لا يعطي محاولة ثانية. "resume": محاولتنا سُجّلت ولم تظهر لوحتها (ردّ بطيء أو ضائع — المراجعة M2)
    if (st === "fresh") {
      const att = await startDailyAttempt(cfg.date);
      if (att === "already") return ['alert', playedMsg(), true];
      if (att === "slow") return ['toast', SLOW_MSG];
      if (att !== "ok") return ['toast', att === "offline" ? OFFLINE_MSG : FAIL_MSG];
    }
    launchDaily(cfg);
    return null;
  }

  let _starting = false;
  start?.addEventListener('click', async () => {
    if (_starting) return;            // نقرتان سريعتان = محاولة واحدة
    _starting = true;
    let out = null;
    try {
      // بلا اتصال أولاً: قراءة "لعبتُ اليوم؟" تنتظر الخادم (أو تُرفض) — والتحدي لا يبدأ بلا محاولة مسجّلة أصلاً
      if (!(await isConnected())) out = ['toast', OFFLINE_MSG];
      // اليوم مرة واحدة (المراجعة: "لعبتُ اليوم؟" وإعداد اليوم كانا يحسبان اليوم كلٌّ وحده — قرب منتصف الليل يومان)
      else { const cfg = getDailyConfig(); out = await startLocked(() => decideAndLaunch(cfg)); }
    } catch { out = ['toast', FAIL_MSG]; }
    finally { _starting = false; }
    if (!out) return;
    if (out[0] === 'alert') { alert(out[1]); if (out[2]) await renderDailyModal(); }
    else dailyToast(out[1]);
  });

  function launchDaily(cfg) {
    dailyBoardShown(cfg.date);   // ظهرت اللوحة: المحاولة صارت محسوبة (لا استئناف بعدها)
    _dailyDate = cfg.date;
    config.rows         = cfg.gridSize;
    config.cols         = cfg.gridSize;
    config.players      = 2;
    config.aiMode       = 'ai';
    config.aiDifficulty = cfg.difficulty;
    config.online       = false;
    config.localPlayerNames = { 1: getCurrentUser()?.displayName || 'أنت', 2: 'الكمبيوتر' };

    // نضع aiPlayer في config عشان يشتغل — بذرة اليوم (دفعة الثغرات): الحركات نفسها تلقى الردّ نفسه عند الجميع
    window._dailyAiPlayer = new AIPlayer(cfg.difficulty, cfg.aiSeed);
    _dailyActive    = true;
    _dailyStartTime = Date.now();

    modal.classList.add('hidden');
    stopNextCountdown();
    seedNextElements(cfg.elementSeed);   // 1.17: أدوات لوحة التحدي من بذرة اليوم (اللوحة التالية فقط)
    onGameStart(window._dailyAiPlayer);
  }
}

// دفعة الثغرات (قرار المستخدم 2026-12-02): الخروج من تحدٍّ جارٍ = خسارة بالنقاط الحالية، بلا خبرة. تُستدعى من زر الخروج
// ومن بدء مباراة أخرى والتحدي لم يكتمل. (إغلاق الصفحة: المحاولة مسجّلة بلا نتيجة — لا محاولة ثانية، ولا شيء في المتصدرين)
export function forfeitDailyChallenge(myScore, oppScore) {
  const token = takeDailyToken();
  if (!token) return Promise.resolve(false);
  if (!getCurrentUser()) { seedNextElements(null); return Promise.resolve(false); }   // لا حساب = لا كتابة (ولا تنبيه "حُسبت")
  seedNextElements(null);
  const duration = Math.max(0, Math.min(86400, Math.floor((Date.now() - token.startTime) / 1000)));
  const ms = Number.isFinite(myScore) ? Math.max(0, myScore) : 0, os = Number.isFinite(oppScore) ? Math.max(0, oppScore) : 0;
  return saveDailyResult('loss', ms, os, duration, getCurrentUser()?.displayName, token.date)
    .then(() => true, (e) => { console.debug("daily forfeit", e?.code || e); return false; });
}

// ── حفظ نتيجة التحدي اليومي (تُستدعى من gameEnd) ────────────────
export async function finishDailyChallenge(result, myScore, oppScore, token = takeDailyToken()) {
  if (!token) return;
  const duration = Math.floor((Date.now() - token.startTime) / 1000);
  const user     = getCurrentUser();
  try {
    await saveDailyResult(result, myScore, oppScore, duration, user?.displayName, token.date);
  } catch (e) {
    // 3.3ج-4: نتيجة اليوم مرة واحدة لا تُعدَّل (القواعد) — كُتبت من قبل (صفحة أو جهاز آخر لعب التحدي نفسه): هذه
    // المحاولة لا تُحتسب ولا خبرة لها؛ وإن فشلت لسبب آخر (انقطاع) فلا خبرة بلا نتيجة محفوظة
    dailyToast(e?.daily === "already" ? "📅 نتيجتك لتحدي اليوم مسجّلة من قبل — هذه المحاولة لا تُحتسب" : "⚠️ تعذّر حفظ نتيجة التحدي — تحقّق من اتصالك");
    console.debug("saveDailyResult", e?.code || e);
    return;
  }

  // XP bonus للتحدي اليومي (بإعداد اليوم الذي لُعب). انقطاعٌ أثناء معاملة الخبرة يُلغيها برفض (الحزمة لا تعيد
  // معاملة أُرسلت) — لا يُسقط ما بعدها (مراجعة ج-4)
  const cfg     = getDailyConfig(token.date);
  const baseXP  = calcXP({ mode: 'ai', result, aiDifficulty: cfg.difficulty,
                            gridSize: cfg.gridSize, rank: 1, players: 2 });
  const bonus   = XP_RULES.daily[result] || 0;
  let xpResult = null;
  try { xpResult = await addXP(baseXP + bonus); } catch (e) { console.debug("daily xp", e?.code || e); }
  if (!xpResult) return null;
  setTimeout(() => showXPGain(xpResult), 1500);
  return { gained: xpResult.gained, base: baseXP, bonus };   // لسطر الخبرة في نافذة النتيجة (gameEnd)
}

// تنبيه صغير عابر (كتنبيهات الدعوة)
function dailyToast(text) {
  const t = document.createElement("div");
  t.textContent = text;
  t.style.cssText = "position:fixed;top:70px;left:50%;transform:translateX(-50%);background:#1e293bee;color:#fff;"
    + "padding:10px 18px;border-radius:12px;z-index:10000;font-weight:700;font-size:0.95rem;max-width:90vw;"
    + "text-align:center;box-shadow:0 4px 20px rgba(0,0,0,.4);direction:rtl";
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 4000);
}

// ── رسم المودال ───────────────────────────────────────────────────
function gridLabel(size) {
  const sq = size - 1; // 4 نقاط = 3×3 مربعات
  return `${sq}×${sq} مربعات`;
}

async function renderDailyModal() {
  const info    = document.getElementById('daily-info');
  const lbList  = document.getElementById('daily-leaderboard');
  const startBtn= document.getElementById('daily-start-btn');
  const cfg     = getDailyConfig();
  // محاولة بدأها هذا المتصفح ولم تظهر لوحتها (ردّ بطيء أو ضائع) ليست "لعبت": الزر يستأنفها (المراجعة M2)
  const played  = (await dailyStartState(cfg.date).catch(() => "fresh")) === "played";

  if (info) {
    // 3.6أ: تاريخ التحدي نفسه (يوم الخادم بتوقيت UTC) — كان تاريخ الجهاز، فيختلفان بين منتصف ليل UTC ومنتصف الليل عنده
    let dayLabel = cfg.date;
    try { dayLabel = new Date(cfg.date + 'T12:00:00Z').toLocaleDateString('ar', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }); } catch {}
    info.innerHTML = `
      <div class="daily-date">📅 ${esc(dayLabel)}</div>
      <div class="daily-details">
        <span>🗺️ ${esc(gridLabel(cfg.gridSize))}</span>
        <span>⚡ ${esc(difficultyName(cfg.difficulty))}</span>
      </div>
      ${played ? '<div class="daily-played">✅ لعبت التحدي اليوم!</div>' : ''}
      <div class="daily-next" id="daily-next"></div>`;
    // العدّاد: كل ثانية ما دامت النافذة ظاهرة، وعند الصفر (يومٌ جديد بساعة الخادم) تُرسم النافذة من جديد بتحدي اليوم الجديد.
    // يُوقَف قبل تشغيله مباشرة (لا انتظار بينهما) — فرسمتان متداخلتان (فتح النافذة والصفر معاً) لا تتركان عدّادين
    const tick = () => {
      const m = document.getElementById('daily-modal');
      if (!m || m.classList.contains('hidden')) { stopNextCountdown(); return; }
      const el = document.getElementById('daily-next');
      if (el) el.textContent = '⏳ ' + nextText();
      if (cfg.date && todayStr() !== cfg.date) { stopNextCountdown(); renderDailyModal().catch(() => {}); }
    };
    stopNextCountdown();
    _nextTimer = setInterval(tick, 1000);
    tick();
  }

  if (startBtn) {
    startBtn.disabled    = played;
    startBtn.textContent = played ? '✅ لعبت اليوم' : '🚀 ابدأ التحدي';
  }

  // leaderboard
  if (lbList) {
    lbList.innerHTML = '<p class="history-loading">⏳ جاري التحميل...</p>';
    const leaders = await getDailyLeaderboard();
    if (leaders.length === 0) {
      lbList.innerHTML = '<p class="history-empty">لا يوجد فائزون بعد — كن الأول!</p>';
    } else {
      const medals = ['🥇', '🥈', '🥉'];
      // v36.0 (1.10): كل لاعب يكتب نتيجته بنفسه (الاسم والنقاط والمدة) فتظهر عند الجميع — نص لا شيفرة
      lbList.innerHTML = leaders.map((p, i) => `
        <div class="daily-lb-row ${p.uid === getCurrentUser()?.uid ? 'daily-lb-me' : ''}">
          <span class="daily-lb-rank">${esc(medals[i] || `#${i + 1}`)}</span>
          <span class="daily-lb-name">${esc(p.name)}</span>
          <span class="daily-lb-score">🏆 ${esc(p.myScore)}</span>
          <span class="daily-lb-time">⏱️ ${esc(Math.floor(p.duration / 60))}:${esc(String(p.duration % 60).padStart(2, '0'))}</span>
        </div>`).join('');
    }
  }
}
